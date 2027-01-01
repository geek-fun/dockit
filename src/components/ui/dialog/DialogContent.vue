<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import {
  type HTMLAttributes,
  computed,
  provide,
  ref,
  useId,
  nextTick,
  shallowRef,
  watch,
} from 'vue';
import { compactTouch, touchLayout } from '@/mobile/viewport';
import { taskHeader } from './taskPage';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogFooter,
} from '@/components/ui/alert-dialog';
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
import { X, ArrowLeft } from '@lucide/vue';
import { cn } from '@/lib/utils';

interface Props extends DialogContentProps {
  class?: HTMLAttributes['class'];
  showDefaultDescription?: boolean;
  showClose?: boolean;
  surface?: 'page' | 'sheet' | 'confirm';
  guardChanges?: boolean;
  busy?: boolean;
  dirty?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  class: undefined,
  dirty: undefined,
  surface: undefined,
  showDefaultDescription: true,
  showClose: true,
});

const emits = defineEmits<DialogContentEmits>();

const delegatedProps = computed(() => {
  const {
    class: _,
    showClose: __,
    showDefaultDescription: ___,
    surface: _surface,
    guardChanges: _guard,
    busy: _busy,
    dirty: _dirty,
    ...delegated
  } = props;
  return delegated;
});

const forwarded = useForwardPropsEmits(delegatedProps, emits);

const exitButton = shallowRef<{ $el: HTMLButtonElement }>();
const taskElement = computed(() =>
  isMobile && props.surface === 'page'
    ? exitButton.value?.$el.closest<HTMLElement>('[role=dialog]')
    : undefined,
);
const overflow = ref(false);
watch([taskElement, touchLayout], async ([el]) => {
  overflow.value = false;
  if (!el || compactTouch.value) return;
  await nextTick();
  if (el === taskElement.value && el.isConnected && !compactTouch.value)
    overflow.value = el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2;
});
const page = computed(() => props.surface === 'page' && (compactTouch.value || overflow.value));
const surface = computed(() =>
  page.value ? 'page' : compactTouch.value && props.surface === 'sheet' ? 'sheet' : undefined,
);
const id = 'task-' + useId();
const header = ref<HTMLElement>();
provide(
  taskHeader,
  computed(() => (page.value && header.value ? id : undefined)),
);
const touched = ref(false);
const protectedDraft = computed(
  () => props.dirty ?? (props.guardChanges && touched.value && isMobile),
);
let opener: HTMLElement | null = null;
const prompt = ref(false);
watch(exitButton, () => {
  touched.value = false;
  prompt.value = false;
});
const exit = () => exitButton.value?.$el.click();
const mark = (event: Event) => {
  if (!(event.target instanceof Element)) return;
  if (
    isMobile &&
    event.type === 'click' &&
    event.target.closest('[data-task-cancel], [data-dialog-header] > button.absolute') &&
    event.target.closest('[role=dialog]') === event.currentTarget
  ) {
    event.preventDefault();
    event.stopPropagation();
    leave();
    return;
  }
  if (!props.guardChanges) return;
  if (event.target.closest('[role=dialog]') !== event.currentTarget) return;
  if (
    event.type !== 'click' ||
    event.target.closest('[role=switch],[role=checkbox],[role=radio],[data-edit]')
  )
    touched.value = true;
};
const leave = () => {
  if (props.busy) return;
  if (protectedDraft.value) prompt.value = true;
  else exit();
};
defineExpose({ leave });
const outside = (event: Event) => {
  if (event.defaultPrevented) return;
  if (page.value || props.busy || protectedDraft.value) event.preventDefault();
};
const discard = async () => {
  prompt.value = false;
  await nextTick();
  if (!props.busy) exit();
};
const escape = (event: KeyboardEvent) => {
  if (isMobile && event.isComposing) {
    event.preventDefault();
    return;
  }
  if (event.defaultPrevented || (!page.value && !protectedDraft.value && !props.busy)) return;
  event.preventDefault();
  if (!event.isComposing) leave();
};
const restoreFocus = (event: Event) => {
  if (
    !isMobile ||
    event.defaultPrevented ||
    !opener ||
    opener === document.body ||
    !opener.isConnected
  )
    return;
  event.preventDefault();
  opener.focus({ preventScroll: true });
};
const focusDialog = (event: Event) => {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (isMobile && !event.defaultPrevented && event.target instanceof HTMLElement) {
    event.preventDefault();
    event.target.focus({ preventScroll: true });
  }
};
</script>

<template>
  <DialogPortal>
    <DialogOverlay
      :data-mobile-overlay="surface"
      class="dialog-motion fixed inset-0 z-50 bg-black/20 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:fade-in-0"
    />
    <DialogContent
      v-bind="forwarded"
      :class="
        cn(
          'dialog-motion fixed z-50 grid w-full max-w-lg gap-3 border border-border bg-background p-4 shadow-lg duration-200 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=closed]:zoom-out-95 motion-safe:data-[state=open]:zoom-in-95 motion-safe:data-[state=closed]:slide-out-to-left-1/2 motion-safe:data-[state=closed]:slide-out-to-top-[48%] motion-safe:data-[state=open]:slide-in-from-left-1/2 motion-safe:data-[state=open]:slide-in-from-top-[48%] rounded-lg',
          !surface && 'left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2',
          props.class,
        )
      "
      :data-mobile-surface="surface"
      :aria-busy="busy || undefined"
      @input.capture="mark"
      @change.capture="mark"
      @click.capture="mark"
      @escape-key-down="escape"
      @interact-outside="outside"
      @close-auto-focus="restoreFocus"
      @open-auto-focus="focusDialog"
    >
      <div v-if="page" ref="header" class="task-header">
        <button
          class="task-back ui-pressable"
          :disabled="busy"
          type="button"
          :aria-label="$t('workspace.back')"
          @click="leave"
        >
          <ArrowLeft class="size-5" />
        </button>
        <div :id="id + '-title'" class="task-title" />
        <div :id="id + '-action'" class="task-action" />
      </div>
      <slot />
      <DialogClose
        ref="exitButton"
        data-page-exit
        hidden
        type="button"
        tabindex="-1"
        aria-hidden="true"
      />
      <AlertDialog v-if="prompt" v-model:open="prompt">
        <AlertDialogContent class="max-w-sm">
          <AlertDialogTitle>{{ $t('workspace.leave') }}</AlertDialogTitle>
          <AlertDialogFooter class="flex-wrap">
            <AlertDialogCancel>{{ $t('workspace.stay') }}</AlertDialogCancel>
            <AlertDialogAction class="bg-destructive text-destructive-foreground" @click="discard">
              {{ $t('workspace.discard') }}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <!-- Visually hidden description for accessibility (radix-vue requirement) -->
      <DialogDescription v-if="showDefaultDescription" class="sr-only">
        Dialog content
      </DialogDescription>

      <button
        v-if="showClose && !page"
        type="button"
        :disabled="busy"
        class="dialog-close-button ui-pressable"
        @click="leave"
      >
        <X class="w-4 h-4" />
        <span class="sr-only">{{ $t('common.close') }}</span>
      </button>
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
