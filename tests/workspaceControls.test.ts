// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, reactive, nextTick, type App } from 'vue';
import { stat, readTextFile } from '@tauri-apps/plugin-fs';
import { unpack } from '@/sync/archive';
import type { Entry } from '@/sync/engine';
import WorkspaceSync from '@/sync/WorkspaceSync.vue';

vi.mock('@/mobile/account', () => ({ accountPage: { value: null } }));
vi.mock('vue-router', () => ({ useRouter: () => ({}) }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ui/button', () => ({ Button: { template: '<button><slot/></button>' } }));
vi.mock('@/components/ui/input', () => ({
  Input: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
}));
vi.mock('@/store/userStore', () => ({ useUserStore: () => ({ userId: 'owner' }) }));
vi.mock('@/store', () => ({
  DatabaseType: { ELASTICSEARCH: 'Elasticsearch' },
  isSearchConnection: () => false,
  useUserStore: () => ({ userId: 'owner' }),
  useConnectionStore: () => ({ connections: [{ id: 1, name: 'Local' }] }),
  useTabStore: () => ({ activePanel: {} }),
  useHistoryStore: () => ({
    entries: [{ id: 'one', method: 'GET', path: '/example' }],
    fetchHistory: vi.fn(),
  }),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => 'archive', save: vi.fn() }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  stat: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
}));
vi.mock('@/sync/archive', async importOriginal => ({
  ...(await importOriginal<typeof import('@/sync/archive')>()),
  unpack: vi.fn(),
}));
vi.mock('@/sync/session', () => ({ useSyncSession: () => sync }));

const row = (name: string): Entry => ({
  id: 'query',
  operation: name,
  version: 1,
  deleted: false,
  time: '',
  item: { kind: 'query', name, text: 'GET /example', index: '' },
});
const client = {
  catalog: vi.fn(async () => ({
    member: 'local',
    devices: ['First', 'Second'].map(id => ({ id, label: id, challenge: id })),
    backups: [],
  })),
  approve: vi.fn(),
  history: vi.fn(),
  pairing: vi.fn(),
};
const sync = reactive({
  generation: 0,
  error: '',
  copy: true,
  status: { space: {} },
  inspect: vi.fn(),
  unlock: vi.fn(),
  view: undefined as
    { entries: Entry[]; conflicts: Entry[]; edits: []; pending: number } | undefined,
  run: async (work: (_workspace: typeof client) => Promise<void>) => {
    try {
      await work(client);
    } catch (error) {
      sync.error = (error as Error).message;
    }
  },
});
let app: App;
const buttons = (key: string) =>
  Array.from(document.querySelectorAll('button')).filter(el => el.textContent?.trim() === key);
const click = async (key: string, index = 0) => {
  buttons(key)[index].click();
  await new Promise(resolve => setTimeout(resolve, 0));
  await nextTick();
};
const inputs = () =>
  Array.from(document.querySelectorAll<HTMLInputElement>('input[type=password]'));
const fill = async (index: number, text: string) => {
  const input = inputs()[index];
  input.value = text;
  input.dispatchEvent(new Event('input'));
  await nextTick();
};
beforeEach(async () => {
  vi.clearAllMocks();
  sync.view = {
    entries: [{ ...row('current'), pending: true }],
    edits: [],
    conflicts: [],
    pending: 1,
  };
  sync.error = '';
  app = createApp(WorkspaceSync);
  app.mount(document.body.appendChild(document.createElement('div')));
  await click('workspaceSync.title');
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it('keeps approval codes scoped to a single device and clears them on success', async () => {
  await click('workspaceSync.devices');
  await fill(0, ' first-code ');
  expect(inputs()[1].value).toBe('');
  expect(buttons('workspaceSync.approve')[1].disabled).toBe(true);
  await fill(1, 'second-code');
  await click('workspaceSync.approve', 1);
  expect(client.approve).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'Second' }),
    'second-code',
  );
  expect(inputs().map(el => el.value)).toEqual(['', '']);
});

it('refuses empty keyboard submissions and lets users dismiss pairing codes', async () => {
  sync.view = undefined;
  await nextTick();
  await fill(0, '  ');
  inputs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  expect(sync.unlock).not.toHaveBeenCalled();
  await click('workspaceSync.request');
  expect(document.querySelector('code')).toBeTruthy();
  await click('common.cancel');
  expect(document.querySelector('code')).toBeNull();
});

it('cancels a recovery key rotation including its outstanding confirmation', async () => {
  await click('workspaceSync.keys');
  await click('workspaceSync.rotate');
  await click('workspaceSync.enable');
  await click('common.cancel');
  expect(buttons('common.confirm')).toHaveLength(0);
  expect(document.querySelector('code')).toBeNull();
});

it('rejects large files before reading and reports storage failures separately', async () => {
  await click('workspaceSync.backups');
  await fill(0, 'code');
  vi.mocked(stat)
    .mockResolvedValueOnce({ size: 128 * 1024 * 1024 + 1 } as Awaited<ReturnType<typeof stat>>)
    .mockRejectedValueOnce('permission');
  await click('workspaceSync.file');
  expect(sync.error).toBe('large');
  await click('workspaceSync.file');
  expect(sync.error).toBe('storage');
  expect(readTextFile).not.toHaveBeenCalled();
});

it('can swap between the current and previous versions without losing the current one', async () => {
  await click('workspaceSync.backups');
  await fill(0, 'code');
  vi.mocked(stat).mockResolvedValueOnce({ size: 2 } as Awaited<ReturnType<typeof stat>>);
  vi.mocked(readTextFile).mockResolvedValueOnce('{}');
  vi.mocked(unpack).mockResolvedValueOnce({
    owner: 'previous-owner',
    items: [row('latest')],
    older: [row('previous')],
  });
  await click('workspaceSync.file');
  const selected = () =>
    document.querySelector('label:has(input[type=checkbox][value=query])')?.textContent;
  expect(selected()).toContain('latest');
  await click('workspaceSync.reviewVersion');
  expect(selected()).toContain('previous');
  await click('workspaceSync.reviewVersion');
  expect(selected()).toContain('latest');
});

it('disables pending mutations and appends history pages', async () => {
  expect(buttons('dialogOps.edit')[0].disabled).toBe(true);
  expect(buttons('common.delete')[0].disabled).toBe(true);
  client.history
    .mockResolvedValueOnce({ entries: [row('first-page')], next: 1 })
    .mockResolvedValueOnce({ entries: [row('second-page')], next: 0 });
  await click('workspaceSync.history');
  await click('workspaceSync.more');
  expect(client.history).toHaveBeenLastCalledWith('query', 1);
  expect(document.body.textContent).toContain('first-page');
  expect(document.body.textContent).toContain('second-page');
});

it('can choose the only entry in local history', async () => {
  document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
  await nextTick();
  const select = document.querySelector<HTMLSelectElement>(
    'select[aria-label="workspaceSync.historyNote"]',
  )!;
  expect(select.value).toBe('');
  select.value = 'one';
  select.dispatchEvent(new Event('change'));
  await nextTick();
  expect(buttons('workspaceSync.query').at(-1)?.disabled).toBe(false);
});

it.each([
  ['4290', 'mobileAccount.slow'],
  ['locked', 'mobileAccount.storage'],
  ['account_storage', 'mobileAccount.storage'],
])('maps %s to actionable feedback', async (code, expected) => {
  sync.error = code;
  await nextTick();
  expect(document.querySelector('[role=alert]')?.textContent).toBe(expected);
});
