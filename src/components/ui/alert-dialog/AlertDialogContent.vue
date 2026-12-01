<script setup lang="ts">
import { type HTMLAttributes, computed } from 'vue';
import {
  AlertDialogContent,
  AlertDialogDescription,
  type AlertDialogContentEmits,
  type AlertDialogContentProps,
  AlertDialogOverlay,
  AlertDialogPortal,
  useForwardPropsEmits,
} from 'radix-vue';
import { cn } from '@/lib/utils';

interface Props extends AlertDialogContentProps {
  class?: HTMLAttributes['class'];
  showDefaultDescription?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  class: undefined,
  showDefaultDescription: true,
});

const emits = defineEmits<AlertDialogContentEmits>();

const delegatedProps = computed(() => {
  const { class: _, showDefaultDescription: __, ...delegated } = props;
  return delegated;
});

const forwarded = useForwardPropsEmits(delegatedProps, emits);
</script>

<template>
  <AlertDialogPortal>
    <AlertDialogOverlay
      class="dialog-motion fixed inset-0 z-50 bg-black/20 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
    />
    <AlertDialogContent
      v-bind="forwarded"
      :class="
        cn(
          'dialog-motion fixed left-1/2 top-1/2 z-50 grid w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-3 border border-border bg-background p-4 shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] rounded-lg',
          props.class,
        )
      "
    >
      <slot />

      <!-- Visually hidden description for accessibility (radix-vue requirement) -->
      <AlertDialogDescription v-if="showDefaultDescription" class="sr-only">
        Alert dialog content
      </AlertDialogDescription>
    </AlertDialogContent>
  </AlertDialogPortal>
</template>

<style scoped>
@media (prefers-reduced-motion: reduce) {
  .dialog-motion[data-state] {
    animation: none !important;
  }
}
</style>
