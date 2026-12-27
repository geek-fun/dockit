<template>
  <SplitPane
    v-model:size="editorSize"
    editor
    :running="loadingRef"
    direction="vertical"
    class="partiql-editor"
  >
    <template #1>
      <div class="editor-container">
        <div id="partiql-editor" ref="editorRef" class="monaco-editor-container" />
        <!-- Context menu for gutter actions -->
        <div
          v-if="contextMenuVisible"
          class="partiql-context-menu"
          :style="{ top: `${contextMenuPosition.y}px`, left: `${contextMenuPosition.x}px` }"
          @click.stop
        >
          <ul ref="contextMenuRef" role="menu" @keydown="handleMenuKeydown">
            <li
              v-for="(item, index) in menuItems"
              :key="item.action"
              role="menuitem"
              tabindex="-1"
              :class="['menu-item', index === highlightedIndex && 'bg-accent']"
              @click="handleContextMenuAction(item.action as any)"
              @keydown.enter.prevent="handleContextMenuAction(item.action as any)"
              @keydown.space.prevent="handleContextMenuAction(item.action as any)"
            >
              <span>{{ item.label }}</span>
              <span v-if="item.shortcut" class="shortcut">{{ item.shortcut }}</span>
            </li>
          </ul>
        </div>
      </div>
    </template>
    <template #2>
      <ResultPanel
        v-if="partiqlData.showResultPanel"
        :key="partiqlPanelKey"
        :error="partiqlData.errorMessage"
        :error-title="$t('editor.dynamo.partiql.error')"
        :columns="displayColumns"
        :data="partiqlData.data"
        :total="partiqlData.count"
        :loading="loadingRef"
        :pagination="pagination"
        :closable="true"
        @next-page="handleNextPage"
        @prev-page="handlePrevPage"
        @first-page="handleFirstPage"
        @update:page-size="handlePageSizeChange"
        @close="handleCloseResultPanel"
      >
        <template #cell="{ column, row }">
          <template v-if="column.key === 'actions'">
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button variant="ghost" size="icon" class="h-7 w-7" @click.stop>
                  <span class="i-carbon-overflow-menu-horizontal h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-36">
                <DropdownMenuItem v-if="canChange(row)" @click="handleEdit(row)">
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
                <DropdownMenuSeparator v-if="canChange(row)" />
                <DropdownMenuItem
                  v-if="canChange(row)"
                  class="text-destructive focus:text-destructive"
                  @click="handleDeleteClick(row)"
                >
                  <span class="i-carbon-trash-can h-3.5 w-3.5 mr-2" />
                  {{ $t('editor.dynamo.deleteItem') }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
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

  <!-- Edit Item Modal -->
  <edit-item
    v-model:show="showEditModal"
    :item="editingItem"
    :target="[activeConnection?.name, activePanel?.activeTable].filter(Boolean).join(' · ')"
    :busy="loadingRef"
    :attribute-types="editingAttributeTypes"
    :partition-key-name="partitionKeyName"
    :partition-key-type="partitionKeyType"
    :sort-key-name="sortKeyName"
    :sort-key-type="sortKeyType"
    @submit="handleEditSubmit"
  />
</template>

<script setup lang="ts">
import { listen } from '@tauri-apps/api/event';
import { platform } from '@tauri-apps/plugin-os';
import { useMessageService, useLoadingBarService } from '@/composables';
import {
  useResultExport,
  type ResultExportFormat,
} from '@/components/result/composables/useResultExport';
import { storeToRefs } from 'pinia';
import { SplitPane } from '@/components/ui/split-pane';
import { CustomError, jsonify } from '../../../../common';
import {
  bindTouchEditor,
  clearPartiqlValidation,
  createDebouncedValidator,
  Editor,
  getPartiqlStatementDecorations,
  getStatementAtLine,
  monaco,
  parsePartiqlStatements,
  partiqlExecutionGutterClass,
  partiqlSampleQueries,
  setPartiqlDynamicOptions,
  validatePartiqlModel,
} from '../../../../common/monaco';
import { setupEditorKeyboardShortcuts, useEditorInsertCode } from '../../../../composables';
import type { PartiqlDecoration, PartiqlStatement } from '../../../../common/monaco/partiql';
import { useLang } from '../../../../lang';
import {
  DatabaseType,
  DynamoDBConnection,
  useAppStore,
  useTabStore,
  useDbDataStore,
  useConnectionStore,
  useHistoryStore,
  findTable,
} from '../../../../store';
import { ResultPanel } from '@/components/result';
import { inferColumnTypes } from '@/components/result/columnTypes';
import type { ColumnDef } from '@/components/result';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Empty } from '@/components/ui/empty';
import EditItem from './edit-item.vue';
import DeleteConfirmModal from './delete-confirm-modal.vue';
import { usePartiqlPagination } from '../composables';
import {
  buildDynamoKeys,
  editablePartiqlTable,
  describeSchemaError,
  flattenDynamoColumns,
  formatDynamoCell,
  type DynamoKey,
} from '../utils';

const lang = useLang();
const message = useMessageService();
const loadingBar = useLoadingBarService();
const { copyResult } = useResultExport();

const handleCopyRow = (row: Record<string, unknown>, format: ResultExportFormat) => {
  void copyResult(row, format);
};

const appStore = useAppStore();
const { getEditorTheme, getEditorOptions } = appStore;
const { themeType, editorConfig } = storeToRefs(appStore);

const tabStore = useTabStore();
const { saveContent } = tabStore;
const { activePanel, activeConnection } = storeToRefs(tabStore);

const dbDataStore = useDbDataStore();
const { dynamoData } = storeToRefs(dbDataStore);

const historyStore = useHistoryStore();
const partiqlData = computed(() => dynamoData.value.partiqlData);
// Remount the result panel when a new statement is executed.
const partiqlPanelKey = computed(
  () => `${partiqlData.value.lastExecutedStatement ?? ''}#${partiqlRunId.value}`,
);

let editor: Editor | null = null;
let cleanupKeyboardShortcuts: (() => void) | null = null;
const editorRef = ref<HTMLElement>();
const editorSize = ref(partiqlData.value.showResultPanel ? 0.5 : 1);
const editing = ref(false);
const loadingRef = computed(() => editing.value || !!partiqlData.value.running);
watch(partiqlData, data => {
  editorSize.value = data.showResultPanel ? 0.5 : 1;
});
const {
  pagination,
  nextPage: handleNextPage,
  previousPage: handlePrevPage,
  firstPage: handleFirstPage,
  setPageSize: handlePageSizeChange,
  reset: resetPagination,
} = usePartiqlPagination(partiqlData, loadingRef, async token => {
  const statement = partiqlData.value.lastExecutedStatement;
  return statement ? executePartiqlStatement(statement, token, 'replace') : false;
});

const editorPanel = activePanel.value;
useEditorInsertCode(() => editor);

// Gutter decorations state
let executeDecorations: Array<PartiqlDecoration | string> = [];
let partiqlStatements: PartiqlStatement[] = [];

// Monaco editor target type for gutter line decorations
// See: https://microsoft.github.io/monaco-editor/api/enums/editor.MouseTargetType.html
const MOUSE_TARGET_TYPE_GUTTER_LINE_DECORATIONS = 4;

// Debounced syntax validation (300ms delay for performance)
const debouncedValidate = createDebouncedValidator((model: monaco.editor.ITextModel) => {
  validatePartiqlModel(model);
}, 300);

const contextMenuVisible = ref(false);
const contextMenuPosition = ref({ x: 0, y: 0 });
const contextMenuStatementLine = ref<number | null>(null);

const cmdKey = computed(() => (platform() === 'macos' ? '⌘' : 'Ctrl+'));

const contextMenuRef = ref<HTMLElement | null>(null);
const highlightedIndex = ref(0);

const menuItems = computed(() => [
  {
    action: 'execute',
    label: lang.t('editor.dynamo.partiql.contextMenu.execute'),
    shortcut: `${cmdKey.value}↵`,
  },
  {
    action: 'format',
    label: lang.t('editor.dynamo.partiql.contextMenu.format'),
    shortcut: `${cmdKey.value}I`,
  },
  { action: 'copy', label: lang.t('editor.dynamo.partiql.contextMenu.copy') },
]);

const handleMenuKeydown = (e: KeyboardEvent) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    highlightedIndex.value = (highlightedIndex.value + 1) % menuItems.value.length;
    focusMenuItem(highlightedIndex.value);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    highlightedIndex.value =
      (highlightedIndex.value - 1 + menuItems.value.length) % menuItems.value.length;
    focusMenuItem(highlightedIndex.value);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    hideContextMenu();
  }
};

const focusMenuItem = (index: number) => {
  nextTick(() => {
    if (contextMenuRef.value) {
      const items = contextMenuRef.value.querySelectorAll('li');
      if (items[index]) {
        (items[index] as HTMLElement).focus();
      }
    }
  });
};

watch(contextMenuVisible, visible => {
  if (visible) {
    highlightedIndex.value = 0;
    focusMenuItem(0);
  }
});

const insertSampleQuery = (key: string) => {
  if (!editor) return;

  const query = partiqlSampleQueries[key as keyof typeof partiqlSampleQueries];
  if (!query) return;

  let queryText = query;
  if (activeConnection.value) {
    const tableName = activePanel.value?.activeTable ?? 'tablename';
    queryText = query.replace(/"tablename"/g, `"${tableName}"`);
  }

  insertRawQueryText(queryText);
};

const insertRawQueryText = (queryText: string) => {
  if (!editor) return;

  const model = editor.getModel();
  if (model) {
    const position = editor.getPosition();
    if (!position) return;

    const currentLineLength = model.getLineLength(position.lineNumber);
    const insertText = '\n\n' + queryText;

    model.pushEditOperations(
      [],
      [
        {
          range: new monaco.Range(
            position.lineNumber,
            currentLineLength + 1,
            position.lineNumber,
            currentLineLength + 1,
          ),
          text: insertText,
        },
      ],
      () => null,
    );

    const newLineNumber = position.lineNumber + 2;
    editor.setPosition({ lineNumber: newLineNumber, column: 1 });
    editor.revealLine(newLineNumber);
  }
};

/**
 * Execute PartiQL statement with state management
 * Encapsulates the common logic for executing statements and managing state
 */
const partiqlRunId = ref(0);

const executePartiqlStatement = async (
  statement: string,
  nextToken?: string | null,
  mode: 'append' | 'replace' = 'append',
): Promise<boolean> => {
  if (editorPanel !== activePanel.value || partiqlData.value.running) return false;
  if (!activeConnection.value) {
    message.error(lang.t('editor.establishedRequired'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return false;
  }

  const tableName = (() => {
    const match =
      statement.match(/FROM\s+"([^"]+)"/i) ??
      statement.match(/INTO\s+"([^"]+)"/i) ??
      statement.match(/UPDATE\s+"([^"]+)"/i) ??
      statement.match(/DELETE\s+FROM\s+"([^"]+)"/i);
    return editablePartiqlTable(statement) ?? match?.[1] ?? activePanel.value?.activeTable;
  })();
  if (!tableName) {
    message.error(lang.t('dialogOps.noActiveTable'));
    return false;
  }

  // Set editor size to show results panel; a fresh execution also restarts
  // cursor navigation at page 1.
  const isFreshQuery = mode !== 'replace' && !nextToken;
  if (isFreshQuery) {
    editorSize.value = 0.5;
    resetPagination();
    partiqlRunId.value += 1;
  }

  loadingBar.start();

  const panel = activePanel.value;
  const target = partiqlData.value;
  try {
    const connection = activeConnection.value as DynamoDBConnection;
    await dbDataStore.executePartiqlStatement(connection, tableName, statement, {
      nextToken,
      mode,
    });

    if (activePanel.value !== panel || target !== partiqlData.value) {
      loadingBar.finish();
      return true;
    }
    if (isFreshQuery) {
      historyStore.addEntry({
        databaseType: DatabaseType.DYNAMODB,
        method: 'PartiQL',
        path: tableName,
        qdsl: statement,
        connectionName: activeConnection.value.name,
        connectionId: activeConnection.value.id!,
      });
    }

    loadingBar.finish();
    return true;
  } catch (err) {
    loadingBar.error();
    if (activePanel.value !== panel || target !== partiqlData.value) return false;
    const reason = describeSchemaError(err);
    message.error(
      mode === 'replace' ? lang.t('editor.result.loadPageFailed', { reason }) : `Error: ${reason}`,
      {
        closable: true,
        keepAliveOnHover: true,
      },
    );
    return false;
  }
};

/**
 * Refresh gutter decorations for PartiQL statements
 */
const refreshStatementDecorations = () => {
  if (!editor) return;

  const model = editor.getModel();
  if (!model) return;

  const content = model.getValue();
  partiqlStatements = parsePartiqlStatements(content);
  const freshDecorations = getPartiqlStatementDecorations(partiqlStatements);

  // @See https://github.com/Microsoft/monaco-editor/issues/913#issuecomment-396537569
  executeDecorations = editor.deltaDecorations(
    executeDecorations as Array<string>,
    freshDecorations,
  ) as unknown as PartiqlDecoration[];
};

/**
 * Execute a PartiQL statement at a specific line number
 */
const executeStatementAtLine = async (lineNumber: number) => {
  if (loadingRef.value) return;
  if (!editor || !activeConnection.value) {
    message.error(lang.t('editor.establishedRequired'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  const statement = getStatementAtLine(partiqlStatements, lineNumber);
  if (!statement) {
    message.warning(lang.t('editor.dynamo.partiql.noStatementFound'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  await executePartiqlStatement(statement.statement);
};

/**
 * Copy a PartiQL statement at a specific line number to clipboard
 */
const copyStatementAtLine = async (lineNumber: number) => {
  const statement = getStatementAtLine(partiqlStatements, lineNumber);
  if (!statement) {
    message.warning(lang.t('editor.dynamo.partiql.noStatementFound'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  try {
    if (!navigator.clipboard) {
      throw new Error('Clipboard API not supported');
    }
    await navigator.clipboard.writeText(statement.statement);
    message.success(lang.t('editor.copySuccess'));
  } catch (err) {
    message.error(`${lang.t('editor.copyFailure')}: ${jsonify.stringify(err)}`, {
      closable: true,
      keepAliveOnHover: true,
    });
  }
};

/**
 * Hide context menu
 */
const hideContextMenu = () => {
  contextMenuVisible.value = false;
  contextMenuStatementLine.value = null;
};

/**
 * Handle context menu action
 */
const handleContextMenuAction = (action: 'execute' | 'copy' | 'format') => {
  const lineNumber = contextMenuStatementLine.value;
  hideContextMenu();

  if (lineNumber === null) return;

  if (action === 'execute') {
    executeStatementAtLine(lineNumber);
  } else if (action === 'copy') {
    copyStatementAtLine(lineNumber);
  } else if (action === 'format') {
    editor?.trigger('keyboard', 'editor.action.formatDocument', {});
  }
};

/**
 * Handle click outside context menu to close it
 */
const handleDocumentClick = (event: MouseEvent) => {
  if (contextMenuVisible.value) {
    const target = event.target as HTMLElement;
    if (!target.closest('.partiql-context-menu')) {
      hideContextMenu();
    }
  }
};

/**
 * Get the PartiQL statement to execute based on selection or cursor position
 * Returns the statement and whether it was found
 */
const getStatementToExecute = (): { statement: string; found: boolean } => {
  if (!editor) return { statement: '', found: false };

  const model = editor.getModel();
  if (!model) return { statement: '', found: false };

  const selection = editor.getSelection();

  // If user has selected text, use that
  if (selection && !selection.isEmpty()) {
    const selectedText = model.getValueInRange(selection).trim();
    if (selectedText) {
      return { statement: selectedText, found: true };
    }
  }

  // Otherwise, scan bidirectionally from cursor to find statement boundaries.
  // Boundaries: empty lines, semicolons, or column-0 --/-- lines (indented -- is inline).
  const position = editor.getPosition();
  if (!position) return { statement: '', found: false };

  const fullText = model.getValue();
  const lines = fullText.split('\n');
  const currentLineIndex = position.lineNumber - 1;

  const isBoundary = (line: string, original: string): boolean =>
    line === '' || line.endsWith(';') || (line.startsWith('--') && original.startsWith('--'));

  let startLine = currentLineIndex;
  for (let i = currentLineIndex; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (i < currentLineIndex && isBoundary(trimmed, lines[i])) {
      startLine = i + 1;
      break;
    }
    if (i === 0) startLine = 0;
  }

  let endLine = currentLineIndex;
  for (let i = currentLineIndex; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.endsWith(';')) {
      endLine = i;
      break;
    }
    if (i > currentLineIndex && isBoundary(trimmed, lines[i])) {
      endLine = i - 1;
      break;
    }
    if (i === lines.length - 1) endLine = i;
  }

  const statementLines = lines.slice(startLine, endLine + 1);
  const statement = statementLines.join('\n').trim().replace(/;$/, '');

  return { statement, found: statement.length > 0 };
};

const executeQuery = async () => {
  if (loadingRef.value) return;
  if (!editor || !activeConnection.value) {
    message.error(lang.t('editor.establishedRequired'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  // Use smart statement extraction
  const { statement, found } = getStatementToExecute();

  if (!found || !statement) {
    message.warning(lang.t('editor.dynamo.partiql.noStatementFound'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  await executePartiqlStatement(statement);
};

const handleCloseResultPanel = () => {
  editorSize.value = 1;
  resetPagination();
  dbDataStore.resetPartiqlData();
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

// Edit/Delete state
const showEditModal = ref(false);
const editingItem = ref<Record<string, unknown> | null>(null);
const editingAttributeTypes = ref<Record<string, string>>({});

const canChange = (row: Record<string, unknown>): boolean =>
  !activeConnection.value?.readOnly &&
  !!partitionKeyName.value &&
  !!activePanel.value?.activeTable &&
  editablePartiqlTable(partiqlData.value.lastExecutedStatement) ===
    activePanel.value?.activeTable &&
  Object.prototype.hasOwnProperty.call(row, partitionKeyName.value) &&
  (!sortKeyName.value || Object.prototype.hasOwnProperty.call(row, sortKeyName.value));

const handleEdit = async (row: Record<string, unknown>) => {
  editingItem.value = row;
  editingAttributeTypes.value =
    partiqlData.value.attributeTypes?.[partiqlData.value.data?.indexOf(row) ?? -1] ?? {};
  showEditModal.value = true;
};

// Delete state
const showDeleteModal = ref(false);
const deletingKeys = ref<DynamoKey[]>([]);

watch(
  [
    () => activePanel.value,
    () => activePanel.value?.activeTable,
    () => activeConnection.value?.revision,
    () => activeConnection.value?.id,
    () => partiqlData.value.data,
  ],
  () => {
    showDeleteModal.value = false;
    showEditModal.value = false;
    editingItem.value = null;
    deletingKeys.value = [];
  },
);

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
const displayColumns = computed<ColumnDef[]>(() => {
  const typeHints = inferColumnTypes(partiqlData.value.data ?? []);
  const flattened: ColumnDef[] = flattenDynamoColumns(partiqlData.value.columns).map(col => ({
    ...col,
    dataType: typeHints[col.key],
  }));
  if (flattened.length > 0) {
    flattened.push({
      key: 'actions',
      title: lang.t('editor.dynamo.actions'),
      width: 60,
      align: 'center',
      ellipsis: false,
      sticky: 'right',
    });
  }
  return flattened;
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
  if (
    !showEditModal.value ||
    !activeConnection.value ||
    !editingItem.value ||
    !canChange(editingItem.value)
  )
    return;
  const tableName = activePanel.value?.activeTable;
  if (!tableName) return;

  try {
    editing.value = true;
    loadingBar.start();
    const snapshot = partiqlData.value;
    const { updateItem } = useConnectionStore();
    await updateItem(
      activeConnection.value as DynamoDBConnection,
      tableName,
      keys,
      attributes,
      removed,
      expected,
    );
    if (snapshot !== partiqlData.value || tableName !== activePanel.value?.activeTable) {
      loadingBar.finish();
      return;
    }
    message.success(lang.t('editor.dynamo.updateItemSuccess'));
    showEditModal.value = false;
    // Refresh results by re-executing the last statement
    if (
      partiqlData.value.lastExecutedStatement &&
      /^\s*select\b/i.test(partiqlData.value.lastExecutedStatement)
    ) {
      await executePartiqlStatement(partiqlData.value.lastExecutedStatement);
    }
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
    editing.value = false;
  }
};

const saveModelContent = async (
  validateFile: boolean,
  displayError: boolean,
  displaySuccess: boolean,
) => {
  const model = editor?.getModel();
  if (!model || editorPanel !== activePanel.value) return;

  try {
    await saveContent(editorPanel, model.getValue() || '', validateFile);
    if (displaySuccess) {
      message.success(lang.t('dialogOps.fileSaveSuccess'), { duration: 1000 });
    }
  } catch (err) {
    if (displayError) {
      message.error((err as CustomError).details, {
        closable: true,
        keepAliveOnHover: true,
      });
    }
  }
};

// Setup Monaco editor
const setupEditor = () => {
  if (!editorRef.value) return;

  editor = monaco.editor.create(editorRef.value, {
    theme: getEditorTheme(),
    value: activePanel.value.content ?? '',
    language: 'partiql',
    automaticLayout: true,
    scrollBeyondLastLine: false,
    wordWrap: 'on',
    ...getEditorOptions(),
  });

  if (!editor) return;

  editor.onDidChangeModelContent(() => {
    saveModelContent(false, false, false);
    // Update gutter decorations when content changes
    refreshStatementDecorations();
    // Trigger debounced syntax validation
    const model = editor?.getModel();
    if (model) {
      debouncedValidate(model);
    }
  });

  // Initial decoration refresh
  refreshStatementDecorations();

  // Initial syntax validation
  const model = editor.getModel();
  if (model) {
    const options = getEditorOptions();
    model.updateOptions({ tabSize: options.tabSize, insertSpaces: options.insertSpaces });
    validatePartiqlModel(model);
  }

  // Handle left-click on gutter execute button
  editor.onMouseDown(({ event, target }) => {
    // Hide context menu on any click
    hideContextMenu();

    if (
      event.leftButton &&
      target.type === MOUSE_TARGET_TYPE_GUTTER_LINE_DECORATIONS &&
      target.element?.classList &&
      Object.values(target.element.classList).includes(partiqlExecutionGutterClass)
    ) {
      executeStatementAtLine(target.position.lineNumber);
    }
  });

  // Handle right-click on gutter execute button for context menu
  editor.onContextMenu(({ event, target }) => {
    if (
      target.type === MOUSE_TARGET_TYPE_GUTTER_LINE_DECORATIONS &&
      target.element?.classList &&
      Object.values(target.element.classList).includes(partiqlExecutionGutterClass)
    ) {
      event.preventDefault();
      event.stopPropagation();

      // Position context menu near the click
      contextMenuPosition.value = {
        x: event.posx,
        y: event.posy,
      };
      contextMenuStatementLine.value = target.position.lineNumber;
      contextMenuVisible.value = true;
    }
  });

  // Auto indent (Ctrl+I or Cmd+I)
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI, () => {
    editor!.trigger('keyboard', 'editor.action.formatDocument', {});
  });

  // Trigger autocomplete (Ctrl+Space or Cmd+Space)
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Space, () => {
    editor!.trigger('keyboard', 'editor.action.triggerSuggest', {});
  });

  // Submit/execute query (Ctrl+Enter or Cmd+Enter)
  const runCurrent = () => {
    executeQuery();
  };
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, runCurrent);
  bindTouchEditor(editor, {
    gutterClass: partiqlExecutionGutterClass,
    runLine: line => executeStatementAtLine(line),
    runCurrent,
  });

  // Toggle Fold: platform-specific (Ctrl+Shift+L on Windows/Linux, Cmd+Alt+L on macOS)
  // Ctrl+Shift+F/E are claimed by Sogou/Microsoft Pinyin IME on Windows, so use Ctrl+Shift+L.
  if (platform() === 'windows' || platform() === 'linux') {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyL, () => {
      editor!.trigger('keyboard', 'editor.toggleFold', {});
    });
  } else {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyL, () => {
      editor!.trigger('keyboard', 'editor.toggleFold', {});
    });
  }

  /**
   * Save file (Ctrl+S or Cmd+S on Windows only)
   * On macOS and Linux, the OS handles Cmd+S/Ctrl+S natively via the saveFile event
   * @see https://github.com/tauri-apps/wry/issues/451
   */
  if (platform() === 'windows') {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      saveModelContent(true, true, true);
    });
  }

  // Keyboard shortcut for context menu (Shift+F10 or ContextMenu key)
  editor.addAction({
    id: 'show-context-menu',
    label: lang.t('editor.showContextMenu'),
    keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F10],
    run: ed => {
      const position = ed.getPosition();
      if (!position) return;

      const coords = ed.getScrolledVisiblePosition(position);
      const domNode = ed.getDomNode();
      if (coords && domNode) {
        const rect = domNode.getBoundingClientRect();
        contextMenuPosition.value = {
          x: rect.left + coords.left,
          y: rect.top + coords.top + 20, // offset slightly below cursor
        };
        contextMenuStatementLine.value = position.lineNumber;
        contextMenuVisible.value = true;
      }
    },
  });

  // Layout-dependent shortcuts (/) are handled via DOM keydown events
  // instead of Monaco's addCommand, which assumes US keyboard layout.
  // Chord shortcuts (Ctrl+K,Ctrl+0 / Ctrl+K,Ctrl+J) also use DOM events to share chord state.
  // See: src/composables/useKeyboardShortcuts.ts
  // Note: Ctrl/Cmd+Shift+/ (show shortcuts dialog) is handled globally at connect/index.vue
  cleanupKeyboardShortcuts = setupEditorKeyboardShortcuts(editor, {
    shortcuts: [
      {
        key: '/',
        ctrlOrMeta: true,
        handler: () => editor!.trigger('keyboard', 'editor.action.commentLine', {}),
      },
    ],
    chords: [
      {
        // Fold All Except Current: Ctrl/Cmd+K, Ctrl/Cmd+0
        // Uses '0' (like VS Code's Fold All) — works on all keyboard layouts
        // unlike '-' which requires Shift on AZERTY, or 'f' which conflicts
        // with Monaco's built-in Format Selection (Ctrl/Cmd+K, Ctrl/Cmd+F)
        first: { key: 'k', ctrlOrMeta: true },
        second: { key: '0', ctrlOrMeta: true },
        handler: () => {
          editor!.trigger('keyboard', 'editor.foldAll', {});
          editor!.trigger('keyboard', 'editor.unfoldRecursively', {});
        },
      },
      {
        first: { key: 'k', ctrlOrMeta: true },
        second: { key: 'j', ctrlOrMeta: true },
        handler: () => {
          editor!.trigger('keyboard', 'editor.unfoldAll', {});
        },
      },
    ],
  });

  // Update dynamic options for autocomplete
  if (activeConnection.value) {
    const con = activeConnection.value as DynamoDBConnection;
    const tableNames = (con.tables ?? []).map(t => t.name);
    const activeTable = activePanel.value?.activeTable;
    const summary = activeTable ? findTable(con, activeTable) : undefined;
    setPartiqlDynamicOptions({
      tableNames,
      activeTable: activeTable ?? '',
      attributeKeys: summary?.attributeDefinitions?.map(attr => attr.attributeName) ?? [],
    });
  }
};

// Watch for theme changes
watch(themeType, () => {
  const vsTheme = getEditorTheme();
  editor?.updateOptions({ theme: vsTheme });
});

watch(
  editorConfig,
  () => {
    const options = getEditorOptions();
    editor?.updateOptions(options);
    editor?.getModel()?.updateOptions({
      tabSize: options.tabSize,
      insertSpaces: options.insertSpaces,
    });
  },
  { deep: true },
);

// Watch for connection changes to update autocomplete options
watch(activeConnection, newConnection => {
  if (newConnection) {
    const con = newConnection as DynamoDBConnection;
    const tableNames = (con.tables ?? []).map(t => t.name);
    const activeTable = activePanel.value?.activeTable;
    const summary = activeTable ? findTable(con, activeTable) : undefined;
    setPartiqlDynamicOptions({
      tableNames,
      activeTable: activeTable ?? '',
      attributeKeys: summary?.attributeDefinitions?.map(attr => attr.attributeName) ?? [],
    });
  }
});

// File save listener
let disposed = false;
const saveFileListener = ref<() => void>();

const setupFileListener = async () => {
  const unlisten = await listen('saveFile', async () => {
    await saveModelContent(true, true, true);
  });
  if (disposed) unlisten();
  else saveFileListener.value = unlisten;
};

onMounted(async () => {
  setupEditor();
  void setupFileListener();
  // Add document click listener for context menu
  document.addEventListener('click', handleDocumentClick);
});

onUnmounted(() => {
  disposed = true;
  saveFileListener.value?.();
  // Remove document click listener
  document.removeEventListener('click', handleDocumentClick);
  // Clean up DOM keyboard shortcut listeners
  cleanupKeyboardShortcuts?.();
  // Clear validation markers before disposing
  const model = editor?.getModel();
  if (model) {
    clearPartiqlValidation(model);
  }
  editor?.dispose();
});

// Expose methods for parent component
defineExpose({
  executeQuery,
  insertSampleQuery,
  insertRawQueryText,
  getLoadingState: () => loadingRef.value,
});
</script>

<style scoped>
.partiql-editor {
  width: 100%;
  flex: 1;
  min-height: 0;
}

.partiql-editor .editor-container {
  width: 100%;
  height: 100%;
  position: relative;
}

.partiql-editor .monaco-editor-container {
  width: 100%;
  height: 100%;
}

.partiql-context-menu {
  position: fixed;
  background-color: hsl(var(--background));
  border: 1px solid hsl(var(--border));
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  z-index: 10000;
  border-radius: 4px;
  overflow: hidden;
}

.partiql-context-menu ul {
  list-style: none;
  margin: 0;
  padding: 4px 0;
  min-width: 180px;
}

.partiql-context-menu li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 6px 12px;
  cursor: pointer;
  font-size: var(--font-size-body);
}

.partiql-context-menu li .shortcut {
  font-size: var(--font-size-dense);
  opacity: 0.5;
  white-space: nowrap;
}

.partiql-context-menu li:hover {
  background: hsl(var(--accent));
}

:deep(.partiql-execute-decoration) {
  cursor: pointer;
  width: 0;
  height: 0;
  margin-top: 0;
  margin-left: 4px;
  border-radius: 4px;
  border-style: solid;
  border-width: 10px 0 10px 12px;
  border-color: transparent transparent transparent hsl(var(--primary));
}
</style>
