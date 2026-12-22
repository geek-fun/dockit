<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ChevronRight, Layers, Tags, Radio } from '@lucide/vue';
import { SearchInput } from '@/components/ui/search-input';
import { Button } from '@/components/ui/button';
import { lang } from '@/lang';
import { labels as m } from './messages';
import type { Catalog } from './search';

const props = defineProps<{ catalog: Catalog; selected?: string }>();
defineEmits<{ pick: [string] }>();
const filter = ref('');
const limit = ref(50);
const collapsed = ref<Partial<Record<keyof Catalog, boolean>>>({});
watch([filter, () => props.catalog], () => {
  limit.value = 50;
  collapsed.value = {};
});
const groups = computed(
  () =>
    [
      { key: 'indices', label: lang.global.t('manage.tabs.indices'), icon: Layers },
      { key: 'aliases', label: lang.global.t('manage.columns.aliases'), icon: Tags },
      { key: 'streams', label: m.value.streams, icon: Radio },
    ] as const,
);
const matched = computed(() =>
  groups.value
    .map(g => ({
      ...g,
      items: props.catalog[g.key].filter(v =>
        v.toLowerCase().includes(filter.value.trim().toLowerCase()),
      ),
    }))
    .filter(g => g.items.length),
);
</script>
<template>
  <div class="catalog column fill">
    <SearchInput
      v-model="filter"
      type="search"
      :aria-label="m.indices"
      :placeholder="$t('connection.indexName')"
      autocapitalize="off"
    />
    <div class="scroll">
      <p v-if="!matched.length" class="hint inset">{{ $t('import.noIndicesFound') }}</p>
      <section v-for="g in matched" :key="g.key">
        <button
          class="line ui-pressable group-row"
          :aria-expanded="!collapsed[g.key]"
          @click="collapsed[g.key] = !collapsed[g.key]"
        >
          <ChevronRight :class="{ 'rotate-90': !collapsed[g.key] }" />
          {{ g.label }}
          <small>{{ g.items.length }}</small>
        </button>
        <template v-if="!collapsed[g.key]">
          <button
            v-for="item in g.items.slice(0, limit)"
            :key="item"
            class="line ui-pressable index-row"
            :aria-current="item === selected ? 'true' : undefined"
            @click="$emit('pick', item)"
          >
            <component :is="g.icon" />
            <span :title="item">{{ item }}</span>
          </button>
          <Button v-if="g.items.length > limit" variant="ghost" @click="limit += 50">
            {{ m.expand }}
          </Button>
        </template>
      </section>
    </div>
  </div>
</template>
