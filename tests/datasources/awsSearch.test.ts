import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { inferOpenSearch } from '../../src/datasources/aws';
import { loadHttpClient } from '../../src/datasources/fetchApi';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../../src/lang', () => ({ lang: { global: { t: (key: string) => key } } }));
vi.mock('../../src/common', async () => ({
  ...(await import('../../src/common/customError')),
  ...(await import('../../src/common/requestUtil')),
  jsonify: JSON,
  debug: vi.fn(),
}));

afterEach(() => vi.clearAllMocks());

const target = {
  id: 23,
  revision: 'old',
  port: 443,
  host: 'https://search.example.invalid',
  region: 'eu-west-1',
  awsService: 'es' as const,
  sslCertVerification: true,
  authType: 'aws' as const,
  auth: { kind: 'profile' as const, profileName: 'B' },
};

describe('Amazon OpenSearch request routing', () => {
  it.each([
    ['https://orders.us-west-2.es.amazonaws.com/', 'us-west-2', 'es', false],
    ['orders.cn-north-1.es.amazonaws.com.cn', 'cn-north-1', 'es', false],
    ['orders.us-east-1.aoss.amazonaws.com', 'us-east-1', 'aoss', false],
    ['orders.aoss.eu-west-2.on.aws', 'eu-west-2', 'aoss', false],
    ['123456789012.aoss.eu-west-2.on.aws', 'eu-west-2', 'aoss', true],
    ['custom.example.invalid', undefined, 'es', false],
  ])('infers signing inputs for %s', (endpoint, region, service, accountEndpoint) => {
    expect(inferOpenSearch(endpoint)).toEqual({ region, service, accountEndpoint });
  });
  it('binds pending work to the original profile and sends the final encoded request to Rust', async () => {
    const input = {
      ...structuredClone(target),
      auth: { ...target.auth, secretAccessKey: 'private', sessionToken: 'private' },
      sshTunnel: { enabled: true, profileIds: ['private'] },
    };
    const client = loadHttpClient(input);
    input.revision = 'new';
    input.auth.profileName = 'A';
    vi.mocked(invoke).mockResolvedValueOnce('{"status":200,"data":{"hits":[]}}');
    const response = await client.post('/orders/_search', 'q=a%2Fb%20c&size=1', '{"size":1}');
    expect(response).toEqual({ hits: [] });
    expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain('private');
    expect(invoke).toHaveBeenCalledWith('aws_search_request', {
      connectionId: '23',
      method: 'POST',
      path: '/orders/_search?q=a%2Fb%20c&size=1',
      body: '{"size":1}',
      config: expect.objectContaining({
        revision: 'old',
        auth: { kind: 'profile', profileName: 'B' },
      }),
    });
  });
  it('does not retry or fall back when the signed operation fails', async () => {
    vi.mocked(invoke).mockRejectedValueOnce('AWS_SESSION_EXPIRED');
    await expect(loadHttpClient(target).put('/orders/_doc/one', undefined, '{}')).rejects.toThrow(
      'AWS_SESSION_EXPIRED',
    );
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it.each(['basic', 'apiKey'] as const)(
    'keeps %s requests on the existing transport',
    async authType => {
      vi.mocked(invoke).mockResolvedValueOnce('{"status":200,"data":{}}');
      await loadHttpClient({
        ...target,
        authType,
        username: 'fixture',
        password: 'local',
        apiKey: 'qa-key',
      }).get('/');
      expect(invoke).toHaveBeenCalledWith(
        'fetch_api',
        expect.objectContaining({
          connectionId: '23',
          revision: 'old',
          options: expect.objectContaining({
            headers: expect.objectContaining({
              authorization:
                authType === 'basic' ? 'Basic ' + btoa('fixture:local') : 'ApiKey qa-key',
            }),
          }),
        }),
      );
    },
  );
});

it.each(['Search.example', 'HTTPS://Search.example'])(
  'uses the selected SSL policy for %s and forwards bulk scope',
  async host => {
    const client = loadHttpClient({ ...target, host, authType: 'basic', port: 9200 });
    vi.mocked(invoke).mockResolvedValueOnce('{"status":200,"data":{}}');
    const importBatch = { id: 'job', sequence: 1 };
    await client.post('/_bulk', undefined, '{}', importBatch);
    expect(invoke).toHaveBeenCalledWith(
      'fetch_api',
      expect.objectContaining({
        importBatch,
        connectionId: '23',
        revision: 'old',
        options: expect.objectContaining({ agent: { ssl: true } }),
      }),
    );
  },
);
