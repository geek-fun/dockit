<script setup lang="ts">
import { ref, watch, nextTick, type Component } from 'vue';
import { X } from '@lucide/vue';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import { getDbIcon } from '.';
const props = defineProps<{
  panels: { id: number; name: string; type?: string }[];
  active: number;
  busy?: number[];
  homeIcon?: Component;
}>();
const emit = defineEmits<{ close: [number] }>();
const strip = ref<InstanceType<typeof TabsList>>();
watch([() => props.active, () => props.panels.length], async () => {
  await nextTick();
  const list = strip.value?.$el as HTMLElement | undefined;
  const target = list?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.parentElement;
  if (list && target) {
    const home = list.querySelector<HTMLElement>('.tab-home');
    if (target === home) return;
    const { left, right } = target.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    const start = bounds.left + (home?.offsetWidth ?? 0);
    list.scrollLeft += Math.min(left - start, 0) + Math.max(right - bounds.right, 0);
  }
});
</script>
<template>
  <TabsList ref="strip" class="tabs-list">
    <div
      v-for="(panel, index) in panels"
      :key="panel.id"
      class="tab-trigger-wrapper"
      :class="{ 'tab-home': index === 0 && homeIcon }"
    >
      <TabsTrigger
        :value="String(panel.id)"
        :class="['tab-trigger', { 'tab-trigger-closable': index > 0 }]"
        :aria-label="index === 0 && homeIcon ? panel.name : undefined"
        :title="panel.name"
      >
        <component :is="homeIcon" v-if="index === 0 && homeIcon" aria-hidden="true" />
        <template v-else>
          <component :is="getDbIcon(panel.type)" v-if="panel.type" class="tab-trigger-icon" />
          <span class="tab-trigger-label">{{ panel.name }}</span>
        </template>
      </TabsTrigger>
      <button
        v-if="index > 0"
        class="tab-close-btn ui-pressable"
        :disabled="busy?.includes(panel.id)"
        type="button"
        :aria-label="$t('common.close') + ' ' + panel.name"
        @click.stop="emit('close', panel.id)"
      >
        <X class="w-3 h-3" />
      </button>
    </div>
  </TabsList>
</template>
<style scoped>
.tabs-list {
  overflow-x: auto;
  overscroll-behavior-x: contain;
  flex-shrink: 0;
  width: 100%;
  justify-content: flex-start;
  background-color: hsl(var(--muted));
  border-radius: 0;
  height: auto;
  padding: 0;
  border-bottom: 1px solid hsl(var(--border));
  --tabs-indicator-bg: hsl(var(--card));
  --tabs-indicator-radius: 0px;
  --tabs-indicator-shadow: none;
}

.tab-trigger-wrapper {
  flex: none;
  display: flex;
  align-items: center;
  position: relative;
}

.tab-trigger {
  border-radius: 0;
  padding: 6px 16px 6px 10px;
  font-size: var(--font-size-body);
  max-width: 280px;
  min-width: 0;
  overflow: hidden;
}

/* Reserve room for the absolutely positioned close button (right: 4px, 20px wide). */
.tab-trigger-closable {
  padding-right: 28px;
}

.tab-trigger-icon {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  margin-right: 4px;
  object-fit: contain;
}

/* Shrinks instead of sliding under the close button; keeps short titles centred. */
.tab-trigger-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-trigger[data-state='active'] {
  background-color: hsl(var(--card));
}

.tab-close-btn {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  background: none;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: var(--font-size-form);
  line-height: 1;
  padding: 2px 4px;
  color: inherit;
  opacity: 0.6;
  transition: opacity 150ms ease-out;
}

.tab-close-btn:hover {
  opacity: 1;
}

.tab-close-btn:focus-visible {
  outline: 1px solid hsl(var(--ring));
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .tab-close-btn {
    transition: none;
  }
}
</style>
