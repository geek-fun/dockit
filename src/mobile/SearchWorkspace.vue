<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { ChevronRight, ChevronLeft, Star, X, ListFilter, Plus } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { jsonify } from '@/common';
import DocumentPanel from './DocumentPanel.vue';
import { labels as m } from './messages';
import { formEvents } from './formEvents';
import { useOperation } from './useOperation';
import {
  sameDocument,
  fieldValue,
  initialCriteria,
  PAGE_SIZE,
  type Bookmark,
  search,
  validField,
  type Criteria,
  type Connection,
  type DocumentData,
  type Filter,
  type Hit,
  type LogPage,
} from './search';

const props = defineProps<{
  con: Connection;
  indices: string[] | null;
  active: boolean;
  split: boolean;
  hidden: boolean;
  favorites: Criteria[];
  bookmarks: Bookmark[];
  restore?: Criteria;
}>();
const stage = defineModel<'form' | 'list' | 'detail'>({ required: true });
const emit = defineEmits<{
  authenticate: [Criteria];
  favorite: [Criteria];
  bookmark: [Bookmark];
  restored: [];
}>();
const draft = ref(initialCriteria());
const panel = ref<HTMLElement>();
const indexInput = ref<HTMLInputElement>();
const advanced = ref<HTMLDetailsElement>();
const field = ref('');
const value = ref('');
const browsing = ref(false);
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
const matches = computed(() => (props.indices ?? []).filter(i => i.includes(draft.value.index)));
const limit = ref(50);
const prefix = ref('');
watch(
  () => draft.value.index,
  () => {
    limit.value = 50;
    prefix.value = '';
  },
);
const groups = computed(() => {
  if (matches.value.length <= 50) return [];
  const names = new Map<string, number>();
  for (const name of matches.value) {
    const key = name.slice(0, 1);
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  return names.size > 1 ? Array.from(names) : [];
});
const entries = computed(() => matches.value.filter(i => i.startsWith(prefix.value)));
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
  if (stage.value !== 'form') stage.value = 'form';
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
  if (busy.value) return;
  if (field.value || value.value) {
    append();
    if (error.value) return;
  }
  const criteria = { ...draft.value, filters: [...draft.value.filters] };
  void run(
    'search',
    () => search(props.con, criteria),
    result => {
      clearDetail();
      applied.value = criteria;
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
watch(
  () => props.restore,
  item => {
    if (!item) return;
    draft.value = { ...item, filters: [...item.filters] };
    field.value = '';
    value.value = '';
    void nextTick(() => {
      if (advanced.value) advanced.value.open = !!item.dsl || item.timeField !== '@timestamp';
    });
    stage.value = 'form';
    emit('restored');
  },
  { immediate: true },
);
watch(
  () => [props.hidden, props.active],
  () => {
    if (props.hidden || !props.active) {
      cancel();
    }
  },
);
watch(stage, async (next, prev) => {
  if (next !== 'detail') {
    clearDetail();
  }
  if (next === 'form') {
    cancel(false);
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
watch(error, async reason => {
  await nextTick();
  if (reason === 'invalidIndex') indexInput.value?.focus();
  if (reason === 'invalidFilter' || reason === 'invalidDsl') {
    if (advanced.value) advanced.value.open = true;
    await nextTick();
    advanced.value
      ?.querySelector<HTMLElement>(reason === 'invalidDsl' ? 'textarea' : 'input')
      ?.focus();
  }
});
const formHandlers = formEvents(execute);
</script>
<template>
  <div class="fill column">
    <form v-show="stage === 'form'" class="fill column search-form" v-on="formHandlers">
      <fieldset class="stack pad scroll measure" :disabled="!!busy">
        <label>
          {{ $t('connection.indexName') }}
          <input
            ref="indexInput"
            v-model.trim="draft.index"
            name="index"
            required
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            @input="browsing = true"
            @focus="browsing = true"
          />
        </label>
        <p v-if="!indices?.length" class="hint">{{ m.restricted }}</p>
        <div v-else>
          <Button
            type="button"
            variant="outline"
            :aria-expanded="browsing"
            @click="browsing = !browsing"
          >
            {{ m.indices }} · {{ indices.length }}
          </Button>
          <div v-if="browsing" class="indices">
            <p v-if="!matches.length" class="hint">{{ $t('import.noIndicesFound') }}</p>
            <template v-if="groups.length && !prefix">
              <button
                v-for="[key, count] in groups"
                :key="key"
                type="button"
                class="ui-pressable"
                @click="
                  prefix = key;
                  limit = 50;
                "
              >
                {{ key }}… · {{ count }}
                <ChevronRight class="inline" />
              </button>
            </template>
            <template v-else>
              <button v-if="prefix" type="button" class="ui-pressable" @click="prefix = ''">
                <ChevronLeft class="inline" />
                {{ m.indices }}
              </button>
              <button
                v-for="i in entries.slice(0, limit)"
                :key="i"
                type="button"
                class="ui-pressable"
                @click="
                  draft.index = i;
                  browsing = false;
                "
              >
                {{ i }}
              </button>
              <Button
                v-if="entries.length > limit"
                variant="outline"
                type="button"
                @click="limit += 50"
              >
                {{ m.expand }}
              </Button>
            </template>
          </div>
        </div>
        <fieldset>
          <legend>{{ m.period }}</legend>
          <div class="line wrap period">
            <Button
              v-for="[n, text] of [
                [15, m.minutes],
                [60, m.hour],
                [1440, m.day],
              ] as const"
              :key="n"
              class="grow"
              :aria-pressed="draft.minutes === n"
              :variant="draft.minutes === n ? 'default' : 'outline'"
              type="button"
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
        <div v-if="draft.filters.length" class="line wrap">
          <Button
            v-for="f in draft.filters"
            :key="f.field"
            type="button"
            variant="secondary"
            :aria-label="m.remove + ' ' + f.field"
            @click="draft.filters = draft.filters.filter(i => i.field !== f.field)"
          >
            {{ f.field }} = {{ String(f.value).slice(0, 80) }}
            <X />
          </Button>
        </div>
        <details ref="advanced">
          <summary class="ui-pressable">{{ m.advanced }}</summary>
          <div class="stack">
            <label>
              {{ m.when }}
              <input v-model.trim="draft.timeField" autocapitalize="off" :spellcheck="false" />
            </label>
            <div class="line wrap">
              <label class="grow">
                {{ m.field }}
                <input v-model.trim="field" autocapitalize="off" :spellcheck="false" />
              </label>
              <label class="grow">
                {{ m.value }}
                <input v-model="value" />
              </label>
            </div>
            <Button variant="outline" type="button" @click="append">
              <Plus />
              {{ m.filter }}
            </Button>
            <label>
              DSL
              <textarea
                v-model="draft.dsl"
                placeholder='{"term":{"level":"error"}}'
                rows="4"
                autocapitalize="off"
                :spellcheck="false"
                maxlength="4096"
              />
            </label>
            <p class="hint">{{ m.invalidDsl }}</p>
          </div>
        </details>
      </fieldset>
      <div v-if="!busy && !error" class="actions measure">
        <Button class="w-full" type="submit">{{ m.apply }}</Button>
      </div>
    </form>
    <div v-if="page" v-show="stage !== 'form'" class="results fill" :class="{ split }">
      <section v-show="stage === 'list' || split" class="column fill">
        <div class="topline">
          <Button variant="ghost" :aria-label="m.advanced" @click="stage = 'form'">
            <ListFilter />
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
          @pin="emit('bookmark', selectedDoc)"
          @authenticate="emit('authenticate', draft)"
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
        <Button v-if="error === 'authentication'" @click="emit('authenticate', draft)">
          {{ $t('aside.connect') }}
        </Button>
        <Button v-else-if="stage === 'form'" @click="execute">{{ m.apply }}</Button>
        <Button v-else variant="outline" @click="stage = 'form'">{{ m.query }}</Button>
      </div>
    </div>
  </div>
</template>
