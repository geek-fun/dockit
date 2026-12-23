// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { onBackButtonPress } from '@tauri-apps/api/app';
import { createApp, nextTick, ref } from 'vue';
import { prepareTouch } from '@/mobile';
import { formEvents } from '@/mobile/formEvents';
import { useViewport } from '@/mobile/useViewport';

vi.mock('@tauri-apps/api/app', () => ({ onBackButtonPress: vi.fn() }));
const originalViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
const setViewport = (value: unknown) =>
  Object.defineProperty(window, 'visualViewport', { configurable: true, value });
const root = document.documentElement;
let close: (() => void) | undefined;

afterEach(() => {
  close?.();
  close = undefined;
  if (originalViewport) Object.defineProperty(window, 'visualViewport', originalViewport);
  else Reflect.deleteProperty(window, 'visualViewport');
  document.body.replaceChildren();
  document.head.querySelector('meta[name=viewport]')?.remove();
  root.classList.remove('touch-app');
  root.style.removeProperty('--touch-top');
  root.style.removeProperty('--touch-height');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const prepare = () => {
  const listeners = vi.spyOn(window, 'addEventListener');
  prepareTouch();
  const resize = listeners.mock.calls.find(([event]) => event === 'resize')![1];
  close = () => window.removeEventListener('resize', resize);
};
it('resizes the workspace above the keyboard without treating pinch zoom as a layout change', () => {
  const viewport = Object.assign(new EventTarget(), { height: 812, offsetTop: 0, scale: 1 });
  setViewport(viewport);
  const meta = document.createElement('meta');
  meta.name = 'viewport';
  document.head.append(meta);
  prepare();
  expect(meta.content).toContain('viewport-fit=cover');
  expect(root.classList.contains('touch-app')).toBe(true);
  expect(root.style.getPropertyValue('--touch-height')).toBe('812px');
  viewport.height = 430;
  viewport.dispatchEvent(new Event('resize'));
  viewport.offsetTop = 28;
  viewport.dispatchEvent(new Event('scroll'));
  expect(root.style.getPropertyValue('--touch-top')).toBe('28px');
  viewport.scale = 2;
  viewport.height = 215;
  viewport.dispatchEvent(new Event('resize'));
  expect(root.style.getPropertyValue('--touch-height')).toBe('430px');
});
it('uses the window height when visualViewport is unavailable', () => {
  setViewport(undefined);
  prepare();
  expect(root.style.getPropertyValue('--touch-height')).toBe(window.innerHeight + 'px');
  expect(root.style.getPropertyValue('--touch-top')).toBe('0px');
});

it('allows candidate selection with either IME signal without swallowing the next explicit submit', () => {
  const submit = vi.fn();
  const handlers = formEvents(submit);
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    handlers.keydown(new KeyboardEvent('keydown', { key: 'Enter', ...init }));
    const event = new SubmitEvent('submit', { cancelable: true });
    handlers.submit(event);
    expect(event.defaultPrevented).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    handlers.keyup();
  }
  handlers.submit(new SubmitEvent('submit'));
  handlers.keydown(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
  handlers.focusout();
  handlers.submit(new SubmitEvent('submit'));
  expect(submit).toHaveBeenCalledTimes(2);
});

const mount = (os: string) => {
  const canBack = ref(false);
  const back = vi.fn();
  let layout!: ReturnType<typeof useViewport>;
  const app = createApp({
    setup() {
      layout = useViewport(os, canBack, back);
      return () => null;
    },
  });
  app.mount(document.body.appendChild(document.createElement('div')));
  close = () => app.unmount();
  return { canBack, back, layout };
};
it('leaves edge gestures on tabs and inputs alone, and drops cancelled or vertical swipes', () => {
  const { canBack, back } = mount('ios');
  const tabs = document.body.appendChild(document.createElement('div'));
  tabs.className = 'query-tabs';
  tabs.setAttribute('role', 'tablist');
  const input = document.body.appendChild(document.createElement('input'));
  const touch = (el: HTMLElement, type: string, x: number, y = 10) => {
    const points = [{ identifier: 1, clientX: x, clientY: y }];
    el.dispatchEvent(
      Object.assign(new Event(type, { bubbles: true }), {
        touches: points,
        changedTouches: points,
      }),
    );
  };
  const swipe = (el: HTMLElement, y = 10) => {
    touch(el, 'touchstart', 5);
    touch(el, 'touchend', 110, y);
  };
  swipe(document.body);
  canBack.value = true;
  swipe(tabs);
  swipe(input);
  swipe(document.body, 120);
  touch(document.body, 'touchstart', 5);
  touch(document.body, 'touchcancel', 60);
  touch(document.body, 'touchend', 110);
  expect(back).not.toHaveBeenCalled();
  swipe(document.body);
  expect(back).toHaveBeenCalledTimes(1);
  close!();
  close = undefined;
  swipe(document.body);
  expect(back).toHaveBeenCalledTimes(1);
});
it('releases an Android back listener that finishes registering after navigation to the root', async () => {
  const unregister = vi.fn(async () => {});
  let resolve!: (_listener: Awaited<ReturnType<typeof onBackButtonPress>>) => void;
  vi.mocked(onBackButtonPress).mockReturnValueOnce(
    new Promise(done => {
      resolve = done;
    }),
  );
  const { canBack, back } = mount('android');
  canBack.value = true;
  await nextTick();
  const press = vi.mocked(onBackButtonPress).mock.calls[0][0];
  press({ canGoBack: true });
  canBack.value = false;
  await nextTick();
  press({ canGoBack: true });
  resolve({ plugin: 'app', event: 'back', channelId: 1, unregister });
  await new Promise(done => setTimeout(done, 0));
  expect(unregister).toHaveBeenCalledTimes(1);
  expect(back).toHaveBeenCalledTimes(1);
});
it('keeps focused fields visible and preserves the layout during zoom', async () => {
  vi.useFakeTimers();
  const viewport = Object.assign(new EventTarget(), { height: 680, offsetTop: 0, scale: 1 });
  setViewport(viewport);
  const { layout } = mount('ios');
  const area = document.body.appendChild(document.createElement('div'));
  area.className = 'scroll';
  const field = area.appendChild(document.createElement('input'));
  area.getBoundingClientRect = () => new DOMRect(0, 0, 400, 200);
  field.getBoundingClientRect = () => new DOMRect(10, 270, 200, 40);
  field.focus();
  vi.advanceTimersByTime(32);
  await nextTick();
  expect(area.scrollTop).toBe(190);
  expect(layout.split.value).toBe(true);
  viewport.height = 240;
  viewport.offsetTop = 16;
  document.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(32);
  expect(layout.compact.value).toBe(true);
  expect(layout.short.value).toBe(true);
  expect(layout.split.value).toBe(false);
  expect(layout.rail.value).toBe(true);
  expect(layout.frame.value).toMatchObject({ height: '240px', top: '16px' });
  viewport.scale = 2;
  viewport.height = 120;
  viewport.dispatchEvent(new Event('resize'));
  vi.advanceTimersByTime(32);
  expect(layout.frame.value.height).toBe('240px');
});

it('only intercepts Escape when navigation is available and composition has finished', () => {
  const { back, canBack } = mount('ios');
  const escape = (isComposing = false) =>
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, isComposing }),
    );
  expect(escape()).toBe(true);
  canBack.value = true;
  expect(escape(true)).toBe(true);
  expect(escape()).toBe(false);
  expect(back).toHaveBeenCalledTimes(1);
});
