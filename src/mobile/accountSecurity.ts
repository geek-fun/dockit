import type { MobileProviders } from './account';
import { accountRequest } from './account';

export type Social = 'apple' | 'google';
export type Method = 'password' | Social;
export type Verification = { method: Method; password: string; email: string };
export type Desktop = {
  id: string;
  name: string;
  platform: string;
  lastSeenAt: string | null;
  modified: string | null;
};
export type Mobile = {
  id: string;
  activationId: string;
  model: string;
  platform: string;
  lastSeenAt: string | null;
};
export type Profile = {
  accountId: string;
  email: string;
  verified: boolean;
  relayDisabled: boolean;
  appleRevoked: boolean;
  methods: Method[];
  currentDeviceId?: string;
  desktopDevices?: Desktop[];
  access: {
    mobile: Record<'phone' | 'tablet', Mobile | null>;
    deviceLimit: number;
    deviceUsed: number;
  };
};

type Side = {
  accountId: string;
  email: string;
  methods: Method[];
  subscriptions: { source: string; plan: string; status: string; renewalPossible: boolean }[];
  trials: unknown[];
  cloudObjects: number;
  desktop: number;
  mobile: number;
};

export type Merge = {
  keep: Side;
  remove: Side;
  reason:
    | 'duplicateProvider'
    | 'bothHaveHistory'
    | 'keepBillingOwner'
    | 'cloudWorkspace'
    | 'noTransfer'
    | 'privileged'
    | null;
  confirmation: string | null;
};

export type Target =
  { kind: 'revoke-mobile'; device: Mobile } | { kind: 'revoke-desktop'; device: Desktop };
export type Operation =
  | { kind: 'email' | 'password' | 'merge' | 'logout-others' | 'delete' }
  | { kind: 'link' | 'unlink'; provider: Social }
  | Target;

type Result = Merge | { challenge: string } | { signOut: boolean; storageError?: boolean };
export const security = <T = Result>(handle: string, change: Record<string, unknown>) =>
  accountRequest<T>('security', { handle, change });

export const socialMethods: Social[] = ['apple', 'google'];
export const linked = (p: Profile, method: Method) =>
  p.methods.includes(method) && !(method === 'apple' && p.appleRevoked);
export const usableMethods = (providers: MobileProviders, p?: Profile) =>
  (['password', ...socialMethods] as Method[]).filter(
    method => (method === 'password' || providers[method]) && (!p || linked(p, method)),
  );
export const credential = (method: Method = 'password'): Verification => ({
  method,
  password: '',
  email: '',
});
const fields = (entry: Verification, other = false) =>
  entry.method === 'password'
    ? {
        method: entry.method,
        password: entry.password,
        ...(other ? { email: entry.email.trim() } : {}),
      }
    : { method: entry.method };

export const changeFields = (
  op: Operation,
  owner: Verification,
  other: Verification,
  email: string,
  password: string,
  confirm: boolean,
) => {
  const base = { kind: op.kind, proof: fields(owner) };
  switch (op.kind) {
    case 'email':
      return { ...base, email: email.trim() };
    case 'password':
      return { ...base, password };
    case 'link':
    case 'unlink':
      return { ...base, provider: op.provider };
    case 'merge':
      return { ...base, other: fields(other, true) };
    case 'delete':
      return { ...base, confirm };
    case 'revoke-mobile':
      return { ...base, activationId: op.device.activationId };
    case 'revoke-desktop':
      return { ...base, deviceId: op.device.id, revision: op.device.modified };
    case 'logout-others':
      return base;
  }
};
