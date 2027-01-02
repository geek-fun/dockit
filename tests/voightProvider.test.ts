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
  ProviderEnum: { VOIGHT: 'VOIGHT' },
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

describe('Voight provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const voight = store.providerConfigs.find(provider => provider.kind === 'voight');

    expect(voight).toMatchObject({
      label: 'Voight',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://gateway.voight.xyz/v1',
      enabled: false,
      apiKey: '',
    });
    expect(voight?.discoveredModels.map(model => model.label)).toEqual([
      'qwen/qwen3.8-27b',
      'qwen/qwen4-35b-a3b',
      'z-ai/glm-5.3-flash',
    ]);
  });
});
