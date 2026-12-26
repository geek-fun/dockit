<template>
  <div class="manage-container">
    <PaidGate feature="cluster_manage" class="h-full w-full">
      <div class="flex h-full w-full flex-col">
        <tool-bar
          type="MANAGE"
          @refresh-dynamo-manage="handleDynamoRefresh"
          @create-dynamo-table="handleCreateDynamoTable"
          @refresh-mongo-manage="handleMongoRefresh"
          @create-mongo-database="handleCreateMongoDatabase"
        />
        <template v-if="connection && isSearchConnection(connection)">
          <SearchScope
            v-if="
              connection.authType === 'aws' &&
              (connection.awsService === 'aoss' || connection.targetIndex)
            "
            :connection="connection"
            class="state-container"
          />
          <cluster-state v-else class="state-container" :cluster="cluster" />
        </template>
        <template v-else-if="connection?.type === DatabaseType.DYNAMODB">
          <dynamo-table-manage ref="dynamoTableManageRef" class="state-container" />
        </template>
        <div v-else-if="connection?.type === DatabaseType.MONGODB" class="mongo-overview">
          <mongo-cluster-state ref="mongoClusterStateRef" class="cluster-container" />
          <mongo-collection-manage ref="mongoCollectionManageRef" class="state-container" />
        </div>
        <div v-else class="empty-state">
          <Empty :description="$t('manage.emptyNoConnection')" />
        </div>
      </div>
    </PaidGate>
  </div>
</template>

<script setup lang="ts">
import SearchScope from './components/search-scope.vue';
import ToolBar from '../../components/tool-bar.vue';
import ClusterState from './components/cluster-state.vue';
import DynamoTableManage from './components/dynamo-table-manage.vue';
import MongoCollectionManage from './components/mongo-collection-manage.vue';
import MongoClusterState from './components/mongo-cluster-state.vue';
import {
  useClusterManageStore,
  DatabaseType,
  useTabStore,
  useEntitlementStore,
  isSearchConnection,
} from '../../store';
import { storeToRefs } from 'pinia';
import { useLang } from '../../lang';
import { CustomError } from '../../common';
import { useMessageService } from '@/composables';
import { Empty } from '@/components/ui/empty';
import { PaidGate } from '@/components/upgrade';

const message = useMessageService();
const lang = useLang();

const dynamoTableManageRef = ref<{
  handleRefresh: () => Promise<void>;
  showCreateTable: () => void;
}>();

const mongoCollectionManageRef = ref<{
  handleRefresh: () => Promise<void>;
  showCreateDatabase: () => void;
}>();

const mongoClusterStateRef = ref<{
  fetchClusterStatus: () => Promise<void>;
}>();

const tabStore = useTabStore();
const { activeConnection } = storeToRefs(tabStore);

const clusterManageStore = useClusterManageStore();
const { setConnection, refreshStates } = clusterManageStore;
const { cluster, connection } = storeToRefs(clusterManageStore);

const refreshData = async () => {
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
};

const entitlementStore = useEntitlementStore();

// The PaidGate only withholds this page's slot content — parent-level watchers
// still run while gated, so every side effect below must be entitlement-gated
// to avoid stray requests (and a stray toast) behind the upgrade wall.
const initManagePage = async () => {
  const selectedConnection = connection.value ?? activeConnection.value;
  if (!selectedConnection) {
    message.warning(lang.t('editor.establishedRequired'), {
      closable: true,
      keepAliveOnHover: true,
      duration: 3000,
    });
    return;
  }

  setConnection(selectedConnection);
  if (activeConnection.value && isSearchConnection(activeConnection.value)) {
    await refreshData();
  }
};

watch(connection, async () => {
  if (!entitlementStore.isLocalUltimate) return;
  await refreshData();
});

watch(
  () => entitlementStore.isLocalUltimate,
  ultimate => {
    if (ultimate) {
      void initManagePage();
    }
  },
  { immediate: true },
);

const handleDynamoRefresh = () => {
  dynamoTableManageRef.value?.handleRefresh();
};

const handleCreateDynamoTable = () => {
  dynamoTableManageRef.value?.showCreateTable();
};

const handleMongoRefresh = () => {
  mongoClusterStateRef.value?.fetchClusterStatus();
  mongoCollectionManageRef.value?.handleRefresh();
};

const handleCreateMongoDatabase = () => {
  mongoCollectionManageRef.value?.showCreateDatabase();
};
</script>

<style scoped>
.manage-container {
  container-type: inline-size;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.state-container {
  flex: 1;
  height: 0;
}

.empty-state {
  flex: 1;
  height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mongo-overview {
  display: contents;
}
@container (max-width:744px) {
  .mongo-overview {
    display: block;
    min-height: 0;
    flex: 1;
    overflow: auto;
  }
  .mongo-overview .state-container {
    height: auto;
    overflow: visible;
  }
  .state-container {
    min-width: 0;
  }
  .state-container :deep(.section-header),
  .state-container :deep(.toolbar-actions),
  .state-container :deep(.section-actions),
  .state-container :deep(.chart-header) {
    flex-wrap: wrap;
    gap: 8px;
  }
  .state-container :deep(.section-header :is(button, input)) {
    min-height: 36px;
    height: auto;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .state-container :deep(.section-title) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .state-container :deep(.metric-card) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .state-container :deep(.performance-content) {
    grid-template-columns: minmax(0, 1fr);
  }
  .cluster-manage-container {
    padding: 12px;
  }
  .cluster-manage-container :deep(.metrics-grid),
  .cluster-manage-container :deep(.nodes-grid) {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  }
  .cluster-manage-container :deep(.filter-input),
  .mongo-overview :deep(.search-input-inline) {
    max-width: 100%;
    width: 100%;
  }
  .mongo-overview :deep(.metrics-grid) {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
    gap: 8px;
  }
  .state-container :deep(.performance-content > *) {
    min-width: 0;
  }
}
:global(.touch-app .manage-container .section-header :is(button, input)) {
  min-height: 44px;
}
</style>
