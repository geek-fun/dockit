<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { type HTMLAttributes, computed } from 'vue';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  type DialogContentEmits,
  type DialogContentProps,
  DialogOverlay,
  DialogPortal,
  useForwardPropsEmits,
} from 'radix-vue';
import { X } from '@lucide/vue';
import { cn } from '@/lib/utils';

interface Props extends DialogContentProps {
  class?: HTMLAttributes['class'];
  showDefaultDescription?: boolean;
  showClose?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  class: undefined,
  showDefaultDescription: true,
  showClose: true,
});

const emits = defineEmits<DialogContentEmits>();

const delegatedProps = computed(() => {
  const { class: _, showClose: __, showDefaultDescription: ___, ...delegated } = props;
  return delegated;
});

const forwarded = useForwardPropsEmits(delegatedProps, emits);

const focusDialog = (event: Event) => {
  if (isMobile && !event.defaultPrevented && event.target instanceof HTMLElement) {
    event.preventDefault();
    event.target.focus({ preventScroll: true });
  }
};
</script>

<template>
  <DialogPortal>
    <DialogOverlay
      class="dialog-motion fixed inset-0 z-50 bg-black/20 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:fade-in-0"
    />
    <DialogContent
      v-bind="forwarded"
      :class="
        cn(
          'dialog-motion fixed left-1/2 top-1/2 z-50 grid w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-3 border border-border bg-background p-4 shadow-lg duration-200 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=closed]:zoom-out-95 motion-safe:data-[state=open]:zoom-in-95 motion-safe:data-[state=closed]:slide-out-to-left-1/2 motion-safe:data-[state=closed]:slide-out-to-top-[48%] motion-safe:data-[state=open]:slide-in-from-left-1/2 motion-safe:data-[state=open]:slide-in-from-top-[48%] rounded-lg',
          props.class,
        )
      "
      @open-auto-focus="focusDialog"
    >
      <slot />

      <!-- Visually hidden description for accessibility (radix-vue requirement) -->
      <DialogDescription v-if="showDefaultDescription" class="sr-only">
        Dialog content
      </DialogDescription>

      <DialogClose v-if="showClose" class="dialog-close-button ui-pressable">
        <X class="w-4 h-4" />
        <span class="sr-only">Close</span>
      </DialogClose>
    </DialogContent>
  </DialogPortal>
</template>

<style scoped>
@media (prefers-reduced-motion: reduce) {
  .dialog-motion[data-state] {
    animation: none !important;
  }
}

.dialog-close-button {
  position: absolute;
  right: 1rem;
  top: 1rem;
  border-radius: 0.125rem;
  opacity: 0.7;
  transition: opacity 0.2s;
  background: transparent;
  border: none;
  padding: 0;
  color: inherit;
}

.dialog-close-button:hover {
  opacity: 1;
  background: transparent;
}

.dialog-close-button:focus {
  outline: none;
}

.dialog-close-button:focus-visible {
  outline: 1px solid hsl(var(--ring));
  outline-offset: 0;
}

.dialog-close-button:disabled {
  pointer-events: none;
}
</style>
