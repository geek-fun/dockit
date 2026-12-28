import {
  BaseDirectory,
  mkdir,
  exists,
  readDir,
  readTextFile,
  remove,
  rename,
  writeTextFile,
  stat,
} from '@tauri-apps/plugin-fs';
import { platform } from '@tauri-apps/plugin-os';
import { invoke } from '@tauri-apps/api/core';

import {
  appDataDir,
  homeDir,
  isAbsolute,
  basename,
  sep,
  extname,
  join,
} from '@tauri-apps/api/path';
import { isMobile } from '@/mobile/platform';
import { open } from '@tauri-apps/plugin-dialog';
import { CustomError, debug, jsonify } from '../common';
import { lang } from '../lang';

const separator = sep();

export enum PathTypeEnum {
  FILE = 'FILE',
  FOLDER = 'FOLDER',
}

export type PathInfo = {
  name: string;
  path: string;
  displayPath: string;
  type: PathTypeEnum;
  size?: number;
  lastModified?: Date | null;
};

export type FileInfoResult = {
  totalLines: number;
  fileSizeBytes: number;
  estimatedBatches: number;
};

export type FileBatchResult = {
  lines: string[];
  batchNumber: number;
  totalLinesEstimate: number;
  isLastBatch: boolean;
};

const DEFAULT_FOLDER = '.dockit';
const workspaceRoot = async () =>
  (await (isMobile ? appDataDir() : homeDir())).replace(/[\\/]+$/, '');
const workspaceBase = () => (isMobile ? BaseDirectory.AppData : BaseDirectory.Home);

const getSysEmoji = async (): Promise<string> => {
  const os = platform();
  let emoji: string;

  switch (os) {
    case 'linux':
      emoji = '🏠︎'; // Penguin emoji for Linux
      break;
    case 'macos':
    case 'ios':
      emoji = ''; // Green apple emoji for macOS
      break;
    case 'freebsd':
    case 'dragonfly':
    case 'netbsd':
    case 'openbsd':
      emoji = '🐡'; // Blowfish emoji for OpenBSD
      break;
    case 'solaris':
      emoji = '☀️'; // Sun emoji for Solaris
      break;
    case 'android':
      emoji = '🤖'; // Robot emoji for Android
      break;
    case 'windows':
      emoji = '⊞'; // Window emoji for Windows
      break;
    default:
      emoji = '🏠︎'; // Globe emoji for other OS
  }

  return emoji;
};
const getFileType = async (filePath: string): Promise<PathTypeEnum> =>
  (await extname(filePath).catch(() => undefined)) ? PathTypeEnum.FILE : PathTypeEnum.FOLDER;

const getRelativePath = async (filePath?: string) => {
  const defaultPath = filePath ?? DEFAULT_FOLDER;
  const homeDirectory = `${await workspaceRoot()}${separator}`;
  const emoji = await getSysEmoji();

  const relative =
    defaultPath.startsWith(homeDirectory) || defaultPath.startsWith(emoji)
      ? defaultPath.replace(homeDirectory, '').replace(`${emoji}/`, '')
      : defaultPath;

  if (!isMobile) return relative;
  if (
    relative.includes('\\') ||
    relative.split('/').some(segment => segment === '..' || segment === '.') ||
    (await isAbsolute(relative))
  ) {
    throw new Error('Path outside the workspace');
  }
  return relative === DEFAULT_FOLDER || relative.startsWith(DEFAULT_FOLDER + '/')
    ? relative
    : DEFAULT_FOLDER + '/' + relative;
};

const getPathInfo = async (filePath: string): Promise<PathInfo | undefined> => {
  const homeFolder = `${await workspaceRoot()}${separator}`;

  const fileName = await basename(filePath).catch(() => '');
  const fileType = await getFileType(filePath);

  const targetPath = await getRelativePath(filePath);
  const absolute = await isAbsolute(targetPath);

  if (absolute) {
    if (!(await exists(targetPath, { baseDir: workspaceBase() }))) return undefined;

    return {
      name: fileName,
      path: filePath,
      type: fileType,
      displayPath: await getDisplayPath(filePath),
    };
  }

  // file exists in specified folder
  if (await exists(targetPath, { baseDir: workspaceBase() })) {
    const path = `${homeFolder}${targetPath}`;

    return { name: fileName, path, displayPath: await getDisplayPath(path), type: fileType };
  }

  // file exists in default folder
  if (
    !targetPath.startsWith(DEFAULT_FOLDER) &&
    (await exists(`${DEFAULT_FOLDER}${separator}${targetPath}`, { baseDir: workspaceBase() }))
  ) {
    const path = `${homeFolder}${DEFAULT_FOLDER}${separator}${targetPath}`;

    return { name: fileName, path, displayPath: await getDisplayPath(path), type: fileType };
  }

  return undefined;
};

const lowStorage = () => new CustomError(507, lang.global.t('workspace.lowStorage'));
const checkWorkspaceCapacity = async (content: string) => {
  const bytes = new TextEncoder().encode(content).byteLength;
  const fits = await invoke<boolean>('ios_workspace_can_save', { bytes }).catch(() => null);
  if (fits === false) throw lowStorage();
  if (fits !== true) throw new CustomError(503, lang.global.t('workspace.storageCheckFailed'));
};

const saveFile = async (filePath: string, content: string, append: boolean, createNew = false) => {
  const ios = isMobile && platform() === 'ios';
  try {
    const targetPath = isMobile ? await getRelativePath(filePath) : filePath;
    const folderPath = targetPath.substring(0, targetPath.lastIndexOf(separator));

    if (folderPath && !(await exists(folderPath, { baseDir: workspaceBase() }))) {
      await mkdir(folderPath, { baseDir: workspaceBase(), recursive: true });
    }
    if (ios) await checkWorkspaceCapacity(content);
    await writeTextFile(targetPath, content, {
      baseDir: workspaceBase(),
      append,
      ...(createNew ? { createNew: true } : {}),
    });
    debug('save file success');
  } catch (err) {
    if (
      ios &&
      /ENOSPC|EDQUOT|os error (28|69)\b|no space left on device|disk quota exceeded/i.test(
        String(err),
      )
    )
      throw lowStorage();
    if (!ios) debug(`saveFile error: ${err}`);
    throw err;
  }
};

const createFolder = async (folderPath: string) => {
  try {
    const targetPath = await getRelativePath(folderPath);

    if (!(await exists(targetPath, { baseDir: workspaceBase() }))) {
      await mkdir(targetPath, { baseDir: workspaceBase(), recursive: true });
      debug('create folder success');
    }
  } catch (err) {
    debug(`createFolder error: ${err}`);
    throw err;
  }
};

const readFromFile = async (filePath: string) => {
  const targetPath = isMobile ? await getRelativePath(filePath) : filePath;
  if (!(await exists(targetPath, { baseDir: workspaceBase() }))) {
    throw new CustomError(404, 'File no longer exists');
  }

  try {
    return await readTextFile(targetPath, { baseDir: workspaceBase() });
  } catch (err) {
    debug(`readFromFile error: ${err}`);
    throw err;
  }
};

const deleteFileOrFolder = async (filePath: string, type: PathTypeEnum) => {
  try {
    await remove(filePath, { recursive: type === PathTypeEnum.FOLDER });
    debug('delete file or folder success');
  } catch (err) {
    throw new CustomError(500, err instanceof Error ? err.message : String(err));
  }
};

const renameFileOrFolder = async (oldPath: string, newPath: string) => {
  try {
    await rename(oldPath, newPath);
    debug('rename file or folder success');
  } catch (err) {
    debug(`renameFileOrFolder error: ${err}`);
    throw new CustomError(500, jsonify.stringify(err));
  }
};

const selectFolder = async (basePath?: string) => {
  const homeDirectory = await workspaceRoot();
  const absolute = await isAbsolute(basePath ?? '');
  const targetPath = await getRelativePath(basePath);

  if (!(await exists(targetPath, { baseDir: workspaceBase() }))) {
    await mkdir(targetPath, { baseDir: workspaceBase(), recursive: true });
  }
  if (isMobile) return join(homeDirectory, targetPath);
  const defaultPath = absolute && basePath ? basePath : await join(homeDirectory, targetPath);

  return (await open({ recursive: true, directory: true, defaultPath }))?.toString();
};

const readDirs = async (filePath?: string): Promise<Array<PathInfo>> => {
  const homeFolder = await workspaceRoot();
  const targetPath = await getRelativePath(filePath);
  const entries = await readDir(targetPath, { baseDir: workspaceBase() });
  const absolute = await isAbsolute(targetPath);

  return await Promise.all(
    (entries ?? [])
      .filter(entry => !entry.name?.startsWith('.'))
      .sort((a, b) => {
        if (a.isDirectory) return -1;
        if (b.isDirectory) return 1;
        return a.name?.localeCompare(b.name ?? '') ?? 0;
      })
      .map(async entry => {
        const absPath = await join(absolute ? '' : homeFolder, targetPath, entry.name);
        const displayPath = await getDisplayPath(absPath);
        const type = entry.isDirectory ? PathTypeEnum.FOLDER : PathTypeEnum.FILE;

        // Fetch file metadata
        let size: number | undefined;
        let lastModified: Date | null | undefined;
        try {
          const fileInfo = await stat(absPath);
          size = fileInfo.size;
          lastModified = fileInfo.mtime;
        } catch (error) {
          // If stat fails, continue without metadata
          debug(`Failed to get stats for ${absPath}: ${error}`);
        }

        return { path: absPath, name: entry.name, displayPath, type, size, lastModified };
      }),
  );
};

const getDisplayPath = async (filePath?: string) => {
  if (!filePath) return '';

  const homeDirectory = await workspaceRoot();
  const sysEmoji = await getSysEmoji();

  if (filePath.startsWith(homeDirectory)) {
    return filePath.replace(homeDirectory, `${sysEmoji}`).replace(/\\/g, '/');
  } else return filePath.replace(/\\/g, '/');
};

const getFileInfo = async (filePath: string): Promise<FileInfoResult> => {
  try {
    const result = await invoke<FileInfoResult>('get_file_info', { filePath });
    return result;
  } catch (err) {
    throw new CustomError(500, String(err));
  }
};

const readFileBatch = async (
  filePath: string,
  startLine: number,
  batchSize: number,
): Promise<FileBatchResult> => {
  try {
    const result = await invoke<FileBatchResult>('read_file_batch', {
      filePath,
      startLine,
      batchSize,
    });
    return result;
  } catch (err) {
    throw new CustomError(500, String(err));
  }
};

const streamFileLines = async (
  filePath: string,
  batchSize: number,
  onBatch: (batch: FileBatchResult) => void | Promise<void>,
): Promise<void> => {
  try {
    let currentLine = 0;
    let hasMore = true;

    while (hasMore) {
      const batch = await readFileBatch(filePath, currentLine, batchSize);
      await onBatch(batch);

      currentLine += batch.lines.length;
      hasMore = !batch.isLastBatch && batch.lines.length > 0;
    }
  } catch (err) {
    throw new CustomError(500, String(err));
  }
};

const sourceFileApi = {
  saveFile: (filePath: string, content: string, append = false, createNew = false) =>
    saveFile(filePath, content, append, createNew),
  readFile: (filePath: string) => readFromFile(filePath),
  createFolder,
  deleteFileOrFolder,
  renameFileOrFolder,
  selectFolder,
  exists: async (filePath: string) =>
    exists(isMobile ? await getRelativePath(filePath) : filePath, { baseDir: workspaceBase() }),
  readDir: readDirs,
  getPathInfo,
  getFileInfo,
  readFileBatch,
  streamFileLines,
};

export { sourceFileApi };
