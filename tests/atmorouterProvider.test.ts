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
  ProviderEnum: { ATMOROUTER: 'ATMOROUTER' },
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

describe('AtmoRouter provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const atmoRouter = store.providerConfigs.find(provider => provider.kind === 'atmorouter');

    expect(atmoRouter).toMatchObject({
      label: 'AtmoRouter',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://atmorouter.dev/v1',
      enabled: false,
      apiKey: '',
    });
    expect(atmoRouter?.discoveredModels.map(model => model.label)).toEqual([
      'zai/glm-5.4',
      'zai/glm-5.3',
      'zai/glm-5.3-flash',
    ]);
  });
});
