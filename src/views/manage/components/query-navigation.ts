import { useRouter } from 'vue-router';
import { useLang } from '@/lang';
import { esSampleQueries } from '@/common/monaco';
import { useMessageService } from '@/composables';
import {
  useTabStore,
  useConnectionStore,
  isPanelDirty,
  type SearchConnection,
  type MongoDBConnection,
} from '@/store';

type QueryTarget =
  | { connection: SearchConnection; index: string; view: 'browse' | 'query' }
  | { connection: MongoDBConnection; database: string; collection: string };

const initialQuery = (target: QueryTarget) => {
  if ('index' in target)
    return target.view === 'query'
      ? esSampleQueries.search.replaceAll('{index}', () => target.index)
      : '';
  const name = target.collection;
  const accessor = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)
    ? 'db.' + name
    : 'db.getCollection(' + JSON.stringify(name) + ')';
  return accessor + '.find({}).limit(50)';
};

export const useManageQuery = () => {
  const router = useRouter();
  const tabs = useTabStore();
  const saved = useConnectionStore();
  const message = useMessageService();
  const lang = useLang();
  let navigating = false;

  return async (target: QueryTarget) => {
    if (navigating || router.currentRoute.value.name !== 'Manage') return;
    const { connection } = target;
    if (
      !saved.connections.some(c => c.id === connection.id && c.revision === connection.revision)
    ) {
      message.error(lang.t('workspace.changed'));
      return;
    }
    const previous = tabs.activePanel;
    const text = initialQuery(target);
    tabs.newQuery(
      'index' in target ? connection : { ...target.connection, activeDatabase: target.database },
    );
    const panel = tabs.activePanel;
    panel.content = text;
    panel.baseline = text;
    if ('collection' in target) panel.activeTable = target.collection;

    const undo = async () => {
      if (
        !tabs.panels.includes(panel) ||
        isPanelDirty(panel) ||
        panel.file ||
        panel.saving ||
        panel.running
      )
        return;
      if (tabs.activePanel === panel && tabs.panels.includes(previous))
        tabs.setActivePanel(previous.id);
      await tabs.closePanel(panel, false);
    };
    navigating = true;
    try {
      const query = 'index' in target ? { index: target.index, view: target.view } : undefined;
      const failure = await router.push({ path: '/connect', query });
      if (failure) await undo();
    } catch (error) {
      await undo();
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      navigating = false;
    }
  };
};
