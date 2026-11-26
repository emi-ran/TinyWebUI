/** Classification of current and retired built-in MCP server configurations.
 * Keep config.ts type-only: it captures configuration paths when loaded.
 */
import type { McpServerSpec } from './config.ts';

// Former default package requirements, retained for exact retirement matching.
export const TINYSEARCH = 'tinysuite-search[server]>=0.6.8';
export const TINYCONTEXT = 'tinysuite-context[server]>=0.5.4';

/** No MCP servers are currently bundled. */
export function isBundled(_spec: McpServerSpec): boolean {
  return false;
}

const canonical = (value: unknown): string => JSON.stringify(value, (_key, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);

export function isRetiredTinySearch(name: string, spec: McpServerSpec): boolean {
  if (name !== 'tinysearch') return false;
  const data = (...parts: string[]) => ['${TINYWEBUI_DATA_DIR}', 'mcp', ...parts].join('/');
  const base = {
    command: 'uvx', args: ['--python', '3.12', '--from', TINYSEARCH, 'tinysearch'],
    env: { TINYSEARCH_MANAGEMENT: 'on', TINYSEARCH_CONFIG_PATH: data('tinysearch', 'tinysearch_config.json'),
      TINYSEARCH_MODELS_DIR: data('tinysearch', 'models'), TINYSEARCH_ACTIVITY_DB: data('tinysearch', 'activity.db') }
  };
  const hosted = {
    ...base, env: { ...base.env, TINYSEARCH_TRUSTED_USER_HEADER: 'X-TinySearch-User-Id',
      TINYSEARCH_TRUSTED_PROXY_CIDRS: '127.0.0.1/32' },
    serve: { proxyToken: { env: 'TINYSEARCH_TRUSTED_PROXY_TOKEN', header: 'X-TinySearch-Proxy-Token' },
      managementToken: 'TINYSEARCH_MANAGEMENT_TOKEN' },
    identity: { header: 'X-TinySearch-User-Id' }
  };
  const actual = canonical(spec);
  return actual === canonical(base) || actual === canonical(hosted);
}

// Match only the exact former defaults; renamed, modified and custom servers
// remain under their owner's control. Object key order in JSON is irrelevant.
export function isRetiredTinyContext(name: string, spec: McpServerSpec): boolean {
  if (name !== 'tinycontext') return false;
  const data = (...parts: string[]) => ['${TINYWEBUI_DATA_DIR}', 'mcp', ...parts].join('/');
  const base = {
    command: 'uvx', args: ['--python', '3.12', '--from', TINYCONTEXT, 'tinycontext'],
    env: {
      TINYCONTEXT_MANAGEMENT: 'on', TINYCONTEXT_CONFIG_PATH: data('tinycontext', 'context_config.json'),
      TINYCONTEXT_MODELS_DIR: data('tinycontext', 'models'), TINYCONTEXT_MEMORY_DB_PATH: data('tinycontext', 'memories.db')
    }
  };
  const hosted = {
    ...base,
    env: { ...base.env, TINYCONTEXT_TENANCY: 'proxy-header', TINYCONTEXT_TRUSTED_USER_HEADER: 'X-TinyContext-User-Id',
      TINYCONTEXT_TENANT_STORE_DIR: data('tinycontext', 'tenants'), TINYCONTEXT_TRUSTED_PROXY_CIDRS: '127.0.0.1/32' },
    serve: { proxyToken: { env: 'TINYCONTEXT_TRUSTED_PROXY_TOKEN', header: 'X-TinyContext-Proxy-Token' },
      managementToken: 'TINYCONTEXT_MANAGEMENT_TOKEN', secrets: ['TINYCONTEXT_TENANT_SECRET'] },
    identity: { header: 'X-TinyContext-User-Id' }
  };
  const actual = canonical(spec);
  return actual === canonical(base) || actual === canonical(hosted);
}
