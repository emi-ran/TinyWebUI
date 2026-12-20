#!/usr/bin/env node
// The page at the sizes people use it at: phones, an editor's preview pane, a
// tablet, laptops. Each page and menu is opened at each size, with the sidebar
// open and collapsed, and checked for what has gone wrong before: something
// hanging past the window's edge, a menu spilling out of its own box, a box the
// browser scrolled although nobody can scroll it back, table headers on top of
// each other, a rail over the transcript. A screenshot of every state lands in
// layout/out/ for what a check cannot see.
//
// Opt-in (`npm run build:web && npm run test:layout`), not part of `npm test`:
// it needs Chrome, and lives outside test/ because `node --test` runs every
// file there. playwright-core drives the installed Chrome, $CHROME_PATH, or
// its own headless shell (`npx playwright-core install chromium-headless-shell`).
//   --size 783x508     only that size (repeatable)
//   --state files      only states whose name contains this (repeatable)
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const OUT = join(REPO, 'layout', 'out');
const LAYOUT_IMAGE = readFileSync(join(REPO, 'assets', 'tinywebui-icon-logo.png'));

/** Real devices and windows, plus the editor pane the trouble was first seen in. */
const SIZES = [
  { name: 'small phone', width: 320, height: 700 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'phone landscape', width: 844, height: 390 },
  { name: 'editor pane', width: 783, height: 508 },
  { name: 'tablet landscape', width: 1024, height: 768 },
  { name: 'laptop', width: 1280, height: 720 },
  { name: 'desktop', width: 1440, height: 900 }
];
/** Below this the sidebar is a drawer, so "collapsed" means nothing (stores/ui.ts NARROW). */
const SHELL = 720;
const CHAT_ID = 'layout-long-chat';
const STUDY_CHAT_ID = 'layout-study-chat';
const STUDY_SENT_CHAT_ID = 'layout-study-sent';
const STUDY_SEND_CHAT_ID = 'layout-study-send';
const STUDY_QUEUE_CHAT_ID = 'layout-study-queue';
const COLLAPSE_KEY = 'tinywebui.side.collapsed';
/** The sidebar's narrowest drag (chat/sidebar/Sidebar.vue SIDE_MIN), remembered under this key. */
const WIDTH_KEY = 'tinywebui.sideWidth';
const SIDE_MIN = 176;

const args = process.argv.slice(2);
const want = (flag) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
const onlySizes = want('--size');
const onlyStates = want('--state');

// ---------- the app, on a database of its own ----------

const ANSWER = (n) => `Here is part ${n}, with the shapes models write.

| Fund | Fee | Domicile | Replication |
|---|---|---|---|
| Example All-World | 0.19% | Ireland | Sampled |
| Example Developed | 0.12% | Ireland | Physical |

\`\`\`ts
export function longLineThatShouldScrollInsideItsOwnBlockRatherThanWidenThePage(argumentNumberOne: string, argumentNumberTwo: number) { return argumentNumberOne.repeat(argumentNumberTwo); }
\`\`\`

A long unbroken link must wrap: https://example.com/a/very/long/path/that/keeps/going/and/going/without/any/spaces/at/all/to/break/on/${'x'.repeat(60)}

${'A paragraph long enough to wrap over several lines at every width, so the measure column is exercised. '.repeat(4)}`;

const STUDY_ANSWER = `# Study pack

Inline math: $x^2 + y^2 = z^2$.

$$
E = mc^2
$$

\`\`\`ts
const answer = 42;
\`\`\`

\`\`\`svg
<svg viewBox="0 0 200 80" xmlns="http://www.w3.org/2000/svg"><title>A simple diagram</title><rect x="10" y="10" width="180" height="60" fill="#e8e8e8" stroke="#222"/><text x="100" y="46" text-anchor="middle" fill="#222">Study</text></svg>
\`\`\`

\`\`\`cards
{"cards":[{"label":"Remember","body":"The area is $a^2$."},{"label":"Caution","body":"Check your units.","tone":"warning"}]}
\`\`\`

\`\`\`quiz
{"title":"Answered quiz","questions":[{"question":"What is $2+2$?","options":["Three","Four"],"answer":1,"explanation":"Two pairs make $4$."}]}
\`\`\`

\`\`\`quiz
{"title":"Unanswered quiz","questions":[{"question":"What is three plus three?","options":["Six","Seven"],"answer":0}]}
\`\`\`

- Nested sample

  \`\`\`js
  const nested = true;
  \`\`\`

> \`\`\`quiz
> {"title":"Nested quiz","questions":[{"question":"Pick a letter","options":["Alpha","$b$"],"answer":0}]}
> \`\`\``;

async function seed(dbPath) {
  const { Store } = await import('../server/store/index.ts');
  const { ALL_USERS } = await import('../server/store/scope.ts');
  const { writeStudyResult, studyQuizKey } = await import('../shared/study_results.ts');
  const store = new Store(dbPath);
  try {
    store.chats.create({ id: CHAT_ID, title: 'A long chat whose title is long enough to need truncating in the header at narrow widths' });
    for (let n = 1; n <= 6; n++) {
      store.messages.add(CHAT_ID, { role: 'user', content: `Question ${n}: what changed in part ${n}, and how does it compare with the earlier parts?` });
      store.messages.add(CHAT_ID, { role: 'assistant', content: ANSWER(n) });
    }
    store.chats.create({ id: STUDY_CHAT_ID, title: 'Study pack layout' });
    store.messages.add(STUDY_CHAT_ID, { role: 'user', content: 'Help me study.' });
    store.messages.add(STUDY_CHAT_ID, { role: 'assistant', content: STUDY_ANSWER });
    const quiz = { title: 'Saved quiz', questions: [{ question: 'Pick one', options: ['First', 'Second'], answer: 1 }] };
    store.chats.create({ id: STUDY_SENT_CHAT_ID, title: 'Saved quiz results' });
    store.messages.add(STUDY_SENT_CHAT_ID, { role: 'user', content: 'Quiz me.' });
    store.messages.add(STUDY_SENT_CHAT_ID, { role: 'assistant', content: `> \`\`\`quiz\n> ${JSON.stringify(quiz)}\n> \`\`\`` });
    store.messages.add(STUDY_SENT_CHAT_ID, { role: 'user', content: writeStudyResult(studyQuizKey(`${STUDY_SENT_CHAT_ID}:1:0:0`, quiz), quiz, [0]) });
    for (const id of [STUDY_SEND_CHAT_ID, STUDY_QUEUE_CHAT_ID]) {
      store.chats.create({ id, title: 'Quiz submission' });
      store.messages.add(id, { role: 'user', content: 'Quiz me.' });
      store.messages.add(id, { role: 'assistant', content: `\`\`\`quiz\n${JSON.stringify(quiz)}\n\`\`\`` });
    }
    for (const name of ['quarterly-report-with-a-long-file-name.txt', 'notes.md', 'data.csv']) {
      store.documents.add(CHAT_ID, { filename: name, mime: 'text/plain', content: `The contents of ${name}.\n`.repeat(20) });
    }
    // Enough chats that the list scrolls, so the last row's menu meets the list's bottom edge.
    const day = 24 * 3600 * 1000;
    for (let i = 1; i <= 16; i++) store.chats.create({ title: `Another chat ${i} with a title long enough to be cut`, createdAt: Date.now() - i * day });
    const filed = store.chats.create({ title: 'A chat in a folder' });
    store.chats.organize(filed.id, { folder: 'Research' }, ALL_USERS);
  } finally { store.close(); }
}

async function startApp() {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-layout-'));
  const dbPath = join(dir, 'chats.db');
  await seed(dbPath);
  const model = createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const { start } = await import('../server/server.ts');
  const srv = await start({
    port: 0, host: '127.0.0.1', configFile: false, mcpServers: {}, dbPath,
    config: {
      authMode: 'local', baseUrl: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'k', model: 'layout-model',
      autoTitle: false, transcriptionModel: 'layout-transcription', retrieval: { mode: 'lexical' }
    }
  });
  return { srv, model, dir, base: `http://127.0.0.1:${srv.address().port}` };
}

// ---------- what is checked, in the page ----------

/** Runs in the browser. Returns one line per problem. */
function audit() {
  const vw = innerWidth, vh = innerHeight, out = [];
  const label = (el) => el.tagName.toLowerCase() + (el.id ? `#${el.id}` : '') +
    (typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '');
  const shown = (el) => {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    for (let a = el; a; a = a.parentElement) if (getComputedStyle(a).opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // Content past a box is fine when something between them clips or scrolls it.
  const held = (el, box, axis) => {
    for (let a = el.parentElement; a && a !== box; a = a.parentElement) {
      if (getComputedStyle(a)[axis === 'x' ? 'overflowX' : 'overflowY'] !== 'visible') return true;
    }
    return false;
  };
  const outermost = (els) => els.filter((el) => !els.includes(el.parentElement));

  if (document.scrollingElement.scrollTop || document.scrollingElement.scrollLeft) out.push('the page itself is scrolled');

  const all = [...document.querySelectorAll('body *')];
  const past = all.filter((el) => {
    const r = el.getBoundingClientRect();
    return r.right > vw + 1 && r.left < vw && shown(el) && !held(el, null, 'x');
  });
  for (const el of outermost(past)) out.push(`past the right edge: ${label(el)} (to ${Math.round(el.getBoundingClientRect().right)}px of ${vw})`);

  for (const el of all) {
    const cs = getComputedStyle(el);
    if (el.scrollTop > 0 && /hidden|clip/.test(cs.overflowY)) out.push(`scrolled though it cannot scroll: ${label(el)} (${Math.round(el.scrollTop)}px down)`);
    if (el.scrollLeft > 0 && !el.matches('input[type="text"], input:not([type])') && /hidden|clip/.test(cs.overflowX)) out.push(`scrolled though it cannot scroll: ${label(el)} (${Math.round(el.scrollLeft)}px across)`);
  }

  for (const box of document.querySelectorAll('.popover, dialog[open]')) {
    if (!shown(box)) continue;
    const r = box.getBoundingClientRect();
    if (r.top < -1 || r.left < -1 || r.bottom > vh + 1 || r.right > vw + 1) {
      out.push(`${label(box)} is not inside the window (${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)} in ${vw}×${vh})`);
    }
    const spill = [...box.querySelectorAll('*')].filter((el) => {
      const c = el.getBoundingClientRect();
      return shown(el) && ((c.bottom > r.bottom + 1 && !held(el, box, 'y') && getComputedStyle(box).overflowY === 'visible') ||
        (c.right > r.right + 1 && !held(el, box, 'x') && getComputedStyle(box).overflowX === 'visible'));
    });
    for (const el of outermost(spill)) out.push(`spills out of ${label(box)}: ${label(el)}`);
  }

  for (const row of document.querySelectorAll('thead tr')) {
    const cells = [...row.children].filter(shown);
    for (let i = 1; i < cells.length; i++) {
      if (cells[i - 1].getBoundingClientRect().right > cells[i].getBoundingClientRect().left + 1) out.push(`table headers overlap: "${cells[i - 1].textContent.trim()}" and "${cells[i].textContent.trim()}"`);
    }
    for (const c of cells) if (c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).textOverflow !== 'ellipsis') out.push(`table header does not fit: "${c.textContent.trim()}"`);
  }

  // A menu's list squeezed to a row or two, scrolling on its own inside the menu.
  for (const list of document.querySelectorAll('.popover .pop-scroll')) {
    if (shown(list) && list.clientHeight + 1 < Math.min(list.scrollHeight, 120)) {
      out.push(`a menu's list is squeezed: ${label(list)} shows ${list.clientHeight}px of ${list.scrollHeight}px`);
    }
  }

  const column = document.querySelector('#log .wrap');
  if (column && shown(column)) {
    const col = column.getBoundingClientRect();
    for (const rail of document.querySelectorAll('.right-rail > *, .outline-rail')) {
      if (!shown(rail)) continue;
      const r = rail.getBoundingClientRect();
      if (r.left < col.right - 1 && r.right > col.left + 1 && r.top < col.bottom && r.bottom > col.top) out.push(`${label(rail)} lies over the transcript`);
    }
  }
  return [...new Set(out)];
}

// ---------- the states, each from a fresh load ----------

const settle = (page) => page.waitForTimeout(250);
/** On a phone the sidebar is a drawer, and on a desktop it may be collapsed: either way #menu brings it out. */
async function showSidebar(page, { narrow, collapsed }) {
  if ((narrow || collapsed) && await page.locator('#menu').isVisible()) { await page.click('#menu'); await settle(page); }
}
async function openSidebarItem(page, shape, selector) {
  await showSidebar(page, shape);
  await page.click(selector);
  await settle(page);
}
// A touch screen has no row button: a long press opens the menu (a right click here).
async function openRowMenu(row, page) {
  if (await page.evaluate(() => matchMedia('(hover: none)').matches)) return row.locator('.chat-item').click({ button: 'right' });
  await row.hover();
  await row.locator('.chat-action').click();
}
async function lastChatMenu(page, shape) {
  await showSidebar(page, shape);
  const last = page.locator('#side .chat-item-wrap').last();
  await last.scrollIntoViewIfNeeded();
  await openRowMenu(last, page);
}
async function folderMenu(page, shape) {
  await showSidebar(page, shape);
  const heading = page.locator('#side .chat-folder-heading').first();
  await heading.hover();
  await heading.locator('.folder-options').click();
}

const fileFixtures = [
  { id: 'layout-ready', name: 'reading-notes.txt', mime: 'text/plain', kind: 'text', size: 4096, storage: 'local', status: 'ready', pageCount: 2, pagesRead: 2 },
  { id: 'layout-choice', name: 'scanned-pages.pdf', mime: 'application/pdf', kind: 'pdf', size: 2400000, storage: 'r2', status: 'awaiting_choice', pageCount: 40, pagesRead: 0 },
  { id: 'layout-processing', name: 'field-notes.pdf', mime: 'application/pdf', kind: 'pdf', size: 100000, storage: 'local', status: 'processing', pageCount: 10, pagesRead: 3 },
  { id: 'layout-partial', name: 'letter.pdf', mime: 'application/pdf', kind: 'pdf', size: 80000, storage: 'local', status: 'partial', pageCount: 2, pagesRead: 1 },
  { id: 'layout-failed', name: 'damaged.pdf', mime: 'application/pdf', kind: 'pdf', size: 90000, storage: 'local', status: 'failed', pageCount: 3, pagesRead: 1, error: 'Page could not be read' },
  { id: 'layout-image', name: 'diagram.png', mime: 'image/png', kind: 'image', size: LAYOUT_IMAGE.length, storage: 'local', status: 'ready', pageCount: 1, pagesRead: 1 },
  { id: 'layout-stored', name: 'recording.wav', mime: 'audio/wav', kind: 'audio', size: 30000, storage: 'local', status: 'stored', pageCount: null, pagesRead: 0 }
].map(f => ({ projectId: null, source: 'upload', error: null, readMode: null, createdAt: 1700000000000, ...f }));
async function mockLibrary(page, empty = false, canRead = true) {
  await page.route(/\/api\/files(?:[/?]|$)/, async route => {
    const u = new URL(route.request().url());
    if (route.request().method() !== 'GET') return route.continue();
    if (u.pathname === '/api/files') return route.fulfill({ json: { files: empty ? [] : fileFixtures } });
    if (u.pathname === '/api/files/limits') return route.fulfill({ json: { fileMaxBytes: 104857600, pdfMaxPages: 1000, pdfAutoReadPages: 30, keepOriginalImages: false, quotaBytes: 0, usedBytes: 3000000, canAutoRead: canRead } });
    if (u.pathname === '/api/files/layout-image/content') return route.fulfill({ contentType: 'image/png', body: LAYOUT_IMAGE });
    if (u.pathname.endsWith('/read-estimate')) return route.fulfill({ json: { pages: 40, model: 'reader', estimatedInputTokens: 60000, estimatedOutputTokens: 40000 } });
    return route.continue();
  });
  // The chat documents and images share the Space list, so the empty state empties them too.
  if (empty) {
    await page.route(/\/api\/(documents|images)$/, route => (route.request().method() === 'GET'
      ? route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/documents') ? { documents: [] } : { images: [] } })
      : route.continue()));
  }
}
async function projectPage(page, shape) {
  await showSidebar(page, shape);
  await page.locator('.chat-folder-name').first().dblclick();
  await page.locator('#project.open').waitFor();
}

/** Each returns false when the state does not exist at this size (nothing is checked then). */
const STATES = [
  { name: 'empty chat', run: async () => true },
  { name: 'empty chat, model menu', run: async (page) => { await page.click('.composer-model'); return true; } },
  { name: 'empty chat, + menu', run: async (page) => { await page.click('.composer-attach'); return true; } },
  { name: 'voice recording', run: async (page) => { await page.getByRole('button', { name: 'Record voice message' }).click(); await page.getByText('Recording', { exact: false }).waitFor(); return true; } },
  { name: 'voice transcribing', run: async (page) => { await page.getByRole('button', { name: 'Record voice message' }).click(); await page.getByText('Recording', { exact: false }).waitFor(); await page.getByRole('button', { name: 'Transcribe and send recording' }).click(); await page.getByText('Transcribing…').waitFor(); return true; } },
  { name: 'voice transcribing in edit box', path: `/?chat=${CHAT_ID}`, run: async (page) => { const msg = page.locator('.msg.user').last(); await msg.hover(); await msg.getByRole('button', { name: 'Edit question' }).click(); await page.getByRole('button', { name: 'Record voice message' }).click(); await page.getByText('Recording', { exact: false }).waitFor(); await page.getByRole('button', { name: 'Resubmit' }).click(); await page.getByText('Transcribing…').waitFor(); return true; } },
  // The question's edit box: its own mic (the composer's is hidden while an edit is open).
  { name: 'voice recording in edit box', path: `/?chat=${CHAT_ID}`, run: async (page) => { const msg = page.locator('.msg.user').last(); await msg.hover(); await msg.getByRole('button', { name: 'Edit question' }).click(); await page.getByRole('button', { name: 'Record voice message' }).click(); await page.getByText('Recording', { exact: false }).waitFor(); return true; } },
  { name: 'long chat', path: `/?chat=${CHAT_ID}`, run: async () => true },
  { name: 'study pack', path: `/?chat=${STUDY_CHAT_ID}`, run: async (page) => {
    await page.locator('.study-card math').first().waitFor();
    await page.locator('.math-block math').first().waitFor();
    await page.locator('.study-figure img').waitFor();
    await page.locator('li .study-code').waitFor();
    await page.locator('blockquote .study-quiz').getByRole('button', { name: 'Alpha', exact: true }).click();
    await page.locator('.study-figure').getByRole('button', { name: 'Open' }).click();
    await page.locator('dialog.viewer[open] img').waitFor();
    await page.locator('dialog.viewer[open]').getByRole('button', { name: 'Close' }).click();
    await page.evaluate(() => {
      Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
      document.execCommand = () => false;
    });
    await page.locator('.study-code').first().getByRole('button', { name: 'Copy' }).click();
    await page.getByText('Could not copy. Select the text and copy it.').waitFor();
    await page.evaluate(() => { document.execCommand = () => true; });
    await page.locator('.study-code').first().getByRole('button', { name: 'Copy' }).click();
    await page.locator('.study-code').first().getByRole('button', { name: 'Copied' }).waitFor();
    const choice = page.locator('.study-quiz').first().locator('.study-option').first();
    await choice.focus();
    await choice.press('Enter');
    if (!await choice.evaluate((el) => document.activeElement === el && el.getAttribute('aria-disabled') === 'true')) throw new Error('Answered option lost keyboard focus');
    await page.locator('.study-question strong math').first().waitFor();
    await page.locator('.study-question p math').first().waitFor();
    await page.locator('.study-option math').first().waitFor();
    await page.reload();
    await page.locator('blockquote .study-quiz').getByText('Correct', { exact: true }).waitFor();
    await page.getByText('Correct answer', { exact: true }).waitFor();
    await page.locator('.study-quiz').first().scrollIntoViewIfNeeded();
    return true;
  } },
  { name: 'study pack sent', path: `/?chat=${STUDY_SENT_CHAT_ID}`, run: async (page) => {
    const sent = page.getByRole('button', { name: 'Results sent' });
    await sent.waitFor();
    if (!await sent.isDisabled()) throw new Error('Saved results must disable the send button');
    if ((await page.locator('.msg.user').last().innerText()).includes('[Study quiz')) throw new Error('Result marker appeared in the user bubble');
    await page.locator('.msg.user').last().hover();
    await page.locator('.msg.user').last().getByRole('button', { name: 'Edit question' }).click();
    if ((await page.getByRole('textbox', { name: 'Edit question' }).inputValue()).includes('[Study quiz')) throw new Error('Result marker appeared in the edit box');
    await page.locator('.msg.user').last().getByRole('button', { name: 'Cancel' }).click();
    return true;
  } },
  { name: 'study pack send', path: `/?chat=${STUDY_SEND_CHAT_ID}`, run: async (page) => {
    let captured;
    await page.route('**/api/chat', async (route) => {
      captured = route.request().postDataJSON();
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"type":"done"}\n\n' });
    });
    try {
      await page.getByRole('button', { name: 'First', exact: true }).click();
      await page.locator('#input').fill('Draft kept here');
      await page.getByRole('button', { name: 'Send results' }).click();
      await page.waitForFunction(() => document.querySelector('.study-score button')?.textContent?.includes('sent'));
      if (!captured?.message?.includes('Your answer: First') || captured.message.includes('Draft kept here') || captured.voiceTranscript || await page.locator('#input').inputValue() !== 'Draft kept here') throw new Error('Quiz submission changed the draft or sent the wrong message');
    } finally { await page.unroute('**/api/chat'); }
    return true;
  } },
  { name: 'study pack queue', path: `/?chat=${STUDY_QUEUE_CHAT_ID}`, run: async (page) => {
    let release;
    let captured;
    const waiting = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/chat', async (route) => { await waiting; await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"type":"done"}\n\n' }).catch(() => {}); });
    await page.route(`**/api/chats/${STUDY_QUEUE_CHAT_ID}/queue`, async (route) => {
      captured = route.request().postDataJSON();
      await route.fulfill({ status: 200, json: { items: [{ id: 'quiz-result', kind: captured.kind, content: captured.message }] } });
    });
    try {
      await page.locator('#input').fill('Start a turn');
      await page.locator('#send').click();
      await page.getByRole('button', { name: 'First', exact: true }).click();
      await page.locator('#input').fill('Draft kept here');
      await page.getByRole('button', { name: 'Send results' }).click();
      await page.getByRole('button', { name: 'Results queued' }).waitFor();
      if ((await page.locator('.queued-text').last().innerText()).includes('[Study quiz')) throw new Error('Result marker appeared in queue');
      if (captured?.kind !== 'followup' || !captured.message.includes('Your answer: First') || await page.locator('#input').inputValue() !== 'Draft kept here') throw new Error('Quiz result was not queued correctly');
    } finally {
      release();
      await page.unroute('**/api/chat');
      await page.unroute(`**/api/chats/${STUDY_QUEUE_CHAT_ID}/queue`);
    }
    return true;
  } },
  { name: 'long chat, model menu', path: `/?chat=${CHAT_ID}`, run: async (page) => { await page.click('.composer-model'); return true; } },
  { name: 'long chat, + menu', path: `/?chat=${CHAT_ID}`, run: async (page) => { await page.click('.composer-attach'); return true; } },
  {
    name: 'empty chat, library dialog',
    run: async (page) => {
      await page.click('.composer-attach');
      await page.getByText('Attach from earlier chats').click();
      await page.waitForSelector('dialog[open]');
      return true;
    }
  },
  {
    name: 'long chat, delete answer dialog', path: `/?chat=${CHAT_ID}`,
    run: async (page) => {
      const last = page.locator('#log .turn').last();
      await last.hover();
      await page.locator('[aria-label="Delete answer"]').last().click();
      await page.waitForSelector('dialog[open]');
      return true;
    }
  },
  { name: 'last chat menu', run: async (page, shape) => { await lastChatMenu(page, shape); return true; } },
  {
    name: 'delete chat dialog',
    run: async (page, shape) => {
      await lastChatMenu(page, shape);
      const remove = page.getByRole('menuitem', { name: 'Delete', exact: true });
      async function reopen() {
        const row = page.locator('#side .chat-item-wrap').last();
        await openRowMenu(row, page);
        await remove.click();
      }
      await remove.click();
      const dialog = page.getByRole('dialog', { name: 'Delete chat' });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      if (await dialog.isVisible()) throw new Error('Cancel kept the delete chat dialog open');
      await reopen();
      const box = await dialog.boundingBox();
      if (!box || box.y <= 0) throw new Error('Chat dialog has no backdrop above it');
      await page.mouse.click(box.x + box.width / 2, box.y / 2);
      if (await dialog.isVisible()) throw new Error('Backdrop click kept the delete chat dialog open');
      await reopen();
      if (!await dialog.getByRole('checkbox', { name: /also delete files/i }).isChecked()) throw new Error('Chat file deletion should be checked by default');
      return true;
    }
  },
  {
    name: 'rename chat title', path: `/?chat=${CHAT_ID}`,
    run: async (page, { narrow }) => {
      if (narrow) return false; // the header holds the model there; renaming is in the sidebar menu
      const title = page.locator('.chat-head-title');
      const field = page.getByRole('textbox', { name: 'Chat title' });
      async function editTitle() {
        await title.dblclick();
        await field.waitFor();
      }
      await editTitle();
      await field.fill('Unsaved title');
      await field.press('Escape');
      if (await title.textContent() === 'Unsaved title') throw new Error('Escape did not cancel the rename');
      await editTitle();
      return true;
    }
  },
  { name: 'folder menu', run: async (page, shape) => { await folderMenu(page, shape); return true; } },
  {
    name: 'folder dialog',
    run: async (page, shape) => {
      await folderMenu(page, shape);
      await page.getByText('Name and instructions').click();
      await page.waitForSelector('dialog[open]');
      return true;
    }
  },
  // The sidebar dragged as narrow as it goes.
  { name: 'narrow sidebar', narrowSide: true, run: async (page, shape) => !shape.narrow && !shape.collapsed },
  { name: 'narrow sidebar, last chat menu', narrowSide: true, run: async (page, shape) => { if (shape.narrow || shape.collapsed) return false; await lastChatMenu(page, shape); return true; } },
  { name: 'project home from the menu', run: async (page, shape) => {
    await showSidebar(page, shape);
    const row = page.locator('.chat-folder-wrap').first();
    await row.hover();
    await row.locator('.folder-options').click();
    await page.getByRole('menuitem', { name: 'Project home' }).click();
    await page.locator('#project.open').waitFor({ timeout: 3000 });
    return true;
  } },
  { name: 'project chats', run: async (page, shape) => { await projectPage(page, shape); const close = page.getByRole('button', { name: 'Close project' }); await close.waitFor(); if (!await close.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })) throw new Error('Project close button is covered'); return true; } },
  { name: 'project composer send', run: async (page, shape) => {
    let sent;
    await page.route('**/api/chat', async route => { sent = route.request().postDataJSON(); await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"type":"done"}\n\n' }); });
    try {
      await page.locator('#input').fill('Existing draft'); await projectPage(page, shape);
      const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chat');
      await page.getByRole('textbox', { name: 'New chat in Research' }).fill('Project question');
      await page.getByRole('textbox', { name: 'New chat in Research' }).press('Enter'); await response;
      if (sent?.folder !== 'Research' || sent.message !== 'Project question' || await page.locator('#input').inputValue() !== 'Existing draft') throw new Error('Project composer did not preserve the existing draft or project scope');
    } finally { await page.unroute('**/api/chat'); }
    return true;
  } },
  { name: 'project composer attachment', run: async (page, shape) => {
    await projectPage(page, shape);
    const before = await page.evaluate(async () => (await (await fetch('/api/chats')).json()));
    await page.locator('#project input[type=file]').first().setInputFiles({ name: 'project-note.txt', mimeType: 'text/plain', buffer: Buffer.from('project attachment') });
    await page.locator('#project').getByText('project-note.txt').first().waitFor();
    await page.getByRole('textbox', { name: 'New chat in Research' }).fill('Read attachment');
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chat');
    await page.getByRole('textbox', { name: 'New chat in Research' }).press('Enter');
    const reply = await response; const sent = reply.request().postDataJSON();
    if (!reply.ok() || sent?.folder !== 'Research' || sent.message !== 'Read attachment' || sent.documentIds?.length !== 1) throw new Error('First project message did not carry its attachment and project');
    await page.locator('.msg.user').getByText('Read attachment').waitFor();
    await page.locator('.msg.user').getByText('project-note.txt').first().waitFor();
    const after = await page.evaluate(async () => (await (await fetch('/api/chats')).json()));
    const previous = new Set(before.chats.map(c => c.id));
    const added = after.chats.filter(c => !previous.has(c.id));
    if (added.length !== 1 || added[0].id !== sent.chatId || added[0].folder !== 'Research') throw new Error('Attachment created extra or misplaced chats');
    return true;
  } },
  { name: 'project composer rejected', run: async (page, shape) => {
    await page.route('**/api/chat', route => route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } }));
    try {
      await projectPage(page, shape);
      const box = page.getByRole('textbox', { name: 'New chat in Research' });
      await box.fill('Keep this question');
      const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chat');
      await box.press('Enter'); await response;
      await page.getByText('Temporarily unavailable', { exact: false }).first().waitFor();
      await projectPage(page, shape);
      await page.waitForFunction(() => document.querySelector('[aria-label="New chat in Research"]')?.value === 'Keep this question');
    } finally { await page.unroute('**/api/chat'); }
    return true;
  } },
  { name: 'project files', run: async (page, shape) => { await mockLibrary(page); await projectPage(page, shape); await page.getByRole('tab', { name: 'Files' }).click(); await page.waitForFunction(() => [...document.querySelectorAll('.library-table td')].some(el => el.textContent.includes('Needs your choice'))); return true; } },
  { name: 'project create dialog', run: async (page, shape) => { await showSidebar(page, shape); await page.locator('#newFolder').first().click(); await page.getByRole('heading', { name: 'New project' }).waitFor(); return true; } },
  { name: 'project create error', run: async (page, shape) => {
    await page.route('**/api/projects', route => route.request().method() === 'POST' ? route.fulfill({ status: 409, json: { error: 'there is already a project with that name' } }) : route.fallback());
    await showSidebar(page, shape); await page.locator('#newFolder').first().click(); await page.locator('#folderName').fill('New research');
    await page.getByRole('button', { name: 'Next' }).click(); await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('alert').getByText('there is already a project with that name').waitFor(); return true;
  } },
  { name: 'project delete dialog', run: async (page, shape) => {
    await projectPage(page, shape);
    const data = await page.evaluate(async () => (await fetch('/api/projects')).json());
    data.projects = data.projects.map(p => p.name === 'Research' ? { ...p, chatCount: 4, fileCount: 7 } : p);
    await page.route('**/api/projects', route => route.request().method() === 'GET' ? route.fulfill({ json: data }) : route.fallback());
    await page.getByRole('button', { name: 'Project options' }).click(); await page.getByRole('button', { name: 'Delete project', exact: true }).click();
    await page.getByText('4 chats, 7 files').waitFor(); await page.getByText('Move files to Space').waitFor(); return true;
  } },
  { name: 'project delete completes', run: async (page, shape) => {
    await projectPage(page, shape);
    const data = await page.evaluate(async () => (await fetch('/api/projects')).json());
    let deleted = false;
    await page.route(/\/api\/projects(?:[/?]|$)/, route => {
      if (route.request().method() === 'DELETE') { deleted = true; return route.fulfill({ json: { deleted: 1 } }); }
      if (route.request().method() === 'GET') return route.fulfill({ json: deleted ? { projects: [] } : data });
      return route.fallback();
    });
    await page.getByRole('button', { name: 'Project options' }).click(); await page.getByRole('button', { name: 'Delete project', exact: true }).click();
    const button = page.locator('#folderDialog').getByRole('button', { name: 'Delete project' }); await button.waitFor(); await page.waitForFunction(() => !document.querySelector('#folderDialog button[type=submit]')?.disabled); await button.click();
    await page.waitForFunction(() => !document.querySelector('#project.open')); if (!deleted) throw new Error('Project deletion was not sent'); return true;
  } },
  { name: 'space statuses', run: async (page, shape) => { await mockLibrary(page); await openSidebarItem(page, shape, '#toggle-files'); await page.waitForFunction(() => [...document.querySelectorAll('.library-table td')].some(el => el.textContent.includes('Needs your choice'))); return true; } },
  { name: 'space no document model', run: async (page, shape) => { await mockLibrary(page, false, false); await openSidebarItem(page, shape, '#toggle-files'); await page.getByText('No document model is configured.', { exact: false }).waitFor(); return true; } },
  { name: 'space empty', run: async (page, shape) => { await mockLibrary(page, true); await openSidebarItem(page, shape, '#toggle-files'); await page.getByText('No files yet.', { exact: true }).waitFor(); return true; } },
  { name: 'project upload quota', run: async (page, shape) => {
    await mockLibrary(page);
    let sent;
    await page.route(/\/api\/files(?:[/?]|$)/, async route => {
      if (route.request().method() !== 'POST' || new URL(route.request().url()).pathname !== '/api/files') return route.fallback();
      sent = { url: new URL(route.request().url()), body: route.request().postDataBuffer()?.toString(), type: route.request().headers()['content-type'] };
      await route.fulfill({ status: 413, json: { error: 'Storage quota exceeded' } });
    });
    await projectPage(page, shape); await page.getByRole('tab', { name: 'Files' }).click();
    await page.locator('.library input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Meeting notes') });
    await page.getByText('Failed: Storage quota exceeded').waitFor();
    if (!sent?.url.searchParams.get('projectId') || sent.url.searchParams.get('name') !== 'notes.txt' || sent.body !== 'Meeting notes' || sent.type !== 'text/plain') throw new Error('Project upload did not send the raw file with its scope');
    return true;
  } },
  { name: 'space filter', run: async (page, shape) => { await mockLibrary(page); await openSidebarItem(page, shape, '#toggle-files'); await page.getByRole('searchbox', { name: 'Search files' }).fill('scanned'); await page.waitForFunction(() => [...document.querySelectorAll('.library-name')].some(el => el.textContent.includes('scanned-pages.pdf')) && ![...document.querySelectorAll('.library-name')].some(el => el.textContent.includes('reading-notes.txt'))); return true; } },
  { name: 'space image viewer', run: async (page, shape) => { await mockLibrary(page); await openSidebarItem(page, shape, '#toggle-files'); await page.getByRole('button', { name: 'diagram.png', exact: true }).click(); await page.waitForFunction(() => { const img = document.querySelector('dialog.viewer[open] img'); return img && img.complete && img.naturalWidth > 1; }); return true; } },
  { name: 'space upload success', run: async (page, shape) => {
    await mockLibrary(page); let created = false; let sent;
    await page.route(/\/api\/files(?:[/?]|$)/, async route => {
      const u = new URL(route.request().url());
      if (u.pathname !== '/api/files') return route.fallback();
      if (route.request().method() === 'GET' && created) return route.fulfill({ json: { files: [...fileFixtures, { ...fileFixtures[0], id: 'uploaded', name: 'meeting.txt' }] } });
      if (route.request().method() !== 'POST') return route.fallback();
      sent = { name: u.searchParams.get('name'), project: u.searchParams.get('projectId'), body: route.request().postDataBuffer()?.toString() };
      created = true; return route.fulfill({ json: { file: { ...fileFixtures[0], id: 'uploaded', name: 'meeting.txt' }, existing: false } });
    });
    await openSidebarItem(page, shape, '#toggle-files');
    await page.locator('.library input[type=file]').setInputFiles({ name: 'meeting.txt', mimeType: 'text/plain', buffer: Buffer.from('Meeting notes') });
    await page.locator('.library-name').getByText('meeting.txt', { exact: true }).waitFor();
    if (sent?.name !== 'meeting.txt' || sent.project || sent.body !== 'Meeting notes') throw new Error('Space upload did not send raw bytes in Space');
    return true;
  } },
  { name: 'space bottom actions', run: async (page, shape) => { await mockLibrary(page); await openSidebarItem(page, shape, '#toggle-files'); const button = page.getByRole('button', { name: 'Actions for recording.wav' }); await button.scrollIntoViewIfNeeded(); await button.click(); await page.locator('.library-menu').getByRole('button', { name: 'Use in chat' }).waitFor(); return true; } },
  { name: 'space file versions', run: async (page, shape) => {
    await mockLibrary(page);
    await page.route('**/api/files/layout-ready/versions', route => route.fulfill({ json: { versions: [{ version: 3, size: 4096, createdAt: Date.now(), current: true }, { version: 2, size: 3900, createdAt: Date.now() - 3600_000, current: false }, { version: 1, size: 3000, createdAt: Date.now() - 86_400_000, current: false }] } }));
    await page.route('**/api/files/layout-ready/versions/2/content**', route => route.fulfill({ contentType: 'application/x-tinywebui-bytes', body: 'Earlier text of the notes' }));
    await openSidebarItem(page, shape, '#toggle-files');
    await page.getByRole('button', { name: 'Actions for reading-notes.txt' }).click();
    await page.getByRole('button', { name: 'Previous versions', exact: true }).click();
    await page.getByRole('heading', { name: 'Previous versions' }).waitFor();
    await page.screenshot({ path: join(OUT, `versions-dialog-${page.viewportSize().width}.png`) });
    await page.getByRole('button', { name: 'View version 2' }).click();
    await page.getByText('Earlier text of the notes').waitFor();
    const covered = await page.getByText('Earlier text of the notes').evaluate(el => { const r = el.getBoundingClientRect(); return !el.contains(document.elementFromPoint(r.x + 4, r.y + r.height / 2)); });
    if (covered) throw new Error('The viewer opens under the versions dialog');
    return true;
  } },
  { name: 'space delete file', run: async (page, shape) => { await mockLibrary(page); await openSidebarItem(page, shape, '#toggle-files'); await page.getByRole('button', { name: 'Actions for reading-notes.txt' }).click(); await page.getByRole('button', { name: 'Delete', exact: true }).click(); await page.getByRole('heading', { name: 'Delete file?' }).waitFor(); return true; } },
  { name: 'project use file', run: async (page, shape) => { await mockLibrary(page); await projectPage(page, shape); await page.getByRole('tab', { name: 'Files' }).click(); await page.getByRole('button', { name: 'Actions for reading-notes.txt' }).click(); await page.getByRole('button', { name: 'Use in chat' }).click(); await page.waitForFunction(() => document.querySelector('#input')?.value.includes('layout-ready')); if (!(await page.locator('.hello-folder-name').innerText()).includes('Research')) throw new Error('Project file did not start a chat in its project'); return true; } },
  { name: 'settings storage usage', run: async (page, shape) => {
    await page.route('**/api/storage/usage', route => route.fulfill({ json: { totalBytes: 6000, quotaBytes: 10000, r2Configured: true, byKind: [{ kind: 'pdf', localBytes: 2000, localCount: 2, r2Bytes: 4000, r2Count: 1 }] } }));
    await openSettings(page, shape); await selectSection(page, 'toggle-storage'); await page.locator('.storage-kind').first().waitFor(); await page.locator('.storage-kind').first().scrollIntoViewIfNeeded(); return true;
  } },
  { name: 'settings documents', run: async (page, shape) => { await openSettings(page, shape); await selectSection(page, 'toggle-documents'); await page.getByLabel('Reading model').waitFor(); return true; } },
  { name: 'files', run: async (page, shape) => { await openSidebarItem(page, shape, '#toggle-files'); return true; } },
  {
    name: 'file viewer',
    run: async (page, shape) => {
      await openSidebarItem(page, shape, '#toggle-files');
      await page.click('.files-main');
      await page.waitForSelector('dialog.viewer[open]', { timeout: 3000 });
      return true;
    }
  },
  { name: 'mcp', run: async (page, shape) => { await openSidebarItem(page, shape, '#toggle-mcp'); return true; } },
  { name: 'drawer', run: async (page, { narrow }) => { if (!narrow) return false; await page.click('#menu'); return true; } },
  // Every settings section, from the dialog's own rail.
  { name: 'settings', many: true }
];

async function selectSection(page, id) {
  const picker = page.locator('#settingsDialog .settings-picker');
  if (await picker.isVisible()) { await picker.click(); await page.locator(`.select-list [data-value="${id.slice('toggle-'.length)}"]`).click(); }
  else await page.locator('#' + id).click();
}

async function openSettings(page, shape) {
  await openSidebarItem(page, shape, '#account');
  if (await page.locator('#openSettings').isVisible()) await page.click('#openSettings');
  await page.waitForSelector('#settingsDialog[open]');
  await settle(page);
}

// ---------- the run ----------

async function launch() {
  const { chromium } = await import('playwright-core');
  // Last, Playwright's own headless shell (`npx playwright-core install chromium-headless-shell`):
  // WSL has no Chrome, and cannot drive the Windows one over Playwright's pipe.
  const tries = process.env.CHROME_PATH ? [{ executablePath: process.env.CHROME_PATH }] : [{ channel: 'chrome' }, { channel: 'chromium' }, { channel: 'msedge' }, {}];
  for (const opt of tries) {
    try { return await chromium.launch({ headless: true, ...opt }); } catch { /* the next one */ }
  }
  return null;
}

async function main() {
  if (!existsSync(join(REPO, 'dist', 'index.html'))) {
    console.error('layout: dist/ is missing; run `npm run build:web` first.');
    process.exit(1);
  }
  const browser = await launch();
  if (!browser) {
    console.log('layout: SKIPPED, no Chrome found (install Chrome, run `npx playwright-core install chromium-headless-shell`, or set CHROME_PATH to a Chromium build).');
    return;
  }
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const app = await startApp();
  const failures = [];
  let checked = 0;
  try {
    for (const size of SIZES) {
      if (onlySizes.length && !onlySizes.includes(`${size.width}x${size.height}`)) continue;
      const narrow = size.width <= SHELL;
      for (const collapsed of narrow ? [false] : [false, true]) {
        const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: narrow, reducedMotion: 'reduce' });
        if (collapsed) await ctx.addInitScript(([k]) => localStorage.setItem(k, '1'), [COLLAPSE_KEY]);
        const page = await ctx.newPage();
        await page.addInitScript(() => {
          class LayoutRecorder extends EventTarget {
            static isTypeSupported(type) { return type.startsWith('audio/webm'); }
            state = 'inactive';
            mimeType = 'audio/webm';
            ondataavailable = null;
            onstop = null;
            start() { this.state = 'recording'; }
            stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['audio'], { type: this.mimeType }) }); this.onstop?.(); this.dispatchEvent(new Event('stop')); }
          }
          Object.defineProperty(window, 'MediaRecorder', { value: LayoutRecorder });
          // A real MediaStream, so the waveform's AnalyserNode has samples: a quiet tone that swells and fades.
          Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
            const ctx = new AudioContext();
            const dest = ctx.createMediaStreamDestination();
            const gain = ctx.createGain();
            gain.gain.value = 0.2;
            const lfo = ctx.createOscillator();
            lfo.frequency.value = 1.5;
            const depth = ctx.createGain();
            depth.gain.value = 0.18;
            lfo.connect(depth);
            depth.connect(gain.gain);
            const tone = ctx.createOscillator();
            tone.frequency.value = 180;
            tone.connect(gain);
            gain.connect(dest);
            tone.start();
            lfo.start();
            ctx.resume().catch(() => {});
            return dest.stream;
          } });
        });
        await page.route('**/api/transcribe', async (route) => { await new Promise((resolve) => page.once('close', resolve)); await route.abort().catch(() => {}); });
        page.setDefaultTimeout(5000);
        const shape = { narrow, collapsed };
        const where = `${size.width}×${size.height} (${size.name}${narrow ? '' : collapsed ? ', sidebar collapsed' : ', sidebar open'})`;
        const tag = `${size.width}x${size.height}${collapsed ? '-collapsed' : ''}`;
        const check = async (state) => {
          await settle(page);
          const problems = await page.evaluate(audit);
          checked++;
          await page.screenshot({ path: join(OUT, `${tag}-${state.replace(/[^a-z0-9]+/gi, '-')}.png`) });
          for (const p of problems) failures.push(`${where} · ${state}: ${p}`);
        };
        for (const state of STATES) {
          if (onlyStates.length && !onlyStates.some((s) => state.name.includes(s))) continue;
          await page.evaluate(([k, v]) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch {} }, [WIDTH_KEY, state.narrowSide ? String(SIDE_MIN) : '']).catch(() => {});
          await page.goto(app.base + (state.path || '/'));
          await page.waitForSelector('.composer-model');
          if (state.path) await page.waitForSelector('#log .wrap');
          try {
            if (state.many) {
              await openSettings(page, shape);
              const items = page.locator('#settingsDialog .settings-rail-items .nav-item');
              for (let i = 0; i < await items.count(); i++) {
                const name = (await items.nth(i).textContent()).trim().replace(/\s+\d+$/, '');
                await selectSection(page, await items.nth(i).getAttribute('id'));
                await check(`settings: ${name}`);
              }
              continue;
            }
            if (await state.run(page, shape) === false) continue;
            await check(state.name);
          } catch (err) {
            failures.push(`${where} · ${state.name}: could not open (${String(err.message).split('\n').slice(0, process.env.LAYOUT_ERR_LINES ? 6 : 1).join(' | ')})`);
          } finally { await page.unroute(/\/api\/files(?:[/?]|$)/); await page.unroute(/\/api\/(documents|images)$/); await page.unroute('**/api/storage/usage'); await page.unroute('**/api/projects'); await page.unroute(/\/api\/projects(?:[/?]|$)/); }
        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
    // shutdown(), not close(): it also lets go of the database lock, and
    // Windows cannot remove a folder with an open file in it.
    await app.srv.shutdown();
    app.model.closeAllConnections();
    await new Promise(resolve => app.model.close(resolve));
    rmSync(app.dir, { recursive: true, force: true });
  }
  console.log(`layout: ${checked} states checked; screenshots in ${OUT}`);
  if (failures.length) {
    console.log(`\n${failures.length} problem${failures.length === 1 ? '' : 's'}:\n${failures.map((f) => `  ${f}`).join('\n')}`);
    process.exitCode = 1;
  } else console.log('layout: no problems found');
}

await main();
