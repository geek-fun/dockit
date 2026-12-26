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
  const localBack = () => {
    const scope = paneOpen()
      ? '#app-utility-pane [data-navigation-back]'
      : '[data-navigation-back]';
    return Array.from(document.querySelectorAll<HTMLElement>(scope)).find(
      el => !el.closest('[inert]') && el.getClientRects().length,
    );
  };
  const closeLocal = () => {
    const target = localBack();
    if (target) target.click();
    else if (paneOpen()) closePane();
    else return false;
    return true;
  };
  let composing: EventTarget | null = null;
  const trackComposition = (event: Event) => {
    if (event.type === 'compositionstart') composing = event.target;
    else if (event.target === composing) composing = null;
  };
  const back = () => {
    if (composing && composing === document.activeElement) return;
    const layer = top();
    const target = document.activeElement;
    if (layer || target?.matches('[role=searchbox]')) {
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      (target ?? document).dispatchEvent(escape);
      if (layer || escape.defaultPrevented) return;
    }
    if (closeLocal()) return;
    if (route.name !== 'Connect') void router.replace({ name: 'Connect' });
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
      const next = onBackButtonPress(() => {
        if (subscription === next) back();
      });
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
  let origin: { point: Touch; layer: HTMLElement } | undefined;
  const begin = (e: TouchEvent) => {
    const target = e.target as Element;
    const point = e.touches[0];
    origin = undefined;
    if (
      e.touches.length !== 1 ||
      point.clientX >= 24 ||
      target.closest('input,textarea,[contenteditable],.monaco-editor,[role=slider]')
    )
      return;
    const layer = top();
    if (layer?.dataset.mobileSurface === 'page' && layer.contains(target))
      origin = { point, layer };
  };
  const reset = () => {
    origin = undefined;
  };
  const finish = (e: TouchEvent) => {
    const gesture = origin;
    reset();
    if (!gesture || gesture.layer !== top() || gesture.layer.dataset.mobileSurface !== 'page')
      return;
    const start = gesture.point;
    const end = e.changedTouches[0];
    if (!end || start.identifier !== end.identifier || window.getSelection()?.type === 'Range')
      return;
    const dx = end.clientX - start.clientX;
    if (dx > 72 && dx > 2 * Math.abs(start.clientY - end.clientY)) back();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || top()) return;
    if (closeLocal()) e.preventDefault();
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
    document.addEventListener('compositionstart', trackComposition, true);
    document.addEventListener('compositionend', trackComposition, true);
    document.addEventListener('blur', trackComposition, true);
    document.addEventListener('keydown', key);
  });
  onBeforeUnmount(() => {
    observer.disconnect();
    release();
    document.removeEventListener('touchstart', begin);
    document.removeEventListener('touchend', finish);
    document.removeEventListener('touchcancel', reset);
    document.removeEventListener('compositionstart', trackComposition, true);
    document.removeEventListener('compositionend', trackComposition, true);
    document.removeEventListener('blur', trackComposition, true);
    document.removeEventListener('keydown', key);
  });
};
