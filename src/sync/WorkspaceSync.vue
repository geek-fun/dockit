<script setup lang="ts">
import { computed, ref, watch, defineAsyncComponent } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { Cloud, RefreshCw } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DatabaseType,
  isSearchConnection,
  useConnectionStore,
  useTabStore,
  useUserStore,
} from '@/store';
import { accountPage } from '@/mobile/account';
import { recoveryCode } from './crypto';
import type { Entry } from './engine';
import { portableSafety, type WorkspaceRecord } from './records';
import RecoveryControls from './RecoveryControls.vue';
import { useHistoryStore } from '@/store';
import { useSyncSession } from './session';

const EsConnectDialog = defineAsyncComponent(
  () => import('@/views/connect/components/es-connect-dialog.vue'),
);
const MongoDialog = defineAsyncComponent(
  () => import('@/views/connect/components/mongodb-connect-dialog.vue'),
);
const DynamoDialog = defineAsyncComponent(
  () => import('@/views/connect/components/dynamodb-connect-dialog.vue'),
);
const mongo = ref<InstanceType<typeof MongoDialog>>();
const dynamo = ref<InstanceType<typeof DynamoDialog>>();
const form = ref<InstanceType<typeof EsConnectDialog>>();
const { t } = useI18n();
const label = (key: string) => t(`workspaceSync.${key}`);
const router = useRouter();
const account = useUserStore();
const connections = useConnectionStore();
const tabs = useTabStore();
const sync = useSyncSession();
const expanded = ref(false);
const code = ref('');
const generated = ref('');
const selected = ref('');
const draft = ref<WorkspaceRecord>();
const source = ref<Entry>();
const reference = ref<string>();
const resolve = ref<Entry>();
const history = ref<{ id: string; entries: Entry[]; next: number }>();
const confirm = ref<{ label: string; apply: () => void }>();
const historyStore = useHistoryStore();
const includeHistory = ref(false);
const selectedHistory = ref('');
const options = computed(() => connections.connections);
const savedConnections = computed(
  () => sync.view?.entries.filter(e => e.item?.kind === 'connection') ?? [],
);
const savedName = (id: string) =>
  savedConnections.value.find(e => e.id === id)?.item?.name ?? label('dependency');
const chooseHistory = () => {
  const h = historyStore.entries.find(r => r.id === selectedHistory.value);
  if (!includeHistory.value || !h) return;
  importRecord(
    {
      kind: 'history',
      index: h.index ?? '',
      name: h.method + ' ' + h.path,
      text: [h.method + ' ' + h.path, h.qdsl].filter(Boolean).join('\n'),
    },
    'history/' + h.id,
  );
};
const connection = computed(() => options.value.find(c => String(c.id) === selected.value));
const canQuery = computed(
  () =>
    tabs.activePanel.content?.trim() &&
    (!tabs.activeConnection || isSearchConnection(tabs.activeConnection)),
);
const error = computed(() => {
  const labels: Record<string, string> = {
    '4002': 'auth',
    '5042': 'auth',
    '5201': 'auth',
    '5104': 'paid',
    '5200': 'unavailable',
    '5205': 'unavailable',
    '5204': 'full',
    storage: 'full',
    key: 'wrong',
    invalid: 'invalid',
    unknown: 'unknown',
    unsafe: 'invalid',
    large: 'invalid',
    pending: 'pending',
    dependency: 'dependency',
    '5206': 'changed',
    different: 'changed',
    changed: 'changed',
    '5202': 'changed',
  };
  if (sync.error === 'locked' || sync.error === 'account_storage')
    return t('mobileAccount.storage');
  if (sync.error === '4290') return t('mobileAccount.slow');
  return sync.error ? label(labels[sync.error] ?? 'offline') : '';
});
function reset() {
  draft.value = undefined;
  source.value = undefined;
  reference.value = undefined;
  resolve.value = undefined;
  confirm.value = undefined;
  history.value = undefined;
  code.value = '';
  generated.value = '';
}
watch(
  () => sync.generation,
  () => {
    reset();
    expanded.value = false;
    selected.value = '';
    includeHistory.value = false;
    selectedHistory.value = '';
  },
  { flush: 'sync' },
);
async function toggle() {
  expanded.value = !expanded.value;
  reset();
  if (expanded.value) {
    if (!connections.connections.length) void connections.fetchConnections();
    if (!sync.view) await sync.inspect();
  }
}
function begin() {
  try {
    generated.value = recoveryCode();
  } catch {
    sync.error = '5200';
  }
}
async function unlock() {
  const create = !!generated.value;
  const input = (generated.value || code.value).trim();
  if (!input) return;
  await sync.unlock(input, create);
  if (sync.view) reset();
}
function importRecord(record: WorkspaceRecord, local?: string) {
  reset();
  void sync.run(async client => {
    const version = sync.generation;
    const prior = local ? await client.linked(local) : undefined;
    if (version !== sync.generation) return;
    if (prior?.item && prior.item.kind !== record.kind) throw Error('changed');
    source.value = prior;
    reference.value = local;
    if (record.kind === 'connection' && prior?.item?.kind === 'connection')
      record.group = prior.item.group;
    if (record.kind !== 'connection') {
      const con =
        record.kind === 'history'
          ? undefined
          : record.kind === 'favorite'
            ? connection.value
            : tabs.activeConnection;
      const link =
        con?.id !== undefined ? await client.linked('connection/' + con.id, true) : undefined;
      if (version !== sync.generation) return;
      if (link?.item?.kind === 'connection') record.connectionId = link.id;
      else if (prior?.item && prior.item.kind !== 'connection')
        record.connectionId = prior.item.connectionId;
    }
    draft.value = record;
  });
}
function preview() {
  const c = connection.value;
  if (!c) return;
  const refId = c.id !== undefined ? 'connection/' + c.id : undefined;
  const base = { ...portableSafety(c), name: c.name, group: '', kind: 'connection' } as const;
  if (c.type === DatabaseType.MONGODB) {
    if (c.auth.kind === 'uri') {
      sync.error = 'unsafe';
      return;
    }
    return importRecord(
      {
        ...base,
        engine: 'MongoDB',
        host: c.host,
        port: c.port,
        auth: c.auth.kind,
        tls: c.tls ?? false,
        database: c.database ?? '',
      },
      refId,
    );
  }
  if (c.type === DatabaseType.DYNAMODB) {
    if (
      c.endpointUrl &&
      !/^https?:\/\/(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])(:[0-9]{1,5})?\/?$/i.test(c.endpointUrl)
    ) {
      sync.error = 'unsafe';
      return;
    }
    try {
      const url = c.endpointUrl ? new URL(c.endpointUrl) : undefined;
      return importRecord(
        {
          ...base,
          engine: 'DynamoDB',
          host: url ? url.protocol + '//' + url.hostname : '',
          port: Number(url?.port || (url?.protocol === 'http:' ? 80 : 443)),
          region: c.region,
          auth: c.auth.kind,
        },
        refId,
      );
    } catch {
      sync.error = 'unsafe';
      return;
    }
  }
  if (c.authType === 'aws') {
    if (c.type !== DatabaseType.OPENSEARCH || !c.auth || !c.region || !c.awsService) {
      sync.error = 'unsafe';
      return;
    }
    return importRecord(
      {
        ...base,
        engine: 'OpenSearch',
        host: c.host,
        port: Number(c.port),
        auth: 'aws',
        method: c.auth.kind,
        region: c.region,
        awsService: c.awsService,
      },
      refId,
    );
  }
  importRecord(
    {
      ...base,
      engine:
        c.type === DatabaseType.EASYSEARCH
          ? 'Easysearch'
          : c.type === DatabaseType.OPENSEARCH
            ? 'OpenSearch'
            : 'Elasticsearch',
      host: c.host,
      port: Number(c.port),
      auth: c.authType ?? 'basic',
    },
    refId,
  );
}
function favorite() {
  const c = connection.value;
  if (!isSearchConnection(c)) return;
  const index = c.activeIndex?.index ?? '';
  importRecord(
    { kind: 'favorite', name: index, index, text: 'GET /' + index + '/_search' },
    index ? 'index/' + c.id + '/' + index : undefined,
  );
}
function query(kind: 'query' | 'filter' | 'snippet' = 'query') {
  const panel = tabs.activePanel;
  importRecord(
    {
      kind,
      name: panel.name.split(/[\\/]/).pop() ?? '',
      text: panel.content ?? '',
      index: isSearchConnection(panel.connection)
        ? (panel.connection.activeIndex?.index ?? '')
        : '',
    },
    panel.file && kind === 'query' ? 'file/' + panel.file : undefined,
  );
}
function edit(row: Entry, copy = false, conflict = false) {
  if (!row.item) return;
  reset();
  source.value = copy ? undefined : row;
  resolve.value = conflict ? row : undefined;
  draft.value = { ...row.item };
}
function save() {
  const value = draft.value;
  if (value)
    void sync.change(async client => {
      if (value.kind === 'favorite') value.text = 'GET /' + value.index + '/_search';
      await client.save(value, source.value, resolve.value, reference.value);
      reset();
    });
}
function versions(id: string, before = 0) {
  void sync.run(async client => {
    const version = sync.generation;
    const page = await client.history(id, before);
    if (sync.generation !== version) return;
    const earlier = before && history.value?.id === id ? history.value.entries : [];
    history.value = { id, ...page, entries: [...earlier, ...page.entries] };
  });
}
function openLocal(row: Entry) {
  const item = row.item;
  if (item?.kind === 'connection') {
    if (item.engine === 'MongoDB')
      return mongo.value?.showMedal({
        type: DatabaseType.MONGODB,
        ...portableSafety(item),
        name: item.name,
        host: item.host,
        port: item.port,
        tls: item.tls,
        database: item.database,
        auth:
          item.auth === 'none' ? { kind: 'none' } : { kind: 'scram', username: '', password: '' },
      });
    if (item.engine === 'DynamoDB')
      return dynamo.value?.showMedal({
        type: DatabaseType.DYNAMODB,
        ...portableSafety(item),
        name: item.name,
        region: item.region,
        endpointUrl: item.host ? item.host + ':' + item.port : undefined,
        auth: { kind: item.auth },
      });
    form.value?.showMedal({
      type:
        item.engine === 'Easysearch'
          ? DatabaseType.EASYSEARCH
          : item.engine === 'OpenSearch'
            ? DatabaseType.OPENSEARCH
            : DatabaseType.ELASTICSEARCH,
      ...portableSafety(item),
      name: item.name,
      host: item.host,
      port: item.port,
      authType: item.auth,
      ...(item.auth === 'aws'
        ? { auth: { kind: item.method }, region: item.region, awsService: item.awsService }
        : {}),
      username: '',
      password: '',
      apiKey: '',
      queryParameters: '',
      sslCertVerification: true,
      indices: [],
      activeIndex: undefined,
      version: '',
      clusterName: '',
      clusterUuid: '',
    });
  } else if (item && isSearchConnection(connection.value)) {
    openText(item.text);
  }
}
function openText(text: string) {
  if (!isSearchConnection(connection.value)) return;
  accountPage.value = null;
  void tabs
    .establishPanel(connection.value, text, account.userId)
    .then(() => router.push('/connect'));
}
function ask(title: string, apply: () => void) {
  confirm.value = { label: title, apply };
}
function accept() {
  const action = confirm.value;
  confirm.value = undefined;
  action?.apply();
}
</script>
<template>
  <section class="workspace-sync grid min-w-0 gap-3 border-t border-border pt-3 text-sm">
    <div class="flex flex-wrap items-center gap-2">
      <Button variant="outline" :aria-expanded="expanded" @click="toggle">
        <Cloud class="h-4 w-4 mr-2" />
        {{ label('title') }}
      </Button>
      <span v-if="sync.view" class="text-xs text-muted-foreground">
        {{ label('pending') }} {{ sync.view.pending }} · {{ label('conflict') }}
        {{ sync.view.conflicts.length }}
      </span>
      <RefreshCw
        v-if="sync.busy"
        class="animate-spin h-4 w-4"
        role="status"
        :aria-label="label('refresh')"
      />
    </div>
    <p v-if="error" role="alert" class="text-destructive text-xs">{{ error }}</p>
    <fieldset v-if="expanded" :disabled="sync.busy" class="min-w-0 grid gap-3">
      <p class="text-muted-foreground break-words">
        {{ account.email || account.username }} · {{ label('intro') }}
      </p>
      <details v-if="!sync.view && !sync.copy" class="text-xs text-muted-foreground">
        <summary class="cursor-pointer py-1">{{ label('backups') }} · {{ label('keys') }}</summary>
        <div class="grid gap-1 break-words py-1">
          <p>{{ label('paid') }} · DocKit (macOS, Windows, Linux, iOS, Android)</p>
          <p>{{ label('review') }}</p>
          <p>{{ label('historyNote') }}</p>
          <p>{{ label('keyNote') }}</p>
          <p>{{ label('deviceNote') }}</p>
          <p>{{ label('backupNote') }}</p>
          <p>{{ label('title') }} → {{ label('lock') }} / {{ label('clear') }}</p>
        </div>
      </details>
      <RecoveryControls />
      <template v-if="!sync.view">
        <template v-if="sync.copy || sync.status?.space">
          <label class="grid gap-1">
            {{ label('key') }}
            <Input
              v-model="code"
              type="password"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              @keydown.enter.prevent="unlock"
            />
          </label>
          <Button :disabled="!code.trim()" @click="unlock">{{ label('unlock') }}</Button>
        </template>
        <template v-else-if="generated">
          <label class="grid gap-1">
            {{ label('key') }}
            <textarea
              :value="generated"
              readonly
              spellcheck="false"
              class="border rounded-md bg-background p-2 select-text break-all font-mono"
            />
          </label>
          <p>{{ label('warning') }}</p>
          <Button class="h-auto min-h-9 whitespace-normal" @click="unlock">
            {{ label('enable') }}
          </Button>
          <Button variant="outline" @click="reset">{{ t('common.cancel') }}</Button>
        </template>
        <template v-else-if="sync.status">
          <p v-if="!sync.status.cloudExpiresAt">{{ label('paid') }}</p>
          <p v-else-if="sync.status.readOnly">{{ label('unavailable') }}</p>
          <Button v-else @click="begin">{{ label('start') }}</Button>
        </template>
        <Button v-if="!sync.status || sync.error" variant="outline" @click="sync.inspect">
          {{ t('dialogOps.retry') }}
        </Button>
      </template>
      <template v-else>
        <div class="flex flex-wrap gap-2 items-center">
          <span class="text-muted-foreground text-xs">
            {{ label('last') }} ·
            {{ sync.view.lastSync ? new Date(sync.view.lastSync).toLocaleString() : '—' }}
          </span>
          <Button size="sm" variant="outline" @click="sync.sync">{{ label('refresh') }}</Button>
          <Button size="sm" variant="outline" @click="sync.lock">{{ label('lock') }}</Button>
        </div>
        <p class="text-xs text-muted-foreground">{{ label('review') }}</p>
        <select
          v-model="selected"
          class="rounded-md bg-background border border-input w-full min-w-0 p-2"
          :aria-label="label('choose')"
        >
          <option value="">{{ label('choose') }}</option>
          <option v-for="c in options" :key="c.id" :value="String(c.id)">
            {{ c.name }} · {{ c.type }}
          </option>
        </select>
        <div v-if="!draft" class="flex flex-wrap gap-2">
          <Button variant="outline" :disabled="!connection" @click="preview">
            {{ label('import') }}
          </Button>
          <Button variant="outline" :disabled="!canQuery" @click="query()">
            {{ label('query') }}
          </Button>
          <Button variant="outline" :disabled="!isSearchConnection(connection)" @click="favorite">
            {{ label('favorite') }}
          </Button>
          <Button
            v-for="k in ['filter', 'snippet'] as const"
            :key="k"
            variant="outline"
            :disabled="!canQuery"
            @click="query(k)"
          >
            {{ label(k) }}
          </Button>
          <label class="flex items-center gap-2 text-xs">
            <input
              v-model="includeHistory"
              type="checkbox"
              @change="includeHistory && historyStore.fetchHistory()"
            />
            {{ label('historyNote') }}
          </label>
          <template v-if="includeHistory">
            <select
              v-model="selectedHistory"
              class="min-w-0 w-full p-2 bg-background rounded-md border"
              :aria-label="label('historyNote')"
            >
              <option value="" disabled>{{ label('historyNote') }}</option>
              <option
                v-for="h in historyStore.entries.filter(
                  h =>
                    !h.databaseType ||
                    [
                      DatabaseType.ELASTICSEARCH,
                      DatabaseType.OPENSEARCH,
                      DatabaseType.EASYSEARCH,
                    ].includes(h.databaseType),
                )"
                :key="h.id"
                :value="h.id"
              >
                {{ h.method }} {{ h.path }}
              </option>
            </select>
            <Button variant="outline" :disabled="!selectedHistory" @click="chooseHistory">
              {{ label('query') }}
            </Button>
          </template>
          <Button
            v-if="sync.view.entries.some(e => e.item?.kind === 'history')"
            variant="ghost"
            @click="ask(label('purge'), sync.purgeHistory)"
          >
            {{ label('purge') }}
          </Button>
        </div>
        <div v-else class="p-3 rounded-md border border-border grid gap-2 min-w-0">
          <details v-if="source && reference" class="min-w-0">
            <summary class="break-all cursor-pointer">
              {{ t('dialogOps.edit') }} · {{ source.item?.name }}
            </summary>
            <pre class="whitespace-pre-wrap break-all text-xs">{{
              JSON.stringify(source.item, null, 2)
            }}</pre>
          </details>
          <label>
            {{ t('connection.name') }}
            <Input v-model="draft.name" />
          </label>
          <template v-if="draft.kind === 'connection'">
            <span>{{ draft.engine }} · {{ draft.auth === 'aws' ? draft.method : draft.auth }}</span>
            <label>
              {{ label('group') }}
              <Input v-model="draft.group" />
            </label>
            <span v-if="draft.engine === 'DynamoDB' || draft.auth === 'aws'">
              {{ draft.region }}
            </span>
            <label>
              {{ t('connection.host') }}
              <Input v-model="draft.host" autocapitalize="none" spellcheck="false" />
            </label>
            <label>
              {{ t('connection.port') }}
              <Input v-model.number="draft.port" type="number" min="1" max="65535" />
            </label>
          </template>
          <template v-else>
            <label>
              {{ t('history.index') }}
              <Input v-model="draft.index" />
            </label>
            <label>
              {{ label('choose') }}
              <select
                v-model="draft.connectionId"
                class="bg-background p-2 w-full border rounded-md"
              >
                <option :value="undefined">—</option>
                <option v-for="c in savedConnections" :key="c.id" :value="c.id">
                  {{ c.item?.name }}
                </option>
              </select>
            </label>
            <textarea
              v-if="draft.kind !== 'favorite'"
              v-model="draft.text"
              aria-label="DSL"
              rows="7"
              class="w-full bg-background border rounded-md p-2 font-mono"
              autocapitalize="none"
              spellcheck="false"
            />
            <Button
              v-if="source && canQuery"
              variant="outline"
              @click="draft.text = tabs.activePanel.content ?? ''"
            >
              {{ label('query') }}
            </Button>
          </template>
          <div class="flex flex-wrap gap-2">
            <Button
              v-if="reference && source"
              variant="outline"
              @click="
                source = undefined;
                reference = undefined;
              "
            >
              {{ label('copy') }}
            </Button>
            <Button @click="save">{{ t('dialogOps.save') }}</Button>
            <Button variant="outline" @click="reset">{{ t('common.cancel') }}</Button>
          </div>
        </div>
        <template v-if="!draft">
          <div
            v-for="localEdit in sync.view.edits"
            :key="localEdit.id"
            class="grid min-w-0 gap-2 border-t pt-2"
          >
            <strong>{{ label('localDraft') }}</strong>
            <p class="break-all text-xs">{{ localEdit.text.slice(0, 80) }}</p>
            <div class="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                :disabled="!isSearchConnection(connection)"
                @click="openText(localEdit.text)"
              >
                {{ label('open') }}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                @click="ask(label('discard'), () => sync.dropEdit(localEdit.id))"
              >
                {{ label('discard') }}
              </Button>
            </div>
          </div>
          <div
            v-for="r in sync.view.conflicts"
            :key="r.operation"
            class="flex flex-wrap items-center gap-2 border border-border p-2"
          >
            <strong>{{ label('conflict') }} · {{ r.item?.name ?? label('removed') }}</strong>
            <Button v-if="r.item" variant="outline" @click="edit(r, true, true)">
              {{ label('copy') }}
            </Button>
            <Button
              variant="ghost"
              @click="ask(label('discard'), () => sync.change(client => client.discard(r)))"
            >
              {{ label('discard') }}
            </Button>
          </div>
          <div
            v-for="row in sync.view.entries"
            :key="row.id"
            class="grid gap-2 border-t border-border pt-2 min-w-0"
          >
            <strong class="break-all">
              {{ row.item?.name ?? (row.deleted ? label('removed') : label('unknown')) }}
              <small v-if="!row.item" class="text-muted-foreground">
                {{ row.id.slice(0, 8) }} · {{ row.time && new Date(row.time).toLocaleString() }}
              </small>
            </strong>
            <small v-if="row.item?.kind === 'connection'" class="text-muted-foreground break-all">
              <span v-if="row.item.group">{{ row.item.group }} ·</span>
              {{ row.item.engine }} · {{ row.item.host }}:{{ row.item.port }}
            </small>
            <small
              v-if="row.item && row.item.kind !== 'connection'"
              class="text-muted-foreground break-all"
            >
              {{ row.item.kind === 'query' ? 'DSL' : label(row.item.kind) }} ·
              {{ row.item.connectionId ? savedName(row.item.connectionId) : '' }} ·
              {{ row.item.index }} · {{ row.item.text.slice(0, 80) }}
            </small>
            <div class="flex flex-wrap gap-2">
              <template v-if="row.item">
                <Button variant="outline" size="sm" :disabled="row.pending" @click="edit(row)">
                  {{ t('dialogOps.edit') }}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  :disabled="
                    row.item.kind !== 'connection'
                      ? !isSearchConnection(connection)
                      : row.item.engine === 'MongoDB'
                        ? !mongo
                        : row.item.engine === 'DynamoDB'
                          ? !dynamo
                          : !form
                  "
                  @click="openLocal(row)"
                >
                  {{ label(row.item.kind === 'connection' ? 'local' : 'open') }}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  :disabled="row.pending"
                  @click="
                    ask(t('common.delete') + ' · ' + row.item?.name, () =>
                      sync.change(client => client.save(null, row)),
                    )
                  "
                >
                  {{ t('common.delete') }}
                </Button>
              </template>
              <Button
                v-if="row.version"
                variant="ghost"
                size="sm"
                @click="history?.id === row.id ? (history = undefined) : versions(row.id)"
              >
                {{ label('history') }}
              </Button>
            </div>
            <div v-if="history?.id === row.id" class="grid gap-1">
              <div
                v-for="r in history.entries"
                :key="r.version"
                class="flex flex-wrap items-center gap-2"
              >
                <small>
                  {{ new Date(r.time).toLocaleString() }} · {{ r.item?.name ?? label('removed') }}
                </small>
                <Button v-if="r.item" variant="outline" size="sm" @click="edit(r, true)">
                  {{ label('copy') }}
                </Button>
              </div>
              <Button v-if="history.next" variant="ghost" @click="versions(row.id, history.next)">
                {{ label('more') }}
              </Button>
            </div>
          </div>
        </template>
        <MongoDialog
          v-if="
            sync.view.entries.some(
              e => e.item?.kind === 'connection' && e.item.engine === 'MongoDB',
            )
          "
          ref="mongo"
        />
        <DynamoDialog
          v-if="
            sync.view.entries.some(
              e => e.item?.kind === 'connection' && e.item.engine === 'DynamoDB',
            )
          "
          ref="dynamo"
        />
        <EsConnectDialog
          v-if="sync.view.entries.some(e => e.item?.kind === 'connection')"
          ref="form"
        />
      </template>
      <div v-if="confirm" role="alert" class="grid gap-2 rounded-md border p-3">
        <strong class="break-all">{{ confirm.label }}</strong>
        <div class="flex gap-2">
          <Button variant="destructive" @click="accept">{{ t('common.confirm') }}</Button>
          <Button variant="outline" @click="confirm = undefined">{{ t('common.cancel') }}</Button>
        </div>
      </div>
      <div v-else class="flex flex-wrap gap-2">
        <Button
          v-if="sync.copy"
          size="sm"
          variant="ghost"
          @click="ask(label('forget'), sync.prepareClear(false))"
        >
          {{ label('forget') }}
        </Button>
        <Button
          v-if="sync.view"
          variant="ghost"
          size="sm"
          class="text-destructive"
          :disabled="
            !!sync.view.pending || !!sync.view.conflicts.length || !!sync.view.edits.length
          "
          @click="ask(label('clear'), sync.prepareClear(true))"
        >
          {{ label('clear') }}
        </Button>
      </div>
    </fieldset>
  </section>
</template>

<style scoped>
.workspace-sync :deep(button) {
  max-width: 100%;
  height: auto;
  min-height: 2rem;
  white-space: normal;
  overflow-wrap: anywhere;
}
@media (pointer: coarse) {
  .workspace-sync :deep(button),
  .workspace-sync :deep(input),
  .workspace-sync select {
    min-height: 44px;
  }
}
</style>
