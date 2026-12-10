// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, shallowRef, type App } from 'vue';
import { useLiquidIndicator } from '@/composables/useLiquidIndicator';

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('cancels the pending frame and snaps to the active element when reduced motion turns on', async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  vi.stubGlobal('requestAnimationFrame', () => 42);
  const cancelFrame = vi.fn();
  vi.stubGlobal('cancelAnimationFrame', cancelFrame);

  const container = document.createElement('div');
  const first = document.createElement('button');
  const second = document.createElement('button');
  container.getBoundingClientRect = () => new DOMRect(0, 0, 200, 48);
  first.getBoundingClientRect = () => new DOMRect(0, 0, 100, 48);
  second.getBoundingClientRect = () => new DOMRect(100, 0, 100, 48);
  container.append(first, second);
  const mountPoint = document.createElement('div');
  document.body.append(container, mountPoint);

  const active = shallowRef(first);
  let indicator!: ReturnType<typeof useLiquidIndicator>;
  app = createApp({
    setup() {
      indicator = useLiquidIndicator({
        containerRef: shallowRef(container),
        getActiveElement: () => active.value,
        watchSources: [active],
      });
      return () => null;
    },
  });
  app.mount(mountPoint);
  await nextTick();
  expect(indicator.indicatorStyle.value.transform).toBe('translate3d(0px, 0px, 0)');

  active.value = second;
  await nextTick();
  expect(indicator.isMoving.value).toBe(true);

  media.matches = true;
  media.dispatchEvent(Object.assign(new Event('change'), { matches: true }));
  await nextTick();

  expect(cancelFrame).toHaveBeenCalledWith(42);
  expect(indicator.isMoving.value).toBe(false);
  expect(indicator.indicatorStyle.value.transform).toBe('translate3d(100px, 0px, 0)');
});
