import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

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
  ProviderEnum: { CHEAPAIMODEL: 'CHEAPAIMODEL' },
  storeApi: {
    getSecret: vi.fn(),
    setSecret: vi.fn(),
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
  },
  chatBotApi: { listModels: vi.fn(), validateConfig: vi.fn() },
  validateLlmConfig: vi.fn(),
}));

import { useAppStore } from '../src/store/appStore';

describe('cheapaimodel provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const cheapaimodel = store.providerConfigs.find(provider => provider.kind === 'cheapaimodel');

    expect(cheapaimodel).toMatchObject({
      label: 'cheapaimodel',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://api.cheapaimodel.ai/v1',
      enabled: false,
      apiKey: '',
    });
    expect(cheapaimodel?.discoveredModels.map(model => model.label)).toEqual([
      'deepseek-v4-1-flash',
      'glm-5.3-flash',
      'kimi-k3',
    ]);
  });
});
