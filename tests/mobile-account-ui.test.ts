// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { purgeWorkspace } from '@/sync';
import { invoke } from '@tauri-apps/api/core';
import { createApp, nextTick, reactive, type App } from 'vue';
import { accountPage, openAccount } from '@/mobile/account';
import MobileAccount from '@/mobile/MobileAccount.vue';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@/store/userStore', () => ({ useUserStore: () => mockUser }));
vi.mock('@/store/entitlementStore', () => ({ useEntitlementStore: () => mockPlan }));
vi.mock('@/store/deviceStore', () => ({ useDeviceStore: () => ({ $reset: mockReset }) }));
vi.mock('@/sync', async () => ({
  ...(await import('@/sync/visibility')),
  purgeWorkspace: vi.fn(async () => undefined),
  WorkspaceSync: { template: '<section data-sync />' },
}));
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: { value: 'enUS' },
    t: (key: string, args?: { provider?: string }) =>
      args?.provider ? key + ' ' + args.provider : key,
  }),
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: { template: '<div><slot/></div>' },
  DialogContent: { template: '<section><slot/></section>' },
  DialogTitle: { template: '<h2><slot/></h2>' },
}));
vi.mock('@/components/ui/button', () => ({ Button: { template: '<button><slot/></button>' } }));
vi.mock('@/components/ui/input', () => ({
  Input: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
}));

const identity = { handle: 'local-ref', accountId: 'owner', email: 'owner@example.com' };
const mockUser = reactive({
  userId: identity.accountId,
  refreshToken: identity.handle,
  isLoggedIn: false,
  email: '',
  setAuth: vi.fn(),
  setRefreshToken: vi.fn(),
});
const mockPlan = {
  view: null as string | null,
  sessionRejections: 0,
  clearCachedEntitlement: vi.fn(),
  refreshEntitlement: vi.fn(),
  clearSessionState: vi.fn(async () => {
    mockUser.isLoggedIn = false;
  }),
};
const mockReset = vi.fn();
const profile = {
  accountId: identity.accountId,
  methods: ['password', 'apple'],
  verified: true,
  currentDeviceId: 'local',
  access: {
    deviceUsed: 1,
    deviceLimit: 3,
    mobile: {
      phone: {
        id: 'remote',
        activationId: 'phone-slot',
        platform: 'android',
        model: 'Phone',
        lastSeenAt: null,
      },
      tablet: {
        id: 'local',
        activationId: 'tablet-slot',
        platform: 'ios',
        model: 'Tablet',
        lastSeenAt: '2026-02-01T08:00:00Z',
      },
    },
  },
  desktopDevices: [
    { id: 'desk', name: 'Laptop', platform: 'macOS', modified: 'rev-2', lastSeenAt: 'invalid' },
  ],
};
const ipc = vi.mocked(invoke);
let app: App;
const port = { onmessage: (_event: { data: unknown }) => {}, close: vi.fn() };
const originalChannel = Object.getOwnPropertyDescriptor(globalThis, 'MessageChannel');
const settle = async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await nextTick();
};
const field = (name: string) =>
  document.querySelector<HTMLInputElement>('input[name="' + name + '"]')!;
const fill = async (name: string, value: string) => {
  const el = field(name);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
};
const button = (key: string) => {
  const el = Array.from(document.querySelectorAll('button')).find(b =>
    b.textContent?.trim().startsWith(key),
  );
  if (!el) throw new Error('Missing button ' + key + ' in ' + document.body.textContent);
  return el;
};
const click = async (key: string) => {
  button(key).click();
  await settle();
};
const submit = () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const send = async () => {
  expect(submit().disabled).toBe(false);
  submit().click();
  await settle();
};
const confirm = async () => {
  document.querySelector<HTMLInputElement>('[type="checkbox"]')!.click();
  await nextTick();
};
const lastRequest = (request: Record<string, unknown>) =>
  expect(ipc).toHaveBeenLastCalledWith('mobile_account', { request });
const securityRequest = (change: Record<string, unknown>) =>
  expect(ipc).toHaveBeenCalledWith('mobile_account', {
    request: { action: 'security', handle: identity.handle, change },
  });
const manage = async (summary: unknown = profile) => {
  mockUser.isLoggedIn = true;
  ipc.mockResolvedValueOnce({ apple: true, google: true }).mockResolvedValueOnce(summary);
  openAccount();
  await settle();
};
beforeEach(() => {
  vi.clearAllMocks();
  ipc.mockReset().mockResolvedValue({ apple: true, google: true });
  Object.assign(mockUser, {
    isLoggedIn: false,
    userId: identity.accountId,
    refreshToken: identity.handle,
    email: '',
  });
  Object.assign(mockPlan, { view: 'previous', sessionRejections: 2 });
  Object.defineProperty(globalThis, 'MessageChannel', {
    configurable: true,
    value: class {
      port1 = port;
      port2 = {};
    },
  });
  accountPage.value = null;
  app = createApp(MobileAccount);
  app.mount(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  app.unmount();
  accountPage.value = null;
  document.body.replaceChildren();
  if (originalChannel) Object.defineProperty(globalThis, 'MessageChannel', originalChannel);
  else Reflect.deleteProperty(globalThis, 'MessageChannel');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const verify = async (action = 'login') => {
  await send();
  const frame = document.querySelector('iframe')!;
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  frame.dispatchEvent(new Event('load'));
  expect(post).toHaveBeenCalledWith({ action }, 'https://console.geekfun.club', [
    expect.anything(),
  ]);
};
const answer = async (data: unknown = { status: 'verified', token: 'proof' }) => {
  port.onmessage({ data });
  await settle();
};

it('requires verification once and resets the old entitlement before refreshing the new session', async () => {
  openAccount();
  await settle();
  expect(accountPage.value).toBe('login');
  await fill('email', identity.email);
  await fill('password', 'example-password');
  await verify();
  expect(field('password').disabled).toBe(true);
  expect(mockUser.setAuth).not.toHaveBeenCalled();
  ipc.mockResolvedValueOnce(identity);
  await answer();
  await answer();
  lastRequest({
    action: 'login',
    email: identity.email,
    password: 'example-password',
    verification: 'proof',
  });
  expect(mockReset).toHaveBeenCalledTimes(1);
  expect(mockUser.setAuth).toHaveBeenCalledWith(
    identity.handle,
    identity.email,
    identity.email,
    identity.accountId,
  );
  expect(mockUser.setRefreshToken).toHaveBeenCalledWith(identity.handle);
  expect(mockPlan.view).toBeNull();
  expect(mockPlan.sessionRejections).toBe(0);
  expect(mockPlan.clearCachedEntitlement.mock.invocationCallOrder[0]).toBeLessThan(
    mockPlan.refreshEntitlement.mock.invocationCallOrder[0],
  );
  expect(mockPlan.refreshEntitlement).toHaveBeenCalledWith(true);
  expect(accountPage.value).toBeNull();
  expect(port.close).toHaveBeenCalledTimes(1);
});

it('guards email registration behind consent and sends a single verification code', async () => {
  openAccount('login');
  await settle();
  await click('mobileAccount.register');
  expect(button('mobileAccount.send').disabled).toBe(true);
  await fill('email', ' ' + identity.email + ' ');
  expect(button('mobileAccount.send').disabled).toBe(false);
  await click('mobileAccount.send');
  lastRequest({ action: 'code', register: true, email: identity.email });
  expect(button('60 s').disabled).toBe(true);
  await fill('password', 'example-password');
  await fill('code', '123456');
  expect(submit().disabled).toBe(true);
  await confirm();
  await verify('register');
  ipc.mockResolvedValueOnce(identity);
  await answer();
  lastRequest({
    action: 'register',
    email: identity.email,
    code: '123456',
    password: 'example-password',
    consent: true,
    verification: 'proof',
  });
  expect(accountPage.value).toBeNull();
});

it('uses only the active login method and ignores a late verification after cancellation', async () => {
  openAccount('login');
  await settle();
  await fill('email', identity.email);
  await fill('password', 'discard-me');
  await verify();
  await click('mobileAccount.cancel');
  await answer();
  expect(ipc).toHaveBeenCalledTimes(1);
  await click('mobileAccount.useCode');
  expect(field('password')).toBeNull();
  await fill('code', '123456');
  await verify();
  ipc.mockResolvedValueOnce(identity);
  await answer();
  lastRequest({
    action: 'loginCode',
    code: '123456',
    email: identity.email,
    verification: 'proof',
  });
});

it('hides sync by default even for a signed-in account outside the store sandbox', async () => {
  await manage();
  expect(button('accountSecurity.devices')).toBeDefined();
  expect(document.querySelector('[data-sync]')).toBeNull();
});

const enableSyncInTest = async () => {
  vi.spyOn(await import('@/sync'), 'workspaceSyncVisible', 'get').mockReturnValue(true);
};

it('loads the correct remote device and revokes only its activation', async () => {
  await enableSyncInTest();
  await manage();
  expect(document.querySelector('[data-sync]')).not.toBeNull();
  await click('accountSecurity.devices');
  expect(document.querySelector('[data-sync]')).toBeNull();
  expect(document.body.textContent).toContain('accountSecurity.here');
  expect(document.body.textContent).toContain('iPadOS');
  expect(
    Array.from(document.querySelectorAll('button')).filter(
      el => el.textContent === 'plan.section.logout',
    ),
  ).toHaveLength(1);
  await click('plan.section.logout');
  expect(document.body.textContent).toContain('Phone');
  await fill('password', 'check-owner');
  ipc.mockResolvedValueOnce({ signOut: false }).mockResolvedValueOnce(profile);
  await send();
  securityRequest({
    kind: 'revoke-mobile',
    activationId: 'phone-slot',
    proof: { method: 'password', password: 'check-owner' },
  });
  expect(document.body.textContent).toContain('accountSecurity.updated');
  expect(mockPlan.clearSessionState).not.toHaveBeenCalled();
});

it('rejects malformed verification tokens and does not trust later messages on the same port', async () => {
  openAccount('login');
  await settle();
  await fill('email', identity.email);
  await fill('password', 'sample-password');
  await verify();
  await answer({ status: 'verified', token: 'x'.repeat(2049) });
  await answer();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('mobileAccount.verifyError');
  expect(ipc).toHaveBeenCalledTimes(1);
  expect(mockUser.setAuth).not.toHaveBeenCalled();
});

it('recovers when verification times out and closes its port', async () => {
  openAccount('login');
  await settle();
  await fill('email', identity.email);
  await fill('password', 'sample-password');
  vi.useFakeTimers();
  submit().click();
  await nextTick();
  const frame = document.querySelector('iframe')!;
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  frame.dispatchEvent(new Event('load'));
  vi.advanceTimersByTime(60000);
  await nextTick();
  expect(document.querySelector('iframe')).toBeNull();
  expect(port.close).toHaveBeenCalledTimes(1);
  expect(submit().disabled).toBe(false);
  expect(ipc).toHaveBeenCalledTimes(1);
});

it('keeps password login, billing and sign-out available for the shared test account', async () => {
  await enableSyncInTest();
  const sandbox = { apple: false, google: false, sandbox: true };
  ipc.mockResolvedValueOnce(sandbox);
  openAccount('login');
  await settle();
  expect(document.body.textContent).not.toContain('mobileAccount.reset');
  expect(document.body.textContent).not.toContain('mobileAccount.useCode');
  expect(document.body.textContent).not.toContain('mobileAccount.register');
  expect(field('password')).toBeDefined();
  accountPage.value = null;
  await settle();
  mockUser.isLoggedIn = true;
  ipc.mockResolvedValueOnce(sandbox);
  openAccount();
  await settle();
  expect(document.body.textContent).toContain('plan.section.logout');
  expect(document.body.textContent).not.toContain('mobileAccount.delete');
  expect(document.querySelector('[data-sync]')).toBeNull();
});

it('requires explicit phone replacement after a verified test account login', async () => {
  ipc.mockResolvedValueOnce({ apple: false, google: false, sandbox: true });
  openAccount('login');
  await settle();
  await fill('email', identity.email);
  await fill('password', 'example-password');
  await verify();
  ipc.mockResolvedValueOnce({ confirmation: 'pending', deviceClass: 'phone', model: 'Phone' });
  await answer();
  expect(accountPage.value).toBe('replace');
  expect(mockUser.setAuth).not.toHaveBeenCalled();
  ipc.mockResolvedValueOnce(identity);
  await send();
  lastRequest({ action: 'confirm', confirmation: 'pending' });
  expect(mockUser.setAuth).toHaveBeenCalledTimes(1);
});

it('sends recovery and legal requests to the native app without the previous password', async () => {
  openAccount('login');
  await settle();
  for (const doc of ['terms', 'privacy']) {
    await click('mobileAccount.' + doc);
    lastRequest({ action: 'legal', document: doc });
  }
  await fill('email', identity.email);
  await fill('password', 'discard-me');
  await click('mobileAccount.reset');
  await send();
  lastRequest({ action: 'reset', email: identity.email });
  expect(field('password').value).toBe('');
  expect(document.body.textContent).toContain('mobileAccount.resetSent');
});

it('cancels a pending provider registration and requires consent before accepting another', async () => {
  openAccount('login');
  await settle();
  ipc.mockResolvedValueOnce({ registration: 'aborted' });
  await click('mobileAccount.google');
  lastRequest({ action: 'provider', provider: 'google' });
  expect(submit().disabled).toBe(true);
  await click('mobileAccount.cancel');
  lastRequest({ action: 'cancel' });
  ipc.mockResolvedValueOnce({ registration: 'fresh' });
  await click('mobileAccount.apple');
  expect(submit().disabled).toBe(true);
  await confirm();
  ipc.mockResolvedValueOnce(identity);
  await send();
  lastRequest({ action: 'consent', registration: 'fresh', consent: true });
  expect(mockUser.setAuth).toHaveBeenCalledTimes(1);
});

it('only replaces another tablet after explicit confirmation and never reuses a cancelled request', async () => {
  openAccount('login');
  await settle();
  const pending = { confirmation: 'old', deviceClass: 'tablet', model: 'Tablet' };
  ipc.mockResolvedValueOnce(pending);
  await click('mobileAccount.apple');
  expect(accountPage.value).toBe('replace');
  await click('mobileAccount.cancel');
  lastRequest({ action: 'cancel' });
  expect(mockUser.setAuth).not.toHaveBeenCalled();
  ipc.mockResolvedValueOnce({ ...pending, confirmation: 'new' });
  await click('mobileAccount.apple');
  ipc.mockResolvedValueOnce(identity);
  await send();
  lastRequest({ action: 'confirm', confirmation: 'new' });
  expect(accountPage.value).toBeNull();
});

it.each([
  ['SESSION_REJECTED', 'expired'],
  ['429', 'slow'],
  ['4291', 'verifyError'],
  ['5044', 'modelError'],
  ['5043', 'expired'],
  ['4012', 'conflict'],
  ['4014', 'needPassword'],
  ['network', 'network'],
  ['account_storage', 'storage'],
  ['unknown', 'failed'],
])('keeps the login form usable without exposing provider error %s', async (reason, label) => {
  openAccount('login');
  await settle();
  ipc.mockRejectedValueOnce(reason);
  await click('mobileAccount.google');
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('mobileAccount.' + label);
  expect(mockUser.setAuth).not.toHaveBeenCalled();
  expect(button('mobileAccount.google').disabled).toBe(false);
});

it('blocks unlinking the only method and adding a password before email verification', async () => {
  await manage({ ...profile, methods: ['apple'], verified: false });
  expect(button('Apple').disabled).toBe(true);
  expect(button('accountSecurity.setPassword').disabled).toBe(true);
  expect(document.body.textContent).toContain('accountSecurity.last');
});

it('links and unlinks a provider with fresh proof, without reusing discarded passwords', async () => {
  await manage();
  await click('accountSecurity.link Google');
  await fill('password', 'discard-me');
  await click('Apple');
  expect(field('password')).toBeNull();
  ipc
    .mockResolvedValueOnce({ signOut: false })
    .mockResolvedValueOnce({ ...profile, methods: ['password', 'google'] });
  await send();
  securityRequest({ kind: 'link', provider: 'google', proof: { method: 'apple' } });
  await click('accountSecurity.unlink Google');
  expect(field('password').value).toBe('');
  await fill('password', 'new-proof');
  ipc.mockResolvedValueOnce({ signOut: true });
  await send();
  securityRequest({
    kind: 'unlink',
    provider: 'google',
    proof: { method: 'password', password: 'new-proof' },
  });
  expect(accountPage.value).toBe('login');
});

it('prevents mismatched passwords, duplicate changes and cross-session responses', async () => {
  await manage();
  await click('accountSecurity.password');
  await fill('password', 'old-pass');
  await fill('new-password', 'new-password');
  await fill('repeat', 'mistyped');
  expect(submit().disabled).toBe(true);
  expect(document.body.textContent).toContain('accountSecurity.mismatch');
  await fill('repeat', 'new-password');
  let finish!: (_value: unknown) => void;
  ipc.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  await send();
  expect(submit().disabled).toBe(true);
  document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  securityRequest({
    kind: 'password',
    password: 'new-password',
    proof: { method: 'password', password: 'old-pass' },
  });
  expect(ipc).toHaveBeenCalledTimes(3);
  mockUser.refreshToken = 'different-session';
  finish({ signOut: true });
  await settle();
  expect(mockPlan.clearSessionState).not.toHaveBeenCalled();
  expect(accountPage.value).toBeNull();
});

it('keeps the email challenge separate from owner proof, allows retry and clears it on restart', async () => {
  await manage();
  await click('accountSecurity.email');
  await fill('password', 'old-pass');
  await fill('new-email', 'next@example.com');
  ipc.mockResolvedValueOnce({ challenge: 'change-email' });
  await send();
  securityRequest({
    kind: 'email',
    email: 'next@example.com',
    proof: { method: 'password', password: 'old-pass' },
  });
  expect(field('password')).toBeNull();
  await fill('code', '123456');
  ipc.mockRejectedValueOnce('4022');
  await send();
  securityRequest({ kind: 'verify-email', challenge: 'change-email', code: '123456' });
  expect(document.body.textContent).toContain('accountSecurity.codeError');
  await click('accountSecurity.restart');
  expect(field('password').value).toBe('');
  expect(field('new-email').value).toBe('');
  expect(field('code')).toBeNull();
});

it('sends only the selected desktop revision and keeps logout-others separate from deactivation', async () => {
  await manage();
  await click('accountSecurity.devices');
  await click('accountSecurity.deactivate');
  await click('Apple');
  ipc.mockResolvedValueOnce({ signOut: false }).mockResolvedValueOnce(profile);
  await send();
  securityRequest({
    kind: 'revoke-desktop',
    deviceId: 'desk',
    revision: 'rev-2',
    proof: { method: 'apple' },
  });
  await click('accountSecurity.logout-others');
  await fill('password', 'proof');
  ipc.mockResolvedValueOnce({ signOut: false }).mockResolvedValueOnce(profile);
  await send();
  securityRequest({ kind: 'logout-others', proof: { method: 'password', password: 'proof' } });
  await click('accountSecurity.back');
  expect(mockPlan.clearSessionState).not.toHaveBeenCalled();
  await click('plan.section.logout');
  expect(mockPlan.clearSessionState).toHaveBeenCalledTimes(1);
  expect(accountPage.value).toBeNull();
});

it('requires confirmation for deletion and returns to login after clearing the session', async () => {
  await manage();
  await click('mobileAccount.delete');
  await click('Apple');
  expect(submit().disabled).toBe(true);
  await confirm();
  ipc.mockResolvedValueOnce({ signOut: true });
  await send();
  securityRequest({ kind: 'delete', proof: { method: 'apple' }, confirm: true });
  expect(mockPlan.clearSessionState).toHaveBeenCalledTimes(1);
  expect(accountPage.value).toBe('login');
  expect(purgeWorkspace).toHaveBeenCalledWith(identity.accountId);
  expect(document.body.textContent).toContain('accountSecurity.deleted');
});

it('discards the deleted workspace before sign-out and keeps a cleanup warning on the login page', async () => {
  await manage();
  await click('mobileAccount.delete');
  await click('Apple');
  await confirm();
  vi.mocked(purgeWorkspace).mockRejectedValueOnce(new Error('storage'));
  ipc.mockResolvedValueOnce({ signOut: true });
  await send();
  expect(purgeWorkspace).toHaveBeenCalledBefore(mockPlan.clearSessionState);
  expect(accountPage.value).toBe('login');
  expect(document.body.textContent).toContain('accountSecurity.deleted');
  expect(document.body.textContent).toContain('accountSecurity.cleanupFailed');
});

it('reports incomplete device cleanup without asking for a second account deletion', async () => {
  await manage();
  await click('mobileAccount.delete');
  await click('Apple');
  await confirm();
  ipc.mockResolvedValueOnce({ signOut: true, storageError: true });
  await send();
  expect(accountPage.value).toBe('login');
  expect(purgeWorkspace).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain('accountSecurity.deleted');
  expect(document.body.textContent).toContain('accountSecurity.cleanupFailed');
});

const side = {
  email: 'masked@example.com',
  desktop: 1,
  mobile: 1,
  trials: [],
  cloudObjects: 2,
  subscriptions: [],
};
const preview = {
  keep: {
    ...side,
    accountId: 'first-id',
    methods: ['apple'],
    subscriptions: [{ source: 'store', plan: 'Ultimate', status: 'active', renewalPossible: true }],
  },
  remove: { ...side, accountId: 'second-id', methods: ['password', 'google'] },
  confirmation: 'preview-ref',
  reason: null,
};
const review = async (result: unknown = preview) => {
  await manage();
  await click('accountSecurity.merge');
  await click('Apple');
  await fill('other-email', 'second@example.com');
  await fill('other-password', 'second-proof');
  ipc.mockResolvedValueOnce(result);
  await send();
  securityRequest({
    kind: 'merge',
    proof: { method: 'apple' },
    other: { method: 'password', email: 'second@example.com', password: 'second-proof' },
  });
};
it('distinguishes masked accounts and confirms only the reviewed merge token', async () => {
  await review();
  for (const text of ['first-id', 'second-id', 'accountSecurity.renew'])
    expect(document.body.textContent).toContain(text);
  expect(field('other-password')).toBeNull();
  expect(submit().disabled).toBe(true);
  await confirm();
  ipc.mockResolvedValueOnce({ signOut: true });
  await send();
  securityRequest({ kind: 'confirm-merge', confirmation: 'preview-ref' });
  expect(accountPage.value).toBe('login');
});
it('blocks a conflicting merge even if the user submits the form directly', async () => {
  await review({ ...preview, reason: 'bothHaveHistory', confirmation: null });
  expect(document.body.textContent).toContain('accountSecurity.blocked');
  expect(submit()).toBeNull();
  document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(ipc).toHaveBeenCalledTimes(3);
});
it('invalidates a cancelled preview and clears both proofs', async () => {
  await review();
  await click('mobileAccount.cancel');
  securityRequest({ kind: 'cancel-merge', confirmation: 'preview-ref' });
  await click('accountSecurity.merge');
  expect(field('password').value).toBe('');
  expect(field('other-password').value).toBe('');
});
it('requires a fresh review after the merge expires', async () => {
  await review();
  await confirm();
  ipc.mockRejectedValueOnce('4022');
  await send();
  securityRequest({ kind: 'cancel-merge', confirmation: 'preview-ref' });
  expect(document.body.textContent).toContain('accountSecurity.recheckMerge');
  expect(field('other-password').value).toBe('');
});
it('rejects a summary for another account and recovers after a manual refresh', async () => {
  await manage({ ...profile, accountId: 'other' });
  expect(document.body.textContent).toContain('mobileAccount.failed');
  expect(document.body.textContent).not.toContain('accountSecurity.devices');
  ipc.mockResolvedValueOnce(profile);
  await click('plan.section.refresh');
  expect(mockPlan.refreshEntitlement).toHaveBeenCalledWith(true);
  expect(button('accountSecurity.devices').disabled).toBe(false);
});
it('clears a rejected session without displaying the previous profile', async () => {
  await manage();
  ipc.mockRejectedValueOnce(new Error('SESSION_REJECTED'));
  await click('plan.section.refresh');
  expect(mockPlan.clearSessionState).toHaveBeenCalledTimes(1);
  expect(accountPage.value).toBe('login');
  expect(document.body.textContent).toContain('mobileAccount.expired');
});

it('fails closed if the verification frame cannot receive its private message port', async () => {
  openAccount('login');
  await settle();
  await fill('email', identity.email);
  await fill('password', 'test-password');
  await send();
  const frame = document.querySelector('iframe')!;
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {
    throw new Error('frame unavailable');
  });
  frame.dispatchEvent(new Event('load'));
  await nextTick();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('mobileAccount.verifyError');
  expect(port.close).toHaveBeenCalledTimes(1);
  expect(ipc).toHaveBeenCalledTimes(1);
});

it('leaves the account accessible if clearing a rejected session fails', async () => {
  await manage();
  mockPlan.clearSessionState.mockRejectedValueOnce(new Error('storage error'));
  ipc.mockRejectedValueOnce('SESSION_REJECTED');
  await click('plan.section.refresh');
  expect(accountPage.value).toBe('manage');
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('mobileAccount.storage');
});

it('does not mark a malformed change response as successful', async () => {
  await manage();
  await click('accountSecurity.email');
  await fill('password', 'proof');
  await fill('new-email', 'new@example.com');
  ipc.mockResolvedValueOnce({ signOut: 'not-a-boolean' });
  await send();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('mobileAccount.failed');
  expect(mockPlan.clearSessionState).not.toHaveBeenCalled();
  expect(field('new-email').value).toBe('new@example.com');
});

it('disables destructive changes when the only social method has been revoked', async () => {
  await manage({ ...profile, methods: ['apple'], appleRevoked: true });
  await click('mobileAccount.delete');
  await confirm();
  expect(submit().disabled).toBe(true);
  expect(document.body.textContent).toContain('accountSecurity.noMethod');
  document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(ipc).toHaveBeenCalledTimes(2);
  expect(mockPlan.clearSessionState).not.toHaveBeenCalled();
});

it('uses a new port on frame reload and ignores stale verification responses', async () => {
  openAccount('login');
  await settle();
  await fill('email', identity.email);
  await fill('password', 'example-password');
  await send();
  const frame = document.querySelector('iframe')!;
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  frame.dispatchEvent(new Event('load'));
  const stale = port.onmessage;
  frame.dispatchEvent(new Event('load'));
  expect(post.mock.calls[0][2][0]).not.toBe(post.mock.calls[1][2][0]);
  stale({ data: { status: 'failed' } });
  expect(document.querySelector('iframe')).toBe(frame);
  await answer({ status: 'failed' });
  expect(document.querySelector('iframe')).toBeNull();
});
