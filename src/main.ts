import 'virtual:uno.css';
import './assets/styles/index.css';
import { isTauri } from '@tauri-apps/api/core';
import { platform } from '@tauri-apps/plugin-os';

const target = import.meta.env.TAURI_PLATFORM;
const isMobile =
  target === 'ios' ||
  target === 'android' ||
  (isTauri() && ['ios', 'android'].includes(platform()));

const start = async () => {
  if (isMobile) {
    const { prepareTouch } = await import('./mobile');
    // The desktop module reads the touch class at import time. Keep its import below this call.
    prepareTouch();
  }
  await import('./desktop');
};

void start();
