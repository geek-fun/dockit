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
  ProviderEnum: { RUNCRATE: 'RUNCRATE' },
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

describe('Runcrate provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const runcrate = store.providerConfigs.find(provider => provider.kind === 'runcrate');

    expect(runcrate).toMatchObject({
      label: 'Runcrate',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://api.runcrate.ai/v1',
      enabled: false,
      apiKey: '',
    });
    expect(runcrate?.discoveredModels.map(model => model.label)).toEqual([
      'deepseek-ai/DeepSeek-V4.1-Flash',
      'zai-org/GLM-5.3',
      'moonshotai/Kimi-K2.6',
    ]);
  });
});
