// Compare the study renderer with the HEAD versions of its existing page files.
// The API uses a fresh temporary database; the answer is streamed by this local
// HTTP server and never reaches a model provider.
import { createServer, request } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import { start } from '../server/server.ts';

const baselineFiles = new Set(['web/src/main.ts', 'web/src/core/md.ts', 'web/src/chat/Markdown.vue', 'web/src/chat/transcript/AssistantTurn.vue', 'web/src/stores/chat.ts', 'web/src/styles/base.css']);
const baseline = {
  name: 'study-baseline', enforce: 'pre',
  load(id) {
    if (id.includes('?')) return;
    const path = relative(process.cwd(), id).replaceAll('\\', '/');
    if (baselineFiles.has(path)) return execFileSync('git', ['show', `HEAD:${path}`], { encoding: 'utf8' });
  }
};
await build({ configFile: resolve('web/vite.config.ts'), plugins: [baseline], build: { outDir: resolve('layout/out/study-baseline'), emptyOutDir: false } });
const answer = Array.from({ length: 30 }, (_, i) => `### Section ${i + 1}\n\nThis paragraph describes a sample answer and repeats enough detail to exercise wrapping across several lines. It uses ordinary markdown while the answer streams.\n\n- First point about the subject\n- Second point about the subject\n\n\`\`\`js\nconst value${i} = ${i};\n\`\`\`\n\n| Name | Value |\n| --- | --- |\n| Sample | ${i} |\n\n`).join('');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const dbPath = join(mkdtempSync(join(tmpdir(), 'tinywebui-study-perf-')), 'chats.db');
const backend = await start({ port: 0, host: '127.0.0.1', dbPath, configFile: false, mcpServers: {}, config: { authMode: 'local', baseUrl: 'http://127.0.0.1:9/v1', model: 'local', autoTitle: false, retrieval: { mode: 'lexical' } } });
let assets = resolve('dist');
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/api/chat' && req.method === 'POST') {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    const frame = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    frame({ type: 'chat', id: 'study-perf', title: 'Performance' });
    let pos = 0;
    const timer = setInterval(() => {
      if (pos < answer.length) { frame({ type: 'text', delta: answer.slice(pos, pos + 40) }); pos += 40; }
      else { clearInterval(timer); frame({ type: 'done' }); res.end(); }
    }, 12);
    res.on('close', () => clearInterval(timer));
    return;
  }
  if (path === '/api/chats/study-perf') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'study-perf', title: 'Performance', messages: [{ role: 'user', content: 'Test', seq: 1 }, { role: 'assistant', content: answer, seq: 2 }], documents: [], running: false }));
    return;
  }
  if (path === '/api/chats/study-perf/questions') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"seqs":[1]}'); return; }
  if (path.startsWith('/api/')) {
    const headers = { ...req.headers, host: `127.0.0.1:${backend.address().port}` };
    if (headers.origin) headers.origin = `http://127.0.0.1:${backend.address().port}`;
    const upstream = request({ host: '127.0.0.1', port: backend.address().port, path: req.url, method: req.method, headers }, (response) => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
    upstream.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
    return;
  }
  try {
    const file = path === '/' ? 'index.html' : decodeURIComponent(path).replace(/^\/+/, '');
    const absolute = resolve(assets, file);
    if (!absolute.startsWith(assets + '/') && !absolute.startsWith(assets + '\\')) throw new Error('outside');
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(absolute));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
for (const opt of [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) { try { browser = await chromium.launch({ ...opt, headless: true }); break; } catch {} }
if (!browser) throw new Error('No Chromium browser available');
async function run(which) {
  assets = resolve(which === 'before' ? 'layout/out/study-baseline' : 'dist');
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await page.goto(base);
  await page.locator('#input').waitFor();
  const load = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /\.(js|css)(\?|$)/.test(e.name)).reduce((n, e) => n + e.decodedBodySize, 0));
  await page.locator('#input').fill('Test');
  const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await page.locator('#send').click();
  await page.getByRole('heading', { name: 'Section 30', exact: true }).waitFor({ timeout: 30000 });
  await page.locator('.turn-meta').waitFor();
  const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await page.goto('about:blank');
  const startAt = Date.now();
  await page.goto(`${base}/?chat=study-perf`);
  await page.getByRole('heading', { name: 'Section 30', exact: true }).waitFor();
  const reopen = Date.now() - startAt;
  await cdp.send('HeapProfiler.collectGarbage');
  const reopened = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await page.close();
  return { which, load, reopen, nodes: reopened.Nodes, heap: reopened.JSHeapUsedSize, script: (after.ScriptDuration - before.ScriptDuration) * 1000, style: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000, layout: (after.LayoutDuration - before.LayoutDuration) * 1000, task: (after.TaskDuration - before.TaskDuration) * 1000 };
}
try {
  console.log(`Answer: ${answer.length} characters; browser ${browser.version()}`);
  for (let i = 0; i < 3; i++) for (const which of i % 2 ? ['after', 'before'] : ['before', 'after']) console.log(JSON.stringify(await run(which)));
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await new Promise((done) => backend.close(done));
}
