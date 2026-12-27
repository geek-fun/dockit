import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useManageQuery } from '@/views/manage/components/query-navigation';
import { useTabStore, isPanelDirty } from '@/store/tabStore';
import type { MongoDBConnection, SearchConnection } from '@/store/connectionStore';
const { push, read, save, getPathInfo, error, route } = vi.hoisted(() => ({
  push: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  getPathInfo: vi.fn(),
  error: vi.fn(),
  route: { name: 'Manage' },
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ push, currentRoute: { value: route } }) }));
vi.mock('@/composables', () => ({ useMessageService: () => ({ error }) }));
vi.mock('@/lang', () => ({
  lang: { global: { t: (key: string) => key } },
  useLang: () => ({ t: (key: string) => key }),
}));
vi.mock('@/datasources', () => ({
  sourceFileApi: { getPathInfo, readFile: read, saveFile: save },
}));
vi.mock('@/common/monaco', () => ({
  esSampleQueries: { search: 'GET {index}/_search' },
  defaultCodeSnippet: '',
}));
vi.mock('@/common', () => ({ CustomError: Error }));
vi.mock('@/store/connectionStore', () => ({
  DatabaseType: { MONGODB: 'MONGODB', DYNAMODB: 'DYNAMODB' },
  isSearchConnection: (c: SearchConnection) => c?.type === 'ELASTICSEARCH',
  useConnectionStore: () => ({
    connections: [
      { id: 1, revision: 4 },
      { id: 2, revision: 1 },
    ],
  }),
}));
vi.mock('@/store', async () => ({
  ...(await import('@/store/tabStore')),
  ...(await import('@/store/connectionStore')),
}));
const search = {
  id: 1,
  revision: 4,
  name: 'Orders',
  type: 'ELASTICSEARCH',
  indices: [],
  activeIndex: { index: 'previous' },
} as SearchConnection;
const mongo = {
  id: 2,
  revision: 1,
  name: 'Orders',
  type: 'MONGODB',
  activeDatabase: 'previous',
  database: 'auth',
} as MongoDBConnection;
beforeEach(() => {
  vi.resetAllMocks();
  setActivePinia(createPinia());
  route.name = 'Manage';
  getPathInfo.mockResolvedValue({ path: 'Orders.search', displayPath: 'Orders.search' });
  read.mockResolvedValue('private file contents');
});
describe('Manage opens a new query', () => {
  it.each(['query', 'browse'] as const)(
    'routes %s without binding a same-name file or changing existing work',
    async view => {
      const tabs = useTabStore();
      tabs.addPanel({
        name: 'Orders.search',
        file: 'Orders.search',
        content: 'draft',
        connection: search,
      });
      const original = tabs.activePanel;
      const open = useManageQuery();
      const done = open({ connection: search, index: 'orders', view });
      const panel = tabs.activePanel;
      expect(panel).not.toBe(original);
      expect(panel.file).toBeUndefined();
      expect(panel.content).toBe(view === 'query' ? 'GET orders/_search' : '');
      expect(isPanelDirty(panel)).toBe(false);
      expect(push).toHaveBeenCalledExactlyOnceWith({
        path: '/connect',
        query: { index: 'orders', view },
      });
      await done;
      await tabs.saveContent(panel, 'edited');
      expect(original.content).toBe('draft');
      expect(search.activeIndex?.index).toBe('previous');
      expect(getPathInfo).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(isPanelDirty(panel)).toBe(true);
    },
  );
  it('binds the selected database and collection together, preserving authentication defaults', async () => {
    const tabs = useTabStore();
    await useManageQuery()({
      connection: mongo,
      database: 'inventory',
      collection: 'priority.orders',
    });
    const panel = tabs.activePanel;
    expect(panel).toMatchObject({
      activeTable: 'priority.orders',
      editorType: 'MONGO_EDITOR',
      connection: { activeDatabase: 'inventory', database: 'auth' },
      content: 'db.getCollection("priority.orders").find({}).limit(50)',
    });
    expect(panel.file).toBeUndefined();
    expect(isPanelDirty(panel)).toBe(false);
    expect(mongo.activeDatabase).toBe('previous');
    expect(getPathInfo).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith({ path: '/connect', query: undefined });
  });
  it('ignores duplicate clicks and never overwrites a newer tab if navigation fails late', async () => {
    const tabs = useTabStore();
    let finish!: () => void;
    push.mockReturnValueOnce(
      new Promise(resolve => {
        finish = () => resolve({ type: 8 });
      }),
    );
    const open = useManageQuery();
    const pending = open({ connection: search, index: 'old', view: 'query' });
    await open({ connection: search, index: 'old', view: 'query' });
    expect(push).toHaveBeenCalledTimes(1);
    tabs.newQuery(mongo);
    const newer = tabs.activePanel;
    newer.content = 'working';
    finish();
    await pending;
    expect(tabs.activePanel).toBe(newer);
    expect(tabs.panels).toHaveLength(2);
    expect(newer.content).toBe('working');
  });
  it('ignores stale routes and changed connection revisions before opening a tab', async () => {
    const open = useManageQuery();
    await open({ connection: { ...search, revision: 3 }, index: 'old', view: 'query' });
    expect(error).toHaveBeenCalledWith('workspace.changed');
    route.name = 'History';
    await open({ connection: search, index: 'old', view: 'browse' });
    expect(push).not.toHaveBeenCalled();
    expect(useTabStore().panels).toHaveLength(1);
  });
});
