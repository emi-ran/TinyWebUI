import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../server/server.ts';

test('project routes validate names, scoping and explicit file disposition', async () => {
  const srv = await start({ port: 0, host: '127.0.0.1', configFile: false, mcpServers: {}, dbPath: ':memory:', config: { authMode: 'local', retrieval: { mode: 'lexical' } } });
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const call = async (path: string, method = 'GET', body?: unknown) => {
      const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, data: await res.json() as any };
    };
    assert.equal((await call('/api/projects', 'POST', { name: ' ' })).status, 400);
    const made = await call('/api/projects', 'POST', { name: '  Alpha  ', memoryMode: 'isolated', prompt: 'Be concise.' });
    assert.equal(made.status, 200); assert.equal(made.data.project.name, 'Alpha');
    assert.equal(made.data.project.memoryMode, 'isolated');
    const id = made.data.project.id as string;
    assert.equal((await call('/api/projects', 'POST', { name: 'Alpha' })).status, 409);
    assert.equal((await call('/api/folders', 'POST', { name: ' Alpha ' })).status, 409);
    assert.equal((await call(`/api/projects/${id}`, 'PATCH', { name: ' ' })).status, 400);
    assert.equal((await call(`/api/projects/${id}`, 'DELETE')).status, 400);
    assert.equal((await call(`/api/projects/${id}?files=move`, 'DELETE')).status, 200);
    assert.equal((await call(`/api/projects/${id}?files=delete`, 'DELETE')).status, 404);
  } finally { await srv.shutdown(); }
});

test('a memory edit replies with its project, like the list does', async () => {
  const { Store } = await import('../server/store/index.ts');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { rmSync } = await import('node:fs');
  const { randomUUID } = await import('node:crypto');
  const dbPath = join(tmpdir(), `tinywebui-route-${randomUUID()}.db`);
  const seed = new Store(dbPath);
  const project = seed.projects.create('Alpha', null)!;
  const memory = seed.memories.save('project fact', 'episodic', null, { projectId: project.id }).memory;
  seed.close();
  const srv = await start({ port: 0, host: '127.0.0.1', configFile: false, mcpServers: {}, dbPath, config: { authMode: 'local', retrieval: { mode: 'lexical' } } });
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const res = await fetch(`${base}/api/memories/${memory.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'edited fact' }) });
    assert.equal(res.status, 200);
    const body = await res.json() as any;
    assert.equal(body.memory.content, 'edited fact');
    assert.equal(body.memory.projectId, project.id);
    assert.equal(body.memory.projectName, 'Alpha');
    const listed = await (await fetch(`${base}/api/memories`)).json() as any;
    assert.deepEqual(listed.memories.find((m: any) => m.id === memory.id), body.memory);
  } finally {
    await srv.shutdown();
    for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
  }
});
