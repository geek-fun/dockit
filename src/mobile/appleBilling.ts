import { listen } from '@tauri-apps/api/event';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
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

export const useAppleBilling = () => {
  const user = useUserStore();
  const plan = useEntitlementStore();
  const revision = ref(0);
  let mounted = true;
  let unlisten: (() => void) | undefined;
  let queue: Promise<void> = Promise.resolve();

  // Silent retries must never overlap a native purchase or follow a switch of accounts.
  const enqueue = <T>(work: (handle: string, current: () => boolean) => Promise<T>) => {
    const handle = user.refreshToken;
    const owner = user.sessionRevision;
    const current = () =>
      mounted &&
      appStoreBilling &&
      user.isLoggedIn &&
      !!handle &&
      user.refreshToken === handle &&
      user.sessionRevision === owner;
    const run = queue.then(async () => {
      if (!current()) throw new Error('cancelled');
      const value = await work(handle, current);
      if (!current()) throw new Error('cancelled');
      return value;
    });
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  const refresh = async (current: () => boolean) => {
    if (!current()) return;
    await plan.refreshEntitlement(true);
    if (current()) revision.value++;
  };
  const perform = (operation: Action) =>
    enqueue(async (handle, current) => {
      const result = await accountRequest<Result>('billing', { handle, operation });
      if (result.status === 'synced' || operation.kind === 'manage') await refresh(current);
      return result.status;
    });
  const offers = () =>
    enqueue(async handle => {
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

  const resume = () => {
    if (user.isLoggedIn && user.refreshToken) void perform({ kind: 'resume' }).catch(() => {});
  };
  const foreground = () => {
    if (document.visibilityState === 'visible') resume();
  };
  if (appStoreBilling) {
    watch(() => [user.sessionRevision, user.refreshToken, user.isLoggedIn], resume, {
      immediate: true,
    });
    onMounted(() => {
      document.addEventListener('visibilitychange', foreground);
      void listen('billing-updated', () => {
        if (user.isLoggedIn && user.refreshToken)
          void enqueue((_, current) => refresh(current)).catch(() => {});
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
