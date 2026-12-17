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
  ProviderEnum: { HOPSCOTCH: 'HOPSCOTCH' },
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

describe('Hopscotch provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const hopscotch = store.providerConfigs.find(provider => provider.kind === 'hopscotch');

    expect(hopscotch).toMatchObject({
      label: 'Hopscotch',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://api.hopscotchlabs.ai/v1',
      enabled: false,
      apiKey: '',
    });
    expect(hopscotch?.discoveredModels.map(model => model.label)).toEqual([
      'z-ai/glm-5.3',
      'anthropic/claude-sonnet-5-5',
      'moonshot-kimi/kimi-k3.1-pro',
    ]);
  });
});
