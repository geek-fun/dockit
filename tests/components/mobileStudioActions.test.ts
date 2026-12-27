// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, Teleport } from 'vue';
import AppMainBar from '@/layout/components/app-main-bar.vue';

vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@/layout/components/window-controls.vue', () => ({ default: () => null }));

it('keeps a running session stop action outside the inert workspace on a phone', async () => {
  const overlay = ref(false);
  const stop = vi.fn();
  const app = createApp({
    render: () => [
      h(
        'main',
        { inert: overlay.value },
        h(AppMainBar, {
          leadingTrack: 'open',
          pageTitle: 'Data Studio',
          showWindowControls: false,
          overlayOpen: overlay.value,
        }),
      ),
      h('aside', { id: 'app-pane-header-actions' }),
      h(
        Teleport,
        { to: '#app-main-bar-actions', defer: true },
        h('button', { onClick: stop }, 'Stop'),
      ),
    ],
  });
  const host = document.body.appendChild(document.createElement('div'));
  app.mount(host);
  try {
    const control = host.querySelector('button')!;
    expect(control.closest('main')).toBeTruthy();
    overlay.value = true;
    await nextTick();
    expect(host.querySelector('aside button')).toBe(control);
    expect(control.closest('[inert]')).toBeNull();
    control.click();
    expect(stop).toHaveBeenCalledOnce();
    overlay.value = false;
    await nextTick();
    expect(host.querySelector('main button')).toBe(control);
  } finally {
    app.unmount();
    host.remove();
  }
});
