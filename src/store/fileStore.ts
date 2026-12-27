import { defineStore } from 'pinia';
import { PathInfo, PathTypeEnum, sourceFileApi } from '../datasources';
import { CustomError } from '../common';
import { get } from 'lodash';
import { lang } from '../lang';
import { useTabStore } from './tabStore';

const pendingNavigation = new WeakMap<object, symbol>();
export const validWorkspaceName = (name: string) =>
  !!name.trim() && !name.trim().startsWith('.') && !/[\\/]/.test(name);
const requireAvailablePath = async (path: string) => {
  if (await sourceFileApi.exists(path))
    throw new CustomError(409, lang.global.t('workspace.nameTaken'));
};

export enum ToolBarAction {
  ADD_DOCUMENT = 'ADD_DOCUMENT',
  ADD_FOLDER = 'ADD_FOLDER',
  OPEN_FOLDER = 'OPEN_FOLDER',
}

export enum SortBy {
  NAME = 'NAME',
  DATE = 'DATE',
  SIZE = 'SIZE',
}

export enum ContextMenuAction {
  CONTEXT_MENU_ACTION_OPEN = 'CONTEXT_MENU_ACTION_OPEN',
  CONTEXT_MENU_ACTION_RENAME = 'CONTEXT_MENU_ACTION_RENAME',
  CONTEXT_MENU_ACTION_DELETE = 'CONTEXT_MENU_ACTION_DELETE',
  CONTEXT_MENU_ACTION_NEW_FILE = 'CONTEXT_MENU_ACTION_NEW_FILE',
  CONTEXT_MENU_ACTION_NEW_FOLDER = 'CONTEXT_MENU_ACTION_NEW_FOLDER',
}

export const useFileStore = defineStore('fileStore', {
  state(): {
    fileContent: string;
    fileList: PathInfo[];
    activePath: PathInfo | undefined;
    sortBy: SortBy;
  } {
    return {
      fileContent: '',
      activePath: undefined,
      fileList: [],
      sortBy: SortBy.NAME,
    };
  },
  persist: true,
  getters: {
    breadCrumbPath: (state): string => {
      return state.activePath?.displayPath ?? '';
    },
    sortedFileList: (state): PathInfo[] => {
      const files = [...state.fileList];

      files.sort((a, b) => {
        // Folders always come first
        if (a.type !== b.type) {
          return a.type === PathTypeEnum.FOLDER ? -1 : 1;
        }

        // Then sort by the selected criteria
        switch (state.sortBy) {
          case SortBy.NAME:
            return a.name.localeCompare(b.name);
          case SortBy.DATE:
            if (!a.lastModified && !b.lastModified) return 0;
            if (!a.lastModified) return 1;
            if (!b.lastModified) return -1;
            return new Date(b.lastModified).getTime() - new Date(a.lastModified).getTime();
          case SortBy.SIZE:
            return (b.size || 0) - (a.size || 0);
          default:
            return 0;
        }
      });

      return files;
    },
  },
  actions: {
    async selectDirectory(path?: string) {
      try {
        const selectedPath = await sourceFileApi.selectFolder(path);

        if (selectedPath) await this.changeDirectory(selectedPath);
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async changeDirectory(path?: string) {
      const request = Symbol();
      pendingNavigation.set(this, request);
      const current = () => pendingNavigation.get(this) === request;
      try {
        if (!path && !this.activePath) await sourceFileApi.createFolder('.dockit');
        const pathInfo = await sourceFileApi.getPathInfo(
          path ?? this.activePath?.path ?? '.dockit',
        );
        if (!current()) return;
        if (!pathInfo) {
          throw new CustomError(404, 'Folder not found');
        }

        const entries = await sourceFileApi.readDir(pathInfo.path);
        if (!current()) return;
        this.$patch(state => {
          state.fileList = entries;
          state.activePath = pathInfo;
        });
      } catch (error) {
        if (!current()) return;
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async createFileOrFolder(action: ToolBarAction, name: string) {
      if (!validWorkspaceName(name))
        throw new CustomError(400, lang.global.t('workspace.invalidName'));
      const path = this.activePath?.path ?? '.dockit';
      const targetPath = `${path}/${name}`;

      await useTabStore().changeWorkspaceFiles({ to: targetPath }, async () => {
        await requireAvailablePath(targetPath);
        if (action === ToolBarAction.ADD_DOCUMENT) {
          await sourceFileApi.saveFile(targetPath, '', false, true);
        } else {
          await sourceFileApi.createFolder(targetPath);
        }
      });
      await this.fetchFileList(this.activePath?.path);
    },

    async deleteFileOrFolder(file: PathInfo) {
      await useTabStore().changeWorkspaceFiles({ from: file.path }, () =>
        sourceFileApi.deleteFileOrFolder(file.path, file.type),
      );
      this.fileList = this.fileList.filter(({ path }) => path !== file.path);
    },

    async renameFileOrFolder(oldPath: string, newPath: string) {
      if (newPath === oldPath) return;
      await useTabStore().changeWorkspaceFiles({ from: oldPath, to: newPath }, async () => {
        await requireAvailablePath(newPath);
        await sourceFileApi.renameFileOrFolder(oldPath, newPath);
      });
      await this.fetchFileList(this.activePath?.path);
    },

    async fetchFileList(inputPath?: string) {
      try {
        const active = this.activePath;
        const entries = await sourceFileApi.readDir(inputPath ?? active?.path);
        if (this.activePath === active) this.fileList = entries;
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    setSortBy(sortBy: SortBy) {
      this.sortBy = sortBy;
    },
  },
});
