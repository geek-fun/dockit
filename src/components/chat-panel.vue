<template>
  <div
    class="chat-panel"
    :class="{
      'chat-panel--data-studio': feature === 'dataStudio',
      'chat-panel--has-minimap': showHistoryMinimap,
    }"
  >
    <div v-if="$slots.header" class="chat-header">
      <slot name="header" />
    </div>

    <div class="chat-messages">
      <ChatHistoryMinimap
        v-if="showHistoryMinimap"
        class="chat-panel-minimap"
        :turns="chatTurns"
        :active-turn-index="activeTurnIndex"
        :bookmarked-ids="bookmarkedTurnIds"
        @jump="handleJumpToTurn"
        @toggle-bookmark="handleToggleBookmark"
      />

      <ScrollArea ref="scrollbarRef" class="h-full">
        <div v-if="messages.length === 0 && !isLoading" class="empty-state">
          <slot name="empty">
            <div class="empty-state-default">
              <span class="i-carbon-ibm-watsonx-assistant h-12 w-12 opacity-20" />
              <p class="text-sm text-muted-foreground mt-4">{{ emptyHint }}</p>
            </div>
          </slot>
        </div>

        <Virtualizer
          v-if="viewportEl && messages.length > 0"
          ref="virtualizerRef"
          v-slot="{ item: msg }"
          :data="messages"
          :scroll-ref="viewportEl"
          :item-size="160"
          :start-margin="CHAT_TOP_PADDING_PX"
        >
          <div class="chat-thread-column">
            <AgentMessageBubble
              :data-turn-id="
                msg.role === 'user' || (msg.role as string) === 'USER' ? msg.id : undefined
              "
              :message="msg"
              :iteration-index="iterationIndexMap[msg.id]"
              :can-retry="!recoveryBusy"
              :historical="messages.findIndex(message => message.id === msg.id) < currentTurnStart"
              @review-permissions="reviewingTool = $event"
              @retry-tool-call="retryToolCall"
            />
            <template
              v-if="
                msg.role === 'assistant' &&
                !disabled &&
                msg.toolCalls?.some((tc: AgentToolCall) => tc.requiresConfirmation)
              "
            >
              <ToolConfirmationCard
                v-for="tc in msg.toolCalls.filter((tc: AgentToolCall) => tc.requiresConfirmation)"
                :key="tc.id"
                :tool-call="tc"
                @confirm="handleConfirmation(msg.id, $event)"
              />
            </template>
          </div>
        </Virtualizer>

        <div v-if="error" class="chat-thread-column">
          <div class="error-banner">
            <span class="i-carbon-warning h-4 w-4" />
            <span class="text-xs">{{ error }}</span>
            <button class="error-settings-btn" @click="router.push('/setting')">
              {{ $t('setting.ai.configGpt') }}
            </button>
          </div>
        </div>
      </ScrollArea>
    </div>

    <div class="chat-input-area">
      <div class="chat-thread-column">
        <p
          v-if="awaitingDecision"
          role="status"
          class="text-xs text-foreground mb-2 flex gap-2 items-center"
        >
          <span aria-hidden="true" class="i-carbon-pause-filled shrink-0 h-3.5 w-3.5" />
          {{ t('dataStudio.agent.message.awaitingPermissionDecision') }}
        </p>
        <p
          v-if="currentChat?.outputTruncated"
          role="status"
          class="text-xs text-muted-foreground mb-2"
        >
          {{ t('dataStudio.contextIndicator.outputTruncated') }}
        </p>
        <div v-if="stopReason && stopMessage" class="loop-stopped-banner" role="status">
          <div class="loop-stopped-banner__body">
            <span class="loop-stopped-banner__icon i-carbon-pause-filled" />
            <div class="loop-stopped-banner__texts">
              <span class="loop-stopped-banner__message">{{ stopMessage }}</span>
              <span class="loop-stopped-banner__hint">
                {{ t('chat.loopStopped.continueHint') }}
              </span>
            </div>
          </div>
          <div class="loop-stopped-banner__actions">
            <button
              class="loop-stopped-banner__action loop-stopped-banner__action--secondary"
              type="button"
              :disabled="disabled || isLoading"
              @click="handleStop"
            >
              {{ t('chat.loopStopped.stopButton') }}
            </button>
            <button
              class="loop-stopped-banner__action loop-stopped-banner__action--primary"
              type="button"
              :disabled="disabled || isLoading"
              @click="handleContinue"
            >
              {{ t('chat.loopStopped.continueButton') }}
            </button>
          </div>
        </div>

        <slot name="input-prepend" />

        <div class="chat-input-wrapper" :class="{ 'chat-input-wrapper--disabled': disabled }">
          <textarea
            v-model="inputText"
            class="chat-textarea"
            rows="3"
            :disabled="disabled"
            :placeholder="disabled && disabledPlaceholder ? disabledPlaceholder : inputPlaceholder"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            data-form-type="other"
            @keydown.enter.exact="onEnterKeydown"
          />

          <div class="chat-toolbar">
            <div class="toolbar-left">
              <slot name="toolbar-left" />
            </div>

            <div class="toolbar-center">
              <ContextIndicator
                v-if="sessionId"
                ref="contextIndicatorRef"
                :session-id="sessionId"
                :settings="contextSettings ?? null"
                :read-only="disabled"
              />
              <ModelPicker
                v-if="showModelPicker && !disabled"
                :groups="modelGroups"
                :model-value="selectedModelId"
                :recent-model-ids="recentModelIds"
                :compact="compact"
                @open="onModelPickerOpen"
                @update:model-value="onModelChange"
              />
            </div>

            <button
              type="button"
              class="send-button"
              :class="{ 'send-button--blocked': !isLoading && modelVerified === false }"
              :disabled="disabled || (!isLoading && !canSend && modelVerified !== false)"
              :aria-label="
                isLoading ? t('dataStudio.agent.stop') : t('dataStudio.agent.sendMessage')
              "
              @click="isLoading ? emit('stopLoop') : handleSend()"
            >
              <span v-if="isLoading" aria-hidden="true" class="i-carbon-stop-filled h-4 w-4" />
              <span v-else class="i-carbon-arrow-up h-4 w-4" />
            </button>
          </div>
        </div>

        <slot name="input-append" />
      </div>
    </div>
    <ToolPermissionReview
      v-if="!disabled && reviewingTool && sessionId"
      :key="reviewingTool.id"
      :open="true"
      :denial="reviewDenial"
      :tool-name="reviewingTool.toolName"
      :session-id="sessionId"
      @update:open="!$event && (reviewingTool = null)"
    />
  </div>
</template>

<script setup lang="ts">
import { useDataStudioStore } from '@/store/dataStudioStore';
import { isIOS } from '@/mobile/platform';
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { Virtualizer } from 'virtua/vue';
import { useAppStore } from '@/store';
import type { ChatMessage } from '@/types/chat';
import type { AgentToolCall } from '@/store/dataStudioStore';
import { ToolPermissionReview } from '@/components/ai-permissions';
import AgentMessageBubble from './agent-message-bubble.vue';
import ChatHistoryMinimap from './chat-history-minimap.vue';
import ToolConfirmationCard from '@/views/data-studio/components/tool-confirmation-card.vue';
import ModelPicker from './model-picker.vue';
import ContextIndicator from './context-indicator.vue';
import { ScrollArea } from './ui/scroll-area';
import { useMessageService } from '@/composables';
import {
  isNearBottom as checkIsNearBottom,
  decideStickOnScroll,
  shouldScrollOnAppend,
  computeStreamingSignature,
  isStatusDoneTransition,
  extractChatTurns,
  findActiveTurnForMessageIndex,
  loadBookmarkedTurnIds,
  saveBookmarkedTurnIds,
  toggleBookmarkedTurnId,
  type ChatTurnItem,
  type ScrollPosition,
} from '@/common';

const { t } = useI18n();
const router = useRouter();
const appStore = useAppStore();
const { llmSettings } = storeToRefs(appStore);
const message = useMessageService();

const props = withDefaults(
  defineProps<{
    messages: Array<ChatMessage>;
    isLoading: boolean;
    error?: string;
    emptyHint?: string;
    inputPlaceholder?: string;
    showModelPicker?: boolean;
    feature?: 'sidebarAssistant' | 'dataStudio';
    compact?: boolean;
    sessionId?: string | null;
    sessionModelId?: string | null;
    contextSettings?: unknown;
    progress?: { phase: string; iter?: number; maxIter?: number } | null;
    stopReason?: 'iteration_cap' | 'wall_clock_budget' | 'token_budget' | 'llm_error' | null;
    stopMessage?: string | null;
    disabled?: boolean;
    disabledPlaceholder?: string;
  }>(),
  {
    error: undefined,
    emptyHint: 'Start a conversation...',
    inputPlaceholder: 'Type your message...',
    showModelPicker: true,
    feature: 'dataStudio',
    compact: false,
    sessionId: null,
    sessionModelId: null,
    contextSettings: undefined,
    progress: null,
    stopReason: null,
    stopMessage: null,
    disabled: false,
    disabledPlaceholder: undefined,
  },
);

const chatStore = useDataStudioStore();
const currentChat = computed(() =>
  chatStore.sessions.find(session => session.id === props.sessionId),
);

const emit = defineEmits<{
  send: [content: string, accept?: () => boolean];
  clear: [];
  stopLoop: [];
  confirmToolCall: [
    msgId: string,
    event: {
      toolCallId: string;
      action: 'allow_once' | 'allow_always' | 'deny' | 'deny_always' | 'cancel';
    },
  ];
  modelChange: [modelId: string];
  modelPickerOpen: [];
}>();

const scrollbarRef = ref<{ viewportElement: HTMLElement | null } | null>(null);
const viewportEl = computed(() => scrollbarRef.value?.viewportElement ?? null);
const virtualizerRef = ref<{
  findItemIndex: (offset: number) => number;
  scrollToIndex: (
    index: number,
    options?: { align?: 'start' | 'center' | 'end' | 'nearest'; offset?: number },
  ) => void;
} | null>(null);
const contextIndicatorRef = ref<{ refresh: () => Promise<void> } | null>(null);
const inputText = ref('');
const reviewingTool = ref<AgentToolCall | null>(null);
const reviewDenial = computed(
  () =>
    reviewingTool.value?.denial ?? {
      kind: 'permission' as const,
      source: 'unknown' as const,
      message: reviewingTool.value?.result ?? '',
    },
);
const recoveryBusy = computed(
  () =>
    props.disabled || props.isLoading || (props.progress?.phase === 'preparing' && !props.error),
);
const retryToolCall = (tool: AgentToolCall) => {
  if (recoveryBusy.value) return;
  forceScrollToBottom();
  emit(
    'send',
    t('dataStudio.agent.message.retryPrompt', {
      tool: tool.toolName,
      args: JSON.stringify(tool.args, null, 2),
    }),
  );
};
const currentTurnStart = computed(() =>
  props.messages.reduce(
    (index, message, current) => (message.role === 'user' ? current : index),
    -1,
  ),
);
const awaitingDecision = computed(() => {
  if (props.isLoading) return false;
  return props.messages
    .slice(currentTurnStart.value + 1)
    .some(message =>
      message.toolCalls?.some(
        call =>
          call.status === 'denied' &&
          (!call.denial || ['permission', 'rule'].includes(call.denial.kind)),
      ),
    );
});

const modelVerified = ref<boolean | null>(null);

// ── Scroll behavior ───────────────────────────────────────────────
// - Scrolls to bottom on mount, new messages, and content streaming
// - Stops auto-scrolling when user scrolls up to read history
// - Resumes when user scrolls back to bottom or sends a message
// Decision logic lives in src/common/scrollStickiness.ts (pure, unit-tested);
// this component only wires DOM/rAF/Virtualizer calls to it.

const stickToBottom = ref(true);
const CHAT_TOP_PADDING_PX = 16;
const CHAT_BOTTOM_PADDING_PX = 20;
const readScrollPosition = (el: HTMLElement): ScrollPosition => ({
  top: el.scrollTop,
  height: el.scrollHeight,
  viewportHeight: el.clientHeight,
});
let lastScrollPosition: ScrollPosition | undefined;
let scrollRafId = 0;
let settleRafId = 0;
let settleTimer: ReturnType<typeof setTimeout> | undefined;

const chatTurns = computed(() => extractChatTurns(props.messages));
const showHistoryMinimap = computed(
  () => props.feature === 'dataStudio' && chatTurns.value.length >= 2,
);
const activeTurnIndex = ref(-1);
const bookmarkedTurnIds = ref<string[]>([]);

const bookmarkStorageKey = computed(() =>
  props.sessionId ? `dockit:chat-bookmarks:${props.sessionId}` : null,
);

const reloadBookmarks = () => {
  bookmarkedTurnIds.value = bookmarkStorageKey.value
    ? loadBookmarkedTurnIds(bookmarkStorageKey.value)
    : [];
};

const handleToggleBookmark = (turnId: string) => {
  const updated = toggleBookmarkedTurnId(bookmarkedTurnIds.value, turnId);
  bookmarkedTurnIds.value = updated;
  if (bookmarkStorageKey.value) saveBookmarkedTurnIds(bookmarkStorageKey.value, updated);
};

const syncActiveTurnFromViewport = (el: HTMLElement) => {
  if (chatTurns.value.length === 0) {
    activeTurnIndex.value = -1;
    return;
  }
  if (checkIsNearBottom(el.scrollHeight, el.scrollTop, el.clientHeight)) {
    activeTurnIndex.value = chatTurns.value.length - 1;
    return;
  }
  if (virtualizerRef.value) {
    const startIndex = virtualizerRef.value.findItemIndex(el.scrollTop + 72);
    activeTurnIndex.value = findActiveTurnForMessageIndex(chatTurns.value, startIndex);
  }
};

const handleJumpToTurn = (turn: ChatTurnItem) => {
  stickToBottom.value = false;
  activeTurnIndex.value = turn.turnIndex;
  virtualizerRef.value?.scrollToIndex(turn.messageIndex, { align: 'start' });
};

const handleViewportScroll = () => {
  const el = viewportEl.value;
  if (!el) return;
  const position = readScrollPosition(el);
  const previous = lastScrollPosition;
  lastScrollPosition = position;
  const decision = decideStickOnScroll(position, previous ?? position);
  if (decision === 'stick') stickToBottom.value = true;
  else if (decision === 'release') stickToBottom.value = false;
  syncActiveTurnFromViewport(el);
};

const scrollToBottomBatched = () => {
  if (!stickToBottom.value || scrollRafId) return;
  scrollRafId = requestAnimationFrame(() => {
    scrollRafId = 0;
    const el = viewportEl.value;
    if (!el || !stickToBottom.value) return;
    el.scrollTop = el.scrollHeight;
    lastScrollPosition = readScrollPosition(el);
    syncActiveTurnFromViewport(el);
  });
};

// Use the Virtualizer's own scroll API for cases where scrollHeight is
// unreliable (e.g., initial mount before virtua has measured item sizes,
// or long messages that exceed the estimated item-size=160).
// Falls back to DOM scroll when the Virtualizer is not mounted.
const scrollToLastMessage = () => {
  if (!stickToBottom.value) return;
  if (virtualizerRef.value && props.messages.length > 0) {
    virtualizerRef.value.scrollToIndex(props.messages.length - 1, {
      align: 'end',
      offset: CHAT_BOTTOM_PADDING_PX,
    });
  } else {
    scrollToBottomBatched();
  }
};

const settleAtBottom = () => {
  cancelAnimationFrame(settleRafId);
  settleRafId = requestAnimationFrame(() => {
    settleRafId = requestAnimationFrame(() => {
      settleRafId = 0;
      scrollToLastMessage();
    });
  });
  clearTimeout(settleTimer);
  settleTimer = setTimeout(scrollToLastMessage, 300);
};

const forceScrollToBottom = () => {
  stickToBottom.value = true;
  if (viewportEl.value) settleAtBottom();
};

watch(
  () => props.messages.length,
  (n, old) => {
    if (shouldScrollOnAppend(stickToBottom.value, n, old)) settleAtBottom();
  },
  { flush: 'post' },
);

// Scroll on streaming content changes in the last message — batched.
// The signature covers content/thinking length, message status (streaming →
// done = answer available), and per-tool-call state (status, result length,
// confirmation card) so ANY visual growth in the last message scrolls.
watch(
  () => {
    const msgs = props.messages;
    if (msgs.length === 0) return '';
    return computeStreamingSignature(msgs[msgs.length - 1]);
  },
  () => scrollToBottomBatched(),
);

// When the last message finalizes (status → done), snap to the true bottom
// via the Virtualizer API and re-scroll once virtua settles its post-measure
// layout. The 300ms retry catches items taller than the item-size=160 estimate.
watch(
  () => {
    const msgs = props.messages;
    if (msgs.length === 0) return undefined;
    return msgs[msgs.length - 1].status;
  },
  (newStatus, oldStatus) => {
    if (isStatusDoneTransition(oldStatus, newStatus) && stickToBottom.value) settleAtBottom();
  },
  { flush: 'post' },
);

// ChatPanel persists across session switches (neither parent remounts it via
// :key / v-if), so onMounted does not re-run — force a scroll per session.
watch(
  () => props.sessionId,
  () => {
    reloadBookmarks();
    forceScrollToBottom();
  },
  { immediate: true, flush: 'post' },
);

watch(
  () => chatTurns.value.length,
  count => {
    if (count === 0) activeTurnIndex.value = -1;
    else if (stickToBottom.value || activeTurnIndex.value < 0 || activeTurnIndex.value >= count)
      activeTurnIndex.value = count - 1;
  },
  { immediate: true },
);

const canSend = computed(
  () => !props.disabled && inputText.value.trim().length > 0 && !props.isLoading,
);

const iterationIndexMap = computed<Record<string, number>>(() => {
  let count = 0;
  return props.messages.reduce<Record<string, number>>((acc, msg) => {
    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      acc[msg.id] = count++;
    }
    return acc;
  }, {});
});

const modelGroups = computed(() =>
  llmSettings.value.providers
    .filter(provider => provider.enabled && provider.discoveredModels.length > 0)
    .map(provider => ({
      id: provider.id,
      label: provider.label,
      models: provider.discoveredModels,
    })),
);

const featureRoute = computed(() =>
  props.feature === 'sidebarAssistant'
    ? llmSettings.value.models.sidebarAssistant
    : llmSettings.value.models.dataStudio,
);

const selectedModelId = computed(
  () => props.sessionModelId ?? featureRoute.value.selectedModelId ?? undefined,
);
const recentModelIds = computed(() => (selectedModelId.value ? [selectedModelId.value] : []));

watch([() => props.sessionId, selectedModelId], () => {
  modelVerified.value = null;
  reviewingTool.value = null;
});

const onEnterKeydown = (e: KeyboardEvent) => {
  // Ignore Enter used to confirm an IME candidate (e.g. Chinese/Japanese
  // input methods) — keyCode 229 covers older Safari/WebKit during composition.
  if (e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  handleSend();
};

const handleSend = async () => {
  if (props.disabled) return;
  if (modelVerified.value === false) {
    message.warning(t('dataStudio.modelUnavailableSend'));
    return;
  }
  if (!canSend.value) return;

  const text = inputText.value.trim();
  if (isIOS) {
    const draft = inputText.value;
    forceScrollToBottom();
    emit('send', text, () => {
      if (props.disabled || !canSend.value || inputText.value !== draft) return false;
      inputText.value = '';
      return true;
    });
    return;
  }
  inputText.value = '';
  forceScrollToBottom();
  emit('send', text);
};

const handleContinue = () => {
  if (props.disabled || props.isLoading) return;
  forceScrollToBottom();
  emit('send', 'continue');
};

const handleStop = () => {
  if (props.disabled || props.isLoading) return;
  emit('stopLoop');
};

const handleConfirmation = (
  msgId: string,
  event: {
    toolCallId: string;
    action: 'allow_once' | 'allow_always' | 'deny' | 'deny_always' | 'cancel';
  },
) => {
  if (props.disabled) return;
  emit('confirmToolCall', msgId, event);
};

const onModelChange = async (modelId: string) => {
  const sessionId = props.sessionId;
  modelVerified.value = null;
  emit('modelChange', modelId);

  await appStore.setFeatureModelRoute(props.feature, {
    selectedModelId: modelId,
    useRecommendedModel: false,
  });

  const ok = await appStore.verifyModelAvailability(modelId);
  if (props.sessionId !== sessionId || selectedModelId.value !== modelId) return;
  modelVerified.value = ok;
  if (!ok) message.warning(t('dataStudio.modelUnavailable'));
};

const onModelPickerOpen = () => {
  emit('modelPickerOpen');
  llmSettings.value.providers
    .filter(provider => provider.enabled)
    .forEach(provider => appStore.syncProviderModels(provider.id).catch(() => {}));
};

watch(
  () => props.contextSettings,
  (next, prev) => {
    if (next && !prev) contextIndicatorRef.value?.refresh();
  },
);

watch(
  viewportEl,
  (el, _previous, onCleanup) => {
    if (!el) return;
    lastScrollPosition = readScrollPosition(el);
    el.addEventListener('scroll', handleViewportScroll, { passive: true });
    // virtua can publish the new scroll height a frame after a message update.
    const observer = new ResizeObserver(() => {
      if (stickToBottom.value) scrollToBottomBatched();
      else lastScrollPosition = readScrollPosition(el);
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    forceScrollToBottom();
    onCleanup(() => {
      observer.disconnect();
      el.removeEventListener('scroll', handleViewportScroll);
    });
  },
  { flush: 'post' },
);

onBeforeUnmount(() => {
  cancelAnimationFrame(scrollRafId);
  cancelAnimationFrame(settleRafId);
  clearTimeout(settleTimer);
});
</script>

<style scoped>
.chat-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
  container-name: chat-panel;
}

.chat-header {
  height: 36px;
  line-height: 36px;
  padding: 0 12px;
  display: flex;
  justify-content: space-between;
  border-bottom: 1px solid hsl(var(--border));
}

.chat-messages {
  position: relative;
  flex: 1;
  height: 0;
  padding: 0;
  /* Buffer at the bottom so the last streamed line never sits flush against
     the chat input area; keeps the latest content visually clear. */
  scroll-padding-bottom: 16px;
}

.chat-messages :deep([data-radix-scroll-area-viewport]) > div {
  /* Virtua may render at an exact fit; this ensures the last bubble has
     breathing room above the input toolbar during streaming. */
  padding-top: calc(v-bind(CHAT_TOP_PADDING_PX) * 1px);
  padding-bottom: calc(v-bind(CHAT_BOTTOM_PADDING_PX) * 1px);
}

.chat-thread-column {
  width: 100%;
  max-width: 780px;
  margin-inline: auto;
  padding-inline: 12px;
}

@container chat-panel (max-width: 639px) {
  .chat-panel-minimap {
    display: none;
  }
}

@container chat-panel (min-width: 640px) {
  .chat-thread-column {
    padding-inline: 24px;
  }

  .chat-panel--has-minimap .chat-thread-column {
    padding-left: 48px;
    padding-right: 24px;
  }
}

@container chat-panel (min-width: 880px) {
  .chat-panel--has-minimap .chat-thread-column {
    padding-inline: 24px;
  }
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 200px;
}

.empty-state-default {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.error-banner {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-radius: 8px;
  background: hsl(var(--destructive) / 0.1);
  color: hsl(var(--destructive));
  margin: 8px 0;
}

.error-settings-btn {
  margin-left: auto;
  font-size: var(--font-size-dense);
  text-decoration: underline;
  background: none;
  border: none;
  cursor: pointer;
  color: hsl(var(--destructive));
  padding: 0;
  white-space: nowrap;
}

.error-settings-btn:hover {
  opacity: 0.75;
}

.chat-input-area {
  padding: 8px 0 12px;
  position: relative;
}

@container chat-panel (min-width: 640px) {
  .chat-input-area {
    padding: 8px 0 16px;
  }
}

@supports (width: 1cqw) {
  .chat-panel--data-studio .chat-thread-column {
    --thread-gutter: clamp(12px, calc(12px + (100cqw - 576px) * 0.1875), 24px);
    padding-inline: var(--thread-gutter);
  }

  .chat-panel--data-studio.chat-panel--has-minimap .chat-thread-column {
    --minimap-gutter: clamp(
      0px,
      min(calc((100cqw - 576px) * 0.375), calc((880px - 100cqw) * 0.375)),
      24px
    );
    padding-inline-start: calc(var(--thread-gutter) + var(--minimap-gutter));
  }

  .chat-panel--data-studio .chat-input-area {
    padding-bottom: clamp(12px, calc(12px + (100cqw - 576px) * 0.0625), 16px);
  }
}

.loop-stopped-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid hsl(38 92% 50% / 0.35);
  background: hsl(38 92% 50% / 0.08);
  color: hsl(var(--foreground));
}

.loop-stopped-banner__body {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex: 1 1 auto;
}

.loop-stopped-banner__texts {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.loop-stopped-banner__icon {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  margin-top: 1px;
  color: hsl(38 92% 50%);
}

.loop-stopped-banner__message {
  font-size: var(--font-size-body);
  font-weight: 500;
  line-height: 1.4;
}

.loop-stopped-banner__hint {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  line-height: 1.4;
}

.loop-stopped-banner__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.loop-stopped-banner__action {
  padding: 4px 10px;
  font-size: var(--font-size-dense);
  font-weight: 600;
  border-radius: 6px;
  cursor: pointer;
  transition:
    background-color 150ms ease-out,
    border-color 150ms ease-out,
    color 150ms ease-out;
}

.loop-stopped-banner__action--primary {
  border: 1px solid hsl(38 92% 50% / 0.5);
  background: hsl(38 92% 50% / 0.15);
  color: hsl(var(--foreground));
}

.loop-stopped-banner__action--primary:hover:not(:disabled) {
  background: hsl(38 92% 50% / 0.25);
}

.loop-stopped-banner__action--secondary {
  border: 1px solid transparent;
  background: transparent;
  color: hsl(var(--muted-foreground));
}

.loop-stopped-banner__action--secondary:hover:not(:disabled) {
  background: hsl(var(--secondary));
  color: hsl(var(--foreground));
}

.loop-stopped-banner__action:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.chat-input-wrapper {
  display: flex;
  flex-direction: column;
  border: 1px solid hsl(var(--border));
  border-radius: 12px;
  background: hsl(var(--background));
  transition:
    opacity 180ms ease,
    background-color 180ms ease,
    border-color 180ms ease;
}

.chat-input-wrapper--disabled {
  opacity: 0.65;
  background: hsl(var(--muted) / 0.35);
}

.chat-textarea:disabled {
  cursor: not-allowed;
}

.chat-textarea {
  width: 100%;
  min-height: 60px;
  padding: 8px 10px;
  border: none;
  outline: none;
  background: transparent;
  color: hsl(var(--foreground));
  font-size: var(--font-size-body);
  resize: none;
  line-height: 1.5;
}

.chat-textarea:focus {
  outline: none;
}

.chat-toolbar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  height: 36px;
  border-top: 1px solid hsl(var(--border));
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 4px;
}

.toolbar-center {
  flex: 1;
  display: flex;
  justify-content: flex-end;
}

.send-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: hsl(var(--foreground));
  color: hsl(var(--background));
  border: none;
  cursor: pointer;
  transition: opacity 0.2s;
}

.send-button:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.send-button--blocked {
  opacity: 0.5;
  background: hsl(var(--destructive));
  color: hsl(var(--destructive-foreground));
  cursor: not-allowed;
}
</style>
