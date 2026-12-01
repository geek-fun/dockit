import { setActivePinia, createPinia } from 'pinia';

import { remove } from '@tauri-apps/plugin-fs';
import { PathTypeEnum, PathInfo, sourceFileApi } from '../src/datasources/sourceFileApi';
import * as datasources from '../src/datasources';
import { CustomError } from '../src/common/customError';
import { useFileStore } from '../src/store/fileStore';

jest.mock('@tauri-apps/plugin-fs', () => ({ remove: jest.fn() }));
jest.mock('@tauri-apps/api/path', () => ({ sep: () => '/' }));
jest.mock('../src/common', () => ({
  ...jest.requireActual('../src/common/customError'),
  debug: jest.fn(),
}));
jest.mock('../src/datasources', () => ({
  PathTypeEnum: { FILE: 'FILE', FOLDER: 'FOLDER' },
  sourceFileApi: { deleteFileOrFolder: jest.fn() },
}));

const removePath = jest.mocked(remove);
const deleteViaStore = jest.mocked(datasources.sourceFileApi.deleteFileOrFolder);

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
    const refetch = jest.spyOn(store, 'fetchFileList').mockResolvedValue();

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
