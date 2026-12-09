<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { TabsTrigger, type TabsTriggerProps } from 'radix-vue';
import { cn } from '@/lib/utils';

const props = defineProps<
  TabsTriggerProps & {
    class?: HTMLAttributes['class'];
  }
>();
</script>

<template>
  <TabsTrigger
    v-bind="props"
    :class="
      cn(
        'ui-pressable inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium transition-[background-color,color,box-shadow] duration-150 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-foreground focus-visible:outline-offset-[-2px] disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm',
        props.class,
      )
    "
  >
    <slot />
  </TabsTrigger>
</template>
