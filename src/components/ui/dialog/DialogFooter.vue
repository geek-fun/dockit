<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

const props = defineProps<{
  class?: HTMLAttributes['class'];
}>();
</script>

<template>
  <div data-dialog-footer :class="cn('flex flex-row justify-end gap-x-2', props.class)">
    <slot />
  </div>
</template>
