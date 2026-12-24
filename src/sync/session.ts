import { invoke } from '@tauri-apps/api/core';
import { defineStore } from 'pinia';
import { shallowRef, ref, watch, onScopeDispose } from 'vue';
import { useUserStore } from '@/store/userStore';
import { Workspace, type Status, type Snapshot } from './engine';
import { useTabStore } from '@/store/tabStore';
import { storage } from './cache';

export const useSyncSession = defineStore('workspaceSession', () => {
  const account = useUserStore();
  const view = shallowRef<Snapshot>();
  const status = shallowRef<Status>();
  const copy = ref(false);
  const remembered = ref(false);
  const keyAction = (action: string, value = '', owner = account.userId) =>
    invoke<string>('workspace_key', { action, owner, value });
  const tabs = useTabStore();
  let activeOwner = '';
  let idle: number | undefined;
  const touch = () => {
    if (idle !== undefined) window.clearTimeout(idle);
    if (view.value && !remembered.value) idle = window.setTimeout(lock, 300000);
  };
  const busy = ref(false);
  const error = ref('');
  const needsRejoin = ref(false);
  const generation = ref(0);
  let workspace: Workspace | undefined;
  let timer: number | undefined;
  const saving = new Map<string, Promise<boolean>>();
  function lock() {
    if (activeOwner && workspace) {
      const edits = tabs.unsavedWorkspace(activeOwner);
      if (edits.length)
        saving.set(
          activeOwner,
          workspace.suspend(edits).then(
            () => true,
            () => false,
          ),
        );
    }
    if (activeOwner) tabs.detachWorkspace(activeOwner);
    activeOwner = '';
    remembered.value = false;
    if (idle !== undefined) window.clearTimeout(idle);
    workspace?.lock();
    workspace = undefined;
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
    view.value = undefined;
    status.value = undefined;
    error.value = '';
    needsRejoin.value = false;
    copy.value = false;
    busy.value = false;
    generation.value++;
  }
  watch([() => account.userId, () => account.isLoggedIn, () => account.sessionRevision], lock, {
    flush: 'sync',
  });
  const get = () => {
    const id = account.userId;
    const version = generation.value;
    if (!id || !account.isLoggedIn) throw Error('4002');
    workspace ??= new Workspace(id, storage(id), input => {
      if (id !== account.userId || version !== generation.value) throw Error('4002');
      return invoke('workspace_sync', {
        payload: input,
        access: account.accessToken,
        refresh: account.refreshToken,
      });
    });
    return workspace;
  };
  const run = async (work: (client: Workspace) => Promise<void>) => {
    if (busy.value) return;
    const version = generation.value;
    busy.value = true;
    error.value = '';
    try {
      const owner = account.userId;
      const pending = saving.get(owner);
      if (pending) {
        const ok = await pending;
        if (version !== generation.value) return;
        saving.delete(owner);
        if (!ok) throw Error('storage');
      }
      await work(get());
    } catch (e) {
      if (version !== generation.value) return;
      const code = e instanceof DOMException ? 'key' : e instanceof Error ? e.message : String(e);
      if (['4002', '5042', '5201'].includes(code)) lock();
      if (code === 'different' && view.value) needsRejoin.value = true;
      error.value = code;
    } finally {
      if (version === generation.value) busy.value = false;
    }
  };
  const inspect = () =>
    run(async client => {
      const local = await client.hasCopy();
      if (workspace === client) copy.value = local;
      const wrapped = await client.remembered();
      if (workspace === client) remembered.value = !!wrapped;
      const state = await client.status();
      if (workspace === client) status.value = state;
    });
  const update = async (client: Workspace) => {
    const snapshot = await client.snapshot();
    if (workspace === client) view.value = snapshot;
  };
  const refresh = async (client: Workspace) => {
    try {
      await client.sync();
      if (workspace === client) needsRejoin.value = false;
    } finally {
      if (workspace === client) await update(client);
    }
  };
  const sync = () => run(refresh);
  const resume = () => {
    if (!needsRejoin.value && view.value && !busy.value && document.visibilityState === 'visible')
      void sync();
  };
  const unlock = (input: string, create: boolean, mode: 'code' | 'device' | 'claim' = 'code') =>
    run(async client => {
      const owner = account.userId;
      const code =
        mode === 'device'
          ? await keyAction('unwrap', await client.remembered(), owner)
          : mode === 'claim'
            ? await client.pairing(input, 'claim')
            : input;
      if (workspace !== client) return;
      if (!code || !/^[a-zA-Z0-9_-]{43}$/.test(code)) throw Error('key');
      if (create) await client.create(code);
      else await client.unlock(code);
      if (workspace !== client) return;
      activeOwner = account.userId;
      copy.value = true;
      await update(client);
      if (workspace !== client) return;
      touch();
      timer = window.setInterval(resume, 20000);
      await refresh(client);
    });
  const change = (work: (client: Workspace) => Promise<void>) =>
    run(async client => {
      await work(client);
      if (workspace !== client) return;
      await update(client);
      await refresh(client);
    });
  const remember = (enable: boolean) =>
    run(async client => {
      const owner = account.userId;
      if (enable) await client.remember(code => keyAction('wrap', code, owner));
      else {
        await keyAction('remove');
        await client.untrust();
      }
      if (workspace === client) {
        remembered.value = enable;
        touch();
      }
    });
  const replaceKey = (code: string, rejoin = false) =>
    change(async client => {
      if (rejoin) await client.rejoin(code);
      else await client.rotate(code);
      if (workspace !== client) return;
      needsRejoin.value = false;
      if (remembered.value) await keyAction('remove').catch(() => {});
      remembered.value = false;
      touch();
    });
  const prepareClear = (remote: boolean) => {
    const reviewed = workspace;
    const cursor = reviewed?.erasureCursor;
    const entries = view.value?.entries;
    return () =>
      run(async client => {
        if (client !== reviewed || entries !== view.value?.entries) throw Error('changed');
        if (remote && tabs.unsavedWorkspace(activeOwner).length) throw Error('pending');
        if (remote) await client.clear(cursor);
        else await client.forget();
        if (workspace === client) {
          const remove = remembered.value ? keyAction('remove') : undefined;
          lock();
          await remove;
        }
      });
  };
  for (const event of ['keydown', 'pointerdown']) window.addEventListener(event, touch);
  window.addEventListener('online', resume);
  document.addEventListener('visibilitychange', resume);
  onScopeDispose(() => {
    for (const event of ['keydown', 'pointerdown']) window.removeEventListener(event, touch);
    window.removeEventListener('online', resume);
    document.removeEventListener('visibilitychange', resume);
    lock();
  });
  return {
    view,
    status,
    copy,
    busy,
    error,
    needsRejoin,
    generation,
    lock,
    inspect,
    sync,
    run,
    change,
    dropEdit: (id: string) =>
      run(async client => {
        await client.dropEdit(id);
        await update(client);
      }),
    prepareClear,
    remember,
    remembered,
    replaceKey,
    unlock,
  };
});
