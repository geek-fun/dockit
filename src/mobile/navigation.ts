import { onBackButtonPress } from '@tauri-apps/api/app';
import { platform } from '@tauri-apps/plugin-os';
import { onBeforeUnmount, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useTabStore } from '@/store';
import { isMobile } from './platform';

const layers =
  '[data-dismissable-layer]:not([data-state="closed"]),[role="alertdialog"][data-state="open"]';

export const useTouchBack = (paneOpen: () => boolean, closePane: () => void) => {
  if (!isMobile) return;
  const route = useRoute();
  const router = useRouter();
  const tabs = useTabStore();
  const android = platform() === 'android';
  const top = () => Array.from(document.querySelectorAll<HTMLElement>(layers)).pop();
  const localBack = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-navigation-back]')).find(
      el => el.getClientRects().length,
    );
  const back = () => {
    if (top()) {
      (document.activeElement ?? document).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    } else if (paneOpen()) closePane();
    else if (localBack()) localBack()?.click();
    else if (route.name !== 'Connect') void router.replace({ name: 'Connect' });
    else if (tabs.activePanel.id) tabs.setActivePanel(0);
  };
  let subscription: ReturnType<typeof onBackButtonPress> | undefined;
  const release = () => {
    void subscription?.then(handle => handle.unregister()).catch(() => {});
    subscription = undefined;
  };
  const sync = () => {
    if (!android) return;
    if (route.name === 'Connect' && !tabs.activePanel.id && !paneOpen() && !top() && !localBack())
      release();
    else if (!subscription) {
      const next = onBackButtonPress(back);
      subscription = next;
      void next.catch(() => {
        if (subscription === next) subscription = undefined;
      });
    }
  };
  const navigationLayer = '[data-dismissable-layer], [data-navigation-back], [role=alertdialog]';
  const observer = new MutationObserver(records => {
    if (
      records.some(r =>
        r.type === 'attributes'
          ? r.attributeName === 'data-navigation-back' ||
            (r.target as Element).matches(navigationLayer)
          : [...r.addedNodes, ...r.removedNodes].some(
              n =>
                n instanceof Element &&
                (n.matches(navigationLayer) || n.querySelector(navigationLayer)),
            ),
      )
    )
      sync();
  });
  let origin: Touch | undefined;
  const begin = (e: TouchEvent) => {
    const target = e.target as Element;
    const point = e.touches[0];
    origin =
      e.touches.length === 1 &&
      point.clientX < 24 &&
      !target.closest('input,textarea,[contenteditable],.monaco-editor,[role=slider]') &&
      top()?.dataset.mobileSurface === 'page' &&
      top()?.contains(target)
        ? point
        : undefined;
  };
  const reset = () => {
    origin = undefined;
  };
  const finish = (e: TouchEvent) => {
    const start = origin;
    reset();
    const end = e.changedTouches[0];
    if (!start || start.identifier !== end.identifier || window.getSelection()?.type === 'Range')
      return;
    const dx = end.clientX - start.clientX;
    if (dx > 72 && dx > 2 * Math.abs(start.clientY - end.clientY)) back();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || top()) return;
    if (paneOpen()) closePane();
    else localBack()?.click();
  };
  watch([() => route.name, () => tabs.activePanel.id, paneOpen], sync, { flush: 'post' });
  onMounted(() => {
    if (android) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-state', 'data-navigation-back'],
      });
      sync();
    } else {
      document.addEventListener('touchstart', begin, { passive: true });
      document.addEventListener('touchend', finish, { passive: true });
      document.addEventListener('touchcancel', reset);
    }
    document.addEventListener('keydown', key);
  });
  onBeforeUnmount(() => {
    observer.disconnect();
    release();
    document.removeEventListener('touchstart', begin);
    document.removeEventListener('touchend', finish);
    document.removeEventListener('touchcancel', reset);
    document.removeEventListener('keydown', key);
  });
};
