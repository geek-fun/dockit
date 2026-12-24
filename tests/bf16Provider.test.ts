import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const { mockGetSecret, mockSetSecret, mockListModels, mockValidateConfig } = vi.hoisted(() => ({
  mockGetSecret: vi.fn(),
  mockSetSecret: vi.fn(),
  mockListModels: vi.fn(),
  mockValidateConfig: vi.fn(),
}));

vi.mock('../src/common', async () => {
  const actual =
    await vi.importActual<typeof import('../src/common/constants')>('../src/common/constants');

  return {
    ...actual,
    pureObject: (value: unknown) => JSON.parse(JSON.stringify(value)),
    CustomError: Error,
    ErrorCodes: {},
  };
});
vi.mock('../src/lang', () => ({ lang: { t: (key: string) => key } }));
vi.mock('../src/datasources', () => ({
  ProviderEnum: { BF16: 'BF16' },
  storeApi: {
    getSecret: (...args: unknown[]) => mockGetSecret(...args),
    setSecret: (...args: unknown[]) => mockSetSecret(...args),
    get: vi.fn().mockResolvedValue(2),
    set: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  },
  chatBotApi: {
    listModels: (...args: unknown[]) => mockListModels(...args),
    validateConfig: (...args: unknown[]) => mockValidateConfig(...args),
  },
  validateLlmConfig: vi.fn(),
}));

import { ProviderEnum } from '../src/datasources';
import { useAppStore } from '../src/store/appStore';

describe('bf16.ai provider preset', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    mockSetSecret.mockResolvedValue(undefined);
    mockGetSecret.mockResolvedValue(undefined);
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const bf16 = store.providerConfigs.find(provider => provider.kind === 'bf16');

    expect(bf16).toMatchObject({
      label: 'bf16.ai',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://api.bf16.ai/v1',
      enabled: false,
      apiKey: '',
    });
    expect(bf16?.discoveredModels.map(model => model.label)).toEqual([
      'bf16/auto',
      'bf16/auto:reasoning',
      'deepseek/deepseek-v4.1-flash-uncensored',
      'zai-org/glm-5.3-uncensored',
    ]);
    expect(
      bf16?.discoveredModels.find(model => model.label === 'bf16/auto:reasoning')?.category,
    ).toBe('reasoning');
  });

  it('migrates legacy BF16 settings to the bf16 preset', async () => {
    const store = useAppStore();
    mockGetSecret.mockResolvedValueOnce(undefined).mockResolvedValueOnce([
      {
        provider: ProviderEnum.BF16,
        enabled: true,
        apiKey: 'bf16-test-key',
        model: 'deepseek/deepseek-v4.1-flash-uncensored',
      },
    ]);

    await store.fetchLlmSettings();

    const bf16 = store.providerConfigs.find(provider => provider.kind === 'bf16');
    expect(bf16).toMatchObject({
      id: 'bf16',
      apiKey: 'bf16-test-key',
      baseUrl: 'https://api.bf16.ai/v1',
      enabled: true,
      connected: true,
      discoveredModels: [
        expect.objectContaining({
          label: 'deepseek/deepseek-v4.1-flash-uncensored',
          providerKind: 'bf16',
        }),
      ],
    });
  });

  it('discovers models and validates credentials through the OpenAI-compatible transport', async () => {
    const store = useAppStore();
    await store.updateProviderConfig('bf16', { apiKey: 'bf16-test-key', enabled: true });
    mockListModels.mockResolvedValue(['bf16/auto', 'qwen/qwen4-35b-a3b-uncensored']);
    mockValidateConfig.mockResolvedValue({ valid: true });

    const models = await store.syncProviderModels('bf16');
    expect(mockListModels).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'openai-compatible',
        apiKey: 'bf16-test-key',
        baseUrl: 'https://api.bf16.ai/v1',
      }),
    );
    expect(models.map(model => model.label)).toEqual([
      'bf16/auto',
      'qwen/qwen4-35b-a3b-uncensored',
    ]);

    expect(await store.testProvider('bf16')).toEqual({ valid: true });
    expect(mockValidateConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'openai-compatible',
        apiKey: 'bf16-test-key',
        baseUrl: 'https://api.bf16.ai/v1',
        model: 'bf16/auto',
      }),
    );
  });
});
