import { invoke } from '@tauri-apps/api/core';
import { purgeWorkspace as purgeCache } from './cache';
import { useSyncSession } from './session';
export { workspaceSyncVisible } from './visibility';
export { default as WorkspaceSync } from './WorkspaceSync.vue';
export const purgeWorkspace = async (owner: string) => {
  // Do not let the sign-out watcher save drafts after account deletion.
  useSyncSession().forceLock(owner);
  await Promise.all([
    purgeCache(owner),
    invoke('workspace_key', { owner, action: 'remove', value: '' }),
  ]);
};
