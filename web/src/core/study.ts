import type { Token, Tokens } from 'marked';
import { markdownTokens, renderMarkdownToken } from './md.ts';

export type StudyCard = { label: string; body: string; tone?: 'note' | 'warning' };
export type StudyQuiz = { title?: string; submitLabel?: string; questions: { question: string; options: string[]; answer: number; explanation?: string }[] };
export type StudyBlock =
  | { type: 'markdown'; html: string }
  | { type: 'code'; text: string; lang: string }
  | { type: 'svg'; text: string; title: string }
  | { type: 'cards'; cards: StudyCard[] }
  | { type: 'quiz'; quiz: StudyQuiz }
  | { type: 'quote'; blocks: StudyBlock[] }
  | { type: 'list'; ordered: boolean; start: number; items: StudyBlock[][] }
  | { type: 'pending'; kind: 'svg' | 'cards' | 'quiz' };

const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export function parseCards(text: string): StudyCard[] | null {
  try {
    const data: unknown = JSON.parse(text);
    if (!object(data) || !Array.isArray(data.cards) || data.cards.length < 1 || data.cards.length > 4) return null;
    const cards: StudyCard[] = [];
    for (const card of data.cards) {
      if (!object(card) || typeof card.label !== 'string' || typeof card.body !== 'string' || (card.tone !== undefined && card.tone !== 'note' && card.tone !== 'warning')) return null;
      cards.push({ label: card.label, body: card.body, ...(card.tone ? { tone: card.tone } : {}) });
    }
    return cards;
  } catch { return null; }
}
export function parseQuiz(text: string): StudyQuiz | null {
  try {
    const data: unknown = JSON.parse(text);
    if (!object(data) || (data.title !== undefined && typeof data.title !== 'string') || (data.submitLabel !== undefined && typeof data.submitLabel !== 'string') || !Array.isArray(data.questions) || data.questions.length < 1 || data.questions.length > 20) return null;
    const questions: StudyQuiz['questions'] = [];
    for (const q of data.questions) {
      if (!object(q) || typeof q.question !== 'string' || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6 || !q.options.every((x: unknown) => typeof x === 'string') || typeof q.answer !== 'number' || !Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length || (q.explanation !== undefined && typeof q.explanation !== 'string')) return null;
      questions.push({ question: q.question, options: q.options, answer: q.answer, ...(q.explanation !== undefined ? { explanation: q.explanation } : {}) });
    }
    return { ...(data.title !== undefined ? { title: data.title } : {}), ...(data.submitLabel !== undefined ? { submitLabel: data.submitLabel } : {}), questions };
  } catch { return null; }
}
export function parseSvg(text: string): { text: string; title: string } | null {
  if (new TextEncoder().encode(text).length > 200_000 || !/^\s*<svg\b/i.test(text) || !/<\/svg>\s*$/i.test(text) || /<!DOCTYPE|<!ENTITY|<script\b|<foreignObject\b|\bon\w+\s*=|(?:href|src)\s*=\s*["']\s*(?!#|data:)[^"']|url\(\s*["']?\s*(?!#)[^)]+/i.test(text)) return null;
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') return null;
  }
  const withNamespace = /<svg\b[^>]*\bxmlns\s*=/i.test(text) ? text : text.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  const title = /<title\b[^>]*>([^<]*)<\/title>/i.exec(text)?.[1] || 'SVG';
  return { text: withNamespace, title };
}

export function parseStudyBlocks(src: unknown, cache: Map<string, string> = new Map(), streaming = true): StudyBlock[] {
  const { tokens, links } = markdownTokens(src, cache);
  const keep = new Set<string>();
  // Leave ordinary lists and quotations to marked. Split only containers that
  // actually contain a code block, so their interactive children keep their
  // place and identity while later text streams in.
  function containsCode(token: Token): boolean {
    if (token.type === 'code') return true;
    // marked's generic extension token prevents discriminated narrowing here;
    // these are built-in tokens produced by its own lexer.
    if (token.type === 'blockquote') return (token as Tokens.Blockquote).tokens.some(containsCode);
    if (token.type === 'list') return (token as Tokens.List).items.some((item) => item.tokens.some(containsCode));
    return false;
  }
  function convert(token: Token): StudyBlock {
    if (token.type === 'blockquote' && containsCode(token)) return { type: 'quote', blocks: convertAll((token as Tokens.Blockquote).tokens) };
    if (token.type === 'list' && containsCode(token)) {
      const list = token as Tokens.List;
      return { type: 'list', ordered: list.ordered, start: typeof list.start === 'number' ? list.start : 1, items: list.items.map((item) => convertAll(item.tokens)) };
    }
    if (token.type !== 'code') {
      keep.add(`${token.type}\n${token.raw}`);
      return { type: 'markdown', html: renderMarkdownToken(token, links, cache) };
    }
    const code = token as Tokens.Code;
    const lang = (code.lang || '').trim().split(/\s+/)[0].toLowerCase();
    const kind = lang === 'svg' || lang === 'cards' || lang === 'quiz' ? lang : null;
    if (kind && /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/.test(code.raw)) {
      const match = /^ {0,3}(`{3,}|~{3,})/.exec(code.raw);
      const fence = match?.[1] || '```';
      const closed = new RegExp(`(?:^|\\n) {0,3}${fence[0]}{${fence.length},}\\s*$`).test(code.raw);
      if (!closed) return streaming ? { type: 'pending', kind } : { type: 'code', text: code.text, lang };
      if (kind === 'svg') { const svg = parseSvg(code.text); if (svg) return { type: 'svg', ...svg }; }
      if (kind === 'cards') { const cards = parseCards(code.text); if (cards) return { type: 'cards', cards }; }
      if (kind === 'quiz') { const quiz = parseQuiz(code.text); if (quiz) return { type: 'quiz', quiz }; }
    }
    return { type: 'code', text: code.text, lang: lang || 'text' };
  }
  function convertAll(items: Token[]): StudyBlock[] { return items.filter((token) => token.type !== 'space').map(convert); }
  const parts = convertAll(tokens);
  for (const key of cache.keys()) if (!keep.has(key)) cache.delete(key);
  return parts;
}
