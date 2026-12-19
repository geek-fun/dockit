<script setup lang="ts">
import { computed, ref } from 'vue';
import { Copy, ListFilter } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { labels as m } from './messages';
import { displayValue, scalar, validField, type DocumentData, type Filter } from './search';

const props = withDefaults(
  defineProps<{ data: DocumentData | unknown[]; path?: string; depth?: number }>(),
  { path: '', depth: 0 },
);
const emit = defineEmits<{ filter: [Filter]; copy: [string] }>();
const limit = ref(30);
const expanded = ref<string[]>([]);
const items = computed(() => Object.entries(props.data));
const isGroup = (value: unknown): value is DocumentData | unknown[] =>
  !!value && typeof value === 'object';
const field = (key: string) =>
  Array.isArray(props.data) ? props.path : [props.path, key].filter(Boolean).join('.');
const toggle = (key: string) => {
  expanded.value = expanded.value.includes(key)
    ? expanded.value.filter(k => k !== key)
    : [...expanded.value, key];
};
</script>
<template>
  <div class="tree">
    <div v-for="[key, value] in items.slice(0, limit)" :key="key" class="field">
      <details
        v-if="isGroup(value) && depth < 12"
        @toggle="
          ($event.target as HTMLDetailsElement).open !== expanded.includes(key) && toggle(key)
        "
      >
        <summary class="ui-pressable">
          {{ key }} · {{ Array.isArray(value) ? '[]' : '{}' }} {{ Object.keys(value).length }}
        </summary>
        <DocumentTree
          v-if="expanded.includes(key)"
          :data="value"
          :path="field(key)"
          :depth="depth + 1"
          @copy="emit('copy', $event)"
          @filter="emit('filter', $event)"
        />
      </details>
      <template v-else>
        <div class="line">
          <strong class="grow">{{ key }}</strong>
          <Button
            variant="ghost"
            :aria-label="$t('common.jsonViewer.copy') + ' ' + field(key)"
            @click="emit('copy', displayValue(value))"
          >
            <Copy />
          </Button>
          <Button
            v-if="scalar(value) && validField(field(key))"
            variant="ghost"
            :aria-label="m.filter + ' ' + field(key)"
            @click="emit('filter', { field: field(key), value })"
          >
            <ListFilter />
          </Button>
        </div>
        <pre
          >{{ expanded.includes(key) ? displayValue(value) : displayValue(value).slice(0, 384)
          }}{{ !expanded.includes(key) && displayValue(value).length > 384 ? '…' : '' }}</pre>
        <Button
          v-if="displayValue(value).length > 384"
          variant="link"
          :aria-expanded="expanded.includes(key)"
          @click="toggle(key)"
        >
          {{ expanded.includes(key) ? m.collapse : m.expand }}
        </Button>
      </template>
    </div>
    <Button v-if="limit < items.length" variant="outline" @click="limit += 30">
      {{ m.expand }}
    </Button>
  </div>
</template>
