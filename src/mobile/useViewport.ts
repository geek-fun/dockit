import { onBackButtonPress } from '@tauri-apps/api/app';
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch, type Ref } from 'vue';

export const useViewport = (os: string, canBack: Ref<boolean>, back: () => void) => {
  const width = ref(window.innerWidth);
  const height = ref(window.innerHeight);
  const y = ref(0);
  const viewport = window.visualViewport;
  const hidden = ref(document.hidden);
  const split = computed(() => width.value >= 760 && height.value >= 480);
  const rail = computed(() => width.value >= 600);
  const compact = computed(() => height.value < 280);
  const frame = computed(() => ({
    height: height.value + 'px',
    top: y.value + 'px',
    '--visible-height': height.value + 'px',
    '--visible-top': y.value + 'px',
  }));
  let raf = 0;
  const ensureVisible = () => {
    const el = document.activeElement;
    if (
      !(el instanceof HTMLElement) ||
      !el.matches('input,textarea,select') ||
      el.closest('.cm-editor')
    )
      return;
    const area = el.closest('.scroll');
    if (!area) return;
    const field = el.getBoundingClientRect();
    const bounds = area.getBoundingClientRect();
    if (field.top < bounds.top + 12 || field.bottom > bounds.bottom - 12) {
      area.scrollTop += field.top - bounds.top - (bounds.height - field.height) / 2;
    }
  };
  const update = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (viewport && viewport.scale !== 1) return;
      width.value = window.innerWidth;
      height.value = viewport?.height ?? window.innerHeight;
      y.value = viewport?.offsetTop ?? 0;
      void nextTick(ensureVisible);
    });
  };
  const visibility = () => {
    hidden.value = document.hidden;
    update();
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && canBack.value) {
      event.preventDefault();
      back();
    }
  };
  // The Android webview owns root-level navigation. Intercept nested views only.
  if (os === 'android') {
    watch(canBack, (enabled, _, cleanup) => {
      if (!enabled) return;
      const listener = onBackButtonPress(() => {
        if (canBack.value) back();
      }).catch(() => null);
      cleanup(() => {
        void listener.then(x => x?.unregister()).catch(() => {});
      });
    });
  }
  let start: Touch | undefined;
  const edgeStart = (event: TouchEvent) => {
    start =
      event.touches.length === 1 &&
      event.touches[0].clientX < 22 &&
      canBack.value &&
      !(event.target as Element)?.closest(
        'input,select,textarea,.cm-editor,[role=tablist],.scroll-x',
      )
        ? event.touches[0]
        : undefined;
  };
  const cancel = () => {
    start = undefined;
  };
  const edgeEnd = (event: TouchEvent) => {
    const end = event.changedTouches[0];
    if (
      start &&
      end &&
      end.identifier === start.identifier &&
      end.clientX - start.clientX > 80 &&
      Math.abs(end.clientY - start.clientY) < 48 &&
      canBack.value
    ) {
      back();
    }
    cancel();
  };
  onMounted(() => {
    update();
    window.addEventListener('resize', update);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('focusin', update);
    document.addEventListener('keydown', keydown);
    if (os === 'ios') {
      document.addEventListener('touchstart', edgeStart, { passive: true });
      document.addEventListener('touchcancel', cancel);
      document.addEventListener('touchend', edgeEnd);
    }
  });
  onBeforeUnmount(() => {
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', update);
    viewport?.removeEventListener('resize', update);
    viewport?.removeEventListener('scroll', update);
    document.removeEventListener('visibilitychange', visibility);
    document.removeEventListener('focusin', update);
    document.removeEventListener('keydown', keydown);
    document.removeEventListener('touchstart', edgeStart);
    document.removeEventListener('touchcancel', cancel);
    document.removeEventListener('touchend', edgeEnd);
  });
  return { frame, rail, split, hidden, compact, short: computed(() => height.value < 480) };
};
