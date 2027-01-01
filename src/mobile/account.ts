import { invoke } from '@tauri-apps/api/core';
import { platform } from '@tauri-apps/plugin-os';
import { shallowRef } from 'vue';
import { isMobile } from './platform';

export const appStoreBilling = isMobile && typeof window !== 'undefined' && platform() === 'ios';

export type AccountPage =
  'billing' | 'login' | 'register' | 'reset' | 'manage' | 'replace' | 'consent';
export type MobileIdentity = { handle: string; accountId: string; email: string };
export type MobileProviders = { apple: boolean; google: boolean; sandbox?: boolean };
export type AuthResult =
  | MobileIdentity
  | { confirmation: string; model: string; deviceClass: 'phone' | 'tablet' }
  | { registration: string };

export const accountPage = shallowRef<AccountPage | null>(null);
export const openAccount = (page: AccountPage = 'manage') => {
  accountPage.value = page;
};

export const accountRequest = <T>(action: string, fields: Record<string, unknown> = {}) =>
  invoke<T>('mobile_account', { request: { action, ...fields } });

export const restoreMobile = async () => {
  const record = await accountRequest<MobileIdentity | null>('restore');
  if (!record?.handle || !record.accountId) return null;
  return {
    token: record.handle,
    userId: record.accountId,
    username: record.email,
    email: record.email,
  };
};

export const openPlan = (desktop: () => unknown) => {
  if (isMobile) openAccount(appStoreBilling ? 'billing' : 'manage');
  else return desktop();
};
