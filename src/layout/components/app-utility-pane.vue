<template>
  <aside
    id="app-utility-pane"
    class="app-utility-pane min-h-0 min-w-0 overflow-hidden"
    :class="{ 'app-utility-pane--open': open }"
    :aria-label="open ? title : undefined"
    :aria-hidden="!open"
    :inert="!open"
  >
    <div
      class="app-utility-pane-surface bg-background flex flex-col h-full relative overflow-hidden"
    >
      <SplitPaneHandle
        :value="modelValue"
        class="utility-resize-handle"
        axis="x"
        :label="resizeLabel"
        controls="app-utility-pane"
        :min="minWidth"
        :max="maxWidth"
        :step="24"
        unit="px"
        reverse
        @update:value="emit('update:modelValue', $event)"
        @dragging="emit('resizing', $event)"
      />
      <header
        class="app-utility-pane-header px-2 flex shrink-0 gap-1 h-10 items-center"
        :data-tauri-drag-region="isMobile ? undefined : ''"
      >
        <Transition name="pane-title" mode="out-in">
          <h2
            v-if="title"
            :key="title"
            class="text-body font-semibold pl-2 min-w-0 select-none truncate"
            :title="title"
            :data-tauri-drag-region="isMobile ? undefined : ''"
          >
            {{ title }}
          </h2>
        </Transition>
        <div class="flex-1 h-full min-w-2" :data-tauri-drag-region="isMobile ? undefined : ''" />
        <div id="app-pane-header-actions" class="flex shrink-0 gap-0.5 items-center" />
        <slot name="utilities" />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="text-muted-foreground shrink-0 h-8 w-8 hover:text-foreground"
          :aria-label="t('dialogOps.close')"
          :title="t('dialogOps.close')"
          @click="emit('close')"
        >
          <span class="i-carbon-close h-4 w-4" aria-hidden="true" />
        </Button>
      </header>
      <div class="flex-1 min-h-0 overflow-hidden">
        <slot />
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { useI18n } from 'vue-i18n';
import { Button } from '@/components/ui/button';
import { SplitPaneHandle } from '@/components/ui/split-pane';

defineProps<{
  open: boolean;
  title?: string;
  resizeLabel: string;
  modelValue: number;
  minWidth: number;
  maxWidth: number;
}>();

const emit = defineEmits<{
  'update:modelValue': [size: number];
  close: [];
  resizing: [active: boolean];
}>();

const { t } = useI18n();
</script>

<style scoped>
.app-utility-pane {
  grid-column: 3;
  border-radius: var(--radius);
}

.app-utility-pane-surface {
  width: var(--app-utility-pane-width);
  border: 1px solid var(--workspace-divider);
  border-radius: var(--radius);
  opacity: 0;
  transition: opacity var(--utility-pane-motion);
}

.app-utility-pane--open .app-utility-pane-surface {
  opacity: 1;
}

.app-utility-pane-header {
  border-bottom: 1px solid var(--workspace-divider);
}

.utility-resize-handle {
  position: absolute;
  inset-block: 0;
  left: 0;
  z-index: 30;
}

.utility-resize-handle :deep(.split-pane-grab::before) {
  opacity: 0;
}

.pane-title-enter-active {
  transition: opacity 130ms var(--motion-ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}

.pane-title-leave-active {
  transition: opacity 85ms ease-in;
}

.pane-title-enter-from,
.pane-title-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .pane-title-enter-active,
  .pane-title-leave-active {
    transition: none;
  }
}
</style>
