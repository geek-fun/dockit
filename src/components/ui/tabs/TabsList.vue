<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { computed, ref } from 'vue';
import { TabsList, type TabsListProps } from 'radix-vue';
import { useLiquidIndicator } from '@/composables/indicator';
import { cn } from '@/lib/utils';

const props = defineProps<
  TabsListProps & {
    class?: HTMLAttributes['class'];
  }
>();

const delegatedProps = computed(() => {
  const { class: _, ...delegated } = props;
  return delegated;
});

const listComponentRef = ref<{ $el?: HTMLElement } | HTMLElement | null>(null);
const listElement = computed<HTMLElement | null>(() => {
  const raw = listComponentRef.value;
  if (!raw) return null;
  if (raw instanceof HTMLElement) return raw;
  return raw.$el instanceof HTMLElement ? raw.$el : null;
});

const { visible, isMoving, indicatorStyle } = useLiquidIndicator({
  containerRef: listElement,
  getActiveElement: () =>
    listElement.value?.querySelector<HTMLElement>('[role="tab"][data-state="active"]') ?? null,
  observeMutations: true,
  copyBorderRadius: true,
});
</script>

<template>
  <TabsList
    ref="listComponentRef"
    v-bind="delegatedProps"
    :data-liquid-ready="visible ? 'true' : undefined"
    :class="
      cn(
        'tabs-liquid-list inline-flex h-10 items-center justify-center rounded-md bg-muted p-1 text-muted-foreground',
        props.class,
      )
    "
  >
    <span
      v-show="visible"
      aria-hidden="true"
      class="tabs-liquid-pill pointer-events-none left-0 top-0 absolute z-0"
      :class="{ 'tabs-liquid-pill--moving': isMoving }"
      :style="indicatorStyle"
    />
    <slot />
  </TabsList>
</template>

<style scoped>
.tabs-liquid-list {
  position: relative;
  isolation: isolate;
}

.tabs-liquid-list[data-liquid-ready='true'] > :deep(:not(.tabs-liquid-pill)) {
  position: relative;
  z-index: 1;
}

.tabs-liquid-list[data-liquid-ready='true'] :deep([role='tab'][data-state='active']) {
  background-color: transparent;
  box-shadow: none;
}

.tabs-liquid-pill {
  border-radius: var(--tabs-indicator-radius, calc(var(--radius) - 4px));
  background-color: var(--tabs-indicator-bg, var(--tabs-pill-bg, hsl(var(--background))));
  box-shadow: var(--tabs-indicator-shadow, var(--tabs-pill-shadow, 0 1px 2px 0 rgb(0 0 0 / 0.05)));
  transform-origin: center center;
  transition: box-shadow 180ms ease-out;
}

.tabs-liquid-pill--moving {
  will-change: transform, width, height;
  box-shadow: var(--tabs-indicator-moving-shadow, var(--liquid-sheen));
}

@media (prefers-reduced-motion: reduce) {
  .tabs-liquid-pill {
    transition: none;
  }
}
</style>
