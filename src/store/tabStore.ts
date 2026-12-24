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
import { defineStore } from 'pinia';
import { sourceFileApi } from '../datasources';
import { CustomError } from '../common';
import { defaultCodeSnippet } from '../common/monaco';
import { lang } from '../lang';

type Panel = {
  id: number;
  name: string;
  connection?: Connection;
  workspaceOwner?: string;
  restoredText?: string;
  activeTable?: string;
  file?: string;
  content?: string;
  queryResult?: unknown;
  includeSystemIndices?: boolean;
  editorType?:
    | 'DYNAMO_EDITOR_UI'
    | 'DYNAMO_EDITOR_SQL'
    | 'DYNAMO_EDITOR_CREATE_ITEM'
    | 'MONGO_EDITOR'
    | 'ES_EDITOR_QUERY'
    | 'ES_EDITOR_BROWSE';
};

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
    updateActiveConnection(connection: Connection) {
      const current = this.activePanel.connection;
      if (
        current &&
        current.id != null &&
        String(current.id) === String(connection.id) &&
        current.revision === connection.revision
      )
        this.activePanel.connection = connection;
    },
    updateAwsSession(key: string, update: AwsUpdate) {
      const refresh = (panel: Panel): Panel => {
        if (!panel.connection) return panel;
        const connection = updateAwsConnection(panel.connection, key, update);
        return connection === panel.connection ? panel : { ...panel, connection };
      };
      const index = this.panels.indexOf(this.activePanel);
      this.panels = this.panels.map(refresh);
      this.activePanel = index < 0 ? refresh(this.activePanel) : this.panels[index];
    },
    async establishPanel(
      connectionOrFile: Connection | string,
      initialQuery?: string,
      workspaceOwner?: string,
    ): Promise<void> {
      const isFile = typeof connectionOrFile === 'string';
      if (isFile) {
        const fileInfo = await sourceFileApi.getPathInfo(connectionOrFile);
        const activePanel = this.panels.find(({ file }) => file === fileInfo?.path);
        if (activePanel) {
          this.activePanel = activePanel;
        } else {
          const newPanel: Panel = {
            content: await sourceFileApi.readFile(fileInfo!.path),
            id: nextPanelId(this.panels),
            name: fileInfo!.displayPath,
            file: fileInfo!.path,
          };
          this.panels.push(newPanel);
          this.activePanel = newPanel;
        }
      } else {
        const isDynamoDB = connectionOrFile.type === DatabaseType.DYNAMODB;
        const isMongoDB = connectionOrFile.type === DatabaseType.MONGODB;
        const isSearch = isSearchConnection(connectionOrFile);
        const fileExt = isDynamoDB ? '.partiql' : isMongoDB ? '.mongo' : '.search';
        const restored = isSearch && initialQuery !== undefined;
        const fileName = restored
          ? 'Query-' + crypto.randomUUID() + fileExt
          : panelFileName(this.panels, connectionOrFile.name, fileExt);
        let content = restored ? initialQuery : isDynamoDB || isMongoDB ? '' : defaultCodeSnippet;

        const fileInfo = restored ? undefined : await sourceFileApi.getPathInfo(fileName);
        if (fileInfo) {
          content = await sourceFileApi.readFile(fileInfo.path);
        }
        const newPanel: Panel = {
          id: nextPanelId(this.panels),
          name: fileInfo?.displayPath ?? fileName,
          connection: connectionOrFile,
          ...(restored && workspaceOwner ? { workspaceOwner, restoredText: initialQuery } : {}),
          file: fileInfo?.path,
          content,
          editorType: isDynamoDB ? 'DYNAMO_EDITOR_UI' : isSearch ? 'ES_EDITOR_QUERY' : undefined,
        };

        this.panels.push(newPanel);
        this.activePanel = newPanel;
      }
    },

    unsavedWorkspace(owner: string): string[] {
      return this.panels
        .filter(
          p => p.workspaceOwner === owner && !p.file && p.content && p.content !== p.restoredText,
        )
        .map(p => p.content!);
    },
    detachWorkspace(owner: string) {
      this.panels = this.panels.filter(p => p.workspaceOwner !== owner);
      if (this.activePanel.workspaceOwner === owner) this.activePanel = this.panels[0] ?? homePanel;
    },
    async checkFileExists(panel: Panel | undefined): Promise<boolean> {
      let checkPanel = panel ?? this.activePanel;
      if (!checkPanel?.file) return false;
      return await sourceFileApi.exists(checkPanel.file);
    },

    async closePanel(panel: Panel | undefined, saveFile: boolean): Promise<void> {
      if (!panel) return;
      try {
        if (saveFile) {
          await this.saveContent(panel, panel.content || '', true);
        }
        const selectedIndex = this.panels.findIndex(({ id }) => id === panel.id);

        if (selectedIndex < 0 || panel.id === homePanel.id) return;
        this.activePanel =
          this.panels.length === 1
            ? homePanel
            : panelAfterClose(this.panels, this.activePanel, panel.id);
        this.panels.splice(selectedIndex, 1);
      } catch (err) {
        throw err instanceof CustomError ? err : new CustomError(500, (err as Error).message);
      }
    },

    setActivePanel(panelId: number): void {
      const selectedPanel = this.panels.find(({ id }) => id === panelId);
      if (!selectedPanel) return;
      this.activePanel = selectedPanel;
    },

    async saveContent(
      panel: Panel | undefined,
      content: string,
      validateFilePath = false,
    ): Promise<void> {
      let checkPanel = panel ?? this.activePanel;
      if (!checkPanel) return;
      checkPanel.content = content;

      if (checkPanel.workspaceOwner && !checkPanel.file && !validateFilePath) return;
      let targetPath = checkPanel.file ?? checkPanel.name;
      const isExists = await sourceFileApi.exists(targetPath);

      if (!isExists) {
        if (!validateFilePath) return;

        const selectedFolder = await sourceFileApi.selectFolder();
        if (selectedFolder === null || selectedFolder === undefined) {
          throw new CustomError(404, lang.global.t('file.folderSelectCancel'));
        }

        targetPath = `${selectedFolder}/${targetPath}`;
      }

      await sourceFileApi.saveFile(targetPath, content);

      checkPanel.file = targetPath;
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
      }
      if (connection.type === DatabaseType.DYNAMODB && connection.tables?.length) {
        const tables = connection.tables;
        if (!panel.activeTable) {
          panel.activeTable =
            connection.favoriteTables?.find(name => tables.some(t => t.name === name)) ??
            tables[0].name;
        }
      }
      panel.connection = connection;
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
      this.activePanel.connection = conn;
      await saveConnection(conn);
    },

    setPendingInsertQuery(query: string, mode: 'cursor' | 'append_bottom' = 'cursor') {
      this.pendingInsertQuery = query;
      this.pendingInsertMode = mode;
      this.pendingInsertToken += 1;
    },

    clearPendingInsertQuery() {
      this.pendingInsertQuery = null;
    },
  },
});
