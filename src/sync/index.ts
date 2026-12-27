import { invoke } from '@tauri-apps/api/core';
import { purgeWorkspace as purgeCache } from './cache';
export { default as WorkspaceSync } from './WorkspaceSync.vue';
export const purgeWorkspace = async (owner: string) => {
  await Promise.all([
    purgeCache(owner),
    invoke('workspace_key', { owner, action: 'remove', value: '' }),
  ]);
};
