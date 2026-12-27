import { describe, expect, it } from 'vitest';
import mobile from '../../src-tauri/capabilities/mobile.json';
import android from '../../src-tauri/tauri.android.conf.json';
import base from '../../src-tauri/tauri.conf.json';
import ios from '../../src-tauri/tauri.ios.conf.json';
import { isSafeAvatarUrl } from '../../src/datasources/authService';

const policy = base.app.security.csp;

describe('WebView isolation', () => {
  it('keeps scripts and editor workers local and allows only native IPC connections', () => {
    expect(policy['default-src']).toBe("'none'");
    expect(policy['script-src']).toBe("'self'");
    expect(policy['worker-src']).toBe("'self'");
    expect(policy['connect-src'].split(' ').sort()).toEqual(
      ["'self'", 'ipc:', 'http://ipc.localhost', 'https://ipc.localhost'].sort(),
    );
    for (const directive of ['frame-src', 'base-uri', 'object-src', 'form-action'] as const) {
      expect(policy[directive]).toBe("'none'");
    }
  });

  it('limits remote images to trusted avatar origins', () => {
    const images = policy['img-src'].filter(source => !["'self'", 'data:'].includes(source));
    expect(images).toContain('https://console.geekfun.club');
    for (const source of images) {
      expect(isSafeAvatarUrl(source)).toBe(true);
    }
  });

  it.each([ios, android])(
    'allows only the mobile verification frame without remote IPC',
    platform => {
      expect(platform.app.security.capabilities).toEqual(['mobile']);
      expect(mobile).not.toHaveProperty('remote');
      expect(platform.app.security.csp).toEqual({
        'frame-src':
          'https://console.geekfun.club/mobile-verification.html https://console.geekfun.club/mobile-verification',
      });
    },
  );
});
