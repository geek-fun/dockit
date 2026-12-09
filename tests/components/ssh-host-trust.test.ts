// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import SshHostTrust from '@/components/ssh/ssh-host-trust.vue';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@/lang', () => ({
  useLang: () => ({
    t: (key: string, values?: { host: string; port: number }) =>
      values ? `${key} ${values.host}:${values.port}` : key,
  }),
}));

const ipc = vi.mocked(invoke);
const fingerprint = 'SHA256:fixture';
const deferred = <T>() => {
  let resolve!: (_value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
};
const status = () => document.querySelector('[role="status"]');
const dialog = () => document.querySelector('[role="alertdialog"]');
const button = (name: string, parent: Document | Element = document) =>
  [...parent.querySelectorAll('button')].find(element => element.textContent?.trim() === name);
const click = async (name: string, parent?: Document | Element) => {
  const element = button(name, parent);
  expect(element, name).toBeDefined();
  element?.click();
  await nextTick();
};

describe('SSH host trust', () => {
  let app: App | undefined;

  const mount = (host = '  jump.example.test  ', port = 2222) => {
    const props = reactive({ host, port, refreshKey: 0 });
    const container = document.createElement('main');
    document.body.append(container);
    app = createApp({ render: () => h(SshHostTrust, { ...props }) });
    app.mount(container);
    return props;
  };

  beforeEach(() => ipc.mockReset());

  afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
  });

  it('validates the endpoint and refreshes the pin after the profile is tested', async () => {
    ipc.mockResolvedValueOnce(null).mockResolvedValueOnce(fingerprint);
    const props = mount('jump.example.test', 65536);
    expect(status()).toBeNull();
    expect(ipc).not.toHaveBeenCalled();

    props.port = 22;
    props.host = '   jump.example.test   ';
    await vi.waitFor(() => expect(status()?.textContent).toContain('sshTrust.firstUse'));
    expect(ipc).toHaveBeenNthCalledWith(1, 'ssh_host_fingerprint', {
      host: 'jump.example.test',
      port: 22,
    });
    expect(button('sshTrust.clear')).toBeUndefined();

    props.refreshKey++;
    await vi.waitFor(() => expect(status()?.textContent).toContain(fingerprint));
    expect(button('sshTrust.clear')).toBeDefined();
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it('ignores a stale fingerprint response and displays a current read error', async () => {
    const stale = deferred<string>();
    ipc.mockReturnValueOnce(stale.promise).mockRejectedValueOnce(new Error('unreadable'));
    const props = mount();
    expect(status()?.textContent).toContain('sshTrust.loading');

    props.host = 'next.example.test';
    await vi.waitFor(() => expect(status()?.textContent).toContain('sshTrust.readFailed'));
    stale.resolve(fingerprint);
    await stale.promise;
    await nextTick();
    expect(status()?.textContent).toContain('sshTrust.readFailed');
    expect(button('sshTrust.clear')).toBeUndefined();
  });

  it('allows cancellation and waits for a successful clear before refreshing trust', async () => {
    const clear = deferred<void>();
    ipc
      .mockResolvedValueOnce(fingerprint)
      .mockReturnValueOnce(clear.promise)
      .mockResolvedValueOnce(null);
    mount();
    await vi.waitFor(() => expect(status()?.textContent).toContain(fingerprint));
    await click('sshTrust.clear');
    expect(dialog()?.textContent).toContain('jump.example.test:2222');
    await click('sshTrust.cancel', dialog()!);
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(ipc).toHaveBeenCalledTimes(1);

    await click('sshTrust.clear');
    await click('sshTrust.clear', dialog()!);
    expect(ipc).toHaveBeenNthCalledWith(2, 'unpin_ssh_host', {
      host: 'jump.example.test',
      port: 2222,
    });
    expect(button('sshTrust.clearing', dialog()!)?.disabled).toBe(true);
    expect(button('sshTrust.cancel', dialog()!)?.disabled).toBe(true);
    expect(ipc).toHaveBeenCalledTimes(2);

    clear.resolve();
    await vi.waitFor(() => {
      expect(dialog()).toBeNull();
      expect(status()?.textContent).toContain('sshTrust.firstUse');
    });
    expect(ipc).toHaveBeenNthCalledWith(3, 'ssh_host_fingerprint', {
      host: 'jump.example.test',
      port: 2222,
    });
  });

  it('keeps the confirmation open after a failed clear and recovers on retry', async () => {
    ipc
      .mockResolvedValueOnce(fingerprint)
      .mockRejectedValueOnce(new Error('unwritable'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(null);
    mount();
    await vi.waitFor(() => expect(status()?.textContent).toContain(fingerprint));
    await click('sshTrust.clear');
    await click('sshTrust.clear', dialog()!);
    await vi.waitFor(() =>
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
        'sshTrust.clearFailed',
      ),
    );
    expect(status()?.textContent).toContain(fingerprint);
    expect(button('sshTrust.clear', dialog()!)?.disabled).toBe(false);
    expect(ipc).toHaveBeenCalledTimes(2);

    await click('sshTrust.cancel', dialog()!);
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(status()?.textContent).toContain(fingerprint);

    await click('sshTrust.clear');
    expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
    await click('sshTrust.clear', dialog()!);
    await vi.waitFor(() => expect(status()?.textContent).toContain('sshTrust.firstUse'));
    expect(dialog()).toBeNull();
  });
});
