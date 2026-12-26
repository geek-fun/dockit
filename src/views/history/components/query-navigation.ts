import type { Router } from 'vue-router';
import {
  DatabaseType,
  type HistoryEntry,
  type WorkspacePanel,
  useConnectionStore,
  useTabStore,
} from '@/store';

export const openHistoryQuery = async (entry: HistoryEntry, text: string, router: Router) => {
  const tabs = useTabStore();
  const saved = useConnectionStore();
  const lookup = () => saved.connections.find(c => String(c.id) === String(entry.connectionId));
  const original = lookup();
  if (!original) return 'history.noConnection';
  const previous = tabs.activePanel;
  const revision = original.revision;
  const failed = await router.push('/connect');
  if (failed || router.currentRoute.value.name !== 'Connect') return;
  const connection = lookup();
  if (!connection || revision !== connection.revision || previous !== tabs.activePanel)
    return 'workspace.changed';

  const matches = (panel: WorkspacePanel) => {
    const target = panel.connection;
    if (!target || target.id !== connection.id || target.revision !== revision) return false;
    if (target.type === DatabaseType.MONGODB) {
      return (
        !panel.needsDatabaseSelection &&
        (!entry.mongoDatabase ||
          (target.activeDatabase || target.database) === entry.mongoDatabase) &&
        (!entry.mongoCollection ||
          !panel.activeTable ||
          panel.activeTable === entry.mongoCollection)
      );
    }
    return panel.editorType !== 'DYNAMO_EDITOR_CREATE_ITEM';
  };
  const existing = matches(previous) ? previous : tabs.panels.find(matches);
  const query = `${connection.type === DatabaseType.DYNAMODB ? '--' : '//'} From history\n${text}`;
  if (existing) {
    tabs.setActivePanel(existing.id);
    if (connection.type === DatabaseType.DYNAMODB) existing.editorType = 'DYNAMO_EDITOR_SQL';
    if (existing.editorType === 'ES_EDITOR_BROWSE') existing.editorType = 'ES_EDITOR_QUERY';
    tabs.setPendingInsertQuery(query, 'append_bottom');
    return;
  }

  // Starting a query from history must never discover and autosave a same-name file.
  if (connection.type === DatabaseType.MONGODB && entry.mongoDatabase) {
    const activeDatabase = entry.mongoDatabase;
    const sameDatabase = (connection.activeDatabase || connection.database) === activeDatabase;
    tabs.newQuery({
      ...connection,
      activeDatabase,
      collections: sameDatabase ? connection.collections : [],
    });
    tabs.activePanel.activeTable = entry.mongoCollection;
  } else {
    tabs.newQuery(connection);
  }
  tabs.activePanel.content = query;
};
