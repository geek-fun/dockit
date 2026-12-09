<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { SelectIcon, SelectTrigger, type SelectTriggerProps } from 'radix-vue';
import { ChevronDown } from '@lucide/vue';
import { cn } from '@/lib/utils';

const props = defineProps<
  SelectTriggerProps & {
    class?: HTMLAttributes['class'];
  }
>();
</script>

<template>
  <SelectTrigger
    v-bind="props"
    :class="
      cn(
        'group ui-pressable flex h-8 w-full items-center justify-between rounded-md border border-input bg-background px-3 py-1.5 text-sm transition-[border-color,background-color,color,box-shadow] duration-150 motion-reduce:transition-none placeholder:text-muted-foreground focus:outline-none focus:border-ring disabled:cursor-not-allowed disabled:opacity-50 [&>span]:line-clamp-1',
        props.class,
      )
    "
  >
    <slot />
    <SelectIcon as-child>
      <slot name="icon">
        <ChevronDown
          class="w-4 h-4 opacity-50 transition-transform duration-150 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
        />
      </slot>
    </SelectIcon>
  </SelectTrigger>
</template>
