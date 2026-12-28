// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { expect, it, vi } from 'vitest';
import ContextIndicator from '@/components/context-indicator.vue';
import { lang } from '@/lang';

const { ask, compact, error } = vi.hoisted(() => ({
  ask: vi.fn(),
  compact: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/mobile/platform', () => ({ isIOS: true }));
vi.mock('@/store/dataStudioStore', () => ({ useDataStudioStore: () => ({ sessions: [] }) }));
vi.mock('@/store/userStore', () => ({ useUserStore: () => ({ sessionRevision: 1 }) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask }));
vi.mock('@/composables', () => ({
  useMessageService: () => ({ success: vi.fn(), error }),
}));
vi.mock('@/datasources/agentApi', () => ({
  compactAgentSession: compact,
  getAgentContextUsage: vi.fn(),
  onAgentContextUsage: async () => vi.fn(),
}));
it('requests permission before manual compaction and rejects a changed recipient', async () => {
  const root = document.createElement('div');
  const settings = { provider: 'custom-openai', baseUrl: 'https://compact.example/v1' };
  const app = createApp({ render: () => h(ContextIndicator, { sessionId: 's1', settings }) }).use(
    lang,
  );
  const click = async (selector: string) => {
    root.querySelector<HTMLButtonElement>(selector)!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await nextTick();
  };
  try {
    app.mount(root);
    await click('.context-indicator__trigger');
    ask.mockResolvedValueOnce(false);
    await click('.context-indicator__action');
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(ask.mock.calls[0][0]).toContain('https://compact.example');
    expect(compact).not.toHaveBeenCalled();
    ask.mockImplementationOnce(async () => {
      settings.baseUrl = 'https://changed.example';
      return true;
    });
    await click('.context-indicator__action');
    expect(compact).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce(true);
    compact.mockResolvedValue({ capacity: 1000, used_tokens: 10 });
    await click('.context-indicator__action');
    expect(compact).toHaveBeenCalledExactlyOnceWith('s1', settings);
    settings.baseUrl = 'file:///secret';
    await click('.context-indicator__action');
    expect(error).toHaveBeenCalledOnce();
    expect(error.mock.calls[0][0]).not.toContain('secret');
    expect(compact).toHaveBeenCalledOnce();
  } finally {
    app.unmount();
  }
});
