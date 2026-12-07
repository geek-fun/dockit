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
  ProviderEnum: { LLMTR: 'LLMTR' },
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

describe('LLMTR provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const llmtr = store.providerConfigs.find(provider => provider.kind === 'llmtr');

    expect(llmtr).toMatchObject({
      label: 'LLMTR',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://llmtr.com/v1',
      enabled: false,
      apiKey: '',
    });
    expect(llmtr?.discoveredModels.map(model => model.label)).toEqual([
      'qwen/qwen3.8-flash',
      'openai/gpt-5.4-mini',
      'anthropic/claude-sonnet-5',
    ]);
  });
});
