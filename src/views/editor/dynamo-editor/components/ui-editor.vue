<template>
  <SplitPane
    v-model:size="editorSize"
    editor
    :running="busy"
    direction="vertical"
    class="ui-editor"
  >
    <template #1>
      <Card class="query-container">
        <CardContent class="query-fields p-4 h-full overflow-hidden">
          <Form class="query-form">
            <!-- First row with partition and sort key -->
            <Grid class="query-row" :cols="24" :x-gap="12">
              <GridItem :span="8">
                <FormItem :label="$t('editor.dynamo.selectIndex')">
                  <TooltipProvider v-if="indexSelectDisabled">
                    <Tooltip>
                      <TooltipTrigger as-child>
                        <span class="inline-flex w-full">
                          <SearchableSelect
                            :model-value="dynamoQueryForm.index ?? ''"
                            :options="indicesOrTableOptions"
                            :loading="loadingRef.index"
                            :placeholder="$t('editor.dynamo.selectIndex')"
                            disabled
                            class="w-full"
                          />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        {{ $t('editor.dynamo.selectTableFirst') }}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                  <SearchableSelect
                    v-else
                    :model-value="dynamoQueryForm.index ?? ''"
                    :options="indicesOrTableOptions"
                    :loading="loadingRef.index"
                    :placeholder="$t('editor.dynamo.selectIndex')"
                    class="w-full"
                    @update:model-value="handleSelectUpdate"
                    @open="isOpen => isOpen && handleIndexOpen(true)"
                  />
                </FormItem>
              </GridItem>

              <GridItem :span="8">
                <FormItem
                  v-if="selectedIndexOrTable?.partitionKeyName"
                  :label="getLabel('PARTITION_KEY')"
                >
                  <Input
                    :model-value="dynamoQueryForm.partitionKey ?? ''"
                    :placeholder="$t('editor.dynamo.enterPartitionKey')"
                    @update:model-value="
                      (val: string | number) => (dynamoQueryForm.partitionKey = String(val))
                    "
                  />
                  <p v-if="showScanWarning" class="text-sm text-amber-600 dark:text-amber-500 mt-1">
                    {{ $t('editor.dynamo.scanWarning') }}
                  </p>
                </FormItem>
              </GridItem>

              <GridItem :span="8">
                <FormItem v-if="selectedIndexOrTable?.sortKeyName" :label="getLabel('SORT_KEY')">
                  <div class="flex gap-1">
                    <Select
                      :model-value="dynamoQueryForm.sortOperator ?? '='"
                      @update:model-value="val => (dynamoQueryForm.sortOperator = String(val))"
                    >
                      <SelectTrigger
                        class="w-26 shrink-0"
                        :aria-label="$t('editor.dynamo.inputOperator')"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem v-for="op in sortConditions" :key="op.value" :value="op.value">
                          {{ op.label }}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      class="min-w-0"
                      :model-value="dynamoQueryForm.sortKey ?? ''"
                      :placeholder="$t('editor.dynamo.enterSortKey')"
                      :aria-label="$t('editor.dynamo.sortKey')"
                      @update:model-value="val => (dynamoQueryForm.sortKey = String(val))"
                    />
                    <Input
                      v-if="dynamoQueryForm.sortOperator === 'between'"
                      v-model="dynamoQueryForm.sortEnd"
                      class="min-w-0"
                      :aria-label="$t('editor.dynamo.upperBound')"
                      :placeholder="$t('editor.dynamo.upperBound')"
                    />
                  </div>
                  <p
                    v-if="dynamoQueryForm.sortKey && !dynamoQueryForm.partitionKey"
                    role="alert"
                    class="text-xs text-destructive"
                  >
                    {{ $t('editor.dynamo.partitionKeyRequired') }}
                  </p>
                </FormItem>
              </GridItem>
            </Grid>

            <!-- Dynamic additional form items -->
            <Card class="additional-filter-container mt-4">
              <CardHeader class="p-3 flex flex-row items-center justify-between">
                <CardTitle class="text-base">{{ $t('editor.dynamo.filterTitle') }}</CardTitle>
                <Button variant="ghost" size="sm" type="button" class="h-7" @click="addFilterItem">
                  <span aria-hidden="true" class="i-carbon-add h-4 w-4" />
                  {{ $t('editor.dynamo.addFilter') }}
                </Button>
              </CardHeader>
              <CardContent class="filter-card-content p-3">
                <ScrollArea class="filter-scroll-area">
                  <div class="space-y-2">
                    <Grid
                      v-for="(item, index) in dynamoQueryForm.formFilterItems"
                      :key="index"
                      class="query-row filter-row"
                      :cols="24"
                      :x-gap="12"
                    >
                      <GridItem :span="6">
                        <FormItem :error="getFilterError(index, 'key')">
                          <Input
                            v-model="item.key"
                            :placeholder="$t('editor.dynamo.inputAttrName')"
                          />
                        </FormItem>
                      </GridItem>
                      <GridItem :span="5">
                        <FormItem :error="getFilterError(index, 'operator')">
                          <Select v-model="item.operator">
                            <SelectTrigger>
                              <SelectValue :placeholder="$t('editor.dynamo.inputOperator')" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem
                                v-for="condition in filterConditions"
                                :key="condition.value"
                                :value="condition.value"
                              >
                                {{ condition.label }}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </FormItem>
                      </GridItem>
                      <GridItem :span="11">
                        <div v-if="needsValue(item.operator)" class="flex gap-1">
                          <Select
                            :model-value="item.type ?? 'auto'"
                            @update:model-value="val => (item.type = String(val))"
                          >
                            <SelectTrigger
                              class="w-22 shrink-0"
                              :aria-label="$t('editor.dynamo.type')"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="auto">
                                {{ $t('editor.dynamo.autoType') }}
                              </SelectItem>
                              <SelectItem
                                v-for="kind in ['S', 'N', 'B', 'BOOL']"
                                :key="kind"
                                :value="kind"
                              >
                                {{ kind }}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                          <FormItem class="flex-1 min-w-0" :error="getFilterError(index, 'value')">
                            <Input
                              v-model="item.value"
                              :placeholder="$t('editor.dynamo.inputAttrValue')"
                              :aria-label="$t('editor.dynamo.inputAttrValue')"
                            />
                          </FormItem>
                          <FormItem
                            v-if="item.operator === 'between'"
                            class="flex-1 min-w-0"
                            :error="getFilterError(index, 'value2')"
                          >
                            <Input
                              v-model="item.value2"
                              :placeholder="$t('editor.dynamo.upperBound')"
                              :aria-label="$t('editor.dynamo.upperBound')"
                            />
                          </FormItem>
                        </div>
                      </GridItem>
                      <GridItem :span="2" class="flex items-start pt-px">
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          class="h-8 w-8 mb-px"
                          :aria-label="
                            $t('editor.dynamo.removeNamedAttribute', {
                              name: item.key || index + 1,
                            })
                          "
                          @click.prevent="removeFilterItem(index)"
                        >
                          <span class="i-carbon-trash-can h-4 w-4" />
                        </Button>
                      </GridItem>
                    </Grid>
                  </div>
                </ScrollArea>
              </CardContent>
            </Card>
          </Form>
        </CardContent>
        <CardFooter class="card-footer flex-wrap">
          <div class="flex items-center gap-2 mr-auto min-w-0 text-xs" aria-live="polite">
            <strong
              v-if="dynamoQueryForm.index"
              :class="{ 'text-amber-600 dark:text-amber-500': showScanWarning }"
            >
              {{ showScanWarning ? 'Scan' : 'Query' }} · {{ dynamoQueryForm.index }}
            </strong>
            <span
              v-if="dynamoData.queryData.stats && dynamoData.queryData.showResultPanel"
              class="text-muted-foreground"
            >
              {{ $t('editor.dynamo.pageStats', { ...dynamoData.queryData.stats }) }}
              <template v-if="dynamoData.queryData.stats.capacity != null">
                · {{ dynamoData.queryData.stats.capacity }} RCU
              </template>
            </span>
          </div>
          <Button variant="outline" :disabled="busy" @click="handleReset">
            {{ $t('dialogOps.reset') }}
          </Button>
          <Button :disabled="!validationPassed || busy" @click="queryToDynamo">
            <Loader2 v-if="busy" class="mr-2 h-4 w-4 animate-spin" />
            {{ $t('dialogOps.execute') }}
          </Button>
        </CardFooter>
      </Card>
    </template>
    <template #2>
      <ResultPanel
        v-if="dynamoData.queryData.showResultPanel"
        :columns="displayColumns"
        :error="dynamoData.queryData.errorMessage"
        :data="dynamoData.queryData.data ?? []"
        :loading="busy"
        :pagination="{
          mode: 'cursor',
          page: queryPagination.page,
          pageSize: queryPagination.pageSize,
          hasNext: !!dynamoData.queryData.lastEvaluatedKeys[queryPagination.page],
        }"
        :closable="true"
        @update:page="page => loadQueryPage(() => changePage(page))"
        @update:page-size="size => loadQueryPage(() => changePageSize(size))"
        @close="handleCloseResultPanel"
      >
        <template #toolbar>
          <Button
            v-if="selectedRows.length"
            size="sm"
            variant="outline"
            class="h-7"
            :disabled="!!activeConnection?.readOnly || busy"
            @click="bulkOpen = true"
          >
            {{ $t('connection.safety.review') }} · {{ selectedRows.length }}
          </Button>
        </template>
        <template #cell="{ column, row }">
          <template v-if="column.key === 'actions'">
            <div class="flex items-center justify-center gap-1">
              <Checkbox
                v-if="!activeConnection?.readOnly"
                :checked="selectedRows.includes(row)"
                :aria-label="
                  $t('connection.safety.selectRow', {
                    number: (dynamoData.queryData.data?.indexOf(row) ?? 0) + 1,
                  })
                "
                @update:checked="val => toggleRow(row, !!val)"
              />
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <Button variant="ghost" size="icon" class="h-7 w-7" @click.stop>
                    <span class="i-carbon-overflow-menu-horizontal h-3.5 w-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" class="w-36">
                  <DropdownMenuItem @click="handleEdit(row)">
                    <span class="i-carbon-edit h-3.5 w-3.5 mr-2" />
                    {{ $t('editor.dynamo.editItem') }}
                  </DropdownMenuItem>
                  <DropdownMenuItem @click="handleCopyRow(row, 'json')">
                    <span class="i-carbon-json h-3.5 w-3.5 mr-2" />
                    {{ $t('editor.copyJson') }}
                  </DropdownMenuItem>
                  <DropdownMenuItem @click="handleCopyRow(row, 'csv')">
                    <span class="i-carbon-csv h-3.5 w-3.5 mr-2" />
                    {{ $t('editor.copyCsv') }}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    class="text-destructive focus:text-destructive"
                    @click="handleDeleteClick(row)"
                  >
                    <span class="i-carbon-trash-can h-3.5 w-3.5 mr-2" />
                    {{ $t('editor.dynamo.deleteItem') }}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </template>
          <span v-else>{{ formatCellValue(row[column.key]) }}</span>
        </template>
        <template #empty>
          <Empty>
            <template #icon>
              <div class="text-green-500 mb-4">✓</div>
            </template>
            <p class="font-medium">{{ $t('editor.dynamo.partiql.executionSuccess') }}</p>
            <p class="text-muted-foreground text-sm">
              {{ $t('editor.dynamo.partiql.noItemsReturned') }}
            </p>
          </Empty>
        </template>
      </ResultPanel>

      <delete-confirm-modal v-model:show="showDeleteModal" :keys="deletingKeys" />
    </template>
  </SplitPane>

  <ChangeRows
    v-if="
      bulkOpen &&
      selectedRows.length &&
      activeConnection?.type === DatabaseType.DYNAMODB &&
      activePanel.activeTable
    "
    :table="activePanel.activeTable"
    :connection="activeConnection"
    :rows="selectedItems"
    :keys="tableKeys"
    @close="closeBulk"
  />
  <!-- Edit Item Modal -->
  <edit-item
    v-model:show="showEditModal"
    :item="editingItem"
    :target="[activeConnection?.name, activePanel?.activeTable].filter(Boolean).join(' · ')"
    :busy="busy"
    :attribute-types="editingAttributeTypes"
    :partition-key-name="partitionKeyName"
    :partition-key-type="partitionKeyType"
    :sort-key-name="sortKeyName"
    :sort-key-type="sortKeyType"
    @submit="handleEditSubmit"
  />
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { useMessageService, useLoadingBarService } from '@/composables';
import {
  useResultExport,
  type ResultExportFormat,
} from '@/components/result/composables/useResultExport';
import { SplitPane } from '@/components/ui/split-pane';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormItem } from '@/components/ui/form';
import { Grid, GridItem } from '@/components/ui/grid';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/combobox';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Loader2 } from '@lucide/vue';
import {
  Connection,
  DatabaseType,
  DynamoDBConnection,
  useConnectionStore,
  useDbDataStore,
  useHistoryStore,
  useTabStore,
  findTable,
} from '../../../../store';
import { CustomError } from '../../../../common';
import { useLang } from '../../../../lang';
import EditItem from './edit-item.vue';
import ChangeRows from './change-rows.vue';
import { Checkbox } from '@/components/ui/checkbox';
import DeleteConfirmModal from './delete-confirm-modal.vue';
import { ResultPanel } from '@/components/result';
import { inferColumnTypes } from '@/components/result/columnTypes';
import type { ColumnDef } from '@/components/result';
import { Empty } from '@/components/ui/empty';
import {
  buildDynamoKeys,
  describeSchemaError,
  flattenDynamoColumns,
  formatDynamoCell,
  type DynamoKey,
} from '../utils';

const lang = useLang();

const connectionStore = useConnectionStore();

const { fetchIndices, updateItem } = connectionStore;
const { getDynamoIndexOrTableOption } = storeToRefs(connectionStore);

const tabStore = useTabStore();
const { activeConnection, activePanel } = storeToRefs(tabStore);

const dbDataStore = useDbDataStore();
const {
  getDynamoData,
  changePage,
  changePageSize,
  resetUiResults,
  resetUiQueryForm,
  refreshDynamoData,
} = dbDataStore;
const { dynamoData } = storeToRefs(dbDataStore);

const historyStore = useHistoryStore();

// Use store-persisted UI query form state
const dynamoQueryForm = computed({
  get: () => dynamoData.value.uiQueryForm,
  set: val => {
    dynamoData.value.uiQueryForm = val;
  },
});

const selectedIndexOrTable = computed({
  get: () => dynamoData.value.uiQueryForm.selectedIndexOrTable,
  set: val => {
    dynamoData.value.uiQueryForm.selectedIndexOrTable = val;
  },
});

const filterConditions = computed(() => [
  { label: lang.t('editor.dynamo.filterLabels.eq'), value: '=' },
  { label: lang.t('editor.dynamo.filterLabels.ne'), value: '!=' },
  { label: lang.t('editor.dynamo.filterLabels.lte'), value: '<=' },
  { label: lang.t('editor.dynamo.filterLabels.lt'), value: '<' },
  { label: lang.t('editor.dynamo.filterLabels.gte'), value: '>=' },
  { label: lang.t('editor.dynamo.filterLabels.gt'), value: '>' },
  { label: lang.t('editor.dynamo.filterLabels.between'), value: 'between' },
  { label: lang.t('editor.dynamo.filterLabels.exists'), value: 'attribute_exists' },
  { label: lang.t('editor.dynamo.filterLabels.notExists'), value: 'attribute_not_exists' },
  { label: lang.t('editor.dynamo.filterLabels.contains'), value: 'contains' },
  { label: lang.t('editor.dynamo.filterLabels.notContains'), value: 'not contain' },
  { label: lang.t('editor.dynamo.filterLabels.beginsWith'), value: 'begins_with' },
]);

const loadingRef = ref({ index: false, queryResult: false });
const busy = computed(() => loadingRef.value.queryResult || !!dynamoData.value.queryData.running);
const editorSize = ref(dynamoData.value.queryData.showResultPanel ? 0.5 : 1);

const message = useMessageService();
const loadingBar = useLoadingBarService();
const { copyResult } = useResultExport();

const handleCopyRow = (row: Record<string, unknown>, format: ResultExportFormat) => {
  void copyResult(row, format);
};

// Watch for showResultPanel changes and adjust split pane size
watch(
  () => dynamoData.value.queryData.showResultPanel,
  showPanel => {
    editorSize.value = showPanel ? 0.5 : 1;
  },
);

// Edit state
const showEditModal = ref(false);
const editingItem = ref<Record<string, unknown> | null>(null);
const editingAttributeTypes = ref<Record<string, string>>({});

const indexSelectDisabled = computed(() => !activePanel.value?.activeTable);

const needsValue = (operator: string) =>
  !['attribute_exists', 'attribute_not_exists'].includes(operator);
const sortConditions = computed(() =>
  filterConditions.value.filter(
    ({ value }) =>
      ['=', '>', '>=', '<', '<=', 'between'].includes(value) ||
      (value === 'begins_with' && selectedIndexOrTable.value?.sortKeyType !== 'N'),
  ),
);

const validationPassed = computed(() => {
  const { index, partitionKey, sortKey, sortOperator, sortEnd, formFilterItems } =
    dynamoQueryForm.value;
  if (!index || !selectedIndexOrTable.value || (sortKey && !partitionKey)) return false;
  if (sortOperator === 'between' && (!sortKey || !sortEnd)) return false;
  if (sortOperator && sortOperator !== '=' && !sortKey) return false;
  return formFilterItems.every(
    item =>
      item.key &&
      item.operator &&
      (!needsValue(item.operator) || (item.value && (item.operator !== 'between' || item.value2))),
  );
});

const getFilterError = (index: number, field: 'key' | 'operator' | 'value' | 'value2') => {
  const item = dynamoQueryForm.value.formFilterItems[index];
  if (!item || !(item.key || item.operator || item.value || item.value2) || item[field])
    return undefined;
  if (field === 'key') return lang.t('editor.dynamo.attributeNameRequired');
  if (field === 'operator') return lang.t('editor.dynamo.inputOperator');
  return lang.t('editor.dynamo.attributeValueRequired');
};

const showScanWarning = computed(
  () => !!dynamoQueryForm.value.index && !dynamoQueryForm.value.partitionKey,
);

const addFilterItem = () => {
  dynamoQueryForm.value.formFilterItems = [
    ...dynamoQueryForm.value.formFilterItems,
    { key: '', value: '', operator: '' },
  ];
};

const removeFilterItem = (index: number) => {
  dynamoQueryForm.value.formFilterItems = dynamoQueryForm.value.formFilterItems.filter(
    (_, i) => i !== index,
  );
};

const availableTargets = computed(() =>
  getDynamoIndexOrTableOption.value(
    activeConnection.value as DynamoDBConnection,
    activePanel.value?.activeTable,
  ),
);
const indicesOrTableOptions = computed(() =>
  availableTargets.value.map(item => ({
    ...item,
    value: item.label,
    label: [item.label, item.partitionKeyName, item.sortKeyName].filter(Boolean).join(' · '),
  })),
);

const handleSelectUpdate = (value: string) => {
  if (dynamoQueryForm.value.index !== value) {
    Object.assign(dynamoQueryForm.value, {
      partitionKey: null,
      sortKey: null,
      sortOperator: '=',
      sortEnd: undefined,
    });
  }
  selectedIndexOrTable.value = availableTargets.value.find(item => item.label === value);
  dynamoQueryForm.value.index = value;
};

const getLabel = (label: string) => {
  if (!selectedIndexOrTable.value) {
    return label;
  }
  switch (label) {
    case 'PARTITION_KEY':
      return `${selectedIndexOrTable.value.partitionKeyName} (PK · ${selectedIndexOrTable.value.partitionKeyType ?? 'S'})`;
    case 'SORT_KEY':
      return `${selectedIndexOrTable.value.sortKeyName} (SK · ${selectedIndexOrTable.value.sortKeyType ?? 'S'})`;
    default:
      return label;
  }
};

const handleIndexOpen = async (isOpen: boolean) => {
  if (!isOpen) {
    loadingRef.value.index = false;
    return;
  }
  loadingRef.value.index = true;
  try {
    const panel = activePanel.value;
    const tableName = activePanel.value?.activeTable;
    await fetchIndices(activeConnection.value as Connection, tableName);
    if (activePanel.value === panel && activePanel.value?.activeTable === tableName) {
      selectedIndexOrTable.value = availableTargets.value.find(
        item => item.label === dynamoQueryForm.value.index,
      );
    }
  } catch (err) {
    message.error(`status: ${(err as Error).name}, details: ${(err as Error).message}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3600,
    });
  } finally {
    loadingRef.value.index = false;
  }
};

const queryToDynamo = async (event?: MouseEvent) => {
  if (event?.preventDefault) {
    event.preventDefault();
  }
  if (busy.value) return;
  const target = dynamoData.value;
  const panel = activePanel.value;

  if (!activeConnection.value || !selectedIndexOrTable.value) {
    message.error(`status: 500, ${lang.t('connection.selectIndex')}`);
    return;
  }

  if (!validationPassed.value) {
    return;
  }

  const conn = activeConnection.value as DynamoDBConnection;
  const { partitionKey, sortKey, sortOperator, sortEnd, formFilterItems, index } =
    dynamoQueryForm.value;
  const tableName = activePanel.value?.activeTable;
  if (!tableName) {
    message.error(lang.t('dialogOps.noActiveTable'));
    return;
  }

  try {
    loadingRef.value.queryResult = true;
    loadingBar.start();

    await getDynamoData(conn, {
      tableName,
      partitionKey: partitionKey ?? undefined,
      sortKey: sortKey ?? undefined,
      sortOperator,
      sortEnd,
      filters: formFilterItems.map(item => ({ ...item })),
      index: index ?? undefined,
    });

    if (target !== dynamoData.value || activePanel.value !== panel) {
      loadingBar.finish();
      return;
    }
    const queryDesc = [
      partitionKey ? `PK=${partitionKey}` : null,
      sortKey
        ? ['SK', sortOperator ?? '=', sortKey, sortOperator === 'between' ? sortEnd : null]
            .filter(Boolean)
            .join(' ')
        : null,
      ...(formFilterItems
        ?.filter(f => f.key && f.operator)
        .map(f =>
          [
            f.key,
            f.operator,
            needsValue(f.operator) ? f.value : null,
            f.operator === 'between' ? f.value2 : null,
          ]
            .filter(Boolean)
            .join(' '),
        ) ?? []),
    ]
      .filter(Boolean)
      .join(', ');

    historyStore.addEntry({
      databaseType: DatabaseType.DYNAMODB,
      method: partitionKey ? 'Query' : 'Scan',
      path: tableName,
      index: index ?? undefined,
      qdsl: queryDesc || undefined,
      connectionName: conn.name,
      connectionId: conn.id!,
    });

    editorSize.value = 0.5;
    loadingBar.finish();
  } catch (error) {
    loadingBar.error();
    if (target !== dynamoData.value || activePanel.value !== panel) return;
    const { status, details } = error as CustomError;
    message.error(`status: ${status}, details: ${details}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3600,
    });
  } finally {
    loadingRef.value.queryResult = false;
  }
};

const loadQueryPage = async (request: () => Promise<void>) => {
  if (busy.value) return;
  const target = dynamoData.value;
  const panel = activePanel.value;
  loadingRef.value.queryResult = true;
  try {
    await request();
  } catch (error) {
    if (target !== dynamoData.value || activePanel.value !== panel) return;
    message.error(
      lang.t('editor.result.loadPageFailed', {
        reason: describeSchemaError(error),
      }),
    );
  } finally {
    loadingRef.value.queryResult = false;
  }
};

const handleReset = () => {
  resetUiQueryForm();
  editorSize.value = 1;
  resetUiResults();
};

const handleCloseResultPanel = () => {
  editorSize.value = 1;
  resetUiResults();
};

const activeTableSummary = computed(() => {
  const con = activeConnection.value as DynamoDBConnection | null;
  const tableName = activePanel.value?.activeTable;
  if (!con || !tableName) return undefined;
  return findTable(con, tableName);
});

const partitionKeyName = computed(() => activeTableSummary.value?.partitionKey?.name ?? '');
const partitionKeyType = computed(() => activeTableSummary.value?.partitionKey?.valueType ?? 'S');
const sortKeyName = computed(() => activeTableSummary.value?.sortKey?.name ?? undefined);
const sortKeyType = computed(() => activeTableSummary.value?.sortKey?.valueType ?? undefined);

const bulkOpen = ref(false);
const selectedRows = ref<Record<string, unknown>[]>([]);
const tableKeys = computed(() =>
  [
    { name: partitionKeyName.value, type: partitionKeyType.value },
    ...(sortKeyName.value ? [{ name: sortKeyName.value, type: sortKeyType.value ?? 'S' }] : []),
  ].filter(k => k.name),
);
const selectedItems = computed(() =>
  selectedRows.value.map(item => ({
    item,
    types:
      dynamoData.value.queryData.attributeTypes?.[
        dynamoData.value.queryData.data?.indexOf(item) ?? -1
      ] ?? {},
  })),
);
const toggleRow = (item: Record<string, unknown>, checked: boolean) => {
  selectedRows.value = checked
    ? [...selectedRows.value, item]
    : selectedRows.value.filter(r => r !== item);
};
const closeBulk = async (changed: boolean) => {
  bulkOpen.value = false;
  if (changed) {
    selectedRows.value = [];
    await loadQueryPage(refreshDynamoData);
  }
};
watch(
  [
    () => activePanel.value,
    () => activeConnection.value?.revision,
    () => dynamoData.value.queryData.data,
    () => activeConnection.value?.id,
    () => activePanel.value?.activeTable,
  ],
  () => {
    bulkOpen.value = false;
    selectedRows.value = [];
    showEditModal.value = false;
    showDeleteModal.value = false;
  },
);

const handleEdit = (row: Record<string, unknown>) => {
  editingItem.value = row;
  editingAttributeTypes.value =
    dynamoData.value.queryData.attributeTypes?.[
      dynamoData.value.queryData.data?.indexOf(row) ?? -1
    ] ?? {};
  showEditModal.value = true;
};

// Delete state
const showDeleteModal = ref(false);
const deletingKeys = ref<DynamoKey[]>([]);

const handleDeleteClick = (row: Record<string, unknown>) => {
  deletingKeys.value = buildDynamoKeys(
    row,
    partitionKeyName.value,
    partitionKeyType.value,
    sortKeyName.value,
    sortKeyType.value,
  );
  showDeleteModal.value = true;
};

// Flattened columns + actions column for the shared ResultPanel
const queryPagination = computed(() => dynamoData.value.queryData.pagination);

const displayColumns = computed<ColumnDef[]>(() => {
  const rows = dynamoData.value.queryData.data ?? [];
  const typeHints = inferColumnTypes(rows);
  const flattened: ColumnDef[] = flattenDynamoColumns(dynamoData.value.queryData.columns).map(
    col => ({
      ...col,
      dataType: typeHints[col.key],
    }),
  );
  if (!flattened.length) return flattened;
  return [
    ...flattened,
    {
      key: 'actions',
      title: lang.t('editor.dynamo.actions'),
      width: 80,
      align: 'center',
      ellipsis: false,
      sticky: 'right',
    },
  ];
});

const formatCellValue = formatDynamoCell;

type AttributeItem = {
  key: string;
  value: string | number | boolean | null;
  type: string;
};

const handleEditSubmit = async (
  keys: AttributeItem[],
  attributes: AttributeItem[],
  removed: string[],
  expected: AttributeItem[],
) => {
  if (!activeConnection.value) return;
  const tableName = activePanel.value?.activeTable;
  if (!tableName) return;

  try {
    loadingRef.value.queryResult = true;
    loadingBar.start();
    const snapshot = dynamoData.value.queryData;
    await updateItem(
      activeConnection.value as DynamoDBConnection,
      tableName,
      keys,
      attributes,
      removed,
      expected,
    );
    if (snapshot !== dynamoData.value.queryData || tableName !== activePanel.value?.activeTable) {
      loadingBar.finish();
      return;
    }
    message.success(lang.t('editor.dynamo.updateItemSuccess'));
    showEditModal.value = false;
    await refreshDynamoData();
    loadingBar.finish();
  } catch (error) {
    loadingBar.error();
    const { status, details } = error as CustomError;
    message.error(`status: ${status}, details: ${details}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3600,
    });
  } finally {
    loadingRef.value.queryResult = false;
  }
};
</script>

<style scoped>
.ui-editor {
  width: 100%;
  /* Flex child of .dynamo-editor (column, shares space with ToolBar):
     height:100% would overflow by the toolbar height and push the result
     footer out of view. */
  flex: 1;
  min-height: 0;
}

.ui-editor .query-container {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ui-editor .query-form {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ui-editor .additional-filter-container {
  width: 100%;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ui-editor .filter-card-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.ui-editor .filter-scroll-area {
  height: 100%;
  max-height: 100%;
}

.card-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}

.ui-editor .query-container {
  container-type: inline-size;
}
@container (max-width: 680px) {
  .query-fields {
    min-height: 0;
    overflow: auto;
    padding: 12px;
  }
  .ui-editor .query-form,
  .ui-editor .additional-filter-container,
  .ui-editor .filter-card-content,
  .ui-editor .filter-scroll-area {
    height: auto;
    max-height: none;
    flex: none;
    overflow: visible;
  }
  .query-row {
    grid-template-columns: minmax(0, 1fr) !important;
    row-gap: 8px !important;
  }
  .query-row > :deep(*) {
    grid-column: auto !important;
    min-width: 0;
  }
  .filter-row {
    padding-block: 8px;
    border-bottom: 1px solid hsl(var(--border));
  }
  .card-footer {
    padding: 8px 12px;
    gap: 8px;
  }
  .card-footer > div {
    width: 100%;
    overflow-wrap: anywhere;
    flex-wrap: wrap;
  }
  .query-container :deep(button:not([role='switch'], [role='checkbox'])),
  .query-container :deep(input) {
    min-height: 44px;
  }
}
</style>
