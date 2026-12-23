import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  discover,
  fieldValue,
  initialCriteria,
  newConnection,
  originFor,
  profileOf,
  readDocument,
  restoreProfiles,
  search,
  searchBody,
} from '@/mobile/search';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const target = {
  ...newConnection('Elasticsearch'),
  id: 'sample',
  name: 'Demo',
  host: 'https://logs.example.com',
  username: 'tester',
  secret: 'session-only',
};
const draft = { ...initialCriteria(), index: 'app-logs' };
const hit = { _index: 'app-logs', _id: 'd', _version: 1, _source: { message: 'hello' } };
const ok = (data: unknown) => JSON.stringify({ status: 200, data });
beforeEach(() => {
  ipc.mockReset();
});

describe('mobile read-only search', () => {
  it('stores only profile metadata, including after a reload', () => {
    const profile = profileOf(target);
    expect(profile.host).toBe('logs.example.com');
    expect(profile).not.toHaveProperty('username');
    expect(profile).not.toHaveProperty('secret');
    expect(restoreProfiles(JSON.stringify([target]))).toEqual([profile]);
    expect(restoreProfiles('{')).toEqual([]);
  });
  it('supports HTTPS and IPv6 while refusing URL credentials and paths', () => {
    expect(originFor('[::1]', '443')).toEqual('https://[::1]');
    expect(originFor('https://example.com/', '9200')).toBe('https://example.com:9200');
    [
      'http://example.com',
      'https://user@host',
      'host/foo',
      'host:1234',
      'host?refresh',
      'host#abc',
      'host%2f',
      'a\\b',
    ].forEach(host => expect(() => originFor(host, '443')).toThrow('invalidHost'));
    ['', '0', '65536', 'NaN', '80?x'].forEach(port =>
      expect(() => originFor('host', port)).toThrow('invalidPort'),
    );
  });
  it('uses the same TLS and auth options for discovery, search and details', async () => {
    ipc
      .mockResolvedValueOnce(
        ok({
          indices: [{ name: 'a' }, { name: 'a' }],
          aliases: [{ name: 'b' }],
          data_streams: [{ name: 'logs' }],
        }),
      )
      .mockResolvedValueOnce(ok({ hits: { total: { value: 1, relation: 'eq' }, hits: [hit] } }))
      .mockResolvedValueOnce(ok({ hits: { hits: [hit] } }));
    expect(await discover(target)).toEqual({ indices: ['a'], aliases: ['b'], streams: ['logs'] });
    const result = await search(target, draft);
    expect(await readDocument(target, { ...result.hits[0], target: 'logs-alias' })).toEqual(
      hit._source,
    );
    expect(ipc.mock.calls.map(([cmd, args]) => [cmd, (args as { url: string }).url])).toEqual([
      ['fetch_api', 'https://logs.example.com:9200/_resolve/index/*?expand_wildcards=open'],
      ['fetch_api', 'https://logs.example.com:9200/app-logs/_search?scroll=2m'],
      ['fetch_api', 'https://logs.example.com:9200/logs-alias/_search'],
    ]);
    ipc.mock.calls.forEach(([, args]) =>
      expect(args).toMatchObject({
        sshTunnel: null,
        options: {
          headers: { authorization: 'Basic ' + btoa('tester:session-only') },
          agent: { ssl: true },
        },
      }),
    );
  });
  it('allows a manually entered authorized index if listing metadata is forbidden', async () => {
    const api = { ...target, auth: 'apiKey' as const, username: '' };
    ipc
      .mockResolvedValueOnce('{"status":403}')
      .mockResolvedValueOnce(ok({ hits: { total: 0, hits: [] } }));
    expect(await discover(api)).toBeNull();
    expect((await search(api, draft)).hits).toEqual([]);
    expect(ipc.mock.calls[1][1]).toMatchObject({
      options: { headers: { authorization: 'ApiKey session-only' } },
    });
  });
  it('keeps the bounded time condition when adding search filters', () => {
    const body = searchBody(
      {
        ...draft,
        text: 'network',
        filters: [{ field: 'host.name', value: 'node' }],
        dsl: '{"term":{"level":"error"}}',
      },
      900000,
    );
    expect(body).toMatchObject({
      size: 50,
      timeout: '15s',
      query: {
        bool: {
          filter: [
            {
              range: {
                '@timestamp': { gte: '1970-01-01T00:00:00.000Z', lte: '1970-01-01T00:15:00.000Z' },
              },
            },
            { term: { 'host.name': 'node' } },
            { term: { level: 'error' } },
          ],
          must: [{ match_phrase: { message: 'network' } }],
        },
      },
    });
    expect(fieldValue({ 'log.level': 'warn', log: { level: 'info' } }, 'log.level')).toBe('warn');
    expect(fieldValue({ log: { level: 'info' } }, 'log.level')).toBe('info');
  });
  it.each(['*', '..', '_all', 'logs,more', 'logs?x', 'logs/_doc', 'logs%2fpath', 'logs#path'])(
    'rejects invalid index %s before IPC',
    async index => {
      await expect(search(target, { ...draft, index })).rejects.toThrow('invalidIndex');
      expect(ipc).not.toHaveBeenCalled();
    },
  );
  it.each([
    '{}',
    '{"script":"x"}',
    '{"term":{"x":{"value":1}}}',
    '{"match":{"x":null}}',
    '{"term":{"x":"a"},"size":500}',
    '{"bool":{"must":[]}}',
    '{"term":{"x":1,"y":2}}',
  ])('accepts only a single supported clause (%s)', async dsl => {
    await expect(search(target, { ...draft, dsl })).rejects.toThrow('invalidDsl');
    expect(ipc).not.toHaveBeenCalled();
  });
  it('passes only the returned cursor for pagination and reports expiration', async () => {
    ipc
      .mockResolvedValueOnce(ok({ _scroll_id: 'test-cursor', hits: { total: 60, hits: [hit] } }))
      .mockResolvedValueOnce('{"status":404}');
    const page = await search(target, draft);
    await expect(search(target, draft, page.cursor)).rejects.toThrow('expired');
    expect(ipc.mock.calls[1][1]).toMatchObject({
      url: 'https://logs.example.com:9200/_search/scroll',
      options: { body: '{"scroll":"2m","scroll_id":"test-cursor"}' },
    });
  });
  it('rejects changed details, failed shards, timeouts and oversized responses', async () => {
    ipc
      .mockResolvedValueOnce(ok({ hits: { hits: [{ ...hit, _version: 2 }] } }))
      .mockResolvedValueOnce(ok({ _shards: { failed: 1 } }))
      .mockResolvedValueOnce(ok({ timed_out: true }))
      .mockResolvedValueOnce(ok({ text: '字'.repeat(700000) }));
    await expect(readDocument(target, { ...hit, target: draft.index })).rejects.toThrow('changed');
    await expect(search(target, draft)).rejects.toThrow('failed');
    await expect(search(target, draft)).rejects.toThrow('timeout');
    await expect(search(target, draft)).rejects.toThrow('tooLarge');
  });
  it('never renders raw transport errors or allows TLS bypass', async () => {
    ipc
      .mockRejectedValueOnce('SSL_ERROR: private connection details')
      .mockResolvedValueOnce('{"status":401}')
      .mockRejectedValueOnce('DNS_ERROR');
    await expect(discover(target)).rejects.toThrow('certificate');
    await expect(discover(target)).rejects.toThrow('authentication');
    await expect(discover(target)).rejects.toThrow('offline');
  });
});

it('preserves the read-only DSL boundary for selected queries and documents without a timestamp', () => {
  const dsl = '{"query":{"term":{"level":"warn"}}}';
  expect(searchBody({ ...draft, dsl }, 1)).toMatchObject({
    query: { bool: { filter: [expect.anything(), { term: { level: 'warn' } }] } },
  });
  expect(() => searchBody({ ...draft, dsl: '{"query":{"script":"x"}}' }, 1)).toThrow('invalidDsl');
  expect(() => searchBody({ ...draft, dsl: dsl + ' '.repeat(4096) }, 1)).toThrow('invalidDsl');
  expect(searchBody({ ...draft, browse: true }, 1)).toMatchObject({
    sort: ['_doc'],
    query: { bool: { filter: [] } },
  });
});

it('rejects malformed filters and credentials before contacting a server', async () => {
  expect(() => originFor('[:::]', '443')).toThrow('invalidHost');
  expect(() => searchBody({ ...draft, minutes: 0 }, 0)).toThrow('invalidFilter');
  expect(() => searchBody({ ...draft, filters: [{ field: 'x y', value: 0 }] }, 0)).toThrow(
    'invalidFilter',
  );
  for (const fields of [{ username: 'name:pass' }, { secret: 'value\nnext' }, { secret: '' }]) {
    await expect(search({ ...target, ...fields }, draft)).rejects.toThrow('invalidAuth');
  }
  expect(ipc).not.toHaveBeenCalled();
});

it('rejects error envelopes and results that cannot identify a document', async () => {
  for (const data of [
    { error: { reason: 'invalid' } },
    { hits: { hits: [{ _id: '1' }] } },
    { hits: { hits: null } },
  ]) {
    ipc.mockResolvedValueOnce(ok(data));
    await expect(search(target, draft)).rejects.toThrow('failed');
  }
});
