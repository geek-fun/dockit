import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exists, mkdir } from '@tauri-apps/plugin-fs';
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
}));

describe('mobile workspace scripts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exists).mockResolvedValue(false);
  });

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
});
