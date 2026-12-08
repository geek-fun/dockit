import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAvatarFailureGuard } from '../../src/common/avatarFailure';

describe('avatarFailure', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('allows one re-sign attempt and one delayed reload of the same URL', () => {
    const retry = vi.fn();
    const guard = createAvatarFailureGuard(retry);
    expect(guard.recordFailed('https://oss/a.webp')).toBe(true);
    expect(guard.recordFailed('https://oss/a.webp')).toBe(false);
    expect(retry).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(guard.recordFailed('https://oss/a.webp')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('treats a different URL as a new failure', () => {
    const guard = createAvatarFailureGuard(vi.fn());
    guard.recordFailed('https://oss/a.webp');
    expect(guard.recordFailed('https://oss/b.webp?Expires=2')).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('never records an empty URL', () => {
    const guard = createAvatarFailureGuard(vi.fn());
    expect(guard.recordFailed('')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a pending reload when the avatar changes or the view unmounts', () => {
    const retry = vi.fn();
    const guard = createAvatarFailureGuard(retry);
    guard.recordFailed('https://oss/a.webp');
    guard.cancelRetry();
    vi.runOnlyPendingTimers();
    expect(retry).not.toHaveBeenCalled();
  });

  it('clears the retry limit for a new login with the same URL', () => {
    const guard = createAvatarFailureGuard(vi.fn());
    guard.recordFailed('https://oss/a.webp');
    guard.reset();
    expect(vi.getTimerCount()).toBe(0);
    expect(guard.recordFailed('https://oss/a.webp')).toBe(true);
  });
});
