import { remove } from '@tauri-apps/plugin-fs';
import { PathTypeEnum, sourceFileApi } from '../src/datasources/sourceFileApi';

jest.mock('@tauri-apps/plugin-fs', () => ({ remove: jest.fn() }));
jest.mock('@tauri-apps/api/path', () => ({ sep: () => '/' }));
jest.mock('../src/common', () => ({
  ...jest.requireActual('../src/common/customError'),
  debug: jest.fn(),
}));

const removePath = jest.mocked(remove);

beforeEach(() => {
  removePath.mockReset();
  removePath.mockResolvedValue(undefined);
});

it.each([
  [PathTypeEnum.FILE, false],
  [PathTypeEnum.FOLDER, true],
])('removes a confirmed %s with exactly one request', async (type, recursive) => {
  const path = '/synthetic/target';

  await sourceFileApi.deleteFileOrFolder(path, type);

  expect(removePath).toHaveBeenCalledTimes(1);
  expect(removePath).toHaveBeenCalledWith(path, { recursive });
});

it('surfaces the failure without retrying with broader removal options', async () => {
  removePath.mockRejectedValueOnce(new Error('Permission denied'));

  await expect(
    sourceFileApi.deleteFileOrFolder('/synthetic/target', PathTypeEnum.FILE),
  ).rejects.toThrow('Permission denied');
  expect(removePath).toHaveBeenCalledTimes(1);
});
