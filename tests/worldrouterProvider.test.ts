import { createPinia, setActivePinia } from 'pinia';

jest.mock('../src/common', () => ({
  ...jest.requireActual('../src/common/constants'),
  pureObject: (value: unknown) => JSON.parse(JSON.stringify(value)),
  CustomError: Error,
  ErrorCodes: {},
}));
jest.mock('../src/lang', () => ({ lang: { t: (key: string) => key } }));
jest.mock('../src/datasources', () => ({
  ProviderEnum: { WORLDROUTER: 'WORLDROUTER' },
  storeApi: {
    getSecret: jest.fn(),
    setSecret: jest.fn(),
    get: jest.fn(),
    set: jest.fn(),
    delete: jest.fn(),
  },
  chatBotApi: { listModels: jest.fn(), validateConfig: jest.fn() },
  validateLlmConfig: jest.fn(),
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
