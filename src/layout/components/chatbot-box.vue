<template>
  <div class="chatbox-resizable" :style="{ width: `${currentWidth}px` }">
    <div class="resize-handle" @mousedown="startResize" />

    <PaidGate feature="ai" compact class="h-full w-full">
      <!-- Session history slide-over -->
      <transition name="history-slide">
        <div v-if="historyPanelOpen" class="chatbox-history-overlay">
          <SessionHistoryPanel
            mode="overlay"
            :active-session-id="dataStudioStore.sidebarSessionId"
            @select="switchSession"
            @delete="requestDeleteSession"
            @new-session="handleNewSession"
            @close="historyPanelOpen = false"
            @open-settings="openAiSettings"
          />
        </div>
      </transition>

      <div class="chatbox-body">
        <Transition
          name="banner-collapse"
          @before-enter="collapseTransitionHooks.onBeforeEnter"
          @enter="collapseTransitionHooks.onEnter"
          @after-enter="collapseTransitionHooks.onAfterEnter"
          @enter-cancelled="collapseTransitionHooks.onEnterCancelled"
          @before-leave="collapseTransitionHooks.onBeforeLeave"
          @leave="collapseTransitionHooks.onLeave"
          @after-leave="collapseTransitionHooks.onAfterLeave"
          @leave-cancelled="collapseTransitionHooks.onLeaveCancelled"
        >
          <div v-if="isActiveArchived" class="chatbox-archived-wrap">
            <div class="chatbox-archived-banner" role="status">
              <span
                aria-hidden="true"
                class="i-lucide-archive h-3.5 w-3.5 shrink-0 text-warning-text"
              />
              <span class="chatbox-archived-text">
                {{ $t('dataStudio.history.archivedBanner') }}
              </span>
              <Button variant="outline" size="xs" class="shrink-0" @click="unarchiveActive">
                {{ $t('dataStudio.history.unarchive') }}
              </Button>
            </div>
          </div>
        </Transition>

        <ChatPanel
          class="flex-1 min-h-0"
          :messages="messages"
          :is-loading="isLoading"
          :error="error"
          :empty-hint="$t('aside.chatBotEmptyHint')"
          :input-placeholder="$t('aside.chatBotPlaceholder')"
          :disabled="isActiveArchived"
          :disabled-placeholder="$t('dataStudio.history.archivedInputPlaceholder')"
          :session-id="activeSession?.id ?? null"
          :context-settings="lastSettings ?? undefined"
          :progress="activeSession ? dataStudioStore.getSessionProgress(activeSession.id) : null"
          :stop-reason="activeSession?.stopReason ?? null"
          :stop-message="activeSession?.stopMessage ?? null"
          feature="sidebarAssistant"
          compact
          @send="sendMessage"
          @stop-loop="cancelSession"
          @confirm-tool-call="handleConfirmation"
          @model-change="onModelChange"
          @model-picker-open="syncAllProviderModels"
        >
          <template #header>
            <div class="header-title">{{ $t('aside.chatBot') }}</div>
            <div class="header-actions">
              <button
                class="header-icon-btn"
                :title="$t('dataStudio.history.newChat')"
                @click="handleNewSession"
              >
                <span class="i-carbon-add h-4 w-4" />
              </button>
              <button
                class="header-icon-btn"
                :class="{ 'header-icon-btn--active': historyPanelOpen }"
                :title="$t('dataStudio.history.title')"
                @click="historyPanelOpen = !historyPanelOpen"
              >
                <span class="i-carbon-time h-4 w-4" />
              </button>
            </div>
          </template>
        </ChatPanel>
      </div>

      <DeleteSessionDialog
        :open="Boolean(pendingDeleteSession)"
        :session-title="pendingDeleteTitle"
        @update:open="open => !open && (pendingDeleteSessionId = null)"
        @confirm="confirmDeleteSession"
      />
    </PaidGate>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { collapseTransitionHooks, resolveSessionDisplayTitle } from '@/common';
import { useLang } from '@/lang';
import { useMessageService, useSidebarChatAgent } from '@/composables';
import ChatPanel from '@/components/chat-panel.vue';
import { Button } from '@/components/ui/button';
import DeleteSessionDialog from '@/views/data-studio/components/delete-session-dialog.vue';
import SessionHistoryPanel from '@/views/data-studio/components/session-history-panel.vue';
import { PaidGate } from '@/components/upgrade';
import { useAppStore } from '@/store';
import { useDataStudioStore } from '@/store/dataStudioStore';

const MIN_WIDTH = 320;
const MAX_WIDTH = 600;
const DEFAULT_WIDTH = 420;

const router = useRouter();
const lang = useLang();
const message = useMessageService();
const appStore = useAppStore();
const dataStudioStore = useDataStudioStore();
const { llmSettings } = storeToRefs(appStore);
const { sessions } = storeToRefs(dataStudioStore);

const {
  isLoading,
  error,
  messages,
  sendMessage,
  handleConfirmation: rawHandleConfirmation,
  activeSession,
  lastSettings,
  initContextSettings,
  cancelSession,
  startNewSession,
} = useSidebarChatAgent();

const handleConfirmation = (
  msgId: string,
  event: {
    toolCallId: string;
    action: 'allow_once' | 'allow_always' | 'deny' | 'deny_always' | 'cancel';
  },
) => {
  rawHandleConfirmation(msgId, event.toolCallId, event.action);
};

const currentWidth = ref(DEFAULT_WIDTH);
const isResizing = ref(false);
const historyPanelOpen = ref(false);
const pendingDeleteSessionId = ref<string | null>(null);

const activeRawSession = computed(() =>
  dataStudioStore.sidebarSessionId
    ? sessions.value.find(s => s.id === dataStudioStore.sidebarSessionId)
    : undefined,
);

const isActiveArchived = computed(() => activeRawSession.value?.archived_at != null);

const pendingDeleteSession = computed(() =>
  pendingDeleteSessionId.value
    ? (sessions.value.find(s => s.id === pendingDeleteSessionId.value) ?? null)
    : null,
);

const pendingDeleteTitle = computed(() =>
  pendingDeleteSession.value
    ? resolveSessionDisplayTitle(pendingDeleteSession.value, lang.t('dataStudio.history.newChat'))
    : '',
);

const startResize = (e: MouseEvent) => {
  isResizing.value = true;
  document.addEventListener('mousemove', onResize);
  document.addEventListener('mouseup', stopResize);
  e.preventDefault();
};

const onResize = (e: MouseEvent) => {
  if (!isResizing.value) return;
  const newWidth = window.innerWidth - e.clientX - 40;
  currentWidth.value = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, newWidth));
};

const stopResize = () => {
  isResizing.value = false;
  document.removeEventListener('mousemove', onResize);
  document.removeEventListener('mouseup', stopResize);
};

const syncAllProviderModels = () => {
  llmSettings.value.providers
    .filter(provider => provider.enabled)
    .forEach(provider => appStore.syncProviderModels(provider.id).catch(() => {}));
};

const onModelChange = async (_modelId: string) => {
  // Model route persisted by ChatPanel internally
};

const switchSession = (sessionId: string) => {
  dataStudioStore.sidebarSessionId = sessionId;
  historyPanelOpen.value = false;
};

const requestDeleteSession = (sessionId: string) => {
  pendingDeleteSessionId.value = sessionId;
};

const confirmDeleteSession = async () => {
  const sessionId = pendingDeleteSessionId.value;
  if (!sessionId) return;
  pendingDeleteSessionId.value = null;
  try {
    await dataStudioStore.removeSession(sessionId);
  } catch (err) {
    message.error(String(err));
  }
};

const unarchiveActive = async () => {
  const sessionId = activeRawSession.value?.id;
  if (!sessionId) return;
  try {
    await dataStudioStore.unarchiveSession(sessionId);
  } catch (err) {
    message.error(String(err));
  }
};

const handleNewSession = () => {
  startNewSession();
  historyPanelOpen.value = false;
};

const openAiSettings = () => {
  historyPanelOpen.value = false;
  void router.push({ path: '/setting', query: { tab: 'AI' } });
};

onMounted(async () => {
  await appStore.ensureLlmSettingsLoaded().catch(() => {});
  await dataStudioStore
    .purgeExpiredArchivedSessions(appStore.chatConfig.archiveRetentionDays)
    .catch(() => {});
  await dataStudioStore.loadSessions();
  await initContextSettings();
});

onUnmounted(() => {
  document.removeEventListener('mousemove', onResize);
  document.removeEventListener('mouseup', stopResize);
});
</script>

<style scoped>
.chatbox-resizable {
  height: 100%;
  display: flex;
  flex-direction: column;
  border-left: 1px solid hsl(var(--border));
  position: relative;
}

.resize-handle {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 4px;
  cursor: col-resize;
  z-index: 10;
  background: transparent;
  transition: background 0.15s;
}

.resize-handle:hover {
  background: hsl(var(--primary) / 0.3);
}

.chatbox-history-overlay {
  position: absolute;
  inset: 0;
  z-index: 20;
  background: hsl(var(--background));
  display: flex;
  flex-direction: column;
}

.chatbox-body {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.chatbox-archived-wrap {
  flex-shrink: 0;
}

.banner-collapse-enter-active {
  transition:
    height 210ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 170ms ease;
}

.banner-collapse-leave-active {
  transition:
    height 160ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 120ms ease;
}

.chatbox-archived-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid hsl(var(--warning) / 0.35);
  background: hsl(var(--warning) / 0.12);
}

.chatbox-archived-text {
  flex: 1;
  min-width: 0;
  font-size: var(--font-size-dense);
  font-weight: 500;
  color: hsl(var(--warning-text));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.history-slide-enter-active {
  transition:
    transform 220ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 180ms ease;
}

.history-slide-leave-active {
  transition:
    transform 165ms cubic-bezier(0.4, 0, 1, 1),
    opacity 130ms ease;
}

.history-slide-enter-from,
.history-slide-leave-to {
  transform: translateX(24px);
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .banner-collapse-enter-active,
  .banner-collapse-leave-active,
  .history-slide-enter-active,
  .history-slide-leave-active {
    transition-duration: 0.01ms !important;
  }
}

.header-title {
  font-size: var(--font-size-title);
  font-weight: bold;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.header-icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
  transition: all 0.15s;
}

.header-icon-btn:hover {
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}

.header-icon-btn--active {
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}
</style>
