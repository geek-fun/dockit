<script setup lang="ts">
import { type HTMLAttributes, inject } from 'vue';
import { taskHeader } from './taskPage';
defineOptions({ inheritAttrs: false });
const host = inject(taskHeader, undefined);
import { DialogTitle, type DialogTitleProps } from 'radix-vue';
import { cn } from '@/lib/utils';

const props = defineProps<
  DialogTitleProps & {
    class?: HTMLAttributes['class'];
  }
>();
</script>

<template>
  <Teleport :disabled="!host" :to="host ? '#' + host + '-title' : 'body'">
    <DialogTitle
      v-bind="$attrs"
      :class="cn('text-base font-semibold leading-none tracking-tight', props.class)"
    >
      <slot />
    </DialogTitle>
  </Teleport>
</template>
