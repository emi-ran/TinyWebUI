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

/** Split on sentence boundaries and then words, keeping every chunk bounded. */
export function speechChunks(text: string, limit = 300): string[] {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Chunk limit must be positive.');
  const chunks: string[] = [];
  let current = '';
  for (const sentence of text.match(/[^.!?]+(?:[.!?]+|$)/g) ?? []) {
    for (const word of sentence.trim().split(/\s+/)) {
      if (!word) continue;
      let rest = word;
      while (rest.length > limit) {
        if (current) { chunks.push(current); current = ''; }
        chunks.push(rest.slice(0, limit));
        rest = rest.slice(limit);
      }
      if (!rest) continue;
      if (current && current.length + 1 + rest.length > limit) { chunks.push(current); current = ''; }
      current += (current ? ' ' : '') + rest;
    }
    if (current && /[.!?]$/.test(current)) { chunks.push(current); current = ''; }
  }
  if (current) chunks.push(current);
  return chunks;
}
