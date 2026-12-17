import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { chatBotApi } from '../src/datasources';
import { useAppStore } from '../src/store/appStore';

vi.mock('../src/common', async () => ({
  ...(await vi.importActual<typeof import('../src/common/constants')>('../src/common/constants')),
  pureObject: (value: unknown) => JSON.parse(JSON.stringify(value)),
  CustomError: Error,
  ErrorCodes: {},
}));
vi.mock('../src/lang', () => ({ lang: { t: (key: string) => key } }));
vi.mock('../src/datasources', () => ({
  ProviderEnum: {},
  storeApi: { setSecret: vi.fn() },
  chatBotApi: { listModels: vi.fn() },
}));

const providerId = 'rapid-mlx';
const baseUrl = 'http://127.0.0.1:8000/v1';

describe('Rapid-MLX provider preset', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActivePinia(createPinia());
  });

  it('ships as an opt-in keyless OpenAI-compatible preset', () => {
    const store = useAppStore();
    const provider = store.providerConfigs.find(provider => provider.kind === providerId);

    expect(provider).toMatchObject({
      label: 'Rapid-MLX',
      apiCompatibility: 'openai-compatible',
      authMode: 'none',
      apiKey: '',
      baseUrl,
      enabled: false,
      discoveredModels: [],
    });
  });

  it.each([
    { modelIds: ['model-a', 'model-b'], scenario: 'models are available' },
    { modelIds: [], scenario: 'the model list is empty' },
  ])('discovers models and marks the provider connected when $scenario', async ({ modelIds }) => {
    const store = useAppStore();
    await store.updateProviderConfig(providerId, { enabled: true });
    vi.mocked(chatBotApi.listModels).mockResolvedValueOnce(modelIds);

    await store.syncProviderModels(providerId);

    expect(chatBotApi.listModels).toHaveBeenCalledWith({
      provider: 'openai-compatible',
      apiKey: '',
      baseUrl,
      proxyMode: 'none',
      httpProxy: undefined,
    });
    const provider = store.providerConfigs.find(provider => provider.kind === providerId);
    expect(provider?.discoveredModels.map(model => model.label)).toEqual(modelIds);
    expect(provider?.connected).toBe(true);
  });
});
