import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { invoke } from '@tauri-apps/api/core';
import { useUserStore } from '@/store/userStore';
import { useSyncSession } from '@/sync/session';
import { recoveryCode } from '@/sync/crypto';
import type { Cache } from '@/sync/cache';

const harness = vi.hoisted(() => ({
  saved: new Map<string, Cache>(),
  detachWorkspace: vi.fn(),
  unsavedWorkspace: vi.fn(() => [] as string[]),
}));
vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@/store/tabStore', () => ({ useTabStore: () => harness }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@/sync/cache', () => ({
  storage: (owner: string) => ({
    read: async () => structuredClone(harness.saved.get(owner)),
    write: async (cache?: Cache) => {
      if (cache) harness.saved.set(owner, structuredClone(cache));
      else harness.saved.delete(owner);
    },
  }),
}));

const signIn = (name: string) => {
  useUserStore().setAuth('handle-' + name, name, name + '@example.test', name);
  useUserStore().setRefreshToken('lease-' + name);
};
beforeEach(() => {
  vi.clearAllMocks();
  harness.saved.clear();
  setActivePinia(createPinia());
  vi.useFakeTimers();
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval }),
  );
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }));
  signIn('original');
  const spaces = new Map<string, unknown>();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'workspace_key') return 'protected-key';
    const { access, refresh, payload } = args as {
      access: string;
      refresh: string;
      payload: Record<string, string>;
    };
    const owner = payload.accountId;
    if (access !== 'handle-' + owner || refresh !== 'lease-' + owner) throw Error('wrong-session');
    if (payload.action === 'create')
      spaces.set(owner, { spaceId: payload.spaceId, keyCheck: payload.keyCheck, cursor: 0 });
    if (payload.action === 'pull') return { cursor: 0, records: [], more: false, reset: false };
    return { space: spaces.get(owner) ?? null, cloudExpiresAt: 'active' };
  });
});
afterEach(() => {
  useSyncSession().$dispose();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('locks idle code-only sessions, keeps encrypted drafts on their device and respects explicit trust', async () => {
  const session = useSyncSession(),
    code = recoveryCode();
  await session.unlock(code, true);
  expect(session.view).toBeDefined();
  vi.advanceTimersByTime(299999);
  window.dispatchEvent(new Event('keydown'));
  vi.advanceTimersByTime(1000);
  expect(session.view).toBeDefined();
  harness.unsavedWorkspace.mockReturnValueOnce(['private draft']);
  vi.advanceTimersByTime(299000);
  expect(session.view).toBeUndefined();
  expect(harness.detachWorkspace).toHaveBeenCalledWith('original');
  await session.inspect();
  expect(JSON.stringify(harness.saved.get('original'))).not.toContain('private draft');
  await session.unlock(code, false);
  expect(session.view?.edits[0].text).toBe('private draft');
  await session.remember(true);
  vi.advanceTimersByTime(301000);
  expect(session.view).toBeDefined();
  expect(harness.saved.get('original')?.wrapped).toBe('protected-key');
  await session.remember(false);
  vi.advanceTimersByTime(300000);
  expect(session.view).toBeUndefined();
  expect(harness.saved.get('original')?.wrapped).toBeUndefined();
});

it('rejects stale confirmations and discards a response that crosses an account switch', async () => {
  const session = useSyncSession();
  await session.unlock(recoveryCode(), true);
  const erase = session.prepareClear(true);
  let finish: (_value: unknown) => void = () => {};
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const old = session.sync();
  signIn('other');
  expect(session.view).toBeUndefined();
  await session.unlock(recoveryCode(), true);
  const current = session.view;
  finish({ space: null });
  await old;
  expect(session.view).toBe(current);
  expect(session.error).toBe('');
  await erase();
  expect(session.error).toBe('changed');
  expect(harness.saved.size).toBe(2);
  vi.mocked(invoke).mockRejectedValueOnce(5201);
  await session.sync();
  expect(session.view).toBeUndefined();
  expect(session.error).toBe('5201');
});

it('keeps recovery mounted and defers foreground polling until rejoin or lock', async () => {
  const session = useSyncSession();
  await session.unlock(recoveryCode(), true);
  await session.run(async () => {
    throw Error('different');
  });
  expect(session.needsRejoin).toBe(true);
  Object.assign(document, { visibilityState: 'visible' });
  const calls = vi.mocked(invoke).mock.calls.length;
  vi.advanceTimersByTime(40001);
  window.dispatchEvent(new Event('online'));
  document.dispatchEvent(new Event('visibilitychange'));
  expect(vi.mocked(invoke).mock.calls).toHaveLength(calls);
  await session.run(async () => {
    throw Error('key');
  });
  expect(session.needsRejoin).toBe(true);
  session.lock();
  expect(session.needsRejoin).toBe(false);
});

it('recovers a cleared draft after lock without making other drafts unreadable', async () => {
  const session = useSyncSession();
  const code = recoveryCode();
  await session.unlock(code, true);
  harness.unsavedWorkspace.mockReturnValueOnce(['', 'other draft']);
  session.lock();
  expect(harness.detachWorkspace).toHaveBeenCalledWith('original');
  await session.unlock(code, false);
  expect(session.view?.edits.map(edit => edit.text)).toEqual(['', 'other draft']);
  expect(session.error).toBe('');
});
