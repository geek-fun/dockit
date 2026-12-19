import { isTauri } from '@tauri-apps/api/core';
import { platform } from '@tauri-apps/plugin-os';

import 'virtual:uno.css';
import './assets/styles/index.css';

const host = (): string => {
  const target = import.meta.env.TAURI_PLATFORM;
  if (target === 'ios' || target === 'android') return target;
  if (!isTauri()) return 'browser';
  try {
    return platform();
  } catch {
    return target || 'unknown';
  }
};

const os = host();
if (['browser', 'macos', 'windows', 'linux'].includes(os)) {
  void import('./desktop');
} else {
  void import('./mobile').then(({ mountMobile }) => mountMobile(os));
}
