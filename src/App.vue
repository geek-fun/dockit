<template>
  <app-provider>
    <router-main />
    <version-detect />
  </app-provider>
</template>

<script setup lang="ts">
import { listen } from '@tauri-apps/api/event';
import { onMounted, onBeforeUnmount } from 'vue';
import AppProvider from './components/AppProvider.vue';
import RouterMain from './components/RouterMain.vue';
import VersionDetect from './components/VersionDetect.vue';
import { openUpgradeDialog } from '@/components/upgrade/upgradeDialogService';
import { initAgentRuntime, disposeAgentRuntime } from '@/composables/agentRuntime';
import { useAppStore } from '@/store';
import { useDataStudioStore } from '@/store/dataStudioStore';

const ARCHIVE_PURGE_INTERVAL_MS = 60 * 60 * 1000;
let archivePurgeTimer: ReturnType<typeof setInterval> | undefined;

// Tray → "Stopped (subscription required)" opens the upgrade dialog.
const unlistenSubscription = listen('mcp-bridge://subscription', () =>
  openUpgradeDialog('mcp_bridge'),
);

const runArchivePurge = () => {
  const appStore = useAppStore();
  if (!appStore.llmSettingsLoaded) return;
  void useDataStudioStore()
    .purgeExpiredArchivedSessions(appStore.chatConfig.archiveRetentionDays)
    .catch(() => {});
};

onMounted(async () => {
  void initAgentRuntime();
  // Single load point for LLM settings — all components read from Pinia state
  await useAppStore().fetchLlmSettings();
  runArchivePurge();
  archivePurgeTimer = setInterval(runArchivePurge, ARCHIVE_PURGE_INTERVAL_MS);
});

onBeforeUnmount(() => {
  if (archivePurgeTimer) clearInterval(archivePurgeTimer);
  unlistenSubscription.then(fn => fn()).catch(() => {});
  disposeAgentRuntime();
});
</script>
