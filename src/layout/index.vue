<template>
  <div
    class="layout-container"
    :class="{ 'layout-container--workspace-titlebar': hasWorkspaceTitlebar }"
    :style="{
      '--window-leading-inset': reserveTrafficLights ? '80px' : 'var(--app-nav-rail-width)',
    }"
  >
    <header v-if="!hasWorkspaceTitlebar" class="app-titlebar" data-tauri-drag-region>
      <h1 class="app-title" :title="workspaceTitle" data-tauri-drag-region>
        {{ workspaceTitle }}
      </h1>
    </header>
    <div v-if="utilityPanel" class="utility-pane-titlebar" data-tauri-drag-region>
      <h2 class="utility-pane-title" :title="utilityPanelTitle" data-tauri-drag-region>
        {{ utilityPanelTitle }}
      </h2>
      <div id="app-pane-header-actions" class="utility-pane-actions" />
      <button
        class="pane-close-btn"
        :aria-label="$t('common.close')"
        :title="$t('common.close')"
        @click="closeUtilityPanel"
      >
        <span class="i-carbon-close h-4 w-4" />
      </button>
    </div>
    <div class="layout-body">
      <the-aside class="app-rail" />
      <div class="main-layout" :class="{ 'app-workspace-pane': !hasWorkspaceTitlebar }">
        <router-main />
      </div>
      <tool-bar-right
        :active-panel="utilityPanel"
        @toggle="toggleUtilityPanel"
        @close="closeUtilityPanel"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { isTauri } from '@tauri-apps/api/core';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { platform } from '@tauri-apps/plugin-os';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { useEntitlementStore } from '@/store';
import TheAside from './components/the-aside.vue';
import RouterMain from '../components/RouterMain.vue';
import ToolBarRight from './components/tool-bar-right.vue';

const route = useRoute();
const { t } = useI18n();
const workspaceTitle = computed(() =>
  typeof route.meta.titleKey === 'string' ? t(route.meta.titleKey) : 'DocKit',
);
const entitlementStore = useEntitlementStore();
const isMac = isTauri() && platform() === 'macos';
const hasWorkspaceTitlebar = computed(
  () => route.name === 'DataStudio' && entitlementStore.isLocalUltimate,
);

type UtilityPanel = 'chat-bot' | 'task-manager';

const utilityPanel = ref<UtilityPanel | null>(null);
const utilityPanelTitle = computed(() =>
  utilityPanel.value === 'chat-bot' ? t('aside.chatBot') : t('aside.taskManager'),
);
const toggleUtilityPanel = (id: UtilityPanel): void => {
  utilityPanel.value = utilityPanel.value === id ? null : id;
};
const closeUtilityPanel = (): void => {
  utilityPanel.value = null;
};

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
  void resizeListener?.then(unlisten => unlisten?.());
});
</script>

<style scoped>
.layout-container {
  --app-nav-rail-width: 52px;
  --app-titlebar-height: 40px;
  --workspace-divider: hsl(var(--border) / 0.6);
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  position: relative;
  background-color: hsl(var(--muted) / 0.5);
}

.utility-pane-titlebar {
  position: absolute;
  top: 0;
  right: var(--app-utility-rail-width, 40px);
  width: var(--utility-pane-width, 420px);
  height: var(--app-titlebar-height);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 0 8px 0 15px;
  box-sizing: border-box;
  z-index: 10;
}

.utility-pane-title {
  font-size: var(--font-size-body);
  font-weight: 600;
  margin: 0;
  user-select: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.utility-pane-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.pane-close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
  transition: all 0.15s;
}

.pane-close-btn:hover {
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}

.app-titlebar {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  height: var(--app-titlebar-height);
  padding-inline: calc(var(--window-leading-inset) + 12px) 12px;
  color: hsl(var(--foreground));
}

.app-title {
  font-size: var(--font-size-body);
  font-weight: 600;
  user-select: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin: 0;
}

.layout-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.main-layout {
  flex: 1;
  width: 0;
  overflow: hidden;
}

.app-workspace-pane {
  border-left: 1px solid var(--workspace-divider);
  border-top: 1px solid var(--workspace-divider);
  border-radius: var(--radius) 0 0 var(--radius);
  background-color: hsl(var(--background));
}

.layout-container--workspace-titlebar {
  --workspace-rail-inset-top: var(--app-titlebar-height);
}

.app-rail {
  padding-top: var(--workspace-rail-inset-top, 0px);
}
</style>
