import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

const mobile = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/mobile/platform', () => mobile);
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: vi.fn() }));

vi.mock('../src/store/connectionStore', () => ({
  DatabaseType: {
    DYNAMODB: 'DYNAMODB',
    MONGODB: 'MONGODB',
    ELASTICSEARCH: 'ELASTICSEARCH',
    OPENSEARCH: 'OPENSEARCH',
    EASYSEARCH: 'EASYSEARCH',
  },
  isSearchConnection: vi.fn(),
  useConnectionStore: vi.fn(),
}));

vi.mock('../src/datasources', () => ({
  sourceFileApi: {
    getPathInfo: vi.fn(),
    readFile: vi.fn(),
    exists: vi.fn(),
    selectFolder: vi.fn(),
    saveFile: vi.fn(),
  },
}));

vi.mock('../src/common/monaco', () => ({
  defaultCodeSnippet: 'default code snippet',
}));

vi.mock('../src/common', () => ({
  CustomError: class CustomError extends Error {
    constructor(
      public readonly status: number,
      public readonly details: string,
    ) {
      super(details);
      void status;
    }
  },
}));

vi.mock('../src/lang', () => ({
  lang: { global: { t: (k: string) => k } },
}));

import { useTabStore } from '../src/store/tabStore';
import { DatabaseType } from '../src/store/connectionStore';

const dynamoConn = {
  id: 1,
  name: 'myDynamo',
  type: DatabaseType.DYNAMODB as const,
  region: 'us-east-1',
  auth: { kind: 'accessKey' as const, accessKeyId: 'ak', secretAccessKey: 'sk' },
};

const mongoConn = {
  id: 2,
  name: 'myMongo',
  type: DatabaseType.MONGODB as const,
  host: 'localhost',
  port: 27017,
  auth: { kind: 'none' as const },
};

const searchConn = {
  id: 3,
  name: 'mySearch',
  type: DatabaseType.ELASTICSEARCH as const,
  host: 'http://localhost',
  port: 9200,
  indices: [
    {
      index: 'index-1',
      health: 'green',
      status: 'open',
      uuid: 'u1',
      docs: { count: 10, deleted: 0 },
      store: { size: '1kb' },
      pri: { store: { size: '1kb' } },
      mapping: {},
    },
    {
      index: 'index-2',
      health: 'green',
      status: 'open',
      uuid: 'u2',
      docs: { count: 20, deleted: 0 },
      store: { size: '2kb' },
      pri: { store: { size: '2kb' } },
      mapping: {},
    },
  ],
  activeIndex: undefined,
  version: '8.0.0',
  isOpenSearch: false,
  clusterName: 'c',
  clusterUuid: 'u',
  sslCertVerification: false,
};

const mockPathInfo = {
  name: 'test',
  path: '/home/test.file',
  displayPath: '~/test.file',
  type: 'FILE' as const,
};

beforeEach(async () => {
  setActivePinia(createPinia());

  const { useConnectionStore, isSearchConnection } = await import('../src/store/connectionStore');
  isSearchConnection.mockReset();
  isSearchConnection.mockReturnValue(false);
  useConnectionStore.mockReset();
  useConnectionStore.mockReturnValue({
    connections: [],
    freshConnection: vi.fn(),
    fetchTables: vi.fn().mockResolvedValue([]),
    saveConnection: vi.fn(),
  });

  const { sourceFileApi } = await import('../src/datasources');
  sourceFileApi.getPathInfo.mockReset();
  sourceFileApi.readFile.mockReset();
  sourceFileApi.exists.mockReset();
  sourceFileApi.selectFolder.mockReset();
  sourceFileApi.saveFile.mockReset();
});

describe('establishPanel - file path', () => {
  it('creates a new panel when no panel exists with the same file', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('file content');

    const store = useTabStore();
    await store.establishPanel('/some/file.path');

    expect(store.panels).toHaveLength(2);
    const panel = store.panels[1];
    expect(panel.id).toBe(2);
    expect(panel.name).toBe('~/test.file');
    expect(panel.file).toBe('/home/test.file');
    expect(panel.content).toBe('file content');
    expect(store.activePanel).toBe(panel);
  });

  it('sets existing panel as active when a panel with the same file already exists', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('file content');

    const store = useTabStore();
    await store.establishPanel('/some/file.path');
    const firstPanel = store.activePanel;

    // Second call with same file
    await store.establishPanel('/some/file.path');

    expect(store.panels).toHaveLength(2);
    expect(store.activePanel).toBe(firstPanel);
  });

  it('does not read file content when panel already exists', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('file content');

    const store = useTabStore();
    await store.establishPanel('/some/file.path');

    sourceFileApi.readFile.mockClear();

    await store.establishPanel('/some/file.path');

    expect(sourceFileApi.readFile).not.toHaveBeenCalled();
  });

  it('assigns incremental ids to multiple file panels', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo
      .mockResolvedValueOnce(mockPathInfo)
      .mockResolvedValueOnce({ ...mockPathInfo, path: '/home/file2', displayPath: '~/file2' });
    sourceFileApi.readFile.mockResolvedValue('content');

    const store = useTabStore();
    await store.establishPanel('/first');
    await store.establishPanel('/second');

    expect(store.panels[1].id).toBe(2);
    expect(store.panels[2].id).toBe(3);
  });
});

describe('establishPanel - connection', () => {
  it('does not reuse an open search file displayed with its parent directory', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValueOnce({
      ...mockPathInfo,
      displayPath: '~/mySearch.search',
      path: '/home/mySearch.search',
    });
    const store = useTabStore();
    await store.establishPanel(searchConn);
    await store.establishPanel(searchConn);
    expect(store.activePanel.name).toBe('mySearch-1.search');
  });

  it('creates DynamoDB panel with editorType and empty content', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(undefined);

    const store = useTabStore();
    await store.establishPanel(dynamoConn);

    expect(store.panels).toHaveLength(2);
    const panel = store.panels[1];
    expect(panel.editorType).toBe('DYNAMO_EDITOR_UI');
    expect(panel.content).toBe('');
    expect(panel.name).toBe('myDynamo.partiql');
    expect(panel.connection).toStrictEqual(dynamoConn);
    expect(panel.file).toBeUndefined();
    expect(store.activePanel).toBe(panel);
  });

  it('creates MongoDB panel with no editorType and empty content', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(undefined);

    const store = useTabStore();
    await store.establishPanel(mongoConn);

    const panel = store.panels[1];
    expect(panel.editorType).toBeUndefined();
    expect(panel.content).toBe('');
    expect(panel.name).toBe('myMongo.mongo');
    expect(panel.connection).toStrictEqual(mongoConn);
  });

  it('creates Search panel with ES_EDITOR_QUERY and default code snippet content', async () => {
    const { isSearchConnection } = await import('../src/store/connectionStore');
    isSearchConnection.mockReturnValue(true);

    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(undefined);

    const store = useTabStore();
    await store.establishPanel(searchConn);

    const panel = store.panels[1];
    expect(panel.editorType).toBe('ES_EDITOR_QUERY');
    expect(panel.content).toBe('default code snippet');
    expect(panel.name).toBe('mySearch.search');
    expect(panel.connection).toStrictEqual(searchConn);
  });

  it('creates OpenSearch panel with ES_EDITOR_QUERY', async () => {
    const { isSearchConnection } = await import('../src/store/connectionStore');
    isSearchConnection.mockReturnValue(true);

    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(undefined);

    const openSearchConn = {
      ...searchConn,
      type: DatabaseType.OPENSEARCH as const,
      isOpenSearch: true,
    };

    const store = useTabStore();
    await store.establishPanel(openSearchConn);

    expect(store.panels[1].editorType).toBe('ES_EDITOR_QUERY');
  });

  it('reads file content from disk when file exists for connection panel', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('saved file content');

    const store = useTabStore();
    await store.establishPanel(searchConn);

    const panel = store.panels[1];
    expect(panel.content).toBe('saved file content');
    expect(sourceFileApi.getPathInfo).toHaveBeenCalledWith('mySearch.search');
    expect(sourceFileApi.readFile).toHaveBeenCalledWith('/home/test.file');
  });

  it('generates suffixed filenames on name collision for same connection', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(undefined);

    const store = useTabStore();
    await store.establishPanel(searchConn);
    expect(store.panels[1].name).toBe('mySearch.search');

    await store.establishPanel(searchConn);
    expect(store.panels[2].name).toBe('mySearch-1.search');
  });

  it('assigns incremental panel ids for connection panels', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(undefined);

    const store = useTabStore();
    await store.establishPanel(dynamoConn);
    await store.establishPanel(mongoConn);

    expect(store.panels[1].id).toBe(2);
    expect(store.panels[2].id).toBe(3);
  });

  it('uses displayPath from fileInfo when available for panel name', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('content');

    const store = useTabStore();
    await store.establishPanel(dynamoConn);

    expect(store.panels[1].name).toBe('~/test.file');
  });

  it('sets file path on panel when fileInfo is returned', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('content');

    const store = useTabStore();
    await store.establishPanel(dynamoConn);

    expect(store.panels[1].file).toBe('/home/test.file');
  });
});

describe('checkFileExists', () => {
  it('returns true when the panel file exists', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(true);
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('content');

    const store = useTabStore();
    await store.establishPanel('/file');
    const result = await store.checkFileExists(store.activePanel);

    expect(result).toBe(true);
    expect(sourceFileApi.exists).toHaveBeenCalledWith('/home/test.file');
  });

  it('returns false when the panel file does not exist', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('content');
    sourceFileApi.exists.mockResolvedValue(false);

    const store = useTabStore();
    await store.establishPanel('/file');
    const result = await store.checkFileExists(store.activePanel);

    expect(result).toBe(false);
  });

  it('returns false when panel has no file', async () => {
    const store = useTabStore();
    const panelWithoutFile = { id: 99, name: 'no-file', file: undefined } as any;
    const result = await store.checkFileExists(panelWithoutFile);

    expect(result).toBe(false);
    const { sourceFileApi } = await import('../src/datasources');
    expect(sourceFileApi.exists).not.toHaveBeenCalled();
  });

  it('uses activePanel when no panel argument is provided', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
    sourceFileApi.readFile.mockResolvedValue('content');
    sourceFileApi.exists.mockResolvedValue(true);

    const store = useTabStore();
    await store.establishPanel('/file');
    const result = await store.checkFileExists(undefined);

    expect(result).toBe(true);
    expect(sourceFileApi.exists).toHaveBeenCalled();
  });

  it('returns false when activePanel has no file', async () => {
    const store = useTabStore();
    const result = await store.checkFileExists(undefined);

    expect(result).toBe(false);
  });
});

describe('setActivePanel', () => {
  it('sets activePanel to the panel with the matching id', () => {
    const store = useTabStore();
    const panelA = { id: 1, name: 'A', file: '' };
    const panelB = { id: 2, name: 'B', file: '' };
    store.panels = [store.activePanel, panelA as any, panelB as any];

    store.setActivePanel(2);
    expect(store.activePanel.name).toBe('B');
  });

  it('does nothing when id is not found', () => {
    const store = useTabStore();
    const original = store.activePanel;

    store.setActivePanel(999);
    expect(store.activePanel).toBe(original);
  });
});

describe('closePanel', () => {
  it('removes panel without saving when saveFile is false', async () => {
    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '' };
    store.panels = [{ id: 0, name: 'home', file: '' }, panel as any];

    await store.closePanel(panel as any, false);

    expect(store.panels).toHaveLength(1);
    expect(store.panels[0].id).toBe(0);
  });

  it('saves content before removing panel when saveFile is true', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(true);
    sourceFileApi.saveFile.mockResolvedValue(undefined);

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/file', content: 'data' };
    store.panels = [{ id: 0, name: 'home', file: '' }, panel as any];

    await store.closePanel(panel as any, true);

    expect(sourceFileApi.saveFile).toHaveBeenCalledWith('/path/file', 'data');
    expect(store.panels).toHaveLength(1);
  });

  it('selects next panel when closing the active panel and more panels remain', async () => {
    const store = useTabStore();
    const p1 = { id: 1, name: 'p1', file: '' };
    const p2 = { id: 2, name: 'p2', file: '' };
    store.panels = [{ id: 0, name: 'home', file: '' }, p1 as any, p2 as any];
    store.activePanel = p1 as any;

    await store.closePanel(p1 as any, false);

    expect(store.activePanel.id).toBe(2);
  });

  it('falls back to homePanel when closing the last active panel', async () => {
    const store = useTabStore();
    const p1 = { id: 1, name: 'only', file: '' };
    store.panels = [{ id: 0, name: 'home', file: '' }, p1 as any];
    store.activePanel = p1 as any;

    await store.closePanel(p1 as any, false);

    expect(store.activePanel.id).toBe(0);
    expect(store.activePanel.name).toBe('home');
  });

  it('does not change activePanel when closing a non-active panel', async () => {
    const store = useTabStore();
    const p1 = { id: 1, name: 'p1', file: '' };
    const p2 = { id: 2, name: 'p2', file: '' };
    store.panels = [{ id: 0, name: 'home', file: '' }, p1 as any, p2 as any];
    store.activePanel = p2 as any;

    await store.closePanel(p1 as any, false);

    expect(store.activePanel.id).toBe(2);
  });

  it('is a no-op when panel is undefined', async () => {
    const store = useTabStore();
    const panelsBefore = store.panels.length;

    await store.closePanel(undefined, false);

    expect(store.panels).toHaveLength(panelsBefore);
  });

  it('re-throws CustomError when saveContent fails', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(false);

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/file', content: 'data' };
    store.panels = [{ id: 0, name: 'home', file: '' }, panel as any];

    await expect(store.closePanel(panel as any, true)).rejects.toThrow();
    expect(store.panels).toHaveLength(2);
  });

  it('wraps non-CustomError in CustomError(500) when saveContent fails', async () => {
    const { sourceFileApi } = await import('../src/datasources');

    vi.spyOn(sourceFileApi, 'exists').mockRejectedValue(new TypeError('unexpected'));

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/file', content: 'data' };
    store.panels = [{ id: 0, name: 'home', file: '' }, panel as any];

    await expect(store.closePanel(panel as any, true)).rejects.toThrow();
  });

  it('passes empty string to saveContent when panel content is undefined', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(true);
    sourceFileApi.saveFile.mockResolvedValue(undefined);

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/file', content: undefined };
    store.panels = [{ id: 0, name: 'home', file: '' }, panel as any];

    await store.closePanel(panel as any, true);

    expect(sourceFileApi.saveFile).toHaveBeenCalledWith('/path/file', '');
  });

  it('falls back to homePanel when all panels are removed and active panel is closed', async () => {
    const store = useTabStore();
    store.panels = [];
    const p = { id: 1, name: 'temp', file: '' };
    store.panels.push(p as any);
    store.activePanel = p as any;

    await store.closePanel(p as any, false);

    expect(store.activePanel.id).toBe(0);
    expect(store.activePanel.name).toBe('home');
  });
});

describe('saveContent', () => {
  it('saves content to existing file path and updates panel.file', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(true);
    sourceFileApi.saveFile.mockResolvedValue(undefined);

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/file', content: '' };
    store.panels = [{ id: 0, name: 'home', file: '' }, panel as any];

    await store.saveContent(panel as any, 'new content', true);

    expect(sourceFileApi.saveFile).toHaveBeenCalledWith('/path/file', 'new content');
    expect(panel.content).toBe('new content');
    expect(panel.file).toBe('/path/file');
  });

  it('returns early when target file does not exist and validateFilePath is false', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(false);

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/nonexistent', content: 'old' };

    await store.saveContent(panel as any, 'new content', false);

    expect(panel.content).toBe('new content');
    expect(sourceFileApi.saveFile).not.toHaveBeenCalled();
  });

  it('selects folder and saves when target does not exist and validateFilePath is true', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(false);
    sourceFileApi.selectFolder.mockResolvedValue('/selected/folder');
    sourceFileApi.saveFile.mockResolvedValue(undefined);

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/nonexistent', content: 'old' };

    await store.saveContent(panel as any, 'new content', true);

    expect(sourceFileApi.selectFolder).toHaveBeenCalled();
    expect(sourceFileApi.saveFile).toHaveBeenCalledWith(
      '/selected/folder/nonexistent',
      'new content',
      false,
      true,
    );
    expect(panel.file).toBe('/selected/folder/nonexistent');
  });

  it('uses panel.name when panel.file is undefined', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(false);
    sourceFileApi.selectFolder.mockResolvedValue('/folder');
    sourceFileApi.saveFile.mockResolvedValue(undefined);

    const store = useTabStore();
    const panel = { id: 1, name: 'myName', file: undefined, content: '' };

    await store.saveContent(panel as any, 'content', true);

    expect(sourceFileApi.saveFile).toHaveBeenCalledWith('/folder/myName', 'content', false, true);
  });

  it('throws CustomError(404) when folder selection is cancelled', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(false);
    sourceFileApi.selectFolder.mockResolvedValue(null);

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/nonexistent', content: '' };

    await expect(store.saveContent(panel as any, 'content', true)).rejects.toThrow();
  });

  it('uses activePanel when panel argument is undefined', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(true);
    sourceFileApi.saveFile.mockResolvedValue(undefined);

    const store = useTabStore();
    const panel = { id: 1, name: 'active', file: '/active/file', content: 'old' };
    store.panels = [{ id: 0, name: 'home', file: '' }, panel as any];
    store.activePanel = panel as any;

    await store.saveContent(undefined, 'new content', true);

    expect(sourceFileApi.saveFile).toHaveBeenCalledWith('/active/file', 'new content');
    expect(panel.content).toBe('new content');
  });

  it('uses default validateFilePath=false when called without third argument', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(false);

    const store = useTabStore();
    const panel = { id: 1, name: 'test', file: '/path/nonexistent', content: 'old' };

    await store.saveContent(panel as any, 'new content');

    expect(panel.content).toBe('new content');
    expect(sourceFileApi.selectFolder).not.toHaveBeenCalled();
    expect(sourceFileApi.saveFile).not.toHaveBeenCalled();
  });

  it('is no-op when both panel and activePanel are missing', async () => {
    const store = useTabStore();
    store.activePanel = null as any;

    await store.saveContent(undefined, 'content', false);

    const { sourceFileApi } = await import('../src/datasources');
    expect(sourceFileApi.exists).not.toHaveBeenCalled();
    expect(sourceFileApi.saveFile).not.toHaveBeenCalled();
  });
});

describe('selectConnection', () => {
  it('sets activePanel.connection to the matching connection from store', async () => {
    const { useConnectionStore } = await import('../src/store/connectionStore');
    const mockConn = { ...mongoConn };
    useConnectionStore.mockReturnValue({
      connections: [mockConn],
      freshConnection: vi.fn().mockResolvedValue(undefined),
      fetchTables: vi.fn().mockResolvedValue([]),
      saveConnection: vi.fn(),
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel' } as any;

    await store.selectConnection(mongoConn);

    expect(store.activePanel.connection).toStrictEqual(mockConn);
  });

  it('calls freshConnection for non-DynamoDB connections', async () => {
    const freshConnection = vi.fn().mockResolvedValue(undefined);
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [mongoConn],
      freshConnection,
      fetchTables: vi.fn(),
      saveConnection: vi.fn(),
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel' } as any;

    await store.selectConnection(mongoConn);

    expect(freshConnection).toHaveBeenCalledWith(mongoConn);
    expect(store.activePanel.connection).toStrictEqual(mongoConn);
  });

  it('applies refreshed MongoDB collections returned by freshConnection', async () => {
    const conn = { ...mongoConn };
    const freshConnection = vi
      .fn()
      .mockResolvedValue({ ...conn, collections: [{ name: 'users' }, { name: 'orders' }] });
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [conn],
      freshConnection,
      fetchTables: vi.fn(),
      saveConnection: vi.fn(),
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel' } as any;

    await store.selectConnection(conn);

    expect((store.activePanel.connection as any).collections).toEqual([
      { name: 'users' },
      { name: 'orders' },
    ]);
  });

  it('picks first table from fetchTables for DynamoDB when no activeTable and no favorites', async () => {
    const fetchTables = vi.fn().mockResolvedValue([{ name: 'orders' }, { name: 'users' }]);
    const { useConnectionStore } = await import('../src/store/connectionStore');
    const connWithFavs = { ...dynamoConn, favoriteTables: undefined };
    useConnectionStore.mockReturnValue({
      connections: [connWithFavs],
      freshConnection: vi.fn(),
      fetchTables,
      saveConnection: vi.fn(),
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', activeTable: undefined } as any;

    await store.selectConnection(connWithFavs as any);

    expect(store.activePanel.activeTable).toBe('orders');
    expect(store.activePanel.connection).toStrictEqual(connWithFavs);
  });

  it('picks first matching favorite table over first table for DynamoDB', async () => {
    const fetchTables = vi
      .fn()
      .mockResolvedValue([{ name: 'orders' }, { name: 'users' }, { name: 'products' }]);
    const { useConnectionStore } = await import('../src/store/connectionStore');
    const connWithFavs = { ...dynamoConn, favoriteTables: ['products', 'nonexistent'] };
    useConnectionStore.mockReturnValue({
      connections: [connWithFavs],
      freshConnection: vi.fn(),
      fetchTables,
      saveConnection: vi.fn(),
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', activeTable: undefined } as any;

    await store.selectConnection(connWithFavs as any);

    expect(store.activePanel.activeTable).toBe('products');
  });

  it('does not set activeTable when fetchTables returns empty for DynamoDB', async () => {
    const fetchTables = vi.fn().mockResolvedValue([]);
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [dynamoConn],
      freshConnection: vi.fn(),
      fetchTables,
      saveConnection: vi.fn(),
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', activeTable: undefined } as any;

    await store.selectConnection(dynamoConn);

    expect(store.activePanel.activeTable).toBeUndefined();
  });

  it('does not overwrite activeTable if already set', async () => {
    const fetchTables = vi.fn().mockResolvedValue([{ name: 'orders' }]);
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [dynamoConn],
      freshConnection: vi.fn(),
      fetchTables,
      saveConnection: vi.fn(),
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', activeTable: 'existing' } as any;

    await store.selectConnection(dynamoConn);

    expect(store.activePanel.activeTable).toBe('existing');
  });

  it('throws CustomError(404) when connection is not in store', async () => {
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [],
      freshConnection: vi.fn(),
      fetchTables: vi.fn(),
      saveConnection: vi.fn(),
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel' } as any;

    await expect(store.selectConnection(mongoConn)).rejects.toThrow();
  });
});

describe('toggleFavoriteTable', () => {
  it('removes table from favorites when already present', async () => {
    const saveConnection = vi.fn().mockResolvedValue({ success: true });
    const connWithFavs = { ...dynamoConn, favoriteTables: ['orders', 'users'] };
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [connWithFavs],
      freshConnection: vi.fn(),
      fetchTables: vi.fn(),
      saveConnection,
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', connection: dynamoConn } as any;

    await store.toggleFavoriteTable('orders');

    expect(connWithFavs.favoriteTables).toEqual(['users']);
    expect(saveConnection).toHaveBeenCalledWith(connWithFavs);
    expect((store.activePanel.connection as any).favoriteTables).toEqual(['users']);
  });

  it('adds table to favorites when not present', async () => {
    const saveConnection = vi.fn().mockResolvedValue({ success: true });
    const connWithFavs = { ...dynamoConn, favoriteTables: ['orders'] };
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [connWithFavs],
      freshConnection: vi.fn(),
      fetchTables: vi.fn(),
      saveConnection,
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', connection: dynamoConn } as any;

    await store.toggleFavoriteTable('users');

    expect(connWithFavs.favoriteTables).toEqual(['orders', 'users']);
    expect(saveConnection).toHaveBeenCalledWith(connWithFavs);
  });

  it('initializes favoriteTables when it is undefined', async () => {
    const saveConnection = vi.fn().mockResolvedValue({ success: true });
    const connNoFavs = { ...dynamoConn, favoriteTables: undefined };
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [connNoFavs],
      freshConnection: vi.fn(),
      fetchTables: vi.fn(),
      saveConnection,
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', connection: dynamoConn } as any;

    await store.toggleFavoriteTable('orders');

    expect(connNoFavs.favoriteTables).toEqual(['orders']);
    expect(saveConnection).toHaveBeenCalledWith(connNoFavs);
  });

  it('is no-op when activePanel connection is not DynamoDB', async () => {
    const saveConnection = vi.fn();
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [mongoConn],
      freshConnection: vi.fn(),
      fetchTables: vi.fn(),
      saveConnection,
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', connection: mongoConn } as any;

    await store.toggleFavoriteTable('test');

    expect(saveConnection).not.toHaveBeenCalled();
  });

  it('is no-op when activePanel has no connection', async () => {
    const saveConnection = vi.fn();
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [],
      freshConnection: vi.fn(),
      fetchTables: vi.fn(),
      saveConnection,
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', connection: undefined } as any;

    await store.toggleFavoriteTable('test');

    expect(saveConnection).not.toHaveBeenCalled();
  });

  it('is no-op when connection not found in store', async () => {
    const saveConnection = vi.fn();
    const { useConnectionStore } = await import('../src/store/connectionStore');
    useConnectionStore.mockReturnValue({
      connections: [],
      freshConnection: vi.fn(),
      fetchTables: vi.fn(),
      saveConnection,
    });

    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel', connection: dynamoConn } as any;

    await store.toggleFavoriteTable('test');

    expect(saveConnection).not.toHaveBeenCalled();
  });
});

describe('loadDefaultSnippet', () => {
  it('increments defaultSnippet and sets content on activePanel', () => {
    const store = useTabStore();
    expect(store.defaultSnippet).toBe(0);

    store.loadDefaultSnippet();

    expect(store.defaultSnippet).toBe(1);
    expect(store.activePanel.content).toBe('default code snippet');
  });

  it('is no-op when there is no activePanel', () => {
    const store = useTabStore();
    store.activePanel = null as any;

    store.loadDefaultSnippet();

    expect(store.defaultSnippet).toBe(0);
  });
});

describe('setActiveTable', () => {
  it('sets activeTable on activePanel', () => {
    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel' } as any;

    store.setActiveTable('myTable');

    expect(store.activePanel.activeTable).toBe('myTable');
  });
});

describe('saveQueryResult', () => {
  it('sets queryResult on activePanel', () => {
    const store = useTabStore();
    store.activePanel = { id: 1, name: 'panel' } as any;

    store.saveQueryResult({ items: [1, 2, 3] });

    expect(store.activePanel.queryResult).toEqual({ items: [1, 2, 3] });
  });
});

describe('setPendingInsertQuery / clearPendingInsertQuery', () => {
  it('sets pendingInsertQuery, mode, and increments token', () => {
    const store = useTabStore();
    expect(store.pendingInsertQuery).toBeNull();
    expect(store.pendingInsertToken).toBe(0);

    store.setPendingInsertQuery('SELECT *', 'append_bottom');

    expect(store.pendingInsertQuery).toBe('SELECT *');
    expect(store.pendingInsertMode).toBe('append_bottom');
    expect(store.pendingInsertToken).toBe(1);
  });

  it('defaults mode to cursor', () => {
    const store = useTabStore();
    store.setPendingInsertQuery('test');

    expect(store.pendingInsertMode).toBe('cursor');
    expect(store.pendingInsertToken).toBe(1);
  });

  it('increments token on each call', () => {
    const store = useTabStore();
    store.setPendingInsertQuery('q1');
    store.setPendingInsertQuery('q2');
    expect(store.pendingInsertToken).toBe(2);
  });

  it('clears pendingInsertQuery while preserving token', () => {
    const store = useTabStore();
    store.setPendingInsertQuery('SELECT *');
    const token = store.pendingInsertToken;

    store.clearPendingInsertQuery();

    expect(store.pendingInsertQuery).toBeNull();
    expect(store.pendingInsertToken).toBe(token);
  });
});

describe('getters', () => {
  describe('activeConnection', () => {
    it('returns the connection from activePanel', () => {
      const store = useTabStore();
      store.activePanel = { id: 1, name: 'p', connection: dynamoConn } as any;

      expect(store.activeConnection).toStrictEqual(dynamoConn);
    });

    it('returns undefined when activePanel has no connection', () => {
      const store = useTabStore();
      expect(store.activeConnection).toBeUndefined();
    });
  });

  describe('activeQueryResult', () => {
    it('returns queryResult from activePanel', () => {
      const store = useTabStore();
      store.activePanel = { id: 1, name: 'p', queryResult: { data: 'test' } } as any;

      expect(store.activeQueryResult).toEqual({ data: 'test' });
    });

    it('returns undefined when no queryResult', () => {
      const store = useTabStore();
      expect(store.activeQueryResult).toBeUndefined();
    });
  });

  describe('activeSearchIndexOption', () => {
    it('returns empty array when activePanel has no connection', () => {
      const store = useTabStore();
      store.activePanel = { id: 1, name: 'p', connection: undefined } as any;

      expect(store.activeSearchIndexOption).toEqual([]);
    });

    it('returns empty array when connection is not a search connection', async () => {
      const { isSearchConnection } = await import('../src/store/connectionStore');
      isSearchConnection.mockReturnValue(false);

      const store = useTabStore();
      store.activePanel = { id: 1, name: 'p', connection: mongoConn } as any;

      expect(store.activeSearchIndexOption).toEqual([]);
    });

    it('returns formatted index options for search connection with indices', async () => {
      const { isSearchConnection } = await import('../src/store/connectionStore');
      isSearchConnection.mockReturnValue(true);

      const store = useTabStore();
      store.activePanel = { id: 1, name: 'p', connection: searchConn } as any;

      expect(store.activeSearchIndexOption).toEqual([
        { label: 'index-1', value: 'index-1' },
        { label: 'index-2', value: 'index-2' },
      ]);
    });

    it('returns empty array for search connection with no indices', async () => {
      const { isSearchConnection } = await import('../src/store/connectionStore');
      isSearchConnection.mockReturnValue(true);

      const store = useTabStore();
      const connNoIndices = { ...searchConn, indices: undefined };
      store.activePanel = { id: 1, name: 'p', connection: connNoIndices } as any;

      expect(store.activeSearchIndexOption).toEqual([]);
    });
  });
});

it('keeps connection panel identities unique after closing a middle tab and reopening it', async () => {
  const { sourceFileApi } = await import('../src/datasources');
  sourceFileApi.getPathInfo.mockResolvedValue(undefined);
  const store = useTabStore();
  await store.establishPanel(searchConn);
  await store.establishPanel(searchConn);
  await store.establishPanel(searchConn);
  const retained = store.activePanel;
  await store.closePanel(store.panels[2], false);
  expect(store.activePanel.id).toBe(retained.id);
  await store.establishPanel(searchConn);
  expect(new Set(store.panels.map(p => p.id)).size).toBe(4);
  expect(new Set(store.panels.map(p => p.name)).size).toBe(4);
  await store.closePanel(store.activePanel, false);
  expect(store.activePanel.id).toBe(retained.id);
});

it('opens a recovered query in a separate unsaved search tab without touching local files', async () => {
  const { sourceFileApi } = await import('../src/datasources');
  const { isSearchConnection } = await import('../src/store/connectionStore');
  isSearchConnection.mockReturnValue(true);
  const store = useTabStore();
  await store.establishPanel(searchConn, 'GET /books/_search');
  expect(store.activePanel.content).toBe('GET /books/_search');
  expect(store.activePanel.file).toBeUndefined();
  expect(sourceFileApi.getPathInfo).not.toHaveBeenCalled();
  expect(sourceFileApi.readFile).not.toHaveBeenCalled();
  expect(sourceFileApi.saveFile).not.toHaveBeenCalled();
});

it('separates edited restored tabs from unrelated local work on account lock', async () => {
  const { isSearchConnection } = await import('../src/store/connectionStore');
  isSearchConnection.mockReturnValue(true);
  const { sourceFileApi } = await import('../src/datasources');
  const store = useTabStore();
  await store.establishPanel(searchConn);
  const personal = store.activePanel.name;
  await store.establishPanel(searchConn, 'untouched', 'bob');
  await store.establishPanel(searchConn, 'query', 'alice');
  expect(store.unsavedWorkspace('alice')).toEqual([]);
  await store.saveContent(undefined, 'private edits');
  expect(sourceFileApi.exists).not.toHaveBeenCalled();
  expect(store.unsavedWorkspace('alice')).toEqual(['private edits']);
  expect(store.unsavedWorkspace('bob')).toEqual([]);
  store.detachWorkspace('alice');
  expect(store.activePanel.workspaceOwner).toBeUndefined();
  expect(store.panels.map(p => p.name)).toContain(personal);
  expect(store.panels.some(p => p.workspaceOwner === 'bob')).toBe(true);
  expect(store.panels.some(p => p.workspaceOwner === 'alice')).toBe(false);
});

it('updates only the active connection at its current revision', () => {
  const store = useTabStore();
  const connection = { ...searchConn, id: 15, revision: 'current' };
  store.activePanel = { ...store.activePanel, connection };
  store.updateActiveConnection({ ...connection, id: 19, name: 'other' });
  store.updateActiveConnection({ ...connection, revision: 'old', name: 'stale' });
  expect(store.activePanel.connection).toEqual(connection);
  store.updateActiveConnection({ ...connection, name: 'refreshed' });
  expect(store.activePanel.connection?.name).toBe('refreshed');
});

describe('workspace title bar', () => {
  it('inherits a validated target by value without probing a same-named file', async () => {
    const { isSearchConnection } = await import('../src/store/connectionStore');
    isSearchConnection.mockReturnValue(true);
    const { sourceFileApi } = await import('../src/datasources');
    const store = useTabStore();
    const current = { ...searchConn, activeIndex: searchConn.indices[0] };
    store.addPanel({ name: 'A', content: 'original', connection: current, queryResult: 'old' });
    const source = store.activePanel;
    expect(store.newQuery(current, source)).toBe(false);
    expect(store.activePanel).toMatchObject({
      content: '',
      editorType: 'ES_EDITOR_QUERY',
      connection: { activeIndex: { index: 'index-1' } },
    });
    expect(store.activePanel.connection).not.toBe(source.connection);
    expect(store.activePanel.queryResult).toBeUndefined();
    expect(store.activePanel.file).toBeUndefined();
    await store.saveContent(undefined, 'draft');
    expect(sourceFileApi.getPathInfo).not.toHaveBeenCalled();
    expect(sourceFileApi.exists).not.toHaveBeenCalled();
    expect(sourceFileApi.saveFile).not.toHaveBeenCalled();
    expect(store.newQuery({ ...current, indices: [] }, source)).toBe(true);
    expect(store.activePanel.connection?.activeIndex).toBeUndefined();
    expect(source.connection?.activeIndex?.index).toBe('index-1');
  });

  it('keeps the selected Mongo collection and Dynamo table only while available', () => {
    const store = useTabStore();
    const mongo = { ...mongoConn, activeDatabase: 'app', collections: [{ name: 'people' }] };
    store.addPanel({ name: 'Mongo', connection: mongo, activeTable: 'people' });
    store.newQuery(mongo, store.activePanel);
    expect(store.activePanel).toMatchObject({
      activeTable: 'people',
      content: '',
      editorType: 'MONGO_EDITOR',
    });
    const dynamo = { ...dynamoConn, tables: [{ name: 'table' }] };
    store.addPanel({ name: 'Dynamo', connection: dynamo, activeTable: 'table' });
    store.newQuery(dynamo, store.activePanel);
    expect(store.activePanel).toMatchObject({
      activeTable: 'table',
      content: '',
      editorType: 'DYNAMO_EDITOR_SQL',
    });
    expect(store.newQuery({ ...dynamo, tables: [] }, store.activePanel)).toBe(true);
    expect(store.activePanel.activeTable).toBeUndefined();
  });

  it('requires an explicit database after a selected database disappears', () => {
    const store = useTabStore();
    const original = {
      ...mongoConn,
      database: 'default',
      activeDatabase: 'old',
      collections: [{ name: 'orders' }],
    };
    store.addPanel({ name: 'Mongo', connection: original, activeTable: 'orders' });
    expect(store.newQuery({ ...original, databases: [] }, store.activePanel)).toBe(true);
    expect(store.activePanel).toMatchObject({
      needsDatabaseSelection: true,
      connection: { database: 'default', collections: [] },
    });
    expect(store.activePanel.activeTable).toBeUndefined();
    expect(store.newQuery(original, store.activePanel)).toBe(true);
    expect(store.activePanel.needsDatabaseSelection).toBe(true);
  });

  it('pins Home, reorders without changing the selection and closes a frozen set', async () => {
    const store = useTabStore();
    ['A', 'B', 'C'].forEach(name => store.addPanel({ name }));
    const [home, a, b, c] = store.panels;
    store.movePanel(home.id, 2);
    store.movePanel(c.id, 0);
    expect(store.panels).toEqual([home, a, b, c]);
    store.movePanel(c.id, 2);
    expect(store.activePanel).toBe(c);
    expect(store.closeTargets(c.id, 'right')).toEqual([b]);
    const targets = store.closeTargets(c.id, 'others');
    expect(targets).toEqual([a, b]);
    store.addPanel({ name: 'D' });
    store.setActivePanel(a.id);
    await store.closeGroup(targets, c, []);
    expect(store.activePanel).toBe(c);
    expect(store.panels.map(p => p.name)).toEqual(['home', 'C', 'D']);
    await store.closePanel(c, false);
    const replacement = store.activePanel;
    await store.closePanel(c, true);
    expect(store.activePanel).toBe(replacement);
  });

  it('keeps all tabs on partial save failure including those marked for discard', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    const { isPanelDirty } = await import('../src/store/tabStore');
    sourceFileApi.exists.mockResolvedValue(false);
    sourceFileApi.selectFolder.mockResolvedValue('/work');
    sourceFileApi.saveFile
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Full'));
    const store = useTabStore();
    ['A', 'B', 'C', 'D'].forEach(name => store.addPanel({ name, content: '' }));
    const [, a, b, c, d] = store.panels;
    [b, c, d].forEach(p => (p.content = 'edit'));
    const targets = store.closeTargets(a.id, 'right');
    await expect(store.closeGroup(targets, a, [b.id, d.id])).rejects.toThrow('Full');
    expect(store.panels).toHaveLength(5);
    expect(isPanelDirty(b)).toBe(false);
    expect(isPanelDirty(c)).toBe(true);
    expect(isPanelDirty(d)).toBe(true);
    expect(d.saveError).toBe('Full');
    sourceFileApi.exists.mockImplementation(
      async (path: string) => path === b.file || path === d.file,
    );
    await store.closeGroup(targets, a, [d.id]);
    expect(store.panels.map(p => p.name)).toEqual(['home', 'A']);
    expect(sourceFileApi.saveFile).toHaveBeenCalledTimes(3);
  });

  it('does not close a changed file or save to a detached panel', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    const store = useTabStore();
    store.addPanel({ name: 'A', file: '/A', content: 'draft' });
    const a = store.activePanel;
    sourceFileApi.exists.mockResolvedValue(true);
    sourceFileApi.saveFile.mockImplementationOnce(async () => {
      a.content = 'edited again';
    });
    await expect(store.closePanel(a, true)).rejects.toThrow();
    expect(store.activePanel).toBe(a);
    expect(a.baseline).toBe('draft');
    expect(a.content).toBe('edited again');
    await store.closePanel(a, false);
    await expect(store.saveContent(a, 'detached', true)).rejects.toThrow();
    expect(sourceFileApi.saveFile).toHaveBeenCalledTimes(1);
  });
});

describe('workspace save location and ownership', () => {
  const openDraft = () => {
    const store = useTabStore();
    store.addPanel({ name: 'Orders.search', content: '', workspaceOwner: 'alice' });
    const panel = store.activePanel;
    return { store, panel };
  };

  it('allows explicit selection inside a nested mobile directory and cancel leaves a draft', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    mobile.isMobile = true;
    try {
      const { store, panel } = openDraft();
      sourceFileApi.selectFolder.mockResolvedValue('/sandbox/.dockit');
      sourceFileApi.exists.mockResolvedValue(false);
      const saving = store.saveContent(panel, 'query', true);
      await vi.waitFor(() => expect(store.saveLocation?.filename).toBe('Orders.search'));
      expect(sourceFileApi.saveFile).not.toHaveBeenCalled();
      store.saveLocation?.resolve();
      await expect(saving).rejects.toMatchObject({ status: 404 });
      expect(panel.file).toBeUndefined();
      expect(panel.content).toBe('query');
      expect(panel.saving).toBe(false);
      const retry = store.saveContent(panel, 'query', true);
      await vi.waitFor(() => expect(store.saveLocation?.panelId).toBe(panel.id));
      const path = '/sandbox/.dockit/Archive/Report.search';
      store.saveLocation?.resolve(path);
      await retry;
      expect(sourceFileApi.saveFile).toHaveBeenCalledExactlyOnceWith(path, 'query', false, true);
      expect(panel).toMatchObject({ file: path, name: 'Report.search', baseline: 'query' });
    } finally {
      mobile.isMobile = false;
    }
  });
  it('prevents a late confirmation from overwriting a file opened by another tab', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    const { ask } = await import('@tauri-apps/plugin-dialog');
    const { store, panel } = openDraft();
    sourceFileApi.selectFolder.mockResolvedValue('C:\\work');
    sourceFileApi.exists.mockResolvedValue(true);
    vi.mocked(ask).mockImplementationOnce(async () => {
      store.addPanel({ name: 'Orders', file: 'c:/work/Orders.search', content: 'keep' });
      return true;
    });
    await expect(store.saveContent(panel, 'new', true)).rejects.toMatchObject({ status: 409 });
    expect(sourceFileApi.saveFile).not.toHaveBeenCalled();
    expect(panel.file).toBeUndefined();
    expect(store.activePanel.content).toBe('keep');
  });
  it('keeps the latest version across reorder and serializes autosave writes', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    const { store, panel } = openDraft();
    panel.file = '/work/Orders.search';
    sourceFileApi.exists.mockResolvedValue(true);
    let finish!: () => void;
    sourceFileApi.saveFile.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        }),
    );
    const first = store.saveContent(panel, 'first');
    await vi.waitFor(() => expect(sourceFileApi.saveFile).toHaveBeenCalledTimes(1));
    const second = store.saveContent(panel, 'second');
    store.addPanel({ name: 'B', content: 'remain' });
    store.movePanel(panel.id, 2);
    expect(panel.saving).toBe(true);
    await expect(store.closePanel(panel, false)).rejects.toMatchObject({ status: 409 });
    finish();
    await Promise.all([first, second]);
    expect(sourceFileApi.saveFile).toHaveBeenLastCalledWith(panel.file, 'second');
    expect(panel).toMatchObject({ saving: false, baseline: 'second', content: 'second' });
    expect(store.activePanel.content).toBe('remain');
  });
  it('cancels pending selection after the draft owner is detached', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    const { store, panel } = openDraft();
    sourceFileApi.selectFolder.mockImplementationOnce(async () => {
      store.detachWorkspace('alice');
      return '/work';
    });
    await expect(store.saveContent(panel, 'private', true)).rejects.toMatchObject({ status: 409 });
    expect(sourceFileApi.saveFile).not.toHaveBeenCalled();
  });
});

it('does not activate late reads once the route or connection action has changed', async () => {
  const store = useTabStore();
  const { sourceFileApi } = await import('../src/datasources');
  let current = true;
  sourceFileApi.getPathInfo.mockResolvedValue(mockPathInfo);
  sourceFileApi.readFile.mockImplementation(async () => {
    current = false;
    return 'late';
  });
  await store.establishPanel('/script.search', undefined, undefined, () => current);
  expect(store.panels).toHaveLength(1);
  current = true;
  await store.establishPanel(searchConn, undefined, undefined, () => current);
  expect(store.panels).toHaveLength(1);
  expect(store.activePanel.id).toBe(0);
});

describe('draft recovery when detaching a workspace', () => {
  it('recovers failed file-backed changes and excludes successful saves', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(false);
    sourceFileApi.selectFolder.mockResolvedValue('/work');
    const store = useTabStore();
    store.addPanel({
      name: 'Draft.search',
      workspaceOwner: 'alice',
      content: 'initial',
      restoredText: 'initial',
    });
    const panel = store.activePanel;
    await store.saveContent(panel, 'saved', true);
    expect(store.unsavedWorkspace('alice')).toEqual([]);
    sourceFileApi.exists.mockResolvedValue(true);
    sourceFileApi.saveFile.mockRejectedValueOnce(new Error('disk full'));
    await expect(store.saveContent(panel, 'initial')).rejects.toThrow('disk full');
    expect(store.unsavedWorkspace('alice')).toEqual(['initial']);
    expect(store.unsavedWorkspace('bob')).toEqual([]);
    await store.saveContent(panel, 'initial', true);
    expect(store.unsavedWorkspace('alice')).toEqual([]);
    sourceFileApi.saveFile.mockRejectedValueOnce(new Error('disk full'));
    await expect(store.saveContent(panel, '')).rejects.toThrow('disk full');
    expect(store.unsavedWorkspace('alice')).toEqual(['']);
  });
  it('protects an undo queued behind an older write when the account is locked', async () => {
    const { sourceFileApi } = await import('../src/datasources');
    sourceFileApi.exists.mockResolvedValue(true);
    let finish!: () => void;
    sourceFileApi.saveFile.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        }),
    );
    const store = useTabStore();
    store.addPanel({
      name: 'Draft.search',
      workspaceOwner: 'alice',
      file: '/work/Draft.search',
      content: 'original',
    });
    const panel = store.activePanel;
    const first = store.saveContent(panel, 'pending');
    await vi.waitFor(() => expect(sourceFileApi.saveFile).toHaveBeenCalledOnce());
    expect(store.unsavedWorkspace('alice')).toEqual(['pending']);
    const undo = store.saveContent(panel, 'original');
    expect(store.unsavedWorkspace('alice')).toEqual(['original']);
    store.detachWorkspace('alice');
    finish();
    await Promise.all([expect(first).rejects.toThrow(), expect(undo).rejects.toThrow()]);
    expect(sourceFileApi.saveFile).toHaveBeenCalledTimes(1);
    expect(store.unsavedWorkspace('alice')).toEqual([]);
  });
});
