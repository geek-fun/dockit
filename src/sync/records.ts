export type Endpoint =
  | {
      engine: 'MongoDB';
      host: string;
      port: number;
      auth: 'scram' | 'none';
      tls: boolean;
      database: string;
    }
  | { engine: 'DynamoDB'; host: string; port: number; auth: 'accessKey'; region: string }
  | {
      engine: 'Elasticsearch' | 'OpenSearch' | 'Easysearch';
      host: string;
      port: number;
      auth: 'basic' | 'apiKey';
    };
export type WorkspaceRecord =
  | ({ kind: 'connection'; name: string; group: string } & Endpoint)
  | {
      kind: 'query' | 'favorite' | 'filter' | 'snippet' | 'history';
      name: string;
      text: string;
      index: string;
      connectionId?: string;
    };

const safe = (value: unknown, limit: number): string => {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    value.includes(String.fromCharCode(0)) ||
    /(?:password|passwd|api[-_ ]?key|secret|token|authorization|cookie|private[-_ ]?key)["']?\s*[:=]|\b(?:basic|bearer)\s+\S+|-----BEGIN [^-]*PRIVATE KEY|[\w+.-]+:\/\/[^\s/]*@|\bAKIA[A-Z0-9]{16}\b/i.test(
      value,
    )
  )
    throw Error('unsafe');
  return value;
};

// Never serialize a connection, an editor panel or a query result.
export const portable = (item: WorkspaceRecord): WorkspaceRecord => {
  const name = safe(item.name, 160).trim();
  if (!name) throw Error('unsafe');
  if (
    ['query', 'favorite', 'filter', 'snippet', 'history'].includes(item.kind) &&
    item.kind !== 'connection'
  ) {
    const text = safe(item.text, 60000);
    const index = safe(item.index, 256);
    if (!text.trim() || /[\r\n/?#]/.test(index)) throw Error('unsafe');
    if (
      item.connectionId !== undefined &&
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(item.connectionId)
    )
      throw Error('unsafe');
    if (item.kind === 'favorite' && (!index || !/^[a-z0-9_.-]+$/.test(index)))
      throw Error('unsafe');
    return {
      kind: item.kind,
      name,
      text,
      index,
      ...(item.connectionId ? { connectionId: item.connectionId } : {}),
    };
  }
  if (item.kind !== 'connection') throw Error('unsupported');
  const { engine, auth, port } = item;
  const group = safe(item.group, 100).trim();
  if (item.engine === 'MongoDB') {
    if (
      !/^[a-zA-Z0-9_.:-]+$/.test(safe(item.host, 300)) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      typeof item.tls !== 'boolean' ||
      !['scram', 'none'].includes(item.auth)
    )
      throw Error('unsafe');
    return {
      kind: 'connection',
      engine: item.engine,
      name,
      group,
      host: item.host,
      port,
      auth: item.auth,
      tls: item.tls,
      database: safe(item.database, 128),
    };
  }
  if (item.engine === 'DynamoDB') {
    if (!/^[a-z0-9-]{1,50}$/.test(safe(item.region, 50)) || item.auth !== 'accessKey')
      throw Error('unsafe');
    if (
      item.host &&
      (!/^https?:\/\/(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])$/i.test(safe(item.host, 300)) ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535)
    )
      throw Error('unsafe');
    return {
      kind: 'connection',
      engine: item.engine,
      name,
      group,
      host: item.host || '',
      port: item.host ? port : 443,
      auth: item.auth,
      region: item.region,
    };
  }
  if (
    !['Elasticsearch', 'OpenSearch', 'Easysearch'].includes(engine) ||
    !['basic', 'apiKey'].includes(auth) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw Error('unsafe');
  const host = safe(item.host, 300).trim().replace(/\/$/, '');
  if (!/^https?:\/\/(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])$/i.test(host)) throw Error('unsafe');
  const url = new URL(host);
  return {
    kind: 'connection',
    name,
    host: url.origin,
    port,
    auth: item.auth,
    engine: item.engine,
    group,
  };
};

export const readRecord = (value: unknown): WorkspaceRecord | null => {
  if (!value || typeof value !== 'object') return null;
  const data = value as WorkspaceRecord;
  if (!['connection', 'query', 'favorite', 'filter', 'snippet', 'history'].includes(data.kind))
    return null;
  const item = portable(data);
  // Newer clients may supply fields this version cannot round-trip.
  return Object.keys(data).every(field => Object.hasOwnProperty.call(item, field)) ? item : null;
};
