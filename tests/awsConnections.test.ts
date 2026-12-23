import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { dynamoApi, mongoApi, sourceFileApi, loadHttpClient, storeApi } from '../src/datasources';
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
import { useTabStore } from '../src/store/tabStore';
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
    sourceFileApi: { getFileInfo: vi.fn(), readFile: vi.fn() },
    dynamoApi: { describeTable: vi.fn(), batchWriteItems: vi.fn() },
    mongoApi: { importDocuments: vi.fn() },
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
    const draft = cs.connections[0];
    const tabs = useTabStore();
    tabs.panels = [
      { id: 1, name: 'tab', connection: draft },
      { id: 2, name: 'other', connection: legacy },
    ];
    tabs.activePanel = tabs.panels[0];
    tabs.updateAwsSession('profile:dev', { id: 'fixture', role: 'reader' });
    tabs.updateAwsSession('profile:dev', { expirationTimestamp: 1234 });
    expect(tabs.activePanel).toBe(tabs.panels[0]);
    expect(tabs.activeConnection?.auth).toMatchObject({
      principalId: 'fixture',
      expirationTimestamp: 1234,
    });
    expect(tabs.panels[1].connection?.auth).toEqual(legacy.auth);
    expect(draft.auth).toEqual(search.auth);
    cs.updateAwsSession('profile:dev', 1234);
    await cs.pinAwsPrincipal('profile:dev', { id: 'fixture', role: 'reader' });
    await cs.pinAwsPrincipal('profile:dev', { id: 'other', role: 'admin' });
    expect(cs.connections[0].auth).toMatchObject({
      principalId: 'fixture',
      expirationTimestamp: 1234,
    });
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

describe('protected import jobs', () => {
  const input = { index: 'orders', restoreFile: '/folder/orders.json' };
  const protectedTarget = { id: 1, revision: 'v1', protectedMode: true };
  const batch = (sequence: number) => ({ id: 'job-id', sequence });
  const rows = (count: number) =>
    JSON.stringify(Array.from({ length: count }, (_, i) => ({ id: String(i) })));
  beforeEach(() => {
    vi.mocked(invoke).mockImplementation(async command =>
      command === 'begin_import' ? 'job-id' : undefined,
    );
    vi.mocked(sourceFileApi.getFileInfo).mockResolvedValue({ totalLines: 1 } as never);
    vi.mocked(dynamoApi.describeTable).mockResolvedValue({ partitionKey: { name: 'id' } } as never);
    vi.mocked(dynamoApi.batchWriteItems).mockResolvedValue({ inserted: 25, skipped: 0 } as never);
  });
  it('reviews 1000 rows once, scopes all 40 writes and releases the job', async () => {
    const store = useImportExportStore();
    vi.mocked(sourceFileApi.readFile).mockResolvedValue(rows(1000));
    await store.restoreFromFile({ ...input, connection: { ...legacy, ...protectedTarget } });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenNthCalledWith(1, 'begin_import', {
      plan: expect.objectContaining({
        connectionId: '1',
        revision: 'v1',
        engine: 'DYNAMODB',
        fileName: 'orders.json',
        partitionKey: 'id',
        target: 'orders',
        append: true,
        limit: 1000,
      }),
    });
    expect(dynamoApi.batchWriteItems).toHaveBeenCalledTimes(40);
    vi.mocked(dynamoApi.batchWriteItems).mock.calls.forEach((call, i) => {
      expect(call[2]).toHaveLength(25);
      expect(call[3]?.importBatch).toEqual(batch(i));
    });
    expect(invoke).toHaveBeenLastCalledWith('finish_import', { id: 'job-id' });
  });
  it('never sends the first row after cancellation', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('cancelled'));
    vi.mocked(sourceFileApi.readFile).mockResolvedValue(rows(30));
    await expect(
      useImportExportStore().restoreFromFile({
        ...input,
        connection: { ...legacy, environment: 'production' },
      }),
    ).rejects.toBeDefined();
    expect(dynamoApi.batchWriteItems).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('stops and revokes approval on a MongoDB batch failure', async () => {
    const store = useImportExportStore();
    store.importDatabase = 'shop';
    vi.mocked(sourceFileApi.readFile).mockResolvedValue(rows(1100));
    vi.mocked(mongoApi.importDocuments)
      .mockResolvedValueOnce({ inserted: 500, updated: 0, skipped: 0 })
      .mockResolvedValueOnce({ inserted: 0, updated: 0, skipped: 0, error: 'stale' });
    await expect(
      store.restoreFromFile({
        ...input,
        connection: { ...protectedTarget, type: DatabaseType.MONGODB } as never,
      }),
    ).rejects.toBeDefined();
    expect(invoke).toHaveBeenCalledWith('begin_import', {
      plan: expect.objectContaining({ database: 'shop', limit: 1100 }),
    });
    expect(mongoApi.importDocuments).toHaveBeenCalledTimes(2);
    expect(vi.mocked(mongoApi.importDocuments).mock.calls[1][5]).toEqual(batch(1));
    expect(invoke).toHaveBeenLastCalledWith('finish_import', { id: 'job-id' });
  });
  it('ties search bulk requests to the same confirmed target and mode', async () => {
    const post = vi.fn().mockResolvedValue({ items: [] });
    vi.mocked(loadHttpClient).mockReturnValue({ post } as never);
    vi.mocked(sourceFileApi.readFile).mockResolvedValue(rows(1001));
    await useImportExportStore().restoreFromFile({
      ...input,
      connection: { ...search, ...protectedTarget },
    });
    expect(invoke).toHaveBeenCalledWith('begin_import', {
      plan: expect.objectContaining({ engine: 'OPENSEARCH', limit: 1001, append: true }),
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][3]).toEqual(batch(1));
    expect(JSON.parse(post.mock.calls[0][2].split('\n')[0])).toEqual({
      create: { _index: 'orders' },
    });
  });
});
