import type { Change, Revision } from './cache';
import type { Entry } from './engine';
import { checksum, openKey, vault } from './crypto';
import { readSyncedRecord } from './records';

type FileData = { version: 1; owner: string; space: string; records: Revision[]; drafts: Change[] };
export const pack = async (data: FileData, cipher: ReturnType<typeof vault>) => {
  const payload = JSON.stringify(data);
  return JSON.stringify({
    payload,
    check: await cipher.seal(['archive', await checksum(payload)]),
  });
};
export const unpack = async (
  text: string,
  code: string,
): Promise<{ owner: string; items: Entry[]; older: Entry[] }> => {
  if (text.length > 128 * 1024 * 1024) throw Error('large');
  const { payload, check } = JSON.parse(text);
  const { version, owner, space, records, drafts } = JSON.parse(payload) as FileData;
  if (
    version !== 1 ||
    typeof owner !== 'string' ||
    typeof space !== 'string' ||
    !Array.isArray(records) ||
    !Array.isArray(drafts)
  ) {
    throw Error('invalid');
  }
  const cipher = vault(await openKey(code), owner, space);
  const seal = await cipher.open(check);
  if (!Array.isArray(seal) || seal[0] !== 'archive' || seal[1] !== (await checksum(payload)))
    throw Error('invalid');
  const latest = new Map<string, Entry>();
  const older: Entry[] = [];
  for (const row of [...records, ...drafts]) {
    const raw = (await cipher.open(row.box, row)) as { schema: number; item: unknown };
    const item = raw.schema === 1 && !row.deleted ? readSyncedRecord(raw.item) : null;
    if (item && (item.kind === 'history') !== !!row.temporary) throw Error('invalid');
    const entry = {
      item,
      id: row.objectId,
      version: 'cursor' in row ? Number(row.cursor) : row.baseVersion,
      time: 'createdAt' in row ? String(row.createdAt) : '',
      operation: row.operationId,
      deleted: row.deleted,
    };
    const previous = latest.get(row.objectId);
    const stale =
      'cursor' in row
        ? previous && previous.version >= entry.version
        : (previous?.version ?? 0) !== row.baseVersion || previous?.deleted;
    if (stale || (!item && !row.deleted && !('cursor' in row))) {
      if (entry.item) older.push(entry);
      continue;
    }
    if (previous?.item) older.push(previous);
    latest.set(entry.id, entry);
  }
  return {
    owner,
    items: [...latest.values()].filter(e => !!e.item),
    older,
  };
};

// A connection omitted from a snapshot cannot be restored. Keep linked queries available without attaching them to a different connection.
export const restorable = (items: Entry[]) => {
  const connections = new Set(
    items.filter(row => row.item?.kind === 'connection').map(row => row.id),
  );
  return items
    .filter(row => row.item)
    .map(row => {
      const item = row.item;
      if (
        item &&
        item.kind !== 'connection' &&
        item.connectionId &&
        !connections.has(item.connectionId)
      ) {
        return {
          ...row,
          item: { ...item, connectionId: undefined },
        };
      }
      return row;
    });
};

export const selectCopies = (items: Entry[], existing: Entry[]) => {
  const ids = new Map(items.map(e => [e.id, crypto.randomUUID()]));
  if (ids.size !== items.length) throw Error('invalid');
  const connections = items.filter(e => e.item?.kind === 'connection');
  const available = new Set(connections.map(e => e.id));
  const names = new Set(existing.map(e => e.item?.name));
  return [...connections, ...items.filter(e => e.item?.kind !== 'connection')].map(
    ({ item, id }) => {
      if (!item) throw Error('unknown');
      let name = item.name;
      let n = 1;
      while (names.has(name)) name = `${item.name.slice(0, 145)} (${++n})`;
      names.add(name);
      if (item.kind === 'connection') {
        return {
          item: { ...item, name },
          objectId: ids.get(id)!,
        };
      }
      const connectionId = item.connectionId ? ids.get(item.connectionId) : undefined;
      if (item.connectionId && !available.has(item.connectionId)) throw Error('dependency');
      return {
        item: { ...item, name, connectionId },
        objectId: ids.get(id)!,
      };
    },
  );
};
