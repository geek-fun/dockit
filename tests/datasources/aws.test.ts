import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { awsApi, awsExpiry, protectAwsAuth, waitForSso } from '../../src/datasources/aws';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const device = {
  requestId: 'opaque',
  expiresIn: 120,
  interval: 2,
  userCode: 'code',
  verificationUri: 'https://example.invalid/',
};
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('AWS device authorization', () => {
  it('backs off cumulatively and never passes client secrets or device codes to the webview', async () => {
    vi.useFakeTimers();
    const poll = vi
      .mocked(invoke)
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'slowDown' })
      .mockResolvedValueOnce({ status: 'slowDown' })
      .mockResolvedValueOnce({ status: 'success' });
    const result = waitForSso(device, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(4000);
    expect(poll).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(6999);
    expect(poll).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(12000);
    expect(poll).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe('success');
    expect(poll).toHaveBeenCalledWith('aws_sso_poll_token', { requestId: 'opaque' });
  });
  it('cancels during an outstanding poll even when the service reports success', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const poll = vi.spyOn(awsApi, 'poll').mockImplementation(async () => {
      abort.abort();
      return { status: 'success' };
    });
    const result = waitForSso(device, abort.signal);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toBe('cancelled');
    expect(poll).toHaveBeenCalledTimes(1);
  });
  it('stops at the device deadline without another poll', async () => {
    vi.useFakeTimers();
    const result = waitForSso({ ...device, expiresIn: 1 }, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe('expired');
    expect(invoke).not.toHaveBeenCalled();
  });
  it('normalizes old SSO values once and keeps STS seconds', () => {
    expect(awsExpiry({ kind: 'sso', expirationTimestamp: 1900000000123 })).toBe(1900000000);
    expect(awsExpiry({ kind: 'sso', expirationTimestamp: 1900000000 })).toBe(1900000000);
    expect(awsExpiry({ kind: 'assumeRole', expirationTimestamp: 1900000000 })).toBe(1900000000);
  });
  it('drops credentials when reusing an identity reference', async () => {
    const auth = { kind: 'accessKey' as const, identityId: 'ref' };
    expect(
      await protectAwsAuth({
        ...auth,
        secretAccessKey: 'secret',
        sessionToken: 'token',
        accessKeyId: 'id',
      }),
    ).toEqual(auth);
    expect(invoke).not.toHaveBeenCalled();
  });
});
