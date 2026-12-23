// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SafetyDialogs from '@/components/connection-safety/safety-dialogs.vue';

const { events, invoke, store, tabs } = vi.hoisted(() => ({
  events: new Map<string, (_event: { payload: unknown }) => void>(),
  invoke: vi.fn(),
  tabs: { updateAwsSession: vi.fn() },
  store: {
    connections: [{ name: 'orders', auth: { kind: 'profile', profileName: 'dev' } }],
    pinAwsPrincipal: vi.fn(),
    updateAwsSession: vi.fn(),
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, fn: (_event: { payload: unknown }) => void) => {
    events.set(name, fn);
    return () => events.delete(name);
  },
}));
vi.mock('@/store', () => ({
  useTabStore: () => tabs,
  useConnectionStore: () => store,
  connectionAuth: (c: { auth: unknown }) => c.auth,
}));
vi.mock('@/datasources', () => import('@/datasources/aws'));
vi.mock('@/lang', () => ({ useLang: () => ({ t: (s: string) => s }) }));
vi.mock('@/views/connect/components/aws-identity-fields.vue', () => ({
  default: { render: () => null },
}));
vi.mock('@/components/ui/button', () => ({ Button: 'button' }));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: {
    props: ['open'],
    emits: ['update:open'],
    setup:
      (props: { open: boolean }, ctx: { emit: Function; slots: { default: Function } }) => () =>
        props.open
          ? h(
              'section',
              {
                onKeydown: (event: KeyboardEvent) => {
                  if (event.key === 'Escape') ctx.emit('update:open', false);
                },
              },
              ctx.slots.default(),
            )
          : null,
  },
  DialogContent: 'article',
  DialogHeader: 'header',
  DialogTitle: 'h1',
  DialogDescription: 'p',
  DialogFooter: 'footer',
}));

let app: ReturnType<typeof createApp>;
const emit = async (name: string, payload: unknown) => {
  events.get(name)!({ payload });
  await nextTick();
};
const open = (requestId: string) =>
  emit('write-approval', {
    requestId,
    operation: requestId,
    name: 'orders',
    source: 'Import',
    target: 'users',
    environment: 'production',
    preview: '{"mode":"append"}',
    truncated: true,
    expiresAt: Math.floor(Date.now() / 1000) + 180,
  });
const click = async (approve: boolean) => {
  document.querySelectorAll('button')[approve ? 1 : 0].click();
  await Promise.resolve();
  await nextTick();
};
beforeEach(() => {
  vi.clearAllMocks();
  app = createApp(SafetyDialogs);
  app.config.globalProperties.$t = (s: string) => s;
  app.mount(document.body);
});
afterEach(async () => {
  app.unmount();
  await nextTick();
  expect(events.size).toBe(0);
});

it('removes cancelled entries by request ID, including queued ones', async () => {
  await open('first');
  await open('second');
  await open('third');
  await emit('write-approval-cancelled', 'second');
  expect(document.body.textContent).toContain('first');
  await emit('write-approval-cancelled', 'first');
  expect(document.body.textContent).toContain('third');
  await click(true);
  expect(invoke).toHaveBeenCalledWith('resolve_write_approval', {
    requestId: 'third',
    approved: true,
  });
  expect(document.querySelector('section')).toBeNull();
});

it('dismisses expired approvals, failed cancellation and Escape without trapping the user', async () => {
  await open('expired');
  invoke.mockRejectedValueOnce('This approval has expired');
  await click(true);
  expect(document.querySelector('section')).toBeNull();
  await open('cancel');
  invoke.mockRejectedValueOnce('IPC unavailable');
  await click(false);
  expect(document.querySelector('section')).toBeNull();
  await open('escape');
  document.querySelector('section')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await Promise.resolve();
  await nextTick();
  expect(invoke).toHaveBeenLastCalledWith('resolve_write_approval', {
    requestId: 'escape',
    approved: false,
  });
  expect(document.querySelector('section')).toBeNull();
});

it('keeps a retryable error local to its own approval', async () => {
  await open('first');
  invoke.mockRejectedValueOnce('IPC unavailable');
  await click(true);
  expect(document.querySelector('[role=alert]')?.textContent).toContain('IPC unavailable');
  let reject!: (_error: string) => void;
  invoke.mockReturnValueOnce(
    new Promise((_, r) => {
      reject = r;
    }),
  );
  await click(true);
  await open('second');
  await emit('write-approval-cancelled', 'first');
  reject('old error');
  await Promise.resolve();
  await nextTick();
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(document.body.textContent).toContain('second');
  await click(false);
  expect(document.querySelector('section')).toBeNull();
});

it('uses the selected profile for recovery, pinning and session updates', async () => {
  const identity = { kind: 'profile', profileName: 'dev', identityId: 'stale' };
  const principal = { id: 'caller', role: 'dev', account: '111111111111' };
  await emit('aws-session-required', { ...identity, reason: 'expired' });
  expect(document.body.textContent).toContain('aws sso login --profile dev');
  await emit('aws-principal-verified', { ...identity, principal });
  expect(store.pinAwsPrincipal).toHaveBeenCalledWith('profile:dev', principal);
  expect(tabs.updateAwsSession).toHaveBeenCalledWith('profile:dev', principal);
  await emit('aws-session-updated', { ...identity, expirationTimestamp: 123 });
  expect(store.updateAwsSession).toHaveBeenCalledWith('profile:dev', 123);
  expect(document.querySelector('section')).toBeNull();
});
