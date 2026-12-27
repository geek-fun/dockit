<template>
  <div class="result-panel">
    <div v-if="error" class="result-error">
      <div v-if="errorTitle || closable" class="result-error-header">
        <h3 v-if="errorTitle" class="result-error-title">
          <span class="i-carbon-warning-alt h-4 w-4 text-destructive" aria-hidden="true" />
          {{ errorTitle }}
        </h3>
        <Button
          v-if="closable"
          variant="ghost"
          size="icon"
          class="h-7 w-7 shrink-0 ml-auto"
          :aria-label="$t('dialogOps.close')"
          @click="$emit('close')"
        >
          <span class="i-carbon-close h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
      <div class="result-error-content macos-scrollable" role="alert" tabindex="0">
        <slot name="error">
          <p class="result-error-message">{{ error }}</p>
        </slot>
      </div>
    </div>

    <template v-else>
      <div class="result-header">
        <div class="result-header-left">
          <DropdownMenu v-if="compactTouch">
            <DropdownMenuTrigger as-child>
              <Button
                variant="ghost"
                size="icon"
                class="export-menu"
                :disabled="loading"
                :aria-label="$t('workspace.resultActions')"
              >
                <span class="i-carbon-share size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem
                v-for="item in exportsList"
                :key="item.label"
                class="min-h-11 gap-2"
                @select="item.run"
              >
                <span :class="item.icon" class="size-4" aria-hidden="true" />
                {{ $t(item.label) }}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <TooltipProvider v-else>
            <Tooltip v-for="item in exportsList" :key="item.label">
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-7 w-7"
                  :class="item.style"
                  :disabled="loading"
                  :aria-label="$t(item.label)"
                  @click="item.run"
                >
                  <span :class="item.icon" class="size-3.5" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ $t(item.label) }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>

          <div v-if="$slots.toolbar" class="header-divider" />
          <slot name="toolbar" />
        </div>
        <div class="result-header-right">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-7 w-7"
                  :disabled="loading"
                  :aria-label="$t('dialogOps.refresh')"
                  @click="$emit('refresh')"
                >
                  <span v-if="loading" class="i-carbon-renew h-3.5 w-3.5 animate-spin" />
                  <span v-else class="i-carbon-renew h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ $t('dialogOps.refresh') }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>

          <div class="header-divider" />

          <TooltipProvider v-if="viewModes.includes('table')">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  size="icon"
                  variant="ghost"
                  class="h-7 w-7"
                  :class="{ 'bg-accent text-accent-foreground': internalView === 'table' }"
                  :aria-label="$t('editor.result.tableView')"
                  :aria-pressed="internalView === 'table'"
                  @click="switchView('table')"
                >
                  <span class="i-carbon-table h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ $t('editor.result.tableView') }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>

          <TooltipProvider v-if="viewModes.includes('tree')">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  size="icon"
                  variant="ghost"
                  class="h-7 w-7"
                  :class="{ 'bg-accent text-accent-foreground': internalView === 'tree' }"
                  :aria-label="$t('editor.result.treeView')"
                  :aria-pressed="internalView === 'tree'"
                  @click="switchView('tree')"
                >
                  <span class="i-carbon-tree-view h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ $t('editor.result.treeView') }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>

          <TooltipProvider v-if="viewModes.includes('json')">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  size="icon"
                  variant="ghost"
                  class="h-7 w-7"
                  :class="{ 'bg-accent text-accent-foreground': internalView === 'json' }"
                  :aria-label="$t('editor.result.jsonView')"
                  :aria-pressed="internalView === 'json'"
                  @click="switchView('json')"
                >
                  <span class="i-carbon-code h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ $t('editor.result.jsonView') }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>

          <div v-if="$slots['header-actions']" class="header-divider" />
          <slot name="header-actions" />

          <div v-if="closable" class="header-divider" />
          <TooltipProvider v-if="closable">
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-7 w-7"
                  :aria-label="$t('dialogOps.close')"
                  @click="$emit('close')"
                >
                  <span class="i-carbon-close h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ $t('dialogOps.close') }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </div>

      <div class="result-body">
        <div class="result-content" :aria-busy="loading" :inert="loading">
          <template v-if="data.length > 0 && (!loading || keepResultsWhileLoading)">
            <div
              v-if="internalView === 'table'"
              class="table-scroll-area macos-scrollable"
              @wheel="handleTableWheel"
            >
              <div class="table-container">
                <Table>
                  <TableHeader class="sticky-header">
                    <TableRow>
                      <TableHead
                        v-for="(col, colIndex) in displayColumns"
                        :key="col.key"
                        :class="[
                          col.className,
                          {
                            'col-sticky-left': col.sticky === 'left',
                            'col-sticky-right': col.sticky === 'right',
                          },
                        ]"
                        :style="{
                          ...colStyle(col),
                          ...stickyLeftStyle(col, colIndex),
                        }"
                      >
                        <slot name="columnHeader" :column="col">
                          <span class="header-nowrap">
                            {{ col.title }}
                            <span
                              v-if="col.dataType"
                              class="column-data-type"
                              :class="dataTypeClass(col.dataType)"
                            >
                              {{ col.dataType }}
                            </span>
                          </span>
                        </slot>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow
                      v-for="(row, rowIndex) in displayData"
                      :key="getRowKey(row, rowIndex)"
                      :class="rowClassName?.(row, rowIndex)"
                      @click="$emit('row-click', row, rowIndex)"
                    >
                      <TableCell
                        v-for="(col, colIndex) in displayColumns"
                        :key="col.key"
                        :class="[
                          col.className,
                          {
                            'col-sticky-left': col.sticky === 'left',
                            'col-sticky-right': col.sticky === 'right',
                          },
                        ]"
                        :style="{
                          textAlign: col.align || 'left',
                          ...stickyLeftStyle(col, colIndex),
                        }"
                      >
                        <div
                          :class="col.ellipsis === false ? undefined : 'cell-truncate'"
                          :title="formatCellValue(row[col.key])"
                        >
                          <slot name="cell" :column="col" :row="row">
                            {{ formatCellValue(row[col.key]) }}
                          </slot>
                        </div>
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            </div>

            <div v-if="internalView === 'tree'" class="tree-scroll-area macos-scrollable">
              <TreeNode
                v-for="(item, index) in treeData"
                :key="index"
                :value="item"
                :label="String(index)"
                :depth="0"
              />
            </div>

            <JsonView v-if="internalView === 'json'" :value="props.rawValue ?? displayData" />
          </template>
          <div v-else-if="!loading" class="result-empty">
            <slot name="empty">
              <Empty :description="emptyText" />
            </slot>
          </div>
        </div>
        <FeedbackOverlay
          :message="
            loading
              ? $t(
                  showPagination && paginationMode !== 'client' && data.length
                    ? 'editor.result.loadingPage'
                    : 'editor.result.loadingResults',
                )
              : undefined
          "
        />
      </div>

      <div
        v-if="showPagination && (data.length > 0 || canGoPrev || canGoNext)"
        class="result-pagination"
      >
        <span v-if="metaSummary" class="meta-summary" :title="metaSummary">
          {{ metaSummary }}
        </span>
        <div class="pagination-right">
          <span class="result-count text-xs text-muted-foreground whitespace-nowrap">
            <template
              v-if="
                props.fetchedCount !== undefined &&
                total !== undefined &&
                total !== props.fetchedCount
              "
            >
              {{ $t('workspace.fetched', { count: props.fetchedCount, total }) }}
            </template>
            <template v-else>
              {{ $t('workspace.resultCount', { count: total ?? displayData.length }) }}
            </template>
          </span>

          <div class="pagination-controls">
            <div class="pagination-divider" />

            <Select
              :model-value="String(pageSize)"
              :disabled="paginationDisabled"
              @update:model-value="handlePageSizeChange"
            >
              <SelectTrigger
                class="h-7 w-[70px] text-xs"
                :aria-label="$t('editor.result.pageSize')"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="size in pageSizeOptions" :key="size" :value="String(size)">
                  {{ size }}
                </SelectItem>
              </SelectContent>
            </Select>

            <div class="flex items-center gap-1">
              <Button
                v-if="isCursor"
                variant="ghost"
                size="icon"
                class="h-7 w-7"
                :disabled="paginationDisabled || !canGoPrev"
                :aria-label="$t('editor.result.firstPage')"
                @click="handleFirstPage"
              >
                <span class="i-carbon-skip-back h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                class="h-7 w-7"
                :disabled="paginationDisabled || !canGoPrev"
                :aria-label="$t('editor.result.previousPage')"
                @click="handlePrevPage"
              >
                <span class="i-carbon-chevron-left h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>

            <span class="text-xs text-muted-foreground whitespace-nowrap">
              {{ compactTouch && hasPages ? page : $t('workspace.pageNumber', { page }) }}
              <template v-if="hasPages">/{{ totalPages }}</template>
            </span>

            <div class="flex items-center gap-1">
              <template v-if="hasPages && !compactTouch">
                <Button
                  v-for="n in visiblePages"
                  :key="n"
                  :variant="n === page ? 'outline' : 'ghost'"
                  size="sm"
                  class="h-7 min-w-[28px] text-xs px-1"
                  :class="{ 'border-primary text-primary': n === page }"
                  :disabled="paginationDisabled"
                  :aria-current="n === page ? 'page' : undefined"
                  @click="handleGoToPage(n)"
                >
                  {{ n }}
                </Button>
              </template>
              <Button
                variant="ghost"
                size="icon"
                class="h-7 w-7"
                :disabled="paginationDisabled || !canGoNext"
                :aria-label="$t('editor.result.nextPage')"
                @click="handleNextPage"
              >
                <span class="i-carbon-chevron-right h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { compactTouch } from '@/mobile/viewport';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { jsonify } from '@/common';
import { computed, ref, watch } from 'vue';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { FeedbackOverlay } from '@/components/ui/feedback-overlay';
import { Empty } from '@/components/ui/empty';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import JsonView from './JsonView.vue';
import TreeNode from './TreeNode.vue';
import { usePagination } from './composables/usePagination';
import { dataTypeClass } from './columnTypes';
import { useResultExport } from './composables/useResultExport';
import { PAGE_SIZE_OPTIONS, type ColumnDef, type ViewMode, type PaginationConfig } from './types';

const props = withDefaults(
  defineProps<{
    columns?: ColumnDef[];
    data?: Record<string, unknown>[];
    total?: number;
    loading?: boolean;
    error?: string | null;
    errorTitle?: string;
    pagination?: PaginationConfig;
    viewModes?: ViewMode[];
    activeView?: ViewMode;
    persistViewKey?: string;
    rawValue?: unknown;
    metaSummary?: string;
    fetchedCount?: number;
    emptyText?: string;
    rowKey?: string | ((row: Record<string, unknown>) => string);
    closable?: boolean;
    loadingOverlay?: boolean;
    rowClassName?: (row: Record<string, unknown>, rowIndex: number) => string | undefined;
  }>(),
  {
    columns: () => [],
    data: () => [],
    total: undefined,
    loading: false,
    error: null,
    errorTitle: undefined,
    pagination: undefined,
    viewModes: () => ['table', 'json'],
    activeView: 'table',
    persistViewKey: undefined,
    rawValue: undefined,
    metaSummary: undefined,
    fetchedCount: undefined,
    emptyText: 'No data',
    rowKey: undefined,
    closable: false,
    loadingOverlay: false,
    rowClassName: undefined,
  },
);

const emit = defineEmits<{
  'update:activeView': [value: ViewMode];
  'update:page': [value: number];
  'update:page-size': [value: number];
  'next-page': [];
  'prev-page': [];
  'first-page': [];
  refresh: [];
  close: [];
  'row-click': [row: Record<string, unknown>, rowIndex: number];
}>();

const getInitialView = (): ViewMode => {
  if (props.persistViewKey) {
    try {
      const saved = localStorage.getItem(props.persistViewKey) as ViewMode | null;
      if (saved && props.viewModes.includes(saved)) return saved;
    } catch {
      // localStorage unavailable — fall through to default
    }
  }
  return props.activeView;
};

const internalView = ref<ViewMode>(getInitialView());

const paginationConfig = computed(() => props.pagination);
const {
  page,
  pageSize,
  mode: paginationMode,
  canGoPrev,
  canGoNext,
  totalPages,
  visiblePages,
  goToPage,
  nextPage,
  prevPage,
  firstPage,
  setPageSize,
} = usePagination(paginationConfig);

const isCursor = computed(() => paginationMode.value === 'cursor');
// Client-mode slicing cannot affect the raw-response JSON view, so its controls
// are disabled there; cursor/offset modes re-fetch from the server and stay live.
const paginationDisabled = computed(
  () => props.loading || (paginationMode.value === 'client' && internalView.value === 'json'),
);
const hasPages = computed(() => visiblePages.value.length > 0);
const showPagination = computed(() => props.pagination !== undefined);
const keepResultsWhileLoading = computed(() => props.loadingOverlay || showPagination.value);
const pageSizeOptions = computed(() => props.pagination?.pageSizeOptions ?? [...PAGE_SIZE_OPTIONS]);

const { copyResult, exportResult } = useResultExport();
const exportsList = [
  {
    label: 'editor.copyJson',
    icon: 'i-carbon-copy',
    style: 'text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 dark:hover:bg-amber-500/20',
    run: () => copyResult(props.data, 'json'),
  },
  {
    label: 'editor.copyCsv',
    icon: 'i-carbon-csv',
    style: 'text-sky-600 dark:text-sky-400 hover:bg-sky-500/10 dark:hover:bg-sky-500/20',
    run: () => copyResult(props.data, 'csv'),
  },
  {
    label: 'editor.exportJson',
    icon: 'i-carbon-download',
    style:
      'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 dark:hover:bg-emerald-500/20',
    run: () => exportResult(props.data, 'json'),
  },
  {
    label: 'editor.exportCsv',
    icon: 'i-carbon-document-download',
    style:
      'text-violet-600 dark:text-violet-400 hover:bg-violet-500/10 dark:hover:bg-violet-500/20',
    run: () => exportResult(props.data, 'csv'),
  },
];

const derivedColumns = computed<ColumnDef[]>(() => {
  if (props.columns && props.columns.length > 0) return props.columns;
  const keys = new Set<string>();
  for (const row of props.data) {
    for (const key of Object.keys(row)) keys.add(key);
  }
  return Array.from(keys)
    .sort()
    .map(key => ({ key, title: key }));
});

const displayColumns = computed<ColumnDef[]>(() => derivedColumns.value);

const displayData = computed(() => {
  const start =
    props.pagination?.rowOffset ??
    (paginationMode.value === 'client' && props.pagination
      ? (page.value - 1) * pageSize.value
      : undefined);
  return start === undefined ? props.data : props.data.slice(start, start + pageSize.value);
});

const treeData = computed(() => displayData.value);

const colStyle = (col: ColumnDef) => {
  if (!col.width) return undefined;
  const w = typeof col.width === 'number' ? `${col.width}px` : col.width;
  return { width: w, minWidth: w };
};

// Stacked sticky-left columns: each pins after the accumulated width of the
// sticky columns before it (_id at 0, actions at 140, ...).
const stickyLeftStyle = (col: ColumnDef, columnIndex: number): { left?: string } => {
  if (col.sticky !== 'left') return {};
  let offset = 0;
  for (let i = 0; i < columnIndex; i++) {
    const prev = displayColumns.value[i];
    if (prev?.sticky === 'left') {
      offset += typeof prev.width === 'number' ? prev.width : 140;
    }
  }
  return offset > 0 ? { left: `${offset}px` } : {};
};

const getRowKey = (row: Record<string, unknown>, index: number): string => {
  if (typeof props.rowKey === 'function') return props.rowKey(row);
  if (typeof props.rowKey === 'string') return String(row[props.rowKey] ?? index);
  return String(index);
};

const formatCellValue = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object') return jsonify.stringify(value);
  return String(value);
};

const switchView = (view: ViewMode) => {
  internalView.value = view;
  if (props.persistViewKey) {
    try {
      localStorage.setItem(props.persistViewKey, view);
    } catch {
      // ignore persistence failures
    }
  }
  emit('update:activeView', view);
};

const handlePageSizeChange = (value: string) => {
  if (paginationDisabled.value) return;
  const size = Number(value);
  const newPage = setPageSize(size);
  emit('update:page-size', size);
  emit('update:page', newPage);
};

/**
 * Wide result tables overflow horizontally while fitting vertically. WebKit
 * does not convert vertical wheel input to horizontal scrolling, so with no
 * vertical overflow the wheel would do nothing — translate it instead.
 */
const handleTableWheel = (event: WheelEvent) => {
  const el = event.currentTarget as HTMLElement;
  if (event.deltaX !== 0) return;
  if (el.scrollHeight > el.clientHeight) return;
  if (el.scrollWidth <= el.clientWidth) return;
  el.scrollLeft += event.deltaY;
  event.preventDefault();
};

const handleGoToPage = (n: number) => {
  if (paginationDisabled.value) return;
  goToPage(n);
  emit('update:page', n);
};
const handlePrevPage = () => {
  if (paginationDisabled.value || !canGoPrev.value) return;
  const n = prevPage();
  emit('prev-page');
  emit('update:page', n);
};
const handleNextPage = () => {
  if (paginationDisabled.value || !canGoNext.value) return;
  const n = nextPage();
  emit('next-page');
  emit('update:page', n);
};
const handleFirstPage = () => {
  if (paginationDisabled.value || !canGoPrev.value) return;
  firstPage();
  emit('first-page');
  emit('update:page', 1);
};

watch(
  () => props.activeView,
  val => {
    internalView.value = val;
  },
);
</script>

<style scoped>
.result-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
}
.result-error {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.result-error-header {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid hsl(var(--border));
}
.result-error-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  margin: 0;
  font-size: var(--font-size-form);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.result-error-title > span {
  flex-shrink: 0;
}
.result-error-content {
  flex: 1;
  min-height: 0;
  padding: 0.75rem;
  overflow-y: scroll;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: hsl(var(--foreground));
  font-size: var(--font-size-form);
  line-height: 1.5;
}
.result-error-content:focus-visible {
  outline: 2px solid hsl(var(--ring));
  outline-offset: -2px;
}
.result-error-message {
  margin: 0;
}
.result-body,
.result-content {
  display: flex;
  min-height: 0;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.result-body {
  position: relative;
  isolation: isolate;
}

.result-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  min-height: 8rem;
}
.result-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  flex-shrink: 0;
  padding: 0.125rem 0.25rem 0.5rem;
  gap: 0.5rem;
}
.result-header-left,
.result-header-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  max-width: 100%;
}
.result-header-left {
  gap: 0.25rem;
}
.result-header-right {
  justify-content: flex-end;
  gap: 0.125rem;
  margin-left: auto;
}
.result-header :deep(button) {
  flex-shrink: 0;
}
.header-divider {
  width: 1px;
  height: 1rem;
  background: hsl(var(--border));
  margin: 0 0.25rem;
}
.table-scroll-area {
  flex: 1;
  min-height: 0;
  /* overflow scroll (not auto) — WebKit (Safari 15 WKWebView) fails to register
     overflow:auto containers as scrollable (#390); scroll forces it. */
  overflow-x: scroll;
  overflow-y: scroll;
  border: 1px solid hsl(var(--border));
  border-radius: 0.375rem;
  position: relative;
}

.table-container :deep(.col-sticky-left) {
  position: sticky;
  left: 0;
  z-index: 5;
  background: hsl(var(--background));
}

.table-container :deep(.col-sticky-right) {
  position: sticky;
  right: 0;
  z-index: 5;
  background: hsl(var(--background));
}

.table-container :deep(.sticky-header) {
  position: sticky;
  top: 0;
  z-index: 10;
  background: hsl(var(--muted));
}

.table-container :deep(.sticky-header .col-sticky-left) {
  z-index: 11;
  background: hsl(var(--muted));
}

.table-container :deep(.sticky-header .col-sticky-right) {
  z-index: 11;
  background: hsl(var(--muted));
}
.table-container {
  min-width: 100%;
}
/* Neutralize Table's wrapper overflow-auto so .table-scroll-area is the scroll container */
.table-container :deep(.relative.w-full.overflow-auto) {
  overflow: visible;
  overflow-x: visible;
  overflow-y: visible;
}
.cell-truncate {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 200px;
}
.column-data-type {
  margin-left: 6px;
  font-size: var(--font-size-caption);
  font-weight: 400;
  white-space: nowrap;
}
.header-nowrap {
  white-space: nowrap;
}
.tree-scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: scroll;
  overflow-x: auto;
  border: 1px solid hsl(var(--border));
  border-radius: 0.375rem;
  padding: 0.5rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: var(--font-size-dense);
}

/* Slim scrollbars for the result table/tree — matches the JSON view's Monaco
   scrollbar sizing. Covers both axes: tables scroll horizontally too, and the
   inner Table wrapper can become the scroll container on some layouts. */
.table-scroll-area,
.tree-scroll-area,
.table-scroll-area :deep(.relative.w-full.overflow-auto) {
  scrollbar-width: thin;
  scrollbar-color: hsl(var(--border)) transparent;
}

.table-scroll-area::-webkit-scrollbar,
.tree-scroll-area::-webkit-scrollbar,
.table-scroll-area :deep(.relative.w-full.overflow-auto)::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.table-scroll-area::-webkit-scrollbar-track,
.tree-scroll-area::-webkit-scrollbar-track,
.table-scroll-area :deep(.relative.w-full.overflow-auto)::-webkit-scrollbar-track {
  background: transparent;
}

.table-scroll-area::-webkit-scrollbar-thumb,
.tree-scroll-area::-webkit-scrollbar-thumb,
.table-scroll-area :deep(.relative.w-full.overflow-auto)::-webkit-scrollbar-thumb {
  background-color: hsl(var(--border));
  border-radius: 3px;
}

.table-scroll-area::-webkit-scrollbar-thumb:hover,
.tree-scroll-area::-webkit-scrollbar-thumb:hover,
.table-scroll-area :deep(.relative.w-full.overflow-auto)::-webkit-scrollbar-thumb:hover {
  background-color: hsl(var(--muted-foreground) / 0.6);
}
.result-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  padding: 0.25rem 0;
  flex-shrink: 0;
}
.meta-summary {
  margin-right: auto;
  min-width: 0;
  padding-left: 0.5rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
}
.pagination-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  max-width: 100%;
  gap: 0.5rem;
}
.pagination-controls {
  display: contents;
}
.pagination-divider {
  width: 1px;
  height: 1rem;
  background: hsl(var(--border));
}
</style>
