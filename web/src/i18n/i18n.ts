/**
 * Interface language: English source strings are the keys, Turkish is a lookup.
 * The device language decides until the person picks one; changing it reloads
 * the page, so nothing here needs to be reactive.
 */
import tr from './tr/index.ts';

export type Lang = 'en' | 'tr';
const KEY = 'peyk.lang';

function read(): Lang {
  if (typeof window === 'undefined') return 'en'; // tests in Node
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'tr') return saved;
  } catch { /* private mode: follow the device */ }
  return navigator.language?.toLowerCase().startsWith('tr') ? 'tr' : 'en';
}

export const lang: Lang = read();
/** For Intl and toLocale* calls, so dates and numbers follow the chosen language. */
export const locale = lang === 'tr' ? 'tr-TR' : globalThis.navigator?.language?.startsWith('en') ? navigator.language : 'en';
if (typeof document !== 'undefined') document.documentElement.lang = lang;

/** `t('Delete {name}?', { name })`. An untranslated key shows its English text. */
export function t(text: string, params?: Record<string, string | number>): string {
  const out = lang === 'tr' ? tr[text] ?? text : text;
  return params ? out.replace(/\{(\w+)\}/g, (m, k) => String(params[k] ?? m)) : out;
}

export function setLang(next: Lang): void {
  try { localStorage.setItem(KEY, next); } catch { return; }
  location.reload();
}
