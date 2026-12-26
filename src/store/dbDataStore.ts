import { defineStore } from 'pinia';
import { cloneDeep } from 'lodash';
import { DynamoDBConnection, findTable, useConnectionStore } from './connectionStore.ts';
import { DynamoIndexOrTableOption } from './tabStore.ts';
import { dynamoApi } from '../datasources';

const resetPagination = {
  page: 1,
  pageSize: 25,
  pageCount: 1,
  showSizePicker: true,
};

type FilterItem = { key: string; value: string; value2?: string; type?: string; operator: string };

type DynamoInput = {
  tableName: string;
  index?: string;
  partitionKey?: string;
  sortKey?: string;
  sortOperator?: string;
  sortEnd?: string;
  filters?: FilterItem[];
};

type DynamoColumn = {
  title: string;
  key: string;
  children?: Array<{ title: string; key: string }>;
};

type UiQueryFormState = {
  index: string | null;
  partitionKey: string | null;
  sortKey: string | null;
  sortOperator?: string;
  sortEnd?: string;
  formFilterItems: FilterItem[];
  selectedIndexOrTable?: DynamoIndexOrTableOption;
};

const defaultUiQueryForm: UiQueryFormState = {
  index: null,
  partitionKey: null,
  sortKey: null,
  sortOperator: '=',
  formFilterItems: [],
  selectedIndexOrTable: undefined,
};

type DynamoKey = { key: string; value: string | number | boolean | null; type: string };

// Numeric keys are sent as exact strings (see buildDynamoKeys), while cached rows
// keep them as numbers/bigints, so compare their string forms.
const keyValueMatches = (left: unknown, right: DynamoKey['value']): boolean =>
  left === right || (left != null && right != null && String(left) === String(right));

// Rows and their per-row attribute type metadata are parallel arrays; both must
// stay aligned when rows are removed from the local cache.
const dropDeletedRows = (
  rows: Array<Record<string, unknown>>,
  types: Record<string, string>[] | undefined,
  keys: DynamoKey[],
) => {
  const kept = rows
    .map((item, index) => ({
      item,
      types: types?.[index] ?? {},
      deleted: keys.length > 0 && keys.every(key => keyValueMatches(item[key.key], key.value)),
    }))
    .filter(entry => !entry.deleted);
  return {
    rows: kept.map(entry => entry.item),
    types: types ? kept.map(entry => entry.types) : undefined,
  };
};

type DynamoData = {
  connection: DynamoDBConnection;
  uiQueryForm: UiQueryFormState;
  queryData: {
    errorMessage?: string | null;
    stats?: { returned: number; evaluated: number; capacity?: number | null };
    requestId?: number;
    running?: boolean;
    showResultPanel: boolean;
    columns: Array<DynamoColumn>;
    data: Array<Record<string, unknown>> | undefined;
    attributeTypes?: Record<string, string>[];
    pagination: {
      page: number;
      pageSize: number;
      pageCount: number;
      showSizePicker: boolean;
    };
    queryInput?: DynamoInput;
    queryBody: string;
    lastEvaluatedKeys: Array<Record<string, any>>;
  };
  partiqlData: {
    requestId?: number;
    running?: boolean;
    showResultPanel: boolean;
    errorMessage: string | null;
    columns: Array<DynamoColumn>;
    data: Array<Record<string, unknown>>;
    attributeTypes?: Record<string, string>[];
    count: number;
    nextToken: string | null;
    lastExecutedStatement: string | null;
    target?: string;
  };
};

const targetKey = (connection: DynamoDBConnection, table?: string) =>
  JSON.stringify([connection.id, connection.revision, table]);
const freshDynamoData = (): DynamoData => ({
  connection: {} as DynamoDBConnection,
  uiQueryForm: cloneDeep(defaultUiQueryForm),
  queryData: {
    showResultPanel: false,
    columns: [],
    data: undefined,
    pagination: cloneDeep(resetPagination),
    queryInput: undefined,
    queryBody: '',
    lastEvaluatedKeys: [],
  },
  partiqlData: {
    showResultPanel: false,
    errorMessage: null,
    columns: [],
    data: [],
    count: 0,
    nextToken: null,
    lastExecutedStatement: null,
  },
});

const describeFailure = (error: unknown): string => {
  if (error && typeof error === 'object' && 'details' in error && error.details)
    return String(error.details);
  return error instanceof Error ? error.message : String(error);
};

type Binding = { key: string; data: DynamoData };
type Panel = { id?: number; running?: boolean };
const panelData = new WeakMap<Panel, Binding>();
const bindings = new WeakMap<object, Panel>();

// Pending work belongs to one target on one tab, even when another tab is showing.
const requestOwner = (store: object, data: DynamoData) => {
  const panel = bindings.get(store);
  const current = () => !panel || panelData.get(panel)?.data === data;
  const syncRunning = () => {
    if (!panel || !current()) return;
    const running = Boolean(data.partiqlData.running || data.queryData.running);
    panel.running = running;
  };
  return { current, syncRunning };
};

export const useDbDataStore = defineStore('dbDataStore', {
  state: () => ({ dynamoData: freshDynamoData() }),
  actions: {
    bindDynamoPanel(panel: Panel, connection: DynamoDBConnection, table?: string) {
      const key = targetKey(connection, table);
      const saved = panelData.get(panel);
      if (bindings.get(this) === panel && saved?.key === key && saved.data === this.dynamoData)
        return;
      this.dynamoData = saved?.key === key ? saved.data : freshDynamoData();
      bindings.set(this, panel);
      panelData.set(panel, { key, data: this.dynamoData });
      requestOwner(this, this.dynamoData).syncRunning();
    },
    releaseDynamoPanel() {
      if (!bindings.delete(this)) return;
      this.dynamoData = freshDynamoData();
    },
    async getDynamoData(
      connection: DynamoDBConnection,
      queryInput: DynamoInput,
      requestedPage?: { page: number; pageSize: number },
    ): Promise<void> {
      const { getDynamoIndexOrTableOption, queryTable } = useConnectionStore();
      const { tableName, partitionKey, sortKey, sortOperator, sortEnd } = queryInput;
      const selected = getDynamoIndexOrTableOption(connection, tableName).find(
        item => item.label === queryInput.index,
      );
      if (!selected) throw new Error('Select a table or index for this connection');
      const { partitionKeyName, partitionKeyType, sortKeyName, sortKeyType, label, value } =
        selected;
      if (sortKey && (!partitionKey || !sortKeyName))
        throw new Error('Sort conditions require a partition key');
      const queryParams = {
        tableName,
        indexName: label.startsWith('Table - ') ? null : (value ?? null),
        partitionKey: { name: partitionKeyName, type: partitionKeyType, value: partitionKey },
        sortKey:
          sortKeyName && sortKey
            ? {
                name: sortKeyName,
                type: sortKeyType,
                operator: sortOperator ?? '=',
                value: sortKey,
                value2: sortOperator === 'between' ? sortEnd : undefined,
              }
            : undefined,
        filters: queryInput.filters?.map(({ key, operator, type, value, value2 }) =>
          ['attribute_exists', 'attribute_not_exists'].includes(operator)
            ? { key, operator }
            : {
                key,
                operator,
                type: type === 'auto' ? undefined : type,
                value,
                value2: operator === 'between' ? value2 : undefined,
              },
        ),
      };
      const queryStr = JSON.stringify([
        connection.id,
        connection.revision,
        connection.region,
        connection.endpointUrl,
        queryParams,
      ]);
      this.dynamoData.connection = connection;
      if (this.dynamoData.queryData.queryBody !== queryStr) {
        this.dynamoData.queryData = {
          showResultPanel: false,
          columns: [],
          data: undefined,
          pagination: { ...cloneDeep(resetPagination) },
          queryInput: undefined,
          queryBody: queryStr,
          lastEvaluatedKeys: [],
        };
      }

      const queryData = this.dynamoData.queryData;
      const requestId = (queryData.requestId ?? 0) + 1;
      queryData.requestId = requestId;
      const { page, pageSize } = requestedPage ?? queryData.pagination;
      const cursors = pageSize === queryData.pagination.pageSize ? queryData.lastEvaluatedKeys : [];
      const target = this.dynamoData;
      const owner = requestOwner(this, target);
      const current = () =>
        owner.current() && target.queryData === queryData && queryData.requestId === requestId;
      queryData.running = true;
      queryData.showResultPanel = true;
      queryData.errorMessage = null;
      owner.syncRunning();
      try {
        const data = await queryTable(connection, {
          ...queryParams,
          limit: pageSize,
          exclusiveStartKey: cursors[page - 1],
        });
        if (!current()) return;

        const columnsSet = new Set<string>();
        data.items.forEach(item => {
          Object.keys(item).forEach(key => {
            columnsSet.add(key);
          });
        });

        const columnsData = data.items.map(item => {
          const row: Record<string, unknown> = {};
          columnsSet.forEach(key => {
            row[key] = item[key];
          });
          return row;
        });

        const primaryColumn = {
          title: 'Primary Key',
          key: 'primaryKey',
          children: [
            {
              title: `${partitionKeyName}(PK)`,
              key: `${partitionKeyName}`,
              ellipsis: { tooltip: false },
            },
            sortKeyName
              ? { title: `${sortKeyName}(SK)`, key: `${sortKeyName}`, ellipsis: { tooltip: false } }
              : undefined,
          ].filter(Boolean) as Array<{
            title: string;
            key: string;
            ellipsis?: { tooltip: boolean };
          }>,
        };
        const columns: Array<DynamoColumn> = Array.from(columnsSet)
          .filter(column => column !== partitionKeyName && column !== sortKeyName)
          .map(column => ({ title: column, key: column, ellipsis: { tooltip: true } }));
        columns.unshift(primaryColumn);

        const nextCursors = cursors.slice(0, page);
        if (data.last_evaluated_key) nextCursors[page] = data.last_evaluated_key;
        queryData.columns = columns;
        queryData.data = columnsData;
        queryData.attributeTypes = data.attribute_types;
        queryData.stats = {
          returned: data.count,
          evaluated: data.scanned_count,
          capacity: data.consumed_capacity,
        };
        queryData.lastEvaluatedKeys = nextCursors;
        queryData.pagination = {
          ...queryData.pagination,
          page,
          pageSize,
          pageCount: Math.max(1, nextCursors.length),
        };
        queryData.queryInput = cloneDeep(queryInput);
      } catch (error) {
        if (current() && !requestedPage) queryData.errorMessage = describeFailure(error);
        throw error;
      } finally {
        if (current()) {
          queryData.running = false;
          owner.syncRunning();
        }
      }
    },

    async changePage(page: number) {
      const { pagination, queryInput } = this.dynamoData.queryData;
      if (queryInput && pagination.page !== page) {
        await this.getDynamoData(this.dynamoData.connection, queryInput, {
          page,
          pageSize: pagination.pageSize,
        });
      }
    },

    async changePageSize(pageSize: number) {
      const { pagination, queryInput } = this.dynamoData.queryData;
      if (queryInput && pagination.pageSize !== pageSize) {
        await this.getDynamoData(this.dynamoData.connection, queryInput, { page: 1, pageSize });
      }
    },

    resetUiResults() {
      this.dynamoData.queryData = freshDynamoData().queryData;
      requestOwner(this, this.dynamoData).syncRunning();
    },

    resetUiQueryForm() {
      this.dynamoData.uiQueryForm = cloneDeep(defaultUiQueryForm);
    },

    async refreshDynamoData() {
      if (this.dynamoData.queryData.queryInput && this.dynamoData.connection) {
        await this.getDynamoData(this.dynamoData.connection, this.dynamoData.queryData.queryInput);
      }
    },

    async deleteItem(connection: DynamoDBConnection, tableName: string, keys: DynamoKey[]) {
      const { deleteItem } = useConnectionStore();

      const current = this.dynamoData;
      const owner = requestOwner(this, current);
      const visualRows = current.queryData.data;
      const sqlRows = current.partiqlData.data;
      const target = targetKey(connection, tableName);
      await deleteItem(connection, tableName, keys);
      if (!owner.current()) return;

      // The two modes can show different tables, even on the same tab.
      if (
        visualRows?.length &&
        current.queryData.data === visualRows &&
        targetKey(current.connection, current.queryData.queryInput?.tableName) === target
      ) {
        const kept = dropDeletedRows(
          current.queryData.data,
          current.queryData.attributeTypes,
          keys,
        );
        current.queryData.data = kept.rows;
        if (kept.types) current.queryData.attributeTypes = kept.types;
      }

      if (
        sqlRows.length &&
        current.partiqlData.data === sqlRows &&
        current.partiqlData.target === target
      ) {
        const kept = dropDeletedRows(
          current.partiqlData.data,
          current.partiqlData.attributeTypes,
          keys,
        );
        current.partiqlData.data = kept.rows;
        if (kept.types) current.partiqlData.attributeTypes = kept.types;
        current.partiqlData.count = kept.rows.length;
      }
    },

    // Execute PartiQL statement and handle result/error states automatically
    async executePartiqlStatement(
      connection: DynamoDBConnection,
      tableName: string,
      statement: string,
      options?: { nextToken?: string | null; mode?: 'append' | 'replace' },
    ): Promise<void> {
      const isPageChange = options?.mode === 'replace';
      const isLoadingMore = !!options?.nextToken && !isPageChange;
      const target = this.dynamoData;
      const owner = requestOwner(this, target);
      const current = target.partiqlData;
      const requestId = (current.requestId = (current.requestId ?? 0) + 1);

      const valid = () =>
        owner.current() && current === target.partiqlData && current.requestId === requestId;
      current.running = true;
      owner.syncRunning();
      // Reset state for new execution (not for pagination)
      if (!isLoadingMore && !isPageChange) {
        current.errorMessage = null;
        current.columns = [];
        current.data = [];
        current.attributeTypes = [];
        current.count = 0;
        current.nextToken = null;
        current.lastExecutedStatement = statement;
        current.target = targetKey(connection, tableName);
        current.showResultPanel = true;
      }

      try {
        const result = await dynamoApi.executeStatement(connection, {
          statement,
          nextToken: options?.nextToken,
        });
        if (!valid()) return;

        // Build columns structure with partition key and sort key info
        const columnsSet = new Set<string>();
        result.items.forEach(item => {
          Object.keys(item).forEach(key => {
            columnsSet.add(key);
          });
        });

        const tableSummary = findTable(connection, tableName);
        const partitionKeyName = tableSummary?.partitionKey?.name;
        const sortKeyName = tableSummary?.sortKey?.name;

        // Build primary key column if partition key exists
        const columns: Array<DynamoColumn> = [];
        if (partitionKeyName) {
          const primaryColumn = {
            title: 'Primary Key',
            key: 'primaryKey',
            children: [
              {
                title: `${partitionKeyName}(PK)`,
                key: `${partitionKeyName}`,
                ellipsis: { tooltip: false },
              },
              sortKeyName
                ? {
                    title: `${sortKeyName}(SK)`,
                    key: `${sortKeyName}`,
                    ellipsis: { tooltip: false },
                  }
                : undefined,
            ].filter(Boolean) as Array<{
              title: string;
              key: string;
              ellipsis?: { tooltip: boolean };
            }>,
          };
          columns.push(primaryColumn);
        }

        // Add remaining columns
        const otherColumns = Array.from(columnsSet)
          .filter(column => column !== partitionKeyName && column !== sortKeyName)
          .map(column => ({ title: column, key: column, ellipsis: { tooltip: true } }));
        columns.push(...otherColumns);

        // Prepare data rows
        const columnsData = result.items.map(item => {
          const row: Record<string, unknown> = {};
          columnsSet.forEach(key => {
            row[key] = item[key];
          });
          return row;
        });

        if (isLoadingMore) {
          // Append results for pagination
          // Merge new columns if there are any new fields
          const existingColumnKeys = new Set(
            current.columns.filter(col => !col.children).map(col => col.key),
          );
          const existingChildKeys = new Set(
            current.columns
              .filter(col => col.children)
              .flatMap(col => col.children?.map(child => child.key) || []),
          );
          const allExistingKeys = new Set([...existingColumnKeys, ...existingChildKeys]);

          const newColumns = columns.filter(col => {
            if (col.children) {
              return false; // Primary key column already exists
            }
            return !allExistingKeys.has(col.key);
          });

          if (newColumns.length > 0) {
            current.columns = [...current.columns, ...newColumns];
          }

          current.attributeTypes = [
            ...(current.attributeTypes ?? current.data.map(() => ({}))),
            ...(result.attribute_types ?? result.items.map(() => ({}))),
          ];
          current.data = [...current.data, ...columnsData];
          current.count = current.count + result.count;
          current.nextToken = result.next_token;
        } else {
          // Set new results
          current.columns = columns;
          current.data = columnsData;
          current.attributeTypes = result.attribute_types;
          current.count = result.count;
          current.nextToken = result.next_token;
        }

        // Clear any previous error on success
        current.errorMessage = null;
      } catch (error) {
        if (valid() && !isPageChange) current.errorMessage = describeFailure(error);
        throw error;
      } finally {
        if (valid()) {
          current.running = false;
          owner.syncRunning();
        }
      }
    },

    resetPartiqlData() {
      this.dynamoData.partiqlData = freshDynamoData().partiqlData;
      requestOwner(this, this.dynamoData).syncRunning();
    },
  },
});
