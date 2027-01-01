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

const MAX_TIMER_MS = 2_147_483_647;
const EXPIRY_RETRIES = [RETRY_DELAY_MS, MAX_AGE_MS];

type CutoffKind = 'paid' | 'cloud' | 'ultimate';

const activeDeadline = (
  view: {
    ultimateActive: boolean;
    ultimateExpiresAt: string | null;
    cloudActive?: boolean;
    cloudExpiresAt?: string | null;
    paidExpiresAt?: string | null;
  } | null,
  afterMs: number,
  kind?: CutoffKind,
): { kind: CutoffKind; at: number } | null => {
  if (!view) return null;
  // A longer trial can keep cloud access active after the paid term ends.
  const paid =
    view.cloudActive && (!kind || kind === 'paid') ? Date.parse(view.paidExpiresAt ?? '') : NaN;
  const cloud =
    view.cloudActive && (!kind || kind === 'cloud') ? Date.parse(view.cloudExpiresAt ?? '') : NaN;
  const local =
    view.ultimateActive && (!kind || kind === 'ultimate')
      ? Date.parse(view.ultimateExpiresAt ?? '')
      : NaN;
  const candidates = [
    paid > afterMs ? { kind: 'paid' as const, at: paid } : null,
    cloud > afterMs ? { kind: 'cloud' as const, at: cloud } : null,
    local > afterMs ? { kind: 'ultimate' as const, at: local } : null,
  ].filter((entry): entry is { kind: CutoffKind; at: number } => entry !== null);
  if (!candidates.length) return null;
  return candidates.reduce((earliest, entry) => (entry.at < earliest.at ? entry : earliest));
};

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
      (view.cloudActive && Date.parse(view.cloudExpiresAt ?? '') <= now) ||
      (view.cloudActive && Date.parse(view.paidExpiresAt ?? '') <= now);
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
  if (appStoreBilling) {
    const visible = shallowRef(document.visibilityState === 'visible');
    const foreground = () => {
      visible.value = document.visibilityState === 'visible';
      if (visible.value) resume(true);
    };
    // A renewal may arrive without a StoreKit update while the app stays open.
    // Keep the cutoff through a short gap between expiry and a confirmed new term.
    const cutoff = shallowRef<{ session: number; kind: CutoffKind; at: number }>();
    const syncCutoff = () => {
      const session = user.isLoggedIn && user.refreshToken ? user.sessionRevision : null;
      const now = Date.now();
      const prev = cutoff.value;
      if (session === null) {
        cutoff.value = undefined;
        return;
      }
      if (prev && prev.session === session && prev.at <= now) {
        const renewed = activeDeadline(plan.view, prev.at, prev.kind);
        if (!renewed) return;
      }
      const next = activeDeadline(plan.view, now);
      if (next) {
        if (!prev || prev.session !== session || prev.kind !== next.kind || prev.at !== next.at)
          cutoff.value = { session, ...next };
      } else if (prev && (prev.session !== session || prev.at > now)) {
        cutoff.value = undefined;
      }
    };
    watch(
      [
        () => (user.isLoggedIn && user.refreshToken ? user.sessionRevision : null),
        () => plan.view?.paidExpiresAt,
        () => plan.view?.cloudActive,
        () => plan.view?.cloudExpiresAt,
        () => plan.view?.ultimateActive,
        () => plan.view?.ultimateExpiresAt,
      ],
      syncCutoff,
      { immediate: true },
    );
    watch(
      [cutoff, visible],
      ([term, active], _, cleanup) => {
        if (!term || !active) return;
        const { session, at: end } = term;
        let timer: number;
        let cancelled = false;
        const check = async (attempt = 0) => {
          if (cancelled) return;
          const remaining = end - Date.now();
          if (remaining > 0) {
            timer = window.setTimeout(check, Math.min(remaining, MAX_TIMER_MS));
            return;
          }
          if (document.visibilityState !== 'visible') return;
          await withSession(async (_, current) => {
            if (cancelled || session !== user.sessionRevision || !visible.value) return;
            if (
              lastCheck?.session === session &&
              lastCheck.at >= end &&
              Date.now() - lastCheck.at < RETRY_DELAY_MS
            )
              return;
            lastCheck = { session, at: Date.now(), expired: true };
            await refresh(current, false);
          }).catch(() => {});
          if (cancelled) return;
          const delay = EXPIRY_RETRIES[attempt];
          if (delay) timer = window.setTimeout(() => check(attempt + 1), delay);
          else {
            cutoff.value = undefined;
            syncCutoff();
          }
        };
        void check();
        cleanup(() => {
          cancelled = true;
          window.clearTimeout(timer);
        });
      },
      { immediate: true },
    );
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
