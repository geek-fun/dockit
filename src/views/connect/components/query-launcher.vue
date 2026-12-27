<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { Plus, LoaderCircle } from '@lucide/vue';
import { useI18n } from 'vue-i18n';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { connectionLabel } from '@/common/workspace';
import { getDbIcon } from '@/components/workspace';
import {
  DatabaseType,
  type Connection,
  type WorkspacePanel,
  useEntitlementStore,
  useConnectionStore,
  useTabStore,
  isSearchConnection,
} from '@/store';
import { useMessageService } from '@/composables';
import EsConnectDialog from './es-connect-dialog.vue';
import DynamodbConnectDialog from './dynamodb-connect-dialog.vue';
import MongodbConnectDialog from './mongodb-connect-dialog.vue';

const { t } = useI18n();
const tabs = useTabStore();
const saved = useConnectionStore();
const entitlement = useEntitlementStore();
const toast = useMessageService();
const pending = defineModel<boolean>('pending', { default: false });
const open = ref(false);
const create = ref(false);
const filter = ref('');
const error = ref('');
const selected = ref<Connection['id']>();
const databases = [
  DatabaseType.ELASTICSEARCH,
  DatabaseType.OPENSEARCH,
  DatabaseType.EASYSEARCH,
  DatabaseType.DYNAMODB,
  DatabaseType.MONGODB,
];
const choices = computed(() =>
  saved.connections.map(item => ({ item, label: connectionLabel(item, saved.connections) })),
);
const matches = computed(() => {
  const query = filter.value.trim().toLowerCase();
  return choices.value.filter(({ item, label }) =>
    (label + ' ' + item.type).toLowerCase().includes(query),
  );
});
const form = ref<DatabaseType>();
const es = ref<InstanceType<typeof EsConnectDialog>>();
const dynamo = ref<InstanceType<typeof DynamodbConnectDialog>>();
const mongo = ref<InstanceType<typeof MongodbConnectDialog>>();
let request = 0;
const cancel = () => {
  request++;
  pending.value = false;
  open.value = false;
};
onBeforeUnmount(cancel);
watch(() => tabs.activePanel.id, cancel);
const connect = async (connection: Connection, source?: WorkspacePanel) => {
  if (pending.value) return;
  const token = ++request;
  pending.value = true;
  selected.value = connection.id;
  error.value = '';
  try {
    const live = () =>
      saved.connections.find(c => c.id === connection.id && c.revision === connection.revision);
    if (!live()) throw new Error(t('connection.notFound'));
    const previousTable = source?.activeTable;
    const previousDatabase =
      connection.type === DatabaseType.MONGODB ? connection.activeDatabase : undefined;
    const previousIndex = isSearchConnection(connection)
      ? connection.activeIndex?.index
      : undefined;
    if (
      'sshTunnel' in connection &&
      connection.sshTunnel?.enabled &&
      !entitlement.isLocalUltimate
    ) {
      toast.warning(t('connection.ssh.tunnelSkipped'));
    }
    const target = await saved.freshConnection(connection);
    if (token !== request) return;
    if (isSearchConnection(target) && source && previousIndex) {
      await saved.fetchIndices(target);
      const previous = live();
      if (previous && isSearchConnection(previous)) target.indices = previous.indices;
    }
    if (token !== request) return;
    if (
      source &&
      target.type === DatabaseType.MONGODB &&
      (target.activeDatabase || target.database)
    ) {
      target.databases = await saved.fetchDatabases(target);
    }
    if (token !== request) return;
    const current = source?.connection;
    if (
      !live() ||
      (source &&
        (source !== tabs.activePanel ||
          source.activeTable !== previousTable ||
          current?.id !== connection.id ||
          (current &&
            isSearchConnection(current) &&
            current.activeIndex?.index !== previousIndex) ||
          (current?.type === DatabaseType.MONGODB &&
            connection.type === DatabaseType.MONGODB &&
            current.activeDatabase !== previousDatabase)))
    )
      throw new Error(t('workspace.changed'));
    const missing = tabs.newQuery(target, source);
    if (missing) toast.warning(t('workspace.targetGone'));
    open.value = false;
  } catch (e) {
    if (token !== request) return;
    error.value = (e as { details?: string }).details || String(e);
    create.value = false;
    open.value = true;
  } finally {
    if (token === request) pending.value = false;
  }
};
const start = () => {
  if (pending.value) return;
  filter.value = '';
  error.value = '';
  const source = tabs.activePanel;
  if (source.id && source.connection) void connect(source.connection, source);
  else {
    create.value = !saved.connections.length;
    open.value = true;
  }
};
const showForm = async (type: DatabaseType) => {
  open.value = false;
  form.value = type;
  await nextTick();
  if (type === DatabaseType.MONGODB) mongo.value?.showMedal(null);
  else if (type === DatabaseType.DYNAMODB) dynamo.value?.showMedal(null);
  else es.value?.showMedal(null, type);
};
const useSaved = (id: string | number) => {
  const connection = saved.connections.find(c => c.id === id);
  if (connection) void connect(connection);
};
defineExpose({ start });
</script>
<template>
  <Dialog
    :open="open"
    @update:open="
      value => {
        if (!value) cancel();
      }
    "
  >
    <DialogContent surface="sheet" class="sm:max-w-[400px]">
      <DialogHeader>
        <DialogTitle>{{ t(create ? 'connection.new' : 'workspace.pick') }}</DialogTitle>
      </DialogHeader>
      <p v-if="error" role="alert" class="text-sm text-destructive break-words">{{ error }}</p>
      <template v-if="create">
        <Button
          v-for="db in databases"
          :key="db"
          variant="ghost"
          class="justify-start gap-3"
          @click="showForm(db)"
        >
          <component :is="getDbIcon(db)" class="size-4" />
          {{
            ['Elasticsearch', 'OpenSearch', 'EasySearch', 'DynamoDB', 'MongoDB'][
              databases.indexOf(db)
            ]
          }}
        </Button>
      </template>
      <template v-else>
        <SearchInput v-model="filter" :placeholder="t('connection.filterPlaceholder')" />
        <div class="max-h-[42vh] overflow-auto">
          <Button
            v-for="{ item, label } in matches"
            :key="item.id"
            variant="ghost"
            class="w-full justify-start gap-3 h-auto py-2"
            :disabled="pending"
            @click="connect(item)"
          >
            <component :is="getDbIcon(item.type)" class="size-4 shrink-0" />
            <span class="flex-1 whitespace-normal text-left break-all">{{ label }}</span>
            <LoaderCircle
              v-if="pending && item.id === selected"
              class="size-4 motion-safe:animate-spin"
            />
            <span v-else class="text-xs text-muted-foreground">{{ item.type }}</span>
          </Button>
          <p v-if="!matches.length" class="text-sm text-muted-foreground p-3">
            {{ t('connection.noMatchingConnections') }}
          </p>
        </div>
        <Button variant="outline" :disabled="pending" @click="create = true">
          <Plus class="size-4 mr-2" />
          {{ t('connection.new') }}
        </Button>
      </template>
    </DialogContent>
  </Dialog>
  <MongodbConnectDialog
    v-if="form === DatabaseType.MONGODB"
    ref="mongo"
    use-after-save
    @saved="useSaved"
  />
  <DynamodbConnectDialog
    v-else-if="form === DatabaseType.DYNAMODB"
    ref="dynamo"
    use-after-save
    @saved="useSaved"
  />
  <EsConnectDialog v-else-if="form" ref="es" use-after-save @saved="useSaved" />
</template>
