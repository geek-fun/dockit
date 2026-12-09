// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import SshTunnelSection from '@/components/ssh/ssh-tunnel-section.vue';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@/store', () => ({
  useEntitlementStore: () => ({ isLocalUltimate: true, refreshEntitlement: vi.fn() }),
  useSshProfileStore: () => ({ profiles: [], fetchProfiles: vi.fn() }),
}));
vi.mock('@/components/upgrade', () => ({ UltimateFeatureStrip: {} }));
vi.mock('@/components/ui/combobox', () => ({ SearchableSelect: { render: () => null } }));

it('tests the ordered SSH route with one command and displays the route result', async () => {
  const ipc = vi.mocked(invoke);
  let finishTest!: (_result: { success: boolean; message: string }) => void;
  const pendingTest = new Promise<{ success: boolean; message: string }>(resolve => {
    finishTest = resolve;
  });
  ipc
    .mockResolvedValueOnce('http://127.0.0.1:1234')
    .mockReturnValueOnce(pendingTest)
    .mockRejectedValueOnce(new Error('SSH route unavailable'));
  const route = { enabled: true, profileIds: ['jump', 'target'], useSystemProxy: true };
  const container = document.createElement('div');
  document.body.append(container);
  const app = createApp({
    render: () =>
      h(SshTunnelSection, {
        modelValue: route,
        remoteHost: 'db.example.test',
        remotePort: 443,
      }),
  });
  app.config.globalProperties.$t = (key: string) => key;
  app.mount(container);

  try {
    await vi.waitFor(() => expect(ipc).toHaveBeenCalledWith('detect_system_proxy'));
    ipc.mockClear();
    const testButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="connection.ssh.testConnection"]',
    )!;
    testButton.click();
    await nextTick();
    expect(testButton.disabled).toBe(true);
    testButton.click();
    expect(ipc.mock.calls).toEqual([['test_ssh_route', { route }]]);

    finishTest({ success: true, message: 'Both SSH hops connected' });
    await vi.waitFor(() => expect(container.textContent).toContain('Both SSH hops connected'));
    expect(testButton.disabled).toBe(false);
    testButton.click();
    await vi.waitFor(() => expect(container.textContent).toContain('SSH route unavailable'));
    expect(testButton.disabled).toBe(false);
  } finally {
    app.unmount();
    container.remove();
  }
});
