import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Router } from 'vue-router';
import type { Connection, HistoryEntry } from '@/store';
import { useTabStore, isPanelDirty } from '@/store/tabStore';
import { openHistoryQuery } from '@/views/history/components/query-navigation';

const { connections, lookup } = vi.hoisted(() => ({
  connections: [] as Connection[],
  lookup: vi.fn(),
}));
vi.mock('@/store/connectionStore', () => ({
  DatabaseType: { MONGODB: 'MONGODB', DYNAMODB: 'DYNAMODB' },
  isSearchConnection: (c: Connection) => c?.type === 'ELASTICSEARCH',
  useConnectionStore: () => ({ connections }),
}));
vi.mock('@/store', async () => ({
  ...(await import('@/store/tabStore')),
  ...(await import('@/store/connectionStore')),
}));
vi.mock('@/lang', () => ({ lang: { global: { t: (s: string) => s } } }));
vi.mock('@/datasources', () => ({ sourceFileApi: { getPathInfo: lookup } }));
vi.mock('@/common/monaco', () => ({ defaultCodeSnippet: '' }));
vi.mock('@/common', () => ({ CustomError: Error }));

const entry = { connectionId: '1' } as HistoryEntry;
const search = { id: 1, name: 'Orders', revision: 'original', type: 'ELASTICSEARCH' } as Connection;
const mongo = {
  id: 1,
  name: 'Orders',
  revision: 'original',
  type: 'MONGODB',
  activeDatabase: 'live',
  collections: [{ name: 'public' }],
} as Connection;
const router = { currentRoute: { value: { name: 'Connect' } }, push: vi.fn() } as unknown as Router;
beforeEach(() => {
  vi.resetAllMocks();
  connections.splice(0, connections.length, { ...search });
  setActivePinia(createPinia());
});

describe('adding a history record to the editor', () => {
  it('starts an unsaved query without resolving a connection name to a workspace file', async () => {
    const tabs = useTabStore();
    await openHistoryQuery(entry, 'GET _search', router);
    expect(tabs.activePanel.content).toBe('// From history\nGET _search');
    expect(tabs.activePanel.file).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
    expect(isPanelDirty(tabs.activePanel)).toBe(true);
    expect(tabs.pendingInsertQuery).toBeNull();
  });
  it('does not insert into a tab on a different database under the same profile', async () => {
    const tabs = useTabStore();
    connections[0] = mongo;
    tabs.newQuery(mongo);
    const original = tabs.activePanel;
    await openHistoryQuery(
      { ...entry, mongoDatabase: 'staging', mongoCollection: 'orders' },
      'db.orders.find()',
      router,
    );
    expect(tabs.activePanel).toMatchObject({
      connection: { activeDatabase: 'staging', collections: [] },
      activeTable: 'orders',
    });
    expect(tabs.activePanel).not.toBe(original);
    expect(original.content).toBe('');
    expect(original.connection).toMatchObject({ activeDatabase: 'live' });
  });
  it('routes a single append to the compatible tab, even when another database is selected', async () => {
    const tabs = useTabStore();
    connections[0] = mongo;
    tabs.newQuery(mongo);
    const original = tabs.activePanel;
    tabs.newQuery({ ...mongo, activeDatabase: 'other' } as Connection);
    await openHistoryQuery({ ...entry, mongoDatabase: 'live' }, 'db.orders.find()', router);
    expect(tabs.activePanel).toBe(original);
    expect(tabs.pendingInsertId).toBe(original.id);
    expect(tabs.pendingInsertMode).toBe('append_bottom');
    expect(tabs.pendingInsertQuery).toBe('// From history\ndb.orders.find()');
  });
  it('leaves no pending insert when navigation fails', async () => {
    const tabs = useTabStore();
    tabs.newQuery(search);
    tabs.activePanel.editorType = 'ES_EDITOR_BROWSE';
    vi.mocked(router.push).mockRejectedValueOnce(new Error('aborted'));
    await expect(openHistoryQuery(entry, 'GET _search', router)).rejects.toThrow('aborted');
    expect(tabs.activePanel.editorType).toBe('ES_EDITOR_BROWSE');
    expect(tabs.pendingInsertQuery).toBeNull();
  });
  it('stops if the saved target changes during navigation', async () => {
    const tabs = useTabStore();
    vi.mocked(router.push).mockImplementationOnce(async () => {
      connections[0] = { ...search, revision: 'replaced' };
    });
    expect(await openHistoryQuery(entry, 'GET _search', router)).toBe('workspace.changed');
    expect(tabs.activePanel.id).toBe(0);
    expect(tabs.pendingInsertQuery).toBeNull();
  });
});
