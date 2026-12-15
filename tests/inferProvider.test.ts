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
  ProviderEnum: { INFER: 'INFER' },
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

describe('Infer provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const infer = store.providerConfigs.find(provider => provider.kind === 'infer');

    expect(infer).toMatchObject({
      label: 'Infer',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://infer.flow7.org/v1',
      enabled: false,
      apiKey: '',
    });
    expect(infer?.discoveredModels.map(model => model.label)).toEqual([
      'infer/claude-sonnet-5-5:low-cost',
      'infer/gpt-6.2-sol:low-cost',
      'infer/grok-4.7:low-cost',
    ]);
  });
});
