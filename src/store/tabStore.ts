import { nextPanelId, panelAfterClose, panelFileName } from '@/common/workspace';
import {
  type AwsUpdate,
  updateAwsConnection,
  Connection,
  DatabaseType,
  DynamoDBConnection,
  isSearchConnection,
  useConnectionStore,
} from './connectionStore.ts';
import { toRaw } from 'vue';
import { isMobile } from '@/mobile/platform';
import { defineStore } from 'pinia';
import { sourceFileApi } from '../datasources';
import { CustomError } from '../common';
import { defaultCodeSnippet } from '../common/monaco';
import { lang } from '../lang';

export type WorkspacePanel = {
  baseline?: string;
  blank?: boolean;
  saving?: boolean;
  saveError?: string;
  editVersion?: number;
  selection?: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  };
  scrollTop?: number;
  id: number;
  name: string;
  connection?: Connection;
  workspaceOwner?: string;
  restoredText?: string;
  activeTable?: string;
  file?: string;
  content?: string;
  queryResult?: unknown;
  queryError?: string;
  needsDatabaseSelection?: boolean;
  mongoResult?: { target: string; queryTime: number; collection?: string };
  running?: boolean;
  includeSystemIndices?: boolean;
  editorType?:
    | 'DYNAMO_EDITOR_UI'
    | 'DYNAMO_EDITOR_SQL'
    | 'DYNAMO_EDITOR_CREATE_ITEM'
    | 'MONGO_EDITOR'
    | 'ES_EDITOR_QUERY'
    | 'ES_EDITOR_BROWSE';
};

type Panel = WorkspacePanel;
export type CloseScope = 'one' | 'others' | 'right';
export const isPanelDirty = (panel: Panel) =>
  panel.id !== 0 && (panel.content ?? '') !== (panel.baseline ?? panel.restoredText ?? '');
const writes = new WeakMap<Panel, Promise<void>>();
const writingContent = new WeakMap<Panel, string>();
const reservedPaths = new Set<string>();
const pathKey = (path: string) => {
  const normalized = path.replace(/\\/g, '/').replace(/\/+/g, '/');
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
};
const underPath = (key: string, root: string) => key === root || key.startsWith(root + '/');
const reserved = (key: string) => [...reservedPaths].some(root => underPath(key, root));
const fileReads = new Set<{ key: string }>();
const readScript = async (path: string) => {
  const read = { key: pathKey(path) };
  if (reserved(read.key)) throw changedError();
  fileReads.add(read);
  try {
    return await sourceFileApi.readFile(path);
  } finally {
    fileReads.delete(read);
  }
};
const detachFile = (panel: Panel) => {
  if (!panel.file) return;
  panel.name = panel.file.split(/[\\/]/).pop()!;
  panel.file = undefined;
  panel.baseline = '';
  panel.blank = true;
};
type SaveLocation = {
  root: string;
  filename: string;
  panelId: number;
  resolve: (path?: string) => void;
};
const extension = (connection: Connection) =>
  connection.type === DatabaseType.DYNAMODB
    ? '.partiql'
    : connection.type === DatabaseType.MONGODB
      ? '.mongo'
      : '.search';
const changedError = () => new CustomError(409, lang.global.t('workspace.changed'));
const homePanel: Panel = { id: 0, name: 'home', file: '' };
export type DynamoIndexOrTableOption = {
  label: string;
  value: string;
  partitionKeyName: string;
  partitionKeyType?: string;
  sortKeyType?: string;
  sortKeyName?: string;
};

export const useTabStore = defineStore('panel', {
  state: () => ({
    activePanel: homePanel,
    selectionVersion: 0,
    saveLocation: undefined as SaveLocation | undefined,
    lastPanelId: 1,
    pendingInsertId: null as number | null,
    panels: [homePanel],
    defaultSnippet: 0,
    pendingInsertQuery: null as string | null,
    pendingInsertToken: 0,
    pendingInsertMode: 'cursor' as 'cursor' | 'append_bottom',
  }),
  getters: {
    activeConnection: state => state.activePanel.connection,
    activeQueryResult: state => state.activePanel.queryResult,
    activeSearchIndexOption: state => {
      const connection = state.activePanel?.connection;
      if (!connection || !isSearchConnection(connection)) return [];
      return (
        connection.indices?.map(index => ({
          label: index.index,
          value: index.index,
        })) ?? []
      );
    },
  },
  actions: {
    allocateId() {
      this.lastPanelId = Math.max(this.lastPanelId + 1, nextPanelId(this.panels));
      return this.lastPanelId;
    },
    addPanel(panel: Omit<Panel, 'id'>) {
      if (this.pendingInsertId) this.clearPendingInsertQuery();
      const next = { ...panel, id: this.allocateId(), baseline: panel.content ?? '' };
      this.panels = [...this.panels, next];
      this.activePanel = next;
    },
    newQuery(connection: Connection, original?: Panel) {
      const target = { ...connection };
      let activeTable: string | undefined;
      let missing = false;
      if (
        original &&
        (original.connection?.id !== connection.id ||
          original.connection?.revision !== connection.revision)
      )
        throw changedError();
      const source = original?.connection;
      if (isSearchConnection(target)) {
        const index = source && isSearchConnection(source) ? source.activeIndex : undefined;
        target.activeIndex =
          index && target.indices?.some(item => item.index === index.index)
            ? { ...index }
            : undefined;
        missing = !!index && !target.activeIndex;
      } else if (target.type === DatabaseType.MONGODB && source?.type === DatabaseType.MONGODB) {
        const database = source.activeDatabase ?? source.database;
        missing =
          !!database &&
          !!target.databases &&
          !target.databases.some(item => item.name === database);
        missing = missing || !!original?.needsDatabaseSelection;
        target.activeDatabase = missing ? undefined : database;
        if (missing) target.collections = [];
        if (!missing && target.collections?.some(item => item.name === original?.activeTable))
          activeTable = original?.activeTable;
      } else if (
        target.type === DatabaseType.DYNAMODB &&
        target.tables?.some(item => item.name === original?.activeTable)
      )
        activeTable = original?.activeTable;
      this.addPanel({
        name: panelFileName(this.panels, connection.name, extension(target)),
        connection: target,
        activeTable,
        blank: true,
        ...(target.type === DatabaseType.MONGODB && missing
          ? { needsDatabaseSelection: true }
          : {}),
        content: '',
        ...(original?.workspaceOwner
          ? { workspaceOwner: original.workspaceOwner, restoredText: '' }
          : {}),
        editorType:
          target.type === DatabaseType.DYNAMODB
            ? 'DYNAMO_EDITOR_SQL'
            : target.type === DatabaseType.MONGODB
              ? 'MONGO_EDITOR'
              : 'ES_EDITOR_QUERY',
      });
      return missing || (!!original?.activeTable && !activeTable);
    },
    movePanel(id: number, index: number) {
      const panel = this.panels.find(item => item.id === id);
      if (!panel || !id || index < 1 || index >= this.panels.length) return;
      const others = this.panels.filter(item => item !== panel);
      this.panels = [...others.slice(0, index), panel, ...others.slice(index)];
    },
    closeTargets(id: number, scope: CloseScope) {
      const index = this.panels.findIndex(p => p.id === id);
      if (index < 1) return [];
      return this.panels.filter(
        (p, i) =>
          p.id !== 0 &&
          (scope === 'one' ? i === index : scope === 'right' ? i > index : i !== index),
      );
    },
    async changeWorkspaceFiles(
      { from: oldPath, to: newPath }: { from?: string; to?: string },
      apply: () => Promise<void>,
    ) {
      const from = oldPath && pathKey(oldPath);
      const to = newPath && pathKey(newPath);
      const roots = [from, to].filter((key): key is string => !!key);
      const bindings = this.panels.filter(p => from && p.file && underPath(pathKey(p.file), from));
      const busy = [...reservedPaths, ...Array.from(fileReads, read => read.key)];
      if (
        roots.some(root => busy.some(key => underPath(key, root) || underPath(root, key))) ||
        bindings.some(p => p.saving) ||
        (to && this.panels.some(p => p.file && underPath(pathKey(p.file), to)))
      )
        throw changedError();

      roots.forEach(root => reservedPaths.add(root));
      try {
        await apply();
        if (!oldPath) return;
        bindings.forEach(panel => {
          if (!panel.file || !this.panels.includes(panel)) return;
          if (!newPath) return detachFile(panel);
          const tail = panel.file.slice(oldPath.length);
          panel.file = newPath + tail;
          const parts = panel.name.split(/[\\/]/);
          const index = parts.length - tail.split(/[\\/]/).length;
          if (index >= 0) {
            parts[index] = newPath.split(/[\\/]/).pop()!;
            panel.name = parts.join('/');
          }
        });
      } finally {
        roots.forEach(root => reservedPaths.delete(root));
      }
    },
    async closeGroup(targets: Panel[], anchor: Panel, saveIds: number[]) {
      if (!targets.length || !anchor.id) return;
      const versions = targets.map(panel => ({
        panel,
        content: panel.content,
        version: panel.editVersion,
        owner: panel.workspaceOwner,
        file: panel.file,
      }));
      const check = () => {
        if (
          !this.panels.includes(anchor) ||
          versions.some(
            ({ panel, content, version, owner, file }) =>
              !panel.id ||
              !this.panels.includes(panel) ||
              panel.content !== content ||
              panel.editVersion !== version ||
              panel.workspaceOwner !== owner ||
              panel.file !== file ||
              (panel.file && reserved(pathKey(panel.file))) ||
              panel.saving,
          )
        )
          throw changedError();
      };
      check();
      await versions
        .filter(({ panel }) => saveIds.includes(panel.id))
        .reduce(async (previous, entry) => {
          await previous;
          check();
          await this.saveContent(entry.panel, entry.content ?? '', true);
          entry.file = entry.panel.file;
        }, Promise.resolve());
      check();
      const missing = await Promise.all(
        targets
          .filter(p => p.file && p.content && !isPanelDirty(p))
          .map(async p => ((await this.checkFileExists(p)) ? undefined : p)),
      );
      check();
      if (missing.some(Boolean)) {
        missing.forEach(p => p && detachFile(p));
        throw new CustomError(404, lang.global.t('workspace.missingFile'));
      }
      const removed = new Set(targets.map(p => p.id));
      const next = removed.has(anchor.id)
        ? panelAfterClose(this.panels, this.activePanel, anchor.id)
        : anchor;
      if (removed.has(this.activePanel.id))
        this.activePanel = next && !removed.has(next.id) ? next : homePanel;
      if (this.pendingInsertId && removed.has(this.pendingInsertId)) this.clearPendingInsertQuery();
      this.panels = this.panels.filter(p => !removed.has(p.id));
    },
    updateActiveConnection(connection: Connection) {
      const current = this.activePanel.connection;
      if (
        current &&
        current.id != null &&
        String(current.id) === String(connection.id) &&
        current.revision === connection.revision
      )
        this.activePanel.connection = { ...connection };
    },
    updateAwsSession(key: string, update: AwsUpdate) {
      this.panels.forEach(panel => {
        if (panel.connection) panel.connection = updateAwsConnection(panel.connection, key, update);
      });
    },
    async establishPanel(
      connectionOrFile: Connection | string,
      initialQuery?: string,
      workspaceOwner?: string,
      isCurrent: () => boolean = () => true,
    ): Promise<void> {
      if (!isCurrent()) return;
      const isFile = typeof connectionOrFile === 'string';
      if (isFile) {
        const fileInfo = await sourceFileApi.getPathInfo(connectionOrFile);
        if (!isCurrent()) return;
        if (!fileInfo) throw new CustomError(404, lang.global.t('workspace.missingFile'));
        const key = pathKey(fileInfo.path);
        const find = () => this.panels.find(p => p.file && pathKey(p.file) === key);
        const content = find() ? undefined : await readScript(fileInfo.path);
        if (reserved(key) && !find()) throw changedError();
        if (!isCurrent()) return;
        const existing = find();
        if (existing) this.activePanel = existing;
        else if (content !== undefined)
          this.addPanel({ content, name: fileInfo.displayPath, file: fileInfo.path });
        return;
      }
      const connection = { ...connectionOrFile };
      const search = isSearchConnection(connection);
      const restored = search && initialQuery !== undefined;
      const suffix = extension(connection);
      const name = restored
        ? 'Query-' + crypto.randomUUID() + suffix
        : panelFileName(this.panels, connection.name, suffix);
      const info = restored ? undefined : await sourceFileApi.getPathInfo(name);
      if (!isCurrent()) return;
      const content = info
        ? await readScript(info.path)
        : restored
          ? initialQuery
          : search
            ? defaultCodeSnippet
            : '';
      if (!isCurrent()) return;
      if (info && reserved(pathKey(info.path))) throw changedError();
      const existing =
        info && this.panels.find(p => p.file && pathKey(p.file) === pathKey(info.path));
      if (existing) {
        this.activePanel = existing;
        return;
      }
      this.addPanel({
        name:
          info?.displayPath ??
          (restored ? name : panelFileName(this.panels, connection.name, suffix)),
        connection,
        ...(restored && workspaceOwner ? { workspaceOwner, restoredText: initialQuery } : {}),
        file: info?.path,
        content,
        editorType:
          connection.type === DatabaseType.DYNAMODB
            ? 'DYNAMO_EDITOR_UI'
            : search
              ? 'ES_EDITOR_QUERY'
              : undefined,
      });
    },

    unsavedWorkspace(owner: string): string[] {
      return this.panels
        .filter(panel => {
          if (panel.workspaceOwner !== owner) return false;
          const writing = writingContent.get(toRaw(panel));
          return isPanelDirty(panel) || (writing !== undefined && writing !== panel.content);
        })
        .map(panel => panel.content ?? '');
    },
    detachWorkspace(owner: string) {
      if (
        this.saveLocation &&
        this.panels.some(p => p.id === this.saveLocation?.panelId && p.workspaceOwner === owner)
      )
        this.saveLocation.resolve();
      this.panels = this.panels.filter(p => p.workspaceOwner !== owner);
      if (this.pendingInsertId && !this.panels.some(p => p.id === this.pendingInsertId))
        this.clearPendingInsertQuery();
      if (this.activePanel.workspaceOwner === owner) this.activePanel = this.panels[0] ?? homePanel;
    },
    async checkFileExists(panel: Panel | undefined): Promise<boolean> {
      let checkPanel = panel ?? this.activePanel;
      if (!checkPanel?.file) return false;
      return await sourceFileApi.exists(checkPanel.file);
    },

    async closePanel(panel: Panel | undefined, saveFile: boolean): Promise<void> {
      if (!panel?.id || !this.panels.includes(panel)) return;
      try {
        await this.closeGroup([panel], panel, saveFile ? [panel.id] : []);
      } catch (err) {
        throw err instanceof CustomError ? err : new CustomError(500, (err as Error).message);
      }
    },

    setActivePanel(panelId: number): void {
      const selectedPanel = this.panels.find(({ id }) => id === panelId);
      if (!selectedPanel) return;
      if (this.pendingInsertId && this.pendingInsertId !== panelId) this.clearPendingInsertQuery();
      this.activePanel = selectedPanel;
    },

    async saveContent(
      panel: Panel | undefined,
      content: string,
      validateFilePath = false,
    ): Promise<void> {
      const target = panel ?? this.activePanel;
      if (!target?.id) return;
      const owner = target.workspaceOwner;
      const tracked = this.panels.includes(target) || target.baseline !== undefined;
      const attached = () =>
        (!tracked || this.panels.includes(target)) && target.workspaceOwner === owner;
      if (!attached()) throw changedError();
      if ((target.content ?? '') !== content) {
        target.content = content;
        target.editVersion = (target.editVersion ?? 0) + 1;
      }
      const version = target.editVersion;
      const current = () =>
        attached() && version === target.editVersion && content === (target.content ?? '');
      const key = toRaw(target);
      const previous = writes.get(key);
      if (!target.file && !validateFilePath && !previous) return;
      const write = async () => {
        if (!attached()) throw changedError();
        if (!current()) {
          if (validateFilePath) throw changedError();
          return;
        }
        let path = target.file;
        let createNew = false;
        const cancelled = () => new CustomError(404, lang.global.t('file.folderSelectCancel'));
        const inUse = () => new CustomError(409, lang.global.t('workspace.inUse'));
        const available = (candidate: string) => {
          const key = pathKey(candidate);
          if (
            reserved(key) ||
            this.panels.some(p => toRaw(p) !== toRaw(target) && p.file && pathKey(p.file) === key)
          )
            throw inUse();
        };
        if (path && reserved(pathKey(path))) throw changedError();
        if (!path || !(await sourceFileApi.exists(path))) {
          if (path && attached() && path === target.file) detachFile(target);
          if (!validateFilePath) return;
          const folder = await sourceFileApi.selectFolder();
          if (!folder) throw cancelled();
          if (!current() || this.saveLocation) throw changedError();
          const filename = (target.file || target.name).split(/[\\/]/).pop()!;
          path = isMobile
            ? await new Promise<string | undefined>(resolve => {
                this.saveLocation = {
                  root: folder,
                  filename,
                  panelId: target.id,
                  resolve: chosen => {
                    this.saveLocation = undefined;
                    resolve(chosen);
                  },
                };
              })
            : folder.replace(/[\\/]+$/, '') + (folder.includes('\\') ? '\\' : '/') + filename;
          if (!path) throw cancelled();
          if (!current()) throw changedError();
          available(path);
          createNew = !(await sourceFileApi.exists(path));
          if (!createNew) {
            const { ask } = await import('@tauri-apps/plugin-dialog');
            if (!current()) throw changedError();
            if (
              !(await ask(
                (isMobile ? path.slice(folder.length + 1) : path) +
                  '\n' +
                  lang.global.t('dialogOps.overwriteFile'),
                {
                  kind: 'warning',
                  okLabel: lang.global.t('dialogOps.overwrite'),
                  cancelLabel: lang.global.t('dialogOps.cancel'),
                },
              ))
            )
              throw cancelled();
          }
        }
        if (!current()) {
          if (validateFilePath || !attached()) throw changedError();
          return;
        }
        available(path);
        const reservation = pathKey(path);
        reservedPaths.add(reservation);
        writingContent.set(key, content);
        try {
          if (createNew) await sourceFileApi.saveFile(path, content, false, true);
          else await sourceFileApi.saveFile(path, content);
          if (!attached()) throw changedError();
          if (isMobile && !target.file) target.name = path.split('/').pop()!;
          target.file = path;
          target.baseline = content;
          target.saveError = undefined;
          if (!current() && validateFilePath) throw changedError();
        } finally {
          writingContent.delete(key);
          reservedPaths.delete(reservation);
        }
      };
      target.saving = true;
      const task = (previous ?? Promise.resolve()).catch(() => undefined).then(write);
      writes.set(key, task);
      try {
        await task;
      } catch (err) {
        const error =
          err instanceof CustomError
            ? err
            : new CustomError(500, err instanceof Error ? err.message : String(err));
        if (attached() && error.status !== 404) target.saveError = error.details;
        throw error;
      } finally {
        if (writes.get(key) === task) {
          writes.delete(key);
          target.saving = false;
        }
      }
    },

    async selectConnection(con: Connection): Promise<void> {
      const panel = this.activePanel;
      const version = ++this.selectionVersion;
      const store = useConnectionStore();
      const connection = store.connections.find(({ id }) => id === con.id);
      if (!connection) throw new CustomError(404, lang.global.t('connection.notFound'));
      const previous = panel.connection;
      const refreshed =
        connection.type === DatabaseType.DYNAMODB
          ? { tables: await store.fetchTables(connection) }
          : await store.freshConnection(connection);
      if (
        version !== this.selectionVersion ||
        panel !== this.activePanel ||
        !store.connections.includes(connection)
      )
        return;
      if (refreshed) Object.assign(connection, refreshed);
      if (
        previous &&
        (previous.id !== connection.id || previous.revision !== connection.revision)
      ) {
        panel.activeTable = undefined;
        panel.queryResult = undefined;
        panel.queryError = undefined;
      }
      if (connection.type === DatabaseType.DYNAMODB && connection.tables?.length) {
        const tables = connection.tables;
        if (!panel.activeTable) {
          panel.activeTable =
            connection.favoriteTables?.find(name => tables.some(t => t.name === name)) ??
            tables[0].name;
        }
      }
      panel.needsDatabaseSelection = false;
      panel.connection = { ...connection };
    },

    loadDefaultSnippet(): void {
      if (!this.activePanel) return;
      this.defaultSnippet += 1;
      this.activePanel.content = defaultCodeSnippet;
    },

    setActiveTable(tableName: string): void {
      this.activePanel.activeTable = tableName;
    },

    saveQueryResult(result: unknown): void {
      this.activePanel.queryResult = result;
    },

    async toggleFavoriteTable(tableName: string): Promise<void> {
      const currentConn = this.activePanel.connection as DynamoDBConnection | undefined;
      if (!currentConn || currentConn.type !== DatabaseType.DYNAMODB) return;

      const { connections, saveConnection } = useConnectionStore();
      const conn = connections.find(({ id }) => id === currentConn.id) as
        DynamoDBConnection | undefined;
      if (!conn) return;

      const favorites = conn.favoriteTables ?? [];
      const newFavorites = favorites.includes(tableName)
        ? favorites.filter(t => t !== tableName)
        : [...favorites, tableName];

      conn.favoriteTables = newFavorites;
      this.activePanel.connection = { ...conn };
      await saveConnection(conn);
    },

    setPendingInsertQuery(query: string, mode: 'cursor' | 'append_bottom' = 'cursor') {
      this.pendingInsertId = this.activePanel.id;
      this.pendingInsertQuery = query;
      this.pendingInsertMode = mode;
      this.pendingInsertToken += 1;
    },

    clearPendingInsertQuery() {
      this.pendingInsertId = null;
      this.pendingInsertQuery = null;
    },
  },
});
