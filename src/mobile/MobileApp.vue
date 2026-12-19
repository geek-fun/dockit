<script setup lang="ts">
import { computed, ref, shallowRef, onBeforeUnmount, watch, nextTick } from 'vue';
import {
  ChevronLeft,
  ChevronRight,
  Database,
  Ellipsis,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Star,
} from '@lucide/vue';
import { Button } from '@/components/ui/button';
import Elastic from '@/assets/svg/elasticsearch.svg';
import OpenSearch from '@/assets/svg/db-opensearch.svg';
import { lang, currentUiLocaleTag } from '@/lang';
import { jsonify } from '@/common';
import Sheet from './Sheet.vue';
import ConnectionForm from './ConnectionForm.vue';
import DocumentPanel from './DocumentPanel.vue';
import SearchWorkspace from './SearchWorkspace.vue';
import { labels as m, locales } from './messages';
import { useViewport } from './useViewport';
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
} from './search';

type Session = {
  instance: symbol;
  connection: Connection;
  indices: string[] | null;
  stage: 'form' | 'list' | 'detail';
  favorites: Criteria[];
  bookmarks: Bookmark[];
  restore?: Criteria;
};
const props = defineProps<{ os: string }>();
const engines = { Elasticsearch: Elastic, OpenSearch };
const tabs = { connections: Database, query: Search, saved: Star, settings: Settings };
const tab = ref<keyof typeof tabs>('connections');
const activeId = ref('');
const selected = ref<Profile>();
const editing = ref<Connection>();
const retryDraft = shallowRef<Criteria>();
const savedDoc = shallowRef<{ session: Session; hit: Bookmark }>();
const collapsed = ref(false);
const menu = ref<'new' | 'actions' | 'delete' | 'disconnect'>();
const filter = ref('');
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
const sessions = ref<Session[]>([]);
const session = (id: string) => sessions.value.find(s => s.connection.id === id);
const current = computed(() => session(activeId.value));
const results = computed(() =>
  profiles.value.filter(
    p =>
      (tab.value !== 'saved' || p.pinned) &&
      [p.name, p.host, p.engine]
        .join(' ')
        .toLowerCase()
        .includes(filter.value.trim().toLowerCase()),
  ),
);
const title = computed(() =>
  tab.value === 'query' && current.value ? current.value.connection.name : m.value[tab.value],
);
const showProfiles = computed(
  () => tab.value === 'connections' || (tab.value === 'query' && !current.value),
);
const canBack = computed(
  () =>
    !!(
      menu.value ||
      editing.value ||
      savedDoc.value ||
      tab.value !== 'connections' ||
      filter.value
    ),
);
const back = () => {
  if (savedDoc.value) {
    savedDoc.value = undefined;
    return;
  }
  if (editing.value) {
    document
      .querySelector('dialog[open]')
      ?.dispatchEvent(new Event('cancel', { cancelable: true }));
    return;
  }
  if (menu.value) {
    menu.value = undefined;
    return;
  }
  if (tab.value === 'query' && current.value && current.value.stage !== 'form') {
    current.value.stage = current.value.stage === 'detail' ? 'list' : 'form';
    return;
  }
  if (filter.value) {
    filter.value = '';
    return;
  }
  tab.value = 'connections';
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
const heading = ref<HTMLElement>();
const navigate = (to: keyof typeof tabs) => {
  tab.value = to;
  filter.value = '';
  void nextTick(() => heading.value?.focus());
};
const recent = (profile: Profile) => {
  profiles.value = [profile, ...profiles.value.filter(p => p.id !== profile.id)];
};
const authenticate = (s: Session, draft?: Criteria) => {
  retryDraft.value = draft;
  savedDoc.value = undefined;
  editing.value = { ...s.connection, secret: '' };
};
const endEdit = () => {
  editing.value = undefined;
  retryDraft.value = undefined;
};
const connect = (con: Connection, indices: string[] | null) => {
  const profile = profileOf(con);
  const prior = session(con.id)?.connection;
  const sameUser =
    prior &&
    prior.host === con.host &&
    prior.port === con.port &&
    prior.auth === 'basic' &&
    con.auth === 'basic' &&
    prior.username === con.username;
  sessions.value = [
    ...sessions.value.filter(s => s.connection.id !== con.id),
    {
      instance: Symbol(),
      restore: sameUser ? retryDraft.value : undefined,
      connection: con,
      indices,
      stage: 'form',
      favorites: [],
      bookmarks: [],
    },
  ];
  recent(profile);
  activeId.value = con.id;
  endEdit();
  navigate('query');
};
const create = (engine: Engine) => {
  menu.value = undefined;
  editing.value = newConnection(engine);
};
const openProfile = (p: Profile) => {
  if (session(p.id)) {
    activeId.value = p.id;
    recent(p);
    navigate('query');
    return;
  }
  editing.value = { ...p, username: '', secret: '' };
};
const changePin = (p: Profile) => {
  profiles.value = profiles.value.map(item =>
    item.id === p.id ? { ...item, pinned: !item.pinned } : item,
  );
  menu.value = undefined;
};
const closeProfile = (p: Profile) => {
  sessions.value = sessions.value.filter(s => s.connection.id !== p.id);
  if (activeId.value === p.id) activeId.value = sessions.value[0]?.connection.id ?? '';
  if (menu.value === 'delete') profiles.value = profiles.value.filter(i => i.id !== p.id);
  menu.value = undefined;
  selected.value = undefined;
  void nextTick(() => heading.value?.focus());
};
const toggleFavorite = (s: Session, draft: Criteria) => {
  const same = (value: Criteria) => jsonify.stringify(value) === jsonify.stringify(draft);
  s.favorites = s.favorites.some(same)
    ? s.favorites.filter(f => !same(f))
    : [draft, ...s.favorites];
};
const restore = (s: Session, draft: Criteria) => {
  s.restore = draft;
  activeId.value = s.connection.id;
  navigate('query');
};
const bookmark = (s: Session, doc: Bookmark) => {
  const same = (i: Bookmark) => sameDocument(i, doc);
  s.bookmarks = s.bookmarks.some(same) ? s.bookmarks.filter(i => !same(i)) : [doc, ...s.bookmarks];
  savedDoc.value = undefined;
};
const fromDocument = (item: Filter) => {
  if (!savedDoc.value) return;
  const { session, hit } = savedDoc.value;
  savedDoc.value = undefined;
  restore(session, { ...initialCriteria(), index: hit.target, filters: [item] });
};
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
watch([tab, menu, hidden], stopHold);
onBeforeUnmount(stopHold);
</script>
<template>
  <div
    class="mobile-shell"
    :class="{ rail, split, short, compact, hiddenContent: hidden }"
    :style="frame"
  >
    <nav v-show="!rail || !collapsed" aria-label="DocKit">
      <button
        v-for="(icon, id) in tabs"
        :key="id"
        class="ui-pressable"
        :aria-label="m[id]"
        :aria-current="tab === id ? 'page' : undefined"
        @click="navigate(id)"
      >
        <component :is="icon" />
        <span>{{ m[id] }}</span>
      </button>
    </nav>
    <div class="column fill">
      <header class="topline main-heading">
        <Button
          v-if="rail"
          variant="ghost"
          :aria-label="
            $t(
              collapsed ? 'dataStudio.history.expandSidebar' : 'dataStudio.history.collapseSidebar',
            )
          "
          :aria-expanded="!collapsed"
          @click="collapsed = !collapsed"
        >
          <PanelLeftOpen v-if="collapsed" />
          <PanelLeftClose v-else />
        </Button>
        <Button v-if="tab !== 'connections'" variant="ghost" :aria-label="m.back" @click="back">
          <ChevronLeft />
        </Button>
        <h1 ref="heading" tabindex="-1">{{ title }}</h1>
        <Button
          v-if="tab === 'query' && current"
          variant="ghost"
          :aria-label="m.choose"
          @click="navigate('connections')"
        >
          <Database />
        </Button>
        <Button v-if="showProfiles" :aria-label="$t('connection.new')" @click="menu = 'new'">
          <Plus />
        </Button>
      </header>
      <p v-if="storageError" role="alert" class="inset">{{ m.storage }}</p>
      <main v-show="showProfiles || tab === 'saved'" class="scroll measure">
        <div v-if="!profiles.length && tab !== 'saved'" class="welcome">
          <Database class="mark" />
          <h2>{{ m.intro }}</h2>
          <p class="hint">{{ m.start }}</p>
          <Button @click="menu = 'new'">
            <Plus />
            {{ $t('connection.new') }}
          </Button>
        </div>
        <div
          v-else-if="
            tab === 'saved' &&
            !profiles.some(p => p.pinned) &&
            !sessions.some(s => s.favorites.length || s.bookmarks.length)
          "
          class="welcome"
        >
          <Star class="mark" />
          <p>{{ m.emptySaved }}</p>
          <Button @click="navigate('connections')">{{ m.choose }}</Button>
        </div>
        <div v-else class="stack pad">
          <input
            v-if="tab !== 'saved'"
            v-model="filter"
            type="search"
            :aria-label="m.choose"
            :placeholder="m.choose"
          />
          <h2 v-if="tab === 'connections'">{{ m.recent }}</h2>
          <p v-if="!results.length && filter" role="status">
            {{ $t('connection.noMatchingConnections') }}
          </p>
          <div v-for="p in results" :key="p.id" class="line profile">
            <button
              class="line grow ui-pressable"
              @pointerdown="press($event, p)"
              @pointermove="move"
              @pointerup="stopHold"
              @pointercancel="stopHold"
              @pointerleave="stopHold"
              @contextmenu.prevent="actions(p)"
              @click="!menu && openProfile(p)"
            >
              <component :is="engines[p.engine]" class="vendor" />
              <span class="grow">
                <strong>{{ p.name }}</strong>
                <span v-if="p.pinned">★</span>
                <small>{{ p.host }}:{{ p.port }}</small>
                <small v-if="session(p.id)" class="positive">{{ m.active }}</small>
              </span>
            </button>
            <Button variant="ghost" :aria-label="m.more + ' ' + p.name" @click="actions(p)">
              <Ellipsis />
            </Button>
          </div>
          <template v-if="tab === 'saved'">
            <h2 v-if="sessions.some(s => s.bookmarks.length)">{{ m.details }}</h2>
            <template v-for="s in sessions" :key="s.connection.id + '-documents'">
              <div
                v-for="doc of s.bookmarks"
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
            </template>
            <h2>{{ m.query }}</h2>
            <p class="hint">{{ m.local }}</p>
            <template v-for="s of sessions" :key="s.connection.id">
              <div v-for="(f, n) in s.favorites" :key="n" class="line profile">
                <button class="grow ui-pressable" @click="restore(s, f)">
                  <strong>{{ s.connection.name }} / {{ f.index }}</strong>
                  <small>
                    {{ f.minutes }} min ·
                    {{ f.text || f.dsl || f.filters.map(i => i.field).join(', ') }}
                  </small>
                </button>
                <Button
                  variant="ghost"
                  :aria-label="m.unpin + ' ' + f.index"
                  @click="toggleFavorite(s, f)"
                >
                  <Star fill="currentColor" />
                </Button>
              </div>
            </template>
          </template>
        </div>
      </main>
      <template v-for="s in sessions" :key="s.instance">
        <SearchWorkspace
          v-show="tab === 'query' && s === current"
          v-model="s.stage"
          :active="tab === 'query' && s === current"
          :hidden="hidden"
          :con="s.connection"
          :split="split"
          :indices="s.indices"
          :favorites="s.favorites"
          :bookmarks="s.bookmarks"
          :restore="s.restore"
          @restored="s.restore = undefined"
          @favorite="toggleFavorite(s, $event)"
          @bookmark="bookmark(s, $event)"
          @authenticate="authenticate(s, $event)"
        />
      </template>
      <main v-if="tab === 'settings'" class="scroll measure stack pad">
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
        <p class="hint">{{ m.session }}</p>
        <p class="hint">{{ m.local }}</p>
      </main>
    </div>
    <Sheet v-if="menu === 'new'" :title="$t('connection.new')" @dismiss="menu = undefined">
      <div class="scroll pad">
        <button
          v-for="(icon, id) in engines"
          :key="id"
          class="line ui-pressable option"
          @click="create(id)"
        >
          <component :is="icon" class="vendor" />
          <strong class="grow">{{ id }}</strong>
          <ChevronRight />
        </button>
      </div>
    </Sheet>
    <Sheet v-else-if="menu && selected" :title="selected.name" @dismiss="menu = undefined">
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
