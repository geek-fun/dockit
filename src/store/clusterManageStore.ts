import { defineStore } from 'pinia';
import {
  ClusterAlias,
  ClusterIndex,
  ClusterNode,
  ClusterShard,
  ClusterTemplate,
  getTemplateApiMode,
  TemplateApiMode,
  esApi,
  dynamoApi,
  loadHttpClient,
} from '../datasources';
import { lang } from '../lang';
import {
  Connection,
  DatabaseType,
  DynamoDBConnection,
  isSearchConnection,
  discoverAwsIndices,
} from './connectionStore.ts';
import { CustomError, debug } from '../common';
import type { DynamoDBTableInfo } from '../datasources/dynamoApi';

export type RawClusterStats = {
  cluster_name: string;
  cluster_uuid: string;
  status: string;
  nodes: {
    count: {
      total: number;
      master: number;
      data: number;
    };
    instances: Array<ClusterNode>;
    versions: Array<string>;
  };
  indices: {
    count: number;
    shards: {
      total: number;
      primaries: number;
    };
    docs: {
      count: number;
    };
    store: {
      size_in_bytes: number;
    };
  };
};

export const useClusterManageStore = defineStore('clusterManageStore', {
  // indexFilter / templateFilter / mongoCollectionFilter are the Manage page list filters.
  // The page is destroyed on every nav switch (keepAlive: false), so the filters must live
  // here to survive. They are intentionally not in persist.pick — filters should not survive
  // an app restart.
  state: (): {
    connection: Connection | undefined;
    cluster: RawClusterStats | undefined;
    nodes: Array<ClusterNode>;
    shards: Array<ClusterShard>;
    indices: Array<ClusterIndex>;
    aliases: Array<ClusterAlias>;
    templates: Array<ClusterTemplate>;
    templateApiMode: TemplateApiMode;
    includeSystemIndices: boolean;
    refreshLoading: boolean;
    indexFilter: string;
    templateFilter: string;
    mongoCollectionFilter: string;
  } => ({
    connection: undefined,
    cluster: undefined,
    nodes: [],
    shards: [],
    indices: [],
    aliases: [],
    templates: [],
    templateApiMode: TemplateApiMode.COMPOSABLE,
    includeSystemIndices: false,
    refreshLoading: false,
    indexFilter: '',
    templateFilter: '',
    mongoCollectionFilter: '',
  }),
  persist: {
    pick: ['includeSystemIndices'],
    storage: localStorage,
  },
  getters: {
    aliasesWithIndices(): Array<{ alias: string; indices: Array<ClusterAlias> }> {
      return Array.from(new Set(this.aliases.map(alias => alias.alias))).map(alias => ({
        alias,
        indices: this.aliases.filter(a => a.alias === alias),
      }));
    },
    indexWithAliases(): Array<ClusterIndex & { aliases: Array<ClusterAlias> }> {
      return this.indices.map(index => ({
        ...index,
        aliases: this.aliases.filter(alias => alias.index === index.index),
      }));
    },
    nodesWithShards(): Array<{ [key: string]: Array<ClusterShard> | string }> {
      return Array.from(new Set(this.shards?.map(shard => shard.index))).map(index => ({
        index,
        unassigned: this.shards?.filter(shard => !shard.node && shard.index === index),
        ...this.nodes.reduce(
          (acc, node) => ({
            ...acc,
            [node.name]: this.shards?.filter(shard => shard.node && shard.index === index),
          }),
          {},
        ),
      }));
    },
  },
  actions: {
    setConnection(connection: Connection) {
      if (
        this.connection?.id !== connection.id ||
        this.connection?.revision !== connection.revision
      ) {
        this.cluster = undefined;
        this.indices = [];
        this.aliases = [];
        this.nodes = [];
        this.shards = [];
        this.templates = [];
        this.indexFilter = '';
        this.templateFilter = '';
        this.refreshLoading = false;
      }
      this.connection = connection;
      if (isSearchConnection(connection)) {
        this.templateApiMode = getTemplateApiMode(connection);
      }
    },
    async refreshStates(include?: boolean) {
      if (typeof include === 'boolean') {
        this.includeSystemIndices = include;
      }

      const selected = this.connection;
      if (this.refreshLoading) return;
      this.refreshLoading = true;
      const start = Date.now();

      let error: unknown;
      try {
        if (
          isSearchConnection(selected) &&
          selected.authType === 'aws' &&
          (selected.awsService === 'aoss' || selected.targetIndex)
        ) {
          const resources = await discoverAwsIndices(selected, true);
          if (this.connection === selected) Object.assign(selected, resources);
        } else if (isSearchConnection(selected) && selected.authType === 'aws') {
          const results = await Promise.allSettled([
            this.fetchCluster(),
            this.fetchIndices(),
            this.fetchAliases(),
            this.fetchNodes(),
            this.fetchTemplates(),
          ]);
          if (this.connection === selected) {
            const warnings = results.flatMap(r =>
              r.status === 'rejected' ? [String(r.reason?.details ?? r.reason)] : [],
            );
            if (results[1].status === 'fulfilled')
              await this.fetchShards().catch(e => warnings.push(String(e)));
            selected.discoveryWarnings = warnings;
            if (warnings.length) throw new CustomError(403, warnings.join(' · '));
          }
        } else {
          for (const fetch of [
            this.fetchCluster,
            this.fetchIndices,
            this.fetchAliases,
            this.fetchNodes,
            this.fetchShards,
            this.fetchTemplates,
          ]) {
            if (this.connection !== selected) break;
            await fetch();
          }
        }
      } catch (err) {
        error = err;
      } finally {
        const elapsed = Date.now() - start;
        if (elapsed < 500) {
          await new Promise(resolve => setTimeout(resolve, 500 - elapsed));
        }
        if (this.connection === selected) this.refreshLoading = false;
      }

      if (error) throw error;
    },
    async fetchCluster() {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        const client = loadHttpClient(this.connection);
        const selected = this.connection;
        const cluster = await client.get<RawClusterStats>('/_cluster/stats', 'format=json');
        if (this.connection === selected) this.cluster = cluster;
      }
    },
    async fetchNodes() {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        const selected = this.connection;
        const nodes = await esApi.catNodes(selected);
        if (this.connection === selected) this.nodes = nodes;
      } else {
        this.nodes = [];
      }
    },
    async fetchShards() {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        try {
          const selected = this.connection;
          const indicesShards = await esApi.catShards(selected);
          if (this.connection !== selected) return;

          indicesShards.forEach(indexShard => {
            const target = this.indices.find(({ index }) => index === indexShard.index);
            if (target) {
              target.shards = indexShard.shards;
            }
          });
        } catch (err) {
          debug(`Failed to fetch shards: ${err}`);
          throw new CustomError(
            err instanceof CustomError ? err.status : 500,
            err instanceof CustomError ? err.details : (err as Error).message,
          );
        }
      } else {
        this.shards = [];
      }
    },
    async fetchIndices() {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        const selected = this.connection;
        const indices = await esApi.catIndices(selected);
        if (this.connection !== selected) return;

        this.indices = indices
          .filter(index => (this.includeSystemIndices ? true : !index.index.startsWith('.')))
          .sort((a, b) => {
            const aIsSystem = a.index.startsWith('.');
            const bIsSystem = b.index.startsWith('.');
            if (aIsSystem && !bIsSystem) return 1;
            if (!aIsSystem && bIsSystem) return -1;
            return a.index.localeCompare(b.index);
          });
      } else {
        this.indices = [];
      }
    },
    async fetchAliases() {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        const selected = this.connection;
        const aliases = await esApi.catAliases(selected);
        if (this.connection !== selected) return;

        this.aliases = aliases
          .filter(alias => (this.includeSystemIndices ? true : !alias.index.startsWith('.')))
          .sort((a, b) => {
            const aIsSystem = a.index.startsWith('.');
            const bIsSystem = b.index.startsWith('.');
            if (aIsSystem && !bIsSystem) return 1;
            if (!aIsSystem && bIsSystem) return -1;
            return a.index.localeCompare(b.index) || a.alias.localeCompare(b.alias);
          });
      } else {
        this.aliases = [];
      }
    },
    async fetchTemplates() {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        this.templateApiMode = getTemplateApiMode(this.connection);
        const selected = this.connection;
        const templates = await esApi.listTemplates(selected);
        if (this.connection !== selected) return;

        this.templates = templates
          .filter(template => (this.includeSystemIndices ? true : !template.name.startsWith('.')))
          .sort((a, b) => {
            const aIsSystem = a.name.startsWith('.');
            const bIsSystem = b.name.startsWith('.');
            if (aIsSystem && !bIsSystem) return 1;
            if (!aIsSystem && bIsSystem) return -1;
            return a.name.localeCompare(b.name);
          });
      } else {
        this.templates = [];
      }
    },
    async createIndex(options: {
      indexName: string;
      shards?: number | null;
      replicas?: number | null;
      master_timeout?: number | null;
      timeout?: number | null;
      wait_for_active_shards?: number | null;
      body?: string | null;
    }) {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        await esApi.createIndex(this.connection, options);
        this.fetchIndices().catch(err => debug('refresh indices after create failed', err));
        this.fetchAliases().catch(err => debug('refresh aliases after create failed', err));
      }
      return undefined;
    },
    async createAlias(options: {
      aliasName: string;
      indexName: string;
      master_timeout: number | null;
      timeout: number | null;
      is_write_index?: boolean;
      filter: { [key: string]: unknown };
      routing: number | null;
      search_routing: number | null;
      index_routing: number | null;
    }) {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        await esApi.createAlias(this.connection, options);
        // refresh data
        Promise.all([this.fetchIndices(), this.fetchAliases()]).catch();
      }
      return undefined;
    },
    async createTemplate(options: {
      name: string;
      type: string;
      create?: boolean | null;
      master_timeout: number | null;
      body: string | null;
    }) {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        await esApi.createTemplate(this.connection, options);
        this.fetchTemplates().catch(err => debug('refresh templates after create failed', err));
      }
      return undefined;
    },

    async deleteIndex(indexName: string) {
      // delete index
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        await esApi.deleteIndex(this.connection, indexName);
      }
      return undefined;
    },
    async closeIndex(indexName: string) {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        await esApi.closeIndex(this.connection, indexName);
      }
      return undefined;
    },
    async openIndex(indexName: string) {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        await esApi.openIndex(this.connection, indexName);
      }
      return undefined;
    },
    async removeAlias(indexName: string, aliasName: string) {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        await esApi.removeAlias(this.connection, indexName, aliasName);
      }
      return undefined;
    },
    async switchAlias(aliasName: string, sourceIndexName: string, targetIndexName: string) {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (isSearchConnection(this.connection)) {
        await esApi.switchAlias(this.connection, { aliasName, sourceIndexName, targetIndexName });
      }
      return undefined;
    },

    // DynamoDB Actions
    async describeTable(tableName: string): Promise<DynamoDBTableInfo | undefined> {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (this.connection.type === DatabaseType.DYNAMODB) {
        return await dynamoApi.describeTable(this.connection as DynamoDBConnection, tableName);
      }
      return undefined;
    },

    async createGlobalSecondaryIndex(
      tableName: string,
      indexConfig: Parameters<typeof dynamoApi.createGlobalSecondaryIndex>[2],
    ) {
      if (!this.connection) throw new Error(lang.global.t('connection.selectConnection'));
      if (this.connection.type === DatabaseType.DYNAMODB) {
        return await dynamoApi.createGlobalSecondaryIndex(
          this.connection as DynamoDBConnection,
          tableName,
          indexConfig,
        );
      }
      return undefined;
    },
  },
});
