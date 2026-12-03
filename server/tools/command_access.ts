import { networkInterfaces } from 'node:os';
import { ipInCidrs } from '../access/auth.ts';
import type { Config } from '../config/config.ts';

/** The sandbox shares the network namespace, including the server's own socket. */
export function commandAuthRisk(cfg: Pick<Config, 'authMode' | 'trustedProxyCidrs'>, addresses?: string[]): string | null {
  if (cfg.authMode === 'local') return 'local authentication permits unauthenticated access to the server';
  if (cfg.authMode !== 'trusted-header') return null;
  try {
    const own = addresses ?? Object.values(networkInterfaces()).flatMap(items => (items ?? []).map(item => item.address));
    if (!own.length) return 'host network addresses could not be checked';
    const ranges = cfg.trustedProxyCidrs;
    if (ranges.some(cidr => ipInCidrs(cidr.split('/')[0], ['127.0.0.0/8'])) ||
        ['127.0.0.1', '::1', ...own].some(ip => ipInCidrs(ip.split('%')[0], ranges))) {
      return 'trusted proxy ranges include loopback or an address of this host';
    }
    return null;
  } catch { return 'trusted proxy addresses could not be checked'; }
}
