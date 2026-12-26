<template>
  <app-provider>
    <router-view />
    <version-detect v-if="!isMobile" />
    <SafetyDialogs />
  </app-provider>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { SafetyDialogs } from '@/components/connection-safety';
import { listen } from '@tauri-apps/api/event';
import { onMounted, onBeforeUnmount } from 'vue';
import AppProvider from './components/AppProvider.vue';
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

const runArchivePurge = async (): Promise<void> => {
  const appStore = useAppStore();
  const dataStudioStore = useDataStudioStore();
  await appStore.ensureLlmSettingsLoaded();
  await dataStudioStore.purgeExpiredArchivedSessions(appStore.chatConfig.archiveRetentionDays);
};

onMounted(() => {
  void initAgentRuntime();
  const purge = () => void runArchivePurge().catch(() => {});
  purge();
  archivePurgeTimer = setInterval(purge, ARCHIVE_PURGE_INTERVAL_MS);
});

onBeforeUnmount(() => {
  if (archivePurgeTimer) clearInterval(archivePurgeTimer);
  unlistenSubscription.then(fn => fn()).catch(() => {});
  disposeAgentRuntime();
});
</script>
