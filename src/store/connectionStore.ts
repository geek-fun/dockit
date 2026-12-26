import { awsIdentityKey } from '../datasources/aws';
import type { AiPermissions } from '@/common';
import { getAiPolicy, saveAiPermissions } from '@/common';
import { cloneDeep, isEqual, pick } from 'lodash';
import { defineStore } from 'pinia';
import { createTaskQueue } from './persistence';
import { buildURL, CustomError, pureObject, CONNECTION_SCHEMA_VERSION } from '../common';
import { lang } from '../lang';
import { SearchAction, transformToCurl, configureDynamicOptions } from '../common/monaco';
import {
  type AwsAuth,
  AttributeDefinition,
  DynamoAttributeItem,
  dynamoApi,
  DynamoIndex,
  KeySchema,
  loadHttpClient,
  QueryParams,
  storeApi,
} from '../datasources';
import { DynamoIndexOrTableOption, useTabStore } from './tabStore.ts';

export enum DatabaseType {
  ELASTICSEARCH = 'ELASTICSEARCH',
  OPENSEARCH = 'OPENSEARCH',
  EASYSEARCH = 'EASYSEARCH',
  DYNAMODB = 'DYNAMODB',
  MONGODB = 'MONGODB',
}

// ── SSH Tunnel Types ──

export type SshAuthMethod = 'password' | 'key' | 'agent' | 'none' | '';

export type SshTunnelConfig = {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  password: string;
  keyPath: string;
  keyPassphrase: string;
  useSshAgent: boolean;
  sshAgentSockPath: string;
  connectTimeoutSecs: number;
  keepaliveIntervalSecs: number;
  verifyHostKey?: boolean;
  exposeLan: boolean;
  useSystemProxy?: boolean;
};

export type SshConnectionConfig = {
  enabled: boolean;
  profileIds?: string[];
  inline?: SshTunnelConfig;
  useSystemProxy?: boolean;
};

export type SshProfile = {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  password: string;
  keyPath: string;
  keyPassphrase: string;
  useSshAgent: boolean;
  sshAgentSockPath: string;
  connectTimeoutSecs: number;
  keepaliveIntervalSecs: number;
  verifyHostKey?: boolean;
  exposeLan: boolean;
};

export type SshConfigHostEntry = {
  host: string;
  hostName?: string;
  port?: number;
  user?: string;
  identityFile?: string;
};

export type TransportLayerConfig = { type: 'ssh' } & SshTunnelConfig;

type ElasticSearchIndex = {
  alias?: boolean;
  health: string;
  status: string;
  index: string;
  uuid: string;
  docs: {
    count: number;
    deleted: number;
  };
  mapping: { [key: string]: unknown };
  store: {
    size: string;
  };
  pri: {
    store: {
      size: string;
    };
  };
};

/**
 * Extract field names from an Elasticsearch index mapping response.
 * The mapping response format is:
 *   { "index_name": { "mappings": { "properties": { "field1": {...}, ... } } } }
 */
export const extractFieldsFromMapping = (
  mapping: Record<string, unknown> | undefined,
): string[] => {
  if (!mapping) return [];
  const firstIndex = Object.values(mapping)[0] as Record<string, unknown> | undefined;
  const mappings = firstIndex?.mappings as Record<string, unknown> | undefined;
  const properties = mappings?.properties as Record<string, unknown> | undefined;
  return properties ? Object.keys(properties) : [];
};

export type DynamoTableFilter =
  | { kind: 'all' }
  | {
      kind: 'explicit';
      tableNames: string[];
      manual?: Array<{ table: string; pk: string; pkType: string; sk: string; skType: string }>;
    }
  | { kind: 'exclude'; tableNames: string[] }
  | { kind: 'regex'; pattern: string };

export type DynamoTableKey = {
  name: string;
  type: string;
  valueType: string;
};

export type DynamoTableSummary = {
  name: string;
  status?: string;
  itemCount?: number;
  sizeBytes?: number;
  billingMode?: string;
  partitionKey?: DynamoTableKey;
  sortKey?: DynamoTableKey;
  keySchema?: Array<KeySchema>;
  attributeDefinitions?: Array<AttributeDefinition>;
  indices?: Array<DynamoIndex>;
  creationDateTime?: string;
};

const scopedTable = (connection: DynamoDBConnection, name: string): DynamoTableSummary => {
  const filter = connection.tableFilter;
  const keys = filter?.kind === 'explicit' && filter.manual?.find(k => k.table === name);
  if (!keys || !keys.pk) return { name };
  const partitionKey = { name: keys.pk, type: 'HASH', valueType: keys.pkType };
  const sortKey = keys.sk ? { name: keys.sk, type: 'RANGE', valueType: keys.skType } : undefined;
  return {
    name,
    partitionKey,
    sortKey,
    keySchema: [partitionKey, ...(sortKey ? [sortKey] : [])].map(k => ({
      attributeName: k.name,
      keyType: k.type,
    })),
  };
};

export const findTable = (
  connection: DynamoDBConnection,
  tableName: string,
): DynamoTableSummary | undefined =>
  (connection.tables ?? []).find(({ name }) => name === tableName);

export const upsertTable = (
  tables: ReadonlyArray<DynamoTableSummary>,
  next: DynamoTableSummary,
): Array<DynamoTableSummary> => {
  const exists = tables.some(({ name }) => name === next.name);
  return exists
    ? tables.map(t => (t.name === next.name ? { ...t, ...next } : t))
    : [...tables, next];
};

export const applyTableFilter = (
  allTables: string[],
  filter: DynamoTableFilter | undefined,
): string[] => {
  if (!filter || filter.kind === 'all') return [...allTables];
  if (filter.kind === 'explicit') {
    const allowed = new Set(filter.tableNames);
    return allTables.filter(name => allowed.has(name));
  }
  if (filter.kind === 'exclude') {
    const blocked = new Set(filter.tableNames);
    return allTables.filter(name => !blocked.has(name));
  }
  if (filter.kind === 'regex') {
    try {
      const re = new RegExp(filter.pattern);
      return allTables.filter(name => re.test(name));
    } catch {
      return [];
    }
  }
  return [...allTables];
};

export type DynamoDBAuth = AwsAuth;

export type ConnectionSafety = {
  readOnly?: boolean;
  protectedMode?: boolean;
  environment?: 'development' | 'test' | 'staging' | 'production';
  environmentLabel?: string;
  revision?: string;
  discoveryWarnings?: string[];
};

export type DynamoDBConnection = ConnectionSafety & {
  id?: number | string;
  name: string;
  type: DatabaseType.DYNAMODB;
  region: string;
  endpointUrl?: string;
  auth: DynamoDBAuth;

  tableFilter?: DynamoTableFilter;
  tables?: Array<DynamoTableSummary>;
  favoriteTables?: Array<string>;
  sshTunnel?: SshConnectionConfig;
  aiPermissions?: AiPermissions;
  prompt?: string;
};

// Shared base for HTTP-API-compatible search engines
export type SearchConnectionBase = ConnectionSafety & {
  id?: number;
  name: string;
  indices: Array<ElasticSearchIndex>;
  host: string;
  port: number;
  authType?: 'basic' | 'apiKey' | 'aws';
  auth?: AwsAuth;
  region?: string;
  awsService?: 'es' | 'aoss';
  collectionName?: string;
  collectionId?: string;
  targetIndex?: string;
  username?: string;
  sslCertVerification: boolean;
  password?: string;
  apiKey?: string;
  queryParameters?: string;
  activeIndex: ElasticSearchIndex | undefined;
  version: string;
  sshTunnel?: SshConnectionConfig;
  aiPermissions?: AiPermissions;
  prompt?: string;
  clusterName: string;
  clusterUuid: string;
};

export type ElasticsearchConnection = SearchConnectionBase & {
  type: DatabaseType.ELASTICSEARCH;
};

export type OpenSearchConnection = SearchConnectionBase & {
  type: DatabaseType.OPENSEARCH;
};

export type EasySearchConnection = SearchConnectionBase & {
  type: DatabaseType.EASYSEARCH;
};

export type SearchConnection =
  ElasticsearchConnection | OpenSearchConnection | EasySearchConnection;

type ElasticsearchClusterInfo = {
  cluster_name: string;
  cluster_uuid: string;
  name: string;
  tagline: string;
  version: {
    build_date: string;
    build_flavor: string;
    build_hash: string;
    build_snapshot: boolean;
    build_type: string;
    distribution?: string;
    lucene_version: string;
    minimum_index_compatibility_version: string;
    minimum_wire_compatibility_version: string;
    number: string;
  };
};

export type MongoDBAuth =
  | { kind: 'none' }
  | {
      kind: 'scram';
      username: string;
      password: string;
      authSource?: string;
      authMechanism?: string;
    }
  | { kind: 'uri'; uri: string };

export type MongoDBConnection = ConnectionSafety & {
  id?: number | string;
  name: string;
  type: DatabaseType.MONGODB;
  host: string;
  port: number;
  auth: MongoDBAuth;
  database?: string;
  tls?: boolean;
  activeDatabase?: string;
  databases?: Array<{ name: string; size_on_disk?: number; empty?: boolean }>;
  collections?: MongoDBCollection[];
  favoriteCollections?: Array<{ database: string; collection: string }>;
  sshTunnel?: SshConnectionConfig;
  aiPermissions?: AiPermissions;
  prompt?: string;
};

export type MongoDBCollection = {
  name: string;
  collection_type?: string;
  document_count?: number;
  storage_size?: number;
  index_count?: number;
  avg_document_size?: number;
};

export type Connection =
  | ElasticsearchConnection
  | OpenSearchConnection
  | EasySearchConnection
  | DynamoDBConnection
  | MongoDBConnection;

export const connectionAuth = (connection: Connection) =>
  connection.type === DatabaseType.DYNAMODB ||
  (connection.type === DatabaseType.OPENSEARCH && connection.authType === 'aws')
    ? connection.auth
    : undefined;

export type AwsUpdate = { id: string; role: string } | { expirationTimestamp?: number };
export const updateAwsConnection = (
  connection: Connection,
  key: string,
  update: AwsUpdate,
): Connection => {
  const auth = connectionAuth(connection);
  if (!auth || awsIdentityKey(auth) !== key || ('id' in update && auth.principalId))
    return connection;
  const fields = 'id' in update ? { principalId: update.id, principalRole: update.role } : update;
  return { ...connection, auth: { ...auth, ...fields } } as Connection;
};

const normalizeAwsExpiry = (connection: Connection) => {
  const auth = connectionAuth(connection);
  if (
    auth?.kind !== 'sso' ||
    !auth.expirationTimestamp ||
    auth.expirationTimestamp < 100_000_000_000
  )
    return {};
  return { auth: { ...auth, expirationTimestamp: Math.floor(auth.expirationTimestamp / 1000) } };
};

const connectionTarget = (c: Connection) =>
  pick(c, [
    'type',
    'host',
    'port',
    'endpointUrl',
    'authType',
    'username',
    'password',
    'apiKey',
    'region',
    'awsService',
    'collectionId',
    'collectionName',
    'targetIndex',
    'tableFilter',
    'sshTunnel',
    'sslCertVerification',
    'uri',
    'url',
    'environment',
    'environmentLabel',
    'readOnly',
    'protectedMode',
    'auth',
  ]);

const secureConnection = async (connection: Connection, verify = false): Promise<Connection> => {
  const auth = connectionAuth(connection);
  if (
    !auth ||
    (connection.type === DatabaseType.DYNAMODB &&
      connection.endpointUrl &&
      auth.accessKeyId === 'dummy' &&
      auth.secretAccessKey === 'dummy' &&
      !auth.sessionToken)
  )
    return connection;
  const { protectAwsAuth, awsApi } = await import('../datasources/aws');
  const cloud =
    connection.type === DatabaseType.OPENSEARCH ||
    (connection.type === DatabaseType.DYNAMODB && !connection.endpointUrl);
  const caller =
    verify && cloud && 'region' in connection
      ? await awsApi.verify(auth, connection.region ?? '')
      : undefined;
  const saved = await protectAwsAuth(auth);
  return {
    ...connection,
    auth: caller ? { ...saved, principalId: caller.id, principalRole: caller.role } : saved,
  } as Connection;
};

const retireIdentity = async (previous: Connection | undefined, remaining: Connection[]) => {
  const id = previous && connectionAuth(previous)?.identityId;
  if (!id || remaining.some(c => connectionAuth(c)?.identityId === id)) return;
  const { forgetAwsAuth } = await import('../datasources');
  await forgetAwsAuth(id);
};

export const isSearchConnection = (
  connection: Connection | undefined | null,
): connection is SearchConnection =>
  connection != null &&
  (connection.type === DatabaseType.ELASTICSEARCH ||
    connection.type === DatabaseType.OPENSEARCH ||
    connection.type === DatabaseType.EASYSEARCH);

export const isOpenSearchConnection = (
  connection: Connection | undefined | null,
): connection is OpenSearchConnection =>
  connection != null && connection.type === DatabaseType.OPENSEARCH;

const globalPathActions = [
  '_cluster',
  '_cat',
  '_nodes',
  '_template',
  '_ilm',
  '_reindex',
  '_ingest',
  '_snapshot',
  '_tasks',
  '_analyze',
  '_aliases',
  '_query',
  '_sql',
  '_plugins',
];

export const resolveSearchIndex = (
  index: string | undefined,
  path: string | undefined,
  connection: SearchConnection,
): string | undefined => {
  if (index) return index;
  if (globalPathActions.includes(path?.split('/')[0] ?? '')) return undefined;
  return connection.activeIndex?.index;
};

const buildPath = (
  index: string | undefined,
  path: string | undefined,
  connection: SearchConnection,
) => {
  const target = resolveSearchIndex(index, path, connection);
  return target ? `/${target}/${path}` : `/${path}`;
};

const getIndexInfo = (keySchema: KeySchema[]) => {
  const partitionKey = keySchema.find(({ keyType }) => keyType.toUpperCase() === 'HASH');
  const sortKey = keySchema.find(({ keyType }) => keyType.toUpperCase() === 'RANGE');

  return {
    partitionKeyName: partitionKey?.attributeName || '',
    sortKeyName: sortKey?.attributeName || undefined,
  };
};

type V1DynamoDBConnection = DynamoDBConnection & {
  accessKeyId: string;
  secretAccessKey: string;
  tableName?: string;
  keySchema?: Array<KeySchema>;
  partitionKey?: { name: string; type: string; valueType: string };
  sortKey?: { name: string; type: string; valueType: string };
  attributeDefinitions?: Array<AttributeDefinition>;
  indices?: Array<DynamoIndex>;
};

const credentialSignature = (con: V1DynamoDBConnection): string =>
  `${con.region}|${con.accessKeyId}|${con.endpointUrl ?? ''}`;

export const migrateDynamoConnectionsV1ToV2 = (
  raw: Connection[],
): { migrated: Connection[]; consolidatedCount: number; originalCount: number } => {
  const dynamo = raw.filter((c): c is V1DynamoDBConnection => c.type === DatabaseType.DYNAMODB);
  const others = raw.filter(c => c.type !== DatabaseType.DYNAMODB);

  if (dynamo.length === 0) {
    return { migrated: raw, consolidatedCount: 0, originalCount: 0 };
  }

  const v1Connections = dynamo.filter(
    c => !('auth' in c && c.auth != null && typeof c.auth === 'object' && 'kind' in c.auth),
  );
  const v2Connections = dynamo.filter(
    c => 'auth' in c && c.auth != null && typeof c.auth === 'object' && 'kind' in c.auth,
  );

  if (v1Connections.length === 0) {
    return { migrated: raw, consolidatedCount: 0, originalCount: 0 };
  }

  const groups = v1Connections.reduce<Map<string, V1DynamoDBConnection[]>>((acc, con) => {
    const sig = credentialSignature(con);
    const list = acc.get(sig) ?? [];
    list.push(con);
    acc.set(sig, list);
    return acc;
  }, new Map());

  const consolidated: DynamoDBConnection[] = Array.from(groups.values()).map(group => {
    const head = group[0];
    const tableNames = group.filter(c => c.tableName).map(c => c.tableName as string);
    const dedupedTableNames = [...new Set(tableNames)];
    const tables: DynamoTableSummary[] = dedupedTableNames.map(name => {
      const v1Con = group.find(c => c.tableName === name);
      return {
        name,
        keySchema: v1Con?.keySchema,
        attributeDefinitions: v1Con?.attributeDefinitions,
        partitionKey: v1Con?.partitionKey,
        sortKey: v1Con?.sortKey,
        indices: v1Con?.indices,
      };
    });
    return {
      id: head.id,
      name: head.name,
      type: DatabaseType.DYNAMODB,
      region: head.region,
      endpointUrl: head.endpointUrl,
      auth: {
        kind: 'accessKey' as const,
        accessKeyId: head.accessKeyId ?? '',
        secretAccessKey: head.secretAccessKey ?? '',
      },
      tableFilter:
        dedupedTableNames.length > 0
          ? { kind: 'explicit', tableNames: dedupedTableNames }
          : { kind: 'all' },
      tables,
    };
  });

  return {
    migrated: [...others, ...v2Connections, ...consolidated],
    consolidatedCount: consolidated.length,
    originalCount: v1Connections.length,
  };
};

type V2DynamoDBConnection = DynamoDBConnection & {
  accessKeyId?: string;
  secretAccessKey?: string;
};

export const migrateDynamoConnectionsV2ToV3 = (raw: Connection[]): Connection[] =>
  raw.map(con => {
    if (con.type !== DatabaseType.DYNAMODB) return con;

    const v2 = con as unknown as V2DynamoDBConnection;

    const hasAuthField =
      v2.auth != null && typeof (v2.auth as Record<string, unknown>).kind === 'string';
    if (hasAuthField) return con;

    const accessKeyId = v2.accessKeyId ?? '';
    const secretAccessKey = v2.secretAccessKey ?? '';

    const { accessKeyId: _, secretAccessKey: __, ...rest } = v2 as V2DynamoDBConnection;

    return {
      ...rest,
      auth: { kind: 'accessKey' as const, accessKeyId, secretAccessKey },
    } as DynamoDBConnection;
  });

type V4ElasticsearchConnection = ElasticsearchConnection & {
  isOpenSearch?: boolean;
};

const migrateSearchConnectionsV4ToV5 = (raw: Connection[]): Connection[] =>
  raw.map(con => {
    if (con.type !== DatabaseType.ELASTICSEARCH) return con;

    const v4 = con as unknown as V4ElasticsearchConnection;
    const { isOpenSearch, ...rest } = v4;

    if (isOpenSearch) {
      return {
        ...rest,
        type: DatabaseType.OPENSEARCH,
      } as OpenSearchConnection;
    }

    return rest as ElasticsearchConnection;
  });

export const migrateConnections = (
  connections: Connection[],
  fromVersion: number,
): {
  migrated: Connection[];
  consolidatedCount: number;
  originalCount: number;
} => {
  let migrated = connections;
  let consolidatedCount = 0;
  let originalCount = 0;

  if (fromVersion < 2) {
    const result = migrateDynamoConnectionsV1ToV2(migrated);
    migrated = result.migrated;
    consolidatedCount = result.consolidatedCount;
    originalCount = result.originalCount;
  }

  if (fromVersion < 3) {
    migrated = migrateDynamoConnectionsV2ToV3(migrated);
  }

  // V3→V4: no migration needed - new auth variants added, existing connections remain valid

  if (fromVersion < 5) {
    migrated = migrateSearchConnectionsV4ToV5(migrated);
  }

  if (fromVersion < 6) {
    migrated = migrateConnectionsV5ToV6(migrated);
  }

  if (fromVersion < 7) {
    migrated = migrateConnectionsV6ToV7(migrated);
  }

  return { migrated, consolidatedCount, originalCount };
};

const migrateConnectionsV5ToV6 = (raw: Connection[]): Connection[] =>
  raw.map(con => (con.sshTunnel !== undefined ? con : { ...con, sshTunnel: { enabled: false } }));

// V6→V7: connection-level `systemProxy` (a stored URL) became the
// `useSystemProxy` choice — the URL is no longer persisted; it is resolved
// from the OS at connect time. A previously stored non-empty value keeps the
// tunnel using the system proxy.
const migrateConnectionsV6ToV7 = (raw: Connection[]): Connection[] =>
  raw.map(con => {
    const sshTunnel = con.sshTunnel as (SshConnectionConfig & { systemProxy?: string }) | undefined;
    if (!sshTunnel || !sshTunnel.systemProxy) return con;
    const { systemProxy: _dropped, ...rest } = sshTunnel;
    return {
      ...con,
      sshTunnel: {
        ...rest,
        useSystemProxy: true,
      },
    } as Connection;
  });

export const buildTransportLayers = (
  sshTunnel: SshConnectionConfig | undefined,
): TransportLayerConfig[] => {
  if (!sshTunnel?.enabled) return [];
  if (!sshTunnel.profileIds?.length && !sshTunnel.inline) return [];

  const config: SshTunnelConfig = sshTunnel.inline ?? {
    enabled: true,
    host: '',
    port: 22,
    username: '',
    authMethod: '',
    password: '',
    keyPath: '',
    keyPassphrase: '',
    useSshAgent: false,
    sshAgentSockPath: '',
    connectTimeoutSecs: 10,
    keepaliveIntervalSecs: 30,
    exposeLan: false,
  };

  return [{ type: 'ssh', ...config, useSystemProxy: sshTunnel.useSystemProxy ?? false }];
};

export const optionalMetadataDenied = (error: unknown): boolean =>
  error instanceof CustomError &&
  [403, 404, 405].includes(error.status) &&
  !/signature|expired|invalidclienttoken|invalid security token/i.test(
    error.details || error.message,
  );

export const discoverAwsIndices = async (connection: SearchConnection, probe = false) => {
  const client = loadHttpClient(connection);
  const target = connection.targetIndex;
  if (target) {
    if (probe) await client.get('/' + encodeURIComponent(target) + '/_search', 'size=0');
    return {
      indices: [{ index: target }] as ElasticSearchIndex[],
      discoveryWarnings: [] as string[],
    };
  }
  const results = await Promise.allSettled(
    ['indices', 'aliases'].map(path =>
      client.get<Record<string, string>[]>('/_cat/' + path, 'format=json'),
    ),
  );
  const warnings: string[] = [];
  const unique = new Map<string, ElasticSearchIndex>();
  for (const [i, result] of results.entries()) {
    if (result.status === 'rejected') {
      if (!optionalMetadataDenied(result.reason)) throw result.reason;
      warnings.push(
        (i ? '/_cat/aliases' : '/_cat/indices') +
          ' · ' +
          (result.reason.details || result.reason.message),
      );
      continue;
    }
    if (!Array.isArray(result.value))
      throw new CustomError(502, 'Unexpected OpenSearch resource list');
    for (const record of result.value) {
      const name = i ? record.alias : record.index;
      if (name && !unique.has(name))
        unique.set(name, {
          ...record,
          index: name,
          alias: !!i,
          docs: { count: Number(record['docs.count']), deleted: Number(record['docs.deleted']) },
          store: { size: record['store.size'] },
        } as ElasticSearchIndex);
    }
  }
  if (results.every(r => r.status === 'rejected'))
    throw new CustomError(
      403,
      warnings.join(' · ') + ' · ' + lang.global.t('connection.awsManual'),
    );
  return {
    indices: Array.from(unique.values()).sort((a, b) => a.index.localeCompare(b.index)),
    discoveryWarnings: warnings,
  };
};

const indexRequests = new WeakMap<object, number>();
const persistConnectionChange = createTaskQueue();

export type ConnectionSortKey = 'name' | 'type' | 'dateCreated';
type ConnectionSortDir = 'asc' | 'desc';

export const useConnectionStore = defineStore('connectionStore', {
  // listFilter / listSortKey / listSortDir back the saved-connections list. connect-list is
  // re-created on every nav switch and on every switch back to the home tab (radix TabsContent
  // unmounts inactive panes), so its filter and sort must live here to survive — not in the
  // component.
  state: (): {
    connections: Connection[];
    credentialError: string;
    migrationNotice: { consolidatedCount: number; originalCount: number } | null;
    listFilter: string;
    listSortKey: ConnectionSortKey;
    listSortDir: ConnectionSortDir;
  } => {
    return {
      connections: [],
      credentialError: '',
      migrationNotice: null,
      listFilter: '',
      listSortKey: 'name',
      listSortDir: 'asc',
    };
  },
  getters: {
    connectionOptions(state) {
      return state.connections.map(({ name }) => ({ label: name, value: name }));
    },
    getDynamoIndexOrTableOption: () => {
      return (targetConnection?: DynamoDBConnection, tableName?: string) => {
        if (!targetConnection || !tableName) return [];
        const table = findTable(targetConnection, tableName);
        if (!table?.keySchema) return [];

        const { partitionKeyName, sortKeyName } = getIndexInfo(table.keySchema);
        const keyType = (name?: string) =>
          table.attributeDefinitions?.find(def => def.attributeName === name)?.attributeType ??
          [table.partitionKey, table.sortKey].find(key => key?.name === name)?.valueType;
        const tableScanOption = partitionKeyName && {
          label: `Table - ${tableName}`,
          value: tableName,
          partitionKeyName,
          partitionKeyType: keyType(partitionKeyName),
          sortKeyType: keyType(sortKeyName),
          sortKeyName,
        };

        const indexOptions =
          table.indices?.map(index => {
            const { partitionKeyName: pkName, sortKeyName: skName } = getIndexInfo(index.keySchema);
            return {
              label: `${index.type} - ${index.name}`,
              value: index.name,
              partitionKeyName: pkName,
              partitionKeyType: keyType(pkName),
              sortKeyType: keyType(skName),
              sortKeyName: skName,
            };
          }) || [];

        return [tableScanOption, ...indexOptions].filter(
          Boolean,
        ) as Array<DynamoIndexOrTableOption>;
      };
    },
  },
  actions: {
    clearCredentialError() {
      this.credentialError = '';
    },
    updateAwsSession(key: string, expirationTimestamp?: number) {
      this.connections = this.connections.map(c =>
        updateAwsConnection(c, key, { expirationTimestamp }),
      );
    },
    async pinAwsPrincipal(key: string, principal: { id: string; role: string }) {
      await persistConnectionChange(async () => {
        const pin = (c: Connection) => updateAwsConnection(c, key, principal);
        try {
          // Update the saved references only. Live tab state can contain unsaved edits.
          const saved = await storeApi.get<Connection[]>('connections', []);
          const pinned = saved.map(pin);
          if (pinned.some((c, i) => c !== saved[i])) await storeApi.set('connections', pinned);
          this.connections = this.connections.map(pin);
        } catch (error) {
          this.credentialError = String(error);
        }
      });
    },
    async fetchConnections() {
      return persistConnectionChange(async () => {
        try {
          const fetchedConnections = (await storeApi.get('connections', [])) as Connection[];
          const normalized = fetchedConnections.map(connection => ({
            ...connection,
            ...normalizeAwsExpiry(connection),
            type: connection.type?.toUpperCase() ?? DatabaseType.ELASTICSEARCH,
          })) as Connection[];

          const storedVersion = (await storeApi.get<number>('schemaVersion', 1)) ?? 1;

          if (storedVersion < CONNECTION_SCHEMA_VERSION) {
            let migrated = normalized;
            let consolidatedCount = 0;
            let originalCount = 0;

            try {
              await storeApi.set('connections_v1_backup', pureObject(normalized));
              if (storedVersion < 5) {
                await storeApi.set('connections_v4_backup', pureObject(normalized));
              }
            } catch {
              // Backup creation failed - continue without backup
            }

            try {
              const result = migrateConnections(normalized, storedVersion);
              migrated = result.migrated;
              consolidatedCount = result.consolidatedCount;
              originalCount = result.originalCount;

              await storeApi.set('connections', pureObject(migrated));
              await storeApi.set('schemaVersion', CONNECTION_SCHEMA_VERSION);

              if (originalCount > 0 && consolidatedCount < originalCount) {
                this.migrationNotice = { consolidatedCount, originalCount };
              }
            } catch {
              // Migration failed - use normalized connections, schemaVersion not updated
              migrated = normalized;
            }

            this.connections = migrated;

            try {
              await storeApi.delete('connections_v1_backup');
              await storeApi.delete('connections_v4_backup');
            } catch {
              // Cleanup failed - backups remain but app works
            }
          } else {
            this.connections = normalized;
          }
          const protectedConnections: Connection[] = [];
          let changed = normalized.some(
            (c, i) =>
              connectionAuth(c)?.expirationTimestamp !==
              connectionAuth(fetchedConnections[i])?.expirationTimestamp,
          );
          try {
            for (const connection of this.connections) {
              const auth = connectionAuth(connection);
              const protectedConnection =
                auth?.accessKeyId && auth.secretAccessKey
                  ? await secureConnection(connection)
                  : connection;
              protectedConnections.push(protectedConnection);
              changed ||= protectedConnection !== connection;
            }
            if (changed) {
              await storeApi.set('connections', pureObject(protectedConnections));
              this.connections = protectedConnections;
            }
          } catch (error) {
            this.credentialError = String(error);
            for (const c of protectedConnections)
              await retireIdentity(c, this.connections).catch(() => undefined);
          }
        } catch {
          this.connections = [];
        }
      });
    },
    dismissMigrationNotice() {
      this.migrationNotice = null;
    },
    async fetchTables(con: DynamoDBConnection) {
      const connection = this.connections.find(({ id }) => id === con.id) as
        DynamoDBConnection | undefined;
      if (!connection) throw new Error('no connection established');

      const allTables = await dynamoApi.listTables(connection);

      if (!this.connections.includes(connection)) return [];
      const visible = applyTableFilter(allTables, connection.tableFilter);
      const existingTablesByName = new Map(
        (connection.tables ?? []).map(table => [table.name, table]),
      );
      connection.tables = visible.map(
        name => existingTablesByName.get(name) ?? scopedTable(connection, name),
      );

      const tabStore = useTabStore();
      if (tabStore.activePanel?.connection?.id === connection.id) {
        tabStore.updateActiveConnection(connection);
      }

      return connection.tables;
    },
    async fetchCollections(con: MongoDBConnection) {
      const connection = this.connections.find(({ id }) => String(id) === String(con.id)) as
        MongoDBConnection | undefined;
      if (!connection) throw new Error('no connection established');

      const { activeDatabase, revision } = con;
      if (revision !== connection.revision)
        throw new CustomError(409, 'Reopen the updated connection.');
      const panel = useTabStore().activePanel;
      const { mongoApi } = await import('../datasources');
      const result = await mongoApi.testConnection({ ...connection, activeDatabase });
      if (result.error) throw new CustomError(400, result.message);
      const collections = result.collections?.map(name => ({ name })) ?? [];
      if (this.connections.includes(connection) && connection.revision === revision) {
        if (connection.activeDatabase === activeDatabase) connection.collections = collections;
        const target = panel?.connection;
        if (
          target?.type === DatabaseType.MONGODB &&
          target.id === connection.id &&
          target.revision === revision &&
          target.activeDatabase === activeDatabase
        )
          target.collections = collections;
      }
      return collections;
    },
    async fetchDatabases(con: MongoDBConnection) {
      const connection = this.connections.find(({ id }) => String(id) === String(con.id)) as
        MongoDBConnection | undefined;
      if (!connection) {
        throw new CustomError(400, 'no connection established');
      }

      const { revision } = con;
      if (revision !== connection.revision)
        throw new CustomError(409, 'Reopen the updated connection.');
      const panel = useTabStore().activePanel;
      const { mongoApi } = await import('../datasources');
      const result = await mongoApi.listDatabases(connection);
      if (result.error) throw new CustomError(400, result.error || 'Failed to list databases');
      const databases = result.databases ?? [];
      if (this.connections.includes(connection) && connection.revision === revision) {
        connection.databases = databases;
        const target = panel?.connection;
        if (
          target?.type === DatabaseType.MONGODB &&
          target.id === connection.id &&
          target.revision === revision
        )
          target.databases = databases;
      }
      return databases;
    },
    async freshConnection(con: Connection, tableName?: string) {
      if (con.type === DatabaseType.DYNAMODB) {
        if (tableName) {
          const tableInfo = await dynamoApi.describeTable(con, tableName);
          const summary: DynamoTableSummary = {
            name: tableName,
            status: tableInfo.status,
            itemCount: tableInfo.itemCount,
            sizeBytes: tableInfo.sizeBytes,
            billingMode: tableInfo.billingMode,
            keySchema: tableInfo.keySchema,
            attributeDefinitions: tableInfo.attributeDefinitions,
            partitionKey: tableInfo.partitionKey,
            sortKey: tableInfo.sortKey,
            indices: tableInfo.indices,
            creationDateTime: tableInfo.creationDateTime,
          };
          return {
            ...con,
            tables: upsertTable(con.tables ?? [], summary),
          } as DynamoDBConnection;
        }

        const visible = applyTableFilter(await dynamoApi.listTables(con), con.tableFilter);
        return {
          ...con,
          tables: visible.map(name => scopedTable(con, name)),
        } as DynamoDBConnection;
      } else if (
        con.type === DatabaseType.ELASTICSEARCH ||
        con.type === DatabaseType.OPENSEARCH ||
        con.type === DatabaseType.EASYSEARCH
      ) {
        const client = loadHttpClient(con);
        if (con.authType === 'aws') {
          const resources = await discoverAwsIndices(con, true);
          return {
            ...con,
            ...resources,
            version: con.version ?? '',
            clusterName: con.host,
            clusterUuid: '',
          } as SearchConnection;
        }
        // Cluster info is served at the root endpoint — an index path returns
        // index metadata without a `version` field and breaks the parsing below
        const clusterInfo = await client.get<ElasticsearchClusterInfo>('/', 'format=json');
        const detectedAsOpenSearch =
          clusterInfo.version.distribution === 'opensearch' ||
          (clusterInfo.tagline ?? '').toLowerCase().includes('opensearch');
        const connectionType =
          con.type === DatabaseType.ELASTICSEARCH && detectedAsOpenSearch
            ? DatabaseType.OPENSEARCH
            : con.type;
        return {
          ...con,
          type: connectionType,
          version: clusterInfo.version.number,
          clusterName: clusterInfo.cluster_name,
          clusterUuid: clusterInfo.cluster_uuid,
        } as SearchConnection;
      } else if (con.type === DatabaseType.MONGODB) {
        const { mongoApi } = await import('../datasources');
        const result = await mongoApi.testConnection(con);
        if (result.error) {
          throw new CustomError(400, result.message);
        }
        return {
          ...con,
          collections: result.collections?.map(name => ({ name })),
        } as MongoDBConnection;
      } else {
        throw new CustomError(
          400,
          lang.global.t('connection.unsupportedType') + `: ${(con as { type: string }).type}`,
        );
      }
    },
    async saveConnection(
      connection: Connection,
    ): Promise<{ success: boolean; message: string; id?: string | number }> {
      return persistConnectionChange(async () => {
        let allocated: Connection | undefined;
        try {
          const { aiPermissions: _draftPermissions, ...connectionData } = connection;
          const newId = connection.id == null;
          const nextId = newId
            ? Math.max(
                Date.now(),
                Number(await storeApi.get('nextConnectionId', 0)) || 0,
                1,
                ...this.connections.map(c => (Number(c.id) || 0) + 1),
              )
            : connection.id;
          if (newId) {
            if (!Number.isSafeInteger(nextId) || Number(nextId) >= Number.MAX_SAFE_INTEGER)
              throw new Error('Cannot allocate a connection identifier');
            await storeApi.set('nextConnectionId', Number(nextId) + 1);
          }
          const previous = this.connections.find(c => String(c.id) === String(nextId));
          if (
            previous?.revision &&
            connection.revision &&
            previous.revision !== connection.revision
          )
            throw new Error('The saved connection changed. Reopen it before saving.');
          const changed =
            !previous || !isEqual(connectionTarget(previous), connectionTarget(connection));
          const revision = changed ? crypto.randomUUID() : previous.revision;
          const newConnection = await secureConnection(
            cloneDeep({ ...connectionData, id: nextId, revision } as Connection),
            changed,
          );

          if (!connectionAuth(connection)?.identityId && connectionAuth(newConnection)?.identityId)
            allocated = newConnection;
          const permissionDraft =
            connection.aiPermissions !== undefined &&
            (await import('./entitlementStore')).useEntitlementStore().isLocalUltimate
              ? connection.aiPermissions
              : undefined;
          const previousPermissions =
            permissionDraft === undefined
              ? undefined
              : ((await getAiPolicy()).connection_permissions[String(newConnection.id)] ?? {});
          if (permissionDraft !== undefined)
            await saveAiPermissions(String(newConnection.id), permissionDraft);
          const nextConnections = this.connections.some(
            c => String(c.id) === String(newConnection.id),
          )
            ? this.connections.map(c =>
                String(c.id) === String(newConnection.id) ? newConnection : c,
              )
            : [...this.connections, newConnection];
          try {
            await storeApi.set('connections', pureObject(nextConnections));
          } catch (error) {
            if (previousPermissions !== undefined)
              await saveAiPermissions(String(newConnection.id), previousPermissions);
            throw error;
          }
          this.connections = nextConnections;
          await retireIdentity(previous, nextConnections).catch(error => {
            this.credentialError = String(error);
          });
          return { success: true, id: newConnection.id, message: 'Connection saved successfully' };
        } catch (error) {
          await retireIdentity(allocated, this.connections).catch(cleanup => {
            this.credentialError = String(cleanup);
          });
          return {
            success: false,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      });
    },
    async removeConnection(connection: Connection) {
      return persistConnectionChange(async () => {
        const nextId = Math.max(
          Number(await storeApi.get('nextConnectionId', 0)) || 0,
          (Number(connection.id) || 0) + 1,
        );
        await storeApi.set('nextConnectionId', nextId);
        const updatedConnections = this.connections.filter(c => c.id !== connection.id);
        await storeApi.set('connections', pureObject(updatedConnections));
        this.connections = updatedConnections;
        await retireIdentity(connection, updatedConnections).catch(error => {
          this.credentialError = String(error);
        });
        try {
          await saveAiPermissions(String(connection.id), {});
        } catch (error) {
          // eslint-disable-next-line no-console -- Keep cleanup failures observable after successful deletion.
          console.warn('Connection deleted, but AI permission cleanup failed:', error);
        }
      });
    },
    async fetchIndices(con: Connection, tableName?: string) {
      const connection = this.connections.find(({ id }) => id === con.id);
      if (!connection) throw new Error('no connection established');
      if (
        connection.type === DatabaseType.ELASTICSEARCH ||
        connection.type === DatabaseType.OPENSEARCH ||
        connection.type === DatabaseType.EASYSEARCH
      ) {
        const client = loadHttpClient(connection);
        const esCon = connection as SearchConnection;
        const tabStore = useTabStore();
        const source = tabStore.activePanel;
        const forEditor = source?.connection === con;
        if (connection.revision !== con.revision)
          throw new CustomError(409, 'Reopen the updated connection.');
        if (esCon.authType === 'aws') {
          const resources = await discoverAwsIndices(esCon);
          if (!this.connections.includes(connection)) return;
          Object.assign(connection, resources);
          const panel = tabStore.activePanel;
          if (
            forEditor &&
            panel === source &&
            panel?.connection?.id === connection.id &&
            panel.connection?.revision === connection.revision
          ) {
            Object.assign(panel.connection!, resources);
            configureDynamicOptions({
              activeIndex: isSearchConnection(panel.connection)
                ? panel.connection.activeIndex?.index
                : undefined,
              indices: resources.indices.map(i => i.index),
              includeSystemIndices: panel.includeSystemIndices ?? false,
            });
          }
          return;
        }
        const majorVersionStr = esCon.version?.split('.')[0];
        const majorVersion =
          majorVersionStr !== undefined ? parseInt(majorVersionStr, 10) : undefined;
        const expandWildcards =
          connection.type === DatabaseType.OPENSEARCH ||
          connection.type === DatabaseType.EASYSEARCH ||
          (majorVersion !== undefined && majorVersion >= 6)
            ? '&expand_wildcards=all'
            : '';
        const data = (await client.get('/_cat/indices', `format=json${expandWildcards}`)) as Array<{
          [key: string]: string;
        }>;
        const indices = data.map((index: { [key: string]: string }) => ({
          ...index,
          docs: {
            count: parseInt(index['docs.count'], 10),
            deleted: parseInt(index['docs.deleted'], 10),
          },
          store: { size: index['store.size'] },
        })) as ElasticSearchIndex[];

        if (!this.connections.includes(connection)) return;
        // Sort indices: system indices (starting with .) go to the end
        connection.indices = indices.sort((a, b) => {
          const aIsSystem = a.index.startsWith('.');
          const bIsSystem = b.index.startsWith('.');
          if (aIsSystem && !bIsSystem) return 1;
          if (!aIsSystem && bIsSystem) return -1;
          return a.index.localeCompare(b.index);
        });

        // Discovery also runs for import, export and new queries. Only update its originating editor.
        const panel = tabStore.activePanel?.connection;
        if (
          !forEditor ||
          tabStore.activePanel !== source ||
          !isSearchConnection(panel) ||
          panel.id !== connection.id ||
          panel.revision !== connection.revision
        )
          return;
        const changedTarget =
          panel.host !== connection.host ||
          panel.port !== connection.port ||
          (connection.clusterUuid &&
            panel.clusterUuid &&
            connection.clusterUuid !== panel.clusterUuid);
        const activeIndex = changedTarget ? undefined : panel.activeIndex;
        tabStore.updateActiveConnection(
          changedTarget
            ? { ...connection, activeIndex }
            : { ...panel, indices: connection.indices },
        );
        configureDynamicOptions({
          activeIndex: activeIndex?.index,
          indices: connection.indices.map(i => i.index),
          includeSystemIndices: tabStore.activePanel?.includeSystemIndices ?? false,
          fields: activeIndex?.mapping
            ? extractFieldsFromMapping(activeIndex.mapping as Record<string, unknown>)
            : undefined,
        });
        return;
      }
      if (connection.type === DatabaseType.DYNAMODB && tableName) {
        if (con.revision !== connection.revision)
          throw new CustomError(409, 'Reopen the updated connection.');
        const tableInfo = await dynamoApi
          .describeTable(con as DynamoDBConnection, tableName)
          .catch(error => {
            if (
              error instanceof CustomError &&
              error.status === 403 &&
              scopedTable(connection, tableName).partitionKey
            )
              return null;
            throw error;
          });
        if (!tableInfo) return;
        if (!this.connections.includes(connection)) return;
        const summary: DynamoTableSummary = {
          name: tableName,
          status: tableInfo.status,
          itemCount: tableInfo.itemCount,
          sizeBytes: tableInfo.sizeBytes,
          billingMode: tableInfo.billingMode,
          keySchema: tableInfo.keySchema,
          attributeDefinitions: tableInfo.attributeDefinitions,
          partitionKey: tableInfo.partitionKey,
          sortKey: tableInfo.sortKey,
          indices: tableInfo.indices,
          creationDateTime: tableInfo.creationDateTime,
        };
        connection.tables = upsertTable(connection.tables ?? [], summary);
      }

      // Update activePanel.connection if it matches the fetched connection
      const tabStore = useTabStore();
      if (tabStore.activePanel?.connection?.id === connection.id) {
        tabStore.updateActiveConnection(connection);
      }
    },
    async selectIndex(con: Connection, indexName: string) {
      const connection = this.connections.find(({ id }) => id === con.id);
      if (!isSearchConnection(connection) || con.revision !== connection.revision)
        throw new CustomError(409, 'Reopen the updated connection.');
      const tabs = useTabStore();
      const panel = tabs.activePanel;
      const owner = panel ?? connection;
      const request = (indexRequests.get(owner) ?? 0) + 1;
      indexRequests.set(owner, request);
      const client = loadHttpClient(connection);
      let mapping: unknown = {};
      let warning: string | undefined;
      try {
        mapping = await client.get(
          '/' + encodeURIComponent(indexName) + '/_mapping',
          'format=json',
        );
      } catch (error) {
        if (connection.authType !== 'aws' || !optionalMetadataDenied(error)) throw error;
        warning = '_mapping · ' + String(error);
      }
      if (
        request !== indexRequests.get(owner) ||
        !this.connections.includes(connection) ||
        panel !== tabs.activePanel
      )
        return;
      const target = panel?.connection ?? connection;
      if (!isSearchConnection(target) || target.id !== con.id || target.revision !== con.revision)
        return;

      // A direct route can select an index before discovery completes, or without listing rights.
      const indices = target.indices ?? [];
      const existing = indices.find(({ index }) => index === indexName);
      const activeIndex = { ...existing, index: indexName, mapping } as ElasticSearchIndex;
      const next = {
        ...target,
        activeIndex,
        indices: existing ? indices : [...indices, activeIndex],
        ...(warning
          ? {
              discoveryWarnings: Array.from(
                new Set([...(target.discoveryWarnings ?? []), warning]),
              ),
            }
          : {}),
      };
      if (panel?.connection) tabs.updateActiveConnection(next);
      else Object.assign(connection, next);
      configureDynamicOptions({
        activeIndex: indexName,
        indices: next.indices.map(i => i.index),
        includeSystemIndices: panel?.includeSystemIndices ?? false,
        fields: extractFieldsFromMapping(mapping as Record<string, unknown>),
      });
    },
    async clearActiveIndex(con: Connection) {
      const connection = this.connections.find(({ id }) => id === con.id);
      if (!isSearchConnection(connection) || con.revision !== connection.revision)
        throw new CustomError(409, 'Reopen the updated connection.');
      const tabs = useTabStore();
      const panel = tabs.activePanel;
      const target = panel?.connection ?? connection;
      if (!isSearchConnection(target) || target.id !== con.id || target.revision !== con.revision)
        return;
      const owner = panel ?? connection;
      indexRequests.set(owner, (indexRequests.get(owner) ?? 0) + 1);
      if (panel?.connection) tabs.updateActiveConnection({ ...target, activeIndex: undefined });
      else connection.activeIndex = undefined;
      configureDynamicOptions({
        activeIndex: undefined,
        indices: target.indices?.map(i => i.index) ?? [],
        includeSystemIndices: panel?.includeSystemIndices ?? false,
        fields: undefined,
      });
    },
    async searchQDSL(
      con: Connection,
      {
        method,
        path,
        index,
        qdsl,
        queryParams,
      }: {
        method: string;
        path: string;
        queryParams?: string;
        index?: string;
        qdsl?: string;
      },
    ) {
      const connection = this.connections.find(({ id }) => id === con.id) as SearchConnection;
      if (!connection) throw new Error('no connection established');
      if (!isSearchConnection(connection)) {
        throw new Error('Operation only supported for Elasticsearch/OpenSearch connections');
      }
      const client = loadHttpClient(connection);
      if (connection.revision !== con.revision)
        throw new CustomError(409, 'The connection changed. Reopen it before continuing.');
      const reqPath = buildPath(index, path, con as SearchConnection);

      const dispatch: { [method: string]: () => Promise<unknown> } = {
        POST: async () => client.post(reqPath, queryParams, qdsl),
        PUT: async () => client.put(reqPath, queryParams, qdsl),
        DELETE: async () => client.delete(reqPath, queryParams, qdsl),
        GET: async () =>
          qdsl && connection.authType !== 'aws'
            ? client.post(reqPath, queryParams, qdsl)
            : client.get(reqPath, queryParams, qdsl),
      };
      return dispatch[method]();
    },
    queryToCurl(connection: Connection, { method, path, index, qdsl, queryParams }: SearchAction) {
      if (!isSearchConnection(connection)) {
        throw new Error('Operation only supported for Elasticsearch/OpenSearch connections');
      }
      const { host, port, sslCertVerification } = connection ?? {
        host: 'http://localhost',
        port: 9200,
        username: undefined,
        password: undefined,
        sslCertVerification: false,
      };
      const url = buildURL(host, port, buildPath(index, path, connection), queryParams);

      const headers = {
        ...(qdsl ? { 'Content-Type': 'application/json' } : {}),
      };

      return transformToCurl({ method, headers, url, ssl: sslCertVerification, qdsl });
    },
    async queryTable(con: DynamoDBConnection, queryParams: QueryParams) {
      return queryParams.partitionKey.value
        ? await dynamoApi.queryTable(con, queryParams)
        : await dynamoApi.scanTable(con, queryParams);
    },

    async createItem(
      con: DynamoDBConnection,
      tableName: string,
      attributes: DynamoAttributeItem[],
      options?: { skipExisting?: boolean; partitionKey?: string },
    ) {
      return await dynamoApi.createItem(con, tableName, attributes, options);
    },

    async updateItem(
      con: DynamoDBConnection,
      tableName: string,
      keys: DynamoAttributeItem[],
      attributes: DynamoAttributeItem[],
      removed?: string[],
      expected?: DynamoAttributeItem[],
    ) {
      return await dynamoApi.updateItem(con, tableName, keys, attributes, removed, expected);
    },

    async deleteItem(con: DynamoDBConnection, tableName: string, keys: DynamoAttributeItem[]) {
      return await dynamoApi.deleteItem(con, tableName, keys);
    },
  },
});
