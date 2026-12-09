<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { ContextMenuItem, type ContextMenuItemProps } from 'radix-vue';
import { cn } from '@/lib/utils';

const props = defineProps<
  ContextMenuItemProps & {
    class?: HTMLAttributes['class'];
    inset?: boolean;
  }
>();
</script>

<template>
  <ContextMenuItem
    v-bind="props"
    :class="
      cn(
        'ui-pressable relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none transition-colors duration-150 motion-reduce:transition-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        inset && 'pl-8',
        props.class,
      )
    "
  >
    <slot />
  </ContextMenuItem>
</template>
