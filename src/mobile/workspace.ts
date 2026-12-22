import { computed, ref } from 'vue';
import { jsonify, type EsEditorMode } from '@/common';
import { nextPanelId, panelAfterClose, panelFileName } from '@/common/workspace';
import {
  initialCriteria,
  type Bookmark,
  type Catalog,
  type Connection,
  type Criteria,
} from './search';

export type Session = {
  connection: Connection;
  catalog: Catalog | null;
  favorites: Criteria[];
  bookmarks: Bookmark[];
};
export type SearchPanel = {
  id: number;
  name: string;
  session: Session;
  stage: 'form' | 'list' | 'detail';
  mode: EsEditorMode;
  draft: Criteria;
  busy: boolean;
  openBrowse: boolean;
};
export const sameSearch = (a: Criteria, b: Criteria) =>
  jsonify.stringify(a) === jsonify.stringify(b);
export const copyCriteria = (value: Criteria): Criteria => ({
  ...value,
  filters: [...value.filters],
});
export const useWorkspace = () => {
  const sessions = ref<Session[]>([]);
  const panels = ref<SearchPanel[]>([]);
  const active = ref(0);
  const current = computed(() => panels.value.find(p => p.id === active.value));
  const session = (id: string) => sessions.value.find(s => s.connection.id === id);
  const history = ref<{ session: Session; draft: Criteria; timestamp: number }[]>([]);
  const record = (s: Session, draft: Criteria) => {
    history.value = [
      { session: s, draft: copyCriteria(draft), timestamp: Date.now() },
      ...history.value,
    ].slice(0, 100);
  };
  const add = (s: Session, draft: Criteria = initialCriteria(), openBrowse = false) => {
    const { browse, ...criteria } = draft;
    const mode: EsEditorMode = browse || openBrowse ? 'ES_EDITOR_BROWSE' : 'ES_EDITOR_QUERY';
    const id = nextPanelId(panels.value);
    panels.value = [
      ...panels.value,
      {
        id,
        name: panelFileName(panels.value, s.connection.name, '.search'),
        session: s,
        draft: copyCriteria(criteria),
        stage: 'form',
        mode,
        busy: false,
        openBrowse,
      },
    ];
    active.value = id;
  };
  const close = (id: number) => {
    if (current.value)
      active.value = panelAfterClose(
        [{ id: 0, name: 'home' }, ...panels.value],
        current.value,
        id,
      ).id;
    panels.value = panels.value.filter(p => p.id !== id);
  };
  const disconnect = (id: string) => {
    panels.value.filter(p => p.session.connection.id === id).forEach(p => close(p.id));
    history.value = history.value.filter(i => i.session.connection.id !== id);
    sessions.value = sessions.value.filter(s => s.connection.id !== id);
  };
  const favorite = (s: Session, draft: Criteria) => {
    const matches = (v: Criteria) => sameSearch(v, draft);
    s.favorites = s.favorites.some(matches)
      ? s.favorites.filter(f => !matches(f))
      : [copyCriteria(draft), ...s.favorites];
  };
  return {
    sessions,
    session,
    panels,
    current,
    active,
    add,
    close,
    disconnect,
    history,
    record,
    favorite,
  };
};
