// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { createApp, ref, h, nextTick, type App } from 'vue';
import { TabsRoot } from 'radix-vue';
import ConnectionStrip from '@/components/workspace/ConnectionStrip.vue';
import { compactTouch, measureTouchLayout } from '@/mobile/viewport';
import { useTaskDraft } from '@/components/ui/dialog';

vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@/store', () => ({
  isPanelDirty: (p: { content: string; baseline: string }) => p.content !== p.baseline,
  isSearchConnection: () => false,
}));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/workspace/index.ts', () => ({ getDbIcon: () => ({ template: '<svg/>' }) }));

let app: App;
const panels = [
  { id: 0, name: 'home' },
  { id: 2, name: 'Draft.search', content: 'changed', baseline: '' },
  { id: 3, name: 'Second.mongo', content: '', baseline: '' },
];
const selected = ref(2);
const create = vi.fn();
const save = vi.fn();
const close = vi.fn();
const move = vi.fn();
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;
beforeEach(() => {
  vi.clearAllMocks();
  selected.value = 2;
  compactTouch.value = false;
  Element.prototype.scrollIntoView = vi.fn();
  app = createApp({
    render: () =>
      h(
        TabsRoot,
        {
          modelValue: String(selected.value),
          'onUpdate:modelValue': v => (selected.value = Number(v)),
          activationMode: 'manual',
        },
        () =>
          h(ConnectionStrip, {
            panels,
            active: selected.value,
            creating: false,
            onSelect: (id: number) => (selected.value = id),
            onCreate: create,
            onSave: save,
            onMove: move,
            onClose: close,
          }),
      ),
  });
  app.config.globalProperties.$t = (key: string) => key;
  app.mount(document.body.appendChild(document.createElement('main')));
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  compactTouch.value = false;
  document.documentElement.classList.remove('touch-compact');
  vi.unstubAllGlobals();
});
it('pins the house outside the track and preserves selection when closing a background tab', async () => {
  expect($('[role=tab]')).toBe($('.home'));
  expect($('.home').closest('.strip-scroll')).toBeNull();
  expect($('[aria-selected=true]').textContent).toContain('Draft.search');
  expect($('.dirty')).toBeTruthy();
  $('[data-tab-id="3"] .strip-close').click();
  expect(close).toHaveBeenCalledWith(3, 'one');
  expect(selected.value).toBe(2);
  $('.create').click();
  expect(create).toHaveBeenCalledOnce();
});
it('waits for the pointer click before selecting a background editor', async () => {
  const second = $('[data-tab-id="3"] .tab-trigger');
  second.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
  await nextTick();
  expect(selected.value).toBe(2);
  second.click();
  await nextTick();
  expect(selected.value).toBe(3);
});
it('exposes touch actions without changing the active tab or dismissing the list', async () => {
  compactTouch.value = true;
  await nextTick();
  $('.current').click();
  await nextTick();
  await nextTick();
  expect(document.querySelectorAll('.picker-row')).toHaveLength(2);
  $('.picker-row [aria-expanded]').click();
  await nextTick();
  $('.picker-row .picker-actions button:nth-child(2)').click();
  expect(move).toHaveBeenCalledWith(2, 2);
  $('.picker-row .picker-actions button:nth-child(4)').click();
  expect(close).toHaveBeenCalledWith(2, 'right');
  $('.picker-row .save-tab').click();
  expect(save).toHaveBeenCalledWith(2);
  expect($('.tab-picker')).toBeTruthy();
});
it('preserves the layout during keyboard resize and measures orientation changes', () => {
  const set = (w: number, h: number) => {
    vi.stubGlobal('innerWidth', w);
    vi.stubGlobal('innerHeight', h);
    measureTouchLayout();
  };
  set(791, 521);
  expect(compactTouch.value).toBe(false);
  const input = document.body.appendChild(document.createElement('input'));
  input.focus();
  set(791, 320);
  expect(compactTouch.value).toBe(false);
  set(844, 390);
  expect(compactTouch.value).toBe(true);
  input.blur();
  set(790, 900);
  expect(compactTouch.value).toBe(true);
  set(896, 520);
  expect(compactTouch.value).toBe(true);
  set(896, 521);
  expect(compactTouch.value).toBe(false);
});
it('compares nested child edits with the current task baseline and releases it on exit', async () => {
  const open = ref(false);
  const draft = ref({ profiles: ['one'] });
  const dirty = useTaskDraft(
    () => open.value,
    () => draft.value,
  );
  open.value = true;
  await nextTick();
  expect(dirty.value).toBe(false);
  draft.value.profiles = ['one', 'two'];
  expect(dirty.value).toBe(true);
  draft.value.profiles = ['one'];
  expect(dirty.value).toBe(false);
  open.value = false;
  await nextTick();
  draft.value.profiles = ['three'];
  expect(dirty.value).toBe(false);
});
