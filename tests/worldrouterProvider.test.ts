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
  ProviderEnum: { WORLDROUTER: 'WORLDROUTER' },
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

describe('WorldRouter provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const worldrouter = store.providerConfigs.find(provider => provider.kind === 'worldrouter');

    expect(worldrouter).toMatchObject({
      label: 'WorldRouter',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://inference-api.worldrouter.ai/v1',
      enabled: false,
      apiKey: '',
    });
    expect(worldrouter?.discoveredModels.map(model => model.label)).toEqual([
      'claude-sonnet-4-6:value-lite',
      'claude-opus-5-5:value-lite',
      'deepseek-v4-flash',
    ]);
  });
});
