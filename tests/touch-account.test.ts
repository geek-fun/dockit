import { beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-shell';
import { openConsoleUrl, openLoginUrl, openRegisterUrl } from '@/datasources/authService';
import { accountPage, openPlan, restoreMobile } from '@/mobile/account';
import type { Operation, Profile } from '@/mobile/accountSecurity';
import {
  changeFields,
  credential,
  linked,
  security,
  usableMethods,
} from '@/mobile/accountSecurity';

vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  accountPage.value = null;
});

it('opens the matching mobile form and keeps the desktop checkout closed', async () => {
  await openLoginUrl();
  expect(accountPage.value).toBe('login');
  await openRegisterUrl();
  expect(accountPage.value).toBe('register');
  await openConsoleUrl();
  expect(accountPage.value).toBe('manage');
  accountPage.value = null;
  const launchCheckout = vi.fn();
  openPlan(launchCheckout);
  expect(accountPage.value).toBe('manage');
  expect(launchCheckout).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it('restores only a complete native identity and passes the local reference to the store', async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ handle: 'incomplete' })
    .mockResolvedValueOnce({
      accountId: 'acct',
      handle: 'local-reference',
      email: 'user@example.com',
    });
  expect(await restoreMobile()).toBeNull();
  expect(await restoreMobile()).toBeNull();
  expect(await restoreMobile()).toEqual({
    token: 'local-reference',
    userId: 'acct',
    username: 'user@example.com',
    email: 'user@example.com',
  });
  expect(invoke).toHaveBeenCalledWith('mobile_account', { request: { action: 'restore' } });
});

const summary: Profile = {
  accountId: 'user',
  email: 's***@example.com',
  verified: true,
  methods: ['password', 'apple', 'google'],
  appleRevoked: false,
  relayDisabled: false,
  access: { deviceUsed: 0, deviceLimit: 3, mobile: { phone: null, tablet: null } },
};

it('offers only linked, authorized methods supported on this device for owner proof', () => {
  const providers = { google: true, apple: true };
  expect(usableMethods(providers, summary)).toEqual(['password', 'apple', 'google']);
  const revoked = { ...summary, appleRevoked: true };
  expect(linked(revoked, 'apple')).toBe(false);
  expect(usableMethods(providers, revoked)).toEqual(['password', 'google']);
  expect(
    usableMethods({ apple: false, google: false }, { ...summary, methods: ['apple'] }),
  ).toEqual([]);
  expect(usableMethods(providers, { ...summary, methods: ['google'] })).toEqual(['google']);
});

it('keeps the two proofs separate and drops irrelevant password and email fields', () => {
  const owner = { ...credential('apple'), password: 'stale', email: 'unused@example.com' };
  const other = { ...credential(), email: ' second@example.com ', password: 'second-password' };
  expect(changeFields({ kind: 'merge' }, owner, other, 'unrelated', 'unused', false)).toEqual({
    kind: 'merge',
    proof: { method: 'apple' },
    other: { method: 'password', email: 'second@example.com', password: 'second-password' },
  });
  expect(changeFields({ kind: 'link', provider: 'google' }, owner, other, '', '', false)).toEqual({
    kind: 'link',
    provider: 'google',
    proof: { method: 'apple' },
  });
  expect(changeFields({ kind: 'password' }, other, owner, '', 'new-password', false)).toEqual({
    kind: 'password',
    password: 'new-password',
    proof: { method: 'password', password: 'second-password' },
  });
});

it('targets a mobile activation or desktop revision, never a device name or account supplied by the view', async () => {
  const phone = {
    model: 'Phone',
    id: 'mobile',
    activationId: 'target',
    platform: 'ios',
    lastSeenAt: null,
  };
  const desktop = {
    name: 'Computer',
    id: 'desk',
    platform: 'linux',
    modified: '2026-01-01T00:00:00.000Z',
    lastSeenAt: null,
  };
  const build = (op: Operation) =>
    changeFields(op, credential('google'), credential(), '', '', false);
  const proof = { method: 'google' };
  expect(build({ kind: 'revoke-mobile', device: phone })).toEqual({
    kind: 'revoke-mobile',
    proof,
    activationId: 'target',
  });
  expect(build({ kind: 'revoke-desktop', device: desktop })).toEqual({
    kind: 'revoke-desktop',
    proof,
    deviceId: 'desk',
    revision: desktop.modified,
  });
  await security('local-reference', build({ kind: 'logout-others' }));
  expect(invoke).toHaveBeenCalledWith('mobile_account', {
    request: {
      action: 'security',
      handle: 'local-reference',
      change: { kind: 'logout-others', proof },
    },
  });
});
