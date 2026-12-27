import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exists, mkdir, readDir, readTextFile, writeTextFile, stat } from '@tauri-apps/plugin-fs';
import { sourceFileApi } from '@/datasources/sourceFileApi';
import mobile from '../src-tauri/capabilities/mobile.json';

vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@/common', () => ({ debug: vi.fn() }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'ios' }));
vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: async () => '/sandbox',
  sep: () => '/',
  basename: async (path: string) => path.split('/').at(-1),
  extname: async (path: string) => path.split('.').at(-1),
  isAbsolute: async (path: string) => path.startsWith('/'),
  join: async (...parts: string[]) => parts.join('/'),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppData: 'AppData' },
  exists: vi.fn(),
  mkdir: vi.fn(),
  readDir: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  stat: vi.fn(),
}));

describe('mobile workspace scripts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exists).mockResolvedValue(false);
  });

  it.each(['Books.search', '.dockit/Books.search', '/sandbox/.dockit/Books.search'])(
    'uses a single scoped path for %s',
    async path => {
      vi.mocked(exists).mockResolvedValue(true);
      vi.mocked(readTextFile).mockResolvedValue('GET /books');
      expect(await sourceFileApi.exists(path)).toBe(true);
      await sourceFileApi.saveFile(path, 'GET /books');
      expect(await sourceFileApi.readFile(path)).toBe('GET /books');
      expect(writeTextFile).toHaveBeenCalledWith('.dockit/Books.search', 'GET /books', {
        baseDir: 'AppData',
        append: false,
      });
      expect(readTextFile).toHaveBeenCalledWith('.dockit/Books.search', { baseDir: 'AppData' });
      expect(vi.mocked(exists).mock.calls.map(([name]) => name)).toEqual([
        '.dockit/Books.search',
        '.dockit',
        '.dockit/Books.search',
      ]);
    },
  );

  it('probes only the script folder when opening a new connection', async () => {
    expect(await sourceFileApi.getPathInfo('Books.search')).toBeUndefined();
    expect(exists).toHaveBeenCalledExactlyOnceWith('.dockit/Books.search', { baseDir: 'AppData' });
    expect(mobile.permissions).toContain('fs:allow-exists');
    expect(mobile.permissions.filter(permission => typeof permission === 'object')).toEqual([
      {
        identifier: 'fs:scope',
        allow: [{ path: '$APPDATA/.dockit' }, { path: '$APPDATA/.dockit/**' }],
      },
    ]);
  });

  it('creates the scoped directory on save and resolves the same file on reopen', async () => {
    const folder = await sourceFileApi.selectFolder();
    expect(folder).toBe('/sandbox/.dockit');
    expect(mkdir).toHaveBeenCalledWith('.dockit', { baseDir: 'AppData', recursive: true });
    vi.mocked(exists).mockResolvedValue(true);
    for (const path of ['Books.search', folder + '/Books.search']) {
      const info = await sourceFileApi.getPathInfo(path);
      expect(info?.path).toBe('/sandbox/.dockit/Books.search');
      expect(exists).toHaveBeenLastCalledWith('.dockit/Books.search', { baseDir: 'AppData' });
    }
  });
  it('creates nested folders and uses the same app-data scope for write, append and read', async () => {
    const folder = '.dockit/archive';
    const path = folder + '/Logs.search';
    const scope = { baseDir: 'AppData' };
    await sourceFileApi.createFolder('/sandbox/' + folder);
    expect(mkdir).toHaveBeenCalledWith(folder, { ...scope, recursive: true });
    await sourceFileApi.saveFile(path, 'first');
    expect(writeTextFile).toHaveBeenCalledWith(path, 'first', { ...scope, append: false });
    vi.mocked(exists).mockResolvedValue(true);
    await sourceFileApi.saveFile(path, 'second', true);
    expect(writeTextFile).toHaveBeenLastCalledWith(path, 'second', { ...scope, append: true });
    vi.mocked(readTextFile).mockResolvedValue('firstsecond');
    expect(await sourceFileApi.readFile(path)).toBe('firstsecond');
    expect(readTextFile).toHaveBeenCalledWith(path, scope);
  });
  it('hides dotfiles and keeps scripts visible when file metadata is unavailable', async () => {
    const entry = { isFile: true, isDirectory: false, isSymlink: false };
    vi.mocked(readDir).mockResolvedValue([
      { ...entry, name: '.hidden' },
      { ...entry, name: 'Logs.search' },
    ]);
    vi.mocked(stat).mockRejectedValueOnce(new Error('metadata unavailable'));
    expect(await sourceFileApi.readDir()).toMatchObject([
      { name: 'Logs.search', path: '/sandbox/.dockit/Logs.search' },
    ]);
    expect(readDir).toHaveBeenCalledWith('.dockit', { baseDir: 'AppData' });
    expect(stat).toHaveBeenCalledTimes(1);
  });
});

it.each([
  '../secret.search',
  '/elsewhere/file.search',
  '.dockit/../outside.search',
  '..\\file.search',
])('rejects a mobile path outside the script root before probing %s', async path => {
  vi.clearAllMocks();
  await expect(sourceFileApi.saveFile(path, 'ignored')).rejects.toThrow();
  expect(exists).not.toHaveBeenCalled();
  expect(writeTextFile).not.toHaveBeenCalled();
});
it('uses exclusive create for a new draft even if a file appears after checking', async () => {
  vi.clearAllMocks();
  vi.mocked(exists).mockResolvedValue(true);
  await sourceFileApi.saveFile('Orders.search', 'draft', false, true);
  expect(writeTextFile).toHaveBeenCalledWith('.dockit/Orders.search', 'draft', {
    baseDir: 'AppData',
    append: false,
    createNew: true,
  });
});
