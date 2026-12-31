import { pack, restorable, unpack, selectCopies } from '../src/sync/archive';
import { describe, it, expect, vi } from 'vitest';
import { Workspace, type Transport } from '../src/sync/engine';
import { openKey, recoveryCode, vault } from '../src/sync/crypto';
import { portable, readRecord, type WorkspaceRecord } from '../src/sync/records';
import type { Cache, Change, Persistence, Revision } from '../src/sync/cache';

const endpoint = {
  kind: 'connection',
  engine: 'Elasticsearch',
  host: 'https://search.invalid',
  port: 9200,
  name: 'Books',
  auth: 'basic',
  group: 'Local',
} as const;
const query = {
  kind: 'query',
  name: 'Lookup',
  index: 'books',
  text: 'GET /books/_search',
} as const;
const disk = () => {
  let saved: Cache | undefined;
  const io: Persistence = {
    read: async () => structuredClone(saved),
    write: async next => {
      saved = structuredClone(next);
    },
  };
  return io;
};
const server = () => {
  const records: Revision[] = [];
  let space: { spaceId: unknown; keyCheck: unknown } | undefined;
  const send: Transport = async input => {
    switch (input.action) {
      case 'create':
        space = { spaceId: input.spaceId, keyCheck: input.keyCheck };
        return { space };
      case 'status':
        return {
          space: space && { ...space, cursor: records.length },
          cloudExpiresAt: 'active',
        };
      case 'pull':
        return {
          cursor: records.length,
          records: records.filter(r => r.cursor > Number(input.cursor)),
          more: false,
          reset: false,
        };
      case 'put': {
        for (const change of input.changes as Change[])
          records.push({
            ...change,
            cursor: records.length + 1,
            createdAt: new Date().toISOString(),
          });
        return {};
      }
      case 'prepareImport':
        if (input.cursor !== records.length) throw Error('changed');
        return { id: input.backupId };
      case 'clear':
        space = undefined;
        return {};
      default:
        throw Error('Unexpected request');
    }
  };
  return { records, send };
};

describe('portable record policy', () => {
  it('excludes credentials, SSH, agent permissions, headers and results', () => {
    const local = {
      ...endpoint,
      username: 's',
      password: 's',
      apiKey: 's',
      sshTunnel: { key: 's' },
      headers: { token: 's' },
      queryParameters: 's',
      aiPermissions: { enabled: true },
      sslCertVerification: false,
    };
    expect(portable(local)).toEqual(endpoint);
    const panel = { ...query, queryResult: { secret: true }, file: '/home/private' };
    expect(portable(panel)).toEqual(query);
  });
  it.each([
    'https://alice:test@example.org',
    'https://h/?key=1',
    'https://h/path',
    'https://h#x',
    'file:///tmp',
    'http://h:9200',
    'https://[::1]@host',
  ])('rejects %s', host => {
    expect(() => portable({ ...endpoint, host })).toThrow();
  });
  it.each([
    'Authorization: Basic abc',
    '{"password": "secret"}',
    'Bearer abc',
    '-----BEGIN PRIVATE KEY-----',
    'https://alice:test@host',
    'api_key=abc',
  ])('rejects sensitive text %s', text => {
    expect(() => portable({ ...query, text })).toThrow();
  });
  it('allows descriptive Basic labels while rejecting credentials in labels and content', () => {
    expect(portable({ ...query, name: 'Basic Prod' }).name).toBe('Basic Prod');
    expect(() => portable({ ...query, name: 'Basic ' + btoa('example:demo') })).toThrow('unsafe');
    expect(() => portable({ ...query, text: 'Basic abc' })).toThrow('unsafe');
  });
  it('leaves newer objects read-only', () => {
    expect(readRecord({ ...query, future: 1 })).toBeNull();
    expect(readRecord({ kind: 'other' })).toBeNull();
  });
});

describe('authenticated changes', () => {
  it('binds ciphertext to its owner, workspace and mutation', async () => {
    const key = await openKey(recoveryCode());
    const first = vault(key, 'a', 'one');
    const header = { operationId: 'op', objectId: 'id', baseVersion: 0, deleted: false };
    const box = await first.seal(query, header);
    expect(await first.open(box, header)).toEqual(query);
    expect(await first.seal(query, header)).not.toBe(box);
    for (const update of [
      { operationId: 'b' },
      { objectId: 'b' },
      { baseVersion: 1 },
      { deleted: true },
      { temporary: true },
    ]) {
      await expect(first.open(box, { ...header, ...update })).rejects.toBeDefined();
    }
    await expect(vault(key, 'b', 'one').open(box, header)).rejects.toBeDefined();
    await expect(vault(key, 'a', 'two').open(box, header)).rejects.toBeDefined();
    await expect(first.open(box)).rejects.toBeDefined();
    await expect(first.seal('a'.repeat(65536))).rejects.toThrow('large');
  });
  it('advances past an opaque engine and still restores the next record after restart', async () => {
    const { send, records } = server();
    const store = disk();
    const code = recoveryCode();
    const client = new Workspace('one', store, send);
    await client.create(code);
    const cipher = vault(await openKey(code), 'one', (await store.read())!.spaceId);
    for (const item of [{ ...endpoint, engine: 'NewSearch' }, query]) {
      const header = {
        objectId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        baseVersion: 0,
        deleted: false,
      };
      const box = await cipher.seal({ schema: 1, item }, header);
      await send({ action: 'put', changes: [{ ...header, box }] });
    }
    await client.sync();
    client.lock();
    const cached = (await store.read())!;
    expect(cached.cursor).toBe(2);
    expect(cached.heads[records[0].objectId].box).toBe(records[0].box);
    const next = new Workspace('one', store, send);
    await next.unlock(code);
    expect((await next.snapshot()).entries).toMatchObject([{ item: null }, { item: query }]);
  });
  it('replays a lost response from durable ciphertext without double writing', async () => {
    const backend = server(),
      store = disk(),
      code = recoveryCode();
    const first = new Workspace('one', store, async input => {
      const result = await backend.send(input);
      if (input.action === 'put') throw Error('lost');
      return result;
    });
    await first.create(code);
    await first.save(query);
    await expect(first.sync()).rejects.toThrow('lost');
    expect((await first.snapshot()).pending).toBe(1);
    first.lock();
    const stored = JSON.stringify(await store.read());
    expect(stored).not.toContain(query.text);
    expect(stored).not.toContain(code);
    const second = new Workspace('one', store, backend.send);
    await expect(second.unlock(recoveryCode())).rejects.toBeDefined();
    await second.unlock(code);
    await second.sync();
    expect(backend.records.length).toBe(1);
    expect(await second.snapshot()).toMatchObject({ pending: 0, entries: [{ item: query }] });
  });
  it('does not resurrect remote deletion on late offline edits', async () => {
    const { send, records } = server();
    const code = recoveryCode();
    const a = new Workspace('one', disk(), send),
      b = new Workspace('one', disk(), send);
    await a.create(code);
    await a.save(endpoint);
    await a.sync();
    await b.unlock(code);
    await b.sync();
    const original = (await b.snapshot()).entries[0];
    await b.save({ ...endpoint, name: 'Edited offline' }, original);
    await a.save(null, original);
    await a.sync();
    await b.sync();
    const state = await b.snapshot();
    expect(state.conflicts[0].item?.name).toBe('Edited offline');
    expect(state.entries[0].deleted).toBe(true);
    expect(records).toHaveLength(2);
    await expect(b.clear()).rejects.toThrow('pending');
    const copy = state.conflicts[0];
    await b.save(copy.item, undefined, copy);
    await b.sync();
    expect(records[2].objectId).not.toBe(original.id);
    expect((await b.snapshot()).conflicts).toEqual([]);
    await a.sync();
    await expect(a.save(endpoint, original)).rejects.toThrow('changed');
  });
  it('does not advance a checkpoint past an unauthenticated change', async () => {
    const { send, records } = server();
    const store = disk(),
      code = recoveryCode();
    const a = new Workspace('one', disk(), send),
      b = new Workspace('one', store, send);
    await a.create(code);
    await a.save(query);
    await a.sync();
    records[0].deleted = true;
    await b.unlock(code);
    await expect(b.sync()).rejects.toBeDefined();
    expect((await store.read())?.cursor).toBe(0);
  });
  it('rejects a late pull after sign-out and does not flush pending records', async () => {
    const { send } = server();
    const store = disk(),
      client = new Workspace('one', store, async input => {
        const response = await send(input);
        if (input.action === 'pull') client.lock();
        return response;
      });
    await client.create(recoveryCode());
    await client.save(query);
    await expect(client.sync()).rejects.toThrow('locked');
    await expect(client.snapshot()).rejects.toThrow('locked');
    expect((await store.read())?.pending).toHaveLength(1);
  });
  it('saves locally before sending and stops if durable storage fails', async () => {
    const backend = server(),
      store = disk(),
      spy = vi.fn(backend.send),
      code = recoveryCode();
    const client = new Workspace('one', store, spy);
    await client.create(code);
    store.write = async () => {
      throw Error('storage');
    };
    const local: WorkspaceRecord = { ...query, text: 'Text' };
    await expect(client.save(local)).rejects.toThrow('storage');
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await client.snapshot()).entries).toHaveLength(0);
  });
});

it('reuses a reviewed local binding after restart without putting paths on disk or on the wire', async () => {
  const backend = server();
  const store = disk(),
    code = recoveryCode(),
    transport = vi.fn(backend.send);
  const first = new Workspace('owner', store, transport);
  const path = '/private/queries/personal.search';
  await first.create(code);
  await first.save(query, undefined, undefined, path);
  await expect(first.linked(path)).rejects.toThrow('pending');
  await first.sync();
  first.lock();
  const restored = new Workspace('owner', store, transport);
  await restored.unlock(code);
  const match = await restored.linked(path);
  expect(match?.item).toEqual(query);
  await restored.save({ ...query, text: 'GET /new/_search' }, match, undefined, path);
  await restored.sync();
  expect(backend.records[1].objectId).toBe(backend.records[0].objectId);
  expect(JSON.stringify(transport.mock.calls)).not.toContain(path);
  expect(JSON.stringify(await store.read())).not.toContain(path);
  expect(await restored.linked(path + '.other')).toBeUndefined();
});

describe('workspace authorization and checkpoints', () => {
  it('checks authorization even when unchanged and only pulls again on a new cursor', async () => {
    const backend = server();
    const transport = vi.fn(backend.send);
    const reader = new Workspace('owner', disk(), transport);
    const writer = new Workspace('owner', disk(), backend.send);
    const code = recoveryCode();
    await writer.create(code);
    await reader.unlock(code);
    await reader.sync();
    transport.mockClear();
    await reader.sync();
    expect(transport.mock.calls.map(([request]) => request.action)).toEqual(['status']);
    await writer.save(query);
    await writer.sync();
    await reader.sync();
    expect((await reader.snapshot()).entries[0].item).toEqual(query);
    transport.mockRejectedValueOnce(5042);
    await expect(reader.sync()).rejects.toBe(5042);
  });

  it('keeps unsent work through a write pause and expiry, then drains it on renewal', async () => {
    const backend = server();
    let status = { readOnly: true, cloudExpiresAt: 'active' as string | null };
    const client = new Workspace('owner', disk(), async input => {
      if (input.action === 'status')
        return { ...((await backend.send(input)) as object), ...status };
      return backend.send(input);
    });
    await client.create(recoveryCode());
    await client.save(query);
    await expect(client.sync()).rejects.toThrow('5205');
    status = { readOnly: false, cloudExpiresAt: null };
    await expect(client.sync()).rejects.toThrow('5104');
    expect(backend.records).toHaveLength(0);
    expect((await client.snapshot()).pending).toBe(1);
    status = { readOnly: false, cloudExpiresAt: 'renewed' };
    await client.sync();
    expect(backend.records).toHaveLength(1);
    expect((await client.snapshot()).pending).toBe(0);
  });

  it('requires a new erasure confirmation after another device updates the workspace', async () => {
    const backend = server();
    const first = new Workspace('owner', disk(), backend.send);
    const second = new Workspace('owner', disk(), backend.send);
    const code = recoveryCode();
    await first.create(code);
    await first.sync();
    const reviewed = first.erasureCursor;
    expect(reviewed).toBe(0);
    await second.unlock(code);
    await second.save(query);
    await second.sync();
    await first.sync();
    await expect(first.clear(reviewed)).rejects.toThrow('changed');
    expect((await first.snapshot()).entries[0].item).toEqual(query);
    await first.clear(first.erasureCursor);
    expect((await second.status()).space).toBeUndefined();
  });

  it('prevents a stale device from sending edits into a replacement workspace', async () => {
    const backend = server();
    const first = new Workspace('owner', disk(), backend.send);
    const local = disk();
    const offline = new Workspace('owner', local, backend.send);
    const code = recoveryCode();
    await first.create(code);
    await offline.unlock(code);
    await offline.save(endpoint);
    await first.clear();
    await expect(offline.sync()).rejects.toThrow('different');
    const replacement = new Workspace('owner', disk(), backend.send);
    await replacement.create(recoveryCode());
    await expect(offline.sync()).rejects.toThrow('different');
    expect(backend.records).toHaveLength(0);
    expect((await offline.snapshot()).pending).toBe(1);
    await offline.forget();
    expect(await local.read()).toBeUndefined();
    await expect(offline.snapshot()).rejects.toThrow('locked');
  });
});

describe('portable copies and local recovery', () => {
  it('remaps linked copies under the target account, re-encrypts and resolves names', async () => {
    const source = new Workspace('source', disk(), server().send);
    const code = recoveryCode();
    await source.create(code);
    await source.save(endpoint);
    await source.sync();
    const connectionId = (await source.snapshot()).entries[0].id;
    await source.save({ ...query, connectionId });
    await source.sync();
    const file = await source.exportFile(false);
    expect(file).not.toContain(query.text);
    await expect(unpack(file, recoveryCode())).rejects.toThrow();
    const corrupted = JSON.parse(file);
    corrupted.payload += ' ';
    await expect(unpack(JSON.stringify(corrupted), code)).rejects.toThrow();
    const { items } = await unpack(file, code);
    const [connection, linked] = items;
    expect(() => selectCopies([linked], [])).toThrow('dependency');
    expect(() => selectCopies([linked, linked], [])).toThrow('invalid');
    expect(() => selectCopies([{ ...linked, id: connectionId }], [])).toThrow('dependency');
    expect(selectCopies([linked, connection], items).map(c => c.item.name)).toEqual([
      'Books (2)',
      'Lookup (2)',
    ]);
    const next = recoveryCode();
    const target = new Workspace('target', disk(), server().send);
    await target.create(next);
    await target.importCopies([linked, connection]);
    await target.sync();
    const exported = await target.exportFile(false);
    await expect(unpack(exported, code)).rejects.toThrow();
    const copies = await unpack(exported, next);
    expect(copies.owner).toBe('target');
    expect(copies.items[0].id).not.toBe(connectionId);
    expect(copies.items[1].item).toEqual({ ...query, connectionId: copies.items[0].id });
  });
  it('protects unsaved edits across lock and restart without adding them to sync or archives', async () => {
    const io = disk(),
      remote = server(),
      code = recoveryCode();
    const first = new Workspace('owner', io, remote.send);
    await first.create(code);
    const text = 'private text 🌐'.repeat(2000);
    const saving = first.suspend([text]);
    await expect(first.snapshot()).rejects.toThrow('locked');
    await saving;
    const saved = await io.read();
    expect(JSON.stringify(saved)).not.toContain('private text');
    const second = new Workspace('owner', io, remote.send);
    await second.unlock(code);
    await second.sync();
    const { edits } = await second.snapshot();
    expect(edits[0].text).toBe(text);
    expect(remote.records).toHaveLength(0);
    expect(await second.exportFile(false)).not.toContain(saved!.edits![edits[0].id][0]);
    await expect(second.clear()).rejects.toThrow('pending');
    await second.dropEdit(edits[0].id);
    expect((await second.snapshot()).edits).toEqual([]);
    await expect(second.dropEdit(edits[0].id)).rejects.toThrow('changed');
  });
  it('keeps only a device-wrapped key and can return to code-only unlock', async () => {
    const io = disk(),
      code = recoveryCode();
    const client = new Workspace('owner', io, server().send);
    await client.create(code);
    await expect(client.remember(async () => '')).rejects.toThrow('storage');
    await client.remember(async input => (input === code ? 'protected' : ''));
    expect(await client.remembered()).toBe('protected');
    expect(JSON.stringify(await io.read())).not.toContain(code);
    await client.untrust();
    expect(await client.remembered()).toBeUndefined();
  });
  it('projects only safe MongoDB and DynamoDB fields and rejects credential URIs', () => {
    const mongo = {
      ...endpoint,
      engine: 'MongoDB',
      auth: 'scram',
      host: 'localhost',
      port: 27017,
      tls: true,
      database: 'books',
    } as const;
    const dynamo = {
      ...endpoint,
      engine: 'DynamoDB',
      region: 'us-east-1',
      auth: 'accessKey',
      host: '',
      port: 443,
    } as const;
    for (const item of [mongo, dynamo]) {
      const local = {
        ...item,
        username: 'a',
        password: 'b',
        accessKeyId: 'c',
        secretAccessKey: 'd',
        sshTunnel: {},
      };
      expect(portable(local)).toEqual(item);
      expect(readRecord(local)).toBeNull();
    }
    expect(() => portable({ ...mongo, host: 'mongodb://a:b@localhost' })).toThrow('unsafe');
    expect(() => portable({ ...dynamo, host: 'https://example.net/tokens' })).toThrow('unsafe');
  });
});
it('preflights a whole import and leaves the outbox untouched when capacity runs out', async () => {
  const remote = server(),
    io = disk(),
    source = new Workspace('alice', disk(), remote.send);
  await source.create(recoveryCode());
  await source.save(query);
  await source.sync();
  const targetRemote = server();
  let checked = false;
  const target = new Workspace('bob', io, async input => {
    if (input.action === 'prepareImport') {
      checked = true;
      expect(input).toMatchObject({ accountId: 'bob', revisions: 1, cursor: 0 });
      expect(input.bytes).toBeGreaterThan(40);
      expect(JSON.stringify(input)).not.toContain(query.text);
      throw 5204;
    }
    return targetRemote.send(input);
  });
  await target.create(recoveryCode());
  const before = await io.read();
  await expect(target.importCopies((await source.snapshot()).entries)).rejects.toBe(5204);
  expect(checked).toBe(true);
  expect(await io.read()).toEqual(before);
  expect(targetRemote.records).toEqual([]);
});

it('retains local drafts after a remote rekey without making them portable', async () => {
  const remote = server(),
    io = disk(),
    first = new Workspace('alice', io, remote.send);
  const old = recoveryCode(),
    next = recoveryCode();
  await first.create(old);
  await first.suspend(['private']);
  const previous = await io.read();
  const cipher = vault(await openKey(next), 'alice', previous!.spaceId);
  const keyCheck = await cipher.seal(recoveryCode());
  const send: Transport = async input =>
    input.action === 'status'
      ? { space: { spaceId: previous!.spaceId, keyCheck, cursor: 0 }, cloudExpiresAt: 'active' }
      : remote.send(input);
  const client = new Workspace('alice', io, send);
  await client.unlock(old);
  await expect(client.rejoin(recoveryCode())).rejects.toThrow();
  expect(await io.read()).toEqual(previous);
  await client.rejoin(next);
  expect((await client.snapshot()).edits[0].text).toBe('private');
  expect((await io.read())?.edits).not.toEqual(previous!.edits);
  client.lock();
  const restarted = new Workspace('alice', io, send);
  await expect(restarted.unlock(old)).rejects.toThrow();
  await restarted.unlock(next);
  await restarted.sync();
  expect((await restarted.snapshot()).edits[0].text).toBe('private');
  expect(remote.records).toEqual([]);
});

describe('recovery protocol', () => {
  it('wraps the code for one pairing challenge and rejects a foreign account or replay', async () => {
    const remote = server(),
      code = recoveryCode(),
      secret = recoveryCode();
    let transfer: string | undefined,
      challenge = '';
    const device = { id: 'receiver', seen: '', label: 'phone', trusted: false, expiresAt: null };
    const send: Transport = async input => {
      expect(JSON.stringify(input)).not.toContain(secret);
      expect(JSON.stringify(input)).not.toContain(code);
      switch (input.action) {
        case 'request':
          challenge = String(input.challenge);
          return {};
        case 'catalog':
          return { devices: [{ ...device, challenge }] };
        case 'approve':
          expect(input.memberId).toBe(device.id);
          expect(input.challenge).toBe(challenge);
          transfer = String(input.transfer);
          return {};
        case 'claim': {
          const result = { transfer };
          if (input.accountId === 'a') transfer = undefined;
          return result;
        }
        case 'revoke':
          return { revoked: input.memberId === device.id };
        default:
          return remote.send(input);
      }
    };
    const laptop = new Workspace('a', disk(), send),
      phone = new Workspace('a', disk(), send);
    await expect(phone.pairing(secret, 'request')).rejects.toThrow('missing');
    await laptop.create(code);
    await phone.pairing(secret, 'request');
    const [pending] = (await laptop.catalog()).devices;
    await expect(laptop.approve(pending, recoveryCode())).rejects.toThrow('invalid');
    await laptop.approve(pending, secret);
    await expect(new Workspace('b', disk(), send).pairing(secret, 'claim')).rejects.toThrow();
    expect(await phone.pairing(secret, 'claim')).toBe(code);
    await expect(phone.pairing(secret, 'claim')).rejects.toThrow('changed');
    expect(await laptop.revoke(device.id)).toEqual({ revoked: true });
  });
  it('never adopts a partially staged key and re-encrypts all pages on retry', async () => {
    const remote = server(),
      io = disk(),
      old = recoveryCode(),
      next = recoveryCode();
    const staged = new Map<number, string>();
    let interrupt = true,
      keyCheck = '';
    const send: Transport = async input => {
      switch (input.action) {
        case 'status': {
          const original = (await remote.send(input)) as { space: object };
          return keyCheck ? { ...original, space: { ...original.space, keyCheck } } : original;
        }
        case 'export': {
          const start = Number(input.cursor);
          const records = remote.records.slice(start, start + 10);
          return { records, next: start + 10 >= remote.records.length ? 0 : start + 10 };
        }
        case 'beginRotation':
          staged.clear();
          return {};
        case 'stage': {
          const boxes = input.boxes as { cursor: number; box: string }[];
          expect(boxes.length).toBeLessThanOrEqual(25);
          if (interrupt && staged.size) throw Error('offline');
          boxes.forEach(row => staged.set(row.cursor, row.box));
          return {};
        }
        case 'rotate':
          expect(staged.size).toBe(remote.records.length);
          for (const row of remote.records) row.box = staged.get(row.cursor)!;
          keyCheck = String(input.keyCheck);
          return {};
        default:
          return remote.send(input);
      }
    };
    const client = new Workspace('a', io, send);
    await client.create(old);
    await client.remember(async () => 'wrapped');
    for (let n = 0; n < 26; n++) await client.save({ ...query, name: 'Lookup ' + n });
    await client.sync();
    const before = await io.read();
    await expect(client.rotate(old)).rejects.toThrow('invalid');
    await expect(client.rotate(next)).rejects.toThrow('offline');
    expect(staged.size).toBe(25);
    expect(await io.read()).toEqual(before);
    interrupt = false;
    await client.rotate(next);
    expect(await client.remembered()).toBeUndefined();
    await client.sync();
    const output = await client.exportFile(true);
    await expect(unpack(output, old)).rejects.toThrow();
    expect((await unpack(output, next)).items).toHaveLength(26);
    expect((await client.snapshot()).entries[25].item?.name).toBe('Lookup 25');
  });
  it('keeps temporary history out of restore points and clears only history from the local queue', async () => {
    const remote = server(),
      io = disk();
    const send: Transport = async input => {
      switch (input.action) {
        case 'backup':
          return { id: input.backupId };
        case 'dropBackup':
          return { removed: true };
        case 'restore':
          return { records: remote.records.filter(r => !r.temporary), next: 0 };
        case 'history':
          return { records: remote.records, next: 0 };
        case 'purgeHistory':
          return { removed: true };
        default:
          return remote.send(input);
      }
    };
    const client = new Workspace('a', io, send);
    await client.create(recoveryCode());
    await client.save(query);
    await client.save({ ...query, kind: 'history' });
    await client.sync();
    const backup = await client.backup();
    expect((await client.restore(backup.id)).map(e => e.item)).toEqual([query]);
    expect(await client.dropBackup(backup.id)).toEqual({ removed: true });
    await expect(client.history(remote.records[0].objectId)).rejects.toThrow('invalid');
    await client.save({ ...query, kind: 'history' });
    await client.save(endpoint);
    await client.purgeHistory();
    expect((await client.snapshot()).entries.map(e => e.item)).toEqual([query, endpoint]);
    expect((await io.read())?.pending).toHaveLength(1);
  });
});

describe('portable connection policies', () => {
  const search = {
    ...endpoint,
    engine: 'OpenSearch',
    auth: 'aws',
    port: 443,
    method: 'sso',
    region: 'us-east-1',
    awsService: 'aoss',
    environment: 'production',
    readOnly: true,
    protectedMode: true,
  } as const;

  it('round trips AWS routing and safety without exporting a local identity', () => {
    const local = {
      ...search,
      environmentLabel: 'Internal',
      profileName: 'local',
      identityId: 'local-id',
      sessionToken: 'temporary',
      roleArn: 'local-role',
      revision: 'local-revision',
    };
    expect(readRecord(portable(local))).toEqual(search);
    expect(readRecord(local)).toBeNull();
  });

  it.each(['profile', 'sso', 'accessKey', 'assumeRole'] as const)(
    'keeps the DynamoDB %s method for local rebinding',
    auth => {
      const value = {
        ...endpoint,
        engine: 'DynamoDB',
        region: 'us-east-1',
        host: '',
        port: 443,
        auth,
        readOnly: true,
        protectedMode: false,
        environment: 'staging',
      } as const;
      expect(readRecord(portable({ ...value }))).toEqual(value);
    },
  );

  it.each([
    { method: 'unknown' },
    { awsService: 'other' },
    { environment: 'other' },
    { engine: 'NewSearch' },
    { auth: 'new-auth' },
  ])('preserves future variants as opaque and refuses to write them %j', patch => {
    const future = { ...search, ...patch };
    expect(readRecord(future)).toBeNull();
    expect(() => portable(future as WorkspaceRecord)).toThrow('unsafe');
  });
  it.each([
    { region: 'a/b' },
    { host: 'http://search.invalid' },
    { engine: 'Elasticsearch' },
    { readOnly: 'false' },
    { protectedMode: 0 },
  ])('rejects invalid AWS and safety metadata %j', patch => {
    expect(() => readRecord({ ...search, ...patch })).toThrow('unsafe');
  });
});

describe('workspace recovery across devices', () => {
  it.each(['offline', 'reset'])('does not publish an interrupted reset page (%s)', async mode => {
    const io = disk();
    const remote = server();
    const code = recoveryCode();
    let reset = false;
    let pages = 0;
    const putSizes: number[] = [];
    const client = new Workspace('a', io, async input => {
      if (input.action === 'put') putSizes.push((input.changes as Change[]).length);
      if (reset && input.action === 'status') {
        return {
          space: {
            ...(await io.read()),
            cursor: 27,
          },
          cloudExpiresAt: 'active',
        };
      }
      if (reset && input.action === 'pull') {
        if (++pages > 3) throw Error('loop');
        if (pages > 1 && mode === 'offline') throw new Error('offline');
        return {
          reset: true,
          more: true,
          records: remote.records.slice(0, 25),
          cursor: 25,
          baseline: 27,
        };
      }
      return remote.send(input);
    });
    await client.create(code);
    for (let i = 0; i < 26; i++)
      await client.save({ ...query, name: `Q${i}` }, undefined, undefined, `local${i}`);
    await client.sync();

    const before = await io.read();
    reset = true;
    await expect(client.sync()).rejects.toThrow(mode === 'offline' ? 'offline' : 'invalid');
    expect(putSizes).toEqual([25, 1]);
    expect(pages).toBe(2);
    expect(await io.read()).toEqual(before);
    expect((await client.linked('local25'))?.item?.name).toBe('Q25');
    expect((await unpack(await client.exportFile(false), code)).items).toHaveLength(26);
  });

  it('updates a stale locked device only after verifying the new code and protecting local work', async () => {
    const remote = server();
    const io = disk();
    const old = recoveryCode();
    const next = recoveryCode();
    const client = new Workspace('a', io, remote.send);
    await client.create(old);
    const before = await io.read();
    await client.save(query);
    client.lock();
    await new Workspace('a', disk(), remote.send).create(next);
    const send = vi.fn(remote.send);
    const locked = new Workspace('a', io, send);
    await expect(locked.pairing(recoveryCode(), 'claim')).rejects.toThrow('pending');
    expect(send.mock.calls.map(([input]) => input.action)).toEqual(['status']);
    await expect(locked.unlock(next)).rejects.toThrow('pending');
    expect((await io.read())?.pending).toHaveLength(1);
    await io.write(before);
    await expect(locked.unlock(recoveryCode())).rejects.toThrow();
    expect(await io.read()).toEqual(before);
    await locked.unlock(next);
    await locked.sync();
    expect((await io.read())?.spaceId).not.toBe(before!.spaceId);
  });

  it('keeps valid live rows alongside unknown data and stale offline deletes', async () => {
    const code = recoveryCode();
    const cipher = vault(await openKey(code), 'a', 's');
    async function change(objectId: string, baseVersion: number, item: unknown): Promise<Change> {
      const header = {
        objectId,
        operationId: crypto.randomUUID(),
        baseVersion,
        deleted: item === null,
      };
      return { ...header, box: await cipher.seal({ schema: 1, item }, header) };
    }
    const id = crypto.randomUUID();
    const rows = [
      {
        ...(await change(id, 0, query)),
        cursor: 1,
        createdAt: '',
      },
      {
        ...(await change(id, 1, { ...query, name: 'live' })),
        cursor: 2,
        createdAt: '',
      },
      {
        ...(await change(crypto.randomUUID(), 0, { kind: 'future' })),
        cursor: 3,
        createdAt: '',
      },
      {
        ...(await change(crypto.randomUUID(), 0, { ...query, text: 'token=redacted' })),
        cursor: 4,
        createdAt: '',
      },
    ];
    const file = await pack(
      {
        version: 1,
        owner: 'a',
        space: 's',
        records: rows,
        drafts: [await change(id, 1, null), await change(id, 1, { ...query, name: 'conflict' })],
      },
      cipher,
    );
    const recovered = await unpack(file, code);
    expect(recovered.items.map(row => row.item?.name)).toEqual(['live']);
    expect(recovered.older.map(row => row.item?.name)).toEqual(['Lookup', 'conflict']);
    const linked = {
      ...recovered.items[0],
      item: {
        ...query,
        connectionId: crypto.randomUUID(),
      },
    };
    const available = restorable([linked, { ...linked, item: null }]);
    expect(available).toHaveLength(1);
    expect(selectCopies(available, [])[0].item).toEqual(query);
  });

  it('checks the cloud key and authenticates every exported row', async () => {
    const remote = server();
    const client = new Workspace('a', disk(), async input =>
      input.action === 'export'
        ? {
            records: [
              {
                ...remote.records[0],
                operationId: crypto.randomUUID(),
              },
            ],
            next: 0,
          }
        : remote.send(input),
    );
    await client.create(recoveryCode());
    await client.save(query);
    await client.sync();
    await expect(client.exportFile(true)).rejects.toThrow();
    await new Workspace('a', disk(), remote.send).create(recoveryCode());
    await expect(client.exportFile(true)).rejects.toThrow('different');
  });

  it('keeps unacknowledged connection references and isolates one removed object in a batch', async () => {
    const remote = server();
    let removed = '';
    let first = true;
    const client = new Workspace('a', disk(), async input => {
      if (input.action === 'put') {
        if (first) {
          first = false;
          throw new Error('5202');
        }
        if ((input.changes as Change[]).some(row => row.objectId === removed))
          throw new Error('5206');
      }
      return remote.send(input);
    });
    await client.create(recoveryCode());
    await client.save(endpoint, undefined, undefined, 'connection/1');
    const linked = await client.linked('connection/1', true);
    expect(linked?.pending).toBe(true);
    await expect(client.linked('connection/1')).rejects.toThrow('pending');
    await client.save(query);
    removed = (await client.snapshot()).entries.find(row => row.item?.kind === 'query')!.id;
    await client.save({ ...query, connectionId: linked!.id });
    await client.sync();
    expect(remote.records).toHaveLength(2);
    expect((await client.snapshot()).conflicts.map(row => row.id)).toEqual([removed]);
  });

  it('uses the reviewed cloud cursor to remove a backup after subscription expiry', async () => {
    const remote = server();
    const io = disk();
    const calls: unknown[] = [];
    const client = new Workspace('a', io, async input => {
      if (input.action === 'status') {
        return {
          space: {
            ...(await io.read()),
            cursor: 52,
          },
          cloudExpiresAt: null,
        };
      }
      if (input.action === 'dropBackup') {
        calls.push(input.cursor);
        return {};
      }
      return remote.send(input);
    });
    await client.create(recoveryCode());
    await expect(client.sync()).rejects.toThrow('5104');
    await client.dropBackup('backup');
    expect(calls).toEqual([52]);
  });
  it('reseals the original byte sequence for key rotation', async () => {
    const old = vault(await openKey(recoveryCode()), 'a', 's');
    const next = vault(await openKey(recoveryCode()), 'a', 's');
    const header = {
      objectId: 'a',
      operationId: 'b',
      deleted: false,
      baseVersion: 0,
    };
    const value = new TextEncoder().encode('{ "schema" : 1, "item": null }');
    const box = await old.sealBytes(value, header);
    const rotated = await old.rewrap(box, header, next.sealBytes);
    expect(rotated.length).toBe(box.length);
    expect(await next.open(rotated, header)).toEqual({ schema: 1, item: null });
  });
});
it('saves edits under the committed key if sign-out races the rotation write', async () => {
  const io = disk();
  const remote = server();
  const old = recoveryCode();
  const next = recoveryCode();
  let unblock!: () => void;
  let notified!: () => void;
  const release = new Promise<void>(resolve => {
    unblock = resolve;
  });
  const committed = new Promise<void>(resolve => {
    notified = resolve;
  });
  const client = new Workspace(
    'a',
    {
      read: io.read,
      write: async (cache, previous) => {
        await io.write(cache, previous);
        if (previous && previous.keyCheck !== cache?.keyCheck) {
          notified();
          await release;
        }
      },
    },
    async input => {
      if (input.action === 'export') return { records: [], next: 0 };
      if (['beginRotation', 'rotate'].includes(String(input.action))) return {};
      return remote.send(input);
    },
  );
  await client.create(old);
  const rotating = client.rotate(next);
  await committed;
  const saving = client.suspend(['GET /logs/_search']);
  unblock();
  await expect(rotating).rejects.toThrow('locked');
  await saving;
  const restarted = new Workspace('a', io, remote.send);
  await restarted.unlock(next);
  expect((await restarted.snapshot()).edits[0].text).toBe('GET /logs/_search');
});
