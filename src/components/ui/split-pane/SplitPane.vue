<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { cn } from '@/lib/utils';
import SplitPaneHandle from './SplitPaneHandle.vue';

type SplitPaneProps = {
  direction?: 'horizontal' | 'vertical';
  size?: number;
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
const isHorizontal = computed(() => props.direction === 'horizontal');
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
    <div
      :id="primaryPaneId"
      :style="{ flexBasis: 0, flexGrow: size }"
      :class="cn('relative min-h-0 min-w-0 overflow-auto', isHorizontal ? 'h-full' : 'w-full')"
      :inert="size <= 0"
    >
      <slot name="1" />
    </div>
    <SplitPaneHandle
      v-if="canResize"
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
      :style="{ flexBasis: 0, flexGrow: 1 - size }"
      :class="cn('relative min-h-0 min-w-0 overflow-auto', isHorizontal ? 'h-full' : 'w-full')"
      :inert="size >= 1"
    >
      <slot name="2" />
    </div>
  </div>
</template>
