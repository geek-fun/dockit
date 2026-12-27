import { invoke } from '@tauri-apps/api/core';
import type { ImportBatch } from '../datasources/capabilityInvoker';
import { lang } from '../lang';
import { open } from '@tauri-apps/plugin-dialog';
import { ulid } from 'ulidx';
import { get } from 'lodash';
import { defineStore } from 'pinia';
import { CustomError, debug, jsonify } from '../common';
import {
  dynamoApi,
  esApi,
  loadHttpClient,
  mongoApi,
  sourceFileApi,
  type DynamoDBTableInfo,
  type MongoConnectionConfig,
} from '../datasources';
import { buildEsMappingBody } from '../views/import-export/utils/schemaMapping';
import {
  Connection,
  DatabaseType,
  DynamoDBConnection,
  ElasticsearchConnection,
  MongoDBConnection,
  SearchConnection,
  findTable,
  isSearchConnection,
  optionalMetadataDenied,
} from './connectionStore.ts';

type IndexSchema = {
  mappings?: {
    properties?: Record<string, { type?: string; properties?: unknown }>;
  };
};

const exportMapping = async (
  client: ReturnType<typeof loadHttpClient>,
  connection: SearchConnection,
  index: string,
): Promise<IndexSchema | undefined> => {
  try {
    const mappings = await client.get<Record<string, IndexSchema>>(`/${index}/_mapping`);
    const entries = Object.values(mappings);
    return mappings[index] ?? (entries.length === 1 ? entries[0] : undefined);
  } catch (error) {
    if (connection.authType === 'aws' && optionalMetadataDenied(error)) return;
    throw error;
  }
};

const exportCount = async (
  client: ReturnType<typeof loadHttpClient>,
  connection: SearchConnection,
  index: string,
): Promise<number> => {
  try {
    const response = await client.get<{ count: number }>(`/${index}/_count`);
    return response.count;
  } catch (error) {
    if (connection.authType !== 'aws' || !optionalMetadataDenied(error)) throw error;
    const response = await client.get<{ hits: { total: number | { value: number } } }>(
      `/${index}/_search`,
      'size=0&track_total_hits=true',
    );
    return typeof response.hits.total === 'number'
      ? response.hits.total
      : response.hits.total.value;
  }
};

// Import (Restore) types
export type RestoreInput = {
  connection: Connection;
  index: string;
  restoreFile: string;
};

// Import Metadata types (from exported metadata.json)
export type ImportMetadata = {
  version: string;
  source: {
    dbType: string;
    dbVersion: string;
    sourceType: string;
    sourceName: string;
  };
  export: {
    format: string;
    dataFile: string;
    encoding: string;
    exportedAt: string;
    rowCount: number;
    includedFields: string[];
  };
  schema: {
    properties?: { [key: string]: { type?: string; properties?: unknown } };
  };
  indexes: unknown;
  aliases: unknown;
  stats: unknown;
  comments: string;
};

export type ImportStrategy = 'append' | 'replace';

export type ImportFieldInfo = {
  name: string;
  type: string;
  sampleValue: string;
};

// Export types
export type FileType = 'jsonl' | 'json' | 'csv';

export type FieldInfo = {
  name: string;
  type: string;
  sampleValue: string;
  includeInExport: boolean;
};

export type TaskKind = 'import' | 'export';
export type TaskStatus = 'pending' | 'running' | 'completed' | 'failed';

export type ExportTaskConfig = {
  connection: Connection;
  index: string;
  folderPath: string;
  extraPath: string;
  fileName: string;
  fileType: FileType;
  fields: FieldInfo[];
  filterQuery: string;
  sortQuery: string;
  overwriteExisting: boolean;
  createDirectory: boolean;
  beautifyJson: boolean;
  exportDatabase: string;
};

export type ImportTaskConfig = {
  connection: Connection;
  index: string;
  dataFile: string;
  metadataFile: string;
  strategy: ImportStrategy;
  isNewCollection: boolean;
};

export type TaskRuntime = {
  complete: number;
  total: number;
  inserted: number;
  updated: number;
  skipped: number;
};

export type BackgroundTask = {
  id: string;
  kind: TaskKind;
  status: TaskStatus;
  progress: { complete: number; total: number };
  connection: Connection;
  index: string;
  config?: ExportTaskConfig | ImportTaskConfig;
  runtime?: TaskRuntime;
  fileName?: string;
  folderPath?: string;
  fileType?: FileType;
  fields?: FieldInfo[];
  sourceFile?: string;
  inserted?: number;
  updated?: number;
  skipped?: number;
  startTime?: Date;
  endTime?: Date;
  error?: string;
};

export type ExportTask = BackgroundTask;

export type ExportInput = {
  connection: Connection;
  index: string;
  exportFolder: string;
  exportFileName: string;
  exportFileType: FileType;
  fields: FieldInfo[];
  filterQuery?: string;
  sort?: string;
  overwriteExisting: boolean;
  createDirectory: boolean;
  beautifyJson: boolean;
  includeMetadata: boolean;
};

export const useImportExportStore = defineStore('importExportStore', {
  state(): {
    restoreProgress: {
      complete: number;
      total: number;
      inserted: number;
      updated: number;
      skipped: number;
    } | null;
    restoreFile: string;
    importConnection: Connection | undefined;
    importDataFile: string;
    importMetadataFile: string;
    importMetadata: ImportMetadata | null;
    importTargetIndex: string;
    importIsNewCollection: boolean;
    importExistingIndices: string[];
    importStrategy: ImportStrategy;
    importFields: ImportFieldInfo[];
    importSchemaFields: Array<{
      name: string;
      sourceType: string;
      targetType: string;
      matched: boolean;
      exclude: boolean;
    }>;
    importSchemaOverrides: Record<string, string>;
    importCreationOptions: {
      shards: number;
      replicas: number;
      billingMode: 'PAY_PER_REQUEST' | 'PROVISIONED';
      readCapacity: number;
      writeCapacity: number;
    };
    importCreationPhase: 'idle' | 'creating' | 'importing' | 'done' | 'error';
    importCreationError: string | null;
    importParseErrors: string[];
    importValidationStatus: {
      step1: boolean;
      step2: boolean;
      step3: boolean;
    };
    importValidationErrors: { key: string; params?: Record<string, string>; rawText?: string }[];
    folderPath: string;
    extraPath: string;
    fileName: string;
    fileType: FileType;
    exportProgress: { complete: number; total: number } | null;
    connection: Connection | undefined;
    selectedIndex: string;
    fields: FieldInfo[];
    filterQuery: string;
    sortQuery: string;
    overwriteExisting: boolean;
    createDirectory: boolean;
    beautifyJson: boolean;
    includeMetadata: boolean;
    validationStatus: {
      step1: boolean;
      step2: boolean;
      step3: boolean;
    };
    estimatedRows: number | null;
    estimatedSize: string | null;
    activeMode: 'import' | 'export';
    runningTasks: BackgroundTask[];
    activeImportTaskId: string | null;
    activeExportTaskId: string | null;
    exportDatabase: string;
    importDatabase: string;
  } {
    return {
      restoreProgress: null,
      restoreFile: '',
      importConnection: undefined,
      importDataFile: '',
      importMetadataFile: '',
      importMetadata: null,
      importTargetIndex: '',
      importIsNewCollection: false,
      importExistingIndices: [],
      importStrategy: 'append',
      importFields: [],
      importSchemaFields: [],
      importSchemaOverrides: {},
      importCreationOptions: {
        shards: 1,
        replicas: 1,
        billingMode: 'PAY_PER_REQUEST' as const,
        readCapacity: 5,
        writeCapacity: 5,
      },
      importCreationPhase: 'idle' as const,
      importCreationError: null,
      importParseErrors: [],
      importValidationStatus: {
        step1: false,
        step2: false,
        step3: false,
      },
      importValidationErrors: [],
      folderPath: '',
      extraPath: '',
      fileName: '',
      fileType: 'jsonl',
      exportProgress: null,
      connection: undefined,
      selectedIndex: '',
      fields: [],
      filterQuery: '',
      sortQuery: '',
      overwriteExisting: false,
      createDirectory: true,
      beautifyJson: true,
      includeMetadata: true,
      validationStatus: {
        step1: false,
        step2: false,
        step3: false,
      },
      estimatedRows: null,
      estimatedSize: null,
      activeMode: 'import',
      runningTasks: [],
      activeImportTaskId: null,
      activeExportTaskId: null,
      exportDatabase: '',
      importDatabase: '',
    };
  },
  getters: {
    canStartExport(): boolean {
      return (
        this.validationStatus.step1 && this.validationStatus.step2 && this.validationStatus.step3
      );
    },
    includedFields(): FieldInfo[] {
      return this.fields.filter(f => f.includeInExport);
    },
    hasRunningTasks(): boolean {
      return this.runningTasks.some(t => t.status === 'running');
    },
    runningTaskCount(): number {
      return this.runningTasks.filter(t => t.status === 'running').length;
    },
    getExportPath(): string {
      if (!this.folderPath) return '';
      if (!this.extraPath) return this.folderPath;
      return `${this.folderPath}/${this.extraPath}`;
    },
    canStartImport(): boolean {
      return (
        this.importValidationStatus.step1 &&
        this.importValidationStatus.step2 &&
        this.importValidationStatus.step3
      );
    },
    importValidationPercentage(): number {
      const steps = [
        this.importValidationStatus.step1,
        this.importValidationStatus.step2,
        this.importValidationStatus.step3,
      ];
      const completed = steps.filter(Boolean).length;
      return Math.round((completed / steps.length) * 100);
    },
    // Check if source scope is ready (depends on whether collection is new or existing)
    isSourceScopeReady(): boolean {
      if (this.importIsNewCollection) {
        // New collection: need metadata + data file
        return !!this.importDataFile && !!this.importMetadata;
      } else {
        // Existing collection: only need data file
        return !!this.importDataFile;
      }
    },
  },
  actions: {
    // ==================== Import (Restore) Actions ====================
    async selectFile() {
      try {
        this.restoreFile = (await open({
          multiple: false,
          directory: false,
          filters: [
            {
              name: 'Import Files',
              extensions: ['csv', 'json', 'ndjson'],
            },
          ],
        })) as string;
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async restoreFromFile(input: RestoreInput) {
      if (input.connection.readOnly)
        throw new CustomError(403, lang.global.t('connection.safety.readOnlyHelp'));
      const { connection } = input;
      const append =
        this.importStrategy === 'append' &&
        !(isSearchConnection(connection) && this.importIsNewCollection);
      let id: string | undefined;
      let sequence = 0;
      const nextBatch: NextBatch = async (sample, partitionKey, database) => {
        if (connection.environment !== 'production' && !connection.protectedMode) return;
        if (!id) {
          id = await invoke<string>('begin_import', {
            plan: {
              connectionId: String(connection.id),
              revision: connection.revision,
              engine: connection.type,
              target: input.index,
              database,
              partitionKey,
              append,
              limit: this.restoreProgress?.total,
              fileName: input.restoreFile.split(/[\\/]/).pop(),
              sample,
            },
          });
        }
        return { id, sequence: sequence++ };
      };
      try {
        if (isSearchConnection(connection))
          return await this.restoreToElasticsearch(input, nextBatch);
        if (connection.type === DatabaseType.DYNAMODB)
          return await this.restoreToDynamoDB(input, nextBatch);
        if (connection.type === DatabaseType.MONGODB)
          return await this.restoreToMongoDB(input, nextBatch);
        throw new CustomError(400, 'Unsupported connection type');
      } finally {
        if (id) await invoke('finish_import', { id });
      }
    },

    async restoreToElasticsearch(input: RestoreInput, nextBatch: NextBatch) {
      const client = loadHttpClient(input.connection as ElasticsearchConnection);
      const fileType = input.restoreFile.split('.').pop();
      const bulkSize = 1000;

      const parseCsvLine = (line: string): Array<string | null> => {
        const result: Array<string | null> = [];
        let current = '';
        let inQuotes = false;
        let hasQuotes = false;

        for (let i = 0; i < line.length; i++) {
          const char = line[i];
          const nextChar = line[i + 1];

          if (char === '"') {
            hasQuotes = true;
            if (inQuotes && nextChar === '"') {
              current += '"';
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if (char === ',' && !inQuotes) {
            result.push(hasQuotes ? current : current === '' ? null : current);
            current = '';
            hasQuotes = false;
          } else {
            current += char;
          }
        }
        result.push(hasQuotes ? current : current === '' ? null : current);
        return result;
      };

      try {
        const fileInfo = await sourceFileApi.getFileInfo(input.restoreFile);

        this.restoreProgress = {
          complete: 0,
          total: fileInfo.totalLines,
          inserted: 0,
          updated: 0,
          skipped: 0,
        };
        this.syncImportProgressToTask();

        if (fileType === 'json') {
          const data = await sourceFileApi.readFile(input.restoreFile);

          const jsonArrays: string[] = [];
          let depth = 0;
          let currentArray = '';

          for (let i = 0; i < data.length; i++) {
            const char = data[i];
            currentArray += char;

            if (char === '[') {
              depth++;
            } else if (char === ']') {
              depth--;
              if (depth === 0 && currentArray.trim()) {
                jsonArrays.push(currentArray.trim());
                currentArray = '';
              }
            }
          }

          const allHits: Array<{
            _index?: string;
            _id: string;
            _score?: number;
            _source?: unknown;
            sort?: unknown[];
            [key: string]: unknown;
          }> = [];

          for (const jsonArray of jsonArrays) {
            try {
              const hits = jsonify.parse(jsonArray);
              if (Array.isArray(hits)) {
                allHits.push(...hits);
              }
            } catch (_e) {
              // silently skip invalid JSON entries
            }
          }

          if (this.restoreProgress) {
            this.restoreProgress.total = allHits.length;
            this.syncImportProgressToTask();
          }

          for (let i = 0; i < allHits.length; i += bulkSize) {
            const action =
              this.importIsNewCollection || this.importStrategy !== 'append' ? 'index' : 'create';
            const bulkData = allHits
              .slice(i, i + bulkSize)
              .flatMap(hit => {
                const { _id, _source, _index, _score, sort: _sort, ...otherFields } = hit;
                return [{ [action]: { _index: input.index, _id } }, _source || otherFields];
              })
              .map(item => jsonify.stringify(item));

            const stats = await bulkRequest(client, bulkData, nextBatch);

            if (this.restoreProgress) {
              this.restoreProgress.complete += bulkData.length / 2;
              this.restoreProgress.inserted += stats.inserted;
              this.restoreProgress.updated += stats.updated;
              this.restoreProgress.skipped += stats.skipped;
              this.syncImportProgressToTask();
            }
          }
        } else if (fileType === 'jsonl' || fileType === 'csv') {
          let headers: Array<string | null> = [];
          let isFirstBatch = true;
          let accumulatedBulkLines: string[] = [];

          await sourceFileApi.streamFileLines(input.restoreFile, bulkSize, async batch => {
            const action =
              this.importIsNewCollection || this.importStrategy !== 'append' ? 'index' : 'create';
            let bulkLines: string[] = [];

            if (fileType === 'jsonl') {
              bulkLines = batch.lines.flatMap(line => {
                try {
                  const doc = jsonify.parse(line);
                  const { _id, ...source } = doc;

                  const actionMeta: { _index: string; _id?: string } = { _index: input.index };
                  if (_id) {
                    actionMeta._id = _id;
                  }

                  return [jsonify.stringify({ [action]: actionMeta }), jsonify.stringify(source)];
                } catch {
                  return [];
                }
              });
            } else if (fileType === 'csv') {
              let csvLines = batch.lines;

              if (isFirstBatch) {
                headers = parseCsvLine(csvLines[0] || '');
                isFirstBatch = false;
                csvLines = csvLines.slice(1);
              }

              bulkLines = csvLines.flatMap(line => {
                if (!line.trim()) return [];

                const values = parseCsvLine(line);
                const body = headers.reduce(
                  (acc, header, index) => {
                    if (header === null) return acc;

                    let value = values[index];

                    if (value === null || value === undefined) {
                      return acc;
                    }

                    if (typeof value === 'string') {
                      try {
                        value = jsonify.parse(value);
                      } catch (_e) {
                        // silently skip invalid JSON entries
                      }
                    }

                    acc[header] = value;
                    return acc;
                  },
                  {} as { [key: string]: unknown },
                );

                const { _id, ...source } = body as { _id?: string; [key: string]: unknown };

                return [
                  jsonify.stringify({ [action]: { _index: input.index, _id } }),
                  jsonify.stringify(source),
                ];
              });
            }

            accumulatedBulkLines.push(...bulkLines);

            while (accumulatedBulkLines.length >= bulkSize * 2) {
              const bulkChunk = accumulatedBulkLines.slice(0, bulkSize * 2);
              accumulatedBulkLines = accumulatedBulkLines.slice(bulkSize * 2);

              const stats = await bulkRequest(client, bulkChunk, nextBatch);

              if (this.restoreProgress) {
                this.restoreProgress.complete += bulkChunk.length / 2;
                this.restoreProgress.inserted += stats.inserted;
                this.restoreProgress.updated += stats.updated;
                this.restoreProgress.skipped += stats.skipped;
                this.syncImportProgressToTask();
              }
            }
          });

          if (accumulatedBulkLines.length > 0) {
            const stats = await bulkRequest(client, accumulatedBulkLines, nextBatch);

            if (this.restoreProgress) {
              this.restoreProgress.complete += accumulatedBulkLines.length / 2;
              this.restoreProgress.inserted += stats.inserted;
              this.restoreProgress.updated += stats.updated;
              this.restoreProgress.skipped += stats.skipped;
              this.syncImportProgressToTask();
            }
          }
        } else {
          throw new CustomError(400, 'Unsupported file type');
        }
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async restoreToDynamoDB(input: RestoreInput, nextBatch: NextBatch) {
      const strategy = this.importStrategy;
      const dynamoConnection = input.connection as DynamoDBConnection;
      const tableName = input.index;
      const tableSummary = findTable(dynamoConnection, tableName);
      const fileType = input.restoreFile.split('.').pop();

      const parseCsvLine = (line: string): Array<string | null> => {
        const result: Array<string | null> = [];
        let current = '';
        let inQuotes = false;
        let hasQuotes = false;

        for (let i = 0; i < line.length; i++) {
          const char = line[i];
          const nextChar = line[i + 1];

          if (char === '"') {
            hasQuotes = true;
            if (inQuotes && nextChar === '"') {
              current += '"';
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if (char === ',' && !inQuotes) {
            result.push(hasQuotes ? current : current === '' ? null : current);
            current = '';
            hasQuotes = false;
          } else {
            current += char;
          }
        }
        result.push(hasQuotes ? current : current === '' ? null : current);
        return result;
      };

      try {
        const fileInfo = await sourceFileApi.getFileInfo(input.restoreFile);

        this.restoreProgress = {
          complete: 0,
          total: fileInfo.totalLines,
          inserted: 0,
          updated: 0,
          skipped: 0,
        };
        this.syncImportProgressToTask();

        let tableInfo: DynamoDBTableInfo | null = null;
        let attributeTypeMap: Map<string, string> | undefined;
        try {
          tableInfo = await dynamoApi.describeTable(dynamoConnection, tableName);
          if (tableInfo?.attributeDefinitions) {
            attributeTypeMap = new Map<string, string>();
            for (const attr of tableInfo.attributeDefinitions) {
              attributeTypeMap.set(attr.attributeName, attr.attributeType);
            }
          }
        } catch (_e) {
          // silently skip table info fetch errors
        }

        const batchSize = 25;
        const fileBatchSize = 1000;
        const partitionKeyName = tableSummary?.partitionKey?.name ?? tableInfo?.partitionKey?.name;
        const sortKeyName = tableSummary?.sortKey?.name ?? tableInfo?.sortKey?.name;

        if (!partitionKeyName) {
          throw new CustomError(400, `Table ${tableName} has no partition key metadata`);
        }

        const writeItemBatch = async (
          writeBatch: Array<{
            attributes: Array<{
              key: string;
              value: string | number | boolean | null;
              type: string;
            }>;
          }>,
        ) => {
          const result = await dynamoApi.batchWriteItems(dynamoConnection, tableName, writeBatch, {
            skipExisting: strategy === 'append',
            partitionKey: partitionKeyName,
            importBatch: await nextBatch(writeBatch[0], partitionKeyName),
          });
          if (this.restoreProgress) {
            this.restoreProgress.inserted += result.inserted;
            this.restoreProgress.skipped += result.skipped;
          }
          this.syncImportProgressToTask();
          if (result.errorCount || result.unprocessedCount || result.errors?.length)
            throw new CustomError(
              409,
              `Import stopped. ${result.errorCount || result.errors?.length || 0} invalid, ${result.unprocessedCount || 0} unprocessed. Check the target before retrying.`,
            );
        };

        const convertItemToAttributes = (
          item: Record<string, unknown>,
        ): {
          attributes: Array<{ key: string; value: string | number | boolean | null; type: string }>;
        } | null => {
          if (!item || Object.keys(item).length === 0) {
            return null;
          }

          const attributes = Object.entries(item)
            .filter(([key, value]) => {
              if (key === partitionKeyName || (sortKeyName && key === sortKeyName)) {
                return value !== null && value !== undefined;
              }
              return value !== null && value !== undefined;
            })
            .map(([key, value]) => {
              let typedValue = value;
              let type = this.inferDynamoDBType(value);

              if (attributeTypeMap && attributeTypeMap.has(key)) {
                const schemaType = attributeTypeMap.get(key);
                if (schemaType === 'N') {
                  if (typeof value === 'string') {
                    if (value === '' || value.trim() === '') {
                      return null;
                    }
                    const numValue = Number(value);
                    if (!isNaN(numValue)) {
                      typedValue = numValue;
                      type = 'N';
                    } else {
                      return null;
                    }
                  } else if (typeof value === 'number') {
                    typedValue = value;
                    type = 'N';
                  }
                } else if (schemaType === 'S') {
                  if (typeof value !== 'string') {
                    typedValue = String(value);
                  }
                  type = 'S';
                } else if (schemaType) {
                  type = schemaType;
                }
              }

              return {
                key: key,
                value: typedValue as string | number | boolean | null,
                type: type,
              };
            })
            .filter(
              (
                attr,
              ): attr is { key: string; value: string | number | boolean | null; type: string } =>
                attr !== null,
            );

          const hasPartitionKey = attributes.some(attr => attr.key === partitionKeyName);
          const hasSortKey = !sortKeyName || attributes.some(attr => attr.key === sortKeyName);

          if (attributes.length > 0 && hasPartitionKey && hasSortKey) {
            return { attributes };
          }
          return null;
        };

        if (fileType === 'json') {
          const data = await sourceFileApi.readFile(input.restoreFile);
          const parsed = jsonify.parse(data);
          const allItems: Array<Record<string, unknown>> = Array.isArray(parsed)
            ? parsed
            : [parsed];

          if (this.restoreProgress) {
            this.restoreProgress.total = allItems.length;
          }
          this.syncImportProgressToTask();

          const batchPayload = allItems
            .map(item => convertItemToAttributes(item))
            .filter((payload): payload is NonNullable<typeof payload> => payload !== null);

          if (this.restoreProgress) {
            this.restoreProgress.skipped += allItems.length - batchPayload.length;
          }
          this.syncImportProgressToTask();

          for (let i = 0; i < batchPayload.length; i += batchSize) {
            const writeBatch = batchPayload.slice(i, i + batchSize);
            await writeItemBatch(writeBatch);
            if (this.restoreProgress) {
              this.restoreProgress.complete += writeBatch.length;
            }
            this.syncImportProgressToTask();
          }
        } else if (fileType === 'jsonl' || fileType === 'csv') {
          let headers: Array<string | null> = [];
          let isFirstBatch = true;
          let accumulatedItems: Array<{
            attributes: Array<{
              key: string;
              value: string | number | boolean | null;
              type: string;
            }>;
          }> = [];

          await sourceFileApi.streamFileLines(input.restoreFile, fileBatchSize, async batch => {
            let items: Array<Record<string, unknown>>;

            if (fileType === 'jsonl') {
              items = batch.lines
                .map(line => {
                  try {
                    return jsonify.parse(line);
                  } catch {
                    return null;
                  }
                })
                .filter(Boolean) as Array<Record<string, unknown>>;
            } else {
              const csvLines = isFirstBatch ? batch.lines.slice(1) : batch.lines;
              if (isFirstBatch) {
                headers = parseCsvLine(batch.lines[0] || '');
                isFirstBatch = false;
              }

              items = csvLines.map(line => {
                const values = parseCsvLine(line);
                return headers.reduce(
                  (acc, header, index) => {
                    if (header === null) return acc;

                    let value: unknown = values[index];

                    if (value === null || value === undefined) {
                      return acc;
                    }

                    if (typeof value === 'string') {
                      try {
                        value = jsonify.parse(value);
                      } catch (_e) {
                        // silently skip invalid JSON entries
                      }
                    }
                    acc[header] = value;
                    return acc;
                  },
                  {} as Record<string, unknown>,
                );
              });
            }

            const batchPayload = items
              .map(item => convertItemToAttributes(item))
              .filter((payload): payload is NonNullable<typeof payload> => payload !== null);

            if (this.restoreProgress) {
              this.restoreProgress.skipped += items.length - batchPayload.length;
            }
            this.syncImportProgressToTask();

            accumulatedItems = [...accumulatedItems, ...batchPayload];

            while (accumulatedItems.length >= batchSize) {
              const writeBatch = accumulatedItems.slice(0, batchSize);
              accumulatedItems = accumulatedItems.slice(batchSize);
              await writeItemBatch(writeBatch);
            }

            if (this.restoreProgress) {
              this.restoreProgress.complete += batch.lines.length;
            }
            this.syncImportProgressToTask();
          });

          if (accumulatedItems.length > 0) {
            await writeItemBatch(accumulatedItems);
          }
        } else {
          throw new CustomError(400, 'Unsupported file type');
        }
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async restoreToMongoDB(input: RestoreInput, nextBatch: NextBatch) {
      const mongoConnection = input.connection as MongoDBConnection;
      const collectionName = input.index;
      const fileType = input.restoreFile.split('.').pop()?.toLowerCase();

      const parseCsvLine = (line: string): Array<string | null> => {
        const result: Array<string | null> = [];
        let current = '';
        let inQuotes = false;
        let hasQuotes = false;

        for (let i = 0; i < line.length; i++) {
          const char = line[i];
          const nextChar = line[i + 1];

          if (char === '"') {
            hasQuotes = true;
            if (inQuotes && nextChar === '"') {
              current += '"';
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if (char === ',' && !inQuotes) {
            result.push(hasQuotes ? current : current === '' ? null : current);
            current = '';
            hasQuotes = false;
          } else {
            current += char;
          }
        }
        result.push(hasQuotes ? current : current === '' ? null : current);
        return result;
      };

      const config: MongoConnectionConfig = {
        id: mongoConnection.id,
        revision: mongoConnection.revision,
        host: mongoConnection.host,
        port: mongoConnection.port,
        auth: mongoConnection.auth,
        database: this.importDatabase || mongoConnection.activeDatabase || mongoConnection.database,
        tls: mongoConnection.tls,
      };

      const mongoBatchSize = 500;
      const fileBatchSize = 1000;

      try {
        const fileInfo = await sourceFileApi.getFileInfo(input.restoreFile);

        this.restoreProgress = {
          complete: 0,
          total: fileInfo.totalLines,
          inserted: 0,
          updated: 0,
          skipped: 0,
        };
        this.syncImportProgressToTask();

        const upsert = this.importStrategy !== 'append';
        const writeDocuments = async (documents: string[]) => {
          const batch = await nextBatch(documents[0], undefined, config.database ?? 'test');
          const result = await mongoApi.importDocuments(
            config,
            collectionName,
            documents,
            upsert,
            mongoConnection.sshTunnel,
            batch,
          );
          if (result.error) throw new CustomError(500, result.error);
          return result;
        };

        if (fileType === 'json') {
          const data = await sourceFileApi.readFile(input.restoreFile);
          const parsed = jsonify.parse(data);
          const allDocs: Array<Record<string, unknown>> = Array.isArray(parsed) ? parsed : [parsed];

          if (this.restoreProgress) {
            this.restoreProgress.total = allDocs.length;
            this.syncImportProgressToTask();
          }

          for (let i = 0; i < allDocs.length; i += mongoBatchSize) {
            const batch = allDocs.slice(i, i + mongoBatchSize);
            const jsonStrings = batch.map(doc => jsonify.stringify(doc));
            const result = await writeDocuments(jsonStrings);

            if (this.restoreProgress) {
              this.restoreProgress.complete += batch.length;
              this.restoreProgress.inserted += result.inserted;
              this.restoreProgress.updated += result.updated;
              this.restoreProgress.skipped += result.skipped;
              this.syncImportProgressToTask();
            }
          }
        } else if (fileType === 'jsonl' || fileType === 'csv') {
          let headers: Array<string | null> = [];
          let isFirstBatch = true;
          let accumulatedDocs: string[] = [];
          let lineOffset = 0;

          await sourceFileApi.streamFileLines(input.restoreFile, fileBatchSize, async batch => {
            let docs: string[] = [];

            if (fileType === 'jsonl') {
              docs = batch.lines
                .map(line => {
                  lineOffset++;
                  try {
                    const doc = jsonify.parse(line) as Record<string, unknown>;
                    return jsonify.stringify(doc);
                  } catch {
                    this.importParseErrors = [
                      ...this.importParseErrors,
                      `Line ${lineOffset}: parse error`,
                    ];
                    return null;
                  }
                })
                .filter((d): d is string => d !== null);
            } else if (fileType === 'csv') {
              const csvLines = isFirstBatch ? batch.lines.slice(1) : batch.lines;
              if (isFirstBatch) {
                headers = parseCsvLine(batch.lines[0] || '');
                isFirstBatch = false;
                lineOffset++; // account for header line
              }

              docs = csvLines
                .map(line => {
                  lineOffset++;
                  if (!line.trim()) return null;
                  const values = parseCsvLine(line);
                  const doc = headers.reduce(
                    (acc, header, index) => {
                      if (header === null) return acc;
                      let value: unknown = values[index];
                      if (value === null || value === undefined) return acc;
                      if (typeof value === 'string') {
                        try {
                          value = jsonify.parse(value);
                        } catch {
                          // keep original string value
                        }
                      }
                      acc[header] = value;
                      return acc;
                    },
                    {} as Record<string, unknown>,
                  );
                  if (Object.keys(doc).length === 0) {
                    this.importParseErrors = [
                      ...this.importParseErrors,
                      `Line ${lineOffset}: parse error`,
                    ];
                    return null;
                  }
                  return jsonify.stringify(doc);
                })
                .filter((d): d is string => d !== null);
            }

            if (this.restoreProgress) {
              this.restoreProgress.skipped += batch.lines.length - docs.length;
              this.syncImportProgressToTask();
            }

            accumulatedDocs = [...accumulatedDocs, ...docs];

            while (accumulatedDocs.length >= mongoBatchSize) {
              const sendBatch = accumulatedDocs.slice(0, mongoBatchSize);
              accumulatedDocs = accumulatedDocs.slice(mongoBatchSize);

              const result = await writeDocuments(sendBatch);

              if (this.restoreProgress) {
                this.restoreProgress.complete += sendBatch.length;
                this.restoreProgress.inserted += result.inserted;
                this.restoreProgress.updated += result.updated;
                this.restoreProgress.skipped += result.skipped;
                this.syncImportProgressToTask();
              }
            }

            if (this.restoreProgress) {
              this.restoreProgress.complete += batch.lines.length;
              this.syncImportProgressToTask();
            }
          });

          if (accumulatedDocs.length > 0) {
            const result = await writeDocuments(accumulatedDocs);

            if (this.restoreProgress) {
              this.restoreProgress.complete += accumulatedDocs.length;
              this.restoreProgress.inserted += result.inserted;
              this.restoreProgress.updated += result.updated;
              this.restoreProgress.skipped += result.skipped;
              this.syncImportProgressToTask();
            }
          }
        } else {
          throw new CustomError(400, 'Unsupported file type');
        }
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    inferDynamoDBType(value: unknown): string {
      if (typeof value === 'string') return 'S';
      if (typeof value === 'number') return 'N';
      if (typeof value === 'boolean') return 'BOOL';
      if (value === null) return 'NULL';
      if (Array.isArray(value)) return 'L';
      if (typeof value === 'object') return 'M';
      return 'S'; // Default to string
    },

    // ==================== Enhanced Import Actions ====================
    async selectImportDataFile() {
      try {
        const selected = await open({
          multiple: false,
          directory: false,
          filters: [
            {
              name: 'Data Files',
              extensions: ['csv', 'json', 'jsonl'],
            },
          ],
        });
        if (selected) {
          this.importDataFile = selected as string;
          // Clear previous validation errors when selecting a new file
          this.importValidationErrors = [];
          this.validateImportStep2();

          // Parse data file to validate structure
          await this.parseDataFileStructure();
        }
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async parseDataFileStructure() {
      if (!this.importDataFile) return;

      try {
        const fileType = this.importDataFile.split('.').pop()?.toLowerCase() || 'json';
        const data = await sourceFileApi.readFile(this.importDataFile);

        let sampleDoc: Record<string, unknown> | null = null;

        if (fileType === 'json') {
          try {
            const parsed = jsonify.parse(data);
            if (Array.isArray(parsed) && parsed.length > 0) {
              sampleDoc = parsed[0];
            } else if (typeof parsed === 'object') {
              sampleDoc = parsed;
            }
          } catch {
            // If JSON parsing fails, try JSONL format (common for exported data)
            const lines = data.split('\n').filter((line: string) => line.trim());
            if (lines.length > 0) {
              sampleDoc = jsonify.parse(lines[0]);
            }
          }
        } else if (fileType === 'jsonl') {
          const lines = data.split('\n').filter((line: string) => line.trim());
          if (lines.length > 0) {
            sampleDoc = jsonify.parse(lines[0]);
          }
        } else if (fileType === 'csv') {
          // Note: Basic CSV parsing - complex CSV with quoted commas may not parse correctly
          const lines = data.split('\n').filter((line: string) => line.trim());
          if (lines.length > 1) {
            const headers = lines[0].split(',').map((h: string) => h.trim().replace(/^"|"$/g, ''));
            const values = lines[1].split(',').map((v: string) => v.trim().replace(/^"|"$/g, ''));
            sampleDoc = {};
            headers.forEach((header: string, idx: number) => {
              sampleDoc![header] = values[idx] || '';
            });
          }
        }

        if (sampleDoc) {
          // Extract field structure from sample document
          const dataFields = this.extractFieldsFromObject(sampleDoc);
          this.importFields = dataFields.map(f => ({
            name: f.name,
            type: f.type,
            sampleValue: String(f.value).substring(0, 50),
          }));

          // Validate data structure for DynamoDB imports (both new and existing collections)
          if (this.importConnection && this.importConnection.type === DatabaseType.DYNAMODB) {
            await this.validateDataStructureForDynamoDB(data, fileType);
          } else if (this.importConnection && this.importConnection.type === DatabaseType.MONGODB) {
            // MongoDB is schema-less, no data structure validation needed
          }

          // Only build schema comparison if there are no validation errors
          if (this.importValidationErrors.length === 0) {
            await this.buildSchemaComparison();
          } else {
            // Clear schema fields when validation errors exist
            this.importSchemaFields = [];
          }
        }
      } catch {
        this.importValidationErrors.push({ key: 'import.failedToParseDataFile' });
      } finally {
        // Always revalidate after parsing completes
        this.validateImportStep2();
        this.validateImportStep3();
      }
    },

    async validateDataStructureForDynamoDB(data: string, fileType: string) {
      const dynamoConnection = this.importConnection as DynamoDBConnection;
      const tableSummary = findTable(dynamoConnection, this.importTargetIndex);
      const partitionKeyName = tableSummary?.partitionKey?.name;
      if (!partitionKeyName) return;
      const invalidItems: Array<{ index: number; reason: string }> = [];

      try {
        let items: Array<Record<string, unknown>> = [];

        if (fileType === 'json') {
          const parsed = jsonify.parse(data);
          items = Array.isArray(parsed) ? parsed : [parsed];
        } else if (fileType === 'jsonl') {
          const lines = data.split('\n').filter(line => line.trim());
          items = lines
            .map(line => {
              try {
                return jsonify.parse(line);
              } catch {
                return null;
              }
            })
            .filter(Boolean) as Array<Record<string, unknown>>;
        } else if (fileType === 'csv') {
          const lines = data.split('\n').filter(line => line.trim());
          if (lines.length > 1) {
            const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
            items = lines.slice(1).map(line => {
              const values = line.split(',');
              return headers.reduce(
                (acc, header, index) => {
                  acc[header] = values[index] || '';
                  return acc;
                },
                {} as Record<string, unknown>,
              );
            });
          }
        }

        // Validate each item has the required partition key
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (!item || Object.keys(item).length === 0) {
            invalidItems.push({
              index: i + 1,
              reason: 'Item is empty',
            });
            continue;
          }

          if (
            !(partitionKeyName in item) ||
            item[partitionKeyName] === null ||
            item[partitionKeyName] === undefined ||
            (typeof item[partitionKeyName] === 'string' && item[partitionKeyName] === '')
          ) {
            invalidItems.push({
              index: i + 1,
              reason: `Missing required partition key: ${partitionKeyName}`,
            });
          }
        }

        // Add validation errors if found
        if (invalidItems.length > 0) {
          const errorDetails =
            invalidItems
              .slice(0, 5)
              .map(item => `Row ${item.index}: ${item.reason}`)
              .join(', ') +
            (invalidItems.length > 5 ? `, and ${invalidItems.length - 5} more` : '');
          this.importValidationErrors.push({
            key: 'import.invalidItemsFound',
            params: { count: String(invalidItems.length) },
          });
          this.importValidationErrors.push({ key: '', rawText: errorDetails });
        }
      } catch (error) {
        this.importValidationErrors.push({
          key: 'import.failedToValidateData',
          params: { error: get(error, 'message', 'Unknown error') },
        });
      }
    },

    extractFieldsFromObject(
      obj: Record<string, unknown>,
      prefix = '',
    ): Array<{ name: string; type: string; value: unknown }> {
      const fields: Array<{ name: string; type: string; value: unknown }> = [];

      // Only extract root-level fields for simplicity
      if (prefix) {
        return fields;
      }

      for (const [key, value] of Object.entries(obj)) {
        const fieldName = key;
        const fieldType = this.inferFieldType(value);
        fields.push({ name: fieldName, type: fieldType, value });
      }

      return fields;
    },

    inferFieldType(value: unknown): string {
      if (value === null || value === undefined) return 'NULL';
      if (typeof value === 'string') {
        // Try to detect if it's a date
        if (/^\d{4}-\d{2}-\d{2}/.test(value)) return 'DATE';
        return 'TEXT';
      }
      if (typeof value === 'number') {
        return Number.isInteger(value) ? 'INTEGER' : 'FLOAT';
      }
      if (typeof value === 'boolean') return 'BOOLEAN';
      if (Array.isArray(value)) return 'ARRAY';
      if (typeof value === 'object') return 'OBJECT';
      return 'TEXT';
    },

    async buildSchemaComparison() {
      this.importSchemaFields = [];

      if (this.importIsNewCollection) {
        // New collection: compare data fields with metadata schema
        if (this.importMetadata?.schema?.properties) {
          const metadataFields = Object.entries(this.importMetadata.schema.properties);
          const dataFieldNames = this.importFields.map(f => f.name);

          for (const [fieldName, fieldInfo] of metadataFields) {
            const dataField = this.importFields.find(f => f.name === fieldName);
            const fieldType = (fieldInfo as { type?: string }).type || 'unknown';

            this.importSchemaFields.push({
              name: fieldName,
              sourceType: fieldType.toUpperCase(),
              targetType: dataField?.type || '-',
              matched: dataFieldNames.includes(fieldName),
              exclude: false,
            });
          }

          // Add fields that are in data but not in metadata
          for (const dataField of this.importFields) {
            if (!this.importSchemaFields.find(f => f.name === dataField.name)) {
              this.importSchemaFields.push({
                name: dataField.name,
                sourceType: dataField.type,
                targetType: '-',
                matched: false,
                exclude: false,
              });
            }
          }
        } else {
          // No metadata schema, just use data fields
          for (const dataField of this.importFields) {
            this.importSchemaFields.push({
              name: dataField.name,
              sourceType: dataField.type,
              targetType: dataField.type,
              matched: true,
              exclude: false,
            });
          }
        }
      } else {
        // Existing collection: compare data fields with existing table schema
        const existingSchema = await this.fetchExistingCollectionSchema();

        if (existingSchema) {
          const dataFieldNames = this.importFields.map(f => f.name);

          for (const [fieldName, fieldType] of Object.entries(existingSchema)) {
            const dataField = this.importFields.find(f => f.name === fieldName);

            this.importSchemaFields.push({
              name: fieldName,
              sourceType: dataField?.type || '-',
              targetType: String(fieldType).toUpperCase(),
              matched: dataFieldNames.includes(fieldName),
              exclude: false,
            });
          }

          // Add fields that are in data but not in existing schema
          // Exclude _id for Elasticsearch as it's a system field
          for (const dataField of this.importFields) {
            if (
              !this.importSchemaFields.find(f => f.name === dataField.name) &&
              !(
                this.importConnection &&
                isSearchConnection(this.importConnection) &&
                dataField.name === '_id'
              )
            ) {
              this.importSchemaFields.push({
                name: dataField.name,
                sourceType: dataField.type,
                targetType: '-',
                matched: false,
                exclude: false,
              });
            }
          }
        } else {
          // No existing schema available, just use data fields
          for (const dataField of this.importFields) {
            this.importSchemaFields.push({
              name: dataField.name,
              sourceType: dataField.type,
              targetType: dataField.type,
              matched: true,
              exclude: false,
            });
          }
        }
      }

      this.validateImportStep3();
    },

    async fetchExistingCollectionSchema(): Promise<Record<string, string> | null> {
      if (!this.importConnection || !this.importTargetIndex) return null;

      if (isSearchConnection(this.importConnection)) {
        const client = loadHttpClient(this.importConnection as SearchConnection);

        const response = await client.get<{
          [index: string]: { mappings: { properties?: Record<string, { type?: string }> } };
        }>(`/${this.importTargetIndex}/_mapping`);

        const indexData = response[this.importTargetIndex];
        if (indexData?.mappings?.properties) {
          const schema: Record<string, string> = {};
          for (const [fieldName, fieldInfo] of Object.entries(indexData.mappings.properties)) {
            schema[fieldName] = fieldInfo.type || 'unknown';
          }
          return schema;
        }

        // If no properties found, return empty schema (valid for empty index)
        return {};
      } else if (this.importConnection.type === DatabaseType.DYNAMODB) {
        const dynamoConnection = this.importConnection as DynamoDBConnection;
        const tableInfo = await dynamoApi.describeTable(dynamoConnection, this.importTargetIndex);
        if (tableInfo?.attributeDefinitions) {
          const schema: Record<string, string> = {};
          for (const attr of tableInfo.attributeDefinitions) {
            schema[attr.attributeName] = attr.attributeType === 'N' ? 'NUMBER' : 'STRING';
          }
          return schema;
        }
      } else if (this.importConnection.type === DatabaseType.MONGODB) {
        const mongoConnection = this.importConnection as MongoDBConnection;
        try {
          const samples = await mongoApi.sampleDocuments(
            mongoConnection,
            this.importTargetIndex,
            1,
          );
          if (samples && samples.length > 0) {
            const schema: Record<string, string> = {};
            for (const [key, value] of Object.entries(samples[0])) {
              const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
              schema[key] = type.toUpperCase();
            }
            return schema;
          }
        } catch {
          // MongoDB schema inference may fail; return null
        }
      }
      return null;
    },

    async selectImportMetadataFile() {
      try {
        const selected = await open({
          multiple: false,
          directory: false,
          filters: [
            {
              name: 'Metadata File',
              extensions: ['json'],
            },
          ],
        });
        if (selected) {
          this.importMetadataFile = selected as string;
          await this.loadImportMetadata();
        }
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async loadImportMetadata() {
      if (!this.importMetadataFile) {
        this.importMetadata = null;
        this.importFields = [];
        this.importValidationErrors = [{ key: 'import.metadataFileRequired' }];
        this.validateImportStep2();
        return;
      }

      try {
        const content = await sourceFileApi.readFile(this.importMetadataFile);
        const metadata = jsonify.parse(content) as ImportMetadata;

        // Validate metadata structure
        const errors: { key: string; params?: Record<string, string> }[] = [];

        if (!metadata.version) {
          errors.push({ key: 'import.missingSchemaVersion' });
        }

        if (!metadata.source?.dbType) {
          errors.push({ key: 'import.missingDbType' });
        }

        if (!metadata.export?.dataFile) {
          errors.push({ key: 'import.missingDataFile' });
        }

        if (typeof metadata.export?.rowCount !== 'number') {
          errors.push({ key: 'import.missingRowCount' });
        }

        if (metadata.source?.dbType && this.importConnection) {
          const searchFamily = new Set(['elasticsearch', 'opensearch', 'easysearch']);
          const normalise = (t: string) =>
            searchFamily.has(t.toLowerCase()) ? 'search' : t.toLowerCase();
          if (normalise(metadata.source.dbType) !== normalise(this.importConnection.type)) {
            errors.push({
              key: 'import.dbTypeMismatch',
              params: {
                sourceType: metadata.source.dbType,
                targetType: this.importConnection.type,
              },
            });
          }
        }

        this.importValidationErrors = errors;

        if (errors.length === 0) {
          this.importMetadata = metadata;

          // Extract fields from schema
          if (metadata.schema?.properties) {
            this.importFields = Object.entries(metadata.schema.properties).map(
              ([name, config]) => ({
                name,
                type: ((config as { type?: string }).type || 'object').toUpperCase(),
                sampleValue: '',
              }),
            );
          }

          // Rebuild schema comparison if data file is already loaded and validation passes
          this.validateImportStep2();
          if (this.importDataFile && this.importValidationStatus.step2) {
            await this.buildSchemaComparison();
          }
        } else {
          this.importMetadata = null;
          this.importFields = [];
        }

        this.validateImportStep2();
      } catch (error) {
        this.importMetadata = null;
        this.importFields = [];
        this.importValidationErrors = [{ key: 'import.failedToParseMetadata' }];
        this.validateImportStep2();
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', 'Failed to parse metadata file')),
        );
      }
    },

    // Step 1: Target configured (connection + index selected)
    validateImportStep1() {
      this.importValidationStatus.step1 = !!(this.importConnection && this.importTargetIndex);
    },

    // Step 2: Source files ready (data file + metadata if new collection)
    validateImportStep2() {
      if (this.importIsNewCollection) {
        // New collection: need both metadata and data file
        this.importValidationStatus.step2 =
          !!this.importDataFile &&
          !!this.importMetadata &&
          this.importValidationErrors.length === 0;
      } else {
        // Existing collection: only need data file and no validation errors
        this.importValidationStatus.step2 =
          !!this.importDataFile && this.importValidationErrors.length === 0;
      }

      // Clear schema-related state if validation fails
      if (!this.importValidationStatus.step2) {
        this.importFields = [];
        this.importSchemaFields = [];
        this.importValidationStatus.step3 = false;
      } else if (this.importValidationErrors.length > 0) {
        // If there are validation errors, also fail step3
        this.importValidationStatus.step3 = false;
      }
    },

    // Step 3: Schema validated
    validateImportStep3() {
      // Step 3 is valid when schema comparison is done, there are schema fields, and no validation errors
      this.importValidationStatus.step3 =
        this.importSchemaFields.length > 0 && this.importValidationErrors.length === 0;
    },

    setImportConnection(connection: Connection | undefined) {
      this.importConnection = connection;
      this.importTargetIndex = '';
      this.importIsNewCollection = false;
      this.importExistingIndices = [];
      // Reset source files when connection changes
      this.importDataFile = '';
      this.importMetadataFile = '';
      this.importMetadata = null;
      this.importFields = [];
      this.importSchemaFields = [];
      this.validateImportStep1();
      this.validateImportStep2();
      this.validateImportStep3();
    },

    setImportTargetIndex(index: string, existingIndices: string[] = []) {
      this.importTargetIndex = index;
      this.importExistingIndices = existingIndices;
      // Check if this is an existing collection or new
      this.importIsNewCollection = index !== '' && !existingIndices.includes(index);
      // Reset source files when index changes
      this.importDataFile = '';
      this.importMetadataFile = '';
      this.importMetadata = null;
      this.importFields = [];
      this.importSchemaFields = [];
      this.validateImportStep1();
      this.validateImportStep2();
      this.validateImportStep3();
    },

    setImportStrategy(strategy: ImportStrategy) {
      this.importStrategy = strategy;
      // Reset progress when strategy changes
      this.restoreProgress = null;
    },

    toggleSchemaFieldExclude(fieldName: string) {
      const field = this.importSchemaFields.find(f => f.name === fieldName);
      if (field) {
        field.exclude = !field.exclude;
      }
    },

    clearImportDataFile() {
      this.importDataFile = '';
      this.importSchemaFields = [];
      this.validateImportStep2();
      this.validateImportStep3();
    },

    clearImportMetadataFile() {
      this.importMetadataFile = '';
      this.importMetadata = null;
      this.importFields = [];
      this.importSchemaFields = [];
      this.importValidationErrors = [];
      this.validateImportStep2();
      this.validateImportStep3();
    },

    async validateDatabaseCompatibility(): Promise<{ valid: boolean; errors: string[] }> {
      const errors: string[] = [];

      if (!this.importConnection) {
        errors.push('Connection is required for validation');
        return { valid: false, errors };
      }

      // For new collections with metadata
      if (this.importMetadata) {
        const searchFamily = new Set(['elasticsearch', 'opensearch', 'easysearch']);
        const normalise = (t: string) =>
          searchFamily.has(t.toLowerCase()) ? 'search' : t.toLowerCase();

        const sourceDbType = normalise(this.importMetadata.source.dbType);
        const targetDbType = normalise(this.importConnection.type);

        if (sourceDbType !== targetDbType) {
          errors.push(
            `Database type mismatch: source is ${this.importMetadata.source.dbType.toLowerCase()}, target is ${this.importConnection.type.toLowerCase()}`,
          );
        }

        return { valid: errors.length === 0, errors };
      }

      // For existing collections, validate against current schema
      if (!this.importIsNewCollection && this.importTargetIndex && this.importFields.length > 0) {
        // DynamoDB and MongoDB are schema-less, so skip schema validation for existing collections
        if (
          this.importConnection.type === DatabaseType.DYNAMODB ||
          this.importConnection.type === DatabaseType.MONGODB
        ) {
          return { valid: true, errors };
        }

        try {
          const existingSchema = await this.fetchExistingCollectionSchema();

          if (!existingSchema) {
            errors.push('Unable to fetch existing collection schema');
            return { valid: false, errors };
          }
          return { valid: true, errors };
        } catch (error) {
          errors.push(`Failed to validate schema: ${get(error, 'message', 'Unknown error')}`);
          return { valid: false, errors };
        }
      }

      return { valid: true, errors };
    },

    resetImportForm() {
      this.restoreProgress = null;
      this.restoreFile = '';
      this.importConnection = undefined;
      this.importDataFile = '';
      this.importMetadataFile = '';
      this.importMetadata = null;
      this.importTargetIndex = '';
      this.importIsNewCollection = false;
      this.importExistingIndices = [];
      this.importStrategy = 'append';
      this.importFields = [];
      this.importSchemaFields = [];
      this.importSchemaOverrides = {};
      this.importCreationOptions = {
        shards: 1,
        replicas: 1,
        billingMode: 'PAY_PER_REQUEST',
        readCapacity: 5,
        writeCapacity: 5,
      };
      this.importCreationPhase = 'idle';
      this.importCreationError = null;
      this.importParseErrors = [];
      this.importValidationStatus = {
        step1: false,
        step2: false,
        step3: false,
      };
      this.importValidationErrors = [];
    },

    async createTargetCollection() {
      if (!this.importConnection || !this.importTargetIndex) {
        throw new CustomError(400, 'Connection and target index are required');
      }
      this.importCreationPhase = 'creating';
      this.importCreationError = null;

      try {
        if (isSearchConnection(this.importConnection)) {
          const mappingBody = buildEsMappingBody(this.importMetadata, this.importSchemaOverrides);
          await esApi.createIndex(this.importConnection as SearchConnection, {
            indexName: this.importTargetIndex,
            shards: this.importCreationOptions.shards,
            replicas: this.importCreationOptions.replicas,
            body: mappingBody,
          });
        } else if (this.importConnection.type === DatabaseType.DYNAMODB) {
          const schema = this.importMetadata?.schema as
            | {
                keySchema?: Array<{ attributeName: string; keyType: string }>;
                attributeDefinitions?: Array<{ attributeName: string; attributeType: string }>;
              }
            | undefined;
          const keySchema = schema?.keySchema;
          const attrDefs = schema?.attributeDefinitions;
          const hashKey = keySchema?.find(k => k.keyType.toUpperCase() === 'HASH');
          const rangeKey = keySchema?.find(k => k.keyType.toUpperCase() === 'RANGE');

          if (!hashKey) {
            throw new CustomError(400, 'No partition key found in metadata schema');
          }

          const hashAttr = attrDefs?.find(a => a.attributeName === hashKey.attributeName);
          const rangeAttr = rangeKey
            ? attrDefs?.find(a => a.attributeName === rangeKey.attributeName)
            : undefined;

          await dynamoApi.createTable(this.importConnection as DynamoDBConnection, {
            tableName: this.importTargetIndex,
            partitionKey: {
              name: hashKey.attributeName,
              type: (hashAttr?.attributeType ?? 'S') as 'S' | 'N' | 'B',
            },
            sortKey:
              rangeKey && rangeAttr
                ? {
                    name: rangeKey.attributeName,
                    type: rangeAttr.attributeType as 'S' | 'N' | 'B',
                  }
                : undefined,
            billingMode: this.importCreationOptions.billingMode,
            readCapacity: this.importCreationOptions.readCapacity,
            writeCapacity: this.importCreationOptions.writeCapacity,
          });
        } else if (this.importConnection.type === DatabaseType.MONGODB) {
          const mongoConnection = this.importConnection as MongoDBConnection;
          const result = await mongoApi.createCollection(
            mongoConnection,
            this.importDatabase || mongoConnection.activeDatabase || mongoConnection.database || '',
            this.importTargetIndex,
          );
          if (result.error) {
            throw new CustomError(500, result.error || 'Failed to create MongoDB collection');
          }
        }
      } catch (error) {
        this.importCreationPhase = 'error';
        this.importCreationError = get(
          error,
          'details',
          get(error, 'message', 'Failed to create collection'),
        );
        throw error;
      }
    },

    async executeImport() {
      if (!this.importConnection || !this.importTargetIndex || !this.importDataFile) {
        throw new CustomError(400, 'Import configuration is incomplete');
      }

      const selected = this.importConnection;
      const target = this.importTargetIndex;
      const file = this.importDataFile;
      const current = () =>
        selected === this.importConnection &&
        target === this.importTargetIndex &&
        file === this.importDataFile;
      if (selected.readOnly)
        throw new CustomError(403, lang.global.t('connection.safety.readOnlyHelp'));
      const compatibility = await this.validateDatabaseCompatibility();
      if (!current()) throw new CustomError(409, 'Import target changed.');
      if (!compatibility.valid) {
        throw new CustomError(400, compatibility.errors.join('; '));
      }

      // Clear any previous parse errors
      this.importParseErrors = [];

      if (this.importIsNewCollection) {
        await this.createTargetCollection();
      }

      if (!current()) throw new CustomError(409, 'Import target changed.');
      this.importCreationPhase = 'importing';

      const restoreInput: RestoreInput = {
        connection: this.importConnection,
        index: this.importTargetIndex,
        restoreFile: this.importDataFile,
      };

      await this.restoreFromFile(restoreInput);
      this.importCreationPhase = 'done';

      if (this.importMetadata && this.restoreProgress) {
        const expectedCount = this.importMetadata.export.rowCount;
        const actualCount = this.restoreProgress.complete;

        if (actualCount !== expectedCount) {
          return {
            success: true,
            warning: `Row count mismatch: expected ${expectedCount}, imported ${actualCount}`,
          };
        }
      }

      return { success: true };
    },

    // ==================== Export Actions ====================
    async selectFolder() {
      try {
        this.folderPath = (await open({ recursive: true, directory: true })) as string;
        this.validateStep3();
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async checkFileExist(input: Omit<ExportInput, 'connection' | 'fields'>) {
      const filePath = `${input.exportFolder}/${input.exportFileName}.${input.exportFileType}`;
      try {
        return await sourceFileApi.exists(filePath);
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    validateStep1() {
      this.validationStatus.step1 = !!(this.connection && this.selectedIndex);
    },

    validateStep2() {
      this.validationStatus.step2 = this.fields.length > 0 && this.includedFields.length > 0;
    },

    validateStep3() {
      this.validationStatus.step3 = !!(this.folderPath && this.fileName && this.fileType);
    },

    setConnection(connection: Connection | undefined) {
      this.connection = connection;
      this.selectedIndex = '';
      this.fields = [];
      this.estimatedRows = null;
      this.estimatedSize = null;
      if (connection) {
        const dbType = connection.type.toLowerCase();
        const date = new Date().toISOString().slice(0, 10);
        this.fileName = `export-${dbType}-${date}-${ulid()}`;
      }
      this.validateStep1();
      this.validateStep2();
    },

    setSelectedIndex(index: string) {
      this.selectedIndex = index;
      this.fields = [];
      this.estimatedRows = null;
      this.estimatedSize = null;
      this.validateStep1();
      this.validateStep2();
    },

    setFields(fields: FieldInfo[]) {
      this.fields = fields;
      this.validateStep2();
    },

    toggleFieldInclusion(fieldName: string) {
      const field = this.fields.find(f => f.name === fieldName);
      if (field) {
        field.includeInExport = !field.includeInExport;
        this.validateStep2();
      }
    },

    setFileName(name: string) {
      this.fileName = name;
      this.validateStep3();
    },

    setFileType(type: FileType) {
      this.fileType = type;
      this.validateStep3();
    },

    setIncludeMetadata(value: boolean) {
      this.includeMetadata = value;
    },

    setExtraPath(path: string) {
      this.extraPath = path;
      this.validateStep3();
    },

    setFilterQuery(query: string) {
      this.filterQuery = query;
    },

    setSortQuery(query: string) {
      this.sortQuery = query;
    },

    setExportDatabase(db: string) {
      this.exportDatabase = db;
    },

    setImportDatabase(db: string) {
      this.importDatabase = db;
    },

    resetExportForm() {
      this.folderPath = '';
      this.extraPath = '';
      this.fileName = '';
      this.fileType = 'jsonl';
      this.exportProgress = null;
      this.connection = undefined;
      this.selectedIndex = '';
      this.fields = [];
      this.filterQuery = '';
      this.sortQuery = '';
      this.overwriteExisting = false;
      this.createDirectory = true;
      this.beautifyJson = true;
      this.includeMetadata = true;
      this.validationStatus = {
        step1: false,
        step2: false,
        step3: false,
      };
      this.estimatedRows = null;
      this.estimatedSize = null;
      this.exportDatabase = '';
    },

    async fetchSchemaAndSamples() {
      if (!this.connection || !this.selectedIndex) {
        throw new CustomError(400, 'Connection and index are required');
      }

      if (isSearchConnection(this.connection)) {
        await this.fetchElasticsearchSchema();
      } else if (this.connection.type === DatabaseType.DYNAMODB) {
        await this.fetchDynamoDBSchema();
      } else if (this.connection.type === DatabaseType.MONGODB) {
        await this.fetchMongoDBSchema();
      } else {
        throw new CustomError(400, 'Unsupported connection type');
      }
    },

    async fetchElasticsearchSchema() {
      if (!this.connection || !this.selectedIndex) return;
      if (!isSearchConnection(this.connection)) return;

      const connection = this.connection;
      const index = this.selectedIndex;
      const client = loadHttpClient(connection);
      try {
        const schema = await exportMapping(client, connection, index);
        // Get sample documents
        const sampleResponse = await client.get<{
          hits: {
            hits: Array<{
              _id: string;
              _source: { [key: string]: unknown };
            }>;
          };
        }>(`/${index}/_search`, undefined, jsonify.stringify({ size: 1 }));

        const sampleDoc = sampleResponse.hits?.hits?.[0]?._source || {};
        const sampleId = sampleResponse.hits?.hits?.[0]?._id || '';

        const count = await exportCount(client, connection, index);
        if (this.connection !== connection || this.selectedIndex !== index) return;
        this.estimatedRows = count;
        const properties = schema?.mappings?.properties ?? {};
        const columns = Object.keys(properties).length
          ? properties
          : Object.fromEntries(
              Object.entries(sampleDoc).map(([name, value]) => [
                name,
                { type: typeof value === 'string' ? 'text' : typeof value },
              ]),
            );

        // Build fields array - only root-level fields for simplicity
        // First add _id as a special field
        const fields: FieldInfo[] = [
          {
            name: '_id',
            type: 'KEYWORD',
            sampleValue: sampleId,
            includeInExport: true,
          },
        ];

        // Then add fields from mappings (if any exist)
        fields.push(
          ...Object.entries(columns)
            .filter(([name]) => !name.includes('.')) // Only root-level fields
            .map(([name, config]) => {
              const type = (config as { type?: string }).type || 'object';
              let sampleValue = '';

              const value = sampleDoc[name];
              if (value !== undefined && value !== null) {
                if (typeof value === 'object') {
                  sampleValue = jsonify.stringify(value);
                  if (sampleValue.length > 50) {
                    sampleValue = sampleValue.substring(0, 47) + '...';
                  }
                } else {
                  sampleValue = String(value);
                  if (sampleValue.length > 50) {
                    sampleValue = sampleValue.substring(0, 47) + '...';
                  }
                }
              }

              return {
                name,
                type: type.toUpperCase(),
                sampleValue,
                includeInExport: true,
              };
            }),
        );

        this.fields = fields;
        this.validateStep2();

        // Estimate size (rough calculation)
        if (this.estimatedRows && sampleDoc) {
          const avgDocSize = JSON.stringify(sampleDoc).length;
          const totalBytes = avgDocSize * this.estimatedRows;
          this.estimatedSize = formatBytes(totalBytes);
        }

        return fields;
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async fetchDynamoDBSchema() {
      if (!this.connection || !this.selectedIndex) return;

      const dynamoConnection = this.connection as DynamoDBConnection;
      const tableName = this.selectedIndex;
      const tableSummary = findTable(dynamoConnection, tableName);
      const partitionKeyName = tableSummary?.partitionKey?.name;

      if (!partitionKeyName) {
        throw new CustomError(400, `Table ${tableName} has no partition key metadata`);
      }

      try {
        const tableInfo = await dynamoApi.describeTable(dynamoConnection, tableName);

        const queryResult = await dynamoApi.scanTable(dynamoConnection, {
          tableName,
          indexName: null,
          partitionKey: {
            name: partitionKeyName,
            value: null,
          },
          limit: 1,
        });

        const sampleDoc = queryResult.items?.[0] || {};

        // Estimate row count (DynamoDB doesn't provide exact count easily)
        // Use itemCount from table info if available
        this.estimatedRows = tableInfo.itemCount || null;

        // Build fields array from attribute definitions and sample document
        const attributeMap = new Map<string, string>();

        // Add known attribute definitions from table
        if (tableInfo.attributeDefinitions) {
          tableInfo.attributeDefinitions.forEach(attr => {
            attributeMap.set(attr.attributeName, attr.attributeType);
          });
        }

        // Merge with sample document to get all fields - only root-level fields for simplicity
        const allFields = new Set([...Array.from(attributeMap.keys()), ...Object.keys(sampleDoc)]);

        const fields: FieldInfo[] = Array.from(allFields)
          .filter(name => !name.includes('.')) // Only root-level fields
          .map(name => {
            const type = attributeMap.get(name) || 'S'; // Default to String
            let sampleValue = '';

            const value = sampleDoc[name];
            if (value !== undefined && value !== null) {
              if (typeof value === 'object') {
                sampleValue = jsonify.stringify(value);
                if (sampleValue.length > 50) {
                  sampleValue = sampleValue.substring(0, 47) + '...';
                }
              } else {
                sampleValue = String(value);
                if (sampleValue.length > 50) {
                  sampleValue = sampleValue.substring(0, 47) + '...';
                }
              }
            }

            return {
              name,
              type: type.toUpperCase(),
              sampleValue,
              includeInExport: true,
            };
          });

        this.fields = fields;
        this.validateStep2();

        // Estimate size (rough calculation)
        if (this.estimatedRows && Object.keys(sampleDoc).length > 0) {
          const avgDocSize = JSON.stringify(sampleDoc).length;
          const totalBytes = avgDocSize * this.estimatedRows;
          this.estimatedSize = formatBytes(totalBytes);
        }

        return fields;
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async fetchMongoDBSchema() {
      if (!this.connection || !this.selectedIndex) return;

      const mongoConnection = this.connection as MongoDBConnection;
      const collectionName = this.selectedIndex;

      try {
        const sampleDocs = await mongoApi.sampleDocuments(mongoConnection, collectionName, 100);

        if (!sampleDocs || sampleDocs.length === 0) {
          this.fields = [];
          this.estimatedRows = 0;
          this.estimatedSize = null;
          return [];
        }

        const sampleDoc = sampleDocs[0];

        // Get document count from collection stats
        try {
          const statsResult = await mongoApi.collectionStats(
            mongoConnection,
            this.exportDatabase || mongoConnection.activeDatabase || mongoConnection.database || '',
            collectionName,
          );
          if (statsResult.stats) {
            this.estimatedRows = statsResult.stats.count;
          }
        } catch {
          this.estimatedRows = null;
        }

        const fields: FieldInfo[] = Object.entries(sampleDoc)
          .filter(([name]) => !name.includes('.'))
          .map(([name, value]) => {
            let type: string;
            if (value === null) {
              type = 'null';
            } else if (Array.isArray(value)) {
              type = 'array';
            } else {
              type = typeof value;
            }

            let sampleValue = '';
            if (value !== undefined && value !== null) {
              if (typeof value === 'object') {
                sampleValue = jsonify.stringify(value);
                if (sampleValue.length > 50) {
                  sampleValue = sampleValue.substring(0, 47) + '...';
                }
              } else {
                sampleValue = String(value);
                if (sampleValue.length > 50) {
                  sampleValue = sampleValue.substring(0, 47) + '...';
                }
              }
            }

            return {
              name,
              type: type.toUpperCase(),
              sampleValue,
              includeInExport: true,
            };
          });

        this.fields = fields;
        this.validateStep2();

        if (sampleDoc) {
          const avgDocSize = JSON.stringify(sampleDoc).length;
          const totalBytes = avgDocSize * (this.estimatedRows || sampleDocs.length);
          this.estimatedSize = formatBytes(totalBytes);
        }

        return fields;
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async exportToFile(input: ExportInput): Promise<string> {
      // Reset progress at the start of each export
      this.exportProgress = null;

      if (isSearchConnection(input.connection)) {
        return await this.exportElasticsearchToFile(input);
      } else if (input.connection.type === DatabaseType.DYNAMODB) {
        return await this.exportDynamoDBToFile(input);
      } else if (input.connection.type === DatabaseType.MONGODB) {
        return await this.exportMongoDBToFile(input);
      } else {
        throw new CustomError(400, 'Unsupported connection type');
      }
    },

    syncExportProgressToTask() {
      if (this.activeExportTaskId && this.exportProgress) {
        this.updateTaskRuntime(this.activeExportTaskId, {
          complete: this.exportProgress.complete,
          total: this.exportProgress.total,
        });
      }
    },

    syncImportProgressToTask() {
      if (this.activeImportTaskId && this.restoreProgress) {
        this.updateTaskRuntime(this.activeImportTaskId, {
          complete: this.restoreProgress.complete,
          total: this.restoreProgress.total,
          inserted: this.restoreProgress.inserted,
          updated: this.restoreProgress.updated,
          skipped: this.restoreProgress.skipped,
        });
      }
    },

    async exportElasticsearchToFile(input: ExportInput): Promise<string> {
      if (!isSearchConnection(input.connection)) {
        throw new CustomError(400, 'Connection must be Elasticsearch or OpenSearch');
      }
      const esConnection = input.connection as SearchConnection;
      const client = loadHttpClient(esConnection);
      const dbVersion = esConnection.version || '';

      // Use the configured fileName from input
      const dataFileName = `${input.exportFileName}.${input.exportFileType}`;
      const dataFilePath = `${input.exportFolder}/${dataFileName}`;
      const metadataFileName = `${input.exportFileName}_metadata.json`;
      const metadataFilePath = `${input.exportFolder}/${metadataFileName}`;

      let searchAfter: unknown[] | undefined = undefined;
      let hasMore = true;
      let appendFile = false;

      try {
        // Create directory if needed (UI validation ensures this is appropriate)
        if (input.createDirectory) {
          const folderExists = await sourceFileApi.exists(input.exportFolder);
          if (!folderExists) {
            await sourceFileApi.createFolder(input.exportFolder);
          }
        }

        const rowCount = await exportCount(client, esConnection, input.index);
        this.exportProgress = { complete: 0, total: rowCount };
        this.syncExportProgressToTask();

        const indexMapping = input.includeMetadata
          ? await exportMapping(client, esConnection, input.index)
          : undefined;
        let aliases = {};
        let stats = {};
        if (input.includeMetadata && esConnection.awsService !== 'aoss') {
          try {
            const response = await client.get<Record<string, { aliases: Record<string, unknown> }>>(
              `/${input.index}/_alias`,
            );
            aliases = response[input.index]?.aliases || {};
          } catch (err) {
            if (esConnection.authType === 'aws' && !optionalMetadataDenied(err)) throw err;
          }
          try {
            const response = await client.get<{ indices: Record<string, { total: unknown }> }>(
              `/${input.index}/_stats`,
            );
            stats = response.indices?.[input.index]?.total || {};
          } catch (err) {
            if (esConnection.authType === 'aws' && !optionalMetadataDenied(err)) throw err;
          }
        }

        // Build metadata according to required format
        const metadata = {
          version: '1.0.0',
          source: {
            dbType: input.connection.type.toLowerCase(),
            dbVersion: dbVersion,
            sourceType: 'index',
            sourceName: input.index,
          },
          export: {
            format: input.exportFileType,
            dataFile: dataFileName,
            encoding: 'utf-8',
            exportedAt: new Date().toISOString(),
            rowCount,
            includedFields: input.fields.filter(f => f.includeInExport).map(f => f.name),
          },
          schema: indexMapping?.mappings || {},
          indexes: {},
          aliases: aliases,
          stats: stats,
          comments: '',
        };

        // Write metadata file (beautify based on user preference)
        if (input.includeMetadata) {
          await sourceFileApi.saveFile(
            metadataFilePath,
            input.beautifyJson ? jsonify.stringify(metadata, null, 2) : jsonify.stringify(metadata),
            false,
          );
        }

        // Build CSV headers if needed
        const includedFieldNames = input.fields.filter(f => f.includeInExport).map(f => f.name);

        // Initialize file based on format
        if (input.exportFileType === 'csv') {
          // Write CSV header
          await sourceFileApi.saveFile(dataFilePath, includedFieldNames.join(',') + '\r\n', false);
          appendFile = true;
        } else if (input.exportFileType === 'json') {
          // Start JSON array
          await sourceFileApi.saveFile(dataFilePath, '[\n', false);
          appendFile = true;
        }

        let isFirstBatch = true;

        while (hasMore) {
          const searchBody: {
            size: number;
            search_after?: unknown[];
            sort: Array<{ [key: string]: string }>;
            _source?: string[];
            query?: unknown;
          } = {
            size: 1000,
            sort: [{ _doc: 'asc' }],
          };

          if (searchAfter) {
            searchBody.search_after = searchAfter;
          }

          // Add field filtering
          if (includedFieldNames.length < input.fields.length) {
            searchBody._source = includedFieldNames;
          }

          // Add filter query if provided
          if (input.filterQuery) {
            try {
              searchBody.query = jsonify.parse(input.filterQuery);
            } catch {
              throw new CustomError(400, 'Invalid export filter. No documents were requested.');
            }
          }

          const response = await client.get<{
            status?: number;
            hits: {
              hits: Array<{
                _index: string;
                _id: string;
                _score: number;
                _source: { [key: string]: unknown };
                sort: unknown[];
              }>;
            };
          }>(`/${input.index}/_search`, undefined, jsonify.stringify(searchBody));

          if (response.status && response.status !== 200) {
            throw new CustomError(
              response.status,
              get(
                response,
                'details',
                get(response, 'message', jsonify.stringify(get(response, 'error.root_cause', ''))),
              ),
            );
          }

          const hits = response.hits.hits;

          if (this.exportProgress) {
            this.exportProgress.complete += hits.length;
            this.syncExportProgressToTask();
          }

          if (hits.length === 0) {
            hasMore = false;
          } else {
            const next = hits[hits.length - 1].sort;
            if (!next?.length || jsonify.stringify(next) === jsonify.stringify(searchAfter))
              throw new CustomError(502, 'The search cursor did not advance. Export stopped.');
            searchAfter = next;

            let dataToWrite: string;

            if (input.exportFileType === 'jsonl') {
              // JSONL format - one JSON object per line (compact format)
              dataToWrite = hits
                .map(hit => {
                  const doc = { _id: hit._id, ...hit._source };
                  return jsonify.stringify(doc);
                })
                .join('\n');
              if (dataToWrite) {
                dataToWrite += '\n';
              }
            } else if (input.exportFileType === 'json') {
              // JSON array format
              const jsonDocs = hits.map(hit => {
                const doc = { _id: hit._id, ...hit._source };
                return input.beautifyJson
                  ? jsonify.stringify(doc, null, 2)
                  : jsonify.stringify(doc);
              });
              // Add comma separator between batches
              const prefix = isFirstBatch ? '' : ',\n';
              dataToWrite = prefix + jsonDocs.join(',\n');
              isFirstBatch = false;
            } else {
              // CSV format
              dataToWrite = convertToCsv(includedFieldNames, hits);
            }

            await sourceFileApi.saveFile(dataFilePath, dataToWrite, appendFile);
            appendFile = true;
          }
        }

        // Close JSON array if needed
        if (input.exportFileType === 'json') {
          await sourceFileApi.saveFile(dataFilePath, '\n]', true);
        }

        // Update metadata with actual row count exported
        metadata.export.rowCount = this.exportProgress?.complete || 0;
        if (input.includeMetadata) {
          await sourceFileApi.saveFile(
            metadataFilePath,
            input.beautifyJson ? jsonify.stringify(metadata, null, 2) : jsonify.stringify(metadata),
            false,
          );
        }

        return dataFilePath;
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async exportDynamoDBToFile(input: ExportInput): Promise<string> {
      const dynamoConnection = input.connection as DynamoDBConnection;
      const tableName = input.index;
      const tableSummary = findTable(dynamoConnection, tableName);
      const partitionKeyName = tableSummary?.partitionKey?.name;

      if (!partitionKeyName) {
        throw new CustomError(400, `Table ${tableName} has no partition key metadata`);
      }

      const dataFileName = `${input.exportFileName}.${input.exportFileType}`;
      const dataFilePath = `${input.exportFolder}/${dataFileName}`;
      const metadataFileName = `${input.exportFileName}_metadata.json`;
      const metadataFilePath = `${input.exportFolder}/${metadataFileName}`;

      let exclusiveStartKey: Record<string, unknown> | undefined = undefined;
      let hasMore = true;
      let appendFile = false;
      let totalItems = 0;

      try {
        // Create directory if needed (UI validation ensures this is appropriate)
        if (input.createDirectory) {
          const folderExists = await sourceFileApi.exists(input.exportFolder);
          if (!folderExists) {
            await sourceFileApi.createFolder(input.exportFolder);
          }
        }

        const tableInfo = await dynamoApi.describeTable(dynamoConnection, tableName);

        // Initialize progress
        this.exportProgress = {
          complete: 0,
          total: tableInfo.itemCount || 0,
        };
        this.syncExportProgressToTask();

        // Build metadata
        const metadata = {
          version: '1.0.0',
          source: {
            dbType: input.connection.type.toLowerCase(),
            dbVersion: 'dynamodb',
            sourceType: 'table',
            sourceName: input.index,
          },
          export: {
            format: input.exportFileType,
            dataFile: dataFileName,
            encoding: 'utf-8',
            exportedAt: new Date().toISOString(),
            rowCount: 0, // Will be updated after scan
            includedFields: input.fields.filter(f => f.includeInExport).map(f => f.name),
          },
          schema: {
            attributeDefinitions: tableInfo.attributeDefinitions,
            keySchema: tableInfo.keySchema,
          },
          indexes: tableInfo.indices || [],
          aliases: {},
          stats: {
            itemCount: tableInfo.itemCount,
            sizeBytes: tableInfo.sizeBytes,
          },
          comments: '',
        };

        // Build field names
        const includedFieldNames = input.fields.filter(f => f.includeInExport).map(f => f.name);

        // Initialize file based on format
        if (input.exportFileType === 'csv') {
          // Write CSV header
          await sourceFileApi.saveFile(dataFilePath, includedFieldNames.join(',') + '\r\n', false);
          appendFile = true;
        } else if (input.exportFileType === 'json') {
          // Start JSON array
          await sourceFileApi.saveFile(dataFilePath, '[\n', false);
          appendFile = true;
        }

        let isFirstBatch = true;

        while (hasMore) {
          const queryResult = await dynamoApi.scanTable(dynamoConnection, {
            tableName,
            indexName: null,
            partitionKey: {
              name: partitionKeyName,
              value: null,
            },
            limit: 1000,
            exclusiveStartKey: exclusiveStartKey || undefined,
          });

          const items = queryResult.items || [];
          totalItems += items.length;

          if (this.exportProgress) {
            this.exportProgress.complete += items.length;
            this.syncExportProgressToTask();
          }

          if (items.length === 0) {
            hasMore = false;
            break;
          }

          // Write data for this batch
          let dataToWrite: string;

          if (input.exportFileType === 'jsonl') {
            // JSONL format - one JSON object per line
            dataToWrite = items
              .map(item => {
                // Filter fields if needed
                if (includedFieldNames.length < input.fields.length) {
                  const filteredItem: Record<string, unknown> = {};
                  includedFieldNames.forEach(field => {
                    if (field in item) {
                      filteredItem[field] = item[field];
                    }
                  });
                  return jsonify.stringify(filteredItem);
                }
                return jsonify.stringify(item);
              })
              .join('\n');
            if (dataToWrite) {
              dataToWrite += '\n';
            }
          } else if (input.exportFileType === 'json') {
            // JSON array format
            const jsonDocs = items.map(item => {
              // Filter fields if needed
              let docToExport = item;
              if (includedFieldNames.length < input.fields.length) {
                const filteredItem: Record<string, unknown> = {};
                includedFieldNames.forEach(field => {
                  if (field in item) {
                    filteredItem[field] = item[field];
                  }
                });
                docToExport = filteredItem;
              }
              return input.beautifyJson
                ? jsonify.stringify(docToExport, null, 2)
                : jsonify.stringify(docToExport);
            });
            // Add comma separator between batches
            const prefix = isFirstBatch ? '' : ',\n';
            dataToWrite = prefix + jsonDocs.join(',\n');
            isFirstBatch = false;
          } else {
            // CSV format
            // For DynamoDB, items are already flat objects, no need to wrap in _source
            dataToWrite = convertToCsv(includedFieldNames, items);
          }

          await sourceFileApi.saveFile(dataFilePath, dataToWrite, appendFile);
          appendFile = true;

          // Check if there are more pages
          if (!queryResult.last_evaluated_key) {
            hasMore = false;
          } else {
            exclusiveStartKey = queryResult.last_evaluated_key;
          }
        }

        // Close JSON array if needed
        if (input.exportFileType === 'json') {
          await sourceFileApi.saveFile(dataFilePath, '\n]', true);
        }

        // Update metadata with actual row count
        metadata.export.rowCount = totalItems;
        if (input.includeMetadata) {
          await sourceFileApi.saveFile(
            metadataFilePath,
            input.beautifyJson ? jsonify.stringify(metadata, null, 2) : jsonify.stringify(metadata),
            false,
          );
        }

        return dataFilePath;
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    async exportMongoDBToFile(input: ExportInput): Promise<string> {
      const mongoConnection = input.connection as MongoDBConnection;
      const collectionName = input.index;

      const config: MongoConnectionConfig = {
        id: mongoConnection.id,
        revision: mongoConnection.revision,
        host: mongoConnection.host,
        port: mongoConnection.port,
        auth: mongoConnection.auth,
        database: this.exportDatabase || mongoConnection.activeDatabase || mongoConnection.database,
        tls: mongoConnection.tls,
      };

      const dataFileName = `${input.exportFileName}.${input.exportFileType}`;
      const dataFilePath = `${input.exportFolder}/${dataFileName}`;
      const metadataFileName = `${input.exportFileName}_metadata.json`;
      const metadataFilePath = `${input.exportFolder}/${metadataFileName}`;

      let skip = 0;
      const batchSize = 1000;
      let hasMore = true;
      let appendFile = false;
      let totalExported = 0;

      try {
        if (input.createDirectory) {
          const folderExists = await sourceFileApi.exists(input.exportFolder);
          if (!folderExists) {
            await sourceFileApi.createFolder(input.exportFolder);
          }
        }

        this.exportProgress = {
          complete: 0,
          total: 0,
        };
        this.syncExportProgressToTask();

        const includedFieldNames = input.fields.filter(f => f.includeInExport).map(f => f.name);

        if (input.exportFileType === 'csv') {
          await sourceFileApi.saveFile(dataFilePath, includedFieldNames.join(',') + '\r\n', false);
          appendFile = true;
        } else if (input.exportFileType === 'json') {
          await sourceFileApi.saveFile(dataFilePath, '[\n', false);
          appendFile = true;
        }

        let isFirstBatch = true;

        while (hasMore) {
          const result = await mongoApi.exportDocuments(
            config,
            collectionName,
            input.filterQuery || undefined,
            input.sort || undefined,
            batchSize,
            skip,
            mongoConnection.sshTunnel,
          );

          if (result.error) {
            throw new CustomError(500, result.error || 'Failed to export documents from MongoDB');
          }

          const documents = result.documents || [];

          if (result.total && this.exportProgress) {
            this.exportProgress.total = result.total;
          }

          if (documents.length === 0) {
            hasMore = false;
            break;
          }

          totalExported += documents.length;

          if (this.exportProgress) {
            this.exportProgress.complete += documents.length;
            this.syncExportProgressToTask();
          }

          let dataToWrite: string;

          if (input.exportFileType === 'jsonl') {
            dataToWrite = documents
              .map(doc => {
                if (includedFieldNames.length < input.fields.length) {
                  const filteredDoc: Record<string, unknown> = {};
                  includedFieldNames.forEach(field => {
                    if (field in doc) {
                      filteredDoc[field] = doc[field];
                    }
                  });
                  return jsonify.stringify(filteredDoc);
                }
                return jsonify.stringify(doc);
              })
              .join('\n');
            if (dataToWrite) {
              dataToWrite += '\n';
            }
          } else if (input.exportFileType === 'json') {
            const jsonDocs = documents.map(doc => {
              let docToExport = doc;
              if (includedFieldNames.length < input.fields.length) {
                const filteredDoc: Record<string, unknown> = {};
                includedFieldNames.forEach(field => {
                  if (field in doc) {
                    filteredDoc[field] = doc[field];
                  }
                });
                docToExport = filteredDoc;
              }
              return input.beautifyJson
                ? jsonify.stringify(docToExport, null, 2)
                : jsonify.stringify(docToExport);
            });
            const prefix = isFirstBatch ? '' : ',\n';
            dataToWrite = prefix + jsonDocs.join(',\n');
            isFirstBatch = false;
          } else {
            dataToWrite = convertToCsv(includedFieldNames, documents);
          }

          await sourceFileApi.saveFile(dataFilePath, dataToWrite, appendFile);
          appendFile = true;

          if (!result.has_more) {
            hasMore = false;
          } else {
            skip += batchSize;
          }
        }

        if (input.exportFileType === 'json') {
          await sourceFileApi.saveFile(dataFilePath, '\n]', true);
        }

        // Build schema from sampled documents
        let schemaProperties: Record<string, { type: string }> = {};
        try {
          const samples = await mongoApi.sampleDocuments(mongoConnection, collectionName, 100);
          if (samples && samples.length > 0) {
            const fieldTypes: Record<string, Set<string>> = {};
            for (const doc of samples) {
              for (const [key, value] of Object.entries(doc)) {
                if (!fieldTypes[key]) fieldTypes[key] = new Set();
                const inferredType =
                  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
                fieldTypes[key].add(inferredType);
              }
            }
            schemaProperties = {};
            for (const [field, types] of Object.entries(fieldTypes)) {
              schemaProperties[field] = {
                type: types.size === 1 ? [...types][0] : 'mixed',
              };
            }
          }
        } catch {
          // Schema inference is best-effort; proceed with empty schema
        }

        const metadata = {
          version: '1.0.0',
          source: {
            dbType: input.connection.type.toLowerCase(),
            dbVersion: 'mongodb',
            sourceType: 'collection',
            sourceName: input.index,
          },
          export: {
            format: input.exportFileType,
            dataFile: dataFileName,
            encoding: 'utf-8',
            exportedAt: new Date().toISOString(),
            rowCount: totalExported,
            includedFields: includedFieldNames,
          },
          schema: { properties: schemaProperties },
          indexes: [],
          aliases: {},
          stats: {},
          comments: '',
        };

        if (input.includeMetadata) {
          await sourceFileApi.saveFile(
            metadataFilePath,
            input.beautifyJson ? jsonify.stringify(metadata, null, 2) : jsonify.stringify(metadata),
            false,
          );
        }

        return dataFilePath;
      } catch (error) {
        throw new CustomError(
          get(error, 'status', 500),
          get(error, 'details', get(error, 'message', '')),
        );
      }
    },

    addRunningTask(task: BackgroundTask) {
      this.runningTasks = [...this.runningTasks, task];
    },

    updateTaskRuntime(taskId: string, runtime: Partial<TaskRuntime>) {
      this.runningTasks = this.runningTasks.map(t => {
        if (t.id !== taskId) return t;
        const prev = t.runtime ?? { complete: 0, total: 0, inserted: 0, updated: 0, skipped: 0 };
        const updated = { ...prev, ...runtime };
        return {
          ...t,
          runtime: updated,
          progress: { complete: updated.complete, total: updated.total },
          ...(t.kind === 'import'
            ? { inserted: updated.inserted, updated: updated.updated, skipped: updated.skipped }
            : {}),
        };
      });
    },

    updateTaskStatus(
      taskId: string,
      status: TaskStatus,
      progress?: { complete: number; total: number },
      error?: string,
    ) {
      this.runningTasks = this.runningTasks.map(t => {
        if (t.id !== taskId) return t;
        return {
          ...t,
          status,
          ...(progress ? { progress } : {}),
          ...(error ? { error } : {}),
          ...(status === 'completed' || status === 'failed' ? { endTime: new Date() } : {}),
        };
      });
    },

    updateImportTaskProgress(
      taskId: string,
      progress: { complete: number; total: number },
      stats: { inserted: number; updated: number; skipped: number },
    ) {
      this.runningTasks = this.runningTasks.map(t =>
        t.id === taskId ? { ...t, progress, ...stats } : t,
      );
    },

    removeTask(taskId: string) {
      this.runningTasks = this.runningTasks.filter(t => t.id !== taskId);
    },

    clearCompletedTasks() {
      this.runningTasks = this.runningTasks.filter(
        t => t.status === 'pending' || t.status === 'running',
      );
    },

    openTask(taskId: string) {
      const task = this.runningTasks.find(t => t.id === taskId);
      if (!task) return;

      if (task.kind === 'export' && task.config) {
        const cfg = task.config as ExportTaskConfig;
        this.connection = cfg.connection;
        this.selectedIndex = cfg.index;
        this.folderPath = cfg.folderPath;
        this.extraPath = cfg.extraPath;
        this.fileName = cfg.fileName;
        this.fileType = cfg.fileType;
        this.fields = cfg.fields;
        this.filterQuery = cfg.filterQuery;
        this.sortQuery = cfg.sortQuery;
        this.overwriteExisting = cfg.overwriteExisting;
        this.createDirectory = cfg.createDirectory;
        this.beautifyJson = cfg.beautifyJson;
        this.exportDatabase = cfg.exportDatabase;
        this.activeExportTaskId = taskId;
        this.activeMode = 'export';

        if (task.runtime) {
          this.exportProgress = { complete: task.runtime.complete, total: task.runtime.total };
        }

        this.validateStep1();
        this.validateStep2();
        this.validateStep3();
      } else if (task.kind === 'import' && task.config) {
        const cfg = task.config as ImportTaskConfig;
        this.importConnection = cfg.connection;
        this.importTargetIndex = cfg.index;
        this.importDataFile = cfg.dataFile;
        this.importMetadataFile = cfg.metadataFile;
        this.importStrategy = cfg.strategy;
        this.importIsNewCollection = cfg.isNewCollection;
        this.activeImportTaskId = taskId;
        this.activeMode = 'import';

        if (task.runtime) {
          this.restoreProgress = {
            complete: task.runtime.complete,
            total: task.runtime.total,
            inserted: task.runtime.inserted,
            updated: task.runtime.updated,
            skipped: task.runtime.skipped,
          };
        }

        this.validateImportStep1();
        this.validateImportStep2();
      }
    },

    detachActiveTask(kind: TaskKind) {
      if (kind === 'export') {
        this.activeExportTaskId = null;
      } else {
        this.activeImportTaskId = null;
      }
    },
  },
});

// Helper functions
type NextBatch = (
  sample: unknown,
  partitionKey?: string,
  database?: string,
) => Promise<ImportBatch | undefined>;

const bulkRequest = async (
  client: { post: Function },
  bulkData: Array<unknown>,
  nextBatch: NextBatch,
): Promise<{ inserted: number; updated: number; skipped: number }> => {
  const response = await client.post(
    `/_bulk`,
    undefined,
    bulkData.join('\n') + '\n',
    await nextBatch(bulkData[1]),
  );

  if (response.status && response.status !== 200) {
    throw new CustomError(
      response.status,
      get(
        response,
        'details',
        get(response, 'message', jsonify.stringify(get(response, 'error.root_cause', ''))),
      ),
    );
  }

  // Parse bulk response to count operations
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  const items = response?.items || [];
  let firstErrorLogged = false;
  for (const item of items) {
    const operation = item.index || item.create || item.update || item.delete;
    if (operation) {
      // Check for errors first
      if (operation.error) {
        if (!firstErrorLogged) {
          debug(
            `bulk item error: ${jsonify.stringify(operation.error)}, status: ${operation.status}`,
          );
          firstErrorLogged = true;
        }
        // Check if it's a conflict error (document already exists in append mode)
        if (
          operation.status === 409 ||
          operation.error?.type === 'version_conflict_engine_exception'
        ) {
          skipped++;
        } else {
          throw new CustomError(
            operation.status || 500,
            'Bulk import partially failed. Check the target before retrying. ' +
              (operation.error.type ?? ''),
          );
        }
      } else if (operation.status >= 200 && operation.status < 300) {
        // Success - check result to determine if insert or update
        if (operation.result === 'created') {
          inserted++;
        } else if (operation.result === 'updated') {
          updated++;
        } else if (operation.result === 'noop') {
          // Document unchanged, count as updated (successful operation)
          updated++;
        } else {
          // Other successful results (e.g., deleted) count as updated
          updated++;
        }
      } else {
        throw new CustomError(502, 'Unknown bulk item outcome. Check the target before retrying.');
      }
    }
  }

  return { inserted, updated, skipped };
};

const formatBytes = (bytes: number): string => {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

const convertToCsv = (
  headers: string[],
  data: Array<{ _id?: string; _source?: { [key: string]: unknown }; [key: string]: unknown }>,
): string => {
  return (
    data
      .map(item =>
        headers
          .map(header => {
            // Handle _id specially as it's a top-level property for Elasticsearch
            let value;
            if (header === '_id' && '_id' in item) {
              value = item._id;
            } else if ('_source' in item && item._source) {
              // Elasticsearch format: data is in _source
              value = get(item, `_source.${header}`, null);
            } else {
              // DynamoDB format: data is flat on the item
              value = item[header];
            }

            // Distinguish between null/undefined and empty string
            if (value === null || value === undefined) {
              // Export as empty field (will be null on import)
              return '';
            }

            if (value === '') {
              // Export empty string as quoted empty to preserve it
              return '""';
            }

            if (typeof value === 'object') {
              // Escape and quote JSON values
              const jsonStr = jsonify.stringify(value);
              return `"${jsonStr.replace(/"/g, '""')}"`;
            }
            // Handle strings with commas, quotes, or newlines
            const strValue = String(value);
            if (strValue.includes(',') || strValue.includes('"') || strValue.includes('\n')) {
              return `"${strValue.replace(/"/g, '""')}"`;
            }
            return strValue;
          })
          .join(','),
      )
      .join('\r\n') + '\r\n'
  );
};
