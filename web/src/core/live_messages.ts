/** Data-channel messages for a live conversation. Text chunks are limited by
 * UTF-8 bytes, not JavaScript code units; never split a Unicode code point. */
export function liveTextChunks(text: string): string[] {
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let chunk = '', bytes = 0;
  for (const character of text) {
    const size = encoder.encode(character).length;
    if (bytes + size > 500) {
      chunks.push(chunk);
      chunk = '';
      bytes = 0;
    }
    chunk += character;
    bytes += size;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export function sessionContextMessages(text: string) {
  return liveTextChunks(text).map((part) => ({ type: 'session.context.append', content: [{ type: 'input_text', text: part }] }));
}

export function delegationContextMessages(id: string, result = 'Tools are unavailable in this conversation. Please answer the user yourself.') {
  // Slice by code point so the limit never leaves half of a surrogate pair.
  return liveTextChunks(Array.from(result).slice(0, 4000).join('')).map((text) => ({
    type: 'delegation.context.append', delegation_item_id: id, content: [{ type: 'input_text', text }]
  }));
}
