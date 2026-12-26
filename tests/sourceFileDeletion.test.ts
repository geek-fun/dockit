import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';

import { remove } from '@tauri-apps/plugin-fs';
import { PathTypeEnum, PathInfo, sourceFileApi } from '../src/datasources/sourceFileApi';
import * as datasources from '../src/datasources';
import { CustomError } from '../src/common/customError';
import { useFileStore, ToolBarAction } from '../src/store/fileStore';
import { isPanelDirty, useTabStore } from '../src/store/tabStore';

vi.mock('../src/common/monaco', () => ({ defaultCodeSnippet: '' }));
vi.mock('../src/store/connectionStore', () => ({}));

vi.mock('@tauri-apps/plugin-fs', () => ({ remove: vi.fn() }));
vi.mock('@tauri-apps/api/path', () => ({ sep: () => '/' }));
vi.mock('../src/common', async () => {
  const actual = await vi.importActual<typeof import('../src/common/customError')>(
    '../src/common/customError',
  );

  return {
    ...actual,
    debug: vi.fn(),
  };
});
vi.mock('../src/datasources', () => ({
  PathTypeEnum: { FILE: 'FILE', FOLDER: 'FOLDER' },
  sourceFileApi: {
    deleteFileOrFolder: vi.fn(),
    exists: vi.fn(),
    getPathInfo: vi.fn(),
    readDir: vi.fn(),
    saveFile: vi.fn(),
    renameFileOrFolder: vi.fn(),
  },
}));

const removePath = vi.mocked(remove);
const deleteViaStore = vi.mocked(datasources.sourceFileApi.deleteFileOrFolder);

beforeEach(() => {
  removePath.mockReset();
  removePath.mockResolvedValue(undefined);
  deleteViaStore.mockReset();
});

describe('sourceFileApi.deleteFileOrFolder', () => {
  it.each([
    [PathTypeEnum.FILE, false],
    [PathTypeEnum.FOLDER, true],
  ])('removes a %s with exactly one remove call', async (type, recursive) => {
    const path = '/synthetic/target';

    await sourceFileApi.deleteFileOrFolder(path, type);

    expect(removePath).toHaveBeenCalledTimes(1);
    expect(removePath).toHaveBeenCalledWith(path, { recursive });
  });

  it('wraps failures in a CustomError(500) without retrying with broader removal options', async () => {
    removePath.mockRejectedValueOnce(new Error('Permission denied'));

    const rejection = sourceFileApi.deleteFileOrFolder('/synthetic/target', PathTypeEnum.FILE);

    await expect(rejection).rejects.toBeInstanceOf(CustomError);
    await expect(rejection).rejects.toMatchObject({
      status: 500,
      details: 'Permission denied',
    });
    expect(removePath).toHaveBeenCalledTimes(1);
  });
});

describe('fileStore.deleteFileOrFolder', () => {
  const entry = (path: string, type: PathTypeEnum): PathInfo => ({
    path,
    name: path.split('/').pop() ?? path,
    displayPath: path,
    type,
  });

  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('removes the targeted entry from the list locally and does not refetch', async () => {
    const store = useFileStore();
    const fileA = entry('/synthetic/a.txt', PathTypeEnum.FILE);
    const folderB = entry('/synthetic/b', PathTypeEnum.FOLDER);
    store.fileList = [fileA, folderB];
    const refetch = vi.spyOn(store, 'fetchFileList').mockResolvedValue();

    await store.deleteFileOrFolder(folderB);

    expect(deleteViaStore).toHaveBeenCalledTimes(1);
    expect(deleteViaStore).toHaveBeenCalledWith(folderB.path, folderB.type);
    expect(store.fileList).toEqual([fileA]);
    expect(refetch).not.toHaveBeenCalled();
  });

  it('keeps the list untouched when the removal fails', async () => {
    const store = useFileStore();
    const fileA = entry('/synthetic/a.txt', PathTypeEnum.FILE);
    const folderB = entry('/synthetic/b', PathTypeEnum.FOLDER);
    store.fileList = [fileA, folderB];
    deleteViaStore.mockRejectedValueOnce(new Error('denied'));

    await expect(store.deleteFileOrFolder(folderB)).rejects.toThrow('denied');
    expect(store.fileList).toEqual([fileA, folderB]);
  });
});

describe('file workspace navigation', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });
  it('keeps the latest directory and its entries together when an earlier read arrives late', async () => {
    const files = useFileStore();
    const { getPathInfo, readDir } = datasources.sourceFileApi;
    vi.mocked(getPathInfo).mockImplementation(async path => ({
      name: path,
      path,
      displayPath: path,
      type: PathTypeEnum.FOLDER,
    }));
    let finish!: () => void;
    vi.mocked(readDir).mockImplementationOnce(
      () =>
        new Promise<PathInfo[]>(resolve => {
          finish = () => resolve([]);
        }),
    );
    const late = files.changeDirectory('/work/A');
    await vi.waitFor(() => expect(readDir).toHaveBeenCalledTimes(1));
    vi.mocked(readDir).mockResolvedValueOnce([
      { path: '/work/B/file', name: 'file', displayPath: 'B/file', type: PathTypeEnum.FILE },
    ]);
    await files.changeDirectory('/work/B');
    finish();
    await late;
    expect(files.activePath?.path).toBe('/work/B');
    expect(files.fileList[0]?.path).toBe('/work/B/file');
  });
  it('does not truncate existing files on creation or rename', async () => {
    const files = useFileStore();
    const { exists, saveFile, renameFileOrFolder } = datasources.sourceFileApi;
    vi.mocked(exists).mockResolvedValue(true);
    await expect(
      files.createFileOrFolder(ToolBarAction.ADD_DOCUMENT, 'Query.search'),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      files.renameFileOrFolder('/work/Old.search', '/work/Query.search'),
    ).rejects.toMatchObject({ status: 409 });
    expect(saveFile).not.toHaveBeenCalled();
    expect(renameFileOrFolder).not.toHaveBeenCalled();
  });

  it('creates a script in the selected directory even if the folder has a query suffix', async () => {
    const files = useFileStore();
    const { exists, saveFile, readDir } = datasources.sourceFileApi;
    files.activePath = {
      path: '/work/Queries.mongo',
      name: 'Queries.mongo',
      displayPath: 'Queries.mongo',
      type: PathTypeEnum.FOLDER,
    };
    vi.mocked(exists).mockResolvedValue(false);
    vi.mocked(readDir).mockResolvedValueOnce([]);
    await files.createFileOrFolder(ToolBarAction.ADD_DOCUMENT, 'Orders.mongo');
    expect(saveFile).toHaveBeenCalledWith('/work/Queries.mongo/Orders.mongo', '', false, true);
  });
});

describe('open scripts in the file workspace', () => {
  const path = '/work/Archive/A.search';
  const folder = {
    name: 'Archive',
    path: '/work/Archive',
    displayPath: '~/Archive',
    type: PathTypeEnum.FOLDER,
  };
  const api = vi.mocked(datasources.sourceFileApi, true);
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    api.exists.mockResolvedValue(false);
    api.readDir.mockResolvedValue([]);
    const tabs = useTabStore();
    tabs.addPanel({
      name: '~/Archive-old/B.search',
      file: '/work/Archive-old/B.search',
      content: 'other',
    });
    tabs.addPanel({ name: '~/Archive/A.search', file: path, content: 'keep' });
  });

  it('keeps edits and tracks the renamed file and its parent on subsequent saves', async () => {
    const tabs = useTabStore();
    const files = useFileStore();
    const panel = tabs.activePanel;
    panel.content = 'edit';
    await files.renameFileOrFolder(folder.path, '/work/Renamed');
    expect(panel.name).toBe('~/Renamed/A.search');
    await files.renameFileOrFolder('/work/Renamed/A.search', '/work/Renamed/B.search');
    expect(tabs.panels[1].file).toBe('/work/Archive-old/B.search');
    expect(panel).toMatchObject({
      name: '~/Renamed/B.search',
      file: '/work/Renamed/B.search',
      content: 'edit',
    });
    expect(isPanelDirty(panel)).toBe(true);
    api.exists.mockResolvedValue(true);
    await tabs.saveContent(panel, 'done');
    expect(api.saveFile).toHaveBeenCalledExactlyOnceWith('/work/Renamed/B.search', 'done');
  });

  it('keeps deleted files as drafts and never autosaves to a replacement at the same path', async () => {
    const tabs = useTabStore();
    const panel = tabs.activePanel;
    await useFileStore().deleteFileOrFolder(folder);
    expect(panel.file).toBeUndefined();
    expect(panel.content).toBe('keep');
    expect(isPanelDirty(panel)).toBe(true);
    expect(tabs.panels[1].file).toBe('/work/Archive-old/B.search');
    api.exists.mockResolvedValue(true);
    await tabs.saveContent(panel, 'new draft');
    expect(api.saveFile).not.toHaveBeenCalled();
  });

  it('leaves bindings intact on failure and prevents a delete during an autosave', async () => {
    const tabs = useTabStore();
    const files = useFileStore();
    const panel = tabs.activePanel;
    api.renameFileOrFolder.mockRejectedValueOnce(new Error('denied'));
    await expect(files.renameFileOrFolder(folder.path, '/work/Renamed')).rejects.toThrow('denied');
    expect(panel.file).toBe(path);
    api.exists.mockResolvedValue(true);
    const saving = tabs.saveContent(panel, 'changed');
    await expect(files.deleteFileOrFolder(folder)).rejects.toMatchObject({ status: 409 });
    expect(api.deleteFileOrFolder).not.toHaveBeenCalled();
    await saving;
    expect(api.saveFile).toHaveBeenCalledExactlyOnceWith(path, 'changed');
  });

  it('does not let a parallel create take the destination of a pending rename', async () => {
    const files = useFileStore();
    files.activePath = folder;
    const moving = files.renameFileOrFolder(path, folder.path + '/B.search');
    await expect(
      files.createFileOrFolder(ToolBarAction.ADD_DOCUMENT, 'B.search'),
    ).rejects.toMatchObject({ status: 409 });
    await moving;
    expect(api.saveFile).not.toHaveBeenCalled();
    expect(useTabStore().activePanel.file).toBe(folder.path + '/B.search');
  });
});
