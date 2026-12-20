<script setup lang="ts">
/**
 * The page's own select: a button that opens a list, in place of the browser's
 * dropdown, whose look belongs to the system and changes between devices. It
 * reads its choices from `<option>` and `<optgroup>` children, like the native
 * element it replaces, and works with `v-model`, or with `:value` and `@change`
 * (whose event carries the choice as `target.value`).
 */
import { computed, nextTick, onBeforeUnmount, ref, useSlots, watch, Comment, Fragment, Text, type VNode } from 'vue';
import Popover from './Popover.vue';
import Icon from './Icon.vue';

defineOptions({ inheritAttrs: false });
const props = defineProps<{ modelValue?: unknown, value?: unknown, disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: any], change: [event: Event] }>();
const slots = useSlots();

type Choice = { value: any, label: string, disabled: boolean };
type Group = { label: string, choices: Choice[] };

function textOf(nodes: unknown): string {
  if (typeof nodes === 'string' || typeof nodes === 'number') return String(nodes);
  if (!Array.isArray(nodes)) return '';
  return nodes.map((n: VNode | string) => (typeof n === 'string' ? n : n.type === Comment ? '' : textOf(n.children))).join('');
}
function flatten(nodes: VNode[], into: Group[], group: Group | null) {
  for (const n of nodes) {
    if (n.type === Comment) continue;
    if (n.type === Fragment) flatten((n.children as VNode[]) || [], into, group);
    else if (n.type === 'optgroup') {
      const g: Group = { label: String(n.props?.label ?? ''), choices: [] };
      into.push(g);
      flatten((((n.children as any)?.default?.() ?? n.children) as VNode[]) || [], into, g);
    } else if (n.type === 'option') {
      const target = group ?? (into.at(-1)?.label === '' ? into.at(-1)! : into[into.push({ label: '', choices: [] }) - 1]!);
      const label = textOf(n.children) || String(n.props?.label ?? '');
      target.choices.push({ value: n.props && 'value' in n.props ? n.props.value : label, label, disabled: n.props?.disabled !== undefined && n.props.disabled !== false });
    } else if (n.type === Text) continue;
  }
}
const groups = computed<Group[]>(() => {
  const out: Group[] = [];
  flatten(slots.default?.() || [], out, null);
  return out;
});
const all = computed(() => groups.value.flatMap(g => g.choices));
const current = computed(() => (props.modelValue !== undefined ? props.modelValue : props.value));
const same = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '');
const selected = computed(() => all.value.find(c => same(c.value, current.value)));

const open = ref(false);
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const list = ref<InstanceType<typeof Popover>>();

function pick(c: Choice) {
  if (c.disabled) return;
  close();
  if (same(c.value, current.value)) return;
  emit('update:modelValue', c.value);
  emit('change', { target: { value: c.value } } as unknown as Event);
}
function close(refocus = true) {
  open.value = false;
  if (refocus) button.value?.focus();
}
function items(): HTMLElement[] {
  return [...(list.value?.el?.querySelectorAll<HTMLElement>('[role="option"]:not([disabled])') ?? [])];
}
function focusItem(step: number | 'first' | 'last') {
  const els = items();
  if (!els.length) return;
  const at = els.indexOf(document.activeElement as HTMLElement);
  const next = step === 'first' ? 0 : step === 'last' ? els.length - 1 : Math.min(els.length - 1, Math.max(0, at + step));
  els[next]!.focus();
}
async function show() {
  if (props.disabled) return;
  open.value = true;
  await nextTick();
  // On a phone the sheet is the whole point; a keyboard or a mouse starts on the choice in use.
  (list.value?.el?.querySelector<HTMLElement>('[aria-selected="true"]') ?? items()[0])?.focus();
}
function toggle() { if (open.value) close(false); else show(); }
function onButtonKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!open.value) show(); }
}
function onListKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') { e.preventDefault(); focusItem(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); focusItem(-1); }
  else if (e.key === 'Home') { e.preventDefault(); focusItem('first'); }
  else if (e.key === 'End') { e.preventDefault(); focusItem('last'); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  else if (e.key === 'Tab') close(false);
}
function onOutside(e: PointerEvent) {
  const t = e.target as Node;
  if (root.value?.contains(t) || list.value?.el?.contains(t)) return;
  close(false);
}
watch(open, (o) => {
  if (o) document.addEventListener('pointerdown', onOutside, true);
  else document.removeEventListener('pointerdown', onOutside, true);
});
onBeforeUnmount(() => document.removeEventListener('pointerdown', onOutside, true));
</script>

<template>
  <span ref="root" class="select" :class="{ open }">
    <button ref="button" v-bind="$attrs" type="button" class="select-btn" aria-haspopup="listbox" :aria-expanded="open" :disabled="disabled"
            @click="toggle" @keydown="onButtonKey">
      <span class="select-value">{{ selected?.label ?? '' }}</span>
      <Icon name="chevronDown" class="select-chev" />
    </button>
    <Popover v-if="open" ref="list" side="left" :to="root?.closest('dialog') ?? 'body'" class="select-list" role="listbox" @keydown="onListKey">
      <div class="pop-scroll">
        <template v-for="(g, i) in groups" :key="i">
          <div v-if="g.label" class="pop-label" role="presentation">{{ g.label }}</div>
          <button v-for="(c, j) in g.choices" :key="j" type="button" class="pop-item" role="option" :data-value="String(c.value)" :aria-selected="same(c.value, current)"
                  :disabled="c.disabled" @click="pick(c)">
            <span class="pop-name">{{ c.label }}</span>
            <Icon v-if="same(c.value, current)" name="check" class="select-tick" />
          </button>
        </template>
      </div>
    </Popover>
  </span>
</template>
