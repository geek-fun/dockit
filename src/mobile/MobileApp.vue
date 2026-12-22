<script setup lang="ts">
import { computed, ref, shallowRef, onBeforeUnmount, watch, nextTick } from 'vue';
import { ChevronRight, Database, Ellipsis, Plus, Star, Trash2, PanelsTopLeft } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { ConnectionStrip, NavigationButton, getDbIcon } from '@/components/workspace';
import {
  connectionSort,
  editorDefaults,
  mainRoutes,
  utilityRoutes,
  matchesHistory,
} from '@/common/workspace';
import { lang, currentUiLocaleTag } from '@/lang';
import { jsonify } from '@/common';
import Sheet from './Sheet.vue';
import ConnectionForm from './ConnectionForm.vue';
import DocumentPanel from './DocumentPanel.vue';
import SearchWorkspace from './SearchWorkspace.vue';
import IndexCatalog from './IndexCatalog.vue';
import { labels as m, locales } from './messages';
import { useViewport } from './useViewport';
import { useWorkspace, sameSearch, type Session, type SearchPanel } from './workspace';
import {
  newConnection,
  initialCriteria,
  sameDocument,
  type Bookmark,
  type Filter,
  profileOf,
  restoreProfiles,
  type Profile,
  type Connection,
  type Criteria,
  type Engine,
  type Catalog,
} from './search';

const props = defineProps<{ os: string }>();
const routes = [
  ...mainRoutes.filter(r => r.id === 'manage' || r.id === 'connect' || r.id === 'history'),
  ...utilityRoutes,
];
const route = ref<(typeof routes)[number]['id']>('connect');
const {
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
} = useWorkspace();
const stripPanels = computed(() => [
  { id: 0, name: m.value.connections },
  ...panels.value.map(p => ({ id: p.id, name: p.name, type: p.session.connection.engine })),
]);
const selected = ref<Profile>();
const closing = ref<SearchPanel>();
const editing = ref<Connection>();
const savedDoc = shallowRef<{ session: Session; hit: Bookmark }>();
const menu = ref<'tabs' | 'new' | 'actions' | 'delete' | 'disconnect' | 'clear'>();
const filter = ref('');
const sort = ref<keyof typeof connectionSort>('dateCreated');
const asc = ref(false);
const saved = ref(false);
const historyFilter = ref('');
const manageId = ref('');
const managed = computed(
  () => session(manageId.value) ?? current.value?.session ?? sessions.value[0],
);
const storageError = ref(false);
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    storageError.value = true;
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    storageError.value = true;
  }
};
const key = 'mobile.profiles.v1';
const profiles = ref(restoreProfiles(read(key)));
const results = computed(() =>
  profiles.value
    .filter(p =>
      [p.name, p.host, p.engine]
        .join(' ')
        .toLowerCase()
        .includes(filter.value.trim().toLowerCase()),
    )
    .sort(
      (a, b) =>
        connectionSort[sort.value]({ ...a, type: a.engine }, { ...b, type: b.engine }) *
        (asc.value ? 1 : -1),
    ),
);
const filteredHistory = computed(() =>
  history.value.filter(({ session: s, draft }) =>
    matchesHistory(
      {
        path: '_search',
        method: 'POST',
        connectionName: s.connection.name,
        index: draft.index,
        qdsl: jsonify.stringify(draft),
      },
      historyFilter.value.trim().toLowerCase(),
    ),
  ),
);
const hasSaved = computed(
  () =>
    profiles.value.some(p => p.pinned) ||
    sessions.value.some(s => s.favorites.length || s.bookmarks.length),
);
const canBack = computed(
  () =>
    !!(
      editing.value ||
      menu.value ||
      closing.value ||
      savedDoc.value ||
      route.value !== 'connect' ||
      active.value ||
      filter.value
    ),
);
const back = () => {
  const dialog = document.querySelector('dialog[open]');
  if (dialog) {
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    return;
  }
  if (route.value !== 'connect') {
    route.value = 'connect';
    return;
  }
  if (current.value?.stage === 'detail') current.value.stage = 'list';
  else if (current.value?.stage === 'list') current.value.stage = 'form';
  else if (active.value) active.value = 0;
  else filter.value = '';
};
const { frame, rail, split, hidden, short, compact } = useViewport(props.os, canBack, back);
const theme = ref(read('mobile.theme') || 'system');
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)');
const system = ref(prefersDark.matches);
const sync = () => {
  system.value = prefersDark.matches;
};
prefersDark.addEventListener('change', sync);
onBeforeUnmount(() => prefersDark.removeEventListener('change', sync));
watch(
  [theme, system],
  () => {
    document.documentElement.setAttribute(
      'theme',
      theme.value === 'system' ? (system.value ? 'dark' : 'light') : theme.value,
    );
  },
  { immediate: true },
);
watch(theme, v => write('mobile.theme', v));
watch(
  lang.global.locale,
  locale => {
    document.documentElement.lang = currentUiLocaleTag();
    write('lang', locale);
  },
  { immediate: true },
);
watch(profiles, items => write(key, JSON.stringify(items.map(profileOf))));
const font = Number(read('mobile.fontSize'));
const indent = Number(read('mobile.indent'));
const config = ref({
  ...editorDefaults,
  fontSize: font >= 16 && font <= 32 ? font : 16,
  tabSize: [2, 4, 8].includes(indent) ? indent : editorDefaults.tabSize,
  showLineNumbers: read('mobile.lines') !== 'false',
});
watch(
  config,
  c => {
    write('mobile.fontSize', String(c.fontSize));
    write('mobile.indent', String(c.tabSize));
    write('mobile.lines', String(c.showLineNumbers));
  },
  { deep: true },
);
const navigate = (to: typeof route.value) => {
  route.value = to;
  if (to === 'manage' && current.value) manageId.value = current.value.session.connection.id;
};
const openTab = (s: Session, draft?: Criteria, browse = false) => {
  add(s, draft, browse);
  navigate('connect');
};
const endEdit = () => {
  editing.value = undefined;
};
const connect = (con: Connection, catalog: Catalog | null) => {
  const profile = profileOf(con);
  const prior = session(con.id);
  profiles.value = [profile, ...profiles.value.filter(p => p.id !== con.id)];
  endEdit();
  if (
    prior &&
    prior.connection.auth === 'basic' &&
    con.auth === 'basic' &&
    prior.connection.host === con.host &&
    prior.connection.port === con.port &&
    prior.connection.username === con.username
  ) {
    prior.connection = con;
    prior.catalog = catalog;
    if (current.value?.session !== prior) openTab(prior);
    navigate('connect');
    return;
  }
  if (prior) disconnect(con.id);
  sessions.value = [...sessions.value, { connection: con, catalog, favorites: [], bookmarks: [] }];
  openTab(session(con.id)!);
};
const authenticate = (s: Session) => {
  savedDoc.value = undefined;
  editing.value = { ...s.connection, secret: '' };
};
const create = (engine: Engine) => {
  menu.value = undefined;
  editing.value = newConnection(engine);
};
const openProfile = (p: Profile) => {
  const s = session(p.id);
  if (s) openTab(s);
  else editing.value = { ...p, username: '', secret: '' };
};
const changePin = (p: Profile) => {
  profiles.value = profiles.value.map(i => (i.id === p.id ? { ...i, pinned: !i.pinned } : i));
  menu.value = undefined;
};
const closeProfile = (p: Profile) => {
  disconnect(p.id);
  if (menu.value === 'delete') profiles.value = profiles.value.filter(i => i.id !== p.id);
  menu.value = undefined;
  selected.value = undefined;
};
const requestClose = (id: number) => {
  const p = panels.value.find(p => p.id === id);
  if (!p || p.busy) return;
  if (
    !sameSearch(p.draft, initialCriteria()) &&
    !p.session.favorites.some(f => sameSearch(f, p.draft))
  )
    closing.value = p;
  else close(id);
};
const confirmClose = (keep: boolean) => {
  const p = closing.value;
  if (!p) return;
  if (keep) favorite(p.session, p.draft);
  closing.value = undefined;
  close(p.id);
};
const bookmark = (s: Session, doc: Bookmark) => {
  const same = (i: Bookmark) => sameDocument(i, doc);
  s.bookmarks = s.bookmarks.some(same) ? s.bookmarks.filter(i => !same(i)) : [doc, ...s.bookmarks];
  savedDoc.value = undefined;
};
const fromDocument = (item: Filter) => {
  if (!savedDoc.value) return;
  const { session: s, hit } = savedDoc.value;
  savedDoc.value = undefined;
  openTab(s, { ...initialCriteria(), index: hit.target, filters: [item] });
};
const pickIndex = (index: string) => {
  if (managed.value) openTab(managed.value, { ...initialCriteria(), index }, true);
};
const summary = (draft: Criteria) =>
  [draft.text, draft.dsl, ...draft.filters.map(f => f.field + ' = ' + String(f.value))]
    .filter(Boolean)
    .join(' · ') || (draft.browse ? lang.global.t('editor.es.browse') : draft.timeField);
const focusActive = () =>
  void nextTick(() =>
    document
      .querySelector<HTMLElement>('[role=tab][aria-selected=true]')
      ?.focus({ preventScroll: true }),
  );
watch(
  () => panels.value.length,
  (now, before) => {
    if (now < before && route.value === 'connect') focusActive();
  },
);
const actions = (p: Profile) => {
  selected.value = p;
  menu.value = 'actions';
};
let hold: ReturnType<typeof setTimeout> | undefined;
const stopHold = () => {
  clearTimeout(hold);
  hold = undefined;
};
let start: { x: number; y: number };
const press = (event: PointerEvent, p: Profile) => {
  stopHold();
  if (!event.isPrimary || event.pointerType === 'mouse') return;
  start = { x: event.clientX, y: event.clientY };
  hold = setTimeout(() => actions(p), 550);
};
const move = (event: PointerEvent) => {
  if (hold && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) stopHold();
};
watch([route, active, menu, hidden], stopHold);
onBeforeUnmount(stopHold);
</script>
<template>
  <div
    class="mobile-shell"
    :class="{ rail, split, short, compact, hiddenContent: hidden }"
    :style="frame"
    :data-os="os"
  >
    <nav aria-label="DocKit">
      <NavigationButton
        v-for="item in routes"
        :key="item.path"
        :data-route="item.id"
        :item="item"
        :active="route === item.id"
        :label="!rail"
        @click="navigate(item.id)"
      />
    </nav>
    <div class="column fill">
      <p v-if="storageError" role="alert" class="inset">{{ m.storage }}</p>
      <Tabs
        v-show="route === 'connect'"
        :model-value="String(active)"
        class="column fill workspace-tabs"
        @update:model-value="id => (active = Number(id))"
      >
        <div v-if="!compact || panels.length" class="line panel-strip">
          <ConnectionStrip
            :home-icon="Database"
            :panels="stripPanels"
            :active="active"
            :busy="panels.filter(p => p.busy).map(p => p.id)"
            @close="requestClose"
          />
          <Button
            v-if="compact"
            variant="ghost"
            class="tab-menu"
            :aria-label="m.connections"
            @click="menu = 'tabs'"
          >
            <PanelsTopLeft />
          </Button>
        </div>
        <TabsContent v-show="!active" value="0" class="column fill home" force-mount>
          <div v-if="!profiles.length" class="scroll">
            <div class="welcome">
              <Database class="mark" />
              <h2>{{ m.intro }}</h2>
              <p class="hint">{{ m.start }}</p>
              <Button class="create-connection" @click="menu = 'new'">
                <Plus />
                {{ $t('connection.new') }}
              </Button>
            </div>
          </div>
          <template v-else>
            <header class="line connection-toolbar">
              <h1>{{ $t('connection.savedConnections') }} · {{ results.length }}</h1>
              <SearchInput
                v-model="filter"
                type="search"
                :aria-label="$t('connection.filterPlaceholder')"
                :placeholder="$t('connection.filterPlaceholder')"
                class="grow"
              />
              <select v-model="sort" :aria-label="$t('connection.sortBy.sortBy')">
                <option
                  v-for="option in ['dateCreated', 'name', 'type'] as const"
                  :key="option"
                  :value="option"
                >
                  {{ $t(`connection.sortBy.${option}`) }}
                </option>
              </select>
              <Button
                variant="ghost"
                :aria-label="$t('connection.sortBy.direction')"
                @click="asc = !asc"
              >
                <span :class="asc ? 'i-carbon-arrow-up' : 'i-carbon-arrow-down'" />
              </Button>
              <Button
                class="create-connection"
                :aria-label="$t('connection.new')"
                @click="menu = 'new'"
              >
                <Plus />
              </Button>
            </header>
            <div class="scroll pad">
              <p v-if="!results.length" role="status">
                {{ $t('connection.noMatchingConnections') }}
              </p>
              <div class="connection-grid">
                <div v-for="p in results" :key="p.id" class="profile connection-card">
                  <button
                    class="ui-pressable"
                    @pointerdown="press($event, p)"
                    @pointermove="move"
                    @pointerup="stopHold"
                    @pointercancel="stopHold"
                    @pointerleave="stopHold"
                    @contextmenu.prevent="actions(p)"
                    @click="!menu && openProfile(p)"
                  >
                    <span class="line">
                      <component :is="getDbIcon(p.engine)" class="vendor" />
                      <small>{{ p.engine }}</small>
                      <Star v-if="p.pinned" fill="currentColor" />
                    </span>
                    <strong>{{ p.name }}</strong>
                    <small>{{ p.host }}:{{ p.port }}</small>
                    <small v-if="session(p.id)" class="positive">{{ m.active }}</small>
                  </button>
                  <Button variant="ghost" :aria-label="m.more + ' ' + p.name" @click="actions(p)">
                    <Ellipsis />
                  </Button>
                </div>
              </div>
            </div>
          </template>
        </TabsContent>
        <TabsContent
          v-for="p in panels"
          v-show="p.id === active"
          :key="p.id"
          :value="String(p.id)"
          class="column fill"
          force-mount
        >
          <SearchWorkspace
            :tab="p"
            :config="config"
            :active="route === 'connect' && p.id === active"
            :hidden="hidden"
            :con="p.session.connection"
            :catalog="p.session.catalog"
            :split="split"
            :favorites="p.session.favorites"
            :bookmarks="p.session.bookmarks"
            @pending="p.busy = $event"
            @executed="record(p.session, $event)"
            @favorite="favorite(p.session, $event)"
            @bookmark="bookmark(p.session, $event)"
            @authenticate="authenticate(p.session)"
          />
        </TabsContent>
      </Tabs>
      <main v-if="route === 'manage'" class="column fill">
        <header class="topline">
          <h1>{{ $t('aside.manage') }}</h1>
          <select
            v-if="sessions.length > 1"
            :value="managed?.connection.id"
            :aria-label="m.choose"
            @change="manageId = ($event.target as HTMLSelectElement).value"
          >
            <option v-for="s in sessions" :key="s.connection.id" :value="s.connection.id">
              {{ s.connection.name }}
            </option>
          </select>
          <small v-else>{{ managed?.connection.name }}</small>
        </header>
        <div v-if="!managed" class="welcome">
          <Database class="mark" />
          <p>{{ m.manageHint }}</p>
          <Button
            @click="
              active = 0;
              navigate('connect');
            "
          >
            {{ m.choose }}
          </Button>
        </div>
        <IndexCatalog
          v-else-if="managed.catalog && Object.values(managed.catalog).some(group => group.length)"
          :catalog="managed.catalog"
          :selected="current?.session === managed ? current.draft.index : undefined"
          @pick="pickIndex"
        />
        <div v-else class="welcome">
          <p>{{ m.restricted }}</p>
          <Button @click="openTab(managed)">{{ m.query }}</Button>
        </div>
      </main>
      <main v-if="route === 'history'" class="column fill">
        <header class="topline">
          <h1>{{ $t('history.title') }}</h1>
          <Button
            variant="ghost"
            :aria-label="m.saved"
            :aria-pressed="saved"
            @click="saved = !saved"
          >
            <Star :fill="saved ? 'currentColor' : 'none'" />
          </Button>
          <Button
            v-if="!saved && history.length"
            variant="ghost"
            :aria-label="$t('history.clearAll')"
            @click="menu = 'clear'"
          >
            <Trash2 />
          </Button>
        </header>
        <div class="scroll measure stack pad">
          <template v-if="!saved">
            <SearchInput
              v-if="history.length"
              v-model="historyFilter"
              type="search"
              :placeholder="$t('history.searchPlaceholder')"
              :aria-label="$t('history.searchPlaceholder')"
            />
            <p v-if="!filteredHistory.length" class="hint">{{ $t('history.empty') }}</p>
            <div v-for="(h, i) in filteredHistory" :key="i" class="line profile">
              <button class="grow ui-pressable" @click="openTab(h.session, h.draft)">
                <strong>{{ h.session.connection.name }} / {{ h.draft.index }}</strong>
                <small>
                  {{ new Date(h.timestamp).toLocaleString(currentUiLocaleTag()) }} ·
                  {{ summary(h.draft) }}
                </small>
              </button>
              <Button
                variant="ghost"
                :aria-label="$t('history.star')"
                :aria-pressed="h.session.favorites.some(f => sameSearch(f, h.draft))"
                @click="favorite(h.session, h.draft)"
              >
                <Star
                  :fill="
                    h.session.favorites.some(f => sameSearch(f, h.draft)) ? 'currentColor' : 'none'
                  "
                />
              </Button>
            </div>
          </template>
          <template v-else>
            <p v-if="!hasSaved" class="hint">{{ m.emptySaved }}</p>
            <div v-for="p in profiles.filter(p => p.pinned)" :key="p.id" class="line profile">
              <button class="grow ui-pressable line" @click="openProfile(p)">
                <component :is="getDbIcon(p.engine)" class="vendor" />
                {{ p.name }}
              </button>
              <Button variant="ghost" :aria-label="m.unpin + ' ' + p.name" @click="changePin(p)">
                <Star fill="currentColor" />
              </Button>
            </div>
            <template v-for="s in sessions" :key="s.connection.id">
              <div
                v-for="doc in s.bookmarks"
                :key="JSON.stringify([doc.target, doc._index, doc._id])"
                class="line profile"
              >
                <button class="grow ui-pressable" @click="savedDoc = { session: s, hit: doc }">
                  <strong>{{ s.connection.name }} / {{ doc.target }}</strong>
                  <small>{{ doc._index }} / {{ doc._id }}</small>
                </button>
                <Button
                  variant="ghost"
                  :aria-label="m.unpin + ' ' + doc._id"
                  @click="bookmark(s, doc)"
                >
                  <Star fill="currentColor" />
                </Button>
              </div>
              <div v-for="(f, n) in s.favorites" :key="n" class="line profile">
                <button class="grow ui-pressable" @click="openTab(s, f)">
                  <strong>{{ s.connection.name }} / {{ f.index }}</strong>
                  <small>
                    {{ f.browse ? $t('editor.es.browse') : f.minutes + ' min' }} · {{ summary(f) }}
                  </small>
                </button>
                <Button
                  variant="ghost"
                  :aria-label="m.unpin + ' ' + f.index"
                  @click="favorite(s, f)"
                >
                  <Star fill="currentColor" />
                </Button>
              </div>
            </template>
          </template>
          <p class="hint">{{ m.local }}</p>
        </div>
      </main>
      <main v-if="route === 'setting'" class="column fill">
        <header class="topline">
          <h1>{{ $t('aside.setting') }}</h1>
        </header>
        <div class="scroll measure stack pad">
          <label>
            {{ $t('setting.theme') }}
            <select v-model="theme">
              <option v-for="opt in ['system', 'light', 'dark'] as const" :key="opt" :value="opt">
                {{ m[opt] }}
              </option>
            </select>
          </label>
          <label>
            {{ $t('setting.language') }}
            <select v-model="lang.global.locale.value">
              <option v-for="locale in locales" :key="locale" :value="locale">
                {{ $t(`setting.${locale}`) }}
              </option>
            </select>
          </label>
          <h2>{{ $t('setting.editor.title') }}</h2>
          <label>
            {{ $t('setting.editor.fontSize') }}
            <select v-model="config.fontSize">
              <option v-for="n in [16, 18, 20, 22, 24, 28, 32]" :key="n" :value="n">{{ n }}</option>
            </select>
          </label>
          <label>
            {{ $t('setting.editor.tabSize') }}
            <select v-model="config.tabSize">
              <option v-for="n in [2, 4, 8]" :key="n" :value="n">{{ n }}</option>
            </select>
          </label>
          <label class="line">
            <input v-model="config.showLineNumbers" type="checkbox" />
            {{ $t('setting.editor.showLineNumbers') }}
          </label>
          <p class="hint">{{ m.session }}</p>
          <p class="hint">{{ m.local }}</p>
        </div>
      </main>
    </div>
    <Sheet v-if="menu === 'tabs'" :title="m.connections" @dismiss="menu = undefined">
      <div class="scroll pad">
        <button
          v-for="p in stripPanels"
          :key="p.id"
          class="line ui-pressable option"
          :aria-current="active === p.id"
          @click="
            active = p.id;
            menu = undefined;
          "
        >
          {{ p.name }}
        </button>
      </div>
    </Sheet>
    <Sheet v-if="closing" :title="closing.name" @dismiss="closing = undefined">
      <div class="scroll stack pad">
        <p>{{ m.dirty }}</p>
        <Button @click="confirmClose(true)">{{ m.keep }}</Button>
        <Button variant="destructive" @click="confirmClose(false)">
          {{ $t('common.confirm') }}
        </Button>
        <Button variant="outline" @click="closing = undefined">{{ $t('common.cancel') }}</Button>
      </div>
    </Sheet>
    <Sheet v-if="menu === 'clear'" :title="$t('history.clearAll')" @dismiss="menu = undefined">
      <div class="scroll stack pad">
        <p>{{ $t('history.clearAllConfirm') }}</p>
        <Button
          variant="destructive"
          @click="
            history = [];
            historyFilter = '';
            menu = undefined;
          "
        >
          {{ $t('common.confirm') }}
        </Button>
        <Button variant="outline" @click="menu = undefined">{{ $t('common.cancel') }}</Button>
      </div>
    </Sheet>
    <Sheet v-if="menu === 'new'" :title="$t('connection.new')" @dismiss="menu = undefined">
      <div class="scroll pad">
        <button
          v-for="id in ['Elasticsearch', 'OpenSearch'] as const"
          :key="id"
          class="line ui-pressable option"
          @click="create(id)"
        >
          <component :is="getDbIcon(id)" class="vendor" />
          <strong class="grow">{{ id }}</strong>
          <ChevronRight />
        </button>
      </div>
    </Sheet>
    <Sheet
      v-else-if="menu && menu !== 'clear' && menu !== 'tabs' && selected"
      :title="selected.name"
      @dismiss="menu = undefined"
    >
      <div v-if="menu === 'actions'" class="scroll stack pad">
        <Button variant="outline" @click="changePin(selected)">
          {{ selected.pinned ? m.unpin : m.pin }}
        </Button>
        <Button v-if="session(selected.id)" variant="outline" @click="menu = 'disconnect'">
          {{ m.disconnect }}
        </Button>
        <Button
          v-else
          variant="outline"
          @click="
            menu = undefined;
            openProfile(selected);
          "
        >
          {{ $t('connection.edit') }}
        </Button>
        <Button variant="outline" class="danger" @click="menu = 'delete'">
          {{ $t('common.delete') }}
        </Button>
      </div>
      <div v-else class="scroll stack pad">
        <p>
          {{ menu === 'delete' ? $t('common.delete') : m.disconnect }} · {{ selected.host }}:{{
            selected.port
          }}?
        </p>
        <p class="hint">{{ m.local }}</p>
        <Button variant="outline" @click="menu = undefined">{{ $t('common.cancel') }}</Button>
        <Button variant="destructive" @click="closeProfile(selected)">
          {{ $t('common.confirm') }}
        </Button>
      </div>
    </Sheet>
    <Sheet
      v-if="savedDoc"
      :title="savedDoc.session.connection.name"
      full
      @dismiss="savedDoc = undefined"
    >
      <DocumentPanel
        :con="savedDoc.session.connection"
        :hit="savedDoc.hit"
        :active="!hidden"
        pinned
        @pin="bookmark(savedDoc.session, savedDoc.hit)"
        @filter="fromDocument"
        @authenticate="authenticate(savedDoc.session)"
      />
    </Sheet>
    <ConnectionForm
      v-if="editing"
      :initial="editing"
      :hidden="hidden"
      @close="endEdit"
      @connected="connect"
    />
  </div>
</template>
