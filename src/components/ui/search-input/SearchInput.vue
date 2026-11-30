<script setup lang="ts">
import { ref } from 'vue';
import { useVModel } from '@vueuse/core';
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';
import Input from '../input/Input.vue';

const props = defineProps<{
  modelValue?: string | number;
  defaultValue?: string | number;
  placeholder?: string;
  disabled?: boolean;
  class?: HTMLAttributes['class'];
  inputClass?: HTMLAttributes['class'];
}>();

const emits = defineEmits<{
  (e: 'update:modelValue', payload: string | number): void;
}>();

defineOptions({ inheritAttrs: false });

const modelValue = useVModel(props, 'modelValue', emits, {
  passive: true,
  defaultValue: props.defaultValue,
});

const inputRef = ref<InstanceType<typeof Input> | null>(null);

const focus = () => {
  (inputRef.value?.$el as HTMLInputElement | undefined)?.focus();
};

defineExpose({ focus });
</script>

<template>
  <div :class="cn('relative', props.class)">
    <span
      aria-hidden="true"
      class="i-carbon-search pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
    />
    <Input
      ref="inputRef"
      v-model="modelValue"
      :placeholder="props.placeholder"
      :disabled="props.disabled"
      :class="cn('pl-8', props.inputClass)"
      v-bind="$attrs"
    />
  </div>
</template>
