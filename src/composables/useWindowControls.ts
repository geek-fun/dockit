import { isMobile } from '@/mobile/platform';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { onBeforeUnmount, onMounted, ref } from 'vue';

const useWindowControls = () => {
  const isMaximized = ref(false);
  const isFullscreen = ref(false);

  let unlistenResize: (() => void) | null = null;

  const refreshState = async (): Promise<void> => {
    try {
      const appWindow = getCurrentWindow();
      const [maximized, fullscreen] = await Promise.all([
        appWindow.isMaximized(),
        appWindow.isFullscreen(),
      ]);
      isMaximized.value = maximized;
      isFullscreen.value = fullscreen;
    } catch {
      // Not in Tauri environment — leave defaults
    }
  };

  const minimize = (): Promise<void> => getCurrentWindow().minimize();
  const toggleMaximize = (): Promise<void> => getCurrentWindow().toggleMaximize();
  const close = (): Promise<void> => getCurrentWindow().close();

  onMounted(() => {
    if (isMobile) return;
    void refreshState();
    getCurrentWindow()
      .onResized(() => {
        void refreshState();
      })
      .then(unlisten => {
        unlistenResize = unlisten;
      })
      .catch(() => undefined);
  });

  onBeforeUnmount(() => {
    unlistenResize?.();
  });

  return { isMaximized, isFullscreen, minimize, toggleMaximize, close };
};

export { useWindowControls };
