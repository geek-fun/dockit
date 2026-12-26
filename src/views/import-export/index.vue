<template>
  <PaidGate feature="import_export" class="h-full w-full">
    <main class="import-export-container">
      <!-- Content Layout -->
      <div class="content-layout">
        <!-- Left: Steps Column -->
        <div class="steps-column">
          <!-- Segmented Control Switch (fixed) -->
          <div class="mode-switch-wrapper">
            <div class="segmented-control" role="radiogroup" :aria-label="$t('aside.importExport')">
              <label :class="['segment-label ui-pressable', { active: activeMode === 'import' }]">
                <span class="segment-text">{{ $t('importExport.import') }}</span>
                <input
                  v-model="activeMode"
                  class="sr-only"
                  name="mode"
                  type="radio"
                  value="import"
                />
              </label>
              <label :class="['segment-label ui-pressable', { active: activeMode === 'export' }]">
                <span class="segment-text">{{ $t('importExport.export') }}</span>
                <input
                  v-model="activeMode"
                  class="sr-only"
                  name="mode"
                  type="radio"
                  value="export"
                />
              </label>
            </div>
          </div>

          <!-- Steps Content (scrollable) -->
          <div class="steps-content">
            <!-- Export Steps -->
            <template v-if="activeMode === 'export'">
              <ExportSourceScope />
              <ExportSchemaStructure />
              <ExportTargetOutput />
            </template>

            <!-- Import Steps -->
            <template v-else>
              <ImportTargetOutput />
              <ImportSourceScope />
              <ImportSchemaStructure />
            </template>
          </div>
        </div>

        <!-- Right: Execution Panel -->
        <div class="execution-container">
          <ExportExecutionPanel v-if="activeMode === 'export'" />
          <ImportExecutionPanel v-else />
        </div>
      </div>
    </main>
  </PaidGate>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { useImportExportStore } from '../../store';
import { PaidGate } from '@/components/upgrade';
import ExportSourceScope from './components/export-source-scope.vue';
import ExportSchemaStructure from './components/export-schema-structure.vue';
import ExportTargetOutput from './components/export-target-output.vue';
import ExportExecutionPanel from './components/export-execution-panel.vue';
import ImportSourceScope from './components/import-source-scope.vue';
import ImportSchemaStructure from './components/import-schema-structure.vue';
import ImportTargetOutput from './components/import-target-output.vue';
import ImportExecutionPanel from './components/import-execution-panel.vue';

const route = useRoute();
const importExportStore = useImportExportStore();
const { activeMode } = storeToRefs(importExportStore);

watch(
  () => route.query.taskId,
  taskId => {
    if (taskId && typeof taskId === 'string') {
      importExportStore.openTask(taskId);
    }
  },
  { immediate: true },
);
</script>

<style scoped>
.import-export-container {
  container-type: inline-size;
  height: 100%;
  display: flex;
  flex-direction: column;
  background-color: hsl(var(--background));
}

.content-layout {
  display: flex;
  gap: 24px;
  flex: 1;
  min-height: 0;
  padding: 16px 24px;
  box-sizing: border-box;
}

.steps-column {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  min-width: 0;
}

.mode-switch-wrapper {
  display: flex;
  justify-content: flex-start;
  flex-shrink: 0;
}

.steps-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  padding-right: 8px;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.steps-content::-webkit-scrollbar {
  display: none;
}

.execution-container {
  width: 300px;
  flex-shrink: 0;
  overflow-y: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.execution-container::-webkit-scrollbar {
  display: none;
}

.segmented-control {
  display: flex;
  height: 29px;
  width: 220px;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background-color: hsl(var(--background));
  border: 1px solid hsl(var(--border));
  padding: 3px;
  gap: 3px;
}

.segment-label {
  display: flex;
  cursor: pointer;
  height: 100%;
  flex: 1;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  padding: 0 8px;
  font-size: var(--font-size-body);
  font-weight: 500;
  transition:
    background-color 150ms ease-out,
    color 150ms ease-out,
    box-shadow 150ms ease-out;
  color: hsl(var(--muted-foreground));
}

.segment-label:hover {
  color: hsl(var(--foreground));
}

.segment-label.active {
  background: hsl(var(--card));
  box-shadow:
    0 1px 3px 0 rgba(0, 0, 0, 0.1),
    0 1px 2px 0 rgba(0, 0, 0, 0.06);
  color: hsl(var(--primary));
  font-weight: 700;
}

.segment-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.segment-label:focus-within:has(:focus-visible) {
  outline: 2px solid hsl(var(--foreground));
  outline-offset: -2px;
}

@media (prefers-reduced-motion: reduce) {
  .segment-label {
    transition: none;
  }
}

@container (max-width: 750px) {
  .content-layout {
    flex-direction: column;
    overflow: auto;
    gap: 16px;
    padding: 12px;
  }
  .steps-column,
  .steps-content,
  .execution-container {
    flex: none;
    width: 100%;
    padding: 0;
    overflow: visible;
    min-width: 0;
  }
  .segment-label {
    min-height: 44px;
  }
}
</style>
