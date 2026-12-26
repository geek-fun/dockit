<template>
  <PaidGate feature="ai" class="h-full w-full">
    <Teleport to="#app-main-bar-leading" defer>
      <TooltipProvider :delay-duration="300" disable-hoverable-content>
        <Tooltip>
          <TooltipTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="sidebar-toggle-btn text-muted-foreground shrink-0 h-8 w-8 hover:text-foreground"
              :aria-expanded="sidebarOpen"
              aria-controls="data-studio-sidebar"
              :data-navigation-back="compactTouch && sidebarOpen ? '' : undefined"
              :aria-label="sidebarLabel"
              @click="dataStudioStore.toggleSidebar()"
            >
              <span
                aria-hidden="true"
                class="h-4 w-4 sidebar-toggle-icon"
                :class="sidebarOpen ? 'i-lucide-panel-left-close' : 'i-lucide-panel-left-open'"
              />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{{ sidebarLabel }}</TooltipContent>
        </Tooltip>

        <div class="flex-1 h-full min-w-1" :data-tauri-drag-region="isMobile ? undefined : ''" />

        <div class="flex shrink-0 gap-0.5 items-center">
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                ref="searchToggle"
                type="button"
                variant="ghost"
                size="icon"
                class="text-muted-foreground shrink-0 h-8 w-8 hover:text-foreground"
                :class="{ 'bg-accent text-foreground': sidebarSearchOpen }"
                :aria-label="$t('dataStudio.history.search')"
                :aria-expanded="sidebarSearchOpen"
                :aria-controls="sidebarSearchOpen ? searchInputId : undefined"
                @click="toggleConversationSearch"
              >
                <span aria-hidden="true" class="i-lucide-search h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{{ $t('dataStudio.history.search') }}</TooltipContent>
          </Tooltip>
          <Teleport defer to="#studio-navigation" :disabled="!compactTouch">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="text-muted-foreground shrink-0 h-8 w-8 hover:text-foreground"
                  :class="
                    !canNavigateBack &&
                    'opacity-40 cursor-not-allowed hover:bg-transparent hover:text-muted-foreground'
                  "
                  :aria-label="$t('dataStudio.history.back')"
                  :aria-disabled="!canNavigateBack || undefined"
                  @click="goBack"
                >
                  <span aria-hidden="true" class="i-lucide-chevron-left h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {{ $t('dataStudio.history.back') }} ({{ backShortcut }})
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="text-muted-foreground shrink-0 h-8 w-8 hover:text-foreground"
                  :class="
                    !canNavigateForward &&
                    'opacity-40 cursor-not-allowed hover:bg-transparent hover:text-muted-foreground'
                  "
                  :aria-label="$t('dataStudio.history.forward')"
                  :aria-disabled="!canNavigateForward || undefined"
                  @click="goForward"
                >
                  <span aria-hidden="true" class="i-lucide-chevron-right h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {{ $t('dataStudio.history.forward') }} ({{ forwardShortcut }})
              </TooltipContent>
            </Tooltip>
          </Teleport>
        </div>
      </TooltipProvider>
    </Teleport>

    <Teleport to="#app-main-bar-title" defer>
      <Transition name="title-swap" mode="out-in">
        <div
          :key="activeSession?.id ?? '__new__'"
          class="top-header-title-wrap"
          :data-tauri-drag-region="isMobile ? undefined : ''"
        >
          <Transition name="pin-pop">
            <span
              v-if="activeSession?.pinned_at"
              aria-hidden="true"
              class="i-lucide-pin h-3.5 w-3.5 shrink-0 text-muted-foreground"
            />
          </Transition>
          <h1
            class="top-header-title"
            :title="activeSessionTitle"
            :data-tauri-drag-region="isMobile ? undefined : ''"
          >
            {{ activeSessionTitle }}
          </h1>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="#app-main-bar-actions" defer>
      <Transition name="fade-scale">
        <div v-if="isLoading && !isActiveArchived" class="top-header-actions">
          <TooltipProvider :delay-duration="300">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="text-destructive h-8 w-8 hover:text-destructive active:scale-95 transition-transform"
                  :aria-label="$t('dataStudio.agent.stop')"
                  @click="cancelSession"
                >
                  <span aria-hidden="true" class="i-carbon-stop-filled h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {{ $t('dataStudio.agent.stop') }}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </Transition>
    </Teleport>

    <div class="data-studio-container bg-chrome">
      <div
        class="data-studio-body bg-chrome"
        :class="{ 'data-studio-body--collapsed': !sidebarOpen }"
      >
        <aside
          id="data-studio-sidebar"
          class="data-studio-sidebar bg-chrome"
          :class="{ drawer: compactTouch }"
          :aria-hidden="!sidebarOpen"
          :inert="!sidebarOpen || undefined"
          :aria-label="$t('dataStudio.history.sidebarLabel')"
        >
          <div v-show="compactTouch" id="studio-navigation" class="studio-navigation" />
          <SessionHistoryPanel
            ref="historyPanel"
            :search-open="sidebarSearchOpen"
            :search-input-id="searchInputId"
            class="data-studio-history"
            mode="sidebar"
            :active-session-id="dataStudioStore.activeSessionId"
            @update:search-open="dataStudioStore.setSidebarSearchOpen"
            @select="switchSession"
            @delete="requestDeleteSession"
            @new-session="startNewSession"
            @open-settings="openAiSettings"
            @focus-search-toggle="focusSearchToggle"
          />
        </aside>

        <button
          v-if="compactTouch && sidebarOpen"
          type="button"
          class="drawer-dismiss"
          :aria-label="sidebarLabel"
          @click="closeCompactHistory"
        />
        <section class="data-studio-main bg-background" :inert="compactTouch && sidebarOpen">
          <!-- Archived conversation banner -->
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
            <div v-if="isActiveArchived" class="archived-banner-wrap">
              <div class="archived-banner" role="status">
                <div class="archived-banner-info">
                  <span
                    aria-hidden="true"
                    class="i-lucide-archive h-4 w-4 shrink-0 text-warning-text"
                  />
                  <span class="archived-banner-text">{{ archivedBannerMessage }}</span>
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  class="gap-1.5 shrink-0 active:scale-95 transition-transform"
                  @click="unarchiveActive"
                >
                  <span aria-hidden="true" class="i-lucide-archive-arrow-up h-3.5 w-3.5" />
                  <span>{{ $t('dataStudio.history.unarchive') }}</span>
                </Button>
              </div>
            </div>
          </Transition>

          <!-- Conversation Area using unified ChatPanel -->
          <div class="data-studio-conversation">
            <ChatPanel
              :messages="messages"
              :is-loading="isLoading"
              :error="error"
              :empty-hint="emptyHint"
              :input-placeholder="$t('dataStudio.inputPlaceholder')"
              :disabled="isActiveArchived"
              :disabled-placeholder="$t('dataStudio.history.archivedInputPlaceholder')"
              :session-id="activeSession?.id ?? null"
              :session-model-id="activeSession?.model_id"
              :context-settings="lastSettings ?? undefined"
              :progress="
                activeSession ? dataStudioStore.getSessionProgress(activeSession.id) : null
              "
              :stop-reason="activeSession?.stopReason ?? null"
              :stop-message="activeSession?.stopMessage ?? null"
              feature="dataStudio"
              compact
              @send="sendMessage"
              @stop-loop="cancelSession"
              @confirm-tool-call="handleConfirmation"
              @model-change="onModelChange"
              @model-picker-open="syncAllProviderModels"
            >
              <template #toolbar-left>
                <div class="toolbox-row-prepend">
                  <!-- Connected source chips -->
                  <TransitionGroup name="chip-list" @before-leave="disableLeavingSourceChip">
                    <button
                      v-for="{ source, sessionId } in sourceChips"
                      :key="`${sessionId}:${source.sourceId}`"
                      class="source-chip ui-pressable"
                      :disabled="isActiveArchived"
                      :title="$t('dataStudio.modifySource.title')"
                      @click="openModifyModal(sessionId, source.sourceId)"
                    >
                      <span class="i-carbon-data-base h-3.5 w-3.5 shrink-0" />
                      <span class="source-chip-name">{{ source.alias }}</span>
                      <span class="source-chip-edit i-carbon-settings h-3 w-3" />
                    </button>
                  </TransitionGroup>

                  <!-- Add source dropdown -->
                  <div ref="addSourcePickerRef" class="add-source-picker">
                    <button
                      class="icon-button-sm ui-pressable"
                      :disabled="isActiveArchived"
                      :aria-expanded="addSourceOpen"
                      :title="$t('dataStudio.addSource.title')"
                      @click.stop="!isActiveArchived && (addSourceOpen = !addSourceOpen)"
                    >
                      <span class="i-carbon-add-alt h-4 w-4" />
                    </button>

                    <Transition name="menu-rise">
                      <div v-if="addSourceOpen" class="add-source-menu" @click.stop>
                        <!-- Header -->
                        <div class="add-source-menu-title">
                          {{ $t('dataStudio.addSource.selectConnection') }}
                        </div>

                        <!-- Search -->
                        <div class="add-source-search-wrap">
                          <SearchInput
                            v-model="addSourceQuery"
                            class="w-full"
                            :placeholder="$t('dataStudio.addSource.searchPlaceholder')"
                            :aria-label="$t('dataStudio.addSource.searchPlaceholder')"
                            autocomplete="off"
                            @keydown.esc.stop="resetAddSourceState()"
                          />
                        </div>

                        <!-- Connection list -->
                        <div class="add-source-list">
                          <button
                            v-for="conn in filteredAddConnections"
                            :key="String(conn.id)"
                            class="add-source-item ui-pressable"
                            :class="{
                              'add-source-item--selected': addSourceSelectedId === String(conn.id),
                            }"
                            @click="selectAddConnection(conn)"
                          >
                            <div class="add-source-item-icon">
                              <img
                                :src="getConnectionIcon(conn.type)"
                                class="h-4 w-4 object-contain"
                                :alt="conn.type"
                              />
                            </div>
                            <div class="add-source-item-info">
                              <span class="add-source-item-name">{{ conn.name }}</span>
                              <span class="add-source-item-meta">
                                {{ getConnectionMeta(conn) }}
                              </span>
                            </div>
                            <span
                              v-if="addSourceSelectedId === String(conn.id)"
                              class="i-carbon-checkmark h-3.5 w-3.5 text-foreground ml-auto shrink-0"
                            />
                          </button>
                          <div v-if="filteredAddConnections.length === 0" class="add-source-empty">
                            {{ $t('dataStudio.addSource.noConnections') }}
                          </div>
                        </div>

                        <!-- Permissions panel (shown after a connection is selected) -->
                        <div v-if="addSourceSelectedId" class="add-source-permissions">
                          <div class="add-source-permissions-header">
                            <span class="i-carbon-security h-3.5 w-3.5" />
                            <span class="text-xs font-semibold">
                              {{ $t('dataStudio.modifySource.accessPermissions') }}
                            </span>
                          </div>
                          <div class="add-source-mode-row">
                            <button
                              :class="[
                                'mode-btn ui-pressable',
                                addSourceMode === 'Ask' && 'mode-btn--active',
                              ]"
                              @click="addSourceMode = 'Ask'"
                            >
                              <span class="i-carbon-locked h-3.5 w-3.5" />
                              <span>{{ $t('aiPermissions.conversationReadOnly') }}</span>
                            </button>
                            <button
                              :class="[
                                'mode-btn ui-pressable',
                                addSourceMode === 'Inherit' && 'mode-btn--active',
                              ]"
                              @click="addSourceMode = 'Inherit'"
                            >
                              <span class="i-carbon-link h-3.5 w-3.5" />
                              <span>{{ $t('dataStudio.modifySource.inheritTitle') }}</span>
                            </button>
                          </div>
                        </div>

                        <!-- Footer -->
                        <div class="add-source-footer">
                          <span class="add-source-count">
                            {{
                              $t('dataStudio.addSource.connectionsFound', {
                                count: filteredAddConnections.length,
                              })
                            }}
                          </span>
                          <button
                            class="add-source-connect-btn ui-pressable"
                            :disabled="!addSourceSelectedId || addingSource"
                            @click="confirmAddSource"
                          >
                            <span class="i-carbon-data-connected h-3.5 w-3.5" />
                            {{ $t('dataStudio.addSource.connectSource') }}
                          </button>
                        </div>
                      </div>
                    </Transition>
                  </div>

                  <!-- Permission mode picker -->
                  <div class="permission-picker">
                    <button
                      ref="permissionTrigger"
                      class="permission-trigger ui-pressable"
                      :disabled="activeSessionSources.length === 0 || isActiveArchived"
                      :aria-expanded="permissionMenuOpen"
                      :title="$t('dataStudio.modifySource.accessPermissions')"
                      @click.stop="togglePermissionMenu"
                    >
                      <span
                        class="h-4 w-4 permission-trigger-icon"
                        :class="
                          sessionPermissionsMode === 'Auto'
                            ? 'i-carbon-unlocked'
                            : 'i-carbon-locked'
                        "
                      />
                      <span class="permission-trigger-label">
                        {{
                          sessionPermissionsMode === 'Auto'
                            ? $t('dataStudio.modifySource.modeFull')
                            : $t('dataStudio.modifySource.modeDefault')
                        }}
                      </span>
                      <span class="i-carbon-chevron-down h-3 w-3 permission-trigger-chevron" />
                    </button>
                    <Transition name="menu-rise">
                      <div
                        v-show="permissionMenuOpen"
                        class="permission-menu"
                        :inert="!permissionMenuOpen"
                      >
                        <div class="permission-menu-title">
                          {{ $t('dataStudio.modifySource.approvalMode') }}
                        </div>
                        <button
                          class="permission-menu-item ui-pressable"
                          :class="{
                            'permission-menu-item--active': sessionPermissionsMode === 'Ask',
                          }"
                          :title="$t('dataStudio.modifySource.askHelp')"
                          @click="setAutoMode(false)"
                        >
                          <span class="i-carbon-locked h-4 w-4 permission-menu-icon" />
                          <span class="permission-menu-label">
                            {{ $t('dataStudio.modifySource.modeDefault') }}
                          </span>
                          <span
                            v-if="sessionPermissionsMode === 'Ask'"
                            class="i-carbon-checkmark h-3.5 w-3.5 permission-check"
                          />
                        </button>
                        <button
                          class="permission-menu-item ui-pressable"
                          :class="{
                            'permission-menu-item--active': sessionPermissionsMode === 'Auto',
                          }"
                          :title="$t('dataStudio.modifySource.autoHelp')"
                          @click="setAutoMode(true)"
                        >
                          <span class="i-carbon-unlocked h-4 w-4 permission-menu-icon" />
                          <span class="permission-menu-label">
                            {{ $t('dataStudio.modifySource.modeFull') }}
                          </span>
                          <span
                            v-if="sessionPermissionsMode === 'Auto'"
                            class="i-carbon-checkmark h-3.5 w-3.5 permission-check"
                          />
                        </button>
                      </div>
                    </Transition>
                  </div>
                </div>
              </template>
              <template #empty>
                <div class="empty-state-icon">
                  <span class="i-carbon-ibm-watsonx-assistant h-12 w-12 opacity-20" />
                </div>
                <p class="text-sm text-muted-foreground mt-4">{{ emptyHint }}</p>
              </template>
            </ChatPanel>
          </div>
        </section>
      </div>

      <!-- Modals -->
      <ModifySourceModal
        v-if="sourceToModify"
        v-model:open="showModifyModal"
        :session-id="sourceToModify.sessionId"
        :source-id="sourceToModify.sourceId"
      />
      <DeleteSessionDialog
        :open="Boolean(pendingDeleteSession)"
        :session-title="pendingDeleteTitle"
        :delete-session="deleteSelectedSession"
        @update:open="open => !open && (pendingDeleteSessionId = null)"
      />
    </div>
  </PaidGate>
</template>

<script setup lang="ts">
import { compactTouch } from '@/mobile/viewport';
import { isMobile } from '@/mobile/platform';
import { isTauri } from '@tauri-apps/api/core';
import { platform } from '@tauri-apps/plugin-os';
import { ref, computed, nextTick, watch, onMounted, onBeforeUnmount } from 'vue';
import { storeToRefs } from 'pinia';
import { useRouter } from 'vue-router';
import { onClickOutside, useEventListener } from '@vueuse/core';
import {
  collapseTransitionHooks,
  getArchiveRemainingDays,
  resolveSessionDisplayTitle,
} from '@/common';
import { useAppStore, useEntitlementStore } from '@/store';
import { PaidGate } from '@/components/upgrade';
import { useConnectionStore, DatabaseType, type Connection } from '@/store/connectionStore';
import { useDataStudioStore } from '@/store/dataStudioStore';
import { useDataStudioChatAgent } from '@/composables';
import { useMessageService } from '@/composables';
import { useLang } from '@/lang';
import ChatPanel from '@/components/chat-panel.vue';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import DeleteSessionDialog from './components/delete-session-dialog.vue';
import ModifySourceModal from './components/modify-source-modal.vue';
import SessionHistoryPanel from './components/session-history-panel.vue';
import dynamoDB from '@/assets/svg/dynamoDB.svg?url';
import elasticsearch from '@/assets/svg/elasticsearch.svg?url';
import opensearch from '@/assets/svg/db-opensearch.svg?url';
import easysearch from '@/assets/svg/easysearch.svg?url';
import mongodb from '@/assets/svg/mongodb.svg?url';

const AGENT_SUPPORTED_TYPES = new Set([
  DatabaseType.ELASTICSEARCH,
  DatabaseType.OPENSEARCH,
  DatabaseType.EASYSEARCH,
  DatabaseType.DYNAMODB,
  DatabaseType.MONGODB,
]);

const router = useRouter();
const appStore = useAppStore();
const { llmSettings, chatConfig } = storeToRefs(appStore);
const connectionStore = useConnectionStore();
const { connections } = storeToRefs(connectionStore);
const entitlementStore = useEntitlementStore();
const dataStudioStore = useDataStudioStore();
const {
  attachedSources,
  activeSession,
  sidebarOpen,
  sidebarSearchOpen,
  sessions,
  canNavigateBack,
  canNavigateForward,
} = storeToRefs(dataStudioStore);
const message = useMessageService();
const lang = useLang();

const isMac = isTauri()
  ? platform() === 'macos'
  : typeof navigator !== 'undefined' && navigator.platform.toUpperCase().includes('MAC');
const backShortcut = isMac ? '⌘[' : 'Alt+←';
const forwardShortcut = isMac ? '⌘]' : 'Alt+→';
const sidebarLabel = computed(() =>
  sidebarOpen.value
    ? lang.t('dataStudio.history.collapseSidebar')
    : lang.t('dataStudio.history.expandSidebar'),
);

const searchInputId = 'data-studio-conversation-search';
const searchToggle = ref<InstanceType<typeof Button> | null>(null);
const historyPanel = ref<InstanceType<typeof SessionHistoryPanel> | null>(null);

const toggleConversationSearch = () => {
  if (!sidebarOpen.value) {
    dataStudioStore.setSidebarOpen(true);
    dataStudioStore.setSidebarSearchOpen(true);
    void nextTick(() => historyPanel.value?.focusSearch());
    return;
  }
  dataStudioStore.setSidebarSearchOpen(!sidebarSearchOpen.value);
  if (sidebarSearchOpen.value) void nextTick(() => historyPanel.value?.focusSearch());
};

const focusSearchToggle = () => {
  void nextTick(() => (searchToggle.value?.$el as HTMLButtonElement | undefined)?.focus());
};

const {
  isLoading,
  error,
  messages,
  sendMessage,
  handleConfirmation: rawHandleConfirmation,
  cancelSession,
  activeSessionSources,
  lastSettings,
  initContextSettings,
} = useDataStudioChatAgent();

const handleConfirmation = (
  msgId: string,
  event: {
    toolCallId: string;
    action: 'allow_once' | 'allow_always' | 'deny' | 'deny_always' | 'cancel';
  },
) => {
  rawHandleConfirmation(msgId, event.toolCallId, event.action);
};

const showModifyModal = ref(false);
const sourceToModify = ref<{ sessionId: string; sourceId: string }>();
const permissionTrigger = ref<HTMLButtonElement | null>(null);
const permissionMenuSessionId = ref<string>();
const pendingDeleteSessionId = ref<string | null>(null);

const activeSessionTitle = computed(() =>
  activeSession.value
    ? resolveSessionDisplayTitle(activeSession.value, lang.t('dataStudio.history.newChat'))
    : lang.t('dataStudio.history.newChat'),
);

const isActiveArchived = computed(() => activeSession.value?.archived_at != null);
const permissionMenuOpen = computed(
  () =>
    permissionMenuSessionId.value !== undefined &&
    permissionMenuSessionId.value === activeSession.value?.id &&
    !isActiveArchived.value &&
    activeSessionSources.value.length > 0,
);
const sourceChips = computed(() => {
  const sessionId = activeSession.value?.id;
  return sessionId ? activeSessionSources.value.map(source => ({ source, sessionId })) : [];
});

const archivedBannerMessage = computed(() => {
  const archivedAt = activeSession.value?.archived_at;
  if (!archivedAt) return '';
  const remainingDays = getArchiveRemainingDays(
    archivedAt,
    chatConfig.value.archiveRetentionDays,
    Date.now(),
  );
  if (remainingDays === null) return lang.t('dataStudio.history.archivedBanner');
  if (remainingDays === 0) return lang.t('dataStudio.history.archivedBannerToday');
  if (remainingDays === 1) return lang.t('dataStudio.history.archivedBannerOneDay');
  return lang.t('dataStudio.history.archivedBannerWithDays', { days: remainingDays });
});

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

const addSourceOpen = ref(false);
const addingSource = ref(false);
const addSourceQuery = ref('');
const addSourceSelectedId = ref('');
const addSourceMode = ref<'Ask' | 'Inherit'>('Inherit');
const addSourcePickerRef = ref<HTMLElement | null>(null);

const resetAddSourceState = () => {
  addSourceOpen.value = false;
  addSourceQuery.value = '';
  addSourceSelectedId.value = '';
  addSourceMode.value = 'Inherit';
};

onClickOutside(addSourcePickerRef, resetAddSourceState);

const availableAddConnections = computed(() => {
  const sessionConnIds = new Set(
    activeSessionSources.value.flatMap(s => {
      const attached = attachedSources.value.find(a => a.sourceId === s.sourceId);
      return attached?.kind === 'database'
        ? [(attached as { connectionId: number }).connectionId]
        : [];
    }),
  );
  return connections.value.filter(
    conn =>
      !sessionConnIds.has(conn.id !== undefined ? Number(conn.id) : -1) &&
      AGENT_SUPPORTED_TYPES.has(conn.type as DatabaseType),
  );
});

const filteredAddConnections = computed(() => {
  const q = addSourceQuery.value.toLowerCase().trim();
  return q
    ? availableAddConnections.value.filter(
        c => c.name.toLowerCase().includes(q) || c.type.toLowerCase().includes(q),
      )
    : availableAddConnections.value;
});

const getConnectionIcon = (type: string) => {
  if (type === DatabaseType.DYNAMODB) return dynamoDB;
  if (type === DatabaseType.OPENSEARCH) return opensearch;
  if (type === DatabaseType.EASYSEARCH) return easysearch;
  if (type === DatabaseType.MONGODB) return mongodb;
  return elasticsearch;
};

const getConnectionMeta = (conn: Connection) => {
  if (conn.type === DatabaseType.ELASTICSEARCH) return `Elasticsearch • ${conn.host}`;
  if (conn.type === DatabaseType.OPENSEARCH) return `OpenSearch • ${conn.host}`;
  if (conn.type === DatabaseType.EASYSEARCH) return `EasySearch • ${conn.host}`;
  if (conn.type === DatabaseType.DYNAMODB) return `DynamoDB • ${conn.region}`;
  if (conn.type === DatabaseType.MONGODB) return `MongoDB • ${conn.host}`;
  return String((conn as Connection).type);
};

const selectAddConnection = (conn: Connection) => {
  addSourceSelectedId.value = String(conn.id);
};

const confirmAddSource = async () => {
  if (!addSourceSelectedId.value || addingSource.value) return;
  const conn = connections.value.find(c => String(c.id) === addSourceSelectedId.value);
  if (!conn || conn.id === undefined) return;
  const mode = addSourceMode.value === 'Ask' ? 'custom' : 'inherit';
  addingSource.value = true;
  try {
    const newSource = await dataStudioStore.addDatabaseSourceFromConnection({
      connectionId: Number(conn.id),
      name: conn.name,
      databaseType: conn.type as
        'ELASTICSEARCH' | 'OPENSEARCH' | 'EASYSEARCH' | 'DYNAMODB' | 'MONGODB',
      permissions: { read: true, create: false, update: false, delete: false, manage: false },
    });
    if (!dataStudioStore.activeSession) await dataStudioStore.getOrCreateSession([]);
    const attached = await dataStudioStore.attachSourceToActiveSession(newSource, mode);
    if (!attached) throw new Error(lang.t('dataStudio.addSource.saveFailed'));
    resetAddSourceState();
  } catch (error) {
    message.error(`${lang.t('dataStudio.addSource.saveFailed')} ${String(error)}`);
  } finally {
    addingSource.value = false;
  }
};

const emptyHint = computed(() =>
  activeSessionSources.value.length > 0
    ? lang.t('dataStudio.agent.emptyState')
    : lang.t('dataStudio.agent.noSource'),
);

const sessionPermissionsMode = computed(() => activeSession.value?.permissionsMode ?? 'Ask');

const togglePermissionMenu = () => {
  permissionMenuSessionId.value = permissionMenuOpen.value ? undefined : activeSession.value?.id;
};

const setAutoMode = (auto: boolean) => {
  const sessionId = permissionMenuSessionId.value;
  if (!sessionId || !permissionMenuOpen.value) return;
  permissionMenuSessionId.value = undefined;
  permissionTrigger.value?.focus();
  dataStudioStore
    .setSessionPermissionsMode(sessionId, auto ? 'Auto' : 'Ask')
    .catch(error => message.error(String(error)));
};

const closeOpenMenus = (e: MouseEvent) => {
  const target = e.target as HTMLElement;
  if (!target.closest('.permission-picker')) permissionMenuSessionId.value = undefined;
};

const syncAllProviderModels = () => {
  llmSettings.value.providers
    .filter(provider => provider.enabled)
    .forEach(provider => appStore.syncProviderModels(provider.id).catch(() => {}));
};

const onModelChange = (modelId: string) => {
  const session = activeSession.value;
  if (session && session.archived_at == null) {
    void dataStudioStore
      .setSessionModelId(session.id, modelId)
      .catch(error => message.error(String(error)));
  }
};

const reloadIfIdle = (sessionId: string) => {
  if (!sessionId) return;
  const session = dataStudioStore.sessions.find(item => item.id === sessionId);
  if (session && session.status !== 'running' && session.status !== 'waiting_confirmation') {
    void dataStudioStore.reloadSessionMessages(sessionId);
  }
};

const closeCompactHistory = () => {
  if (compactTouch.value && sidebarOpen.value) {
    dataStudioStore.setSidebarOpen(false);
  }
};
watch(compactTouch, closeCompactHistory, { immediate: true });

const switchSession = (sessionId: string) => {
  closeCompactHistory();
  dataStudioStore.setActiveSession(sessionId);
  reloadIfIdle(sessionId);
};

const goBack = () => {
  if (!canNavigateBack.value) return;
  closeCompactHistory();
  const targetId = dataStudioStore.navigateBack();
  if (targetId !== undefined) reloadIfIdle(targetId);
};

const goForward = () => {
  if (!canNavigateForward.value) return;
  closeCompactHistory();
  const targetId = dataStudioStore.navigateForward();
  if (targetId !== undefined) reloadIfIdle(targetId);
};

const handleNavigationShortcut = (event: KeyboardEvent) => {
  if (!entitlementStore.isLocalUltimate || event.defaultPrevented || event.isComposing) return;
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;

  const isBack = isMac
    ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === '['
    : event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      event.key === 'ArrowLeft';
  const isForward = isMac
    ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === ']'
    : event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      event.key === 'ArrowRight';

  if (isBack && canNavigateBack.value) {
    event.preventDefault();
    goBack();
  } else if (isForward && canNavigateForward.value) {
    event.preventDefault();
    goForward();
  }
};

useEventListener(window, 'keydown', handleNavigationShortcut);

watch([() => activeSession.value?.id, () => activeSession.value?.model_id], () => {
  void initContextSettings(true);
});

watch(
  () => dataStudioStore.activeSessionId,
  sessionId => {
    permissionMenuSessionId.value = undefined;
    showModifyModal.value = false;
    sourceToModify.value = undefined;
    if (sessionId) {
      void dataStudioStore.loadConfirmationRulesFromDb(sessionId).catch(() => {});
    }
  },
);

const requestDeleteSession = (sessionId: string) => {
  pendingDeleteSessionId.value = sessionId;
};

const deleteSelectedSession = async () => {
  if (pendingDeleteSessionId.value) {
    await dataStudioStore.removeSession(pendingDeleteSessionId.value);
  }
};

const unarchiveActive = async () => {
  const sessionId = activeSession.value?.id;
  if (!sessionId) return;
  try {
    await dataStudioStore.unarchiveSession(sessionId);
  } catch (err) {
    message.error(String(err));
  }
};

const startNewSession = () => {
  closeCompactHistory();
  dataStudioStore.setActiveSession('');
};

const openAiSettings = () => {
  void router.push({ path: '/setting', query: { tab: 'AI' } });
};

const disableLeavingSourceChip = (element: Element) => {
  if (element instanceof HTMLButtonElement) element.inert = true;
};

const openModifyModal = (sessionId: string, sourceId: string) => {
  if (
    activeSession.value?.id !== sessionId ||
    isActiveArchived.value ||
    !activeSessionSources.value.some(source => source.sourceId === sourceId)
  )
    return;
  sourceToModify.value = { sessionId, sourceId };
  showModifyModal.value = true;
};

onMounted(async () => {
  await dataStudioStore.migrateFromLocalStorage();
  await Promise.all([dataStudioStore.loadSessions(), connectionStore.fetchConnections()]);
  await dataStudioStore.loadAttachedSourcesFromDb();
  if (dataStudioStore.activeSessionId) {
    await dataStudioStore.loadConfirmationRulesFromDb(dataStudioStore.activeSessionId);
  }
  document.addEventListener('click', closeOpenMenus);
  await initContextSettings();
});

onBeforeUnmount(() => {
  document.removeEventListener('click', closeOpenMenus);
});
</script>

<style scoped>
.data-studio-container {
  position: relative;
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.top-header-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.top-header-title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: hsl(var(--foreground));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin: 0;
  user-select: none;
}

.sidebar-toggle-btn {
  transition:
    background-color 140ms ease,
    color 140ms ease;
}

.top-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.data-studio-body {
  --workspace-sidebar-width: var(--conversation-sidebar-width, 232px);
  --workspace-sidebar-motion: 320ms cubic-bezier(0.32, 0, 0.24, 1);
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: var(--workspace-sidebar-width) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  overflow: hidden;
  transition: grid-template-columns var(--workspace-sidebar-motion);
}

.data-studio-body--collapsed {
  --workspace-sidebar-width: 0px;
  --workspace-sidebar-motion: 280ms cubic-bezier(0.32, 0, 0.24, 1);
}

.data-studio-sidebar {
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.data-studio-sidebar.drawer {
  flex-direction: column;
  --conversation-sidebar-width: 100%;
}
.drawer .data-studio-history {
  flex: 1;
  min-height: 0;
  height: auto;
}
.studio-navigation {
  flex: none;
  display: flex;
  gap: 4px;
  padding-inline: 8px;
  border-bottom: 1px solid hsl(var(--border));
}
.studio-navigation button {
  width: 44px;
  height: 44px;
}
.drawer-dismiss {
  position: absolute;
  inset: 0;
  z-index: 1;
  border: 0;
  background: hsl(var(--foreground) / 0.15);
}

.data-studio-history {
  width: var(--conversation-sidebar-width, 232px);
  min-width: var(--conversation-sidebar-width, 232px);
  transition: opacity var(--workspace-sidebar-motion);
}

.data-studio-body--collapsed .data-studio-history {
  opacity: 0;
}

.data-studio-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-left: 1px solid var(--workspace-divider);
  border-bottom-left-radius: var(--radius);
  transition: border-bottom-left-radius var(--workspace-sidebar-motion);
}

.data-studio-body--collapsed .data-studio-main {
  border-left-width: 0;
  border-bottom-left-radius: 0;
}

.archived-banner-wrap {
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

.archived-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  border-bottom: 1px solid hsl(var(--warning) / 0.35);
  background: hsl(var(--warning) / 0.12);
}

/* Header title swap, pin pop, and stop button transitions */
.title-swap-enter-active {
  transition:
    opacity 160ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 160ms cubic-bezier(0.16, 1, 0.3, 1);
}

.title-swap-leave-active {
  transition:
    opacity 110ms ease,
    transform 110ms ease;
}

.title-swap-enter-from {
  opacity: 0;
  transform: translateY(4px);
}

.title-swap-leave-to {
  opacity: 0;
  transform: translateY(-3px);
}

.pin-pop-enter-active {
  transition:
    opacity 160ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 160ms cubic-bezier(0.16, 1, 0.3, 1);
}

.pin-pop-leave-active {
  transition:
    opacity 110ms ease,
    transform 110ms ease;
}

.pin-pop-enter-from,
.pin-pop-leave-to {
  opacity: 0;
  transform: scale(0.75);
}

.fade-scale-enter-active {
  transition:
    opacity 160ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 160ms cubic-bezier(0.16, 1, 0.3, 1);
}

.fade-scale-leave-active {
  transition:
    opacity 120ms ease,
    transform 120ms ease;
}

.fade-scale-enter-from,
.fade-scale-leave-to {
  opacity: 0;
  transform: scale(0.9);
}

@media (prefers-reduced-motion: reduce) {
  .data-studio-body {
    --workspace-sidebar-motion: 0ms;
  }

  .banner-collapse-enter-active,
  .banner-collapse-leave-active,
  .sidebar-toggle-btn,
  .title-swap-enter-active,
  .title-swap-leave-active,
  .pin-pop-enter-active,
  .pin-pop-leave-active,
  .fade-scale-enter-active,
  .fade-scale-leave-active,
  .chip-list-enter-active,
  .chip-list-leave-active,
  .icon-button-sm,
  .permission-trigger,
  .permission-trigger-icon,
  .permission-trigger-chevron,
  .permission-menu-item,
  .source-chip,
  .source-chip-edit,
  .add-source-item,
  .mode-btn,
  .add-source-connect-btn {
    transition-duration: 0.01ms !important;
  }

  .permission-check,
  .menu-rise-enter-active,
  .menu-rise-leave-active {
    animation: none !important;
  }
}

.archived-banner-info {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.archived-banner-text {
  font-size: var(--font-size-dense);
  font-weight: 500;
  color: hsl(var(--warning-text));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.data-studio-conversation {
  flex: 1;
  padding: 16px 0 16px 20px;
  display: flex;
  flex-direction: column;
  position: relative;
  min-height: 0;
}

.toolbox-row-prepend {
  display: flex;
  align-items: center;
  gap: 6px;
}

.icon-button-sm {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
  transition:
    background-color 150ms ease-out,
    color 150ms ease-out;
}

.icon-button-sm:hover:not(:disabled) {
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}

.icon-button-sm:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* Permission mode picker */
.permission-picker {
  position: relative;
}

.permission-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: 9999px;
  border: 1px solid hsl(var(--border));
  background: hsl(var(--muted) / 0.5);
  color: hsl(var(--foreground));
  font-size: var(--font-size-dense);
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 150ms ease-out,
    border-color 150ms ease-out,
    color 150ms ease-out;
}

.permission-trigger:hover {
  background: hsl(var(--muted));
}

.permission-trigger:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.permission-trigger:disabled:hover {
  background: transparent;
}

.permission-trigger-icon {
  transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1);
}

.permission-trigger-label {
  font-size: var(--font-size-dense);
  color: hsl(var(--foreground));
}

.permission-trigger-chevron {
  color: hsl(var(--muted-foreground));
  flex-shrink: 0;
  transition: transform 0.2s ease;
}

.permission-picker .permission-trigger[aria-expanded='true'] .permission-trigger-chevron {
  transform: rotate(180deg);
}

.permission-menu {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 50;
  background: hsl(var(--popover));
  border: 1px solid hsl(var(--border));
  border-radius: 10px;
  padding: 6px;
  min-width: 180px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  transform-origin: bottom left;
}

.permission-menu-title {
  font-size: var(--font-size-dense);
  font-weight: 600;
  color: hsl(var(--muted-foreground));
  text-transform: uppercase;
  letter-spacing: 0.06em;
  padding: 4px 10px 6px;
}

.permission-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: hsl(var(--foreground));
  cursor: pointer;
  text-align: left;
  transition: background 0.12s;
}

.permission-menu-item:hover {
  background: hsl(var(--muted));
}

.permission-menu-icon {
  flex-shrink: 0;
  color: hsl(var(--muted-foreground));
}

.permission-menu-item--active .permission-menu-icon {
  color: hsl(var(--foreground));
}

.permission-menu-label {
  flex: 1;
  font-size: var(--font-size-body);
  font-weight: 500;
}

.permission-check {
  color: hsl(var(--foreground));
  flex-shrink: 0;
  animation: check-pop 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes check-pop {
  from {
    opacity: 0;
    transform: scale(0.4);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.empty-state-icon {
  display: flex;
  align-items: center;
  justify-content: center;
}

/* Source chips */
.source-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 7px;
  border-radius: 9999px;
  border: 1px solid hsl(var(--border));
  background: hsl(var(--muted) / 0.5);
  color: hsl(var(--muted-foreground));
  font-size: var(--font-size-dense);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  max-width: 120px;
  transition:
    border-color 150ms ease-out,
    background-color 150ms ease-out,
    color 150ms ease-out;
}

.source-chip:hover:not(:disabled) {
  border-color: hsl(var(--foreground) / 0.3);
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}

.source-chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.source-chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.source-chip-edit {
  flex-shrink: 0;
  opacity: 0.6;
  transition: opacity 0.15s;
}

.source-chip:hover .source-chip-edit {
  opacity: 1;
}

/* Add-source dropdown */
.add-source-picker {
  position: relative;
}

.add-source-menu {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 50;
  background: hsl(var(--popover));
  border: 1px solid hsl(var(--border));
  border-radius: 10px;
  width: 280px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  overflow: hidden;
  transform-origin: bottom left;
}

.add-source-menu-title {
  font-size: var(--font-size-dense);
  font-weight: 600;
  color: hsl(var(--muted-foreground));
  text-transform: uppercase;
  letter-spacing: 0.06em;
  padding: 10px 12px 6px;
}

.add-source-search-wrap {
  padding: 0 12px 8px;
}

.add-source-list {
  max-height: 200px;
  overflow-y: auto;
  border-top: 1px solid hsl(var(--border));
}

.add-source-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 12px;
  background: transparent;
  border: none;
  border-bottom: 1px solid hsl(var(--border) / 0.5);
  cursor: pointer;
  text-align: left;
  transition: background 0.12s;
}

.add-source-item:last-child {
  border-bottom: none;
}

.add-source-item:hover {
  background: hsl(var(--muted));
}

.add-source-item--selected {
  background: hsl(var(--muted));
}

.add-source-item-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid hsl(var(--border));
  background: hsl(var(--muted));
  flex-shrink: 0;
}

.add-source-item-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.add-source-item-name {
  font-size: var(--font-size-body);
  font-weight: 500;
  color: hsl(var(--foreground));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.add-source-item-meta {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.add-source-empty {
  padding: 16px 12px;
  font-size: var(--font-size-body);
  color: hsl(var(--muted-foreground));
  text-align: center;
}

.add-source-permissions {
  border-top: 1px solid hsl(var(--border));
  background: hsl(var(--muted) / 0.3);
}

.add-source-permissions-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px 4px;
  color: hsl(var(--muted-foreground));
}

.add-source-mode-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding: 4px 12px 8px;
}

.mode-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid hsl(var(--border));
  background: transparent;
  color: hsl(var(--muted-foreground));
  font-size: var(--font-size-dense);
  font-weight: 500;
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    background-color 120ms ease-out,
    color 120ms ease-out;
}

.mode-btn:hover {
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}

.mode-btn--active {
  background: hsl(var(--primary) / 0.08);
  border-color: hsl(var(--primary) / 0.4);
  color: hsl(var(--primary));
}

.add-source-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-top: 1px solid hsl(var(--border));
  background: hsl(var(--muted) / 0.2);
}

.add-source-count {
  font-size: var(--font-size-dense);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: hsl(var(--muted-foreground));
}

.add-source-connect-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 6px;
  border: none;
  background: hsl(var(--primary));
  color: hsl(var(--primary-foreground));
  font-size: var(--font-size-dense);
  font-weight: 500;
  cursor: pointer;
  transition: opacity 0.15s;
}

.add-source-connect-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.add-source-connect-btn:not(:disabled):hover {
  opacity: 0.9;
}

/* Menu rise animation */
.menu-rise-enter-active {
  animation: menu-rise 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}

.menu-rise-leave-active {
  animation: menu-rise 0.14s cubic-bezier(0.16, 1, 0.3, 1) reverse;
}

@keyframes menu-rise {
  from {
    opacity: 0;
    transform: scale(0.93) translateY(6px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}

.chip-list-enter-active {
  transition:
    opacity 150ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
}

.chip-list-leave-active {
  transition:
    opacity 110ms ease-out,
    transform 110ms ease-out;
}

.chip-list-enter-from,
.chip-list-leave-to {
  opacity: 0;
  transform: scale(0.92);
}
</style>
