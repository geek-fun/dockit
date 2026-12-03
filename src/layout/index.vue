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
    <div class="layout-body">
      <the-aside class="app-rail" />
      <div class="main-layout" :class="{ 'app-workspace-pane': !hasWorkspaceTitlebar }">
        <router-main />
      </div>
      <tool-bar-right />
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
  background-color: hsl(var(--muted) / 0.5);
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
