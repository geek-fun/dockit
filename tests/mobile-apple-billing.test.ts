// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive, type App } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { accountPage, openAccount, openPlan } from '@/mobile/account';
import { openUpgradeDialog } from '@/components/upgrade/upgradeDialogService';
import MobileAccount from '@/mobile/MobileAccount.vue';

vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'ios' }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@/store/userStore', () => ({ useUserStore: () => user }));
vi.mock('@/store/entitlementStore', () => ({ useEntitlementStore: () => plan }));
vi.mock('@/store/deviceStore', () => ({ useDeviceStore: () => ({ $reset: vi.fn() }) }));
vi.mock('@/sync', async () => ({
  ...(await import('@/sync/visibility')),
  purgeWorkspace: vi.fn(),
  WorkspaceSync: { template: '<section />' },
}));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: {
    template: '<div><slot/><button @click="$emit(\'update:open\', false)">Back</button></div>',
  },
  DialogContent: { template: '<section><slot/></section>' },
  DialogTitle: { template: '<h2><slot/></h2>' },
}));
vi.mock('@/components/ui/button', () => ({ Button: { template: '<button><slot/></button>' } }));
vi.mock('@/components/ui/input', () => ({ Input: { template: '<input />' } }));

const identity = { handle: 'local-ref', accountId: 'owner', email: 'demo@example.com' };
const user = reactive({
  sessionRevision: 1,
  userId: identity.accountId,
  isLoggedIn: true,
  refreshToken: identity.handle,
  email: identity.email,
  setAuth: () => {
    user.isLoggedIn = true;
    user.sessionRevision++;
  },
  setRefreshToken: (value: string) => {
    user.refreshToken = value;
  },
});
const plan = reactive({
  handleSessionLoss: vi.fn(),
  isCloudUltimate: false,
  view: null as null | {
    fetchedAtMs: number;
    ultimateActive: boolean;
    ultimateExpiresAt: string | null;
    cloudActive?: boolean;
    cloudExpiresAt?: string | null;
    paidExpiresAt?: string | null;
  },
  refreshEntitlement: vi.fn(async (_force: boolean) => 'ok'),
  clearCachedEntitlement: vi.fn(),
});
const monthly = { sku: 'month.sku', plan: 'MONTHLY', price: '9,99 €', name: 'Ultimate mensuel' };
const yearly = { sku: 'year.sku', plan: 'YEARLY', price: '99,99 €', name: 'Ultimate annuel' };
const ipc = vi.mocked(invoke);
const offers = vi.fn();
const purchase = vi.fn();
const resume = vi.fn();
const restore = vi.fn();
const stop = vi.fn();
const forbidden = vi.fn();
const body = () => document.body.textContent!;
const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find(el => el.textContent?.trim() === label)!;
const settle = async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await nextTick();
};
const tap = async (key: string) => {
  button(key).click();
  await settle();
};
const open = async () => {
  openPlan(forbidden);
  await settle();
  expect(accountPage.value).toBe('billing');
};
const updated = (settled: boolean | null = true) =>
  vi.mocked(listen).mock.calls[0][1]({ event: 'billing-updated', id: 1, payload: settled });
const foreground = () => document.dispatchEvent(new Event('visibilitychange'));
let app: App | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  Object.assign(user, { sessionRevision: 1, isLoggedIn: true, refreshToken: identity.handle });
  plan.isCloudUltimate = false;
  plan.view = null;
  vi.mocked(listen).mockResolvedValue(stop);
  offers.mockResolvedValue({ products: [monthly, yearly] });
  purchase.mockResolvedValue({ status: 'cancelled' });
  restore.mockResolvedValue({ status: 'empty' });
  resume.mockResolvedValue({ status: 'empty' });
  ipc.mockImplementation(async (_, args) => {
    const { action, operation } = (
      args as { request: { action: string; operation: { kind: string } } }
    ).request;
    if (action === 'providers') return { apple: true, google: false };
    if (action === 'provider') return identity;
    if (action === 'security') return { accountId: user.userId, methods: ['password'] };
    if (action === 'legal') return;
    if (action !== 'billing') throw new Error('unexpected action');
    if (operation.kind === 'offers') return offers();
    if (operation.kind === 'resume') return resume();
    if (operation.kind === 'purchase') return purchase();
    if (operation.kind === 'restore') return restore();
    return { status: 'empty' };
  });
  accountPage.value = null;
  app = createApp(MobileAccount);
  app.mount(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  app?.unmount();
  vi.useRealTimers();
  accountPage.value = null;
  document.body.replaceChildren();
  expect(forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});
it('shows the two native prices and submits exactly the selected SKU and display price once', async () => {
  await open();
  expect(body()).toContain(monthly.price);
  expect(body()).toContain(yearly.price);
  expect(body()).toContain('appleBilling.MONTHLY');
  expect(body()).toContain('appleBilling.YEARLY');
  const radios = document.querySelectorAll<HTMLInputElement>('[type=radio]');
  expect(radios).toHaveLength(2);
  radios[1].click();
  await nextTick();
  const buy = button('appleBilling.subscribe');
  buy.click();
  buy.click();
  await settle();
  expect(purchase).toHaveBeenCalledTimes(1);
  expect(ipc).toHaveBeenCalledWith('mobile_account', {
    request: {
      action: 'billing',
      handle: identity.handle,
      operation: { kind: 'purchase', sku: yearly.sku, price: yearly.price },
    },
  });
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(plan.refreshEntitlement).not.toHaveBeenCalled();
});
it('refreshes the signed-in plan before showing purchase success and hides repurchase', async () => {
  await open();
  offers.mockResolvedValue({ products: [] });
  purchase.mockResolvedValueOnce({ status: 'synced' });
  plan.refreshEntitlement.mockImplementationOnce(async () => {
    plan.isCloudUltimate = true;
    return 'ok';
  });
  await tap('appleBilling.subscribe');
  expect(plan.refreshEntitlement).toHaveBeenCalledWith(true);
  expect(body()).toContain('appleBilling.active');
  expect(button('appleBilling.subscribe')).toBeUndefined();
  expect(button('appleBilling.manage')).toBeDefined();
});
it('keeps pending purchases blocked until native reconciliation confirms access', async () => {
  await open();
  purchase.mockResolvedValueOnce({ status: 'pending' });
  await tap('appleBilling.subscribe');
  expect(body()).toContain('appleBilling.pending');
  expect(button('appleBilling.subscribe')).toBeUndefined();
  plan.refreshEntitlement.mockImplementationOnce(async () => {
    plan.isCloudUltimate = true;
    return 'ok';
  });
  updated(null);
  await settle();
  expect(body()).toContain('appleBilling.active');
  expect(body()).not.toContain('appleBilling.pending');
});
it.each(['observer', 'resume', 'restore'])(
  'reopens offers when %s settles without granting access',
  async source => {
    await open();
    purchase.mockResolvedValueOnce({ status: 'pending' });
    await tap('appleBilling.subscribe');
    if (source === 'observer') updated();
    if (source === 'resume') {
      resume.mockResolvedValueOnce({ status: 'synced' });
      foreground();
    }
    if (source === 'restore') await tap('appleBilling.restore');
    await settle();
    expect(body()).not.toContain('appleBilling.pending');
    if (source === 'restore') expect(body()).toContain('appleBilling.empty');
    expect(button('appleBilling.subscribe')).toBeDefined();
    expect(offers).toHaveBeenCalledTimes(2);
    expect(purchase).toHaveBeenCalledOnce();
  },
);
it('keeps checkout blocked on a stale entitlement refresh or partial reconciliation', async () => {
  await open();
  purchase.mockResolvedValueOnce({ status: 'pending' });
  await tap('appleBilling.subscribe');
  plan.view = { fetchedAtMs: 0, ultimateActive: false, ultimateExpiresAt: null };
  foreground();
  await settle();
  updated(false);
  await settle();
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
  expect(body()).toContain('appleBilling.pending');
  expect(button('appleBilling.subscribe')).toBeUndefined();
  expect(offers).toHaveBeenCalledOnce();
});
it.each(['terms', 'manage'])('opens %s without waiting for silent reconciliation', async kind => {
  await open();
  let resolve!: () => void;
  resume.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = () => done({ status: 'empty' });
      }),
  );
  foreground();
  await settle();
  await tap('appleBilling.' + kind);
  expect(ipc).toHaveBeenCalledWith('mobile_account', {
    request: { action: 'billing', handle: identity.handle, operation: { kind } },
  });
  resolve();
  await settle();
});
it('allows explicit restore, management, privacy and the Apple terms without eligible products', async () => {
  offers.mockResolvedValue({ products: [] });
  await open();
  expect(body()).toContain('appleBilling.unavailable');
  expect(restore).not.toHaveBeenCalled();
  await tap('appleBilling.restore');
  expect(restore).toHaveBeenCalledOnce();
  expect(body()).toContain('appleBilling.empty');
  await tap('appleBilling.terms');
  await tap('mobileAccount.privacy');
  await tap('appleBilling.manage');
  expect(ipc).toHaveBeenCalledWith('mobile_account', {
    request: { action: 'legal', document: 'privacy' },
  });
  for (const kind of ['terms', 'manage']) {
    expect(ipc).toHaveBeenCalledWith('mobile_account', {
      request: { action: 'billing', handle: identity.handle, operation: { kind } },
    });
  }
  offers.mockResolvedValue({ products: [yearly] });
  await tap('plan.section.refresh');
  expect(body()).toContain(yearly.price);
});
it('offers restore or account switching instead of checkout for an existing Apple subscription', async () => {
  offers.mockRejectedValueOnce('billing_restore_required');
  await open();
  expect(body()).toContain('appleBilling.restoreRequired');
  expect(button('appleBilling.subscribe')).toBeUndefined();
  expect(button('plan.section.refresh')).toBeUndefined();
  expect(restore).not.toHaveBeenCalled();
  restore.mockRejectedValueOnce('5102');
  await tap('appleBilling.restore');
  expect(body()).toContain('appleBilling.owner');
  expect(offers).toHaveBeenCalledOnce();
  expect(purchase).not.toHaveBeenCalled();
  await tap('appleBilling.switchAccount');
  expect(accountPage.value).toBe('manage');
  expect(button('plan.section.logout')).toBeDefined();
});
it.each([
  ['billing_restore_required', 'appleBilling.restoreRequired'],
  ['5102', 'appleBilling.owner'],
])('prioritizes %s during offer reload over the checkout error', async (code, label) => {
  await open();
  purchase.mockRejectedValueOnce('billing_changed');
  offers.mockRejectedValueOnce(code);
  await tap('appleBilling.subscribe');
  expect(body()).toContain(label);
  expect(body()).not.toContain('appleBilling.changed');
  expect(button('appleBilling.switchAccount')).toBeDefined();
  expect(button('appleBilling.restore')).toBeDefined();
  expect(button('appleBilling.subscribe')).toBeUndefined();
});
it('blocks repeat checkout if an existing subscription is detected after prices loaded', async () => {
  await open();
  purchase.mockRejectedValueOnce('billing_restore_required');
  await tap('appleBilling.subscribe');
  expect(body()).toContain('appleBilling.restoreRequired');
  expect(body()).not.toContain('appleBilling.changed');
  expect(button('appleBilling.subscribe')).toBeUndefined();
  expect(offers).toHaveBeenCalledOnce();
  restore.mockResolvedValueOnce({ status: 'synced' });
  offers.mockResolvedValue({ products: [] });
  await tap('appleBilling.restore');
  expect(plan.refreshEntitlement).toHaveBeenCalledWith(true);
  expect(body()).not.toContain('appleBilling.restoreRequired');
  expect(body()).toContain('appleBilling.synced');
  expect(purchase).toHaveBeenCalledOnce();
});
it.each([
  ['5102', 'appleBilling.owner'],
  ['5103', 'appleBilling.unavailable'],
  ['unavailable', 'appleBilling.unavailable'],
  ['billing_changed', 'appleBilling.changed'],
  ['billing_busy', 'appleBilling.busy'],
  ['billing_unverified', 'appleBilling.unverified'],
  ['network', 'mobileAccount.network'],
  ['SESSION_REJECTED', 'mobileAccount.expired'],
])('reports %s without retrying a purchase or retaining a stale price', async (code, label) => {
  await open();
  offers.mockResolvedValue({ products: [{ ...monthly, price: '10,99 €' }] });
  purchase.mockRejectedValueOnce(code);
  await tap('appleBilling.subscribe');
  expect(document.querySelector('[role=alert]')?.textContent).toContain(label);
  expect(body()).not.toContain(yearly.price);
  expect(purchase).toHaveBeenCalledOnce();
});
it('resumes on launch and foreground without invoking interactive restore and removes listeners', async () => {
  await settle();
  expect(listen).toHaveBeenCalledWith('billing-updated', expect.any(Function));
  expect(resume).toHaveBeenCalledOnce();
  resume.mockResolvedValueOnce({ status: 'synced' });
  foreground();
  await settle();
  expect(resume).toHaveBeenCalledTimes(2);
  expect(plan.refreshEntitlement).toHaveBeenCalledWith(true);
  expect(restore).not.toHaveBeenCalled();
  app?.unmount();
  app = undefined;
  expect(stop).toHaveBeenCalledOnce();
  foreground();
  await settle();
  expect(resume).toHaveBeenCalledTimes(2);
});
it('refreshes expired cloud access even if local access is still active', async () => {
  const now = Date.now();
  plan.view = {
    fetchedAtMs: now,
    ultimateActive: true,
    ultimateExpiresAt: new Date(now + 60_000).toISOString(),
    cloudActive: true,
    cloudExpiresAt: new Date(now - 1).toISOString(),
  };
  await open();
  foreground();
  await settle();
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
  expect(restore).not.toHaveBeenCalled();
});
it('rechecks expired trial access on foreground without a StoreKit event or extra startup refresh', async () => {
  plan.isCloudUltimate = true;
  plan.view = {
    fetchedAtMs: Date.now() - 2000,
    ultimateActive: true,
    ultimateExpiresAt: new Date(Date.now() - 1000).toISOString(),
  };
  await open();
  expect(body()).toContain('appleBilling.active');
  expect(plan.refreshEntitlement).not.toHaveBeenCalled();
  plan.refreshEntitlement.mockImplementationOnce(async () => {
    plan.isCloudUltimate = false;
    plan.view = { fetchedAtMs: Date.now(), ultimateActive: false, ultimateExpiresAt: null };
    return 'ok';
  });
  foreground();
  await settle();
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
  expect(body()).not.toContain('appleBilling.active');
  expect(offers).toHaveBeenCalledTimes(2);
  expect(restore).not.toHaveBeenCalled();
});

const activeUntil = (ms: number) => ({
  fetchedAtMs: Date.now(),
  ultimateActive: true,
  ultimateExpiresAt: new Date(Date.now() + ms).toISOString(),
});

it('picks up delayed renewal without a foreground event or interactive restore', async () => {
  await settle();
  vi.useFakeTimers();
  plan.view = activeUntil(1000);
  await nextTick();
  plan.refreshEntitlement
    .mockImplementationOnce(async () => {
      plan.view = { fetchedAtMs: Date.now(), ultimateActive: false, ultimateExpiresAt: null };
      return 'ok';
    })
    .mockImplementationOnce(async () => {
      plan.view = activeUntil(365 * 86400000);
      return 'ok';
    });
  await vi.advanceTimersByTimeAsync(999);
  expect(plan.refreshEntitlement).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(30 * 86400000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
  expect(resume).toHaveBeenCalledTimes(1);
  expect(restore).not.toHaveBeenCalled();
});

it('bounds expiry retries and stops them on account changes', async () => {
  await settle();
  vi.useFakeTimers();
  plan.view = activeUntil(1000);
  await nextTick();
  plan.refreshEntitlement.mockRejectedValue(new Error('offline'));
  await vi.advanceTimersByTimeAsync(24 * 3600_000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(3);
  plan.view = activeUntil(2000);
  await nextTick();
  await vi.advanceTimersByTimeAsync(2000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(4);
  user.sessionRevision++;
  plan.view = null;
  await nextTick();
  await vi.advanceTimersByTimeAsync(24 * 3600_000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(4);
});

it('cancels a superseded cutoff and defers a hidden check until foreground', async () => {
  await settle();
  vi.useFakeTimers();
  plan.view = activeUntil(1000);
  await nextTick();
  plan.view = activeUntil(5000);
  await nextTick();
  await vi.advanceTimersByTimeAsync(1000);
  expect(plan.refreshEntitlement).not.toHaveBeenCalled();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  foreground();
  await nextTick();
  await vi.advanceTimersByTimeAsync(4000);
  expect(plan.refreshEntitlement).not.toHaveBeenCalled();
  visibility.mockReturnValue('visible');
  foreground();
  await vi.advanceTimersByTimeAsync(0);
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
});

it('uses the paid cloud cutoff when it precedes the local access date', async () => {
  await settle();
  vi.useFakeTimers();
  const paid = {
    ...activeUntil(86400000),
    cloudActive: true,
    cloudExpiresAt: new Date(Date.now() + 1000).toISOString(),
  };
  plan.view = paid;
  await nextTick();
  await vi.advanceTimersByTimeAsync(1000);
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
  app?.unmount();
  app = undefined;
  await vi.advanceTimersByTimeAsync(86400000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(1);
});

it('keeps paid cloud expiry retries running while local access stays active', async () => {
  await settle();
  vi.useFakeTimers();
  const cloudEnd = new Date(Date.now() + 1000).toISOString();
  const localEnd = new Date(Date.now() + 86400000).toISOString();
  plan.view = {
    fetchedAtMs: Date.now(),
    ultimateActive: true,
    ultimateExpiresAt: localEnd,
    cloudActive: true,
    cloudExpiresAt: cloudEnd,
  };
  await nextTick();
  plan.refreshEntitlement
    .mockImplementationOnce(async () => {
      plan.view = {
        fetchedAtMs: Date.now(),
        ultimateActive: true,
        ultimateExpiresAt: localEnd,
        cloudActive: false,
        cloudExpiresAt: cloudEnd,
      };
      return 'ok';
    })
    .mockImplementationOnce(async () => {
      const renewed = new Date(Date.now() + 30 * 86400000).toISOString();
      plan.view = {
        fetchedAtMs: Date.now(),
        ultimateActive: true,
        ultimateExpiresAt: renewed,
        cloudActive: true,
        cloudExpiresAt: renewed,
      };
      return 'ok';
    });
  await vi.advanceTimersByTimeAsync(1000);
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
});

it('skips fresh views and limits stale checks even when StoreKit or the network fails', async () => {
  await settle();
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  plan.view = { fetchedAtMs: now, ultimateActive: false, ultimateExpiresAt: null };
  foreground();
  await settle();
  expect(plan.refreshEntitlement).not.toHaveBeenCalled();
  clock.mockReturnValue(now + 5 * 60_000);
  resume.mockRejectedValueOnce('unavailable');
  plan.refreshEntitlement.mockRejectedValueOnce('network');
  foreground();
  foreground();
  await settle();
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
  clock.mockReturnValue(now + 6 * 60_000);
  foreground();
  await settle();
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
});
it('does not recheck a different account when foreground reconciliation finishes late', async () => {
  await settle();
  plan.view = { fetchedAtMs: 0, ultimateActive: false, ultimateExpiresAt: null };
  let resolve!: (_value: unknown) => void;
  resume.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  foreground();
  await settle();
  user.sessionRevision++;
  user.refreshToken = 'new-account';
  resolve({ status: 'empty' });
  await settle();
  expect(plan.refreshEntitlement).not.toHaveBeenCalled();
  foreground();
  await settle();
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
});
it('drops replies after sign-out and never assigns a pending purchase to another account', async () => {
  await open();
  let resolve!: (_value: unknown) => void;
  purchase.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  await tap('appleBilling.subscribe');
  foreground();
  await settle();
  expect(resume).toHaveBeenCalledOnce();
  user.isLoggedIn = false;
  user.refreshToken = '';
  user.sessionRevision++;
  resolve({ status: 'synced' });
  await settle();
  expect(accountPage.value).toBeNull();
  expect(plan.refreshEntitlement).not.toHaveBeenCalled();
  expect(resume).toHaveBeenCalledOnce();
});
it('returns to subscription after native login when opened from a gated feature', async () => {
  await settle();
  user.isLoggedIn = false;
  user.refreshToken = '';
  user.sessionRevision++;
  await settle();
  openUpgradeDialog('ai');
  await settle();
  expect(accountPage.value).toBe('login');
  await tap('mobileAccount.apple');
  expect(accountPage.value).toBe('billing');
  expect(body()).toContain(monthly.price);
  expect(resume).toHaveBeenCalledTimes(2);
});
it('opens from Account, handles Back, and offers Restore to an existing subscriber', async () => {
  plan.isCloudUltimate = true;
  offers.mockResolvedValue({ products: [] });
  openAccount();
  await settle();
  await tap('appleBilling.title');
  expect(accountPage.value).toBe('billing');
  expect(offers).toHaveBeenCalledOnce();
  expect(button('appleBilling.restore')).toBeDefined();
  await tap('Back');
  expect(accountPage.value).toBe('manage');
});

it('keeps eligible offers during an Ultimate trial with cloud access', async () => {
  const until = new Date(Date.now() + 60_000).toISOString();
  plan.isCloudUltimate = true;
  plan.view = {
    fetchedAtMs: Date.now(),
    ultimateActive: true,
    ultimateExpiresAt: until,
    cloudActive: true,
    cloudExpiresAt: until,
    paidExpiresAt: null,
  };
  await open();
  expect(body()).toContain('appleBilling.trial');
  expect(body()).not.toContain('appleBilling.active');
  expect(body()).not.toContain('appleBilling.localOnly');
  expect(body()).toContain(yearly.price);
  expect(button('appleBilling.subscribe')).toBeDefined();
});

it('leaves eligible offers visible for local-only access', async () => {
  plan.view = {
    fetchedAtMs: Date.now(),
    ultimateActive: true,
    ultimateExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  await open();
  expect(body()).toContain('GEEKFUN Data Studio Ultimate');
  expect(body()).toContain('appleBilling.localOnly');
  expect(body()).not.toContain('appleBilling.active');
  expect(body()).toContain(yearly.price);
  expect(button('appleBilling.subscribe')).toBeDefined();
});

it('handles a rejected foreground billing session without starting checkout', async () => {
  await settle();
  resume.mockRejectedValueOnce('SESSION_REJECTED');
  foreground();
  await settle();
  expect(plan.handleSessionLoss).toHaveBeenCalledOnce();
  expect(purchase).not.toHaveBeenCalled();
});

it('does not clear a new account for a rejection of the previous billing session', async () => {
  await settle();
  let fail!: (_cause: unknown) => void;
  resume.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  foreground();
  await settle();
  user.sessionRevision++;
  user.refreshToken = 'different-account';
  fail('SESSION_REJECTED');
  await settle();
  expect(plan.handleSessionLoss).not.toHaveBeenCalled();
});
it('keeps checking a paid renewal when a longer trial still grants cloud access', async () => {
  await settle();
  vi.useFakeTimers();
  const paid = new Date(Date.now() + 1000).toISOString();
  const trial = new Date(Date.now() + 86400000).toISOString();
  const renewed = new Date(Date.now() + 30 * 86400000).toISOString();
  const grant = (until: string, paidExpiresAt: string | null) => ({
    fetchedAtMs: Date.now(),
    ultimateActive: true,
    ultimateExpiresAt: until,
    cloudActive: true,
    cloudExpiresAt: until,
    paidExpiresAt,
  });
  plan.view = grant(paid, paid);
  await nextTick();
  plan.refreshEntitlement
    .mockImplementationOnce(async () => {
      plan.view = grant(trial, null);
      return 'ok';
    })
    .mockImplementationOnce(async () => {
      plan.view = grant(renewed, renewed);
      return 'ok';
    });
  await vi.advanceTimersByTimeAsync(1000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(plan.refreshEntitlement).toHaveBeenCalledTimes(2);
  expect(plan.view?.paidExpiresAt).toBe(renewed);
});

it('refreshes the paid term before a later cloud and local deadline', async () => {
  await settle();
  vi.useFakeTimers();
  const paid = new Date(Date.now() + 1000).toISOString();
  const other = new Date(Date.now() + 86400000).toISOString();
  plan.view = {
    fetchedAtMs: Date.now(),
    ultimateActive: true,
    ultimateExpiresAt: other,
    cloudActive: true,
    cloudExpiresAt: other,
    paidExpiresAt: paid,
  };
  await nextTick();
  await vi.advanceTimersByTimeAsync(1000);
  expect(plan.refreshEntitlement).toHaveBeenCalledExactlyOnceWith(true);
});

it('keeps account changes closed when the native store environment is unavailable', async () => {
  await settle();
  ipc.mockRejectedValueOnce('billing_unverified');
  openAccount();
  await settle();
  expect(
    ipc.mock.calls.some(
      ([, args]) => (args as { request: { action: string } }).request.action === 'security',
    ),
  ).toBe(false);
  expect(body()).toContain('plan.section.logout');
});

it('ignores a provider reply from an earlier opening of the account page', async () => {
  await settle();
  user.isLoggedIn = false;
  user.refreshToken = '';
  user.sessionRevision++;
  await settle();
  let reply!: (_providers: unknown) => void;
  ipc.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        reply = resolve;
      }),
  );
  openAccount('login');
  await settle();
  accountPage.value = null;
  await settle();
  ipc.mockResolvedValueOnce({ sandbox: true, apple: false, google: false });
  openAccount('login');
  await settle();
  reply({ sandbox: false, apple: true, google: false });
  await settle();
  expect(body()).not.toContain('mobileAccount.register');
  expect(body()).not.toContain('mobileAccount.apple');
});
