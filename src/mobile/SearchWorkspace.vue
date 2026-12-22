<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch, toRef, onMounted } from 'vue';
import { ChevronRight, ChevronLeft, Star, X, ListFilter, Plus, Play, ListTree } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { jsonify, type EsEditorMode } from '@/common';
import { SearchMode } from '@/components/workspace';
import type { EditorConfig } from '@/store';
import DslEditor from './DslEditor.vue';
import IndexCatalog from './IndexCatalog.vue';
import Sheet from './Sheet.vue';
import type { SearchPanel } from './workspace';
import DocumentPanel from './DocumentPanel.vue';
import { labels as m } from './messages';
import { formEvents } from './formEvents';
import { useOperation } from './useOperation';
import {
  sameDocument,
  fieldValue,
  PAGE_SIZE,
  type Bookmark,
  search,
  validField,
  type Criteria,
  type Catalog,
  type Connection,
  type DocumentData,
  type Filter,
  type Hit,
  type LogPage,
} from './search';

const props = defineProps<{
  con: Connection;
  catalog: Catalog | null;
  tab: SearchPanel;
  config: EditorConfig;
  active: boolean;
  split: boolean;
  hidden: boolean;
  favorites: Criteria[];
  bookmarks: Bookmark[];
}>();
const stage = toRef(props.tab, 'stage');
const mode = toRef(props.tab, 'mode');
const browse = computed(() => mode.value === 'ES_EDITOR_BROWSE');
const editor = ref<InstanceType<typeof DslEditor>>();
const advanced = ref(false);
const browsing = ref(false);
const form = ref<HTMLFormElement>();
const editing = ref(false);
// A software keyboard can collapse the split view while the query still has focus.
watch(
  () => props.split,
  split => {
    editing.value = !split && !!form.value?.contains(document.activeElement);
  },
);
const showForm = computed(() => stage.value === 'form' || props.split || editing.value);
const showResults = computed(() => stage.value !== 'form' && !editing.value);
const emit = defineEmits<{
  authenticate: [];
  favorite: [Criteria];
  bookmark: [Bookmark];
  executed: [Criteria];
  pending: [boolean];
}>();
const draft = toRef(props.tab, 'draft');
const panel = ref<HTMLElement>();
const indexInput = ref<HTMLInputElement>();

const field = ref('');
const value = ref('');

const { busy, error, cancel, run } = useOperation();
const applied = shallowRef<Criteria>();
const pages = shallowRef<LogPage[]>([]);
const position = ref(0);
const page = computed(() => pages.value[position.value]);
const selected = shallowRef<Hit>();
const selectedDoc = computed<Bookmark | undefined>(() => {
  const hit = selected.value;
  if (!hit || !applied.value) return;
  return { target: applied.value.index, _id: hit._id, _index: hit._index, _version: hit._version };
});
const bookmarked = computed(() => {
  const doc = selectedDoc.value;
  return doc && props.bookmarks.some(item => sameDocument(item, doc));
});
const scrollTop = ref(0);
let row: HTMLElement | undefined;
const simple = (source: DocumentData, path: string) =>
  String(fieldValue(source, path) ?? '').slice(0, 240);
const listed = computed(
  () => props.catalog && Object.values(props.catalog).some(group => group.length),
);
const choose = (index: string) => {
  draft.value.index = index;
  browsing.value = false;
  error.value = null;
  if (browse.value) execute();
};
watch(busy, v => emit('pending', !!v));
const MAX_PAGES = 5;
const firstPage = ref(0);
const invalidCursor = ref(false);
const hasNext = computed(
  () =>
    !!pages.value[position.value + 1] ||
    (!invalidCursor.value &&
      !!page.value?.cursor &&
      (page.value.partial
        ? page.value.hits.length === PAGE_SIZE
        : page.value.total > (firstPage.value + position.value + 1) * PAGE_SIZE)),
);
const pinned = computed(() =>
  props.favorites.some(f => jsonify.stringify(f) === jsonify.stringify(applied.value)),
);
const clearDetail = () => {
  selected.value = undefined;
};
const filter = (entry: Filter) => {
  const rest = draft.value.filters.filter(f => f.field !== entry.field);
  draft.value.filters = [...rest, entry];
  field.value = '';
  value.value = '';
  stage.value = 'form';
  advanced.value = false;
};
const append = () => {
  if (!validField(field.value) || !value.value) {
    error.value = 'invalidFilter';
    return;
  }
  error.value = null;
  filter({ field: field.value, value: value.value });
};
const resetScroll = () => {
  scrollTop.value = 0;
  if (panel.value) panel.value.scrollTop = 0;
};
const execute = () => {
  if (busy.value || !props.active || props.hidden) return;
  if (advanced.value && (field.value || value.value)) {
    append();
    if (error.value) return;
  }
  const selection = editor.value?.selected().trim();
  const criteria = {
    ...draft.value,
    filters: [...draft.value.filters],
    ...(browse.value ? { browse: true, dsl: '' } : { dsl: selection || draft.value.dsl }),
  };
  advanced.value = false;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  void run(
    'search',
    () => search(props.con, criteria),
    result => {
      editing.value = false;
      clearDetail();
      applied.value = criteria;
      emit('executed', criteria);
      pages.value = [result];
      position.value = 0;
      firstPage.value = 0;
      invalidCursor.value = false;
      resetScroll();
      stage.value = 'list';
    },
  );
};
const showPage = (n: number) => {
  if (busy.value || n < 0) return;
  const move = (to: number) => {
    clearDetail();
    error.value = null;
    position.value = to;
    stage.value = 'list';
    resetScroll();
  };
  if (pages.value[n]) {
    move(n);
    return;
  }
  const cursor = page.value.cursor;
  const criteria = applied.value;
  if (!criteria || !cursor || !hasNext.value) return;
  // The server can advance a scroll even if we stop waiting for its response.
  invalidCursor.value = true;
  void run(
    'more',
    () => search(props.con, criteria, cursor),
    result => {
      invalidCursor.value = false;
      if (pages.value.length === MAX_PAGES) firstPage.value++;
      pages.value = [...pages.value, result].slice(-MAX_PAGES);
      move(pages.value.length - 1);
    },
  );
};
const open = (hit: Hit, event: MouseEvent) => {
  if (busy.value) return;
  row = event.currentTarget as HTMLElement;
  scrollTop.value = panel.value?.scrollTop ?? 0;
  selected.value = hit;
  stage.value = 'detail';
};
const switchMode = (next: EsEditorMode) => {
  if (busy.value || next === mode.value) return;
  mode.value = next;
  stage.value = 'form';
  error.value = null;
  if (browse.value && draft.value.index) execute();
};
watch(
  () => [props.hidden, props.active],
  () => {
    if (props.hidden || !props.active) {
      if (busy.value) cancel();
    }
  },
);
watch(stage, async (next, prev) => {
  if (next !== 'detail') {
    clearDetail();
  }
  if (next === 'form') {
    if (!busy.value) error.value = null;
    browsing.value = false;
  }
  await nextTick();
  if (next === 'list' && panel.value) {
    panel.value.scrollTop = scrollTop.value;
    if (prev === 'detail' && row?.isConnected) {
      row.focus({ preventScroll: true });
      const box = row.getBoundingClientRect();
      const bounds = panel.value.getBoundingClientRect();
      if (box.bottom <= bounds.top || box.top >= bounds.bottom) {
        panel.value.scrollTop += box.top - bounds.top;
      }
    } else panel.value.focus({ preventScroll: true });
  }
});
watch(advanced, open => {
  if (!open) {
    field.value = '';
    value.value = '';
    if (error.value === 'invalidFilter') error.value = null;
  }
});
watch(error, async reason => {
  await nextTick();
  if (reason === 'invalidIndex' && props.active) indexInput.value?.focus();
  if (reason === 'invalidFilter') {
    advanced.value = true;
    await nextTick();
    document.querySelector<HTMLInputElement>('dialog[open] input[name=field]')?.focus();
  }
  if (reason === 'invalidDsl' && props.active) editor.value?.focus();
});
onMounted(() => {
  if (props.tab.openBrowse) execute();
});
const formHandlers = formEvents(execute);
</script>
<template>
  <div class="fill column search-workspace" :class="{ paired: split && !browse && showResults }">
    <form
      v-show="showForm"
      ref="form"
      class="column search-form"
      :class="{ fill: !browse }"
      v-on="formHandlers"
    >
      <div class="line search-bar">
        <div class="line index-entry grow">
          <input
            ref="indexInput"
            v-model.trim="draft.index"
            name="index"
            required
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            :disabled="!!busy"
            :aria-label="$t('connection.indexName')"
            :placeholder="$t('connection.indexName')"
          />
          <Button
            v-if="listed"
            type="button"
            variant="ghost"
            :disabled="!!busy"
            :aria-label="m.indices"
            @click="browsing = true"
          >
            <ListTree />
          </Button>
        </div>
        <SearchMode :es-editor-mode="mode" @change="switchMode" />

        <Button class="run" type="submit" :aria-label="m.apply" :disabled="!!busy">
          <Play />
          <span>{{ m.apply }}</span>
        </Button>
      </div>
      <div class="line filter-summary scroll-x">
        <button
          type="button"
          class="line ui-pressable"
          :disabled="!!busy"
          :aria-expanded="advanced"
          :aria-label="m.advanced"
          @click="advanced = true"
        >
          <ListFilter />
          <span v-if="browse">{{ m.advanced }}</span>
          <span v-else>
            {{ draft.timeField }} ·
            {{ draft.minutes === 15 ? m.minutes : draft.minutes === 60 ? m.hour : m.day }}
          </span>
        </button>
        <span v-if="draft.text" class="hint">{{ draft.text }}</span>
        <Button
          v-for="f in draft.filters"
          :key="f.field"
          type="button"
          variant="secondary"
          :disabled="!!busy"
          :aria-label="m.remove + ' ' + f.field"
          @click="draft.filters = draft.filters.filter(i => i.field !== f.field)"
        >
          {{ f.field }} = {{ String(f.value).slice(0, 80) }}
          <X />
        </Button>
        <small v-if="!listed" class="limited">{{ m.restricted }}</small>
      </div>
      <DslEditor
        v-show="!browse"
        ref="editor"
        v-model="draft.dsl"
        :config="config"
        :active="active && showForm && !browse"
        :busy="!!busy"
        @run="execute"
        @invalid="error = 'invalidDsl'"
      >
        <span v-if="!error" class="hint">{{ m.invalidDsl }}</span>
      </DslEditor>
      <p v-if="browse && !draft.index" class="inset hint">
        {{ $t('manage.docs.selectIndexHint') }}
      </p>
    </form>
    <Sheet v-if="browsing && catalog" full :title="m.indices" @dismiss="browsing = false">
      <IndexCatalog :catalog="catalog" :selected="draft.index" @pick="choose" />
    </Sheet>
    <Sheet v-if="advanced" full :title="m.advanced" @dismiss="advanced = false">
      <form class="column fill" v-on="formHandlers">
        <div class="scroll stack pad">
          <label v-if="!browse">
            {{ m.when }}
            <input v-model.trim="draft.timeField" autocapitalize="off" :spellcheck="false" />
          </label>
          <fieldset v-if="!browse">
            <legend>{{ m.period }}</legend>
            <div class="line wrap period">
              <Button
                v-for="[n, text] in [
                  [15, m.minutes],
                  [60, m.hour],
                  [1440, m.day],
                ] as const"
                :key="n"
                class="grow"
                type="button"
                :aria-pressed="draft.minutes === n"
                :variant="draft.minutes === n ? 'default' : 'outline'"
                @click="draft.minutes = n"
              >
                {{ text }}
              </Button>
            </div>
          </fieldset>
          <label>
            {{ m.message }}
            <input v-model="draft.text" name="message" autocomplete="off" maxlength="1024" />
          </label>
          <div class="line wrap">
            <label class="grow">
              {{ m.field }}
              <input v-model.trim="field" name="field" autocapitalize="off" :spellcheck="false" />
            </label>
            <label class="grow">
              {{ m.value }}
              <input v-model="value" name="value" />
            </label>
          </div>
          <Button variant="outline" type="button" @click="append">
            <Plus />
            {{ m.filter }}
          </Button>
          <p v-if="error === 'invalidFilter'" role="alert">{{ m.invalidFilter }}</p>
        </div>
        <div class="actions">
          <Button class="w-full" type="submit">{{ m.apply }}</Button>
        </div>
      </form>
    </Sheet>
    <div v-if="page" v-show="showResults" class="results fill" :class="{ split }">
      <section v-show="stage === 'list' || split" class="column fill">
        <div class="topline">
          <Button v-if="!showForm" variant="ghost" :aria-label="m.back" @click="stage = 'form'">
            <ChevronLeft />
          </Button>
          <h2>
            {{ m.results }} · {{ page.total }}{{ page.partial ? '+' : '' }}
            <small>{{ applied?.index }}</small>
          </h2>
          <Button
            v-if="applied"
            variant="ghost"
            :aria-label="pinned ? m.unpin : m.pin"
            :aria-pressed="pinned"
            @click="emit('favorite', applied)"
          >
            <Star :fill="pinned ? 'currentColor' : 'none'" />
          </Button>
        </div>
        <div ref="panel" class="scroll" tabindex="-1" :aria-label="m.results">
          <p v-if="!page.hits.length" class="pad hint">{{ m.empty }}</p>
          <button
            v-for="hit in page.hits"
            :key="hit._index + '/' + hit._id"
            class="result ui-pressable"
            :aria-current="selected === hit ? 'true' : undefined"
            :disabled="!!busy"
            @click="open(hit, $event)"
          >
            <span class="line">
              <strong>
                {{
                  simple(hit._source, 'log.level') ||
                  simple(hit._source, 'level') ||
                  simple(hit._source, 'severity')
                }}
              </strong>
              <time class="hint">
                {{ simple(hit._source, applied?.timeField || '@timestamp') }}
              </time>
            </span>
            <span class="summary">{{ simple(hit._source, 'message') || hit._id }}</span>
          </button>
        </div>
        <p v-if="invalidCursor && !hasNext && !busy && !error" class="inset hint">
          {{ m.expired }}
        </p>
        <div v-if="pages.length > 1 || hasNext" class="actions line">
          <Button
            variant="outline"
            :aria-label="m.prev"
            :disabled="!!busy || !position"
            @click="showPage(position - 1)"
          >
            <ChevronLeft />
          </Button>
          <span class="grow">{{ firstPage + position + 1 }}</span>
          <Button
            variant="outline"
            :aria-label="m.next"
            :disabled="!!busy || !hasNext"
            @click="showPage(position + 1)"
          >
            <ChevronRight />
          </Button>
        </div>
      </section>
      <section v-show="stage === 'detail' || split" class="column fill">
        <DocumentPanel
          v-if="selectedDoc"
          :con="con"
          :hit="selectedDoc"
          :pinned="!!bookmarked"
          :active="active && !hidden"
          :back="!split"
          @back="stage = 'list'"
          @pin="emit('bookmark', selectedDoc)"
          @authenticate="emit('authenticate')"
          @filter="filter"
        />
        <p v-else class="pad hint">{{ m.results }} → {{ m.details }}</p>
      </section>
    </div>
    <div v-if="busy || error" class="actions measure">
      <div v-if="busy" class="line">
        <p class="grow" role="status">{{ m.pending }}</p>
        <Button variant="outline" @click="cancel()">{{ m.stop }}</Button>
      </div>
      <div v-else-if="error" class="line wrap">
        <p role="alert" class="grow">{{ m[error] }}</p>
        <Button v-if="error === 'authentication'" @click="emit('authenticate')">
          {{ $t('aside.connect') }}
        </Button>
        <Button v-else variant="ghost" :aria-label="$t('common.close')" @click="error = null">
          <X />
        </Button>
      </div>
    </div>
  </div>
</template>
