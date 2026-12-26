<script setup lang="ts">
import { Button } from '@/components/ui/button';
import type { EsEditorMode } from '@/common';
defineProps<{ esEditorMode: EsEditorMode }>();
const emit = defineEmits<{ change: [EsEditorMode] }>();
</script>
<template>
  <div class="search-mode">
    <Button
      type="button"
      :variant="esEditorMode === 'ES_EDITOR_QUERY' ? 'default' : 'ghost'"
      size="sm"
      class="search-mode-first"
      :aria-pressed="esEditorMode === 'ES_EDITOR_QUERY'"
      @click="emit('change', 'ES_EDITOR_QUERY')"
    >
      <span class="i-carbon-code mr-1 h-4 w-4" />
      {{ $t('editor.es.query') }}
    </Button>
    <Button
      type="button"
      :variant="esEditorMode === 'ES_EDITOR_BROWSE' ? 'default' : 'ghost'"
      size="sm"
      class="search-mode-last"
      :aria-pressed="esEditorMode === 'ES_EDITOR_BROWSE'"
      @click="emit('change', 'ES_EDITOR_BROWSE')"
    >
      <span class="i-carbon-table mr-1 h-4 w-4" />
      {{ $t('editor.es.browse') }}
    </Button>
  </div>
</template>
<style scoped>
.search-mode {
  display: flex;
  gap: 0;
  margin-left: 10px;
}
.search-mode-first {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}
.search-mode-last {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}
</style>
