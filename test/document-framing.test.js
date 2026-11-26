// The file viewer frames a PDF from the page's own memory (a blob: URL), so no
// response may be framed. The bytes it reads name no file and no known type: a
// download manager would otherwise take the PDF over and leave the viewer empty.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'tinywebui-framing-'));
writeFileSync(join(dir, 'mcp.json'), '{ "mcpServers": {} }');
const dbPath = join(dir, 'chats.db');
const { start } = await import('../server/server.ts');
const srv = await start({
  port: 0, host: '127.0.0.1', configFile: false, mcpServers: {}, dbPath,
  config: { authMode: 'local', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'm', retrieval: { mode: 'lexical' } }
});
test.after(() => srv.shutdown());
const base = `http://127.0.0.1:${srv.address().port}`;

const { Store } = await import('../server/store/index.ts');
const side = new Store(dbPath);
const chat = side.chats.create({ title: 'files' });
const pdf = side.documents.add(chat.id, { filename: 'report.pdf', content: 'text', original: new Uint8Array([37, 80, 68, 70]) });
const old = side.documents.add(chat.id, { filename: 'old.pdf', content: 'only the text' });
side.close();

const get = async (path) => {
  const res = await fetch(`${base}${path}`);
  return { headers: res.headers, status: res.status, body: Buffer.from(await res.arrayBuffer()) };
};

test('the page may frame only what it holds itself, and nothing may be framed by URL', async () => {
  for (const path of [`/api/documents/${pdf.id}/original`, `/api/documents/${pdf.id}/original?raw=1`, '/api/chats', '/']) {
    const { headers } = await get(path);
    const csp = headers.get('content-security-policy');
    assert.match(csp, /(^|; )frame-src blob:(;|$)/, path);
    assert.match(csp, /frame-ancestors 'none'/, path);
    assert.equal(headers.get('x-frame-options'), 'DENY', path);
  }
});

test('the viewer reads a document as bytes with no file name and no known type', async () => {
  const raw = await get(`/api/documents/${pdf.id}/original?raw=1`);
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-type'), 'application/x-tinywebui-bytes');
  assert.equal(raw.headers.get('content-disposition'), null);
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(raw.body.toString('latin1'), '%PDF');
  assert.equal((await get(`/api/documents/${old.id}/original?raw=1`)).body.toString(), 'only the text');
  assert.equal((await get('/api/documents/missing/original?raw=1')).status, 404);
});

test('Download still saves the file under its name', async () => {
  const { headers } = await get(`/api/documents/${pdf.id}/original`);
  assert.equal(headers.get('content-type'), 'application/pdf');
  assert.match(headers.get('content-disposition'), /filename\*=UTF-8''report\.pdf$/);
});
