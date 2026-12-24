/**
 * `v-live-html`: v-html for a block that is still being written. v-html throws
 * the old elements away on every change, and with them a table's or code
 * block's sideways scroll and any text the reader has selected. This edits the
 * existing elements into the new shape instead, so what did not change stays
 * the same node. For chat/Markdown.vue only, with HTML from core/md.ts: it
 * trusts its input exactly as v-html does.
 */
import type { Directive } from 'vue';

const parse = (html: string) => new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html').body;

function patchText(from: CharacterData, to: string) {
  const old = from.data;
  if (old === to) return;
  // Only from the first difference on: setting the whole text would move a selection inside it to its start.
  let at = 0;
  while (at < old.length && at < to.length && old[at] === to[at]) at++;
  from.replaceData(at, old.length - at, to.slice(at));
}

function patchAttributes(from: Element, to: Element) {
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of to.attributes) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
}

function patchChildren(from: Element, to: Element) {
  let old = from.firstChild;
  for (const next of [...to.childNodes]) {
    const current = old;
    old = old?.nextSibling ?? null;
    if (!current) from.append(next);
    else if (current.nodeName !== next.nodeName) current.replaceWith(next);
    else if (current instanceof CharacterData) patchText(current, (next as CharacterData).data);
    else {
      patchAttributes(current as Element, next as Element);
      patchChildren(current as Element, next as Element);
    }
  }
  while (old) {
    const gone = old;
    old = old.nextSibling;
    gone.remove();
  }
}

export const vLiveHtml: Directive<HTMLElement, string> = {
  beforeMount(el, { value }) { el.append(...parse(value).childNodes); },
  beforeUpdate(el, { value, oldValue }) { if (value !== oldValue) patchChildren(el, parse(value)); }
};
