// @vitest-environment jsdom
import { createApp, reactive, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import QueryLauncher from '@/views/connect/components/query-launcher.vue';
import type { Connection, WorkspacePanel } from '@/store';

vi.mock('@/views/connect/components/es-connect-dialog.vue', () => ({ default: () => null }));
vi.mock('@/views/connect/components/dynamodb-connect-dialog.vue', () => ({ default: () => null }));
vi.mock('@/views/connect/components/mongodb-connect-dialog.vue', () => ({ default: () => null }));
vi.mock('@/components/workspace', () => ({ getDbIcon: () => 'svg' }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/composables', () => ({ useMessageService: () => ({ warning: vi.fn() }) }));
vi.mock('@/store', () => ({
  DatabaseType: { ELASTICSEARCH: 'ELASTICSEARCH', MONGODB: 'MONGODB', DYNAMODB: 'DYNAMODB' },
  isSearchConnection: (c: Connection) => c.type === 'ELASTICSEARCH',
  useEntitlementStore: () => ({ isLocalUltimate: true }),
  useTabStore: () => tabs,
  useConnectionStore: () => saved,
}));

const tabs = reactive({ activePanel: { id: 0 } as WorkspacePanel, newQuery: vi.fn() });
const saved = {
  connections: [] as Connection[],
  freshConnection: vi.fn(),
  fetchIndices: vi.fn(),
  fetchDatabases: vi.fn(),
};
const connection = {
  name: 'Products',
  id: 1,
  revision: 'one',
  environmentLabel: 'Staging',
  type: 'ELASTICSEARCH',
} as Connection;
const home = { id: 0, name: 'Home' };
let app: App;
let launcher: InstanceType<typeof QueryLauncher>;
const settle = async () => {
  await nextTick();
  await nextTick();
  await nextTick();
};
beforeEach(() => {
  vi.resetAllMocks();
  tabs.activePanel = home;
  saved.connections = [{ ...connection }, { ...connection, id: 2, environmentLabel: 'Production' }];
  saved.freshConnection.mockImplementation(async c => ({ ...c }));
  app = createApp(QueryLauncher);
  app.config.globalProperties.$t = (key: string) => key;
  launcher = app.mount(document.body.appendChild(document.createElement('main'))) as InstanceType<
    typeof QueryLauncher
  >;
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});
it('distinguishes duplicate profiles by environment and id in the picker', async () => {
  launcher.start();
  await settle();
  const choices = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role=dialog] button'),
  ).filter(btn => btn.textContent?.includes('Products'));
  expect(choices.map(btn => btn.textContent)).toEqual([
    expect.stringContaining('Staging · 1'),
    expect.stringContaining('Production · 2'),
  ]);
  choices[1].click();
  await settle();
  expect(tabs.newQuery).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: 2 }),
    undefined,
  );
});
it('ignores a late launch and prevents double creation during a pending request', async () => {
  tabs.activePanel = { id: 3, name: 'First', connection };
  await settle();
  let resolve!: () => void;
  saved.freshConnection.mockReturnValueOnce(
    new Promise(done => {
      resolve = () => done({ ...connection });
    }),
  );
  launcher.start();
  launcher.start();
  expect(saved.freshConnection).toHaveBeenCalledOnce();
  tabs.activePanel = home;
  await settle();
  resolve();
  await settle();
  expect(tabs.newQuery).not.toHaveBeenCalled();
});
it('refuses a changed index while metadata loads and allows a fresh selection', async () => {
  const current = { ...connection, activeIndex: { index: 'orders' } };
  tabs.activePanel = { id: 4, name: 'First', connection: current };
  await settle();
  saved.fetchIndices.mockImplementation(async () => {
    current.activeIndex.index = 'inventory';
  });
  launcher.start();
  await settle();
  expect(tabs.newQuery).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('workspace.changed');
});
it('reports a rejected connection without leaving a phantom tab', async () => {
  tabs.activePanel = { id: 5, name: 'First', connection };
  await settle();
  saved.freshConnection.mockRejectedValueOnce(new Error('Connection was removed'));
  launcher.start();
  await settle();
  expect(tabs.newQuery).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('Connection was removed');
});
