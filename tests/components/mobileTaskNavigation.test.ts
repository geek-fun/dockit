// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { Dialog, DialogContent, DialogTitle, TaskAction } from '@/components/ui/dialog';
import { useTouchBack } from '@/mobile/navigation';
import { compactTouch, measureTouchLayout } from '@/mobile/viewport';

const { os, register, home } = vi.hoisted(() => ({
  os: vi.fn(() => 'android'),
  register: vi.fn(async (_callback: () => void) => ({ unregister: vi.fn() })),
  home: vi.fn(),
}));
const activePanel = reactive({ id: 1 });
vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: os }));
vi.mock('@tauri-apps/api/app', () => ({ onBackButtonPress: register }));
vi.mock('@/store', () => ({ useTabStore: () => ({ activePanel, setActivePanel: home }) }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ name: 'Connect' }),
  useRouter: () => ({}),
}));

let app: App;
const task = () => document.querySelector<HTMLElement>('[role=dialog]')!;
const back = () => register.mock.calls.at(-1)![0]();
const size = async (width: number, height: number) => {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
  measureTouchLayout();
  await nextTick();
  await nextTick();
};
const mount = async (
  paneOpen = () => false,
  closePane = vi.fn(),
  surface: 'page' | 'sheet' = 'page',
) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  await size(390, 844);
  const open = ref(true);
  const busy = ref(false);
  app = createApp({
    setup() {
      useTouchBack(paneOpen, closePane);
      return () =>
        h(
          Dialog,
          {
            open: open.value,
            'onUpdate:open': (value: boolean) => {
              open.value = value;
            },
          },
          () =>
            h(DialogContent, { surface, guardChanges: true, busy: busy.value }, () => [
              h(DialogTitle, () => 'Edit'),
              h('input'),
              h(TaskAction, () => h('button', 'Save')),
            ]),
        );
    },
  });
  app.config.globalProperties.$t = (key: string) => key;
  app.mount(host);
  const ready = surface === 'page' ? '.task-action button' : 'input';
  await vi.waitFor(() => expect(task()?.querySelector(ready)).toBeTruthy());
  const input = task().querySelector('input')!;
  input.focus();
  return { input, open, busy };
};

afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  document.documentElement.classList.remove('touch-compact');
  vi.unstubAllGlobals();
  compactTouch.value = false;
  activePanel.id = 1;
  vi.clearAllMocks();
});

it('defers Android back during composition and returns through one draft layer at a time', async () => {
  const { input, open, busy } = await mount();
  input.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  back();
  await nextTick();
  expect(open.value).toBe(true);
  input.dispatchEvent(new Event('compositionend', { bubbles: true }));
  input.value = 'draft';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  busy.value = true;
  await nextTick();
  back();
  await nextTick();
  expect(document.querySelector('[role=alertdialog]')).toBeNull();
  busy.value = false;
  await nextTick();
  back();
  await vi.waitFor(() => expect(document.querySelector('[role=alertdialog]')).toBeTruthy());
  back();
  await vi.waitFor(() => expect(document.querySelector('[role=alertdialog]')).toBeNull());
  expect(task().querySelector('input')?.value).toBe('draft');
  expect(open.value).toBe(true);
  expect(home).not.toHaveBeenCalled();
});

it('does not apply an obsolete Android listener to the next workspace', async () => {
  const { open } = await mount();
  const stale = register.mock.calls[0][0];
  open.value = false;
  activePanel.id = 0;
  const { unregister } = await register.mock.results[0].value;
  await vi.waitFor(() => expect(unregister).toHaveBeenCalledOnce());
  activePanel.id = 2;
  await nextTick();
  stale();
  expect(home).not.toHaveBeenCalled();
  back();
  expect(home).toHaveBeenCalledExactlyOnceWith(0);
});

it('cancels a swipe when its task closes before touchend', async () => {
  os.mockReturnValueOnce('ios');
  const { open } = await mount();
  const touch = (clientX: number) => [{ identifier: 1, clientX, clientY: 90 }];
  task().dispatchEvent(
    Object.assign(new Event('touchstart', { bubbles: true }), { touches: touch(4) }),
  );
  open.value = false;
  await vi.waitFor(() => expect(task()).toBeNull());
  document.dispatchEvent(Object.assign(new Event('touchend'), { changedTouches: touch(140) }));
  expect(home).not.toHaveBeenCalled();
});

it.each(['page', 'sheet'] as const)('centers only the regular dialog for a %s', async surface => {
  await mount(undefined, undefined, surface);
  const dialog = task();
  const offsets = () =>
    ['left-1/2', 'top-1/2', '-translate-x-1/2', '-translate-y-1/2'].filter(name =>
      dialog.classList.contains(name),
    );
  expect(dialog.dataset.mobileSurface).toBe(surface);
  expect(offsets()).toHaveLength(0);
  await size(1194, 834);
  expect(dialog.dataset.mobileSurface).toBeUndefined();
  expect(offsets()).toHaveLength(4);
  await size(390, 844);
  expect(dialog.dataset.mobileSurface).toBe(surface);
  expect(offsets()).toHaveLength(0);
});

it('remeasures the same task on tablet rotation and preserves its input, title and action', async () => {
  const { input } = await mount();
  input.value = 'draft';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const form = task();
  Object.defineProperties(form, {
    clientHeight: { get: () => window.innerHeight - 16 },
    scrollHeight: { get: () => 740 },
  });
  await size(940, 650);
  await vi.waitFor(() => expect(form.dataset.mobileSurface).toBe('page'));
  expect(form.classList.contains('-translate-y-1/2')).toBe(false);
  await size(940, 850);
  expect(form.dataset.mobileSurface).toBeUndefined();
  expect(form.querySelector('button')?.textContent).toBe('Save');
  await size(390, 844);
  expect(form.querySelector('.task-title')?.textContent).toBe('Edit');
  expect(form.querySelector('.task-action')?.textContent).toBe('Save');
  expect(form.querySelector('input')).toBe(input);
  expect(document.activeElement).toBe(input);
  back();
  await vi.waitFor(() => expect(document.querySelector('[role=alertdialog]')).toBeTruthy());
});

it('closes utility history before its pane and ignores the navigation underneath', async () => {
  const closePane = vi.fn();
  const { open } = await mount(() => true, closePane);
  open.value = false;
  await vi.waitFor(() => expect(task()).toBeNull());
  const content = document.createElement('main');
  document.body.appendChild(content);
  const pane = document.createElement('aside');
  pane.id = 'app-utility-pane';
  document.body.appendChild(pane);
  const addBack = (host: HTMLElement) => {
    const button = document.createElement('button');
    button.dataset.navigationBack = '';
    button.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
    host.appendChild(button);
    return vi.spyOn(button, 'click');
  };
  const routeBack = addBack(content);
  const historyBack = addBack(pane);
  const search = pane.appendChild(document.createElement('input'));
  search.setAttribute('role', 'searchbox');
  search.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    search.blur();
  });
  search.focus();
  back();
  expect(document.activeElement).not.toBe(search);
  expect(historyBack).not.toHaveBeenCalled();
  back();
  expect(historyBack).toHaveBeenCalledOnce();
  expect(closePane).not.toHaveBeenCalled();
  pane.replaceChildren();
  back();
  expect(closePane).toHaveBeenCalledOnce();
  expect(routeBack).not.toHaveBeenCalled();
});

it('starts with a clean task on reuse after discarding edits', async () => {
  const { input, open } = await mount();
  input.dispatchEvent(new Event('input', { bubbles: true }));
  back();
  await vi.waitFor(() => expect(document.querySelector('[role=alertdialog]')).toBeTruthy());
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button'))
    .find(button => button.textContent?.trim() === 'workspace.discard')!
    .click();
  await vi.waitFor(() => expect(task()).toBeNull());
  open.value = true;
  await vi.waitFor(() => expect(task()?.querySelector('.task-back')).toBeTruthy());
  back();
  await nextTick();
  expect(open.value).toBe(false);
});

it('restores the opener after closing a programmatic mobile task', async () => {
  const opener = document.body.appendChild(document.createElement('button'));
  opener.focus();
  await mount();
  back();
  await vi.waitFor(() => expect(task()).toBeNull());
  await vi.waitFor(() => expect(document.activeElement).toBe(opener));
});
