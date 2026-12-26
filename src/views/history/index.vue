<template>
  <div ref="container" class="history-container" :class="{ single }">
    <div v-show="!showDetail" class="history-container-list">
      <div v-if="entries.length > 0" class="history-search-bar">
        <SearchInput
          v-model="searchQuery"
          :placeholder="$t('history.searchPlaceholder')"
          :aria-label="$t('history.searchPlaceholder')"
          class="flex-1 min-w-0"
          input-class="h-7 text-xs"
        />
        <TooltipProvider :delay-duration="300" disable-hoverable-content>
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="text-muted-foreground shrink-0 hover:text-destructive-text"
                :aria-label="$t('history.clearAll')"
                @click="handleClearAll"
              >
                <span aria-hidden="true" class="i-carbon-trash-can h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{{ $t('history.clearAll') }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
      <ScrollArea v-if="entries.length > 0" class="history-scroll-area">
        <div role="list" class="history-list">
          <div
            v-for="(entry, index) in filteredEntries"
            :key="entry.id"
            role="listitem"
            tabindex="0"
            class="history-item"
            :class="{ active: selectedEntryId === entry.id }"
            :aria-selected="selectedEntryId === entry.id"
            @click="openEntry(entry.id)"
            @keydown.enter="openEntry(entry.id)"
            @keydown.space.prevent="openEntry(entry.id)"
            @keydown.up.prevent="focusPrevItem(index)"
            @keydown.down.prevent="focusNextItem(index)"
          >
            <div class="history-item-header">
              <div class="history-item-left">
                <component :is="getDbIcon(entry.databaseType)" class="db-icon" />
                <Badge variant="outline" class="method-badge" :style="getMethodStyle(entry.method)">
                  {{ entry.method }}
                </Badge>
              </div>
              <div class="history-item-right">
                <Button
                  variant="ghost"
                  size="xs"
                  :aria-label="entry.starred ? $t('history.unstar') : $t('history.star')"
                  class="star-btn"
                  @click.stop="toggleStar(entry.id)"
                >
                  <span
                    :class="entry.starred ? 'i-carbon-star-filled' : 'i-carbon-star'"
                    class="h-4 w-4"
                    :style="entry.starred ? 'color: hsl(var(--warning))' : ''"
                  />
                </Button>
                <span class="history-item-time" :title="formatFullTime(entry.timestamp)">
                  {{ formatTime(entry.timestamp) }}
                </span>
              </div>
            </div>
            <div class="history-item-path" :title="getDisplayPath(entry)">
              {{ getDisplayPath(entry) }}
            </div>
            <div class="history-item-connection">
              <span class="i-carbon-plug h-3 w-3 shrink-0" />
              <span class="truncate">{{ entry.connectionName }}</span>
            </div>
          </div>
        </div>
        <div v-if="filteredEntries.length === 0" class="search-empty">
          <span class="i-carbon-search h-8 w-8 text-muted-foreground/40" />
          <span class="search-empty-text">{{ $t('history.searchPlaceholder') }}</span>
        </div>
      </ScrollArea>
      <HistoryEmpty v-else />
    </div>
    <div v-show="!single || showDetail" class="history-container-details">
      <template v-if="selectedEntry">
        <div class="details-header">
          <Button
            v-if="single"
            variant="ghost"
            size="icon"
            data-navigation-back
            :aria-label="$t('workspace.back')"
            @click="toList"
          >
            <span class="i-carbon-arrow-left size-5" />
          </Button>
          <span class="details-title">{{ $t('history.details') }}</span>
          <div class="details-actions">
            <Button variant="outline" size="xs" @click="handleCopyQuery">
              <span class="i-carbon-copy h-4 w-4 mr-1" />
              {{ $t('history.copyQuery') }}
            </Button>
            <Button variant="outline" size="xs" @click="handleAddToEditor">
              <span class="i-carbon-add h-4 w-4 mr-1" />
              {{ $t('history.addToEditor') }}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              :aria-label="$t('history.delete')"
              @click="handleDelete"
            >
              <span class="i-carbon-trash-can h-4 w-4" />
            </Button>
          </div>
        </div>
        <div class="details-body">
          <div class="details-meta">
            <div class="meta-row">
              <span class="meta-label">{{ $t('history.type') }}</span>
              <div class="db-type-cell">
                <component :is="getDbIcon(selectedEntry.databaseType)" class="db-icon-md" />
                <span class="meta-value">
                  {{ selectedEntry.databaseType || DatabaseType.ELASTICSEARCH }}
                </span>
              </div>
            </div>
            <div class="meta-row">
              <span class="meta-label">{{ $t('history.method') }}</span>
              <Badge
                variant="outline"
                class="method-badge"
                :style="getMethodStyle(selectedEntry.method)"
              >
                {{ selectedEntry.method }}
              </Badge>
            </div>
            <div class="meta-row">
              <span class="meta-label">{{ $t('history.path') }}</span>
              <span class="meta-value">{{ selectedEntry.path }}</span>
            </div>
            <div v-if="selectedEntry.index" class="meta-row">
              <span class="meta-label">{{ $t('history.index') }}</span>
              <span class="meta-value">{{ selectedEntry.index }}</span>
            </div>
            <div v-if="selectedEntry.databaseType === DatabaseType.MONGODB" class="meta-row">
              <span class="meta-label">{{ $t('history.operation') }}</span>
              <Badge variant="outline" class="method-badge">
                {{ selectedEntry.mongoOperation || 'MONGO' }}
              </Badge>
            </div>
            <div
              v-if="
                selectedEntry.databaseType === DatabaseType.MONGODB && selectedEntry.mongoCollection
              "
              class="meta-row"
            >
              <span class="meta-label">{{ $t('history.collection') }}</span>
              <span class="meta-value">{{ selectedEntry.mongoCollection }}</span>
            </div>
            <div
              v-if="
                selectedEntry.databaseType === DatabaseType.MONGODB && selectedEntry.mongoDatabase
              "
              class="meta-row"
            >
              <span class="meta-label">{{ $t('history.database') }}</span>
              <span class="meta-value">{{ selectedEntry.mongoDatabase }}</span>
            </div>
            <div
              v-if="
                selectedEntry.databaseType === DatabaseType.MONGODB &&
                selectedEntry.mongoDuration != null
              "
              class="meta-row"
            >
              <span class="meta-label">{{ $t('history.duration') }}</span>
              <span class="meta-value">{{ selectedEntry.mongoDuration }}</span>
            </div>
            <div
              v-if="
                selectedEntry.databaseType === DatabaseType.MONGODB &&
                selectedEntry.mongoResultCount != null
              "
              class="meta-row"
            >
              <span class="meta-label">{{ $t('history.results') }}</span>
              <span class="meta-value">{{ selectedEntry.mongoResultCount }}</span>
            </div>
            <div class="meta-row">
              <span class="meta-label">{{ $t('history.connection') }}</span>
              <span class="meta-value">{{ selectedEntry.connectionName }}</span>
            </div>
            <div class="meta-row">
              <span class="meta-label">{{ $t('history.timestamp') }}</span>
              <span class="meta-value">{{ formatFullTime(selectedEntry.timestamp) }}</span>
            </div>
          </div>
          <div v-if="selectedEntry.qdsl" class="details-qdsl">
            <span class="meta-label">{{ $t('history.body') }}</span>
            <pre class="qdsl-content">{{ selectedEntry.qdsl }}</pre>
          </div>
        </div>
      </template>
      <HistoryEmpty v-else />
    </div>
  </div>
</template>

<script setup lang="ts">
import { useElementSize } from '@vueuse/core';
import { compactTouch } from '@/mobile/viewport';
const container = ref<HTMLElement>();
const { width } = useElementSize(container);
const single = computed(() => compactTouch.value || (width.value > 0 && width.value < 740));

import { computed, onMounted, ref, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { useHistoryStore, useConnectionStore, useTabStore, DatabaseType } from '../../store';
import { useLang } from '../../lang';
import { useMessageService, useDialogService } from '@/composables';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SearchInput } from '@/components/ui/search-input';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { getDbIcon } from '@/components/workspace';
import { matchesHistory } from '@/common/workspace';
import HistoryEmpty from './components/history-empty.vue';

const lang = useLang();
const message = useMessageService();
const dialog = useDialogService();
const router = useRouter();

const detail = ref(false);
const showDetail = computed(() => single.value && detail.value && !!selectedEntry.value);
const openEntry = async (id: string) => {
  selectEntry(id);
  detail.value = true;
  await nextTick();
  if (single.value) container.value?.querySelector<HTMLElement>('[data-navigation-back]')?.focus();
};
const toList = async () => {
  detail.value = false;
  await nextTick();
  container.value
    ?.querySelector<HTMLElement>('.history-item.active')
    ?.focus({ preventScroll: true });
};
const historyStore = useHistoryStore();
const { entries, selectedEntryId, selectedEntry, searchQuery } = storeToRefs(historyStore);
const { selectEntry, removeEntry, clearHistory, fetchHistory, toggleStar } = historyStore;

const connectionStore = useConnectionStore();
const { connections } = storeToRefs(connectionStore);

const tabStore = useTabStore();
const { establishPanel, setPendingInsertQuery } = tabStore;

const getCommentPrefix = (dbType?: string): string =>
  dbType === DatabaseType.DYNAMODB ? '--' : '//';

const filteredEntries = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return entries.value;
  return entries.value.filter(entry => matchesHistory(entry, q));
});
// Note: tabStore.activePanel is used directly (not via storeToRefs) for setting editorType

// Keyboard navigation for history list
const focusPrevItem = (currentIndex: number) => {
  if (currentIndex > 0) {
    const prevItem = document.querySelectorAll('.history-item')[currentIndex - 1];
    (prevItem as HTMLElement)?.focus();
  }
};

const focusNextItem = (currentIndex: number) => {
  if (currentIndex < filteredEntries.value.length - 1) {
    const nextItem = document.querySelectorAll('.history-item')[currentIndex + 1];
    (nextItem as HTMLElement)?.focus();
  }
};

onMounted(async () => {
  await fetchHistory();
});

const METHOD_COLORS: Record<string, string> = {
  GET: 'hsl(var(--method-get))',
  POST: 'hsl(var(--method-post))',
  PUT: 'hsl(var(--method-put))',
  DELETE: 'hsl(var(--method-delete))',
  HEAD: 'hsl(var(--method-head))',
  PartiQL: 'hsl(var(--method-get))',
  Query: 'hsl(var(--method-post))',
};

const getMethodColor = (method: string) => METHOD_COLORS[method] ?? 'hsl(0 0% 45%)';

const getMethodStyle = (method: string) => {
  const color = getMethodColor(method);
  return { color, borderColor: color };
};

const getDisplayPath = (entry: {
  databaseType?: string;
  index?: string;
  path: string;
  mongoCollection?: string;
  mongoDatabase?: string;
}) => {
  if (entry.databaseType === DatabaseType.MONGODB) {
    if (entry.mongoDatabase && entry.mongoCollection) {
      return `${entry.mongoDatabase}.${entry.mongoCollection}`;
    }
    return entry.mongoCollection || entry.path || '';
  }
  if (entry.databaseType === DatabaseType.DYNAMODB) {
    return entry.index ? `${entry.path} / ${entry.index}` : entry.path;
  }
  return `/${entry.index ? entry.index + '/' : ''}${entry.path}`;
};

const formatTime = (timestamp: number) => {
  const date = new Date(timestamp);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  if (isToday) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

const formatFullTime = (timestamp: number) => {
  return new Date(timestamp).toLocaleString();
};

const buildQueryText = (entry: {
  databaseType?: string;
  method: string;
  path: string;
  index?: string;
  qdsl?: string;
}) => {
  if (entry.databaseType === DatabaseType.MONGODB) {
    return entry.qdsl || '';
  }
  if (entry.databaseType === DatabaseType.DYNAMODB) {
    return entry.qdsl || '';
  }
  const { method, path, index, qdsl } = entry;
  return `${method} ${index ? index + '/' : ''}${path}${qdsl ? '\n' + qdsl : ''}`;
};

const handleCopyQuery = async () => {
  if (!selectedEntry.value) return;
  const queryText = buildQueryText(selectedEntry.value);
  try {
    await navigator.clipboard.writeText(queryText);
    message.success(lang.t('editor.copySuccess'));
  } catch {
    message.error(lang.t('editor.copyFailure'));
  }
};

const handleAddToEditor = async () => {
  if (!selectedEntry.value) return;
  const entry = selectedEntry.value;

  // Find the connection from history entry
  const connection = connections.value.find(c => String(c.id) === String(entry.connectionId));

  if (!connection) {
    message.error(lang.t('history.noConnection'));
    return;
  }

  const matches = (panel: typeof tabStore.activePanel) =>
    panel.connection &&
    String(panel.connection.id) === String(entry.connectionId) &&
    panel.connection.revision === connection.revision;
  const existingPanel = matches(tabStore.activePanel)
    ? tabStore.activePanel
    : tabStore.panels.find(matches);
  if (existingPanel) tabStore.setActivePanel(existingPanel.id);
  else {
    try {
      const valid = () =>
        selectedEntry.value?.id === entry.id && router.currentRoute.value.name === 'History';
      await establishPanel(connection, undefined, undefined, valid);
      if (!valid()) return;
    } catch (error) {
      message.error(String(error));
      return;
    }
  }
  if (!matches(tabStore.activePanel)) {
    message.error(lang.t('workspace.changed'));
    return;
  }
  if (connection.type === DatabaseType.DYNAMODB)
    tabStore.activePanel.editorType = 'DYNAMO_EDITOR_SQL';

  // Build the query text based on database type
  const queryText = buildQueryText(entry);

  // Prefix with a "from history" marker so the user knows where it came from
  const commentPrefix = getCommentPrefix(connection.type);
  const historyQuery = `${commentPrefix} From history\n${queryText}`;

  if (tabStore.activePanel.editorType === 'ES_EDITOR_BROWSE')
    tabStore.activePanel.editorType = 'ES_EDITOR_QUERY';
  setPendingInsertQuery(historyQuery, 'append_bottom');
  router.push('/connect');
};

const handleDelete = () => {
  if (!selectedEntry.value) return;
  detail.value = false;
  removeEntry(selectedEntry.value.id);
};

const handleClearAll = () => {
  dialog.warning({
    title: lang.t('dialogOps.warning'),
    content: lang.t('history.clearAllConfirm'),
    positiveText: lang.t('dialogOps.confirm'),
    negativeText: lang.t('dialogOps.cancel'),
    onPositiveClick: () => {
      clearHistory();
    },
  });
};
</script>

<style scoped>
.history-container {
  height: 100%;
  width: 100%;
  display: flex;
}

.history-container-list {
  min-width: 240px;
  max-width: 340px;
  width: 30%;
  display: flex;
  flex-direction: column;
  border-right: 1px solid hsl(var(--border));
}

@media (max-width: 640px) {
  .history-container-list {
    min-width: 200px;
    width: 45%;
  }
}

.history-search-bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid hsl(var(--border));
}

.history-scroll-area {
  flex: 1;
  height: 0;
}

.history-list {
  display: flex;
  flex-direction: column;
}

.history-item {
  padding: 8px 12px;
  cursor: pointer;
  border-bottom: 1px solid hsl(var(--border));
  transition: background-color 0.15s;
}

.history-item:focus-visible {
  outline: 2px solid hsl(var(--ring));
  outline-offset: -2px;
}

.history-item:hover,
.history-item.active {
  background-color: hsl(var(--accent));
}

.history-item-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
}

.history-item-left {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.db-icon {
  width: 14px;
  height: 14px;
  object-fit: contain;
  flex-shrink: 0;
  opacity: 0.85;
}

.db-icon-md {
  width: 18px;
  height: 18px;
  object-fit: contain;
}

.db-type-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.method-badge {
  font-size: var(--font-size-caption);
  padding: 0 5px;
  font-weight: 600;
}

.history-item-time {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  white-space: nowrap;
  flex-shrink: 0;
}

.history-item-right {
  display: flex;
  align-items: center;
  gap: 4px;
}

.star-btn {
  padding: 2px;
  height: auto;
  min-height: 0;
}

.history-item-path {
  font-size: var(--font-size-dense);
  color: hsl(var(--foreground));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: monospace;
  margin-left: 19px;
}

.history-item-connection {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  margin-top: 3px;
  margin-left: 19px;
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
}

.search-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 16px;
}

.search-empty-text {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  text-align: center;
}

.history-container-details {
  flex: 1;
  width: 0;
  display: flex;
  flex-direction: column;
}

.details-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px;
  border-bottom: 1px solid hsl(var(--border));
}

.details-title {
  font-size: var(--font-size-form);
  font-weight: 600;
  color: hsl(var(--foreground));
}

.details-actions {
  display: flex;
  gap: 6px;
}

.details-body {
  flex: 1;
  padding: 16px;
  overflow-y: auto;
}

.details-meta {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
}

.meta-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.meta-label {
  font-size: var(--font-size-dense);
  font-weight: 600;
  color: hsl(var(--muted-foreground));
  min-width: 80px;
}

.meta-value {
  font-size: var(--font-size-body);
  color: hsl(var(--foreground));
  font-family: monospace;
}

.details-qdsl {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.qdsl-content {
  background-color: hsl(var(--muted));
  border: 1px solid hsl(var(--border));
  border-radius: 6px;
  padding: 12px;
  font-size: var(--font-size-body);
  font-family: monospace;
  white-space: pre-wrap;
  word-break: break-all;
  overflow-y: auto;
  max-height: 400px;
  margin: 0;
}

.single .history-container-list {
  width: 100%;
  max-width: none;
  min-width: 0;
  border: 0;
}
.single .details-header,
.single .details-actions {
  flex-wrap: wrap;
  gap: 4px;
}
.single .details-actions {
  width: 100%;
  justify-content: space-between;
}
.single .details-header {
  padding: 4px 12px;
}
.single .details-body {
  padding: 12px;
}
.single .details-meta {
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}
.single .details-actions button {
  white-space: normal;
  height: auto;
  min-height: 36px;
}
</style>
