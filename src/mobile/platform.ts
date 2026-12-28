import { platform } from '@tauri-apps/plugin-os';

export const isMobile =
  typeof document !== 'undefined' && document.documentElement.classList.contains('touch-app');

export const isIOS = isMobile && platform() === 'ios';
