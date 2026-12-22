import { invoke } from '@tauri-apps/api/core';
import { buildAuthHeader, jsonify } from '@/common';

export type Engine = 'Elasticsearch' | 'OpenSearch';
export type Profile = {
  id: string;
  name: string;
  engine: Engine;
  host: string;
  port: string;
  auth: 'basic' | 'apiKey';
  pinned: boolean;
};
export type Connection = Profile & { username: string; secret: string };
export type Filter = { field: string; value: string | number | boolean | bigint };
export type Criteria = {
  index: string;
  timeField: string;
  minutes: number;
  text: string;
  filters: Filter[];
  dsl: string;
  browse?: boolean;
};
export type DocumentData = Record<string, unknown>;
export type Hit = { _index: string; _id: string; _source: DocumentData; _version?: number };
export type Bookmark = Pick<Hit, '_index' | '_id' | '_version'> & { target: string };
export const sameDocument = (a: Bookmark, b: Bookmark): boolean =>
  a.target === b.target && a._index === b._index && a._id === b._id;
export type LogPage = { hits: Hit[]; cursor?: string; total: number; partial: boolean };
export type OperationError =
  | 'invalidHost'
  | 'invalidPort'
  | 'invalidAuth'
  | 'invalidIndex'
  | 'invalidFilter'
  | 'invalidDsl'
  | 'timeout'
  | 'offline'
  | 'permission'
  | 'authentication'
  | 'certificate'
  | 'tooLarge'
  | 'failed'
  | 'expired'
  | 'changed'
  | 'cancelled';
export class SearchError extends Error {
  constructor(public readonly reason: OperationError) {
    super(reason);
  }
}
export const PAGE_SIZE = 50;
const MAX_BYTES = 2 * 1024 * 1024;
export const initialCriteria = (): Criteria => ({
  index: '',
  timeField: '@timestamp',
  minutes: 15,
  text: '',
  filters: [],
  dsl: '',
});
export const newConnection = (engine: Engine): Connection => ({
  engine,
  id: '',
  host: '',
  port: '9200',
  name: '',
  auth: 'basic',
  username: '',
  secret: '',
  pinned: false,
});

export const originFor = (host: string, port: string): string => {
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw new SearchError('invalidPort');
  const name = host
    .trim()
    .replace(/^https:\/\//i, '')
    .replace(/\/$/, '');
  if (
    !name ||
    /[\s/\\?#@%]/.test(name) ||
    (name.includes(':') && !/^\[[0-9a-f:.\d]+\]$/i.test(name))
  )
    throw new SearchError('invalidHost');
  try {
    return new URL(`https://${name}:${port}`).origin;
  } catch {
    throw new SearchError('invalidHost');
  }
};

// Only connection metadata goes into local storage. Keep secrets and search data in memory.
export const profileOf = ({ id, name, engine, host, port, auth, pinned }: Profile): Profile => ({
  id,
  name: name.trim(),
  engine,
  host: new URL(originFor(host, port)).hostname,
  port,
  auth,
  pinned,
});
export const restoreProfiles = (value: string | null): Profile[] => {
  try {
    const list: unknown = JSON.parse(value ?? '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter(
        p =>
          p &&
          typeof p.id === 'string' &&
          p.id &&
          typeof p.name === 'string' &&
          typeof p.host === 'string' &&
          typeof p.port === 'string' &&
          typeof p.pinned === 'boolean' &&
          ['Elasticsearch', 'OpenSearch'].includes(p.engine) &&
          ['apiKey', 'basic'].includes(p.auth),
      )
      .map(profileOf);
  } catch {
    return [];
  }
};

export const validField = (value: string): boolean =>
  /^[\p{L}\p{N}_@-][\p{L}\p{N}_.@-]{0,254}$/u.test(value);
const indexPath = (index: string): string => {
  if (
    !/^[\p{Ll}\p{Lo}\p{N}.][\p{Ll}\p{Lo}\p{N}._-]{0,254}$/u.test(index) ||
    index === '.' ||
    index === '..'
  )
    throw new SearchError('invalidIndex');
  return encodeURIComponent(index);
};
const oneEntry = (value: unknown): [string, unknown] => {
  if (
    !value ||
    Array.isArray(value) ||
    typeof value !== 'object' ||
    Object.keys(value).length !== 1
  )
    throw new SearchError('invalidDsl');
  return Object.entries(value)[0];
};
export const scalar = (value: unknown): value is Filter['value'] =>
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  typeof value === 'bigint' ||
  (typeof value === 'number' && Number.isFinite(value));
export const operators = ['term', 'match', 'match_phrase'];
const clause = (dsl: string): DocumentData => {
  if (dsl.length > 4096) throw new SearchError('invalidDsl');
  try {
    const entry = oneEntry(jsonify.parse(dsl));
    const [op, expr] = entry[0] === 'query' ? oneEntry(entry[1]) : entry;
    const [field, value] = oneEntry(expr);
    if (!operators.includes(op) || !validField(field) || !scalar(value))
      throw new SearchError('invalidDsl');
    return { [op]: { [field]: value } };
  } catch {
    throw new SearchError('invalidDsl');
  }
};

export const searchBody = (draft: Criteria, now: number): DocumentData => {
  indexPath(draft.index);
  if (
    !validField(draft.timeField) ||
    ![15, 60, 1440].includes(draft.minutes) ||
    draft.filters.some(f => !validField(f.field) || !scalar(f.value))
  )
    throw new SearchError('invalidFilter');
  const range = {
    range: {
      [draft.timeField]: {
        gte: new Date(now - draft.minutes * 60000).toISOString(),
        lte: new Date(now).toISOString(),
      },
    },
  };
  const filter = [
    ...(draft.browse ? [] : [range]),
    ...draft.filters.map(({ field, value }) => ({ term: { [field]: value } })),
    ...(draft.dsl.trim() ? [clause(draft.dsl)] : []),
  ];
  return {
    size: PAGE_SIZE,
    version: true,
    timeout: '15s',
    sort: draft.browse
      ? ['_doc']
      : [{ [draft.timeField]: { order: 'desc', unmapped_type: 'date' } }],
    _source: [draft.timeField, 'timestamp', 'message', 'level', 'log.level', 'severity'],
    query: {
      bool: {
        filter,
        ...(draft.text.trim() ? { must: [{ match_phrase: { message: draft.text.trim() } }] } : {}),
      },
    },
  };
};

const request = async <T>(con: Connection, path: string, body?: DocumentData): Promise<T> => {
  const origin = originFor(con.host, con.port);
  if (
    !con.secret ||
    /[\r\n]/.test(con.secret) ||
    (con.auth === 'basic' && (!con.username.trim() || con.username.includes(':')))
  )
    throw new SearchError('invalidAuth');
  const headers = buildAuthHeader(con.auth, con.username, con.secret, con.secret);
  const raw = await invoke<string>('fetch_api', {
    url: origin + '/' + path,
    sshTunnel: null,
    options: {
      method: body ? 'POST' : 'GET',
      agent: { ssl: true },
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body ? jsonify.stringify(body) : undefined,
    },
  }).catch((reason: unknown) => {
    const message = String(reason);
    if (/certificate|tls|ssl/i.test(message)) throw new SearchError('certificate');
    if (/time.?out/i.test(message)) throw new SearchError('timeout');
    throw new SearchError('offline');
  });
  if (raw.length > MAX_BYTES || new TextEncoder().encode(raw).length > MAX_BYTES)
    throw new SearchError('tooLarge');
  const { status, data } = jsonify.parse(raw);
  if (status === 401) throw new SearchError('authentication');
  if (status === 403) throw new SearchError('permission');
  if (status === 404 && path === '_search/scroll') throw new SearchError('expired');
  if (status !== 200 || !data || typeof data !== 'object' || data.error)
    throw new SearchError('failed');
  if (data.timed_out) throw new SearchError('timeout');
  if (data._shards?.failed) throw new SearchError('failed');
  return data as T;
};

export type Catalog = Record<'indices' | 'aliases' | 'streams', string[]>;
export const discover = async (con: Connection): Promise<Catalog | null> => {
  try {
    const data = await request<{
      indices: { name: string }[];
      aliases?: { name: string }[];
      data_streams?: { name: string }[];
    }>(con, '_resolve/index/*?expand_wildcards=open');
    const names = (entries: { name: string }[] = []) =>
      [...new Set(entries.map(i => i.name).filter(Boolean))].sort();
    return {
      indices: names(data.indices),
      aliases: names(data.aliases),
      streams: names(data.data_streams),
    };
  } catch (e) {
    // Searching a known index can be allowed even when listing metadata is denied.
    if (e instanceof SearchError && e.reason === 'permission') return null;
    throw e;
  }
};
type SearchResponse = {
  hits: { hits: Hit[]; total: number | { value: number; relation: string } };
  _scroll_id?: string;
};
export const search = async (
  con: Connection,
  draft: Criteria,
  cursor?: string,
): Promise<LogPage> => {
  const data = cursor
    ? await request<SearchResponse>(con, '_search/scroll', { scroll: '2m', scroll_id: cursor })
    : await request<SearchResponse>(
        con,
        indexPath(draft.index) + '/_search?scroll=2m',
        searchBody(draft, Date.now()),
      );
  const { hits, total } = data.hits;
  if (
    !Array.isArray(hits) ||
    hits.length > PAGE_SIZE ||
    hits.some(h => !h._id || !h._index || !h._source)
  )
    throw new SearchError('failed');
  return {
    hits,
    cursor: data._scroll_id,
    total: typeof total === 'number' ? total : total.value,
    partial: typeof total !== 'number' && total.relation !== 'eq',
  };
};
export const readDocument = async (con: Connection, hit: Bookmark): Promise<DocumentData> => {
  // Retain the requested alias or data stream and disambiguate duplicate IDs across indices.
  const data = await request<SearchResponse>(con, indexPath(hit.target) + '/_search', {
    size: 1,
    version: true,
    query: { bool: { filter: [{ ids: { values: [hit._id] } }, { term: { _index: hit._index } }] } },
  });
  const current = data.hits.hits[0];
  if (
    !current?._source ||
    current._id !== hit._id ||
    current._index !== hit._index ||
    current._version !== hit._version
  )
    throw new SearchError('changed');
  return current._source;
};
export const displayValue = (value: unknown): string =>
  typeof value === 'string' ? value : jsonify.stringify(value, null, 2);
export const fieldValue = (source: DocumentData, field: string): unknown => {
  if (Object.hasOwnProperty.call(source, field)) return source[field];
  return field
    .split('.')
    .reduce<unknown>(
      (v, key) =>
        v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, key)
          ? (v as DocumentData)[key]
          : undefined,
      source,
    );
};
