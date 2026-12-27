import { pack, selectCopies } from './archive';
import { exchange, pairCipher, type Catalog, type Member } from './enrollment';
import { checksum, openKey, recoveryCode, vault } from './crypto';
import { portable, readRecord, type WorkspaceRecord } from './records';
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

export class Workspace {
  private cache?: Cache;
  private cipher?: ReturnType<typeof vault>;
  private code = '';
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
  async suspend(texts: string[]) {
    const cipher = this.cipher,
      initial = this.cache;
    this.lock();
    if (!cipher || !initial || !texts.length) return;
    const edits = await sealEdits(texts, cipher);
    await this.writing?.catch(() => {});
    const current = await this.disk.read();
    if (!current || current.spaceId !== initial.spaceId || current.keyCheck !== initial.keyCheck)
      throw Error('storage');
    await this.disk.write(
      { ...current, version: current.version + 1, edits: { ...current.edits, ...edits } },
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
    this.code = '';
    this.proof = '';
    this.cache = undefined;
  }
  async forget() {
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
      await this.call({ action: 'create', spaceId, proof, keyCheck });
      await this.commit(this.blank({ spaceId, keyCheck, cursor: 0 }));
      this.cipher = cipher;
      this.proof = proof;
      this.code = code;
    });
  }
  unlock(code: string) {
    return this.exclusive(async () => {
      const saved = await this.disk.read();
      const space = saved ?? (await this.status()).space;
      if (!space) throw Error('missing');
      const cipher = vault(await openKey(code), this.owner, space.spaceId);
      const proof = await cipher.open(space.keyCheck);
      if (typeof proof !== 'string' || proof.length !== 43) throw Error('invalid');
      this.active();
      if (saved) this.cache = saved;
      else await this.commit(this.blank(space));
      this.cipher = cipher;
      this.proof = proof;
      this.code = code;
    });
  }
  private async decode(row: Change): Promise<Entry> {
    if (!this.cipher) throw Error('locked');
    const data = (await this.cipher.open(row.box, row)) as { schema: number; item: unknown };
    this.active();
    const item = data.schema === 1 && !row.deleted ? readRecord(data.item) : null;
    if (item && (item.kind === 'history') !== !!row.temporary) throw Error('invalid');
    const revision = row as Partial<Revision>;
    return {
      id: row.objectId,
      operation: row.operationId,
      item,
      version: revision.cursor ?? row.baseVersion,
      deleted: row.deleted,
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
  async linked(reference: string) {
    const key = await this.binding(reference);
    this.active();
    const id = this.cache?.links?.[key];
    if (!id || !this.cache) return;
    if (this.cache.pending.some(c => c.objectId === id)) throw Error('pending');
    const row = this.cache.heads[id];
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
      const box = await this.cipher.seal({ schema: 1, item: item ? portable(item) : null }, header);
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
    for (;;) {
      const cache = this.cache;
      if (!cache) throw Error('locked');
      const page = await this.call<Page>({
        ...this.access,
        action: 'pull',
        cursor: cache.cursor,
        ...(cache.baseline ? { baseline: cache.baseline } : {}),
      });
      if (
        !Number.isSafeInteger(page.cursor) ||
        page.cursor < 0 ||
        (!page.reset && (page.cursor < cache.cursor || (page.more && page.cursor === cache.cursor)))
      )
        throw Error('invalid');
      const heads = page.reset ? {} : { ...cache.heads };
      for (const row of page.records) {
        if (
          !Number.isSafeInteger(row.cursor) ||
          row.cursor > page.cursor ||
          row.cursor <= (page.reset ? 0 : cache.cursor) ||
          !/^[-0-9a-f]{36}$/.test(row.objectId)
        )
          throw Error('invalid');
        await this.decode(row);
        heads[row.objectId] = row;
      }
      if (page.reset || page.cursor !== cache.cursor)
        await this.commit({ ...cache, heads, cursor: page.cursor, baseline: page.baseline });
      if (!page.more) return;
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
          for (const change of pending) {
            try {
              await this.call({ ...this.access, action: 'put', changes: [change] });
            } catch (e) {
              if (String(e) !== '5206') throw e;
              const current = this.cache!;
              await this.commit({
                ...current,
                pending: current.pending.filter(c => c !== change),
                conflicts: [...current.conflicts, change],
              });
            }
          }
        } catch (error) {
          if (String(error) === '5202') continue;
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
      const wrapped = await wrap(this.code);
      if (!wrapped) throw Error('storage');
      await this.commit({ ...this.cache, wrapped });
    });
  }
  async remembered() {
    const wrapped = (await this.disk.read())?.wrapped;
    this.active();
    return wrapped;
  }
  async untrust() {
    if (!this.cache) throw Error('locked');
    await this.commit({ ...this.cache, wrapped: undefined });
  }
  async pairing(secret: string, action: 'request' | 'claim') {
    const space = (await this.status()).space;
    if (!space) throw Error('missing');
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
    const transfer = await cipher.seal(this.code);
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
  async purgeHistory() {
    if (!this.cache) throw Error('locked');
    await this.call({ ...this.access, action: 'purgeHistory' });
    await this.commit({
      ...this.cache,
      heads: Object.fromEntries(Object.entries(this.cache.heads).filter(([, r]) => !r.temporary)),
      pending: this.cache.pending.filter(r => !r.temporary),
      conflicts: this.cache.conflicts.filter(r => !r.temporary),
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
      cursor: this.cache?.cursor,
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
      )
        throw Error('invalid');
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
    const cache = this.cache,
      cipher = this.cipher;
    if (!cache || !cipher) throw Error('locked');
    const through = cloud ? (await this.status()).space?.cursor : cache.cursor;
    const records = cloud
      ? await this.pages({ action: 'export', through })
      : Object.values(cache.heads);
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
          return { ...header, box: await cipher.seal({ schema: 1, item: portable(item) }, header) };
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
  async rotate(code: string) {
    return this.exclusive(async () => {
      const { cache, cipher } = this.reviewed();
      if (code === this.code) throw Error('invalid');
      const next = vault(await openKey(code), this.owner, cache.spaceId);
      const edits = await rekeyEdits(cache.edits, cipher, next);
      const nextProof = recoveryCode();
      const keyCheck = await next.seal(nextProof);
      const rotation = crypto.randomUUID(),
        cursor = cache.cursor;
      const subject = { ...this.access, rotation };
      await this.call({ ...subject, action: 'beginRotation', cursor });
      const records = await this.pages({ action: 'export', through: cursor });
      let boxes: Array<{ cursor: number; box: string }> = [];
      let size = 0;
      const stage = async () => {
        await this.call({ ...subject, action: 'stage', boxes });
        boxes = [];
        size = 0;
      };
      for (const row of records) {
        const box = await next.seal(await cipher.open(row.box, row), row);
        if (boxes.length >= 25 || size + box.length > 86000) await stage();
        boxes.push({ cursor: row.cursor, box });
        size += box.length;
      }
      if (boxes.length) await stage();
      await this.call({ ...subject, action: 'rotate', cursor, keyCheck, nextProof });
      await this.commit({ ...this.blank({ ...cache, keyCheck }), edits, links: cache.links });
      this.cipher = next;
      this.code = code;
      this.proof = nextProof;
    });
  }
  async rejoin(code: string) {
    return this.exclusive(async () => {
      const cache = this.cache,
        old = this.cipher;
      const space = (await this.status()).space;
      if (
        !cache ||
        !old ||
        !space ||
        space.spaceId !== cache.spaceId ||
        space.keyCheck === cache.keyCheck
      )
        throw Error('different');
      const next = vault(await openKey(code), this.owner, space.spaceId);
      const proof = await next.open(space.keyCheck);
      if (typeof proof !== 'string' || proof.length !== 43) throw Error('invalid');
      const rewrite = async (r: Change) => ({
        ...r,
        box: await next.seal(await old.open(r.box, r), r),
      });
      const pending = await Promise.all(cache.pending.map(rewrite));
      const conflicts = await Promise.all(cache.conflicts.map(rewrite));
      const edits = await rekeyEdits(cache.edits, old, next);
      await this.commit({ ...this.blank(space), edits, links: cache.links, pending, conflicts });
      this.cipher = next;
      this.code = code;
      this.proof = proof;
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
      )
        throw Error('pending');
      if (expectedCursor === undefined || expectedCursor !== this.erasureCursor)
        throw Error('changed');
      await this.call({ ...this.access, action: 'clear', cursor: expectedCursor });
      await this.forget();
    });
  }
}
