/** Prepare assistant Markdown for speech without reading code or destinations. */
export function speakableText(markdown: string): string {
  return markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*(?:\n|$)/gm, ' ')
    .replace(/^(?: {4}|\t).*$/gm, ' ')
    .replace(/`+[^`\n]*`+/g, ' ')
    .replace(/!?\[[^\]]*\]\(cite:[^)]*\)/gi, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/\[\^?\d+(?:\s*[,–-]\s*\d+)*\]/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[*_~#>|]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

// The speech endpoint takes at most 4096 characters per request; stay under it.
export const SPEECH_CHUNK_LIMIT = 4000;

/**
 * An answer that fits the endpoint's limit is one chunk: spoken in one piece,
 * no seams. Only a longer one is split, at sentence ends (a sentence longer
 * than the limit on words, a word longer than it by length), so every chunk
 * stays bounded.
 */
export function speechChunks(text: string, limit = SPEECH_CHUNK_LIMIT): string[] {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Chunk limit must be positive.');
  const whole = text.replace(/\s+/g, ' ').trim();
  if (!whole) return [];
  if (whole.length <= limit) return [whole];
  const chunks: string[] = [];
  let current = '';
  const flush = () => { if (current) { chunks.push(current); current = ''; } };
  for (const raw of whole.match(/[^.!?]+(?:[.!?]+|$)/g) ?? []) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (sentence.length <= limit - (current ? current.length + 1 : 0)) {
      current += (current ? ' ' : '') + sentence;
      continue;
    }
    flush();
    if (sentence.length <= limit) { current = sentence; continue; }
    for (const word of sentence.split(' ')) {
      let rest = word;
      while (rest.length > limit) {
        flush();
        chunks.push(rest.slice(0, limit));
        rest = rest.slice(limit);
      }
      if (!rest) continue;
      if (current && current.length + 1 + rest.length > limit) flush();
      current += (current ? ' ' : '') + rest;
    }
  }
  flush();
  return chunks;
}
