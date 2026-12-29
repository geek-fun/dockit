import { pack, selectCopies } from './archive';
import { exchange, pairCipher, type Catalog, type Member } from './enrollment';
import { checksum, holdCode, openKey, recoveryCode, vault } from './crypto';
import { portable, readSyncedRecord, type WorkspaceRecord } from './records';
import type { Cache, Change, Persistence, Revision } from './cache';
import { sealEdits, readEdits, rekeyEdits } from './localEdits';

type Space = { spaceId: string; keyCheck: string; cursor: number };
export type Status = { cloudExpiresAt: string | null; space: Space | null; readOnly: boolean };
export type Transport = (input: Record<string, unknown>) => Promise<unknown>;
export type Entry = {
  id: string;
  operation: string;
  version: number;
  item: WorkspaceRecord | null;
  deleted: boolean;
  pending?: boolean;
  time: string;
};
export type Snapshot = {
  edits: { id: string; text: string }[];
  entries: Entry[];
  conflicts: Entry[];
  pending: number;
  lastSync: number;
};
type Page = {
  baseline?: number;
  records: Revision[];
  cursor: number;
  reset: boolean;
  more: boolean;
};

const hasDrafts = (cache: Cache) =>
  cache.pending.length || cache.conflicts.length || Object.keys(cache.edits ?? {}).length;
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const batchSize = 25; // At most 25 boxes of 80 KiB each plus headers.

export class Workspace {
  private cache?: Cache;
  private cipher?: ReturnType<typeof vault>;
  private code?: ReturnType<typeof holdCode>;
  private transition?: { keyCheck: string; cipher: ReturnType<typeof vault> };
  private setCode(value?: string) {
    this.code?.clear();
    this.code = value ? holdCode(value) : undefined;
  }

  private proof = '';
  private snapshotCache?: { version: number; value: Snapshot };
  private lastChecked = 0;
  private stopped = false;
  private writing?: Promise<void>;
  private clearCursor?: number;
  private busy = false;
  constructor(
    private owner: string,
    private disk: Persistence,
    private send: Transport,
  ) {}

  private active() {
    if (this.stopped) throw Error('locked');
  }

  private async exclusive<T>(work: () => Promise<T>) {
    this.active();
    if (this.busy) throw Error('busy');
    this.busy = true;
    try {
      return await work();
    } finally {
      this.busy = false;
    }
  }

  private async call<T>(input: Record<string, unknown>): Promise<T> {
    this.active();
    const result = await this.send({ ...input, protocol: 1, accountId: this.owner });
    this.active();
    return result as T;
  }

  private get access() {
    if (!this.proof || !this.cache || !this.cipher) throw Error('locked');
    return { spaceId: this.cache.spaceId, proof: this.proof };
  }

  private async commit(next: Cache) {
    this.active();
    const cache = { ...next, version: (this.cache?.version ?? 0) + 1 };
    this.writing = this.disk.write(cache, this.cache);
    await this.writing;
    this.active();
    this.cache = cache;
  }

  private blank(space: Space): Cache {
    return {
      version: 0,
      spaceId: space.spaceId,
      keyCheck: space.keyCheck,
      cursor: 0,
      heads: {},
      lastSync: 0,
      pending: [],
      conflicts: [],
    };
  }

  status() {
    return this.call<Status>({ action: 'status' });
  }

  async hasCopy() {
    return !!(await this.disk.read());
  }

  saveEdits(texts: string[]) {
    return this.exclusive(async () => {
      if (!this.cache || !this.cipher) throw Error('locked');
      const edits = await sealEdits(texts, this.cipher);
      await this.commit({
        ...this.cache,
        edits: {
          ...this.cache.edits,
          ...edits,
        },
      });
    });
  }

  async suspend(texts: string[]) {
    const cipher = this.cipher;
    const initial = this.cache;
    const transition = this.transition;
    this.lock();
    if (!cipher || !initial || !texts.length) return;
    await this.writing?.catch(() => {});
    const current = await this.disk.read();
    const target =
      transition && current?.keyCheck === transition.keyCheck
        ? transition.cipher
        : current?.keyCheck === initial.keyCheck
          ? cipher
          : undefined;
    if (!current || current.spaceId !== initial.spaceId || !target) throw Error('storage');
    const edits = await sealEdits(texts, target);
    await this.disk.write(
      {
        ...current,
        version: current.version + 1,
        edits: {
          ...current.edits,
          ...edits,
        },
      },
      current,
    );
  }

  dropEdit(id: string) {
    return this.exclusive(async () => {
      const cache = this.cache;
      if (!cache?.edits?.[id]) throw Error('changed');
      const edits = Object.fromEntries(Object.entries(cache.edits).filter(([key]) => key !== id));
      await this.commit({ ...cache, edits });
    });
  }

  lock() {
    this.stopped = true;
    this.snapshotCache = undefined;
    this.cipher = undefined;
    this.setCode();
    this.proof = '';
    this.cache = undefined;
  }

  forget() {
    return this.exclusive(() => this.eraseCopy());
  }

  private async eraseCopy() {
    this.active();
    const copy = this.cache ?? (await this.disk.read());
    this.active();
    await this.disk.write(undefined, copy);
    this.lock();
  }

  create(code: string) {
    return this.exclusive(async () => {
      if (await this.disk.read()) throw Error('different');
      const spaceId = crypto.randomUUID();
      const cipher = vault(await openKey(code), this.owner, spaceId);
      const proof = recoveryCode();
      const keyCheck = await cipher.seal(proof);
      await this.call({
        action: 'create',
        spaceId,
        proof,
        keyCheck,
      });
      await this.commit(this.blank({ spaceId, keyCheck, cursor: 0 }));
      this.cipher = cipher;
      this.proof = proof;
      this.setCode(code);
    });
  }

  unlock(code: string) {
    return this.exclusive(async () => {
      const saved = await this.disk.read();
      const key = await openKey(code);
      const verify = async (space: Space) => {
        const cipher = vault(key, this.owner, space.spaceId);
        const proof = await cipher.open(space.keyCheck);
        if (typeof proof !== 'string' || proof.length !== 43) throw Error('invalid');
        return { cipher, proof };
      };
      let space: Space | null = saved ?? (await this.status()).space;
      if (!space) throw Error('missing');
      let verified;
      try {
        verified = await verify(space);
      } catch (error) {
        if (!saved) throw error;
        space = (await this.status()).space;
        if (!space || (space.spaceId === saved.spaceId && space.keyCheck === saved.keyCheck))
          throw error;
        verified = await verify(space);
      }
      if (saved && space !== saved && hasDrafts(saved)) throw Error('pending');
      this.active();
      this.cache = saved;
      if (space !== saved) {
        await this.commit({
          ...this.blank(space),
          links: saved?.spaceId === space.spaceId ? saved.links : undefined,
        });
      }
      const { cipher, proof } = verified;
      this.cipher = cipher;
      this.proof = proof;
      this.setCode(code);
    });
  }

  private async decode(row: Change): Promise<Entry> {
    if (!this.cipher) throw Error('locked');
    const data = (await this.cipher.open(row.box, row)) as { schema: number; item: unknown };
    this.active();
    const item = data.schema === 1 && !row.deleted ? readSyncedRecord(data.item) : null;
    if (item && (item.kind === 'history') !== !!row.temporary) throw Error('invalid');
    const revision = row as Partial<Revision>;
    return {
      id: row.objectId,
      operation: row.operationId,
      item,
      version: revision.cursor ?? row.baseVersion,
      deleted: row.deleted,
      pending: !('cursor' in row),
      time: revision.createdAt ?? '',
    };
  }

  async snapshot(): Promise<Snapshot> {
    const cache = this.cache;
    if (!cache || !this.cipher) throw Error('locked');
    if (this.snapshotCache?.version === cache.version)
      return { ...this.snapshotCache.value, lastSync: this.lastChecked || cache.lastSync };
    const heads: Record<string, Change> = { ...cache.heads };
    for (const row of cache.pending) heads[row.objectId] = row;
    const entries = await Promise.all(Object.values(heads).map(r => this.decode(r)));
    const conflicts = await Promise.all(cache.conflicts.map(r => this.decode(r)));
    const edits = await readEdits(cache.edits, this.cipher);
    this.active();
    const value = {
      edits,
      entries,
      conflicts,
      pending: cache.pending.length,
      lastSync: this.lastChecked || cache.lastSync,
    };
    if (cache === this.cache) this.snapshotCache = { version: cache.version, value };
    return value;
  }

  // A device-local binding never travels in a revision or reveals a local file path.
  private async binding(reference: string) {
    const bytes = new TextEncoder().encode(
      JSON.stringify([this.owner, this.access.spaceId, reference]),
    );
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
  }

  async linked(reference: string, includePending = false) {
    const key = await this.binding(reference);
    this.active();
    const id = this.cache?.links?.[key];
    if (!id || !this.cache) return;
    const pending = this.cache.pending.find(c => c.objectId === id);
    if (pending && !includePending) throw Error('pending');
    const row = pending ?? this.cache.heads[id];
    if (!row || row.deleted) return;
    const entry = await this.decode(row);
    if (!entry.item) throw Error('unknown');
    return entry;
  }

  // A displayed revision is the only revision the user agreed to edit.
  save(item: WorkspaceRecord | null, previous?: Entry, resolve?: Entry, reference?: string) {
    return this.exclusive(async () => {
      const cache = this.cache;
      if (!cache || !this.cipher) throw Error('locked');
      const objectId = previous?.id ?? crypto.randomUUID();
      const head = cache.heads[objectId];
      if (previous && (!previous.item || !head || head.deleted || head.cursor !== previous.version))
        throw Error('changed');
      if (!item && !head) throw Error('changed');
      if (cache.pending.some(p => p.objectId === objectId)) throw Error('pending');
      const header = {
        objectId,
        operationId: crypto.randomUUID(),
        baseVersion: head?.cursor ?? 0,
        deleted: item === null,
        ...((item ?? previous?.item)?.kind === 'history' ? { temporary: true } : {}),
      };
      if (item && previous?.item && item.kind !== previous.item.kind) throw Error('invalid');
      const box = await this.cipher.seal(
        {
          schema: 1,
          item: item ? portable(item) : null,
        },
        header,
      );
      await this.commit({
        ...cache,
        links: reference
          ? { ...cache.links, [await this.binding(reference)]: objectId }
          : cache.links,
        pending: [...cache.pending, { ...header, box }],
        conflicts: cache.conflicts.filter(c => c.operationId !== resolve?.operation),
      });
    });
  }

  discard(conflict: Entry) {
    return this.exclusive(async () => {
      const cache = this.cache;
      if (!cache) throw Error('locked');
      await this.commit({
        ...cache,
        conflicts: cache.conflicts.filter(c => c.operationId !== conflict.operation),
      });
    });
  }

  private async pull() {
    if (!this.cache) throw Error('locked');
    const cache = this.cache;
    let { cursor, baseline } = cache;
    let heads = { ...cache.heads };
    let reset = false;
    for (;;) {
      const page = await this.call<Page>({
        ...this.access,
        action: 'pull',
        cursor,
        ...(baseline ? { baseline } : {}),
      });
      if (
        !Number.isSafeInteger(page.cursor) ||
        page.cursor < 0 ||
        (page.reset && reset) ||
        (!page.reset && page.cursor < cursor) ||
        (page.more && page.cursor <= (page.reset ? 0 : cursor))
      ) {
        throw Error('invalid');
      }
      if (page.reset) {
        reset = true;
        heads = {};
      }
      for (const row of page.records) {
        if (
          !Number.isSafeInteger(row.cursor) ||
          row.cursor > page.cursor ||
          row.cursor <= (page.reset ? 0 : cursor) ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.objectId)
        ) {
          throw Error('invalid');
        }
        await this.decode(row);
        heads[row.objectId] = row;
      }
      cursor = page.cursor;
      baseline = page.baseline;
      if (!page.more) {
        if (reset || cursor !== cache.cursor)
          await this.commit({ ...cache, heads, cursor, baseline });
        return;
      }
    }
  }

  sync() {
    return this.exclusive(async () => {
      const { space, cloudExpiresAt, readOnly } = await this.status();
      if (!space || space.spaceId !== this.cache?.spaceId || space.keyCheck !== this.cache.keyCheck)
        throw Error('different');
      this.clearCursor = undefined;
      if (!cloudExpiresAt) {
        this.clearCursor = space.cursor;
        throw Error('5104');
      }
      if (space.cursor === this.cache.cursor && !this.cache.pending.length && this.cache.lastSync) {
        this.lastChecked = Date.now();
        return;
      }
      for (let attempt = 0; attempt < 4; attempt++) {
        await this.pull();
        const cache = this.cache;
        if (!cache) throw Error('locked');
        const conflicts = [...cache.conflicts];
        const pending = cache.pending.filter(change => {
          const head = cache.heads[change.objectId];
          if (head?.operationId === change.operationId) return false;
          if ((head?.cursor ?? 0) === change.baseVersion && !head?.deleted) return true;
          if (!head?.deleted || !change.deleted) conflicts.push(change);
          return false;
        });
        if (cache.pending.length !== pending.length)
          await this.commit({ ...cache, pending, conflicts });
        if (!pending.length) {
          const checked = Date.now();
          await this.commit({ ...this.cache!, lastSync: checked });
          this.lastChecked = checked;
          return;
        }
        if (readOnly) throw Error('5205');
        try {
          // A lost response leaves the exact operation in the durable outbox.
          const put = async (changes: Change[]): Promise<void> => {
            try {
              await this.call({ ...this.access, action: 'put', changes });
            } catch (e) {
              if (reason(e) !== '5206') throw e;
              // A deleted object rejects the whole batch. Isolate just that conflict.
              if (changes.length > 1) {
                const mid = Math.floor(changes.length / 2);
                await put(changes.slice(0, mid));
                await put(changes.slice(mid));
                return;
              }
              const current = this.cache!;
              await this.commit({
                ...current,
                pending: current.pending.filter(c => c !== changes[0]),
                conflicts: [...current.conflicts, changes[0]],
              });
            }
          };
          for (let i = 0; i < pending.length; i += batchSize)
            await put(pending.slice(i, i + batchSize));
        } catch (error) {
          if (reason(error) === '5202') continue;
          throw error;
        }
      }
      throw Error('changed');
    });
  }

  async history(id: string, before = 0) {
    const page = await this.call<{ records: Revision[]; next: number }>({
      ...this.access,
      action: 'history',
      objectId: id,
      before,
    });
    const entries = await Promise.all(page.records.map(r => this.decode(r)));
    if (entries.some(e => e.id !== id)) throw Error('invalid');
    return { entries, next: page.next };
  }

  async remember(wrap: (code: string) => Promise<string>) {
    return this.exclusive(async () => {
      if (!this.cache || !this.code) throw Error('locked');
      const wrapped = await wrap(this.code.read());
      if (!wrapped) throw Error('storage');
      await this.commit({ ...this.cache, wrapped });
    });
  }

  async remembered() {
    const wrapped = (await this.disk.read())?.wrapped;
    this.active();
    return wrapped;
  }

  untrust() {
    return this.exclusive(async () => {
      if (!this.cache) throw Error('locked');
      await this.commit({ ...this.cache, wrapped: undefined });
    });
  }

  async pairing(secret: string, action: 'request' | 'claim') {
    const space = (await this.status()).space;
    if (!space) throw Error('missing');
    const saved = await this.disk.read();
    if (
      saved &&
      (saved.spaceId !== space.spaceId || saved.keyCheck !== space.keyCheck) &&
      hasDrafts(saved)
    )
      throw Error('pending');
    const result = await exchange(
      input => this.call(input),
      this.owner,
      space.spaceId,
      secret,
      action,
    );
    this.active();
    return result;
  }

  async approve(member: Member, secret: string) {
    const challenge = await checksum(secret);
    if (!this.code || member.challenge !== challenge) throw Error('invalid');
    const cipher = await pairCipher(secret, this.owner, this.access.spaceId);
    const transfer = await cipher.seal(this.code.read());
    await this.call({
      ...this.access,
      action: 'approve',
      memberId: member.id,
      challenge,
      transfer,
    });
  }

  catalog() {
    return this.call<Catalog>({ ...this.access, action: 'catalog' });
  }

  revoke(memberId: string) {
    return this.call({ ...this.access, action: 'revoke', memberId });
  }

  purgeHistory() {
    return this.exclusive(async () => {
      if (!this.cache) throw Error('locked');
      await this.call({ ...this.access, action: 'purgeHistory' });
      await this.commit({
        ...this.cache,
        heads: Object.fromEntries(Object.entries(this.cache.heads).filter(([, r]) => !r.temporary)),
        pending: this.cache.pending.filter(r => !r.temporary),
        conflicts: this.cache.conflicts.filter(r => !r.temporary),
      });
    });
  }

  private reviewed() {
    if (!this.cache || !this.cipher || this.cache.pending.length || this.cache.conflicts.length)
      throw Error('pending');
    return { cache: this.cache, cipher: this.cipher };
  }

  backup(backupId: string = crypto.randomUUID()) {
    const { cache } = this.reviewed();
    return this.call<{ id: string }>({
      ...this.access,
      action: 'backup',
      backupId,
      cursor: cache.cursor,
    });
  }

  dropBackup(backupId: string) {
    return this.call({
      ...this.access,
      action: 'dropBackup',
      backupId,
      cursor: this.erasureCursor,
    });
  }

  private async pages(query: Record<string, unknown>) {
    const rows: Revision[] = [];
    let cursor = 0;
    do {
      const page: { records: Revision[]; next: number } = await this.call({
        ...this.access,
        ...query,
        cursor,
      });
      if (
        !Number.isSafeInteger(page.next) ||
        page.next < 0 ||
        (page.next !== 0 && page.next <= cursor)
      ) {
        throw Error('invalid');
      }
      rows.push(...page.records);
      cursor = page.next;
    } while (cursor);
    return rows;
  }

  async restore(backupId: string): Promise<Entry[]> {
    const rows = await this.pages({ action: 'restore', backupId });
    return Promise.all(rows.map(row => this.decode(row)));
  }

  async exportFile(cloud: boolean) {
    const cache = this.cache;
    const cipher = this.cipher;
    if (!cache || !cipher) throw Error('locked');
    const space = cloud ? (await this.status()).space : cache;
    if (!space || space.spaceId !== cache.spaceId || space.keyCheck !== cache.keyCheck)
      throw Error('different');
    const through = space.cursor;
    const records = cloud
      ? await this.pages({ action: 'export', through })
      : Object.values(cache.heads);
    for (const row of [...records, ...cache.pending, ...cache.conflicts]) await this.decode(row);
    const file = await pack(
      {
        version: 1,
        owner: this.owner,
        space: cache.spaceId,
        records,
        drafts: [...cache.pending, ...cache.conflicts],
      },
      cipher,
    );
    this.active();
    return file;
  }

  async importCopies(items: Entry[]) {
    return this.exclusive(async () => {
      const { cache, cipher } = this.reviewed();
      if (!items.length || new Set(items.map(i => i.id)).size !== items.length)
        throw Error('invalid');
      const existing = (await this.snapshot()).entries;
      const copies = selectCopies(items, existing);
      const changes = await Promise.all(
        copies.map(async ({ item, objectId }) => {
          const header = {
            objectId,
            operationId: crypto.randomUUID(),
            baseVersion: 0,
            deleted: false,
            ...(item.kind === 'history' ? { temporary: true } : {}),
          };
          return {
            ...header,
            box: await cipher.seal(
              {
                schema: 1,
                item: portable(item),
              },
              header,
            ),
          };
        }),
      );
      const bytes = changes.reduce((total, c) => total + c.box.length, 0);
      if (bytes > 64 * 1024 * 1024 || changes.length > 50000) throw Error('large');
      await this.call({
        ...this.access,
        action: 'prepareImport',
        backupId: crypto.randomUUID(),
        cursor: cache.cursor,
        bytes,
        revisions: changes.length,
      });
      await this.commit({ ...cache, pending: changes });
    });
  }

  private async install(
    next: Cache,
    cipher: ReturnType<typeof vault>,
    code: string,
    proof: string,
  ) {
    this.transition = { keyCheck: next.keyCheck, cipher };
    try {
      await this.commit(next);
      this.active();
      this.cipher = cipher;
      this.setCode(code);
      this.proof = proof;
    } finally {
      this.transition = undefined;
    }
  }

  async rotate(code: string) {
    return this.exclusive(async () => {
      const { cache, cipher } = this.reviewed();
      if (code === this.code?.read()) throw Error('invalid');
      const next = vault(await openKey(code), this.owner, cache.spaceId);
      const edits = await rekeyEdits(cache.edits, cipher, next);
      const nextProof = recoveryCode();
      const keyCheck = await next.seal(nextProof);
      const rotation = crypto.randomUUID();
      const cursor = cache.cursor;
      const subject = { ...this.access, rotation };
      await this.call({ ...subject, action: 'beginRotation', cursor });
      const records = await this.pages({ action: 'export', through: cursor });
      let boxes: Array<{ cursor: number; box: string }> = [];
      const stage = async () => {
        await this.call({ ...subject, action: 'stage', boxes });
        boxes = [];
      };
      for (const row of records) {
        const box = await cipher.rewrap(row.box, row, next.sealBytes);
        if (boxes.length >= batchSize) await stage();
        boxes.push({ cursor: row.cursor, box });
      }
      if (boxes.length) await stage();
      await this.call({
        ...subject,
        action: 'rotate',
        cursor,
        keyCheck,
        nextProof,
      });
      await this.install(
        {
          ...this.blank({ ...cache, keyCheck }),
          edits,
          links: cache.links,
        },
        next,
        code,
        nextProof,
      );
    });
  }

  async rejoin(code: string) {
    return this.exclusive(async () => {
      const cache = this.cache;
      const old = this.cipher;
      const space = (await this.status()).space;
      if (
        !cache ||
        !old ||
        !space ||
        space.spaceId !== cache.spaceId ||
        space.keyCheck === cache.keyCheck
      ) {
        throw Error('different');
      }
      const next = vault(await openKey(code), this.owner, space.spaceId);
      const proof = await next.open(space.keyCheck);
      if (typeof proof !== 'string' || proof.length !== 43) throw Error('invalid');
      const rewrite = async (r: Change) => ({
        ...r,
        box: await old.rewrap(r.box, r, next.sealBytes),
      });
      const pending = await Promise.all(cache.pending.map(rewrite));
      const conflicts = await Promise.all(cache.conflicts.map(rewrite));
      const edits = await rekeyEdits(cache.edits, old, next);
      await this.install(
        {
          ...this.blank(space),
          edits,
          links: cache.links,
          pending,
          conflicts,
        },
        next,
        code,
        proof,
      );
    });
  }

  get erasureCursor() {
    return this.clearCursor ?? this.cache?.cursor;
  }

  async clear(expectedCursor = this.erasureCursor) {
    await this.exclusive(async () => {
      if (
        !this.cache ||
        this.cache.pending.length ||
        this.cache.conflicts.length ||
        Object.keys(this.cache.edits ?? {}).length
      ) {
        throw Error('pending');
      }
      if (expectedCursor === undefined || expectedCursor !== this.erasureCursor)
        throw Error('changed');
      await this.call({ ...this.access, action: 'clear', cursor: expectedCursor });
      await this.eraseCopy();
    });
  }
}
