import { createPinia, setActivePinia } from 'pinia';

jest.mock('../src/common', () => ({
  ...jest.requireActual('../src/common/constants'),
  pureObject: (value: unknown) => JSON.parse(JSON.stringify(value)),
  CustomError: Error,
  ErrorCodes: {},
}));
jest.mock('../src/lang', () => ({ lang: { t: (key: string) => key } }));
jest.mock('../src/datasources', () => ({
  ProviderEnum: { IMPACT_RELAY: 'IMPACT_RELAY' },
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

describe('Impact Relay provider preset', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('ships as an opt-in OpenAI-compatible preset', () => {
    const store = useAppStore();

    const impactRelay = store.providerConfigs.find(provider => provider.kind === 'impact-relay');

    expect(impactRelay).toMatchObject({
      label: 'Impact Relay',
      apiCompatibility: 'openai-compatible',
      authMode: 'api-key',
      baseUrl: 'https://api.impact-relay.com/v1',
      enabled: false,
      apiKey: '',
    });
    expect(impactRelay?.discoveredModels.map(model => model.label)).toEqual([
      'claude-sonnet-5-5',
      'gpt-6.2-sol',
      'gemini-3.8-flash',
    ]);
  });
});
