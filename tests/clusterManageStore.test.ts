import { setActivePinia, createPinia, storeToRefs } from 'pinia';

jest.mock('@tauri-apps/api/core', () => ({ invoke: jest.fn() }));
jest.mock('../src/lang', () => ({ lang: { t: (key: string) => key } }));
jest.mock('../src/common', () => ({
  CustomError: class CustomError extends Error {},
  debug: jest.fn(),
}));
jest.mock('../src/common/monaco', () => ({
  SearchAction: {},
  transformToCurl: jest.fn(),
  configureDynamicOptions: jest.fn(),
}));
jest.mock('../src/datasources', () => ({
  ClusterAlias: {},
  ClusterIndex: {},
  ClusterNode: {},
  ClusterShard: {},
  ClusterTemplate: {},
  TemplateApiMode: { COMPOSABLE: 'COMPOSABLE', INDEX_TEMPLATE: 'INDEX_TEMPLATE' },
  getTemplateApiMode: jest.fn(() => 'COMPOSABLE'),
  esApi: {},
  dynamoApi: {},
  loadHttpClient: jest.fn(),
}));

// clusterManageStore pins `storage: localStorage` at module scope; jest runs in `node`.
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
});

const { useClusterManageStore } = require('../src/store/clusterManageStore');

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
