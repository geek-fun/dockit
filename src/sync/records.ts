// Keep the portable format independent of local profile and credential types.
type Safety = {
  environment?: 'development' | 'test' | 'staging' | 'production';
  readOnly?: boolean;
  protectedMode?: boolean;
};
const awsMethods = ['accessKey', 'profile', 'sso', 'assumeRole'] as const;
type AuthMethod = (typeof awsMethods)[number];

export const portableSafety = (item: Safety): Safety => {
  const { environment, readOnly, protectedMode } = item;
  if (
    (environment !== undefined &&
      !['development', 'test', 'staging', 'production'].includes(environment)) ||
    (readOnly !== undefined && typeof readOnly !== 'boolean') ||
    (protectedMode !== undefined && typeof protectedMode !== 'boolean')
  )
    throw Error('unsafe');
  return {
    ...(environment !== undefined ? { environment } : {}),
    ...(readOnly !== undefined ? { readOnly } : {}),
    ...(protectedMode !== undefined ? { protectedMode } : {}),
  };
};

const validRegion = (value: string) => /^[a-z0-9-]{1,50}$/.test(safe(value, 50));

export type Endpoint =
  | {
      engine: 'MongoDB';
      host: string;
      port: number;
      auth: 'scram' | 'none';
      tls: boolean;
      database: string;
    }
  | { engine: 'DynamoDB'; host: string; port: number; auth: AuthMethod; region: string }
  | {
      engine: 'OpenSearch';
      host: string;
      port: number;
      auth: 'aws';
      method: AuthMethod;
      region: string;
      awsService: 'es' | 'aoss';
    }
  | {
      engine: 'Elasticsearch' | 'OpenSearch' | 'Easysearch';
      host: string;
      port: number;
      auth: 'basic' | 'apiKey';
    };
export type WorkspaceRecord =
  | ({ kind: 'connection'; name: string; group: string } & Endpoint & Safety)
  | {
      kind: 'query' | 'favorite' | 'filter' | 'snippet' | 'history';
      name: string;
      text: string;
      index: string;
      connectionId?: string;
    };

const basicCredential = (value: string): boolean => {
  for (const [, token] of value.matchAll(/\bbasic\s+([a-z0-9+/]+={0,2})/gi)) {
    try {
      if (atob(token).includes(':')) return true;
    } catch {
      // A display label can contain ordinary words after "Basic".
    }
  }
  return false;
};

const safe = (value: unknown, limit: number, label = false): string => {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    value.includes(String.fromCharCode(0)) ||
    (label ? basicCredential(value) : /\bbasic\s+\S+/i.test(value)) ||
    /(?:password|passwd|api[-_ ]?key|secret|token|authorization|cookie|private[-_ ]?key)["']?\s*[:=]|\bbearer\s+\S+|-----BEGIN [^-]*PRIVATE KEY|[\w+.-]+:\/\/[^\s/]*@|\bAKIA[A-Z0-9]{16}\b/i.test(
      value,
    )
  )
    throw Error('unsafe');
  return value;
};

// Never serialize a connection, an editor panel or a query result.
export const portable = (item: WorkspaceRecord): WorkspaceRecord => {
  const name = safe(item.name, 160, true).trim();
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
  const safety = portableSafety(item);
  const group = safe(item.group, 100, true).trim();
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
      ...safety,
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
    if (!validRegion(item.region) || !awsMethods.includes(item.auth)) throw Error('unsafe');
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
      ...safety,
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
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw Error('unsafe');
  const host = safe(item.host, 300).trim().replace(/\/$/, '');
  if (!/^https?:\/\/(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])$/i.test(host)) throw Error('unsafe');
  const url = new URL(host);
  const base = { kind: 'connection', ...safety, name, host: url.origin, port, group } as const;
  if (item.auth === 'aws') {
    if (
      engine !== 'OpenSearch' ||
      url.protocol !== 'https:' ||
      !validRegion(item.region) ||
      !awsMethods.includes(item.method) ||
      !['es', 'aoss'].includes(item.awsService)
    )
      throw Error('unsafe');
    return {
      ...base,
      engine: 'OpenSearch',
      auth: 'aws',
      method: item.method,
      region: item.region,
      awsService: item.awsService,
    };
  }
  if (!['basic', 'apiKey'].includes(auth)) throw Error('unsafe');
  return { ...base, auth: item.auth, engine: item.engine };
};

export const readRecord = (value: unknown): WorkspaceRecord | null => {
  if (!value || typeof value !== 'object') return null;
  const data = value as WorkspaceRecord;
  if (!['connection', 'query', 'favorite', 'filter', 'snippet', 'history'].includes(data.kind))
    return null;
  // Readers keep newer enum variants opaque. Never coerce them into a known connection.
  if (data.kind === 'connection') {
    const future = (field: unknown, known: readonly string[]) =>
      typeof field === 'string' &&
      /^[a-z][a-z0-9_.-]{0,63}$/i.test(field) &&
      !known.includes(field);
    if (
      future(data.engine, ['MongoDB', 'DynamoDB', 'Elasticsearch', 'OpenSearch', 'Easysearch']) ||
      future(data.environment, ['development', 'test', 'staging', 'production']) ||
      (data.engine === 'MongoDB' && future(data.auth, ['none', 'scram'])) ||
      (data.engine === 'DynamoDB' && future(data.auth, awsMethods)) ||
      (data.engine === 'OpenSearch' &&
        (future(data.auth, ['basic', 'apiKey', 'aws']) ||
          (data.auth === 'aws' &&
            (future(data.method, awsMethods) || future(data.awsService, ['es', 'aoss']))))) ||
      ((data.engine === 'Elasticsearch' || data.engine === 'Easysearch') &&
        future(data.auth, ['basic', 'apiKey', 'aws']))
    )
      return null;
  }
  const item = portable(data);
  // Newer clients may supply fields this version cannot round-trip.
  return Object.keys(data).every(field => Object.hasOwnProperty.call(item, field)) ? item : null;
};

// Keep unsupported content opaque without relaxing validation on writes or imports.
export const readSyncedRecord = (value: unknown): WorkspaceRecord | null => {
  try {
    return readRecord(value);
  } catch (error) {
    if (error instanceof Error && error.message === 'unsafe') return null;
    throw error;
  }
};
