<template>
  <div
    class="app-shell bg-chrome flex h-screen w-full overflow-hidden"
    :class="{
      'app-shell--pane-open': Boolean(activePanel),
      'app-shell--leading-split': Boolean(leadingTrack),
      'app-shell--leading-collapsed': leadingTrack === 'collapsed',
    }"
    :style="{
      '--app-nav-rail-width': `${NAV_RAIL_WIDTH}px`,
      '--app-titlebar-height': `${TITLE_BAR_HEIGHT}px`,
      '--app-rail-top-inset': reserveTrafficLights ? `${TITLE_BAR_HEIGHT}px` : '0px',
      '--app-traffic-light-clearance': reserveTrafficLights
        ? `${MAC_TRAFFIC_LIGHT_CLEARANCE}px`
        : '0px',
      '--app-utility-pane-width': `${utilityWidth}px`,
      '--utility-gap': activePanel ? `${UTILITY_PANE_GAP}px` : '0px',
      '--utility-track': activePanel ? `${utilityWidth}px` : '0px',
    }"
  >
    <the-aside v-if="!compactTouch" :hide-divider="leadingTrack === 'open'" />
    <div
      ref="mainTrack"
      class="app-main-track flex-1 min-h-0 min-w-0"
      :class="{
        'overlay-pane': overlayPane,
        'overlay-pane--partial':
          overlayPane && !compactTouch && !!activePanel && usableWidth >= 720,
        'app-main-track--resizing': isResizingUtilityPane,
      }"
      @transitionend="handleTrackTransitionEnd"
    >
      <main
        :inert="compactTouch && !!activePanel"
        class="app-main flex flex-col min-h-0 min-w-0 relative overflow-hidden"
        :class="[
          leadingTrack === 'open' ? 'bg-chrome app-main--leading-open' : 'bg-background',
          { 'app-main--split': Boolean(leadingTrack) },
        ]"
      >
        <app-main-bar
          :page-title="workspaceTitle"
          :connect="route.name === 'Connect'"
          :show-window-controls="showWindowControls"
          :leading-track="leadingTrack"
          :overlay-open="isMobile && overlayPane && !!activePanel"
        >
          <template v-if="compactTouch" #utilities>
            <MobileMenu :disable-assistant="disableAiButton" @toggle="toggleUtilityPanel" />
          </template>
          <template v-else-if="!activePanel" #utilities>
            <app-utility-buttons
              ref="mainUtilityButtons"
              :active-panel="activePanel"
              :disable-ai-button="disableAiButton"
              :ai-button-disabled-reason="t('aside.chatBotInDataStudio')"
              @toggle="toggleUtilityPanel"
            />
          </template>
        </app-main-bar>
        <div ref="routeContent" class="flex-1 min-h-0 overflow-hidden">
          <router-main />
        </div>
      </main>

      <app-utility-pane
        v-model="requestedUtilityWidth"
        :open="Boolean(activePanel)"
        :title="utilityPanelTitle"
        :resize-label="utilityResizeLabel"
        :min-width="MIN_UTILITY_WIDTH"
        :max-width="maxUtilityWidth"
        @close="closeUtilityPanel"
        @resizing="isResizingUtilityPane = $event"
      >
        <template v-if="activePanel" #utilities>
          <app-utility-buttons
            ref="paneUtilityButtons"
            :active-panel="activePanel"
            :disable-ai-button="disableAiButton"
            :ai-button-disabled-reason="t('aside.chatBotInDataStudio')"
            @toggle="toggleUtilityPanel"
          />
        </template>
        <Transition name="pane-swap" mode="out-in">
          <chatbot-box v-if="renderedPanel === 'chat-bot'" key="chat-bot" />
          <task-manager-box
            v-else-if="renderedPanel === 'task-manager'"
            id="task-manager-pane"
            key="task-manager"
            @close="closeUtilityPanel"
          />
        </Transition>
      </app-utility-pane>
    </div>
    <SaveQueryDialog v-if="isMobile" />
    <linux-resize-handles />
  </div>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { useTouchBack } from '@/mobile/navigation';
import { compactTouch } from '@/mobile/viewport';
import SaveQueryDialog from '@/views/file/components/save-query-dialog.vue';
import MobileMenu from './components/mobile-menu.vue';
import { isTauri } from '@tauri-apps/api/core';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { platform } from '@tauri-apps/plugin-os';
import { usePreferredReducedMotion, useWindowSize, useElementSize } from '@vueuse/core';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { useEntitlementStore } from '@/store';
import { useDataStudioStore } from '@/store/dataStudioStore';
import RouterMain from '../components/RouterMain.vue';
import AppMainBar from './components/app-main-bar.vue';
import AppUtilityButtons, { type UtilityPanel } from './components/app-utility-buttons.vue';
import AppUtilityPane from './components/app-utility-pane.vue';
import ChatbotBox from './components/chatbot-box.vue';
import LinuxResizeHandles from './components/linux-resize-handles.vue';
import TaskManagerBox from './components/task-manager-box.vue';
import TheAside from './components/the-aside.vue';

const NAV_RAIL_WIDTH = 52;
const TITLE_BAR_HEIGHT = isMobile ? 52 : 40;
const MAC_TRAFFIC_LIGHT_CLEARANCE = 36;
const UTILITY_PANE_GAP = 4;
const MIN_UTILITY_WIDTH = 320;
const DEFAULT_UTILITY_WIDTH = 420;
const MAX_UTILITY_WIDTH = 600;
const COMPACT_WORKSPACE_WIDTH = 520;
const CLOSE_TRANSITION_FALLBACK_MS = 320;

const route = useRoute();
const { t } = useI18n();
const entitlementStore = useEntitlementStore();
const dataStudioStore = useDataStudioStore();
const reducedMotion = usePreferredReducedMotion();

const workspaceTitle = computed(() =>
  typeof route.meta.titleKey === 'string' ? t(route.meta.titleKey) : 'DocKit',
);
const disableAiButton = computed(() => route.name === 'DataStudio');
const leadingTrack = computed<'open' | 'collapsed' | undefined>(() =>
  route.name === 'DataStudio' && entitlementStore.isLocalUltimate
    ? dataStudioStore.sidebarOpen
      ? 'open'
      : 'collapsed'
    : undefined,
);

const selectedPanel = ref<UtilityPanel | null>(null);
const activePanel = computed(() =>
  selectedPanel.value === 'chat-bot' && disableAiButton.value ? null : selectedPanel.value,
);
const renderedPanel = ref<UtilityPanel | null>(null);
const isResizingUtilityPane = ref(false);
const mainTrack = ref<HTMLElement | null>(null);
const routeContent = ref<HTMLElement | null>(null);
const mainUtilityButtons = ref<InstanceType<typeof AppUtilityButtons> | null>(null);
const paneUtilityButtons = ref<InstanceType<typeof AppUtilityButtons> | null>(null);

const { width: windowWidth } = useWindowSize();
const { width: trackWidth } = useElementSize(mainTrack);
const usableWidth = computed(() => trackWidth.value || windowWidth.value - NAV_RAIL_WIDTH);
const overlayPane = computed(
  () =>
    compactTouch.value ||
    usableWidth.value < COMPACT_WORKSPACE_WIDTH + UTILITY_PANE_GAP + MIN_UTILITY_WIDTH,
);
const requestedUtilityWidth = ref(DEFAULT_UTILITY_WIDTH);
const maxUtilityWidth = computed(() => {
  const availableWidth = usableWidth.value - UTILITY_PANE_GAP - COMPACT_WORKSPACE_WIDTH;
  return Math.min(MAX_UTILITY_WIDTH, Math.max(MIN_UTILITY_WIDTH, availableWidth));
});
const utilityWidth = computed(() => Math.min(requestedUtilityWidth.value, maxUtilityWidth.value));

const utilityPanelTitle = computed(() => {
  const panel = activePanel.value ?? renderedPanel.value;
  if (!panel) return undefined;
  return panel === 'chat-bot' ? t('aside.chatBot') : t('aside.taskManager');
});
const utilityResizeLabel = computed(() =>
  (activePanel.value ?? renderedPanel.value ?? 'task-manager') === 'chat-bot'
    ? t('dialogOps.resizeAssistantPane')
    : t('dialogOps.resizeTaskManagerPane'),
);

let closeCleanupTimer: ReturnType<typeof setTimeout> | undefined;
let routeFadeAnimation: Animation | undefined;

const cancelRouteFade = (): void => {
  routeFadeAnimation?.cancel();
  routeFadeAnimation = undefined;
};

const clearCloseTimer = (): void => {
  if (closeCleanupTimer !== undefined) {
    clearTimeout(closeCleanupTimer);
    closeCleanupTimer = undefined;
  }
};

watch(
  () => route.name,
  (nextName, prevName) => {
    if (!nextName || !prevName || nextName === prevName) return;
    selectedPanel.value = null;
    cancelRouteFade();
    if (reducedMotion.value === 'reduce') return;
    const el = routeContent.value;
    if (!el || typeof el.animate !== 'function') return;
    const currentOpacity = Number.parseFloat(getComputedStyle(el).opacity);
    const startOpacity =
      Number.isFinite(currentOpacity) && currentOpacity < 0.99
        ? Math.max(0.84, currentOpacity)
        : 0.84;
    routeFadeAnimation = el.animate([{ opacity: startOpacity }, { opacity: 1 }], {
      duration: 150,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });
    routeFadeAnimation.onfinish = () => {
      routeFadeAnimation = undefined;
    };
  },
  { flush: 'post' },
);

watch(reducedMotion, preference => {
  if (preference === 'reduce') cancelRouteFade();
});

watch(activePanel, next => {
  clearCloseTimer();
  if (next) {
    renderedPanel.value = next;
    return;
  }
  if (reducedMotion.value === 'reduce') {
    renderedPanel.value = null;
    return;
  }
  closeCleanupTimer = setTimeout(() => {
    closeCleanupTimer = undefined;
    if (!activePanel.value) renderedPanel.value = null;
  }, CLOSE_TRANSITION_FALLBACK_MS);
});

const handleTrackTransitionEnd = (event: TransitionEvent): void => {
  if (event.target !== mainTrack.value || event.propertyName !== 'grid-template-columns') return;
  if (!activePanel.value) {
    clearCloseTimer();
    renderedPanel.value = null;
  }
};

const closeUtilityPanel = (): void => {
  const panel = activePanel.value;
  selectedPanel.value = null;
  if (panel)
    void nextTick(() =>
      compactTouch.value
        ? document.getElementById('workspace-menu')?.focus()
        : mainUtilityButtons.value?.focus(panel),
    );
};

useTouchBack(() => !!activePanel.value, closeUtilityPanel);

const toggleUtilityPanel = (panel: UtilityPanel): void => {
  if (panel === 'chat-bot' && disableAiButton.value) return;
  if (activePanel.value === panel) {
    closeUtilityPanel();
    return;
  }
  if (compactTouch.value && route.name === 'DataStudio') dataStudioStore.setSidebarOpen(false);
  const keyboardTrigger =
    typeof document !== 'undefined' && Boolean(document.activeElement?.matches?.(':focus-visible'));
  const openingFromClosed = activePanel.value === null;
  selectedPanel.value = panel;
  if (keyboardTrigger && openingFromClosed) {
    void nextTick(() => paneUtilityButtons.value?.focus(panel));
  }
};

const isMac = isTauri() && platform() === 'macos';
const showWindowControls = !isMobile && isTauri() && platform() !== 'macos';
const reserveTrafficLights = ref(isMac);
let resizeListener: Promise<UnlistenFn | undefined> | undefined;

onMounted(() => {
  if (!isMac) return;

  const appWindow = getCurrentWindow();
  const refreshTrafficLights = async (): Promise<void> => {
    try {
      reserveTrafficLights.value = !(await appWindow.isFullscreen());
    } catch {
      // Keep the initial inset if window state is unavailable.
    }
  };
  resizeListener = appWindow.onResized(refreshTrafficLights).catch(() => undefined);
  void refreshTrafficLights();
});

onBeforeUnmount(() => {
  clearCloseTimer();
  cancelRouteFade();
  void resizeListener?.then(unlisten => unlisten?.());
});
</script>

<style scoped>
.app-shell {
  --workspace-divider: hsl(var(--border));
  --utility-pane-motion: 280ms cubic-bezier(0.32, 0, 0.24, 1);
  --conversation-sidebar-width: 232px;
}

.app-shell--pane-open {
  --utility-pane-motion: 320ms cubic-bezier(0.32, 0, 0.24, 1);
}

.app-shell--leading-split {
  --workspace-sidebar-width: var(--conversation-sidebar-width);
  --app-leading-min-width: calc(max(8px, var(--app-traffic-light-clearance, 0px)) + 146px);
  --app-leading-track: max(var(--workspace-sidebar-width), var(--app-leading-min-width));
  --app-leading-motion: 320ms cubic-bezier(0.32, 0, 0.24, 1);
}

.app-shell--leading-collapsed {
  --workspace-sidebar-width: 0px;
  --app-leading-motion: 280ms cubic-bezier(0.32, 0, 0.24, 1);
}

.app-main-track {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--utility-gap) var(--utility-track);
  grid-template-rows: minmax(0, 1fr);
  transition: grid-template-columns var(--utility-pane-motion);
}

.app-main-track--resizing {
  transition: none;
}

.app-main {
  grid-column: 1;
  border-radius: var(--radius);
}

.app-main--split {
  transition:
    background-color var(--app-leading-motion, 0ms),
    border-radius var(--app-leading-motion, 0ms);
}

.app-main--leading-open {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.app-main::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  border-right: 1px solid var(--workspace-divider);
  pointer-events: none;
  opacity: 0;
  transition: opacity var(--utility-pane-motion);
}

.app-shell--pane-open .app-main::after {
  opacity: 1;
}

.pane-swap-enter-active {
  transition: opacity 130ms var(--motion-ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}

.pane-swap-leave-active {
  transition: opacity 85ms ease-in;
}

.pane-swap-enter-from,
.pane-swap-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .app-shell,
  .app-shell--pane-open {
    --utility-pane-motion: 0ms;
  }

  .app-shell--leading-split,
  .app-shell--leading-collapsed {
    --app-leading-motion: 0ms;
  }

  .pane-swap-enter-active,
  .pane-swap-leave-active {
    transition: none;
  }
}

.app-main-track.overlay-pane {
  grid-template-columns: minmax(0, 1fr);
  position: relative;
  transition: none;
}
.overlay-pane :deep(.app-utility-pane) {
  grid-column: auto;
  position: absolute;
  inset: 0 0 0 auto;
  width: min(100%, 420px);
  z-index: 10;
  background: hsl(var(--background));
}
.overlay-pane :deep(.app-utility-pane-surface) {
  width: 100%;
}
.overlay-pane :deep(.utility-resize-handle) {
  display: none;
}
.overlay-pane :deep(.app-utility-pane:not(.app-utility-pane--open)) {
  visibility: hidden;
  pointer-events: none;
}

.overlay-pane--partial :deep(.app-main-bar[data-connect]) {
  margin-inline-end: 420px;
}
</style>
