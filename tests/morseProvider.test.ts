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
  ProviderEnum: { MORSE: 'MORSE' },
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

describe('Morse provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const morse = store.providerConfigs.find(provider => provider.kind === 'morse');

    expect(morse).toMatchObject({
      label: 'Morse',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://inference.trymorse.ai/v1',
      enabled: false,
      apiKey: '',
    });
    expect(morse?.discoveredModels.map(model => model.label)).toEqual([
      'deepseek/deepseek-v4.1-flash',
      'z-ai/glm-5.3-uncensored',
      'qwen/qwen3-coder',
    ]);
  });
});
