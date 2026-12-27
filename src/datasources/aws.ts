import { invoke } from '@tauri-apps/api/core';

export type AwsAuth = {
  kind: 'profile' | 'sso' | 'assumeRole' | 'accessKey';
  identityId?: string;
  profileName?: string;
  region?: string;
  expirationTimestamp?: number;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  accountId?: string;
  principalId?: string;
  principalRole?: string;
  roleName?: string;
  ssoRegion?: string;
  startUrl?: string;
  roleArn?: string;
  sourceProfileName?: string;
  stsRegion?: string;
  mfaSerial?: string;
  hasExternalId?: boolean;
};

export type AwsProfile = Pick<AwsAuth, 'region' | 'roleName' | 'roleArn' | 'accountId'> & {
  profileName: string;
  sourceProfile?: string;
};

export const awsExpiry = (auth: AwsAuth): number => {
  const value = auth.expirationTimestamp ?? 0;
  return auth.kind === 'sso' && value >= 100_000_000_000 ? Math.floor(value / 1000) : value;
};

export const awsIdentityKey = (auth?: AwsAuth) =>
  auth?.kind === 'profile' && auth.profileName ? 'profile:' + auth.profileName : auth?.identityId;

export const isAwsReady = (auth?: AwsAuth): boolean =>
  !!(
    auth &&
    (awsIdentityKey(auth) ||
      (auth.accessKeyId &&
        auth.secretAccessKey &&
        (auth.kind === 'accessKey' || auth.sessionToken)))
  );

export const protectAwsAuth = async (auth: AwsAuth): Promise<AwsAuth> => {
  if (awsIdentityKey(auth)) {
    const { accessKeyId: _id, secretAccessKey: _secret, sessionToken: _token, ...reference } = auth;
    return reference;
  }
  if (!isAwsReady(auth)) throw new Error('Configure AWS credentials before saving.');
  return invoke<AwsAuth>('aws_store_identity', { auth });
};

export const forgetAwsAuth = (identityId: string) =>
  invoke<void>('aws_forget_identity', { identityId });

export type AwsDevice = {
  requestId: string;
  verificationUri: string;
  userCode: string;
  interval: number;
  expiresIn: number;
};
type PollStatus = 'success' | 'pending' | 'slowDown' | 'expired' | 'denied' | 'cancelled' | 'error';
export type AwsPrincipal = { account: string; role: string; id: string };
export const awsApi = {
  verify: (auth: AwsAuth, region: string) =>
    invoke<AwsPrincipal>('aws_verify_identity', { auth, region }),
  discover: (config: Record<string, unknown>) =>
    invoke<{ resources: Array<{ name: string; endpoint?: string }>; warnings: string[] }>(
      'aws_discover_search',
      { config },
    ),
  profiles: () => invoke<AwsProfile[]>('aws_list_profiles_with_roles'),
  start: (startUrl: string, ssoRegion: string) =>
    invoke<AwsDevice>('aws_sso_start_device_auth', { startUrl, ssoRegion }),
  cancel: (requestId: string) => invoke<void>('aws_sso_cancel', { requestId }),
  poll: (requestId: string) => invoke<{ status: PollStatus }>('aws_sso_poll_token', { requestId }),
  accounts: (requestId: string) =>
    invoke<{ accountId: string; accountName: string }[]>('aws_sso_list_accounts', { requestId }),
  roles: (requestId: string, accountId: string) =>
    invoke<{ roleName: string }[]>('aws_sso_list_roles', { requestId, accountId }),
  sso: (requestId: string, accountId: string, roleName: string, identityId?: string) =>
    invoke<AwsAuth>('aws_sso_get_role_credentials', { requestId, accountId, roleName, identityId }),
  assume: (request: AwsAuth, mfaToken?: string, externalId?: string) =>
    invoke<AwsAuth>('aws_assume_role', { request, mfaToken, externalId }),
};

const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });

export const waitForSso = async (device: AwsDevice, signal: AbortSignal): Promise<PollStatus> => {
  let interval = Math.max(1, device.interval) * 1000;
  const deadline = Date.now() + device.expiresIn * 1000;
  while (!signal.aborted) {
    await delay(Math.min(interval, deadline - Date.now()), signal);
    if (signal.aborted) return 'cancelled';
    if (Date.now() >= deadline) return 'expired';
    const { status } = await awsApi.poll(device.requestId);
    if (signal.aborted) return 'cancelled';
    if (status === 'slowDown') interval += 5000;
    else if (status !== 'pending') return status;
  }
  return 'cancelled';
};

export const inferOpenSearch = (host: string) => {
  const hostname = host
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/:]/)[0];
  const classic = hostname.match(/^.+\.([a-z0-9-]+)\.(aoss|es)\.amazonaws\.com(?:\.cn)?$/);
  const next = hostname.match(/^([a-z0-9-]+)\.aoss\.([a-z0-9-]+)\.on\.aws$/);
  return {
    region: next?.[2] ?? classic?.[1],
    service: next || classic?.[2] === 'aoss' ? ('aoss' as const) : ('es' as const),
    accountEndpoint: !!next && /^\d{12}$/.test(next[1]),
  };
};
