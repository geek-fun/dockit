<template>
  <section class="min-h-0 overflow-auto p-4">
    <div class="flex items-center gap-3 mb-3">
      <h2 class="text-sm font-medium">{{ $t('manage.indices') }} · {{ resources.length }}</h2>
      <SearchInput
        v-model="store.indexFilter"
        class="max-w-xs ml-auto"
        :placeholder="$t('manage.actions.filterIndices')"
      />
    </div>
    <p
      v-for="warning in connection.discoveryWarnings"
      :key="warning"
      role="status"
      class="text-xs text-muted-foreground break-words mb-2"
    >
      {{ warning }}
    </p>
    <div
      v-for="resource in resources"
      :key="resource.index"
      class="flex items-center gap-3 border-b py-2"
    >
      <span class="text-xs text-muted-foreground w-24 shrink-0">
        {{ $t(resource.alias ? 'manage.columns.aliases' : 'manage.columns.index') }}
      </span>
      <span class="font-mono text-sm flex-1 break-all">{{ resource.index }}</span>
      <Button variant="outline" @click="open(resource.index, 'browse')">
        {{ $t('manage.index.actions.viewDocs') }}
      </Button>
      <Button variant="outline" @click="open(resource.index, 'query')">
        {{ $t('manage.index.actions.openQuery') }}
      </Button>
    </div>
    <Empty
      v-if="!resources.length && !store.refreshLoading"
      :description="$t('connection.awsNone')"
    />
  </section>
</template>
<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { useClusterManageStore, useTabStore, type SearchConnection } from '@/store';
import { SearchInput } from '@/components/ui/search-input';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/empty';
import { useMessageService } from '@/composables';
import { esSampleQueries } from '@/common/monaco';
const props = defineProps<{ connection: SearchConnection }>();
const store = useClusterManageStore();
const tabs = useTabStore();
const router = useRouter();
const message = useMessageService();
const resources = computed(
  () =>
    props.connection.indices?.filter(
      r =>
        (store.includeSystemIndices ||
          !r.index.startsWith('.') ||
          r.index === props.connection.targetIndex) &&
        r.index.toLowerCase().includes(store.indexFilter.toLowerCase()),
    ) ?? [],
);
const open = async (index: string, view: 'browse' | 'query') => {
  const selected = props.connection;
  try {
    await tabs.establishPanel({
      ...selected,
      activeIndex: selected.indices.find(i => i.index === index),
    });
    if (tabs.activePanel.connection?.id !== selected.id) return;
    if (view === 'query')
      tabs.activePanel.content = esSampleQueries.search.replaceAll('{index}', index);
    await router.push({ path: '/connect', query: { index, view } });
  } catch (error) {
    message.error(String(error));
  }
};
</script>
