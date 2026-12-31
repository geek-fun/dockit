import { isSessionRejected } from '@/common';
import { listen } from '@tauri-apps/api/event';
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import { useUserStore } from '@/store/userStore';
import { useEntitlementStore } from '@/store/entitlementStore';
import { accountRequest, appStoreBilling } from './account';

export type Offer = {
  sku: string;
  plan: 'MONTHLY' | 'YEARLY';
  name: string;
  price: string;
};
type Action =
  | { kind: 'purchase'; sku: string; price: string }
  | { kind: 'manage' | 'terms' | 'restore' | 'resume' };
type Result = { status: 'synced' | 'pending' | 'cancelled' | 'empty' };

const MAX_AGE_MS = 5 * 60_000;
const RETRY_DELAY_MS = 60_000;

export const useAppleBilling = () => {
  const user = useUserStore();
  const plan = useEntitlementStore();
  const revision = shallowRef({ settled: false });
  let mounted = true;
  let unlisten: (() => void) | undefined;
  let queue: Promise<void> = Promise.resolve();
  let lastCheck: { session: number; at: number; expired: boolean } | undefined;

  // Silent retries must never overlap a native purchase or follow a switch of accounts.
  const withSession = <T>(
    work: (handle: string, current: () => boolean) => Promise<T>,
    serialized = true,
  ) => {
    const handle = user.refreshToken;
    const owner = user.sessionRevision;
    const current = () =>
      mounted &&
      appStoreBilling &&
      user.isLoggedIn &&
      !!handle &&
      user.refreshToken === handle &&
      user.sessionRevision === owner;
    const execute = async () => {
      if (!current()) throw new Error('cancelled');
      try {
        const value = await work(handle, current);
        if (!current()) throw new Error('cancelled');
        return value;
      } catch (error) {
        if (isSessionRejected(error) && current()) await plan.handleSessionLoss();
        throw error;
      }
    };
    if (!serialized) return execute();
    const run = queue.then(execute);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  const refresh = async (current: () => boolean, settled: boolean) => {
    if (!current()) return;
    await plan.refreshEntitlement(true);
    if (current()) revision.value = { settled };
  };
  // Trials can expire without a StoreKit transaction. Retry stale views sparingly when offline.
  const needsRefresh = () => {
    const view = plan.view;
    if (!view || document.visibilityState !== 'visible') return false;
    const now = Date.now();
    const expired =
      (view.ultimateActive && Date.parse(view.ultimateExpiresAt ?? '') <= now) ||
      (view.cloudActive && Date.parse(view.cloudExpiresAt ?? '') <= now);
    if (!expired && now - (view.fetchedAtMs ?? 0) < MAX_AGE_MS) return false;
    const session = user.sessionRevision;
    if (
      lastCheck?.session === session &&
      now - lastCheck.at < RETRY_DELAY_MS &&
      (!expired || lastCheck.expired)
    )
      return false;
    lastCheck = { session, at: now, expired };
    return true;
  };
  const perform = (operation: Action, foreground = false) =>
    withSession(
      async (handle, current) => {
        let settled = false;
        let managed = false;
        try {
          const result = await accountRequest<Result>('billing', { handle, operation });
          settled = result.status === 'synced';
          managed = operation.kind === 'manage';
          return result.status;
        } finally {
          if (settled || managed || (foreground && current() && needsRefresh()))
            await refresh(current, settled);
        }
      },
      operation.kind !== 'terms' && operation.kind !== 'manage',
    );
  const offers = () =>
    withSession(async handle => {
      const { products } = await accountRequest<{ products: Offer[] }>('billing', {
        handle,
        operation: { kind: 'offers' },
      });
      return products.filter(
        p =>
          (p.plan === 'MONTHLY' || p.plan === 'YEARLY') &&
          p.sku?.trim() &&
          p.price?.trim() &&
          p.name?.trim(),
      );
    });

  const resume = (foreground = false) => {
    if (user.isLoggedIn && user.refreshToken)
      void perform({ kind: 'resume' }, foreground).catch(() => {});
  };
  const foreground = () => {
    if (document.visibilityState === 'visible') resume(true);
  };
  if (appStoreBilling) {
    watch(
      () => [user.sessionRevision, user.refreshToken, user.isLoggedIn],
      () => resume(),
      {
        immediate: true,
      },
    );
    onMounted(() => {
      document.addEventListener('visibilitychange', foreground);
      void listen<boolean | null>('billing-updated', ({ payload }) => {
        // Older observers sent no payload. Only an explicit partial update keeps checkout pending.
        if (user.isLoggedIn && user.refreshToken)
          void withSession((_, current) => refresh(current, payload ?? true)).catch(() => {});
      })
        .then(stop => {
          if (mounted) unlisten = stop;
          else stop();
        })
        .catch(() => {});
    });
    onBeforeUnmount(() => {
      mounted = false;
      document.removeEventListener('visibilitychange', foreground);
      unlisten?.();
    });
  }
  return { offers, perform, revision };
};
