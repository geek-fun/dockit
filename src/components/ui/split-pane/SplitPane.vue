<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useElementSize } from '@vueuse/core';
import { cn } from '@/lib/utils';
import SplitPaneHandle from './SplitPaneHandle.vue';

type SplitPaneProps = {
  direction?: 'horizontal' | 'vertical';
  size?: number;
  editor?: boolean;
  running?: boolean;
  min?: number;
  max?: number;
  class?: string;
};

const props = withDefaults(defineProps<SplitPaneProps>(), {
  direction: 'horizontal',
  size: 0.5,
  min: 0.1,
  max: 0.9,
  class: undefined,
});

const emit = defineEmits<{
  'update:size': [value: number];
}>();

const containerRef = ref<HTMLElement>();
const primaryPaneId = useId();
const { width, height } = useElementSize(containerRef);
const switching = computed(
  () =>
    props.editor &&
    props.size > 0 &&
    props.size < 1 &&
    width.value > 0 &&
    (width.value < 480 || height.value < 320),
);
const showOutput = ref(false);
watch(
  [() => props.running, () => props.size < 1],
  ([running, hasResults], [wasRunning, hadResults]) => {
    if ((running && !wasRunning) || (hasResults && !hadResults)) showOutput.value = true;
  },
);
const primarySize = computed(() => (switching.value ? Number(!showOutput.value) : props.size));
const canChangeDirection = computed(
  () => !props.editor || (width.value >= 760 && !switching.value),
);
const isHorizontal = computed(() => props.direction === 'horizontal' && canChangeDirection.value);
const canResize = computed(
  () =>
    props.min < props.max &&
    (props.size > 0 || props.min === 0) &&
    (props.size < 1 || props.max === 1),
);

const getValuePerPixel = () => {
  const rect = containerRef.value?.getBoundingClientRect();
  const extent = (isHorizontal.value ? rect?.width : rect?.height) ?? 0;
  return extent > 0 ? 100 / extent : 0;
};
</script>

<template>
  <div
    ref="containerRef"
    :class="cn('flex h-full w-full', isHorizontal ? 'flex-row' : 'flex-col', props.class)"
  >
    <div v-if="switching" role="group" :aria-label="$t('workspace.results')" class="pane-selector">
      <button
        v-for="output in [false, true]"
        :key="String(output)"
        type="button"
        class="ui-pressable"
        :aria-pressed="showOutput === output"
        @click="showOutput = output"
      >
        {{ output ? $t('workspace.results') : $t('workspace.editor') }}
      </button>
    </div>
    <div
      :id="primaryPaneId"
      :style="{ flexBasis: 0, flexGrow: primarySize }"
      :class="cn('relative min-h-0 min-w-0 overflow-auto', isHorizontal ? 'h-full' : 'w-full')"
      :inert="primarySize <= 0"
    >
      <slot name="1" />
    </div>
    <SplitPaneHandle
      v-if="canResize && !switching"
      :axis="isHorizontal ? 'x' : 'y'"
      :label="$t('dialogOps.resizeEditorPane')"
      :controls="primaryPaneId"
      :value="size * 100"
      :min="min * 100"
      :max="max * 100"
      :step="5"
      :value-per-pixel="getValuePerPixel"
      unit="%"
      @update:value="emit('update:size', $event / 100)"
    />
    <div
      :style="{ flexBasis: 0, flexGrow: 1 - primarySize }"
      :class="cn('relative min-h-0 min-w-0 overflow-auto', isHorizontal ? 'h-full' : 'w-full')"
      :inert="primarySize >= 1"
    >
      <slot name="2" :can-change-direction="canChangeDirection" />
    </div>
  </div>
</template>

<style scoped>
.pane-selector {
  display: flex;
  flex: none;
  gap: 4px;
  border-bottom: 1px solid hsl(var(--border));
  padding: 0 8px;
  background: hsl(var(--muted) / 0.45);
}
.pane-selector button {
  flex: 1;
  min-height: 32px;
  color: hsl(var(--muted-foreground));
  font-size: var(--font-size-dense);
  font-weight: 500;
  border-bottom: 2px solid transparent;
}
.pane-selector [aria-pressed='true'] {
  color: hsl(var(--foreground));
  border-color: hsl(var(--primary));
}
:global(.touch-app .pane-selector button) {
  min-height: 44px;
}
</style>
