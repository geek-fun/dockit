<template>
  <div
    role="button"
    tabindex="0"
    class="session-row"
    :class="{
      'session-row--active': active,
      'session-row--archived': archived,
      'session-row--menu-open': menuOpen,
      'session-row--renaming': renaming,
    }"
    @click="!renaming && emit('select')"
    @keydown.enter.self="!renaming && emit('select')"
    @keydown.space.self.prevent="!renaming && emit('select')"
  >
    <span
      v-if="pinned && !renaming"
      aria-hidden="true"
      class="i-lucide-pin h-3 w-3 shrink-0 text-muted-foreground"
    />

    <template v-if="renaming">
      <Input
        ref="renameInputRef"
        v-model="draft"
        class="h-6 flex-1 min-w-0 px-1.5 py-0 text-body"
        :maxlength="120"
        :placeholder="$t('dataStudio.history.renamePlaceholder')"
        :aria-label="$t('dataStudio.history.rename')"
        @click.stop
        @keydown.stop
        @keydown.enter="onRenameEnter"
        @keydown.escape.prevent="abortRename"
        @blur="submitRename"
      />
    </template>

    <template v-else>
      <span class="session-name" :title="displayTitle" @dblclick.stop="emit('start-rename')">
        {{ displayTitle }}
      </span>

      <div class="session-right">
        <span class="session-time" :title="timeTooltip">
          {{ timeText }}
        </span>

        <DropdownMenu v-model:open="menuOpen">
          <DropdownMenuTrigger as-child>
            <Button
              variant="ghost"
              size="icon-xs"
              class="session-menu-trigger"
              :aria-label="$t('dataStudio.history.moreActions')"
              @click.stop
              @keydown.stop
            >
              <span aria-hidden="true" class="i-lucide-ellipsis h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            class="w-40"
            @click.stop
            @close-auto-focus="handleMenuCloseAutoFocus"
          >
            <template v-if="!archived">
              <DropdownMenuItem class="gap-2 text-body" @select="emit('pin')">
                <span
                  aria-hidden="true"
                  class="h-3.5 w-3.5 shrink-0"
                  :class="pinned ? 'i-lucide-pin-off' : 'i-lucide-pin'"
                />
                <span>
                  {{ pinned ? $t('dataStudio.history.unpin') : $t('dataStudio.history.pin') }}
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem class="gap-2 text-body" @select="handleStartRename">
                <span aria-hidden="true" class="i-lucide-pencil h-3.5 w-3.5 shrink-0" />
                <span>{{ $t('dataStudio.history.rename') }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem class="gap-2 text-body" @select="emit('archive')">
                <span aria-hidden="true" class="i-lucide-archive h-3.5 w-3.5 shrink-0" />
                <span>{{ $t('dataStudio.history.archive') }}</span>
              </DropdownMenuItem>
            </template>

            <template v-else>
              <DropdownMenuItem class="gap-2 text-body" @select="emit('unarchive')">
                <span aria-hidden="true" class="i-lucide-archive-arrow-up h-3.5 w-3.5 shrink-0" />
                <span>{{ $t('dataStudio.history.unarchive') }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem class="gap-2 text-body" @select="handleStartRename">
                <span aria-hidden="true" class="i-lucide-pencil h-3.5 w-3.5 shrink-0" />
                <span>{{ $t('dataStudio.history.rename') }}</span>
              </DropdownMenuItem>
            </template>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              class="gap-2 text-body text-destructive focus:text-destructive"
              @select="handleDelete"
            >
              <span aria-hidden="true" class="i-lucide-trash h-3.5 w-3.5 shrink-0" />
              <span>{{ $t('dataStudio.history.delete') }}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import type { AgentSession } from '@/store/dataStudioStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const props = defineProps<{
  session: AgentSession;
  displayTitle: string;
  timeText: string;
  timeTooltip: string;
  active: boolean;
  pinned?: boolean;
  archived?: boolean;
  renaming: boolean;
}>();

const emit = defineEmits<{
  select: [];
  pin: [];
  archive: [];
  unarchive: [];
  'start-rename': [];
  'commit-rename': [value: string];
  'cancel-rename': [];
  delete: [];
}>();

const menuOpen = ref(false);
const draft = ref('');
const renameSubmitted = ref(false);
const renameInputRef = ref<{ $el?: unknown } | HTMLInputElement | null>(null);

const focusRenameInput = () => {
  const candidate = renameInputRef.value;
  const el =
    candidate instanceof HTMLInputElement
      ? candidate
      : candidate && '$el' in candidate && candidate.$el instanceof HTMLInputElement
        ? candidate.$el
        : null;
  el?.focus();
  el?.select();
};

watch(
  () => props.renaming,
  isRenaming => {
    menuOpen.value = false;
    if (!isRenaming) return;
    draft.value = props.session.title_customized ? props.session.title : props.displayTitle;
    renameSubmitted.value = false;
    void nextTick(() => {
      requestAnimationFrame(() => focusRenameInput());
    });
  },
);

const handleStartRename = () => {
  menuOpen.value = false;
  emit('start-rename');
};

const handleDelete = () => {
  menuOpen.value = false;
  emit('delete');
};

const handleMenuCloseAutoFocus = (event: Event) => {
  if (props.renaming) {
    event.preventDefault();
    requestAnimationFrame(() => focusRenameInput());
  }
};

const onRenameEnter = (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  submitRename();
};

const submitRename = () => {
  if (renameSubmitted.value) return;
  renameSubmitted.value = true;
  emit('commit-rename', draft.value);
};

const abortRename = () => {
  if (renameSubmitted.value) return;
  renameSubmitted.value = true;
  emit('cancel-rename');
};
</script>

<style scoped>
.session-row {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  text-align: left;
  outline: none;
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    opacity 150ms ease,
    transform 110ms cubic-bezier(0.22, 1, 0.36, 1);
}

.session-row:hover {
  background: var(--list-hover-bg);
}

.session-row:active:not(.session-row--renaming) {
  transform: scale(0.985);
}

.session-row:focus-visible {
  border-color: hsl(var(--ring));
}

.session-row--active {
  background: var(--list-active-bg);
}

.session-row--active:hover {
  background: var(--list-active-hover-bg);
}

.session-row--archived {
  opacity: 0.78;
}

.session-row--archived:hover,
.session-row--archived.session-row--active,
.session-row--archived.session-row--menu-open {
  opacity: 1;
}

.session-row--renaming {
  padding-top: 3px;
  padding-bottom: 3px;
  cursor: default;
  animation: rename-in 140ms cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes rename-in {
  from {
    opacity: 0.65;
    transform: scale(0.99);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.session-name {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-body);
  font-weight: 400;
  line-height: 1.4;
  color: hsl(var(--foreground) / 0.72);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 140ms ease;
}

.session-row:hover .session-name {
  color: hsl(var(--foreground));
}

.session-row--active .session-name {
  font-weight: 500;
  color: hsl(var(--foreground));
}

.session-row--active .session-time {
  color: hsl(var(--foreground) / 0.65);
}

.session-right {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-shrink: 0;
  min-width: 24px;
}

.session-time {
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  color: hsl(var(--muted-foreground));
  white-space: nowrap;
  transition:
    opacity 130ms ease,
    transform 130ms cubic-bezier(0.16, 1, 0.3, 1);
}

.session-menu-trigger {
  position: absolute;
  right: 0;
  opacity: 0;
  transform: scale(0.9);
  color: hsl(var(--muted-foreground));
  transition:
    opacity 130ms ease,
    transform 150ms cubic-bezier(0.16, 1, 0.3, 1),
    background-color 130ms ease,
    color 130ms ease;
}

.session-row:hover .session-time,
.session-row:focus-within .session-time,
.session-row--menu-open .session-time {
  opacity: 0;
  transform: translateX(-2px);
  pointer-events: none;
}

.session-row:hover .session-menu-trigger,
.session-row:focus-within .session-menu-trigger,
.session-row--menu-open .session-menu-trigger {
  opacity: 1;
  transform: scale(1);
}

@media (prefers-reduced-motion: reduce) {
  .session-row,
  .session-time,
  .session-menu-trigger {
    transition-duration: 0.01ms !important;
  }

  .session-row--renaming {
    animation-duration: 0.01ms !important;
  }
}
</style>
