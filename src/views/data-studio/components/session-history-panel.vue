<template>
  <div class="history-panel" :class="{ 'history-panel--overlay': mode === 'overlay' }">
    <!-- Compact header only in overlay drawer mode (chatbot-box.vue) -->
    <div v-if="mode === 'overlay'" class="overlay-header">
      <span class="overlay-title">{{ $t('dataStudio.history.title') }}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        :aria-label="$t('common.close')"
        @click="emit('close')"
      >
        <span aria-hidden="true" class="i-lucide-x h-3.5 w-3.5" />
      </Button>
    </div>

    <!-- Primary New Chat action -->
    <div class="sidebar-top-action">
      <button type="button" class="new-chat-btn" @click="emit('new-session')">
        <span aria-hidden="true" class="new-chat-icon">
          <span class="i-lucide-plus h-3 w-3" />
        </span>
        <span class="new-chat-label">{{ $t('dataStudio.history.newChat') }}</span>
      </button>
    </div>

    <!-- Scrollable sections -->
    <div class="session-sections macos-scrollable">
      <!-- Pinned section (hidden when empty, default expanded) -->
      <section v-if="partitioned.pinned.length > 0" class="session-section">
        <button
          type="button"
          class="section-toggle"
          :aria-expanded="pinnedExpanded"
          @click="pinnedExpanded = !pinnedExpanded"
        >
          <span
            aria-hidden="true"
            class="i-lucide-chevron-right h-3 w-3 shrink-0 section-chevron"
            :class="{ 'section-chevron--open': pinnedExpanded }"
          />
          <span class="section-label">{{ $t('dataStudio.history.pinned') }}</span>
          <span class="section-count">{{ partitioned.pinned.length }}</span>
        </button>

        <Transition
          name="section-collapse"
          @before-enter="collapseTransitionHooks.onBeforeEnter"
          @enter="collapseTransitionHooks.onEnter"
          @after-enter="collapseTransitionHooks.onAfterEnter"
          @enter-cancelled="collapseTransitionHooks.onEnterCancelled"
          @before-leave="collapseTransitionHooks.onBeforeLeave"
          @leave="collapseTransitionHooks.onLeave"
          @after-leave="collapseTransitionHooks.onAfterLeave"
          @leave-cancelled="collapseTransitionHooks.onLeaveCancelled"
        >
          <div v-if="pinnedExpanded" class="section-collapse-body">
            <TransitionGroup name="session-row-list" tag="div" class="section-rows">
              <SessionListRow
                v-for="session in partitioned.pinned"
                :key="session.id"
                :session="session"
                :display-title="getDisplayTitle(session)"
                :time-text="formatRelativeTime(session.updated_at)"
                :time-tooltip="formatFullTime(session.updated_at)"
                :active="session.id === resolvedActiveSessionId"
                :pinned="true"
                :renaming="renamingSessionId === session.id"
                @select="emit('select', session.id)"
                @pin="handleTogglePin(session.id)"
                @archive="handleArchive(session.id)"
                @start-rename="renamingSessionId = session.id"
                @commit-rename="value => handleCommitRename(session, value)"
                @cancel-rename="renamingSessionId = null"
                @delete="emit('delete', session.id)"
              />
            </TransitionGroup>
          </div>
        </Transition>
      </section>

      <!-- Recent / Active section -->
      <section
        v-if="partitioned.recent.length > 0 || partitioned.pinned.length === 0"
        class="session-section session-section--recent"
      >
        <div v-if="partitioned.recent.length > 0" class="section-heading">
          <span class="section-label">{{ $t('dataStudio.history.recent') }}</span>
        </div>

        <div
          v-if="partitioned.pinned.length === 0 && partitioned.recent.length === 0"
          class="empty-hint"
        >
          {{ $t('dataStudio.history.empty') }}
        </div>

        <TransitionGroup
          v-if="partitioned.recent.length > 0"
          name="session-row-list"
          tag="div"
          class="section-rows"
        >
          <SessionListRow
            v-for="session in partitioned.recent"
            :key="session.id"
            :session="session"
            :display-title="getDisplayTitle(session)"
            :time-text="formatRelativeTime(session.updated_at)"
            :time-tooltip="formatFullTime(session.updated_at)"
            :active="session.id === resolvedActiveSessionId"
            :renaming="renamingSessionId === session.id"
            @select="emit('select', session.id)"
            @pin="handleTogglePin(session.id)"
            @archive="handleArchive(session.id)"
            @start-rename="renamingSessionId = session.id"
            @commit-rename="value => handleCommitRename(session, value)"
            @cancel-rename="renamingSessionId = null"
            @delete="emit('delete', session.id)"
          />
        </TransitionGroup>
      </section>

      <!-- Archived section (hidden when empty, default collapsed, separated at bottom) -->
      <section
        v-if="partitioned.archived.length > 0"
        class="session-section session-section--archived"
      >
        <div class="section-header-row">
          <button
            type="button"
            class="section-toggle"
            :aria-expanded="archivedExpanded"
            @click="archivedExpanded = !archivedExpanded"
          >
            <span
              aria-hidden="true"
              class="i-lucide-chevron-right h-3 w-3 shrink-0 section-chevron"
              :class="{ 'section-chevron--open': archivedExpanded }"
            />
            <span class="section-label">{{ $t('dataStudio.history.archived') }}</span>
            <span class="section-count">{{ partitioned.archived.length }}</span>
          </button>
          <Button
            variant="ghost"
            size="icon-xs"
            class="section-settings-btn"
            :title="retentionPolicyCaption"
            :aria-label="retentionPolicyCaption"
            @click="emit('open-settings')"
          >
            <span aria-hidden="true" class="i-lucide-settings h-3.5 w-3.5 section-settings-icon" />
          </Button>
        </div>

        <Transition
          name="section-collapse"
          @before-enter="collapseTransitionHooks.onBeforeEnter"
          @enter="collapseTransitionHooks.onEnter"
          @after-enter="collapseTransitionHooks.onAfterEnter"
          @enter-cancelled="collapseTransitionHooks.onEnterCancelled"
          @before-leave="collapseTransitionHooks.onBeforeLeave"
          @leave="collapseTransitionHooks.onLeave"
          @after-leave="collapseTransitionHooks.onAfterLeave"
          @leave-cancelled="collapseTransitionHooks.onLeaveCancelled"
        >
          <div v-if="archivedExpanded" class="section-collapse-body">
            <TransitionGroup name="session-row-list" tag="div" class="section-rows">
              <SessionListRow
                v-for="session in partitioned.archived"
                :key="session.id"
                :session="session"
                :display-title="getDisplayTitle(session)"
                :time-text="formatArchivedTime(session)"
                :time-tooltip="formatArchivedTooltip(session)"
                :active="session.id === resolvedActiveSessionId"
                :archived="true"
                :renaming="renamingSessionId === session.id"
                @select="emit('select', session.id)"
                @unarchive="handleUnarchive(session.id)"
                @start-rename="renamingSessionId = session.id"
                @commit-rename="value => handleCommitRename(session, value)"
                @cancel-rename="renamingSessionId = null"
                @delete="emit('delete', session.id)"
              />
            </TransitionGroup>
          </div>
        </Transition>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import {
  collapseTransitionHooks,
  formatSessionFullTimestamp,
  formatSessionRelativeTime,
  getArchiveDeletionTimestamp,
  getArchiveRemainingDays,
  normalizeCustomTitle,
  partitionSessions,
  resolveSessionDisplayTitle,
  type SessionTimeLabels,
} from '@/common';
import { useAppStore } from '@/store';
import { useDataStudioStore, type AgentSession } from '@/store/dataStudioStore';
import { useMessageService } from '@/composables';
import { Button } from '@/components/ui/button';
import SessionListRow from './session-list-row.vue';

const props = withDefaults(
  defineProps<{
    mode?: 'sidebar' | 'overlay';
    activeSessionId?: string;
  }>(),
  {
    mode: 'sidebar',
    activeSessionId: undefined,
  },
);

const emit = defineEmits<{
  select: [sessionId: string];
  delete: [sessionId: string];
  'new-session': [];
  close: [];
  'open-settings': [];
}>();

const { t, locale } = useI18n();
const appStore = useAppStore();
const { chatConfig } = storeToRefs(appStore);
const dataStudioStore = useDataStudioStore();
const { sessions } = storeToRefs(dataStudioStore);
const message = useMessageService();

const pinnedExpanded = ref(true);
const archivedExpanded = ref(false);
const renamingSessionId = ref<string | null>(null);
const nowTick = ref(Date.now());
let tickTimer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  tickTimer = setInterval(() => {
    nowTick.value = Date.now();
  }, 60_000);
});

onBeforeUnmount(() => {
  if (tickTimer) clearInterval(tickTimer);
});

const resolvedActiveSessionId = computed(
  () => props.activeSessionId ?? dataStudioStore.activeSessionId,
);

const partitioned = computed(() => partitionSessions(sessions.value));
const retentionDays = computed(() => chatConfig.value.archiveRetentionDays);

const timeLabels = computed<SessionTimeLabels>(() => ({
  justNow: t('dataStudio.history.justNow'),
  minutesAgo: n => t('dataStudio.history.minutesAgo', { n }),
  yesterday: t('dataStudio.history.yesterday'),
}));

const retentionPolicyCaption = computed(() =>
  retentionDays.value > 0
    ? t('dataStudio.history.archiveRetentionCaption', { days: retentionDays.value })
    : t('dataStudio.history.archiveRetentionDisabledCaption'),
);

const getDisplayTitle = (session: AgentSession): string =>
  resolveSessionDisplayTitle(session, t('dataStudio.history.newChat'));

const formatRelativeTime = (timestampMs: number): string =>
  formatSessionRelativeTime(timestampMs, nowTick.value, String(locale.value), timeLabels.value);

const formatFullTime = (timestampMs: number): string =>
  formatSessionFullTimestamp(timestampMs, String(locale.value));

const formatArchivedTime = (session: AgentSession): string => {
  const archivedAt = session.archived_at ?? 0;
  if (!archivedAt) return '';
  const remainingDays = getArchiveRemainingDays(archivedAt, retentionDays.value, nowTick.value);
  if (remainingDays === null) {
    return formatRelativeTime(archivedAt);
  }
  if (remainingDays === 0) {
    return t('dataStudio.history.deletesToday');
  }
  return t('dataStudio.history.deletesInDays', { days: remainingDays });
};

const formatArchivedTooltip = (session: AgentSession): string => {
  const archivedAt = session.archived_at ?? 0;
  if (!archivedAt) return '';
  const archivedStr = formatFullTime(archivedAt);
  const deleteAt = getArchiveDeletionTimestamp(archivedAt, retentionDays.value);
  if (deleteAt === null) {
    return t('dataStudio.history.archivedTooltip', { archived: archivedStr });
  }
  return t('dataStudio.history.archivedWithDeleteTooltip', {
    archived: archivedStr,
    deletes: formatFullTime(deleteAt),
  });
};

const handleTogglePin = async (sessionId: string) => {
  try {
    await dataStudioStore.togglePinSession(sessionId);
  } catch (err) {
    message.error(String(err));
  }
};

const handleArchive = async (sessionId: string) => {
  try {
    await dataStudioStore.archiveSession(sessionId);
  } catch (err) {
    message.error(String(err));
  }
};

const handleUnarchive = async (sessionId: string) => {
  try {
    await dataStudioStore.unarchiveSession(sessionId);
  } catch (err) {
    message.error(String(err));
  }
};

const handleCommitRename = async (session: AgentSession, rawValue: string) => {
  renamingSessionId.value = null;
  const normalized = normalizeCustomTitle(rawValue);
  if (!normalized) return;
  if (session.title_customized && normalized === session.title) return;
  try {
    await dataStudioStore.renameSession(session.id, normalized, true);
  } catch (err) {
    message.error(String(err));
  }
};
</script>

<style scoped>
.history-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.history-panel--overlay {
  background: hsl(var(--background));
}

.overlay-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  padding: 0 12px;
  border-bottom: 1px solid hsl(var(--border));
  flex-shrink: 0;
}

.overlay-title {
  font-size: var(--font-size-title);
  font-weight: 600;
  color: hsl(var(--foreground));
}

.sidebar-top-action {
  padding: 8px 8px 6px;
  flex-shrink: 0;
}

.new-chat-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: hsl(var(--foreground));
  cursor: pointer;
  text-align: left;
  outline: none;
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    transform 120ms cubic-bezier(0.22, 1, 0.36, 1);
}

.new-chat-btn:hover {
  background: hsl(var(--muted));
}

.new-chat-btn:active {
  transform: scale(0.985);
}

.new-chat-btn:focus-visible {
  border-color: hsl(var(--ring));
}

.new-chat-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 9999px;
  flex-shrink: 0;
  background: hsl(var(--foreground) / 0.1);
  color: hsl(var(--foreground) / 0.8);
  transition:
    background-color 150ms ease,
    color 150ms ease,
    transform 160ms cubic-bezier(0.16, 1, 0.3, 1);
}

.new-chat-btn:hover .new-chat-icon {
  background: hsl(var(--foreground) / 0.15);
  color: hsl(var(--foreground));
  transform: scale(1.06);
}

.new-chat-label {
  font-size: var(--font-size-body);
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-sections {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.session-section {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.session-section--archived {
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid hsl(var(--border));
}

.section-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px 6px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
  text-align: left;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.section-toggle:hover {
  background: hsl(var(--muted) / 0.6);
  color: hsl(var(--foreground));
}

.section-heading {
  display: flex;
  align-items: center;
  padding: 4px 6px;
  color: hsl(var(--muted-foreground));
}

.section-label {
  font-size: var(--font-size-dense);
  font-weight: 500;
  line-height: 1.4;
}

.section-count {
  margin-left: auto;
  font-size: var(--font-size-caption);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: hsl(var(--muted-foreground));
}

.section-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.empty-hint {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  text-align: center;
  padding: 20px 8px;
}

.section-header-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.section-header-row .section-toggle {
  flex: 1;
  min-width: 0;
}

.section-chevron {
  transform: rotate(0deg);
  transition: transform 200ms cubic-bezier(0.16, 1, 0.3, 1);
}

.section-chevron--open {
  transform: rotate(90deg);
}

.section-collapse-body {
  flex-shrink: 0;
}

.section-collapse-enter-active {
  transition:
    height 220ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 170ms ease;
}

.section-collapse-leave-active {
  transition:
    height 165ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 120ms ease;
}

.section-settings-btn {
  flex-shrink: 0;
  color: hsl(var(--muted-foreground));
  transition:
    background-color 140ms ease,
    color 140ms ease,
    transform 120ms cubic-bezier(0.22, 1, 0.36, 1);
}

.section-settings-btn:hover {
  color: hsl(var(--foreground));
}

.section-settings-btn:active {
  transform: scale(0.92);
}

.section-settings-icon {
  transition: transform 220ms cubic-bezier(0.16, 1, 0.3, 1);
}

.section-settings-btn:hover .section-settings-icon {
  transform: rotate(30deg);
}

/* Smooth conversation list enter/leave/reorder transitions */
.session-row-list-move {
  transition: transform 220ms cubic-bezier(0.16, 1, 0.3, 1);
}

.session-row-list-enter-active {
  transition:
    opacity 180ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 180ms cubic-bezier(0.16, 1, 0.3, 1);
}

.session-row-list-leave-active {
  transition:
    opacity 130ms ease,
    transform 130ms ease;
}

.session-row-list-enter-from {
  opacity: 0;
  transform: translateY(-4px);
}

.session-row-list-leave-to {
  opacity: 0;
  transform: translateX(-8px);
}

@media (prefers-reduced-motion: reduce) {
  .new-chat-btn,
  .new-chat-icon,
  .section-chevron,
  .section-collapse-enter-active,
  .section-collapse-leave-active,
  .section-settings-btn,
  .section-settings-icon,
  .session-row-list-move,
  .session-row-list-enter-active,
  .session-row-list-leave-active {
    transition-duration: 0.01ms !important;
  }
}
</style>
