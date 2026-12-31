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
  ProviderEnum: { AIGROW: 'AIGROW' },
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

describe('AIGROW provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const aigrow = store.providerConfigs.find(provider => provider.kind === 'aigrow');

    expect(aigrow).toMatchObject({
      label: 'AIGROW',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://aigrow.gg/v1',
      enabled: false,
      apiKey: '',
    });
    expect(aigrow?.discoveredModels.map(model => model.label)).toEqual([
      'claude-sonnet-5.5',
      'claude-sonnet-5.6',
      'claude-opus-5.6',
      'gpt-6.2-sol',
      'gemini-3.8-flash',
      'glm-5.4',
    ]);
  });
});
