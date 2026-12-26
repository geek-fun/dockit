// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useTabStore } from '@/store/tabStore';
import CloseTabs from '@/views/connect/components/close-tabs.vue';

const { saveFile, exists } = vi.hoisted(() => ({ saveFile: vi.fn(), exists: vi.fn() }));
vi.mock('@/mobile/platform', () => ({ isMobile: false }));
vi.mock('@/store', () => import('@/store/tabStore'));
vi.mock('@/store/connectionStore', () => ({}));
vi.mock('@/common/monaco', () => ({ defaultCodeSnippet: '' }));
vi.mock('@/datasources', () => ({ sourceFileApi: { saveFile, exists } }));
vi.mock('@/common', async () => import('@/common/customError'));
vi.mock('@/lang', () => ({ lang: { global: { t: (key: string) => key } } }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

let app: App;
let dialog: InstanceType<typeof CloseTabs>;
const button = (label: string, root: HTMLElement = document.body) =>
  Array.from(root.querySelectorAll('button')).find(el => el.textContent?.trim() === label)!;
const group = (index: number) => document.querySelectorAll<HTMLElement>('[role=group]')[index];
beforeEach(() => {
  saveFile.mockReset();
  exists.mockReset().mockResolvedValue(true);
  const pinia = createPinia();
  setActivePinia(pinia);
  app = createApp(CloseTabs);
  app.use(pinia);
  app.config.globalProperties.$t = (key: string) => key;
  dialog = app.mount(document.body.appendChild(document.createElement('main'))) as InstanceType<
    typeof CloseTabs
  >;
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it('reviews a newly dirty tab on retry, preserving saved rows and prior discard choices', async () => {
  const tabs = useTabStore();
  ['anchor', 'saved', 'discard', 'failed', 'late'].forEach(name =>
    tabs.addPanel({ name, file: '/' + name, content: '' }),
  );
  const [, anchor, saved, discard, failed, late] = tabs.panels;
  saved.content = 'saved text';
  discard.content = 'discard text';
  failed.content = 'retry text';
  saveFile.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
    late.content = 'new edit';
    throw new Error('disk full');
  });
  dialog.start(anchor.id, 'right');
  await nextTick();
  button('workspace.discard', group(1)).click();
  button('workspace.apply').click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role=alert]')?.textContent).toContain('disk full'),
  );
  expect(tabs.panels).toHaveLength(6);
  expect(document.body.textContent).toContain('workspace.saved');
  expect(button('workspace.discard', group(0)).getAttribute('aria-pressed')).toBe('true');
  expect(button('dialogOps.save', group(2)).getAttribute('aria-pressed')).toBe('true');
  button('workspace.apply').click();
  await vi.waitFor(() => expect(tabs.panels).toHaveLength(2));
  expect(saveFile.mock.calls.map(args => args[0])).toEqual([
    '/saved',
    '/failed',
    '/failed',
    '/late',
  ]);
});

it('requires confirmation again before discarding a different version of a draft', async () => {
  const tabs = useTabStore();
  tabs.addPanel({ name: 'Draft', file: '/draft', content: '' });
  const panel = tabs.activePanel;
  panel.content = 'before';
  dialog.start(panel.id, 'one');
  await nextTick();
  panel.content = 'after';
  button('workspace.discard').click();
  await nextTick();
  expect(tabs.activePanel).toBe(panel);
  expect(document.querySelector('[role=alert]')?.textContent).toContain('workspace.changed');
  button('dialogOps.save').click();
  await vi.waitFor(() => expect(tabs.panels).toHaveLength(1));
  expect(saveFile).toHaveBeenCalledExactlyOnceWith('/draft', 'after');
});

it('reviews the only remaining copy if a clean file disappeared outside the app', async () => {
  const tabs = useTabStore();
  tabs.addPanel({ name: 'Draft.search', file: '/Draft.search', content: 'only copy' });
  const panel = tabs.activePanel;
  exists.mockResolvedValue(false);
  dialog.start(panel.id, 'one');
  await vi.waitFor(() => expect(button('workspace.discard')).toBeTruthy());
  expect(tabs.activePanel).toBe(panel);
  expect(panel.file).toBeUndefined();
  expect(panel.content).toBe('only copy');
  button('workspace.discard').click();
  await vi.waitFor(() => expect(tabs.panels).toHaveLength(1));
  expect(saveFile).not.toHaveBeenCalled();
});

it('keeps the group open if a previously saved file disappears before the last save finishes', async () => {
  const tabs = useTabStore();
  ['anchor', 'A', 'B'].forEach(name => tabs.addPanel({ name, file: '/' + name, content: '' }));
  const [, anchor, a, b] = tabs.panels;
  a.content = 'first';
  b.content = 'second';
  saveFile.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
    exists.mockImplementation(async (path: string) => path !== a.file);
  });
  dialog.start(anchor.id, 'others');
  await nextTick();
  button('workspace.apply').click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role=alert]')?.textContent).toContain('workspace.missingFile'),
  );
  expect(tabs.panels).toHaveLength(4);
  expect(a.file).toBeUndefined();
  expect(a.content).toBe('first');
  expect(b.baseline).toBe('second');
});
