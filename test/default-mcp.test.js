// A new install has no default MCP servers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createConfigSource } from '../server/config/config.ts';
import { isBundled, isRetiredTinyContext, isRetiredTinySearch, TINYCONTEXT, TINYSEARCH } from '../server/config/bundled.ts';
import { McpHub } from '../server/mcp.ts';
import { serversIdentityProblems } from '../server/access/mcp_identity.ts';
import { serveProblems } from '../server/mcp_serve.ts';

const fresh = () => mkdtempSync(join(tmpdir(), 'twui-default-mcp-'));
const valid = (servers) => [...serversIdentityProblems(servers), ...Object.entries(servers).flatMap(([n, s]) => serveProblems(n, s))];

test('no mcp.json starts empty in every auth mode', () => {
  for (const authMode of ['multiuser', 'trusted-header', 'local']) {
    const source = createConfigSource({ configFile: join(fresh(), 'tinywebui.config.json'), config: { authMode } });
    const servers = source.loadMcpServers();
    assert.deepEqual(servers, {});
    assert.deepEqual(valid(servers), []);
    assert.deepEqual(JSON.parse(source.readMcpFile()).mcpServers, servers);
  }
});

test('a served server\'s secret is generated once and kept in the secrets file', () => {
  const dir = fresh();
  const source = createConfigSource({ configFile: join(dir, 'tinywebui.config.json') });
  assert.equal(source.dataDir(), dir);
  const first = source.mcpSecret('tinycontext', 'TINYCONTEXT_TENANT_SECRET');
  assert.match(first, /^[0-9a-f]{64}$/);
  const again = createConfigSource({ configFile: join(dir, 'tinywebui.config.json') });
  assert.equal(again.mcpSecret('tinycontext', 'TINYCONTEXT_TENANT_SECRET'), first, 'stable across restarts');
  assert.notEqual(again.mcpSecret('other', 'TINYCONTEXT_TENANT_SECRET'), first, 'one per server');
  const stored = JSON.parse(readFileSync(again.secretsPath(), 'utf8'));
  assert.equal(stored.mcp.tinycontext.TINYCONTEXT_TENANT_SECRET, first);
});

test('any mcp.json, even an empty one, replaces the defaults', () => {
  const dir = fresh();
  writeFileSync(join(dir, 'mcp.json'), '{ "mcpServers": {} }\n');
  const source = createConfigSource({ configFile: join(dir, 'tinywebui.config.json') });
  assert.deepEqual(source.loadMcpServers(), {});
});

test('servers set in code replace the defaults', () => {
  const source = createConfigSource({ configFile: false, mcpServers: {} });
  assert.deepEqual(source.loadMcpServers(), {});
});

test('custom servers are not classified as bundled', () => {
  assert.equal(isBundled({ command: 'uvx', args: ['--from', TINYSEARCH, 'tinysearch'] }), false);
  assert.equal(isBundled({ url: 'https://example.com/mcp' }), false);
});

test('only an unchanged former TinyContext default is retired without starting it', async () => {
  const env = {
    TINYCONTEXT_MANAGEMENT: 'on', TINYCONTEXT_CONFIG_PATH: '${TINYWEBUI_DATA_DIR}/mcp/tinycontext/context_config.json',
    TINYCONTEXT_MODELS_DIR: '${TINYWEBUI_DATA_DIR}/mcp/tinycontext/models',
    TINYCONTEXT_MEMORY_DB_PATH: '${TINYWEBUI_DATA_DIR}/mcp/tinycontext/memories.db'
  };
  const local = { command: 'uvx', args: ['--python', '3.12', '--from', TINYCONTEXT, 'tinycontext'], env };
  const hosted = { ...local, env: { ...env, TINYCONTEXT_TENANCY: 'proxy-header',
    TINYCONTEXT_TRUSTED_USER_HEADER: 'X-TinyContext-User-Id', TINYCONTEXT_TENANT_STORE_DIR: '${TINYWEBUI_DATA_DIR}/mcp/tinycontext/tenants',
    TINYCONTEXT_TRUSTED_PROXY_CIDRS: '127.0.0.1/32' },
    serve: { proxyToken: { env: 'TINYCONTEXT_TRUSTED_PROXY_TOKEN', header: 'X-TinyContext-Proxy-Token' },
      managementToken: 'TINYCONTEXT_MANAGEMENT_TOKEN', secrets: ['TINYCONTEXT_TENANT_SECRET'] },
    identity: { header: 'X-TinyContext-User-Id' } };
  for (const spec of [local, hosted]) {
    assert.ok(isRetiredTinyContext('tinycontext', spec));
    assert.equal(isRetiredTinyContext('custom', spec), false);
    assert.equal(isRetiredTinyContext('tinycontext', { ...spec, env: { ...spec.env, CUSTOM: 'yes' } }), false);
    const custom = new McpHub({ tinycontext: { ...spec, env: { ...spec.env, CUSTOM: 'yes' } } });
    let attached = false;
    custom.attach = async () => { attached = true; };
    await custom.connect();
    assert.equal(attached, true, 'modified server is still connected');
    assert.notEqual(custom.inventory().servers[0].status, 'retired');
    await custom.close();
    const hub = await new McpHub({ tinycontext: spec }).connect();
    assert.equal(hub.inventory().servers[0].status, 'retired');
    assert.equal(hub.inventory().servers[0].bundled, true);
    assert.equal(hub.inventory().servers[0].retry, null);
    assert.match(hub.inventory().servers[0].error, /retired/);
    assert.equal(await hub.retry('tinycontext'), false);
    assert.equal(hub.errors.length, 0);
    await hub.close();
  }
});

test('only unchanged former TinySearch defaults are retired without starting', async () => {
  const env = {
    TINYSEARCH_MANAGEMENT: 'on', TINYSEARCH_CONFIG_PATH: '${TINYWEBUI_DATA_DIR}/mcp/tinysearch/tinysearch_config.json',
    TINYSEARCH_MODELS_DIR: '${TINYWEBUI_DATA_DIR}/mcp/tinysearch/models',
    TINYSEARCH_ACTIVITY_DB: '${TINYWEBUI_DATA_DIR}/mcp/tinysearch/activity.db'
  };
  const local = { command: 'uvx', args: ['--python', '3.12', '--from', TINYSEARCH, 'tinysearch'], env };
  const hosted = { ...local, env: { ...env, TINYSEARCH_TRUSTED_USER_HEADER: 'X-TinySearch-User-Id',
    TINYSEARCH_TRUSTED_PROXY_CIDRS: '127.0.0.1/32' },
    serve: { proxyToken: { env: 'TINYSEARCH_TRUSTED_PROXY_TOKEN', header: 'X-TinySearch-Proxy-Token' },
      managementToken: 'TINYSEARCH_MANAGEMENT_TOKEN' }, identity: { header: 'X-TinySearch-User-Id' } };
  for (const spec of [local, hosted]) {
    assert.ok(isRetiredTinySearch('tinysearch', spec));
    assert.ok(isRetiredTinySearch('tinysearch', { ...spec, env: Object.fromEntries(Object.entries(spec.env).reverse()) }));
    assert.equal(isRetiredTinySearch('custom', spec), false);
    assert.equal(isRetiredTinySearch('tinysearch', { ...spec, env: { ...spec.env, CUSTOM: 'yes' } }), false);
    assert.equal(isRetiredTinySearch('tinysearch', { ...spec, args: [...spec.args, '--extra'] }), false);
    for (const [name, entry] of [['custom', spec], ['tinysearch', { ...spec, env: { ...spec.env, CUSTOM: 'yes' } }]]) {
      const custom = new McpHub({ [name]: entry });
      let attached = false;
      custom.attach = async () => { attached = true; };
      await custom.connect();
      assert.equal(attached, true);
      assert.notEqual(custom.inventory().servers[0].status, 'retired');
      assert.equal(custom.inventory().servers[0].bundled, false);
      await custom.close();
    }
    const hub = await new McpHub({ tinysearch: spec }).connect();
    const row = hub.inventory().servers[0];
    assert.equal(row.status, 'retired');
    assert.equal(row.bundled, true);
    assert.equal(row.retry, null);
    assert.match(row.error, /TinySearch.*retired/);
    assert.equal(await hub.retry('tinysearch'), false);
    assert.equal(hub.errors.length, 0);
    await hub.close();
  }
});
