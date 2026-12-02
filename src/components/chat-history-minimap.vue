<template>
  <div ref="rootRef" class="chat-minimap" @mouseleave="scheduleClose" @focusout="handleFocusOut">
    <nav ref="railRef" class="minimap-rail" :aria-label="t('dataStudio.history.quickView')">
      <button
        v-for="turn in turns"
        :key="turn.id"
        type="button"
        class="minimap-tick-btn"
        :class="{
          'is-active': turn.turnIndex === activeTurnIndex,
          'is-focused': turn.turnIndex === previewIndex,
          'is-bookmarked': bookmarkedSet.has(turn.id),
        }"
        :data-turn-index="turn.turnIndex"
        :aria-label="tickAriaLabel(turn)"
        :aria-current="turn.turnIndex === activeTurnIndex ? 'location' : undefined"
        @mouseenter="openPreview(turn.turnIndex, $event)"
        @focus="openPreview(turn.turnIndex, $event)"
        @click="handleJump(turn)"
        @keydown="handleTickKeydown($event, turn.turnIndex)"
      >
        <span
          aria-hidden="true"
          class="minimap-tick-bar"
          :style="{ width: `${tickWidth(turn.turnIndex, turn.id)}px` }"
        />
      </button>
    </nav>

    <Transition name="minimap-card">
      <div
        v-if="previewTurn"
        ref="popoverRef"
        class="minimap-popover"
        :style="{ top: `${popoverTop}px` }"
        role="region"
        :aria-label="t('dataStudio.history.quickViewPreview')"
        @mouseenter="cancelClose"
        @mouseleave="scheduleClose"
        @focusin="cancelClose"
        @keydown.escape="closePreview"
      >
        <div class="minimap-popover-header">
          <button type="button" class="minimap-popover-jump" @click="handleJump(previewTurn)">
            <span class="minimap-popover-prompt">{{ previewTurn.prompt }}</span>
          </button>
          <button
            type="button"
            class="minimap-bookmark-btn"
            :class="{ 'is-bookmarked': bookmarkedSet.has(previewTurn.id) }"
            :aria-label="
              bookmarkedSet.has(previewTurn.id)
                ? t('dataStudio.history.removeBookmark')
                : t('dataStudio.history.bookmarkTurn')
            "
            :aria-pressed="bookmarkedSet.has(previewTurn.id)"
            @click.stop="emit('toggleBookmark', previewTurn.id)"
          >
            <span
              aria-hidden="true"
              class="h-3.5 w-3.5"
              :class="
                bookmarkedSet.has(previewTurn.id) ? 'i-carbon-bookmark-filled' : 'i-carbon-bookmark'
              "
            />
          </button>
        </div>
        <button
          v-if="previewTurn.replyPreview"
          type="button"
          class="minimap-popover-reply"
          @click="handleJump(previewTurn)"
        >
          <span class="minimap-popover-reply-text">{{ previewTurn.replyPreview }}</span>
        </button>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { clampPopoverTop, computeTickWidthPx, type ChatTurnItem } from '@/common';

const props = defineProps<{
  turns: ChatTurnItem[];
  activeTurnIndex: number;
  bookmarkedIds: string[];
}>();

const emit = defineEmits<{
  jump: [turn: ChatTurnItem];
  toggleBookmark: [turnId: string];
}>();

const { t } = useI18n();

const rootRef = ref<HTMLElement | null>(null);
const railRef = ref<HTMLElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);
const previewIndex = ref<number | null>(null);
const anchorCenterY = ref(0);
const popoverHeight = ref(92);

let closeTimer: ReturnType<typeof setTimeout> | undefined;

const bookmarkedSet = computed(() => new Set(props.bookmarkedIds));
const previewTurn = computed(() =>
  previewIndex.value !== null ? (props.turns[previewIndex.value] ?? null) : null,
);

const popoverTop = computed(() => {
  const containerHeight = rootRef.value?.clientHeight ?? 400;
  return clampPopoverTop(anchorCenterY.value, popoverHeight.value, containerHeight, 12);
});

const cancelClose = () => {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = undefined;
  }
};

const closePreview = () => {
  cancelClose();
  previewIndex.value = null;
};

const scheduleClose = () => {
  cancelClose();
  closeTimer = setTimeout(() => {
    closeTimer = undefined;
    previewIndex.value = null;
  }, 140);
};

const updateAnchorFromElement = (element: HTMLElement | null) => {
  if (!element || !rootRef.value) return;
  const tickRect = element.getBoundingClientRect();
  const rootRect = rootRef.value.getBoundingClientRect();
  anchorCenterY.value = tickRect.top - rootRect.top + tickRect.height / 2;
};

const syncPopoverHeight = async () => {
  await nextTick();
  if (popoverRef.value) popoverHeight.value = popoverRef.value.offsetHeight || 108;
};

const openPreview = (turnIndex: number, event: Event) => {
  cancelClose();
  previewIndex.value = turnIndex;
  updateAnchorFromElement(event.currentTarget as HTMLElement | null);
  void syncPopoverHeight();
};

const handleFocusOut = (event: FocusEvent) => {
  const nextTarget = event.relatedTarget as Node | null;
  if (nextTarget && rootRef.value?.contains(nextTarget)) return;
  scheduleClose();
};

const focusTickAt = (targetIndex: number) => {
  const clamped = Math.min(Math.max(targetIndex, 0), props.turns.length - 1);
  const button = railRef.value?.querySelector<HTMLButtonElement>(
    `button[data-turn-index="${clamped}"]`,
  );
  if (button) {
    button.focus();
    updateAnchorFromElement(button);
  }
};

const handleTickKeydown = (event: KeyboardEvent, index: number) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    focusTickAt(index + 1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    focusTickAt(index - 1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    focusTickAt(0);
  } else if (event.key === 'End') {
    event.preventDefault();
    focusTickAt(props.turns.length - 1);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closePreview();
  }
};

const handleJump = (turn: ChatTurnItem) => {
  emit('jump', turn);
};

const tickWidth = (index: number, turnId: string) =>
  computeTickWidthPx(
    index,
    previewIndex.value,
    props.activeTurnIndex,
    bookmarkedSet.value.has(turnId),
  );

const tickAriaLabel = (turn: ChatTurnItem) =>
  `${turn.turnIndex + 1}. ${turn.prompt || t('dataStudio.history.quickViewPreview')}`;

watch(
  () => props.turns.length,
  length => {
    if (previewIndex.value !== null && previewIndex.value >= length) closePreview();
  },
);

onBeforeUnmount(() => {
  cancelClose();
});
</script>

<style scoped>
.chat-minimap {
  position: absolute;
  left: 12px;
  top: 0;
  bottom: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  pointer-events: none;
}

.minimap-rail {
  display: flex;
  flex-direction: column;
  padding: 6px 0;
  max-height: calc(100% - 28px);
  overflow-y: auto;
  scrollbar-width: none;
  pointer-events: auto;
}

.minimap-rail::-webkit-scrollbar {
  display: none;
}

.minimap-tick-btn {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  width: 32px;
  height: 12px;
  padding: 0 2px;
  border: none;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  flex-shrink: 0;
}

.minimap-tick-btn:focus-visible {
  outline: 1px solid hsl(var(--ring));
  outline-offset: 1px;
}

.minimap-tick-bar {
  display: block;
  height: 2px;
  border-radius: 9999px;
  background: hsl(var(--muted-foreground) / 0.34);
  transition:
    width 140ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 140ms ease;
}

.minimap-tick-btn.is-bookmarked .minimap-tick-bar {
  background: hsl(var(--primary) / 0.72);
}

.minimap-tick-btn.is-active .minimap-tick-bar {
  background: hsl(var(--foreground) / 0.78);
}

.minimap-tick-btn.is-focused .minimap-tick-bar {
  background: hsl(var(--foreground));
}

.minimap-tick-btn.is-focused.is-bookmarked .minimap-tick-bar {
  background: hsl(var(--primary));
}

.minimap-popover {
  position: absolute;
  left: 42px;
  width: min(304px, calc(100cqi - 76px));
  padding: 11px 13px;
  border-radius: 14px;
  border: 1px solid hsl(var(--border));
  background: hsl(var(--popover));
  color: hsl(var(--popover-foreground));
  box-shadow:
    0 2px 6px hsl(0 0% 0% / 0.06),
    0 12px 28px -8px hsl(0 0% 0% / 0.14);
  pointer-events: auto;
  transition: top 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

/* Invisible hover bridge across the 10px gap between rail and preview card */
.minimap-popover::before {
  content: '';
  position: absolute;
  left: -14px;
  top: 0;
  bottom: 0;
  width: 14px;
}

.minimap-popover-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.minimap-popover-jump {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  border-radius: 4px;
}

.minimap-popover-jump:focus-visible {
  outline: 1px solid hsl(var(--ring));
  outline-offset: 2px;
}

.minimap-popover-prompt {
  display: block;
  font-size: var(--font-size-body);
  font-weight: 500;
  line-height: 1.4;
  color: hsl(var(--popover-foreground));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.minimap-bookmark-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: -3px -4px -3px 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
  flex-shrink: 0;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.minimap-bookmark-btn:hover {
  background: hsl(var(--accent));
  color: hsl(var(--accent-foreground));
}

.minimap-bookmark-btn:focus-visible {
  outline: 1px solid hsl(var(--ring));
  outline-offset: 1px;
}

.minimap-bookmark-btn.is-bookmarked {
  color: hsl(var(--primary));
}

.minimap-popover-reply {
  display: block;
  width: 100%;
  margin-top: 6px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.minimap-popover-reply-text {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
  max-height: calc(3 * 1.45em);
  font-size: var(--font-size-dense);
  line-height: 1.45;
  color: hsl(var(--muted-foreground));
  overflow-wrap: anywhere;
  transition: color 120ms ease;
}

.minimap-popover-reply:hover .minimap-popover-reply-text {
  color: hsl(var(--popover-foreground));
}

.minimap-popover-reply:focus-visible {
  outline: 1px solid hsl(var(--ring));
  outline-offset: 2px;
}

.minimap-card-enter-active,
.minimap-card-leave-active {
  transition:
    opacity 120ms ease,
    transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.minimap-card-enter-from,
.minimap-card-leave-to {
  opacity: 0;
  transform: translateX(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .minimap-tick-bar,
  .minimap-popover,
  .minimap-card-enter-active,
  .minimap-card-leave-active {
    transition: none;
  }
}
</style>
