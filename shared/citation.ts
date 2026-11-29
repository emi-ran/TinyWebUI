export type Citation = { kind: 'file' | 'document'; id: string; page: number };

export function parseCitation(href: string): Citation | null {
  const match = /^cite:(file|document)\/([A-Za-z0-9_-]{1,128})#page=([1-9][0-9]{0,5})$/.exec(href);
  if (!match) return null;
  return { kind: match[1] as Citation['kind'], id: match[2], page: Number(match[3]) };
}

/** Remove private citation destinations from copied or exported Markdown. */
export function citationLabels(text: string): string {
  return text.replace(/\[([^\]\n]*)\]\(cite:[^\s)]*\)/gi, '$1');
}
