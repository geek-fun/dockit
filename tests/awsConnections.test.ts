import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { loadHttpClient, storeApi } from '../src/datasources';
import { CustomError } from '../src/common';
import {
  DatabaseType,
  discoverAwsIndices,
  useConnectionStore,
  type DynamoDBConnection,
  type SearchConnection,
} from '../src/store/connectionStore';
import { useImportExportStore } from '../src/store/importExportStore';
import { transformToCurl } from '../src/common/monaco';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../src/lang', () => ({ lang: { global: { t: (key: string) => key } } }));
vi.mock('../src/store/tabStore', () => ({ useTabStore: vi.fn() }));
vi.mock('../src/common/monaco', () => ({ transformToCurl: vi.fn() }));
vi.mock('../src/common', async () => ({
  ...(await import('../src/common/customError')),
  ...(await import('../src/common/requestUtil')),
  jsonify: JSON,
  pureObject: (v: unknown) => JSON.parse(JSON.stringify(v)),
  CONNECTION_SCHEMA_VERSION: 5,
  saveAiPermissions: vi.fn(),
}));
vi.mock('../src/datasources', async () => {
  const records = new Map<string, unknown>();
  return {
    ...(await import('../src/datasources/aws')),
    storeApi: {
      get: vi.fn(async (key: string, fallback: unknown) => records.get(key) ?? fallback),
      set: vi.fn(async (key: string, value: unknown) => {
        records.set(key, value);
      }),
    },
    loadHttpClient: vi.fn(),
  };
});

const legacy = {
  id: 1,
  type: DatabaseType.DYNAMODB,
  name: 'fixture',
  region: 'us-east-1',
  auth: {
    kind: 'sso',
    accessKeyId: 'example',
    secretAccessKey: 'secret',
    sessionToken: 'token',
    expirationTimestamp: 1900000000123,
  },
} as DynamoDBConnection;
const search = {
  type: DatabaseType.OPENSEARCH,
  host: 'https://example.invalid',
  port: 443,
  sslCertVerification: true,
  authType: 'aws',
  awsService: 'aoss',
  region: 'us-east-1',
  auth: { kind: 'profile', profileName: 'dev' },
} as SearchConnection;
const identity = { kind: 'sso', identityId: 'reference', expirationTimestamp: 1900000000 };
beforeEach(async () => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  await storeApi.set('schemaVersion', 5);
  await storeApi.set('connections', [structuredClone(legacy)]);
});
afterEach(() => vi.restoreAllMocks());

describe('saved AWS identities', () => {
  it('protects legacy secrets, converts expiry once and retires only the last reference', async () => {
    const cs = useConnectionStore();
    const host = vi.mocked(invoke).mockResolvedValueOnce(identity);
    await cs.fetchConnections();
    expect(host).toHaveBeenCalledWith('aws_store_identity', {
      auth: { ...legacy.auth, expirationTimestamp: 1900000000 },
    });
    expect(await storeApi.get('connections', [])).toEqual([{ ...legacy, auth: identity }]);
    await storeApi.set('connections', [
      { ...legacy, auth: identity },
      { ...search, auth: identity, id: 2 },
    ]);
    await cs.fetchConnections();
    await cs.removeConnection(cs.connections[0]);
    expect(host).toHaveBeenCalledTimes(1);
    await cs.removeConnection(cs.connections[0]);
    expect(host).toHaveBeenCalledWith('aws_forget_identity', { identityId: 'reference' });
  });
  it('keeps existing records intact and retires allocations when migration fails halfway', async () => {
    const original = [legacy, { ...legacy, id: 2 }];
    await storeApi.set('connections', original);
    const cs = useConnectionStore();
    const host = vi
      .mocked(invoke)
      .mockResolvedValueOnce(identity)
      .mockRejectedValueOnce('vault unavailable');
    await cs.fetchConnections();
    expect(cs.credentialError).toContain('vault unavailable');
    expect(await storeApi.get('connections', [])).toEqual(original);
    expect(host).toHaveBeenLastCalledWith('aws_forget_identity', { identityId: 'reference' });
  });
  it('cleans up a newly allocated secret when the saved connection cannot be committed', async () => {
    const cs = useConnectionStore();
    const host = vi
      .mocked(invoke)
      .mockResolvedValueOnce({ id: 'p', role: 'role' })
      .mockResolvedValueOnce(identity);
    vi.mocked(storeApi.set).mockRejectedValueOnce(new Error('disk unavailable'));
    const result = await cs.saveConnection(legacy);
    expect(result.success).toBe(false);
    expect(result.message).toContain('disk unavailable');
    expect(host).toHaveBeenLastCalledWith('aws_forget_identity', { identityId: 'reference' });
    expect(cs.connections).toHaveLength(0);
  });
  it('pins a verified profile once without overwriting a principal or persisting live tab changes', async () => {
    const cs = useConnectionStore();
    await storeApi.set('connections', [{ ...search, id: 2, name: 'saved' }]);
    await cs.fetchConnections();
    cs.connections[0].name = 'draft';
    await cs.pinAwsPrincipal('profile:dev', { id: 'fixture', role: 'reader' });
    await cs.pinAwsPrincipal('profile:dev', { id: 'other', role: 'admin' });
    expect(await storeApi.get('connections', [])).toEqual([
      {
        ...search,
        id: 2,
        name: 'saved',
        auth: { ...search.auth, principalId: 'fixture', principalRole: 'reader' },
      },
    ]);
  });
  it('never serializes Basic, API key or AWS credentials in copied requests', () => {
    const cs = useConnectionStore();
    for (const authType of ['basic', 'apiKey', 'aws'] as const) {
      cs.queryToCurl(
        { ...search, authType, username: 'fixture', password: 'secret', apiKey: 'secret' },
        { method: 'GET', path: '_search' } as never,
      );
    }
    expect(transformToCurl).toHaveBeenCalledTimes(3);
    for (const [args] of vi.mocked(transformToCurl).mock.calls) {
      expect(args.headers).toEqual({});
      expect(JSON.stringify(args)).not.toContain('secret');
    }
  });
});

describe('restricted search metadata', () => {
  const get = vi.fn();
  beforeEach(() => {
    get.mockReset();
    vi.mocked(loadHttpClient).mockReturnValue({ get } as unknown as ReturnType<
      typeof loadHttpClient
    >);
  });
  it('probes a manual alias using one scoped search', async () => {
    const result = await discoverAwsIndices({ ...search, targetIndex: 'orders' }, true);
    expect(result.indices).toEqual([{ index: 'orders' }]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/orders/_search', 'size=0');
  });
  it('distinguishes partial discovery, empty data and a rejected signature', async () => {
    get
      .mockRejectedValueOnce(
        new CustomError(403, 'Check AWS credentials, IAM, the domain policy and role mappings.'),
      )
      .mockResolvedValueOnce([{ alias: 'orders' }]);
    const result = await discoverAwsIndices(search);
    expect(result.indices[0].index).toBe('orders');
    expect(result.discoveryWarnings).toHaveLength(1);
    get.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect((await discoverAwsIndices(search)).indices).toEqual([]);
    get
      .mockRejectedValueOnce(new CustomError(403, 'AWS signature rejected'))
      .mockResolvedValueOnce([]);
    await expect(discoverAwsIndices(search)).rejects.toMatchObject({ status: 403 });
  });
  it('derives fields from a sample and obtains the count through search when metadata is denied', async () => {
    const store = useImportExportStore();
    store.connection = search;
    store.selectedIndex = 'orders';
    get
      .mockRejectedValueOnce(new CustomError(403, 'access denied'))
      .mockResolvedValueOnce({ hits: { hits: [{ _id: '1', _source: { status: 'ready' } }] } })
      .mockRejectedValueOnce(new CustomError(403, 'access denied'))
      .mockResolvedValueOnce({ hits: { total: { value: 23 } } });
    const fields = await store.fetchElasticsearchSchema();
    expect(fields?.map(f => f.name)).toEqual(['_id', 'status']);
    expect(store.estimatedRows).toBe(23);
  });
});
