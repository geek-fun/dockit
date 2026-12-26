<template>
  <SplitPane
    v-model:size="queryEditorSize"
    editor
    :running="resultLoading"
    direction="vertical"
    class="editor"
  >
    <template #1>
      <div class="query-editor-container">
        <div id="mongo-query-editor" ref="queryEditorRef" />
        <!-- Context menu for gutter actions -->
        <div
          v-if="contextMenuVisible"
          class="mongo-context-menu"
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
        v-if="resultPanelVisible"
        :key="resultQueryId"
        :columns="resultColumns"
        :data="resultDocuments"
        :total="resultTotal"
        :fetched-count="resultDocuments.length"
        :meta-summary="resultTruncationHint"
        :loading="resultLoading"
        :error="resultError"
        :pagination="resultPagination"
        :view-modes="['table', 'tree', 'json']"
        :empty-text="$t('editor.mongo.noDocuments')"
        row-key="_id"
        :closable="true"
        :row-class-name="rowClassName"
        class="result-panel-area"
        @close="handleResultClose"
        @refresh="executeCurrentStatement"
        @row-click="handleRowClick"
        @update:page="selectedRowIndex = null"
        @update:page-size="selectedRowIndex = null"
      >
        <template #toolbar>
          <Button
            v-if="resultCollection"
            size="sm"
            variant="ghost"
            class="h-6 px-2 text-xs"
            @click="handleInsertClick"
          >
            <span class="i-carbon-add h-3.5 w-3.5 mr-1" />
            {{ $t('editor.mongo.insertDocument') }}
          </Button>
          <span v-if="resultTotal !== undefined && resultTotal >= 0" class="status-text">
            {{ $t('editor.mongo.totalDocuments', { count: resultTotal }) }}
          </span>
          <span v-if="resultQueryTime !== undefined" class="status-text dimmed">
            ({{ resultQueryTime }}ms)
          </span>
        </template>

        <template #empty>
          <template v-if="resultExecuted && !resultHasData">
            <Empty>
              <template #icon>
                <div class="text-green-500 mb-4">✓</div>
              </template>
              <p class="font-medium">{{ $t('editor.mongo.executionSuccess') }}</p>
            </Empty>
          </template>
          <Empty v-else :description="$t('editor.mongo.noDocuments')" />
        </template>

        <template #cell="{ column, row }">
          <template v-if="column.key === 'actions' && resultCollection">
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button variant="ghost" size="icon" class="h-7 w-7" @click.stop>
                  <span class="i-carbon-overflow-menu-horizontal h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-36">
                <DropdownMenuItem :disabled="!getDocumentId(row)" @click="handleEditClick(row)">
                  <span class="i-carbon-edit h-3.5 w-3.5 mr-2" />
                  {{ $t('editor.mongo.editDocument') }}
                </DropdownMenuItem>
                <DropdownMenuItem @click="handleCloneClick(row)">
                  <span class="i-carbon-copy h-3.5 w-3.5 mr-2" />
                  {{ $t('editor.mongo.cloneDocument') }}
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
                  :disabled="!getDocumentId(row)"
                  class="text-destructive focus:text-destructive"
                  @click="handleDeleteClick(row)"
                >
                  <span class="i-carbon-trash-can h-3.5 w-3.5 mr-2" />
                  {{ $t('editor.mongo.deleteDocument') }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </template>
          <span v-else class="cell-value">{{ formatCellValue(row[column.key]) }}</span>
        </template>
      </ResultPanel>

      <InsertDocument
        ref="insertDocumentRef"
        v-model:show="showInsertModal"
        :initial-value="cloneDocumentValue"
        :mode="insertMode"
        @insert="handleInsertSubmit"
      />
      <EditDocument
        ref="editDocumentRef"
        v-model:show="showEditModal"
        :initial-value="editDocumentValue"
        :document-id="editDocumentId"
        @save="handleEditSubmit"
      />
      <DeleteConfirmModal
        ref="deleteConfirmRef"
        v-model:show="showDeleteModal"
        :document-id="deletingId"
        @confirm="handleDeleteConfirm"
      />
    </template>
  </SplitPane>
</template>

<script setup lang="ts">
import { listen } from '@tauri-apps/api/event';
import { platform } from '@tauri-apps/plugin-os';
import { storeToRefs } from 'pinia';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { SplitPane } from '@/components/ui/split-pane';
import { useMessageService, useLoadingBarService, useEditorInsertCode } from '@/composables';
import {
  useResultExport,
  type ResultExportFormat,
} from '@/components/result/composables/useResultExport';
import { jsonify } from '../../../common';
import {
  DatabaseType,
  MongoDBConnection,
  useAppStore,
  useConnectionStore,
  useHistoryStore,
  useTabStore,
} from '../../../store';
import { useLang } from '../../../lang';
import { ResultPanel } from '@/components/result';
import type { ColumnDef } from '@/components/result';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/empty';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import InsertDocument from './components/insert-document.vue';
import EditDocument from './components/edit-document.vue';
import DeleteConfirmModal from './components/delete-confirm-modal.vue';
import { normalizeMongoResult } from './utils/mongo-result';
import {
  bindTouchEditor,
  Editor,
  monaco,
  mongoSampleQueries,
  setMongoDynamicOptions,
  validateMongoModel,
  clearMongoValidation,
  clearMongoDynamicOptions,
  createDebouncedValidator,
  parseMongoStatements,
  getMongoStatementAtLine,
  getMongoStatementDecorations,
  mongoExecutionGutterClass,
} from '../../../common/monaco';
import type { MongoStatement, MongoDecoration } from '../../../common/monaco/mongodb/parser';
import { mongoApi, type MongoWriteResult } from '../../../datasources';

const appStore = useAppStore();
const message = useMessageService();
const loadingBar = useLoadingBarService();
const lang = useLang();
const { copyResult } = useResultExport();
const { getEditorTheme, getEditorOptions } = appStore;
const { themeType, editorConfig } = storeToRefs(appStore);

const tabStore = useTabStore();
const { activePanel } = storeToRefs(tabStore);
const { saveContent } = tabStore;

const connectionStore = useConnectionStore();
const { fetchCollections, fetchDatabases } = connectionStore;

const historyStore = useHistoryStore();

const activeConnection = computed(
  () => activePanel.value.connection as MongoDBConnection | undefined,
);

const queryEditorRef = ref();
let queryEditor: Editor | null = null;
let disposed = false;
let cleanupFileListener: (() => void) | null = null;

const editorPanel = activePanel.value;
useEditorInsertCode(() => queryEditor);

// Gutter decorations state
let executeDecorations: Array<MongoDecoration | string> = [];
let mongoStatements: MongoStatement[] = [];

// Monaco editor target type for gutter line decorations
// See: https://microsoft.github.io/monaco-editor/api/enums/editor.MouseTargetType.html
const MOUSE_TARGET_TYPE_GUTTER_LINE_DECORATIONS = 4;

// Context menu state
const contextMenuVisible = ref(false);
const contextMenuPosition = ref({ x: 0, y: 0 });
const contextMenuActionLine = ref<number | null>(null);
const cmdKey = computed(() => (platform() === 'macos' ? '⌘' : 'Ctrl+'));

const contextMenuRef = ref<HTMLElement | null>(null);
const highlightedIndex = ref(0);

const menuItems = computed(() => [
  {
    action: 'execute',
    label: lang.t('editor.mongo.contextMenu.execute'),
    shortcut: `${cmdKey.value}↵`,
  },
  {
    action: 'copy',
    label: lang.t('editor.mongo.contextMenu.copy'),
  },
]);

// Result panel state
const resultPanelVisible = ref(false);
const resultDocuments = ref<Record<string, unknown>[]>([]);
const resultTotal = ref<number | undefined>(undefined);
const resultTruncated = ref(false);
const resultQueryTime = ref<number | undefined>(undefined);
const resultCollection = ref<string | undefined>(undefined);
const resultError = ref<string | null>(null);
const resultHasData = ref(false);
const resultExecuted = ref(false);
const resultLoading = ref(false);
const resultColumns = ref<ColumnDef[]>([]);
const resultQueryId = ref(0);
// When truncation is flagged without a grand total, say so plainly next to
// the pagination; with a total the "X of Y" label already conveys it.
const resultTruncationHint = computed(() =>
  resultTruncated.value && resultTotal.value === resultDocuments.value.length
    ? lang.t('editor.mongo.resultsTruncated')
    : undefined,
);

const resultPagination = computed(() => ({
  mode: 'client' as const,
  total: resultDocuments.value.length,
}));

// Row interaction state
const selectedRowIndex = ref<number | null>(null);
const rowClassName = (_row: Record<string, unknown>, rowIndex: number) =>
  selectedRowIndex.value === rowIndex ? 'row-selected' : undefined;
const handleRowClick = (_row: Record<string, unknown>, rowIndex: number) => {
  selectedRowIndex.value = rowIndex;
};

// Document edit/insert/delete modal state
type InsertDocumentExposed = { setLoading: (v: boolean) => void; setError: (msg: string) => void };
type EditDocumentExposed = { setLoading: (v: boolean) => void; setError: (msg: string) => void };
type DeleteConfirmExposed = {
  setLoading: (v: boolean) => void;
  setResult: (type: 'success' | 'error', message: string) => void;
};
const insertDocumentRef = ref<InsertDocumentExposed>();
const editDocumentRef = ref<EditDocumentExposed>();
const deleteConfirmRef = ref<DeleteConfirmExposed>();
const showInsertModal = ref(false);
const showEditModal = ref(false);
const showDeleteModal = ref(false);
const editDocumentValue = ref('');
const editDocumentId = ref('');
const cloneDocumentValue = ref<string | undefined>(undefined);
const insertMode = ref<'insert' | 'clone'>('insert');
const deletingId = ref('');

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

const debouncedValidate = createDebouncedValidator((model: monaco.editor.ITextModel) => {
  validateMongoModel(model);
}, 300);

watch(themeType, () => {
  const vsTheme = getEditorTheme();
  queryEditor?.updateOptions({ theme: vsTheme });
});

watch(
  editorConfig,
  () => {
    const options = getEditorOptions();
    queryEditor?.updateOptions(options);
    queryEditor?.getModel()?.updateOptions({
      tabSize: options.tabSize,
      insertSpaces: options.insertSpaces,
    });
  },
  { deep: true },
);

const showResultPanel = (
  content: unknown,
  error?: string,
  queryTime?: number,
  collection?: string,
) => {
  queryEditorSize.value = queryEditorSize.value === 1 ? 0.5 : queryEditorSize.value;
  resultPanelVisible.value = true;
  resultQueryId.value += 1;

  const state = normalizeMongoResult(content, error, queryTime, collection);
  resultDocuments.value = state.documents;
  resultTotal.value = state.total;
  resultTruncated.value = state.truncated ?? false;
  resultHasData.value = state.hasData;
  resultError.value = state.error;
  resultQueryTime.value = state.queryTime;
  resultCollection.value = state.collection;
  resultColumns.value = state.columns;
  resultExecuted.value = state.executed;
};

/**
 * Refresh gutter decorations for MongoDB statements
 */
const refreshStatementDecorations = () => {
  if (!queryEditor) return;

  const model = queryEditor.getModel();
  if (!model) return;

  const content = model.getValue();
  mongoStatements = parseMongoStatements(content);
  const freshDecorations = getMongoStatementDecorations(mongoStatements);

  // @See https://github.com/Microsoft/monaco-editor/issues/913#issuecomment-396537569
  executeDecorations = queryEditor.deltaDecorations(
    executeDecorations as Array<string>,
    freshDecorations,
  ) as unknown as MongoDecoration[];
};

/**
 * Execute a MongoDB statement at a specific line
 */
const executeStatementAtLine = async (lineNumber: number) => {
  if (!queryEditor || !activeConnection.value) {
    message.error(lang.t('editor.establishedRequired'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  const stmt = getMongoStatementAtLine(mongoStatements, lineNumber);
  if (!stmt) {
    message.warning(lang.t('editor.mongo.emptyStatement'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  await executeMongo(stmt.statement);
};

/**
 * Copy a MongoDB statement at a specific line to clipboard
 */
const copyStatementAtLine = async (lineNumber: number) => {
  const stmt = getMongoStatementAtLine(mongoStatements, lineNumber);
  if (!stmt) {
    message.warning(lang.t('editor.mongo.emptyStatement'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  try {
    if (!navigator.clipboard) {
      throw new Error('Clipboard API not supported');
    }
    await navigator.clipboard.writeText(stmt.statement);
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
  contextMenuActionLine.value = null;
};

/**
 * Handle context menu action
 */
const handleContextMenuAction = (action: 'execute' | 'copy') => {
  const lineNumber = contextMenuActionLine.value;
  hideContextMenu();

  if (lineNumber === null) return;

  const stmt = getMongoStatementAtLine(mongoStatements, lineNumber);
  if (!stmt) return;

  if (action === 'execute') {
    executeStatementAtLine(lineNumber);
  } else if (action === 'copy') {
    copyStatementAtLine(lineNumber);
  }
};

/**
 * Handle click outside context menu to close it
 */
const handleDocumentClick = (event: MouseEvent) => {
  if (contextMenuVisible.value) {
    const target = event.target as HTMLElement;
    if (!target.closest('.mongo-context-menu')) {
      hideContextMenu();
    }
  }
};

const handleResultClose = () => {
  resultPanelVisible.value = false;
  queryEditorSize.value = 1;
};

// ---- Document actions (lifted from legacy result-panel.vue) ----

const formatCellValue = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

const getDocumentId = (doc: Record<string, unknown>): string => {
  const id = doc._id;
  if (!id) return '';
  if (typeof id === 'object') {
    // Extended JSON: {$oid: "66e5..."} — extract the hex string
    const oid = (id as Record<string, unknown>).$oid;
    if (typeof oid === 'string') return oid;
    return JSON.stringify(id);
  }
  return String(id);
};

const handleInsertClick = () => {
  cloneDocumentValue.value = undefined;
  insertMode.value = 'insert';
  showInsertModal.value = true;
};

const handleCloneClick = (row: Record<string, unknown>) => {
  const clone = { ...row };
  delete clone._id;
  cloneDocumentValue.value = JSON.stringify(clone, null, 2);
  insertMode.value = 'clone';
  showInsertModal.value = true;
};

const handleCopyRow = (row: Record<string, unknown>, format: ResultExportFormat) => {
  void copyResult(row, format);
};

const handleEditClick = (row: Record<string, unknown>) => {
  // Pre-stringify to avoid Vue reactive proxy issues with Monaco init
  editDocumentValue.value = JSON.stringify(row, null, 2);
  editDocumentId.value = getDocumentId(row);
  showEditModal.value = true;
};

const handleDeleteClick = (row: Record<string, unknown>) => {
  deletingId.value = getDocumentId(row);
  showDeleteModal.value = true;
};

const targetKey = computed(() => {
  const c = editorPanel.connection;
  if (c?.type !== DatabaseType.MONGODB || editorPanel.needsDatabaseSelection) return '';
  return JSON.stringify([
    c.id,
    c.revision,
    c.activeDatabase || c.database,
    editorPanel.activeTable,
  ]);
});
const resetResults = () => {
  editorPanel.queryResult = undefined;
  editorPanel.mongoResult = undefined;
  editorPanel.queryError = undefined;
  resultCollection.value = undefined;
  resultDocuments.value = [];
  selectedRowIndex.value = null;
  showInsertModal.value = false;
  showEditModal.value = false;
  showDeleteModal.value = false;
  handleResultClose();
};
watch(targetKey, resetResults, { flush: 'sync' });

const mutateDocument = async (
  kind: 'insert' | 'edit' | 'delete',
  write: (connection: MongoDBConnection, collection: string) => Promise<MongoWriteResult>,
) => {
  const connection = activeConnection.value;
  const result = editorPanel.mongoResult;
  const current = () =>
    editorPanel === activePanel.value &&
    tabStore.panels.includes(editorPanel) &&
    result === editorPanel.mongoResult &&
    result?.target === targetKey.value &&
    result.collection === resultCollection.value;
  if (!connection || !result?.collection || !current() || editorPanel.running) return;
  const dialog =
    kind === 'insert'
      ? insertDocumentRef.value
      : kind === 'edit'
        ? editDocumentRef.value
        : deleteConfirmRef.value;
  dialog?.setLoading(true);
  try {
    const response = await write(connection, result.collection);
    if (!current()) return;
    if (response.error) throw new Error(response.error);
    const label =
      kind === 'insert'
        ? 'editor.mongo.insertSuccess'
        : kind === 'delete'
          ? 'editor.mongo.deleteDocumentSuccess'
          : response.modified_count === 0
            ? 'editor.mongo.updateNoChanges'
            : 'editor.mongo.updateSuccess';
    message.success(lang.t(label));
    // A document mutation must never rerun the statement at a moved cursor.
    resetResults();
  } catch (error) {
    if (!current()) return;
    const reason = error instanceof Error ? error.message : String(error);
    if (kind === 'delete') deleteConfirmRef.value?.setResult('error', reason);
    else if (kind === 'insert') insertDocumentRef.value?.setError(reason);
    else editDocumentRef.value?.setError(reason);
  } finally {
    dialog?.setLoading(false);
  }
};
const handleInsertSubmit = (document: string) =>
  mutateDocument('insert', (c, collection) => mongoApi.insertDocument(c, collection, document));
const handleEditSubmit = (id: string, document: string) =>
  mutateDocument('edit', (c, collection) => mongoApi.updateDocument(c, collection, id, document));
const handleDeleteConfirm = () => {
  const id = deletingId.value;
  if (id)
    return mutateDocument('delete', (c, collection) => mongoApi.deleteDocument(c, collection, id));
};

const executeCurrentStatement = async () => {
  const model = queryEditor?.getModel();
  if (!model || !activeConnection.value) {
    message.error(lang.t('editor.establishedRequired'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  const selection = queryEditor?.getSelection();
  let code: string;
  if (selection && !selection.isEmpty()) {
    code = model.getValueInRange(selection);
  } else {
    // Find the statement at cursor position (same behavior as gutter click)
    const position = queryEditor?.getPosition();
    if (!position) {
      message.warning(lang.t('editor.mongo.emptyStatement'), {
        closable: true,
        keepAliveOnHover: true,
      });
      return;
    }
    const stmt = getMongoStatementAtLine(mongoStatements, position.lineNumber);
    if (!stmt) {
      message.warning(lang.t('editor.mongo.emptyStatement'), {
        closable: true,
        keepAliveOnHover: true,
      });
      return;
    }
    code = stmt.statement;
  }

  if (!code.trim()) {
    message.warning(lang.t('editor.mongo.emptyStatement'), {
      closable: true,
      keepAliveOnHover: true,
    });
    return;
  }

  await executeMongo(code);
};
const executeMongo = async (code: string) => {
  if (!activeConnection.value || editorPanel !== activePanel.value) return;
  const origin = activeConnection.value;
  const target = targetKey.value;
  if (!target) {
    message.warning(lang.t('editor.mongo.selectDatabase'));
    return;
  }
  const collectionTarget = editorPanel.activeTable;
  const valid = () => tabStore.panels.includes(editorPanel) && target === targetKey.value;
  if (editorPanel.running) return;
  editorPanel.running = true;
  editorPanel.mongoResult = undefined;
  resultCollection.value = undefined;
  resultDocuments.value = [];
  editorPanel.queryResult = undefined;
  editorPanel.queryError = undefined;
  try {
    resultLoading.value = true;
    resultPanelVisible.value = true;
    queryEditorSize.value = queryEditorSize.value === 1 ? 0.5 : queryEditorSize.value;
    loadingBar.start();

    const startTime = Date.now();
    const result = await mongoApi.executeQuery(origin, code);
    const queryTime = Date.now() - startTime;

    if (!valid()) {
      loadingBar.finish();
      return;
    }
    if (result.error) {
      throw new Error(result.error || 'Query execution failed');
    }

    const collectionFromQuery = [...code.trim().matchAll(/^db\.([^.\s(]+)\./gm)].pop()?.[1];
    const collection = collectionFromQuery ?? collectionTarget ?? undefined;
    const operationFromQuery = code.match(/db\.\w+\.\s*(\w+)\s*\(/)?.[1];
    const databaseFromConnection = origin.activeDatabase || origin.database;
    const resultCount = Array.isArray(result.data) ? result.data.length : undefined;

    historyStore.addEntry({
      databaseType: DatabaseType.MONGODB,
      method: 'MONGO',
      path: '',
      qdsl: code,
      connectionName: origin.name,
      connectionId: origin.id!,
      mongoOperation: operationFromQuery,
      mongoCollection: collectionFromQuery,
      mongoDatabase: databaseFromConnection,
      mongoDuration: queryTime,
      mongoResultCount: resultCount,
    });

    if (valid()) {
      editorPanel.queryResult = result.data;
      editorPanel.mongoResult = { target, queryTime, collection };
      if (editorPanel === activePanel.value)
        showResultPanel(result.data, undefined, queryTime, collection);
    }
    loadingBar.finish();
  } catch (_err) {
    loadingBar.error();
    const errorMessage = _err instanceof Error ? _err.message : String(_err);
    if (!valid()) return;
    editorPanel.queryError = errorMessage;
    if (editorPanel !== activePanel.value) return;
    showResultPanel(null, errorMessage);
    message.error(`${lang.t('editor.mongo.error')}: ${errorMessage}`, {
      closable: true,
      keepAliveOnHover: true,
    });
  } finally {
    editorPanel.running = false;
    resultLoading.value = false;
  }
};

const insertSampleQuery = (queryTemplate: string) => {
  const model = queryEditor?.getModel();
  if (!model) return;

  const selectedCollection = activePanel.value.activeTable;
  let query = queryTemplate;
  if (selectedCollection) {
    query = queryTemplate.replace(/\bcollection\b/g, selectedCollection);
  }

  const position = queryEditor?.getPosition();
  if (!position) return;

  const currentLineLength = model.getLineLength(position.lineNumber);
  const insertText = currentLineLength > 0 ? '\n\n' + query : query;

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

  const newLineNumber = position.lineNumber + (currentLineLength > 0 ? 2 : 0);
  queryEditor?.setPosition({ lineNumber: newLineNumber, column: 1 });
  queryEditor?.revealLine(newLineNumber);
};

const setupQueryEditor = () => {
  const editorOptions = getEditorOptions();
  queryEditor = monaco.editor.create(queryEditorRef.value, {
    theme: getEditorTheme(),
    value: editorPanel.content ?? '',
    language: 'mongodb',
    automaticLayout: true,
    scrollBeyondLastLine: false,
    wordBasedSuggestions: 'off',
    quickSuggestions: {
      other: 'on',
      comments: 'off',
      strings: 'on',
    },
    ...editorOptions,
  });

  if (!queryEditor) return;

  queryEditor.onDidChangeModelContent(() => {
    void persistEditor(false);
    // Update gutter decorations when content changes
    refreshStatementDecorations();
    const model = queryEditor?.getModel();
    if (model) {
      debouncedValidate(model);
    }
  });

  // Initial decoration refresh
  refreshStatementDecorations();

  const model = queryEditor.getModel();
  if (model) {
    validateMongoModel(model);
  }

  // Handle left-click on gutter execute button
  queryEditor.onMouseDown(({ event, target }) => {
    // Hide context menu on any click
    hideContextMenu();

    if (
      event.leftButton &&
      target.type === MOUSE_TARGET_TYPE_GUTTER_LINE_DECORATIONS &&
      target.element?.classList &&
      Object.values(target.element.classList).includes(mongoExecutionGutterClass)
    ) {
      executeStatementAtLine(target.position.lineNumber);
    }
  });

  // Handle right-click on gutter execute button for context menu
  queryEditor.onContextMenu(({ event, target }) => {
    if (
      target.type === MOUSE_TARGET_TYPE_GUTTER_LINE_DECORATIONS &&
      target.element?.classList &&
      Object.values(target.element.classList).includes(mongoExecutionGutterClass)
    ) {
      event.preventDefault();
      event.stopPropagation();

      // Position context menu near the click
      contextMenuPosition.value = {
        x: event.posx,
        y: event.posy,
      };
      contextMenuActionLine.value = target.position.lineNumber;
      contextMenuVisible.value = true;
    }
  });

  // Keyboard shortcut for context menu (Shift+F10 or ContextMenu key)
  queryEditor.addAction({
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
        contextMenuActionLine.value = position.lineNumber;
        contextMenuVisible.value = true;
      }
    },
  });

  queryEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Space, () => {
    queryEditor?.trigger('keyboard', 'editor.action.triggerSuggest', {});
  });

  const runCurrent = () => {
    executeCurrentStatement();
  };
  queryEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, runCurrent);
  bindTouchEditor(queryEditor, {
    gutterClass: mongoExecutionGutterClass,
    runLine: line => executeStatementAtLine(line),
    runCurrent,
  });

  queryEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
    void persistEditor(true);
  });
};

const queryEditorSize = ref(1);
const restoreMongoResult = () => {
  if (editorPanel !== activePanel.value) return;
  if (editorPanel.mongoResult && editorPanel.mongoResult.target !== targetKey.value) {
    resetResults();
    return;
  }
  resultLoading.value = !!editorPanel.running;
  if (editorPanel.running || editorPanel.queryError) showResultPanel(null, editorPanel.queryError);
  else if (editorPanel.queryResult !== undefined)
    showResultPanel(
      editorPanel.queryResult,
      undefined,
      editorPanel.mongoResult?.queryTime,
      editorPanel.mongoResult?.collection,
    );
};
watch(
  () => editorPanel.running,
  running => {
    if (!running && resultLoading.value) restoreMongoResult();
  },
);

let metadataFetchSeq = 0;

const persistEditor = async (explicit: boolean) => {
  if (!queryEditor || editorPanel !== activePanel.value) return;
  try {
    await saveContent(editorPanel, queryEditor.getModel()?.getValue() ?? '', explicit);
    if (explicit) message.success(lang.t('dialogOps.fileSaveSuccess'));
  } catch (err) {
    if (explicit) message.error(editorPanel.saveError || String(err));
  }
};

const setupFileListener = async () => {
  const off = await listen('saveFile', () => {
    void persistEditor(true);
  });
  if (disposed) off();
  else cleanupFileListener = off;
};

const updateDynamicOptions = () => {
  const conn = activeConnection.value;
  const model = queryEditor?.getModel();
  if (conn && conn.type === DatabaseType.MONGODB && model) {
    setMongoDynamicOptions(model.uri.toString(), {
      collectionNames: conn.collections?.map(c => c.name) ?? [],
      databaseNames: conn.databases?.map(d => d.name) ?? [],
      activeCollection: activePanel.value.activeTable,
    });
  }
};

const refreshMongoMetadata = async (
  conn: MongoDBConnection | undefined,
  showCollectionError: boolean,
) => {
  updateDynamicOptions();
  if (
    !conn ||
    conn.type !== DatabaseType.MONGODB ||
    !targetKey.value ||
    editorPanel !== activePanel.value
  )
    return;

  const seq = ++metadataFetchSeq;
  const [collectionsResult] = await Promise.allSettled([
    fetchCollections(conn),
    conn.databases?.length ? Promise.resolve(conn.databases) : fetchDatabases(conn),
  ]);

  if (seq !== metadataFetchSeq || editorPanel !== activePanel.value) return;
  if (collectionsResult.status === 'rejected' && showCollectionError) {
    message.error(lang.t('connection.errorFetchCollections'));
  }
  updateDynamicOptions();
};

watch(targetKey, () => void refreshMongoMetadata(activeConnection.value, false));

watch(
  () => [
    activeConnection.value?.collections,
    activeConnection.value?.databases,
    activePanel.value.activeTable,
  ],
  () => {
    updateDynamicOptions();
  },
);

onMounted(async () => {
  if (
    !editorPanel.blank &&
    !editorPanel.file &&
    editorPanel.content === '' &&
    editorPanel.baseline === ''
  ) {
    editorPanel.content = mongoSampleQueries.findAll;
    editorPanel.baseline = editorPanel.content;
  }
  setupQueryEditor();
  restoreMongoResult();
  void setupFileListener();
  // Add document click listener for context menu
  document.addEventListener('click', handleDocumentClick);
  await refreshMongoMetadata(activeConnection.value, true);
});

onUnmounted(() => {
  disposed = true;
  metadataFetchSeq += 1;
  cleanupFileListener?.();
  // Remove document click listener
  document.removeEventListener('click', handleDocumentClick);
  const model = queryEditor?.getModel();
  if (model) {
    clearMongoValidation(model);
    clearMongoDynamicOptions(model.uri.toString());
  }
  queryEditor?.dispose();
});

defineExpose({
  insertSampleQuery,
  executeCurrentStatement,
});
</script>

<style scoped>
.editor {
  width: 100%;
  height: 100%;
}

.editor .query-editor-container {
  width: 100%;
  height: 100%;
  position: relative;
}

.editor .query-editor-container #mongo-query-editor {
  width: 100%;
  height: 100%;
}

.result-panel-area {
  width: 100%;
  height: 100%;
  border-top: 1px solid hsl(var(--border));
}

.status-text {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  white-space: nowrap;
}

.status-text.dimmed {
  opacity: 0.65;
}

.cell-value {
  display: block;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-dense);
}

:deep(.row-selected) {
  background: hsl(var(--primary) / 0.08);
  outline: 2px solid hsl(var(--primary) / 0.3);
  outline-offset: -2px;
}

:deep(.row-selected:hover) {
  background: hsl(var(--primary) / 0.12);
}

:deep(.mongo-execute-decoration) {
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

.mongo-context-menu {
  position: fixed;
  background-color: hsl(var(--background));
  border: 1px solid hsl(var(--border));
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  z-index: 10000;
  border-radius: 4px;
  overflow: hidden;
}

.mongo-context-menu ul {
  list-style: none;
  margin: 0;
  padding: 4px 0;
  min-width: 180px;
}

.mongo-context-menu ul li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 6px 12px;
  cursor: pointer;
  font-size: var(--font-size-body);
}

.mongo-context-menu ul li .shortcut {
  font-size: var(--font-size-dense);
  opacity: 0.5;
  white-space: nowrap;
}

.mongo-context-menu ul li:hover {
  background: hsl(var(--accent));
}
</style>
