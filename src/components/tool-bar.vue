<template>
  <div
    ref="toolbar"
    class="tool-bar-container"
    :class="{ 'toolbar-compact': narrow, 'toolbar-touch': isMobile }"
  >
    <template v-if="narrow">
      <Button
        class="target-summary"
        variant="ghost"
        size="sm"
        :title="summary"
        :aria-label="summary"
        aria-haspopup="dialog"
        @click="showOptions = true"
      >
        <ShieldAlert v-if="protectedTarget" class="size-4 text-warning-text shrink-0" />
        <Database v-else class="size-4 text-muted-foreground shrink-0" />
        <span ref="summaryLabel" class="truncate">{{ summary }}</span>
        <ChevronDown class="size-3.5 shrink-0" />
      </Button>
      <Button
        v-if="mode"
        variant="secondary"
        class="compact-mode"
        size="sm"
        @click="showOptions = true"
      >
        {{ mode }}
      </Button>
      <Button
        v-if="canRun"
        variant="ghost"
        size="icon-sm"
        class="shrink-0 text-primary"
        :aria-label="$t('dialogOps.execute')"
        :title="$t('dialogOps.execute')"
        :disabled="cannotRun"
        @click="requestRun"
      >
        <Play class="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        class="shrink-0"
        :aria-label="$t('dialogOps.moreActions')"
        :title="$t('dialogOps.moreActions')"
        @click="showOptions = true"
      >
        <Ellipsis class="size-4" />
      </Button>
    </template>
    <Dialog v-model:open="reviewTarget">
      <DialogContent surface="sheet" class="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{{ $t('workspace.checkTarget') }}</DialogTitle>
        </DialogHeader>
        <p class="break-all text-sm font-medium max-h-[35vh] overflow-auto">{{ summary }}</p>
        <TargetBadge v-if="protectedTarget" :connection="activePanel.connection" />
        <DialogFooter>
          <Button variant="outline" @click="reviewTarget = false">
            {{ $t('dialogOps.cancel') }}
          </Button>
          <Button data-confirm-run :disabled="cannotRun" @click="run">
            <Play class="size-4 mr-1" />
            {{ $t('dialogOps.execute') }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog v-model:open="showOptions">
      <DialogContent surface="sheet" class="sm:max-w-[440px] max-h-[85vh] overflow-auto">
        <DialogHeader>
          <DialogTitle class="break-all pr-5 leading-snug">{{ summary }}</DialogTitle>
        </DialogHeader>
        <div ref="destination" class="toolbar-destination" />
      </DialogContent>
    </Dialog>
    <Teleport :disabled="!destination" :to="destination || 'body'">
      <div class="toolbar-options" :class="{ 'options-hidden': narrow && !destination }">
        <SearchableSelect
          :model-value="connectionSelectValue || ''"
          :options="connectionOptions"
          :loading="loadingRef.connection"
          :placeholder="$t('connection.selectConnection')"
          variant="ghost"
          :search-threshold="0"
          class="connection-select"
          @update:model-value="value => handleUpdate(value, 'CONNECTION')"
          @open="isOpen => handleOpen(isOpen, 'CONNECTION')"
        >
          <template #selected-prepend>
            <span
              v-if="credsExpiryIcon"
              class="inline-block h-3.5 w-3.5 mr-1 shrink-0 align-text-bottom"
              :class="credsExpiryIcon"
              role="img"
              :title="expiryDescription"
              :aria-label="expiryDescription"
            />
          </template>
        </SearchableSelect>
        <TargetBadge
          :connection="props.type === 'MANAGE' ? connection : activePanel.connection"
          :target="
            props.type === 'DYNAMO_EDITOR'
              ? tableSelectValue
              : props.type === 'ES_EDITOR'
                ? indexSelectValue
                : undefined
          "
        />

        <SearchableSelect
          v-if="
            props.type === 'DYNAMO_EDITOR' ||
            (props.type === 'MANAGE' &&
              !isSearchConnectionComputed &&
              connection?.type !== DatabaseType.MONGODB)
          "
          :model-value="tableSelectValue || ''"
          :options="tableOptions"
          :loading="loadingRef.table"
          :placeholder="$t('connection.selectTable')"
          variant="ghost"
          :search-threshold="0"
          class="index-select"
          @update:model-value="value => handleUpdate(value, 'TABLE')"
          @open="isOpen => handleOpen(isOpen, 'TABLE')"
        >
          <template #option="{ option }">
            <span class="flex items-center gap-1 w-full">
              <span
                class="h-3.5 w-3.5 shrink-0 cursor-pointer focus:ring-2 focus:ring-primary focus:outline-none"
                :class="
                  option.favorite
                    ? 'i-carbon-star-filled text-yellow-400'
                    : 'i-carbon-star opacity-40'
                "
                role="button"
                tabindex="0"
                :aria-label="
                  option.favorite ? $t('toolBar.unfavoriteTable') : $t('toolBar.favoriteTable')
                "
                @click.stop="toggleFavoriteTable(option.value)"
                @keydown.enter.stop="toggleFavoriteTable(option.value)"
                @keydown.space.prevent.stop="toggleFavoriteTable(option.value)"
              />
              {{ option.label }}
            </span>
          </template>
        </SearchableSelect>

        <SearchableSelect
          v-if="props.type === 'ES_EDITOR'"
          :model-value="indexSelectValue || ''"
          :options="indexOptions"
          :loading="loadingRef.index"
          :placeholder="$t('connection.selectIndex')"
          variant="ghost"
          :search-threshold="0"
          clearable
          class="index-select"
          @update:model-value="value => handleUpdate(value, 'INDEX')"
          @open="isOpen => handleOpen(isOpen, 'INDEX')"
        />

        <SearchableSelect
          v-if="props.type === 'MONGO_EDITOR'"
          :model-value="databaseSelectValue || ''"
          :options="databaseOptions"
          :loading="loadingRef.database"
          :placeholder="$t('editor.mongo.selectDatabase')"
          variant="ghost"
          :search-threshold="0"
          class="index-select"
          @update:model-value="value => handleUpdate(value, 'DATABASE')"
          @open="isOpen => handleOpen(isOpen, 'DATABASE')"
        />

        <SearchableSelect
          v-if="props.type === 'MANAGE' && connection?.type === DatabaseType.MONGODB"
          :model-value="databaseSelectValue || ''"
          :options="databaseOptions"
          :loading="loadingRef.database"
          :placeholder="$t('editor.mongo.selectDatabase')"
          variant="ghost"
          :search-threshold="0"
          class="index-select"
          @update:model-value="value => handleUpdate(value, 'DATABASE')"
          @open="isOpen => handleOpen(isOpen, 'DATABASE')"
        />

        <SearchableSelect
          v-if="props.type === 'MONGO_EDITOR'"
          :model-value="tableSelectValue || ''"
          :options="collectionOptions"
          :disabled="needsDatabase"
          :loading="loadingRef.collection"
          :placeholder="$t('manage.mongo.collections')"
          variant="ghost"
          clearable
          class="index-select"
          @update:model-value="value => handleUpdate(value, 'COLLECTION')"
          @open="isOpen => handleOpen(isOpen, 'COLLECTION')"
        />
        <TooltipProvider
          v-if="
            props.type === 'ES_EDITOR' || (props.type === 'MANAGE' && isSearchConnectionComputed)
          "
        >
          <Tooltip>
            <TooltipTrigger as-child>
              <div class="switch-container">
                <Switch
                  :checked="includeSystemIndicesRef"
                  class="action-index-switch"
                  @update:checked="handleIncludeChange"
                />
                <Label class="switch-label">
                  {{ $t('toolBar.systemIndices') }}
                </Label>
              </div>
            </TooltipTrigger>
            <TooltipContent>{{ $t('toolBar.includeSystemIndices') }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>

        <SearchMode
          v-if="props.type === 'ES_EDITOR'"
          :es-editor-mode="esEditorMode"
          @change="handleEditorSwitch"
        />
        <DropdownMenu v-if="props.type === 'ES_EDITOR' && esEditorMode === 'ES_EDITOR_QUERY'">
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="sm" class="sample-btn">
              <span class="i-carbon-code mr-1 h-4 w-4" />
              {{ $t('editor.sampleQueries') }}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <template v-for="option in esSampleQueryOptions" :key="option.key">
              <DropdownMenuSeparator v-if="option.type === 'divider'" />
              <DropdownMenuItem v-else @click="handleEsSampleSelect(option.key)">
                {{ option.label }}
              </DropdownMenuItem>
            </template>
          </DropdownMenuContent>
        </DropdownMenu>

        <div v-if="props.type === 'DYNAMO_EDITOR'" class="button-group">
          <Button
            :variant="activePanel.editorType === 'DYNAMO_EDITOR_UI' ? 'default' : 'ghost'"
            size="sm"
            class="button-group-first"
            @click="handleEditorSwitch('DYNAMO_EDITOR_UI')"
          >
            <span class="i-carbon-template mr-1 h-4 w-4" />
            {{ $t('editor.dynamo.uiQuery') }}
          </Button>
          <Button
            :variant="activePanel.editorType === 'DYNAMO_EDITOR_SQL' ? 'default' : 'ghost'"
            size="sm"
            class="button-group-middle"
            @click="handleEditorSwitch('DYNAMO_EDITOR_SQL')"
          >
            <span class="i-carbon-code mr-1 h-4 w-4" />
            {{ $t('editor.dynamo.sqlEditor') }}
          </Button>
          <Button
            :variant="activePanel.editorType === 'DYNAMO_EDITOR_CREATE_ITEM' ? 'default' : 'ghost'"
            size="sm"
            class="button-group-last"
            :disabled="narrow && !tableSelectValue"
            @click="handleEditorSwitch('DYNAMO_EDITOR_CREATE_ITEM')"
          >
            <span class="i-carbon-add mr-1 h-4 w-4" />
            {{ $t('editor.dynamo.createItem') }}
          </Button>
        </div>
        <p
          v-if="narrow && props.type === 'DYNAMO_EDITOR' && !tableSelectValue"
          class="text-xs text-muted-foreground"
        >
          {{ $t('editor.dynamo.selectTableFirst') }}
        </p>

        <DropdownMenu
          v-if="props.type === 'DYNAMO_EDITOR' && activePanel.editorType === 'DYNAMO_EDITOR_SQL'"
        >
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="sm" class="sample-btn">
              <span class="i-carbon-code mr-1 h-4 w-4" />
              {{ $t('editor.dynamo.partiql.samples') }}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem
              v-for="option in partiqlSampleQueryOptions"
              :key="option.key"
              @click="handlePartiqlSampleSelect(option.key)"
            >
              {{ option.label }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <div
          v-if="props.type === 'DYNAMO_EDITOR' && activePanel.editorType === 'DYNAMO_EDITOR_SQL'"
          class="run-button-container"
        >
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon"
                  :disabled="!activePanel.connection || isExecuting || needsDatabase"
                  @click="handleExecuteQuery"
                >
                  <span class="i-carbon-play-filled-alt h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {{ isExecuting ? $t('dialogOps.executing') : $t('dialogOps.execute') }}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>

        <DropdownMenu v-if="props.type === 'MONGO_EDITOR'">
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="sm" class="sample-btn">
              <span class="i-carbon-code mr-1 h-4 w-4" />
              {{ $t('editor.mongo.samples') }}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <template v-for="option in mongoSampleQueryOptions" :key="option.key">
              <DropdownMenuSeparator v-if="option.type === 'divider'" />
              <DropdownMenuItem v-else @click="handleMongoSampleSelect(option.key)">
                {{ option.label }}
              </DropdownMenuItem>
            </template>
          </DropdownMenuContent>
        </DropdownMenu>

        <div v-if="props.type === 'MONGO_EDITOR'" class="run-button-container">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon"
                  :disabled="!activePanel.connection"
                  @click="handleExecuteMongoQuery"
                >
                  <span class="i-carbon-play-filled-alt h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{{ $t('dialogOps.execute') }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>

        <Button
          v-if="props.type === 'MANAGE' && isSearchConnection(connection)"
          variant="ghost"
          size="sm"
          :disabled="refreshLoading"
          @click="
            async () => {
              try {
                await refreshStates();
              } catch (err) {
                const e = err as CustomError;
                message.error(e.details || e.message || 'Refresh failed', {
                  closable: true,
                  keepAliveOnHover: true,
                  duration: 3000,
                });
              }
            }
          "
        >
          <Loader2 v-if="refreshLoading" class="mr-1 h-4 w-4 animate-spin" />
          <span v-else class="i-carbon-renew mr-1 h-4 w-4" />
          {{ $t('manage.actions.refresh') }}
        </Button>

        <Button
          v-if="props.type === 'MANAGE' && connection?.type === DatabaseType.DYNAMODB"
          variant="ghost"
          size="sm"
          @click="
            showOptions = false;
            emits('create-dynamo-table');
          "
        >
          <span class="i-carbon-add-alt h-4 w-4" />
          {{ $t('manage.dynamo.createTableTitle') }}
        </Button>

        <Button
          v-if="props.type === 'MANAGE' && connection?.type === DatabaseType.DYNAMODB"
          variant="ghost"
          size="sm"
          @click="handleDynamoRefresh"
        >
          <span class="i-carbon-renew h-4 w-4" />
          {{ $t('manage.dynamo.refresh') }}
        </Button>

        <Button
          v-if="props.type === 'MANAGE' && connection?.type === DatabaseType.MONGODB"
          variant="ghost"
          size="sm"
          @click="
            showOptions = false;
            emits('create-mongo-database');
          "
        >
          <span class="i-carbon-add-alt h-4 w-4" />
          {{ $t('manage.mongo.createDatabase') }}
        </Button>

        <Button
          v-if="props.type === 'MANAGE' && connection?.type === DatabaseType.MONGODB"
          variant="ghost"
          size="sm"
          @click="handleMongoRefresh"
        >
          <span class="i-carbon-renew h-4 w-4" />
          {{ $t('manage.mongo.refresh') }}
        </Button>

        <!-- Shortcuts Help Button for Editor contexts -->
        <div
          v-if="
            props.type === 'ES_EDITOR' ||
            props.type === 'DYNAMO_EDITOR' ||
            props.type === 'MONGO_EDITOR'
          "
          class="help-button-container"
          :class="{ 'push-right': !showRunButton }"
        >
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  :aria-label="$t('shortcuts.title')"
                  @click="
                    showOptions = false;
                    showShortcutsDialog = !showShortcutsDialog;
                  "
                >
                  <span class="i-carbon-keyboard h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {{ $t('shortcuts.title') }}
                <span class="shortcut-hint">({{ cmdKey }}+Shift+/)</span>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </div>
    </Teleport>
    <ShortcutsHelpDialog
      v-if="props.type !== 'MANAGE'"
      v-model:open="showShortcutsDialog"
      :editor-type="props.type"
    />
  </div>
</template>

<script setup lang="ts">
import { SearchMode } from '@/components/workspace';
import { TargetBadge } from '@/components/connection-safety';
import { useElementSize, useNow, useIntervalFn } from '@vueuse/core';
import { platform } from '@tauri-apps/plugin-os';
import { storeToRefs } from 'pinia';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isMobile } from '@/mobile/platform';
import { Database, ShieldAlert, ChevronDown, Play, Ellipsis, Loader2 } from '@lucide/vue';
import {
  connectionAuth,
  useClusterManageStore,
  useConnectionStore,
  useTabStore,
  DatabaseType,
  DynamoDBConnection,
  isSearchConnection,
  SearchConnection,
  MongoDBConnection,
} from '../store';
import { useDynamoManageStore } from '../store/dynamoManageStore';
import { useLang } from '../lang';
import { CustomError, resolveEsEditorMode } from '../common';
import { esSampleQueries, configureDynamicOptions } from '../common/monaco';
import { mongoSampleQueries } from '../common/monaco/mongodb';
import { useMessageService } from '@/composables';
import { Button } from '@/components/ui/button';
import { SearchableSelect } from '@/components/ui/combobox';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

const props = defineProps({ type: { type: String, default: undefined } });

const emits = defineEmits([
  'insert-sample-query',
  'insert-partiql-sample',
  'execute-partiql-query',
  'refresh-dynamo-manage',
  'create-dynamo-table',
  'refresh-mongo-manage',
  'create-mongo-database',
  'execute-mongo-query',
  'execute-search-query',
]);

const message = useMessageService();
const lang = useLang();

const connectionStore = useConnectionStore();
const {
  fetchConnections,
  fetchIndices,
  fetchTables,
  fetchCollections,
  selectIndex,
  clearActiveIndex,
} = connectionStore;
const { connections } = storeToRefs(connectionStore);

const tabStore = useTabStore();
const { selectConnection, setActiveTable, toggleFavoriteTable } = tabStore;
const { activePanel, activeSearchIndexOption } = storeToRefs(tabStore);

const clusterManageStore = useClusterManageStore();
const { setConnection, refreshStates } = clusterManageStore;
const { connection, includeSystemIndices, refreshLoading } = storeToRefs(clusterManageStore);

const dynamoManageStore = useDynamoManageStore();
const { setManageActiveTable } = dynamoManageStore;
const { manageActiveTable } = storeToRefs(dynamoManageStore);

// Check if connection is Elasticsearch/OpenSearch type
const isSearchConnectionComputed = computed(() => {
  return connection.value ? isSearchConnection(connection.value) : false;
});

// Check if run button is visible (DynamoDB SQL editor) — used to avoid margin conflict
const showRunButton = computed(() => {
  return (
    props.type === 'MONGO_EDITOR' ||
    (props.type === 'DYNAMO_EDITOR' && activePanel.value.editorType === 'DYNAMO_EDITOR_SQL')
  );
});

const esEditorMode = computed(() => resolveEsEditorMode(activePanel.value.editorType));

const loadingRef = ref({
  connection: false,
  index: false,
  table: false,
  collection: false,
  database: false,
});

const includeSystemIndicesRef = ref(false);
const isExecuting = computed(() => !!activePanel.value.running);
const showShortcutsDialog = ref(false);

// Called by parent when editor emits toggle-shortcuts-dialog
const toggleShortcutsDialog = () => {
  showShortcutsDialog.value = !showShortcutsDialog.value;
};

defineExpose({ toggleShortcutsDialog });

// Platform-aware key display for shortcuts hint
const cmdKey = computed(() => {
  try {
    return platform() === 'macos' ? '⌘' : 'Ctrl';
  } catch {
    return 'Ctrl';
  }
});

const connectionSelectValue = computed(() => {
  return ['ES_EDITOR', 'DYNAMO_EDITOR', 'MONGO_EDITOR'].includes(props.type ?? '')
    ? String(activePanel?.value?.connection?.id ?? '')
    : String(connection?.value?.id ?? '');
});

const sessionClock = useNow({ scheduler: cb => useIntervalFn(cb, 1000) });
const expiresAt = computed(() => {
  const conn = props.type === 'MANAGE' ? connection.value : activePanel.value?.connection;
  return conn && connectionAuth(conn)?.expirationTimestamp;
});
const expiryDescription = computed(() =>
  expiresAt.value
    ? lang.t('connection.credsExpireAt', {
        time: new Date(expiresAt.value * 1000).toLocaleString(),
      })
    : undefined,
);
const credsExpiryIcon = computed(() => {
  const expTimestamp = expiresAt.value;
  if (!expTimestamp) return ''; // no expiry info
  const nowSec = Math.floor(sessionClock.value.getTime() / 1000);
  const remaining = expTimestamp - nowSec;
  if (remaining <= 0) return 'i-carbon-warning-filled text-destructive'; // expired
  if (remaining < 300) return 'i-carbon-warning-alt text-yellow-500'; // < 5 min
  return 'i-carbon-checkmark-filled text-green-500'; // valid
});

const indexSelectValue = computed(() => {
  const conn = activePanel?.value?.connection;
  if (conn && isSearchConnection(conn)) {
    return (conn as SearchConnection).activeIndex?.index;
  }
  return undefined;
});

const tableSelectValue = computed(() => {
  if (props.type === 'MANAGE') return manageActiveTable.value;
  return activePanel?.value?.activeTable;
});

const connectionOptions = computed(() =>
  connections.value
    .map(c => {
      const suffix = connections.value.some(other => other.id !== c.id && other.name === c.name)
        ? [
            'region' in c && c.region,
            c.environmentLabel,
            'auth' in c && c.auth && 'accountId' in c.auth && c.auth.accountId,
            c.id,
          ]
            .filter(Boolean)
            .join(' · ')
        : '';
      return { label: suffix ? c.name + ' · ' + suffix : c.name, value: String(c.id) };
    })
    .sort((a, b) => a.label.localeCompare(b.label)),
);

const indexOptions = computed(() => {
  const conn = activePanel?.value?.connection;
  const selected = isSearchConnection(conn)
    ? (conn as SearchConnection).activeIndex?.index
    : undefined;
  const base = activeSearchIndexOption.value ?? [];
  // Always surface the selected index, even when the index listing is
  // unavailable (e.g. the credentials lack permission for /_cat/indices)
  const merged =
    selected && !base.some(opt => opt.value === selected)
      ? [{ label: selected, value: selected }, ...base]
      : base;
  return merged
    .filter(
      index =>
        includeSystemIndicesRef.value || index.value === selected || !index.value.startsWith('.'),
    )
    .sort((a, b) => {
      const aIsSystem = a.value.startsWith('.');
      const bIsSystem = b.value.startsWith('.');
      if (aIsSystem && !bIsSystem) return 1;
      if (!aIsSystem && bIsSystem) return -1;
      return a.label.localeCompare(b.label);
    });
});

const tableOptions = computed(() => {
  const conn = (
    ['ES_EDITOR', 'DYNAMO_EDITOR'].includes(props.type ?? '')
      ? activePanel.value.connection
      : connection.value
  ) as DynamoDBConnection | undefined;
  if (!conn || conn.type !== DatabaseType.DYNAMODB) return [];
  const favorites = conn.favoriteTables ?? [];
  const tables = (conn.tables ?? []).map(t => t.name);
  const favoriteTables = tables
    .filter(n => favorites.includes(n))
    .sort((a, b) => a.localeCompare(b));
  const nonFavoriteTables = tables
    .filter(n => !favorites.includes(n))
    .sort((a, b) => a.localeCompare(b));
  return [...favoriteTables, ...nonFavoriteTables].map(n => ({
    label: n,
    value: n,
    favorite: favorites.includes(n),
  }));
});

const needsDatabase = computed(
  () => props.type === 'MONGO_EDITOR' && activePanel.value.needsDatabaseSelection,
);
const databaseSelectValue = computed(() => {
  if (needsDatabase.value) return '';
  const conn = props.type === 'MANAGE' ? connection.value : activePanel?.value?.connection;
  if (!conn || conn.type !== DatabaseType.MONGODB) return '';
  const mongoConn = conn as MongoDBConnection;
  return mongoConn.activeDatabase || mongoConn.database || '';
});

const databaseOptions = computed(() => {
  const conn = props.type === 'MANAGE' ? connection.value : activePanel?.value?.connection;
  if (!conn || conn.type !== DatabaseType.MONGODB) return [];
  const mongoConn = conn as MongoDBConnection;
  return (mongoConn.databases ?? []).map(d => ({
    label: d.name,
    value: d.name,
  }));
});

const toolbar = ref<HTMLElement>();
const destination = ref<HTMLElement>();
const { width: toolbarWidth } = useElementSize(toolbar, {
  width: isMobile ? window.innerWidth : 0,
  height: 0,
});
const narrow = computed(
  () => toolbarWidth.value > 0 && toolbarWidth.value < (props.type === 'DYNAMO_EDITOR' ? 940 : 790),
);
const showOptions = ref(false);
watch(narrow, value => {
  if (!value) showOptions.value = false;
});
const targetConnection = computed(() =>
  props.type === 'MANAGE' ? connection.value : activePanel.value.connection,
);
const protectedTarget = computed(
  () =>
    targetConnection.value?.environment === 'production' ||
    targetConnection.value?.readOnly ||
    targetConnection.value?.protectedMode,
);
const collectionOptions = computed(() => {
  const c = targetConnection.value;
  return c?.type === DatabaseType.MONGODB
    ? (c.collections ?? []).map(({ name }) => ({ label: name, value: name }))
    : [];
});
const summary = computed(() => {
  const c = targetConnection.value;
  const name = connectionOptions.value.find(o => o.value === String(c?.id))?.label ?? c?.name;
  if (!c) return lang.t('connection.selectConnection');
  const selection =
    c.type === DatabaseType.MONGODB
      ? [
          needsDatabase.value ? lang.t('editor.mongo.selectDatabase') : databaseSelectValue.value,
          tableSelectValue.value,
        ]
      : c.type === DatabaseType.DYNAMODB
        ? [tableSelectValue.value]
        : [props.type === 'ES_EDITOR' ? indexSelectValue.value : undefined];
  return [name, ...selection].filter(Boolean).join(' / ');
});
const mode = computed(() => {
  if (props.type === 'ES_EDITOR')
    return lang.t(
      esEditorMode.value === 'ES_EDITOR_QUERY' ? 'editor.es.query' : 'editor.es.browse',
    );
  if (props.type !== 'DYNAMO_EDITOR') return '';
  return activePanel.value.editorType === 'DYNAMO_EDITOR_SQL'
    ? 'PartiQL'
    : lang.t(
        activePanel.value.editorType === 'DYNAMO_EDITOR_CREATE_ITEM'
          ? 'editor.dynamo.createItem'
          : 'editor.dynamo.uiQuery',
      );
});
const canRun = computed(
  () =>
    showRunButton.value || (props.type === 'ES_EDITOR' && esEditorMode.value === 'ES_EDITOR_QUERY'),
);
const summaryLabel = ref<HTMLElement>();
const reviewTarget = ref(false);
const cannotRun = computed(
  () =>
    !canRun.value ||
    !activePanel.value.connection ||
    isExecuting.value ||
    needsDatabase.value ||
    Object.values(loadingRef.value).some(Boolean),
);
watch(
  [activePanel, () => activePanel.value.connection?.revision, summary, narrow, cannotRun],
  () => {
    reviewTarget.value = false;
  },
);
const requestRun = () => {
  const label = summaryLabel.value;
  if (!label || label.scrollWidth > label.clientWidth) reviewTarget.value = true;
  else run();
};
const run = () => {
  if (cannotRun.value) return;
  reviewTarget.value = false;
  if (props.type === 'ES_EDITOR') emits('execute-search-query');
  else if (props.type === 'DYNAMO_EDITOR') handleExecuteQuery();
  else handleExecuteMongoQuery();
};

const esSampleQueryOptions = computed(() => {
  const selected = activePanel.value?.connection;
  const aws = isSearchConnection(selected) && selected.authType === 'aws' ? selected : undefined;
  const discovery = aws?.targetIndex
    ? []
    : [
        ...(aws?.awsService === 'aoss'
          ? []
          : [
              { label: lang.t('editor.es.sampleClusterHealth'), key: 'clusterHealth' },
              { label: lang.t('editor.es.sampleClusterStats'), key: 'clusterStats' },
              { label: lang.t('editor.es.sampleNodesInfo'), key: 'nodesInfo' },
            ]),
        { label: lang.t('editor.es.sampleCatIndices'), key: 'catIndices' },
        { type: 'divider', key: 'd1' },
      ];
  return [
    ...discovery,
    { label: lang.t('editor.es.sampleSearch'), key: 'search' },
    { label: lang.t('editor.es.sampleMatchSearch'), key: 'matchSearch' },
    { label: lang.t('editor.es.sampleCount'), key: 'count' },
    { type: 'divider', key: 'd2' },
    { label: lang.t('editor.es.sampleCreateIndex'), key: 'createIndex' },
    { label: lang.t('editor.es.sampleDeleteIndex'), key: 'deleteIndex' },
    { label: lang.t('editor.es.sampleGetMapping'), key: 'getMapping' },
    { label: lang.t('editor.es.samplePutMapping'), key: 'putMapping' },
    { type: 'divider', key: 'd3' },
    { label: lang.t('editor.es.sampleIndexDocument'), key: 'indexDocument' },
    { label: lang.t('editor.es.sampleGetDocument'), key: 'getDocument' },
    { label: lang.t('editor.es.sampleUpdateDocument'), key: 'updateDocument' },
    { label: lang.t('editor.es.sampleDeleteDocument'), key: 'deleteDocument' },
    { label: lang.t('editor.es.sampleBulk'), key: 'bulkOperation' },
  ];
});

const partiqlSampleQueryOptions = computed(() => [
  {
    label: lang.t('editor.dynamo.partiql.sampleSelectPk'),
    key: 'selectWithPartitionKey',
  },
  {
    label: lang.t('editor.dynamo.partiql.sampleSelectSk'),
    key: 'selectWithSortKey',
  },
  {
    label: lang.t('editor.dynamo.partiql.sampleScan'),
    key: 'scanAll',
  },
  {
    label: lang.t('editor.dynamo.partiql.sampleInsert'),
    key: 'insertItem',
  },
  {
    label: lang.t('editor.dynamo.partiql.sampleUpdate'),
    key: 'updateItem',
  },
  {
    label: lang.t('editor.dynamo.partiql.sampleDelete'),
    key: 'deleteItem',
  },
]);

const mongoSampleQueryOptions = computed(() => [
  {
    label: lang.t('editor.mongo.sampleFindAll'),
    key: 'findAll',
  },
  {
    label: lang.t('editor.mongo.sampleFindOne'),
    key: 'findOne',
  },
  {
    label: lang.t('editor.mongo.sampleFindWithFilter'),
    key: 'findWithFilter',
  },
  { type: 'divider', key: 'd1' },
  {
    label: lang.t('editor.mongo.sampleAggregate'),
    key: 'aggregate',
  },
  {
    label: lang.t('editor.mongo.sampleCount'),
    key: 'countDocuments',
  },
  { type: 'divider', key: 'd2' },
  {
    label: lang.t('editor.mongo.sampleInsertOne'),
    key: 'insertOne',
  },
  {
    label: lang.t('editor.mongo.sampleInsertMany'),
    key: 'insertMany',
  },
  {
    label: lang.t('editor.mongo.sampleUpdateOne'),
    key: 'updateOne',
  },
  {
    label: lang.t('editor.mongo.sampleUpdateMany'),
    key: 'updateMany',
  },
  {
    label: lang.t('editor.mongo.sampleDeleteOne'),
    key: 'deleteOne',
  },
  {
    label: lang.t('editor.mongo.sampleDeleteMany'),
    key: 'deleteMany',
  },
  { type: 'divider', key: 'd3' },
  {
    label: lang.t('editor.mongo.sampleCreateIndex'),
    key: 'createIndex',
  },
  {
    label: lang.t('editor.mongo.sampleDropIndex'),
    key: 'dropIndex',
  },
  {
    label: lang.t('editor.mongo.sampleDistinct'),
    key: 'distinct',
  },
  {
    label: lang.t('editor.mongo.sampleBulkWrite'),
    key: 'bulkWrite',
  },
]);

const handleEsSampleSelect = (key: string) => {
  const query = esSampleQueries[key as keyof typeof esSampleQueries];
  if (query) {
    showOptions.value = false;
    emits('insert-sample-query', query);
  }
};

const handlePartiqlSampleSelect = (key: string) => {
  showOptions.value = false;
  emits('insert-partiql-sample', key);
};

const handleMongoSampleSelect = (key: string) => {
  const query = mongoSampleQueries[key as keyof typeof mongoSampleQueries];
  if (query) {
    showOptions.value = false;
    emits('insert-sample-query', query);
  }
};

const handleExecuteMongoQuery = () => {
  emits('execute-mongo-query');
};

const handleExecuteQuery = () => {
  emits('execute-partiql-query');
};

watch(
  () => props.type,
  async newType => {
    if (newType === 'ES_EDITOR') {
      includeSystemIndicesRef.value = activePanel?.value.includeSystemIndices ?? false;
    } else if (newType === 'MANAGE') {
      if (!connection.value && activePanel.value.connection) {
        setConnection(activePanel.value.connection);
      }
      includeSystemIndicesRef.value = includeSystemIndices.value;
    }
  },
  { immediate: true },
);

const handleOpen = async (
  isOpen: boolean,
  type: 'CONNECTION' | 'INDEX' | 'TABLE' | 'COLLECTION' | 'DATABASE',
) => {
  if (!isOpen) return;

  if (type === 'CONNECTION') {
    loadingRef.value.connection = true;
    await fetchConnections();
    loadingRef.value.connection = false;
  } else if (type === 'TABLE') {
    const selectedConnection = ['ES_EDITOR', 'DYNAMO_EDITOR'].includes(props.type ?? '')
      ? activePanel.value.connection
      : connection.value;
    if (!selectedConnection) {
      message.error(lang.t('editor.establishedRequired'), {
        closable: true,
        keepAliveOnHover: true,
        duration: 3000,
      });
      return;
    }
    loadingRef.value.table = true;
    try {
      await fetchTables(selectedConnection as DynamoDBConnection);
    } catch (err) {
      message.error(
        `status: ${(err as CustomError).status}, details: ${(err as CustomError).details}`,
        { closable: true, keepAliveOnHover: true, duration: 3000 },
      );
    }
    loadingRef.value.table = false;
  } else if (type === 'COLLECTION') {
    const selectedConnection = activePanel.value.connection;
    if (!selectedConnection || selectedConnection.type !== DatabaseType.MONGODB) {
      message.error(lang.t('editor.establishedRequired'), {
        closable: true,
        keepAliveOnHover: true,
        duration: 3000,
      });
      return;
    }
    loadingRef.value.collection = true;
    try {
      await fetchCollections(selectedConnection as MongoDBConnection);
    } catch (err) {
      message.error(
        `status: ${(err as CustomError).status}, details: ${(err as CustomError).details}`,
        { closable: true, keepAliveOnHover: true, duration: 3000 },
      );
    }
    loadingRef.value.collection = false;
  } else if (type === 'DATABASE') {
    const selectedConnection =
      props.type === 'MANAGE' ? connection.value : activePanel.value.connection;
    if (!selectedConnection || selectedConnection.type !== DatabaseType.MONGODB) {
      message.error(lang.t('editor.establishedRequired'), {
        closable: true,
        keepAliveOnHover: true,
        duration: 3000,
      });
      return;
    }
    loadingRef.value.database = true;
    try {
      await connectionStore.fetchDatabases(selectedConnection as MongoDBConnection);
    } catch (err) {
      message.error(
        `status: ${(err as CustomError).status}, details: ${(err as CustomError).details}`,
        { closable: true, keepAliveOnHover: true, duration: 3000 },
      );
    }
    loadingRef.value.database = false;
  } else {
    let selectedConnection = ['ES_EDITOR', 'DYNAMO_EDITOR'].includes(props.type ?? '')
      ? activePanel.value.connection
      : connection.value;
    if (!selectedConnection) {
      message.error(lang.t('editor.establishedRequired'), {
        closable: true,
        keepAliveOnHover: true,
        duration: 3000,
      });
      return;
    }
    loadingRef.value.index = true;
    try {
      await fetchIndices(selectedConnection);
    } catch (err) {
      message.error(
        `status: ${(err as CustomError).status}, details: ${(err as CustomError).details}`,
        { closable: true, keepAliveOnHover: true, duration: 3000 },
      );
    }

    loadingRef.value.index = false;
  }
};

const handleUpdate = async (
  value: string,
  type: 'CONNECTION' | 'INDEX' | 'TABLE' | 'COLLECTION' | 'DATABASE',
) => {
  if (type === 'CONNECTION') {
    const con = connections.value.find(({ id }) => String(id) === value);
    if (!con) {
      return;
    }
    try {
      if (['ES_EDITOR', 'DYNAMO_EDITOR', 'MONGO_EDITOR'].includes(props.type ?? '')) {
        await selectConnection(con);
      } else {
        setConnection(con);
      }
    } catch (err) {
      const error = err as CustomError;
      message.error(`${error.details || 'Operation failed (status: ' + error.status + ')'}`, {
        closable: true,
        keepAliveOnHover: true,
        duration: 36000000,
      });
    }
  } else if (type === 'TABLE') {
    if (props.type === 'MANAGE') {
      setManageActiveTable(value);
    } else {
      setActiveTable(value);
    }
  } else if (type === 'COLLECTION') {
    setActiveTable(value);
  } else if (type === 'DATABASE') {
    const selectedConnection =
      props.type === 'MANAGE' ? connection.value : activePanel.value.connection;
    if (!selectedConnection || selectedConnection.type !== DatabaseType.MONGODB) {
      message.error(lang.t('editor.establishedRequired'), {
        closable: true,
        keepAliveOnHover: true,
        duration: 3000,
      });
      return;
    }
    const mongoConn: MongoDBConnection = {
      ...(selectedConnection as MongoDBConnection),
      activeDatabase: value,
    };
    if (props.type !== 'MANAGE') {
      const target = activePanel.value;
      if (!value) return;
      target.needsDatabaseSelection = false;
      target.connection = { ...mongoConn, collections: [] };
      target.activeTable = undefined;
      target.queryResult = undefined;
      target.queryError = undefined;
      return;
    }
    const saved = await connectionStore.saveConnection(mongoConn);
    if (!saved.success) {
      message.error(saved.message, { closable: true, keepAliveOnHover: true, duration: 3000 });
      return;
    }
    const savedConn =
      connections.value.find(c => String(c.id) === String(mongoConn.id)) ?? mongoConn;
    setConnection(savedConn);
  } else {
    const selectedConnection = ['ES_EDITOR', 'DYNAMO_EDITOR'].includes(props.type ?? '')
      ? activePanel.value.connection
      : connection.value;
    if (!selectedConnection) {
      message.error(lang.t('editor.establishedRequired'), {
        closable: true,
        keepAliveOnHover: true,
        duration: 3000,
      });
      return;
    }
    // Deselect when the clear button emits '' or the selected index is re-clicked
    if (
      isSearchConnection(selectedConnection) &&
      (value === '' || value === indexSelectValue.value)
    ) {
      await clearActiveIndex(selectedConnection);
    } else {
      await selectIndex(selectedConnection, value);
    }
  }
};

const handleDynamoRefresh = () => {
  emits('refresh-dynamo-manage');
};

const handleMongoRefresh = () => {
  emits('refresh-mongo-manage');
};

const handleIncludeChange = async (value: boolean) => {
  includeSystemIndicesRef.value = value;
  if (props.type === 'ES_EDITOR' && activePanel.value) {
    activePanel.value.includeSystemIndices = value;
    const conn = activePanel.value.connection;
    if (conn && isSearchConnection(conn)) {
      configureDynamicOptions({
        activeIndex: (conn as SearchConnection).activeIndex?.index,
        indices: (conn as SearchConnection).indices?.map(i => i.index) ?? [],
        includeSystemIndices: value,
      });
    }
  }
  if (props.type === 'MANAGE' && connection.value) {
    try {
      await refreshStates(value);
    } catch (err) {
      const e = err as CustomError;
      message.error(e.details || e.message || 'Refresh failed', {
        closable: true,
        keepAliveOnHover: true,
        duration: 3000,
      });
    }
  }
};

const handleEditorSwitch = async (
  value:
    | 'DYNAMO_EDITOR_UI'
    | 'DYNAMO_EDITOR_SQL'
    | 'DYNAMO_EDITOR_CREATE_ITEM'
    | 'ES_EDITOR_QUERY'
    | 'ES_EDITOR_BROWSE',
) => {
  showOptions.value = false;
  activePanel.value.editorType = value;

  if (value === 'ES_EDITOR_BROWSE' && !indexSelectValue.value) {
    message.warning(lang.t('editor.es.selectIndexFirst'), {
      closable: true,
      duration: 3000,
    });
  }
};
</script>

<style scoped>
.toolbar-options {
  display: contents;
}
.toolbar-options.options-hidden,
.toolbar-destination .run-button-container {
  display: none;
}
.tool-bar-container.toolbar-compact {
  padding-inline: 4px;
  gap: 4px;
  overflow: visible;
  min-width: 0;
  flex-shrink: 0;
}
.tool-bar-container.toolbar-touch {
  height: 52px;
}
.tool-bar-container.toolbar-touch button {
  min-height: 44px;
  min-width: 44px;
}
.tool-bar-container.toolbar-compact .target-summary {
  display: flex;
  gap: 7px;
  flex: 1;
  min-width: 0;
  justify-content: start;
  padding-inline: 8px;
}
.compact-mode {
  min-width: 0;
  max-width: 34%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.toolbar-destination .toolbar-options {
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: stretch;
  font-size: var(--font-size-body);
}
.toolbar-destination .toolbar-options :is(.index-select, .connection-select) {
  width: 100%;
  max-width: none;
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius);
  padding-inline: 10px;
}
.toolbar-destination
  .toolbar-options
  :is(.sample-btn, .switch-container, .button-group, .help-button-container, .search-mode) {
  margin: 0;
}
.toolbar-destination .toolbar-options :is(.button-group, .search-mode) {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.toolbar-destination .toolbar-options :is(.button-group, .search-mode) :deep(button) {
  flex: 1;
  border-radius: var(--radius);
  white-space: normal;
  height: auto;
}
.toolbar-destination .toolbar-options button {
  white-space: normal;
  min-height: 32px;
  max-width: 100%;
}
.toolbar-destination .toolbar-options .switch-container {
  min-height: 36px;
}
.toolbar-destination .toolbar-options .help-button-container {
  justify-content: flex-end;
}

.tool-bar-container {
  width: 100%;
  height: 36px;
  line-height: 36px;
  display: flex;
  align-items: center;
  margin: 0;
  padding: 0;
  justify-content: flex-start;
  border-right: 1px solid hsl(var(--border));
  border-bottom: 1px solid hsl(var(--border));
}

.sample-btn {
  margin-left: 10px;
}

.run-button-container {
  margin-left: auto;
  margin-right: 10px;
  display: flex;
  align-items: center;
}

.switch-container {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: 10px;
  cursor: pointer;
}

.switch-label {
  font-size: var(--font-size-dense);
  min-width: 50px;
}

.manage-container {
  margin-left: auto;
  margin-right: 10px;
}

:deep(.connection-select) {
  margin: 0;
  padding: 0 12px;
  height: 28px;
  width: 220px;
  min-width: 88px;
  flex-shrink: 1;
  border: none;
  border-right: 1px solid hsl(var(--border));
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  overflow: hidden;
}

:deep(.connection-select:focus-visible) {
  outline: 2px solid hsl(var(--foreground));
  outline-offset: -2px;
}

:deep(.index-select) {
  margin: 0;
  padding: 0 12px;
  height: 28px;
  width: 220px;
  min-width: 88px;
  flex-shrink: 1;
  border: none;
  border-right: 1px solid hsl(var(--border));
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  overflow: hidden;
}

:deep(.index-select:focus-visible) {
  outline: 2px solid hsl(var(--foreground));
  outline-offset: -2px;
}

.button-group {
  display: flex;
  gap: 0;
  margin-left: 10px;
}

.button-group-first {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.button-group-middle {
  border-radius: 0;
}

.button-group-last {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.mr-1 {
  margin-right: 4px;
}

.help-button-container {
  margin-right: 10px;
  display: flex;
  align-items: center;
}

.help-button-container.push-right {
  margin-left: auto;
}

.shortcut-hint {
  opacity: 0.6;
  margin-left: 6px;
}
</style>
