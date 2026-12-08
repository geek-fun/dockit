import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useAppStore } from '@/store/appStore';

const { mockGetSecret } = vi.hoisted(() => ({
  mockGetSecret: vi.fn(),
}));
const { mockSetSecret } = vi.hoisted(() => ({
  mockSetSecret: vi.fn(),
}));
const { mockGet } = vi.hoisted(() => ({
  mockGet: vi.fn(),
}));
const { mockSet } = vi.hoisted(() => ({
  mockSet: vi.fn(),
}));
const { mockDelete } = vi.hoisted(() => ({
  mockDelete: vi.fn(),
}));

vi.mock('@/datasources', () => ({
  ProviderEnum: {
    OPEN_AI: 'OPENAI',
    DEEP_SEEK: 'DEEPSEEK',
    OLLAMA: 'OLLAMA',
  },
  chatBotApi: {},
  validateLlmConfig: vi.fn(),
  storeApi: {
    getSecret: (...args: unknown[]) => mockGetSecret(...args),
    setSecret: (...args: unknown[]) => mockSetSecret(...args),
    get: (...args: unknown[]) => mockGet(...args),
    set: (...args: unknown[]) => mockSet(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));

vi.mock('@/lang', () => ({
  lang: {
    global: {
      t: (key: string) => key,
    },
  },
}));

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mockDelete.mockResolvedValue(undefined);
  mockSetSecret.mockResolvedValue(undefined);
  mockSet.mockResolvedValue(undefined);
});

describe('appStore archiveRetentionDays persistence', () => {
  it('defaults archiveRetentionDays to 30 days', () => {
    const store = useAppStore();
    expect(store.chatConfig.archiveRetentionDays).toBe(30);
  });

  it('hydrates stored settings missing archiveRetentionDays to 30 and preserves 0 (Never)', async () => {
    mockGet.mockResolvedValue(2);
    mockGetSecret.mockResolvedValueOnce({
      providers: [],
      models: {},
      chat: { autoCompact: true },
    });

    const store = useAppStore();
    await store.fetchLlmSettings();
    expect(store.chatConfig.archiveRetentionDays).toBe(30);

    mockGetSecret.mockResolvedValueOnce({
      providers: [],
      models: {},
      chat: { archiveRetentionDays: 0 },
    });
    await store.fetchLlmSettings();
    expect(store.chatConfig.archiveRetentionDays).toBe(0);
  });

  it('persists archiveRetentionDays via saveChatSettings and rolls back on failure', async () => {
    const store = useAppStore();
    const ok = await store.saveChatSettings({ archiveRetentionDays: 14 });
    expect(ok).toEqual({ success: true });
    expect(store.chatConfig.archiveRetentionDays).toBe(14);
    expect(mockSetSecret).toHaveBeenCalledWith(
      'llmSettings',
      expect.objectContaining({
        chat: expect.objectContaining({ archiveRetentionDays: 14 }),
      }),
    );

    mockSetSecret.mockRejectedValueOnce(new Error('Disk full'));
    const failed = await store.saveChatSettings({ archiveRetentionDays: 90 });
    expect(failed.success).toBe(false);
    expect(store.chatConfig.archiveRetentionDays).toBe(14);
  });
});
