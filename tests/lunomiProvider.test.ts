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
  ProviderEnum: { LUNOMI: 'LUNOMI' },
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

describe('Lunomi provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const lunomi = store.providerConfigs.find(provider => provider.kind === 'lunomi');

    expect(lunomi).toMatchObject({
      label: 'Lunomi',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://api.lunomi.io/v1',
      enabled: false,
      apiKey: '',
    });
    expect(lunomi?.discoveredModels.map(model => model.label)).toEqual([
      'deepseek-v4.1-flash-uncensored',
      'deepseek-v4.1-flash-uncensored-nothink',
      'qwen4-35b-a3b-uncensored',
      'qwen4-35b-a3b-uncensored-nothink',
    ]);
  });
});
