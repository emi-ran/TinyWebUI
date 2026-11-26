import { logger } from './log.ts';

/** Only structured provider error fields are considered; arbitrary response bodies stay private. */
export function cleanDiagnostic(value: string, secrets: string[] = []): string {
  let result = value;
  for (const secret of secrets) if (secret) result = result.split(secret).join('[redacted]');
  return result.replace(/bearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|pk|api[-_]?key|AIza)[-_][A-Za-z0-9_*.-]+/gi, '[redacted]')
    .replace(/\bAIza[A-Za-z0-9_*.-]+/g, '[redacted]')
    .replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

export async function httpReason(response: Response, secrets: string[]): Promise<string> {
  let detail = '';
  try {
    const reader = response.body?.getReader();
    if (reader) {
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        while (size < 16384) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length; if (size > 16384) break; chunks.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const envelope: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
      if (envelope && typeof envelope === 'object' && 'error' in envelope) {
        const error = envelope.error;
        if (typeof error === 'string') detail = cleanDiagnostic(error, secrets);
        else if (error && typeof error === 'object') {
          const fields = error as { code?: unknown; message?: unknown; status?: unknown };
          const code = fields.code ?? fields.status;
          const parts = [String(code) === String(response.status) ? undefined : code, fields.message].filter((x): x is string | number => typeof x === 'string' || typeof x === 'number');
          detail = cleanDiagnostic(parts.join(': '), secrets);
        }
      }
    }
  } catch { /* Keep the status when the error body cannot be read or parsed. */ }
  return `HTTP ${response.status}${detail ? `: ${detail}` : ''}`;
}

export function transportReason(error: unknown): string {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return error.name === 'TimeoutError' ? 'timeout' : 'request aborted';
  const cause = error instanceof Error ? error.cause : null;
  const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(cause.code) ? cause.code : '';
  return `network error${code ? ` (${code})` : ''}`;
}

export function diagnosticContext(url: URL, model: string, secrets: string[]): string {
  return `model=${cleanDiagnostic(model, secrets)} endpoint=${cleanDiagnostic(url.host + url.pathname, secrets)}`;
}

export function outageLogger(area: string) {
  const log = logger(area); let last: string | null = null;
  return {
    failure(reason: string, dedupeKey = reason) { if (dedupeKey !== last) { last = dedupeKey; log.warn(reason); } },
    recovery() { if (last !== null) { last = null; log.info('Provider recovered'); } }
  };
}
