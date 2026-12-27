import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActivePinia, createPinia, storeToRefs } from 'pinia';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../src/lang', () => ({ lang: { t: (key: string) => key } }));
vi.mock('../src/common', () => ({
  CustomError: class CustomError extends Error {},
  debug: vi.fn(),
}));
vi.mock('../src/common/monaco', () => ({
  SearchAction: {},
  transformToCurl: vi.fn(),
  configureDynamicOptions: vi.fn(),
}));
vi.mock('../src/datasources', () => ({
  ClusterAlias: {},
  ClusterIndex: {},
  ClusterNode: {},
  ClusterShard: {},
  ClusterTemplate: {},
  TemplateApiMode: { COMPOSABLE: 'COMPOSABLE', INDEX_TEMPLATE: 'INDEX_TEMPLATE' },
  getTemplateApiMode: vi.fn(() => 'COMPOSABLE'),
  esApi: {
    catNodes: vi.fn(),
    catIndices: vi.fn(),
    catShards: vi.fn(),
    catAliases: vi.fn(),
    listTemplates: vi.fn(),
  },
  dynamoApi: {},
  loadHttpClient: vi.fn(),
}));

// clusterManageStore pins `storage: localStorage` at module scope; vitest runs in `node`.
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
});

const { useClusterManageStore } = await import('../src/store/clusterManageStore');

describe('clusterManageStore list filters', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('starts with every Manage filter empty', () => {
    const store = useClusterManageStore();

    expect(store.indexFilter).toBe('');
    expect(store.templateFilter).toBe('');
    expect(store.mongoCollectionFilter).toBe('');
  });

  it('keeps the filters across a Manage page remount', () => {
    // The Manage page is destroyed on every nav switch, then set up again.
    const firstMount = storeToRefs(useClusterManageStore());
    firstMount.indexFilter.value = 'prod-';
    firstMount.templateFilter.value = 'logs';
    firstMount.mongoCollectionFilter.value = 'users';

    const remount = storeToRefs(useClusterManageStore());
    expect(remount.indexFilter.value).toBe('prod-');
    expect(remount.templateFilter.value).toBe('logs');
    expect(remount.mongoCollectionFilter.value).toBe('users');
  });
});

describe('AWS cluster metadata', () => {
  const input = {
    id: 1,
    revision: 'v1',
    type: 'OPENSEARCH',
    authType: 'aws',
    awsService: 'es',
  } as const;
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
  });
  it('probes only the configured alias and drops late metadata after switching revisions', async () => {
    const { loadHttpClient, esApi } = await import('../src/datasources');
    const get = vi.fn().mockResolvedValue({});
    vi.mocked(loadHttpClient).mockReturnValue({ get } as never);
    const store = useClusterManageStore();
    store.setConnection({ ...input, targetIndex: 'orders' } as never);
    await store.refreshStates();
    expect(get).toHaveBeenCalledWith('/orders/_search', 'size=0');
    expect(store.connection).toMatchObject({ indices: [{ index: 'orders' }] });
    expect(esApi.catIndices).not.toHaveBeenCalled();
    vi.mocked(esApi.catIndices).mockResolvedValueOnce([{ index: 'old' }] as never);
    const pending = store.fetchIndices();
    store.setConnection({ ...input, revision: 'v2' } as never);
    await pending;
    expect(store.indices).toEqual([]);
    expect(store.refreshLoading).toBe(false);
  });
  it('keeps permitted resources when an optional metadata request fails', async () => {
    const { loadHttpClient, esApi } = await import('../src/datasources');
    vi.mocked(loadHttpClient).mockReturnValue({ get: vi.fn().mockResolvedValue({}) } as never);
    vi.mocked(esApi.catNodes).mockRejectedValueOnce(new Error('node access denied'));
    vi.mocked(esApi.catIndices).mockResolvedValueOnce([{ index: 'orders' }] as never);
    vi.mocked(esApi.catShards).mockResolvedValueOnce([]);
    vi.mocked(esApi.catAliases).mockResolvedValueOnce([]);
    vi.mocked(esApi.listTemplates).mockResolvedValueOnce([]);
    const store = useClusterManageStore();
    store.setConnection({ ...input } as never);
    await expect(store.refreshStates()).rejects.toBeDefined();
    expect(store.indices).toEqual([{ index: 'orders' }]);
    expect(store.connection).toMatchObject({
      discoveryWarnings: [expect.stringContaining('node access denied')],
    });
    expect(store.refreshLoading).toBe(false);
  });
});
