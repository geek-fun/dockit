import { createPinia, setActivePinia } from 'pinia';

jest.mock('../src/common', () => ({
  ...jest.requireActual('../src/common/constants'),
  pureObject: (value: unknown) => JSON.parse(JSON.stringify(value)),
  CustomError: Error,
  ErrorCodes: {},
}));
jest.mock('../src/lang', () => ({ lang: { t: (key: string) => key } }));
jest.mock('../src/datasources', () => ({
  ProviderEnum: { MORSE: 'MORSE' },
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
