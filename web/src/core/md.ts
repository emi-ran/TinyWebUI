// The page's only producers of HTML from outside text, and the only HTML that
// may reach v-html (chat/Markdown.vue, and the sidebar's search snippets).
//
// Markdown is read by marked (CommonMark and GFM: loose and nested lists,
// numbered lists that start past 1, tables, task lists), because a hand-rolled
// reader kept meeting list shapes models write all the time. marked does not
// sanitise, so its output is held to the old rule here instead: raw HTML in
// the text is shown as text, never parsed; only http(s), mailto, anchor and
// same-site links become anchors; images become links (the CSP would block an
// outside image anyway). Text and code are escaped by marked and by the
// renderers below. test/markdown.test.js is the injection suite that keeps it so.
import { Marked, type Token, type Tokens, type TokensList } from 'marked';
import type { KatexOptions } from 'katex';
import { parseCitation } from '../../../shared/citation.ts';

let katexRender: ((text: string, options: KatexOptions) => string) | undefined;
let mathLoading: Promise<void> | undefined;
export function loadMath(): Promise<void> {
  return mathLoading ??= import('katex').then((module) => { katexRender = module.default.renderToString; });
}
const MATH = /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|\$(?!\s|\d[\d,.]*(?:\s+[^$\n]*?)?\s+\$\d)([^\n$]*?\S)\$)/;
function mathAt(text: string): { raw: string; text: string; display: boolean } | null {
  const match = MATH.exec(text);
  return match ? { raw: match[0], text: match[1] ?? match[2] ?? match[3] ?? match[4], display: match[1] !== undefined || match[2] !== undefined } : null;
}
export function hasMath(src: unknown): boolean {
  return tokensHaveMath(marked.lexer(String(src ?? '')));
}
function tokensHaveMath(tokens: Token[]): boolean {
  let found = false;
  marked.walkTokens(tokens, (token) => { if (token.type === 'math') found = true; });
  return found;
}
function mathHtml(text: string, display: boolean): string {
  if (!katexRender) return esc(text);
  // KaTeX paints its error text with an inline style (the CSP forbids those); the
  // stylesheet's .katex-error colour does the same job. Only attributes are touched.
  return katexRender(text, { output: 'mathml', displayMode: display, trust: false, throwOnError: false, maxExpand: 1000, maxSize: 20 })
    .replace(/(<[^>]*?)\sstyle="[^"]*"/g, '$1');
}
/** Plain text with only inline math interpreted, for card bodies. */
export function renderInlineMath(src: string): string {
  let result = '';
  for (let i = 0; i < src.length;) {
    const match = mathAt(src.slice(i));
    if (match && !match.display) { result += mathHtml(match.text, false); i += match.raw.length; }
    else { result += esc(src[i]); i++; }
  }
  return result;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => (
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]
));

const SAFE_HREF = /^(https?:|mailto:|#|\/(?!\/))/i;
// The raw form is for the app's own fetches: it sends no name, so a clicked
// link would save as "content" with no extension.
const OWN_FILE = /^(\/api\/files\/[\w-]+(?:\/versions\/\d+)?\/content)(?:\?raw=1)?$/;
const anchor = (href: string, inner: string) => `<a href="${esc(href.replace(OWN_FILE, '$1'))}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
export function hideIncompleteCitation(text: string): string {
  return text.replace(/\[([^\]\n]*)\]\((?:c|ci|cit|cite|cite:[^\s)]*)$/i, '$1');
}

const marked = new Marked({
  gfm: true,
  // A single newline is a line break: chat models write lines, not reflowed prose.
  breaks: true,
  renderer: {
    // Raw HTML, block or inline, is text. Nothing a model writes becomes markup.
    html({ text }: Tokens.HTML | Tokens.Tag) { return esc(text); },
    link({ href, tokens }: Tokens.Link) {
      const inner = this.parser.parseInline(tokens);
      const cite = parseCitation(href);
      if (cite) return `<button type="button" class="citation" data-cite-kind="${cite.kind}" data-cite-id="${cite.id}" data-cite-page="${cite.page}" title="Open source, page ${cite.page}" aria-label="Open source, page ${cite.page}"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6zM14 3v4h4"/></svg>${inner}</button>`;
      return SAFE_HREF.test(href) ? anchor(href, inner) : inner;
    },
    image({ href, text }: Tokens.Image) {
      const label = esc(text || href);
      // Our own files may show as pictures; outside images stay links.
      const own = OWN_FILE.exec(href)?.[1];
      if (own) return anchor(own, `<img class="md-image" src="${esc(own)}" alt="${label}">`);
      return SAFE_HREF.test(href) ? anchor(href, label) : label;
    },
    code({ text, lang }: Tokens.Code) {
      return `<pre data-lang="${esc((lang || '').trim())}"><code>${esc(text)}</code></pre>`;
    }
  }
});
marked.use({ extensions: [{
  name: 'math', level: 'inline',
  start(src) { return src.search(/\$|\\[([]/); },
  tokenizer(src) { const match = mathAt(src); return match ? { type: 'math', ...match } : undefined; },
  renderer(token) { return `<span class="${token.display ? 'math-block' : 'math-inline'}">${mathHtml(String(token.text), Boolean(token.display))}</span>`; }
}] });

type Links = TokensList['links'];
type Lexed = { text: string, tokens: Token[], links: Links };
/** What each cache's text was last read as, so a streaming answer is read again only from its end. */
const lexed = new WeakMap<Map<string, string>, Lexed>();
/** Blocks read again at the end of a grown text: appending can still change the last ones (a list item, a setext underline). */
const REREAD = 2;

/**
 * The top-level blocks of the text, as marked reads them, blank space dropped.
 * When the text only grew since `cache` last saw it, the blocks before its
 * last few are kept and only the rest is read again: reading the whole answer
 * every frame cost several times what the old hand-rolled reader did.
 */
export function markdownTokens(src: unknown, cache: Map<string, string>): { tokens: Token[], links: Links } {
  // A lone \r is a line break too: a stream can be cut between the \r and \n of a CRLF.
  const text = String(src ?? '').replace(/\r\n?/g, '\n');
  const prev = lexed.get(cache);
  let reused: Lexed | null = null;
  // Counted in blocks, not blank space: "1. a", a blank line, then "2" becomes one list once the "." arrives.
  let cut = prev ? prev.tokens.length : 0;
  for (let seen = 0; prev && cut > 0 && seen < REREAD;) if (prev.tokens[--cut].type !== 'space') seen++;
  if (prev && cut > 0 && text.startsWith(prev.text)) {
    const keep = prev.tokens.slice(0, cut);
    const head = keep.map((t) => t.raw).join('');
    // Only where the kept blocks spell out the start of the text exactly; otherwise read it all.
    if (text.startsWith(head)) {
      const tail = marked.lexer(text.slice(head.length));
      reused = { text, tokens: [...keep, ...tail], links: { ...prev.links, ...tail.links } };
    }
  }
  const next: Lexed = reused ?? (() => { const all = marked.lexer(text); return { text, tokens: [...all], links: all.links }; })();
  lexed.set(cache, next);
  return { tokens: next.tokens.filter((t) => t.type !== 'space'), links: next.links };
}

/** Reuse the streaming lexer rather than reading the full answer a second time. */
export function hasCachedMath(src: unknown, cache: Map<string, string>): boolean {
  return tokensHaveMath(markdownTokens(src, cache).tokens);
}

function renderToken(token: Token, links: Links): string {
  // The parser looks up reference-style links ([x][1]) on the list it is given.
  // marked puts a newline after every block tag (</li>\n<li>); each would be a
  // blank text node, a third of a long answer's DOM. Text and code are escaped,
  // so a > and < with only newlines between them are always two tags.
  return marked.parser(Object.assign([token], { links })).trim().replace(/>\n+</g, '><');
}

export function renderMarkdownToken(token: Token, links: Links, cache: Map<string, string>): string {
  const key = `${token.type}\n${token.raw}`;
  const html = cache.get(key) ?? renderToken(token, links);
  cache.set(key, html);
  return html;
}

export function renderMarkdown(src: unknown): string {
  return renderBlocks(src, new Map()).join('\n');
}

/**
 * The text as HTML, one string per top-level block, reusing `cache` for every
 * block already rendered (keyed by its type and source) and replacing its
 * contents with this text's blocks. While an answer streams only its last
 * block changes, so only that one is rendered again, and Markdown.vue leaves
 * the DOM of the finished ones alone.
 */
export function renderBlocks(src: unknown, cache: Map<string, string>): string[] {
  const { tokens, links } = markdownTokens(src, cache);
  const seen = new Map<string, string>();
  const out = tokens.map((token) => {
    const key = `${token.type}\n${token.raw}`;
    const html = seen.get(key) ?? cache.get(key) ?? renderToken(token, links);
    seen.set(key, html);
    return html;
  });
  cache.clear();
  for (const [k, v] of seen) cache.set(k, v);
  return out;
}

/** Turns the search index's ‹...› markers into <mark>, escaping everything else. */
export function markSnippet(raw: unknown): string {
  return String(raw).split('‹').map((chunk, i) => {
    if (i === 0) return esc(chunk);
    const at = chunk.indexOf('›');
    if (at === -1) return esc('‹' + chunk); // an unmatched marker -- show it plainly rather than eat it
    return `<mark>${esc(chunk.slice(0, at))}</mark>${esc(chunk.slice(at + 1))}`;
  }).join('');
}
