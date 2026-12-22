<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch, nextTick } from 'vue';
import { EditorState, Compartment, Prec, StateField } from '@codemirror/state';
import {
  EditorView,
  Decoration,
  type DecorationSet,
  keymap,
  lineNumbers,
  highlightActiveLine,
  placeholder,
} from '@codemirror/view';
import {
  history,
  historyKeymap,
  defaultKeymap,
  indentWithTab,
  undo,
  redo,
  undoDepth,
  redoDepth,
} from '@codemirror/commands';
import {
  bracketMatching,
  HighlightStyle,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  autocompletion,
  startCompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  snippetCompletion,
  closeCompletion,
} from '@codemirror/autocomplete';
import { json } from '@codemirror/lang-json';
import { findNext, findPrevious, search, SearchQuery, setSearchQuery } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { Undo2, Redo2, Braces, Search, ChevronUp, ChevronDown, X, CodeXml } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { jsonify } from '@/common';
import type { EditorConfig } from '@/store';
import { operators } from './search';
import { labels as m } from './messages';

const props = defineProps<{ config: EditorConfig; active: boolean; busy: boolean }>();
const value = defineModel<string>({ required: true });
const emit = defineEmits<{ run: []; invalid: [] }>();
const host = ref<HTMLElement>();
const canUndo = ref(false);
const canRedo = ref(false);
const find = ref(false);
const term = ref('');
const findInput = ref<HTMLInputElement>();
const noMatch = ref(false);
const preferences = new Compartment();
const access = new Compartment();
let view: EditorView | undefined;
const options = () => [
  EditorState.tabSize.of(props.config.tabSize),
  indentUnit.of(' '.repeat(props.config.tabSize)),
  props.config.showLineNumbers ? lineNumbers() : [],
  EditorView.theme({ '&': { fontSize: props.config.fontSize + 'px' } }),
];
// The touch toolbar keeps focus while finding. A search hit is not an execution selection.
const match = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (marks, transaction) => {
    if (transaction.isUserEvent('select.search')) {
      const { from, to } = transaction.newSelection.main;
      return Decoration.set([Decoration.mark({ class: 'cm-searchMatch' }).range(from, to)]);
    }
    return transaction.selection || transaction.docChanged ? Decoration.none : marks;
  },
  provide: field => EditorView.decorations.from(field),
});
const selected = () => {
  if (!view || view.state.field(match).size) return '';
  const { from, to } = view.state.selection.main;
  return view.state.sliceDoc(from, to);
};
const focus = () => view?.focus();
const format = () => {
  if (!view || !value.value.trim()) return;
  try {
    const { from, to } = view.state.selection.main;
    const fragment = selected();
    const insert = jsonify.stringify(
      jsonify.parse(fragment || value.value),
      null,
      props.config.tabSize,
    );
    view.dispatch({
      changes: { from: fragment ? from : 0, to: fragment ? to : view.state.doc.length, insert },
    });
    focus();
  } catch {
    emit('invalid');
  }
};
const clearMatch = () => {
  if (view?.state.field(match).size) {
    view.dispatch({ selection: { anchor: view.state.selection.main.to } });
  }
};
const toggleFind = () => {
  find.value = !find.value;
  noMatch.value = false;
  if (!find.value) {
    clearMatch();
    focus();
    return;
  }
  term.value = selected() || term.value;
  void nextTick(() => findInput.value?.focus());
};
const locate = (prev = false) => {
  if (!view || !term.value) return;
  view.dispatch({
    effects: setSearchQuery.of(new SearchQuery({ search: term.value, literal: true })),
  });
  noMatch.value = !(prev ? findPrevious : findNext)(view);
  if (noMatch.value) clearMatch();
};
onMounted(() => {
  const instance = new EditorView({
    parent: host.value,
    doc: value.value,
    extensions: [
      json(),
      history(),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      EditorView.lineWrapping,
      search(),
      match,
      preferences.of(options()),
      access.of([EditorView.editable.of(!props.busy), EditorState.readOnly.of(props.busy)]),
      EditorView.contentAttributes.of({
        'aria-label': 'DSL',
        autocapitalize: 'off',
        autocorrect: 'off',
        spellcheck: 'false',
      }),
      placeholder('{"term":{"level":"error"}}'),
      syntaxHighlighting(
        HighlightStyle.define([
          { tag: tags.propertyName, color: 'hsl(var(--primary-action))', fontWeight: '600' },
          { tag: tags.string, color: 'hsl(var(--warning-text))' },
          { tag: [tags.number, tags.bool], color: 'hsl(var(--destructive-text))' },
        ]),
      ),
      autocompletion({
        override: [
          ctx => {
            const word = ctx.matchBefore(/[a-z_]*/);
            if (!word || (!ctx.explicit && !word.text)) return null;
            const empty = !ctx.state.doc.sliceString(0, word.from).trim();
            return {
              from: word.from,
              options: empty
                ? operators.map(op =>
                    snippetCompletion('{"' + op + '":{"${field}":"${value}"}}', {
                      label: op,
                      type: 'keyword',
                    }),
                  )
                : [...operators, 'message', 'log.level', 'level', 'severity', '@timestamp'].map(
                    label => ({ label, type: 'property' }),
                  ),
            };
          },
        ],
      }),
      Prec.highest(
        keymap.of([
          {
            key: 'Mod-Enter',
            run: v => {
              if (!v.composing) emit('run');
              return true;
            },
          },
          {
            key: 'Mod-f',
            run: () => {
              toggleFind();
              return true;
            },
          },
          {
            key: 'Shift-Alt-f',
            run: () => {
              format();
              return true;
            },
          },
          ...completionKeymap,
          {
            key: 'Escape',
            run: () => {
              if (!find.value) return false;
              toggleFind();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...historyKeymap,
          indentWithTab,
          ...defaultKeymap,
        ]),
      ),
      EditorView.updateListener.of(update => {
        if (update.docChanged) value.value = update.state.doc.toString();
        canUndo.value = undoDepth(update.state) > 0;
        canRedo.value = redoDepth(update.state) > 0;
      }),
    ],
  });
  view = instance;
});
watch(
  () => props.config,
  () => view?.dispatch({ effects: preferences.reconfigure(options()) }),
  { deep: true },
);
watch(
  () => props.busy,
  v =>
    view?.dispatch({
      effects: access.reconfigure([EditorView.editable.of(!v), EditorState.readOnly.of(v)]),
    }),
);
watch(
  () => props.active,
  active => {
    if (active) void nextTick(() => view?.requestMeasure());
    else if (view) closeCompletion(view);
  },
);
onBeforeUnmount(() => view?.destroy());
defineExpose({ focus, selected });
</script>
<template>
  <div class="dsl column fill">
    <div v-if="find" class="line editor-tools" @keydown.esc.stop.prevent="toggleFind">
      <input
        ref="findInput"
        v-model="term"
        type="search"
        class="grow"
        :aria-label="m.find"
        :placeholder="m.find"
        :aria-invalid="noMatch"
        @input="noMatch = false"
        @keydown.enter.prevent="locate($event.shiftKey)"
      />
      <Button type="button" variant="ghost" :aria-label="m.prev" @click="locate(true)">
        <ChevronUp />
      </Button>
      <Button type="button" variant="ghost" :aria-label="m.next" @click="locate()">
        <ChevronDown />
      </Button>
      <Button type="button" variant="ghost" :aria-label="$t('common.close')" @click="toggleFind">
        <X />
      </Button>
    </div>
    <div v-else class="line editor-tools">
      <Button
        type="button"
        variant="ghost"
        :aria-label="m.undo"
        :disabled="!canUndo || busy"
        @click="view && undo(view)"
      >
        <Undo2 />
      </Button>
      <Button
        type="button"
        variant="ghost"
        :aria-label="m.redo"
        :disabled="!canRedo || busy"
        @click="view && redo(view)"
      >
        <Redo2 />
      </Button>
      <Button type="button" variant="ghost" :aria-label="m.find" @click="toggleFind">
        <Search />
      </Button>
      <Button
        type="button"
        variant="ghost"
        :aria-label="$t('shortcuts.format')"
        :disabled="busy"
        @click="format"
      >
        <Braces />
      </Button>
      <Button
        type="button"
        variant="ghost"
        :aria-label="$t('shortcuts.autocomplete')"
        :disabled="busy"
        @click="
          focus();
          view && startCompletion(view);
        "
      >
        <CodeXml />
      </Button>
      <slot />
    </div>
    <div ref="host" class="code-host fill" />
  </div>
</template>
