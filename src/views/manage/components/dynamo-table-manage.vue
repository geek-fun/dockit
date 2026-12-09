<template>
  <div class="dynamo-manage-container">
    <!-- Empty state: No connection -->
    <div v-if="!dynamoConnection" class="empty-state">
      <Empty :description="$t('manage.emptyNoConnection')" />
    </div>
    <!-- Empty state: Connection exists but no table selected - Show Create Table CTA -->
    <div v-else-if="!activeTableName" class="empty-state-with-cta">
      <div class="empty-content">
        <Empty :description="$t('manage.dynamo.selectTableRequired')" />
        <Button
          variant="default"
          size="sm"
          class="create-table-cta"
          @click="showCreateTableModal = true"
        >
          <span class="i-carbon-add h-4 w-4 mr-1" />
          {{ $t('manage.dynamo.createTableTitle') }}
        </Button>
      </div>
    </div>
    <div v-else :class="{ 'pointer-events-none': refreshLoading }">
      <!-- Metrics Cards Section -->
      <section class="metrics-section">
        <div v-if="refreshLoading" class="metrics-grid">
          <Card v-for="i in 6" :key="i" class="metric-card">
            <CardContent class="p-4 flex flex-col gap-2">
              <div class="skeleton skeleton-label"></div>
              <div class="skeleton skeleton-value"></div>
            </CardContent>
          </Card>
        </div>
        <div v-else class="metrics-grid">
          <!-- Status Card -->
          <Card class="metric-card">
            <CardContent class="p-4 flex flex-col gap-2">
              <span class="metric-label">{{ $t('manage.dynamo.status') }}</span>
              <div class="metric-value status-value">
                <span class="status-indicator" :class="statusClass"></span>
                <span class="status-text" :class="statusClass">{{ tableInfo?.status || '-' }}</span>
              </div>
            </CardContent>
          </Card>

          <!-- Item Count Card -->
          <Card class="metric-card">
            <CardContent class="p-4 flex flex-col gap-2">
              <span class="metric-label">{{ $t('manage.dynamo.itemCount') }}</span>
              <span class="metric-value">{{ formatNumber(tableInfo?.itemCount) }}</span>
            </CardContent>
          </Card>

          <!-- Table Size Card -->
          <Card class="metric-card">
            <CardContent class="p-4 flex flex-col gap-2">
              <span class="metric-label">{{ $t('manage.dynamo.tableSize') }}</span>
              <span class="metric-value">{{ formatBytes(tableInfo?.sizeBytes) }}</span>
            </CardContent>
          </Card>

          <!-- Mode Card -->
          <Card class="metric-card">
            <CardContent class="p-4 flex flex-col gap-2">
              <span class="metric-label">{{ $t('manage.dynamo.mode') }}</span>
              <span class="metric-value-small">{{ billingMode }}</span>
            </CardContent>
          </Card>

          <!-- Encryption Card -->
          <Card class="metric-card">
            <CardContent class="p-4 flex flex-col gap-2">
              <span class="metric-label">{{ $t('manage.dynamo.encryption') }}</span>
              <span class="metric-value-small">{{ encryptionType }}</span>
            </CardContent>
          </Card>

          <!-- TTL Card -->
          <Card class="metric-card">
            <CardContent class="p-4 flex flex-col gap-2">
              <span class="metric-label">{{ $t('manage.dynamo.ttl') }}</span>
              <div class="ttl-value">
                <span :class="ttlEnabled ? 'status-enabled' : 'status-disabled'">
                  {{ ttlEnabled ? $t('manage.dynamo.enabled') : $t('manage.dynamo.disabled') }}
                </span>
                <span v-if="ttlEnabled && ttlAttribute" class="ttl-attribute">
                  {{ ttlAttribute }}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      <!-- Performance & Capacity Section -->
      <section class="performance-section">
        <Card class="performance-card">
          <CardHeader>
            <div class="section-header">
              <div class="section-title">
                <span class="i-carbon-chart-line-data h-4 w-4" />
                <span>{{ $t('manage.dynamo.performanceCapacity') }}</span>
              </div>
              <span class="time-range">{{ $t('manage.dynamo.last24Hours') }}</span>
            </div>
          </CardHeader>
          <CardContent>
            <!-- CloudWatch metrics not available message -->
            <Alert
              v-if="!metricsAvailable && metricsMessage && !metricsLoading"
              variant="info"
              class="mb-4"
            >
              <AlertDescription>{{ metricsMessage }}</AlertDescription>
            </Alert>

            <div v-if="metricsLoading" class="flex justify-center py-8">
              <Spinner size="lg" />
            </div>
            <div v-else class="performance-content">
              <div class="chart-section">
                <div class="chart-header">
                  <span class="chart-title">{{ $t('manage.dynamo.consumedCapacity') }}</span>
                  <div class="chart-legend">
                    <div class="legend-item">
                      <span class="legend-color read"></span>
                      <span>{{ $t('manage.dynamo.read') }}</span>
                    </div>
                    <div class="legend-item">
                      <span class="legend-color write"></span>
                      <span>{{ $t('manage.dynamo.write') }}</span>
                    </div>
                  </div>
                </div>
                <div class="chart-placeholder">
                  <svg class="chart-svg" viewBox="0 0 400 100" preserveAspectRatio="none">
                    <path
                      class="chart-grid"
                      d="M0 20 H400 M0 40 H400 M0 60 H400 M0 80 H400"
                      stroke-width="1"
                    />
                    <polyline
                      class="chart-line-read"
                      fill="none"
                      :points="readChartPoints"
                      stroke-width="2"
                      vector-effect="non-scaling-stroke"
                    />
                    <polyline
                      class="chart-line-write"
                      fill="none"
                      :points="writeChartPoints"
                      stroke-width="2"
                      vector-effect="non-scaling-stroke"
                    />
                  </svg>
                </div>
              </div>
              <div class="utilization-section">
                <!-- RCU Utilization -->
                <div class="utilization-item">
                  <div class="utilization-gauge">
                    <svg class="gauge-svg" viewBox="0 0 36 36">
                      <path
                        class="gauge-bg"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                        fill="none"
                        stroke-width="3"
                      />
                      <path
                        class="gauge-fill rcu"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                        fill="none"
                        stroke-width="3"
                        :stroke-dasharray="`${rcuUtilization}, 100`"
                      />
                    </svg>
                    <span class="gauge-value">{{ rcuUtilization }}%</span>
                  </div>
                  <div class="utilization-info">
                    <span class="utilization-label">{{ $t('manage.dynamo.rcuUtilization') }}</span>
                    <span class="utilization-detail">Prov: {{ provisionedRcu }} RCU</span>
                  </div>
                </div>
                <!-- WCU Utilization -->
                <div class="utilization-item">
                  <div class="utilization-gauge">
                    <svg class="gauge-svg" viewBox="0 0 36 36">
                      <path
                        class="gauge-bg"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                        fill="none"
                        stroke-width="3"
                      />
                      <path
                        class="gauge-fill wcu"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                        fill="none"
                        stroke-width="3"
                        :stroke-dasharray="`${wcuUtilization}, 100`"
                      />
                    </svg>
                    <span class="gauge-value">{{ wcuUtilization }}%</span>
                  </div>
                  <div class="utilization-info">
                    <span class="utilization-label">{{ $t('manage.dynamo.wcuUtilization') }}</span>
                    <span class="utilization-detail">Prov: {{ provisionedWcu }} WCU</span>
                  </div>
                </div>
                <!-- Throttled Events -->
                <div class="throttled-events">
                  <span class="throttled-label">{{ $t('manage.dynamo.throttledEvents') }}</span>
                  <span class="throttled-value">{{ throttledEvents }}</span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </section>

      <!-- Secondary Indexes Section -->
      <section class="indexes-section">
        <Card class="indexes-card">
          <CardHeader>
            <div class="section-header">
              <div class="section-title">
                <span class="i-carbon-table-split h-4 w-4" />
                <span>{{ $t('manage.dynamo.secondaryIndexes') }}</span>
              </div>
              <Button size="sm" @click="handleCreateIndex">
                {{ $t('manage.dynamo.createIndex') }}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div v-if="allIndexes.length > 0" class="table-container gsi-table-container">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{{ lang.t('manage.dynamo.indexName') }}</TableHead>
                    <TableHead>{{ lang.t('manage.dynamo.partitionKey') }}</TableHead>
                    <TableHead>{{ lang.t('manage.dynamo.sortKey') }}</TableHead>
                    <TableHead>{{ lang.t('manage.dynamo.projection') }}</TableHead>
                    <TableHead>{{ lang.t('manage.dynamo.size') }}</TableHead>
                    <TableHead>{{ lang.t('manage.dynamo.itemCount') }}</TableHead>
                    <TableHead>{{ lang.t('manage.dynamo.indexStatus') }}</TableHead>
                    <TableHead class="w-20">{{ lang.t('manage.dynamo.actions') }}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow v-for="row in allIndexes" :key="row.name">
                    <TableCell class="font-medium">
                      <div class="flex items-center gap-2">
                        <Badge
                          :variant="row.type === DynamoIndexType.GSI ? 'default' : 'secondary'"
                          class="text-xs shrink-0"
                        >
                          {{ row.type }}
                        </Badge>
                        {{ row.name }}
                      </div>
                    </TableCell>
                    <TableCell>{{ getPartitionKey(row) }}</TableCell>
                    <TableCell>{{ getSortKey(row) }}</TableCell>
                    <TableCell>{{ getProjection(row) }}</TableCell>
                    <TableCell>{{ formatIndexSize(row) }}</TableCell>
                    <TableCell>{{ formatIndexItemCount(row) }}</TableCell>
                    <TableCell>
                      <Badge
                        :variant="row.status?.toUpperCase() === 'ACTIVE' ? 'success' : 'warning'"
                      >
                        {{ row.status?.toUpperCase() || 'ACTIVE' }}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div class="action-buttons">
                        <Button
                          v-if="row.type === DynamoIndexType.GSI"
                          variant="ghost"
                          size="icon"
                          @click="handleDeleteIndex(row)"
                        >
                          <span class="i-carbon-trash-can h-4 w-4 text-destructive" />
                        </Button>
                        <span v-else class="text-xs text-muted-foreground px-2">—</span>
                      </div>
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
            <Empty v-else :description="$t('manage.dynamo.noIndexes')" />
          </CardContent>
        </Card>
      </section>

      <!-- Table Settings Section -->
      <section class="settings-section">
        <Card class="settings-card">
          <CardHeader>
            <div class="section-header">
              <div class="section-title">
                <span class="i-carbon-settings-adjust h-4 w-4" />
                <span>{{ $t('manage.dynamo.tableSettings') }}</span>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div class="settings-grid">
              <!-- Streams -->
              <div
                class="setting-item"
                role="button"
                tabindex="0"
                @click="openSettings('streams')"
                @keydown.enter="openSettings('streams')"
                @keydown.space.prevent="openSettings('streams')"
              >
                <div class="setting-item-header">
                  <span class="i-carbon-flow-stream setting-item-icon" />
                  <span class="setting-item-label">{{ $t('manage.dynamo.streams') }}</span>
                  <span class="i-carbon-edit setting-item-edit-icon" />
                </div>
                <div class="setting-item-body">
                  <span :class="['setting-item-badge', streamsEnabled ? 'badge-on' : 'badge-off']">
                    {{
                      streamsEnabled ? $t('manage.dynamo.enabled') : $t('manage.dynamo.disabled')
                    }}
                  </span>
                  <span v-if="streamsEnabled && streamsViewType !== '-'" class="setting-item-sub">
                    {{ streamsViewType }}
                  </span>
                </div>
              </div>
              <!-- Table Class -->
              <div
                class="setting-item"
                role="button"
                tabindex="0"
                @click="openSettings('tableClass')"
                @keydown.enter="openSettings('tableClass')"
                @keydown.space.prevent="openSettings('tableClass')"
              >
                <div class="setting-item-header">
                  <span class="i-carbon-data-table setting-item-icon" />
                  <span class="setting-item-label">{{ $t('manage.dynamo.tableClass') }}</span>
                  <span class="i-carbon-edit setting-item-edit-icon" />
                </div>
                <div class="setting-item-body">
                  <span class="setting-item-value">{{ tableClass }}</span>
                </div>
              </div>
              <!-- PITR -->
              <div
                class="setting-item"
                role="button"
                tabindex="0"
                @click="openSettings('pitr')"
                @keydown.enter="openSettings('pitr')"
                @keydown.space.prevent="openSettings('pitr')"
              >
                <div class="setting-item-header">
                  <span class="i-carbon-data-backup setting-item-icon" />
                  <span class="setting-item-label">{{ $t('manage.dynamo.pitr') }}</span>
                  <span class="i-carbon-edit setting-item-edit-icon" />
                </div>
                <div class="setting-item-body">
                  <span :class="['setting-item-badge', pitrEnabled ? 'badge-on' : 'badge-off']">
                    {{ pitrEnabled ? $t('manage.dynamo.enabled') : $t('manage.dynamo.disabled') }}
                  </span>
                </div>
              </div>
              <!-- TTL -->
              <div
                class="setting-item"
                role="button"
                tabindex="0"
                @click="openSettings('ttl')"
                @keydown.enter="openSettings('ttl')"
                @keydown.space.prevent="openSettings('ttl')"
              >
                <div class="setting-item-header">
                  <span class="i-carbon-timer setting-item-icon" />
                  <span class="setting-item-label">{{ $t('manage.dynamo.ttl') }}</span>
                  <span class="i-carbon-edit setting-item-edit-icon" />
                </div>
                <div class="setting-item-body">
                  <span :class="['setting-item-badge', ttlEnabled ? 'badge-on' : 'badge-off']">
                    {{ ttlEnabled ? $t('manage.dynamo.enabled') : $t('manage.dynamo.disabled') }}
                  </span>
                  <span v-if="ttlEnabled && ttlAttribute" class="setting-item-sub font-mono">
                    {{ ttlAttribute }}
                  </span>
                </div>
              </div>
              <!-- Danger Zone -->
              <div
                class="setting-item setting-item-danger"
                role="button"
                tabindex="0"
                @click="openSettings('danger')"
                @keydown.enter="openSettings('danger')"
                @keydown.space.prevent="openSettings('danger')"
              >
                <div class="setting-item-header">
                  <span class="i-carbon-warning setting-item-icon setting-item-icon--danger" />
                  <span class="setting-item-label setting-item-label--danger">
                    {{ $t('manage.dynamo.dangerZone') }}
                  </span>
                  <span class="i-carbon-chevron-right setting-item-edit-icon" />
                </div>
                <div class="setting-item-body">
                  <span class="setting-item-sub">
                    {{ $t('manage.dynamo.deleteTableTitle') }},
                    {{ $t('manage.dynamo.truncateTable') }}
                  </span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </section>

      <!-- Modals -->
      <delete-index-modal
        v-model:show="showDeleteIndexModal"
        :index-name="selectedIndex?.name || ''"
        :table-name="activeTableName"
        @deleted="handleIndexDeleted"
      />
      <table-settings-modal
        v-if="dynamoConnection && showTableSettingsModal"
        v-model:show="showTableSettingsModal"
        :table-name="activeTableName"
        :connection="dynamoConnection"
        :table-info="tableInfo"
        :pitr-enabled="pitrEnabled"
        :default-tab="settingsTab"
        :current-settings="{
          streamsEnabled: streamsEnabled,
          streamViewType: streamsViewType,
          ttlEnabled: ttlEnabled,
          ttlAttributeName: ttlAttribute || '',
          pitrEnabled: pitrEnabled,
          tableClass: tableInfo?.tableClassSummary || 'STANDARD',
        }"
        @saved="handleRefresh"
        @truncated="handleTableTruncated"
        @deleted="handleTableDeleted"
      />

      <create-index-modal
        v-model:show="showCreateIndexModal"
        :table-name="activeTableName"
        @created="handleIndexCreated"
      />
    </div>

    <!-- Always-available modals -->
    <create-table-modal
      v-if="dynamoConnection && showCreateTableModal"
      v-model:show="showCreateTableModal"
      :connection="dynamoConnection"
      @created="handleTableCreated"
    />
  </div>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { useMessageService } from '@/composables';
import prettyBytes from 'pretty-bytes';
import {
  useClusterManageStore,
  useDynamoManageStore,
  useConnectionStore,
  DatabaseType,
  DynamoDBConnection,
} from '../../../store';
import { useLang } from '../../../lang';
import { CustomError, withLoadingDelay } from '../../../common';
import { DynamoIndex, DynamoIndexType, dynamoApi } from '../../../datasources';
import DeleteIndexModal from './delete-index-modal.vue';
import CreateIndexModal from './create-index-modal.vue';
import CreateTableModal from './create-table-modal.vue';
import TableSettingsModal from './table-settings-modal.vue';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Empty } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const message = useMessageService();
const lang = useLang();

const clusterManageStore = useClusterManageStore();
const { connection } = storeToRefs(clusterManageStore);

const dynamoManageStore = useDynamoManageStore();
const { fetchTableInfo } = dynamoManageStore;
const { tableInfo, manageActiveTable } = storeToRefs(dynamoManageStore);

const connectionStore = useConnectionStore();

const activeTableName = computed(() => manageActiveTable.value);

// Modal visibility states
const showDeleteIndexModal = ref(false);
const showCreateIndexModal = ref(false);
const showCreateTableModal = ref(false);
const showTableSettingsModal = ref(false);
const settingsTab = ref('streams');
const selectedIndex = ref<DynamoIndex | null>(null);

const openSettings = (tab: string) => {
  settingsTab.value = tab;
  showTableSettingsModal.value = true;
};

// CloudWatch metrics state
const metricsAvailable = ref(false);
const metricsMessage = ref('');
const metricsLoading = ref(false);
const refreshLoading = ref(false);
const consumedReadData = ref<number[]>([]);
const consumedWriteData = ref<number[]>([]);

// Type-safe accessor for DynamoDB connection properties
const dynamoConnection = computed(() => {
  if (connection.value?.type === DatabaseType.DYNAMODB) {
    return connection.value as DynamoDBConnection;
  }
  return undefined;
});

const billingMode = computed(() => {
  const mode = tableInfo.value?.billingMode;
  if (!mode) return lang.t('manage.dynamo.provisioned');
  return mode === 'PAY_PER_REQUEST'
    ? lang.t('manage.dynamo.onDemand')
    : lang.t('manage.dynamo.provisioned');
});

// Metrics values - will be fetched from server
const pitrEnabled = ref(false);
const ttlEnabled = ref(false);
const ttlAttribute = ref<string>();
const rcuUtilization = ref(0);
const wcuUtilization = ref(0);
const provisionedRcu = ref(0);
const provisionedWcu = ref(0);
const throttledEvents = ref(0);

const streamsEnabled = computed(() => {
  return tableInfo.value?.streamSpecification?.streamEnabled || false;
});

const streamsViewType = computed(() => {
  return tableInfo.value?.streamSpecification?.streamViewType || '-';
});

const encryptionType = computed(() => {
  const sse = tableInfo.value?.sseDescription;
  if (!sse || sse.status !== 'ENABLED') return 'Not Enabled';
  if (sse.sseType === 'KMS') {
    return sse.kmsMasterKeyArn ? 'Customer Managed Key' : 'AWS Managed Key';
  }
  return 'AWS Owned Key';
});

const tableClass = computed(() => {
  const cls = tableInfo.value?.tableClassSummary;
  return cls === 'STANDARD_INFREQUENT_ACCESS' ? 'DynamoDB Standard-IA' : 'DynamoDB Standard';
});

// Generate SVG path points from data
const readChartPoints = computed(() => {
  if (!consumedReadData.value.length) {
    return '0,90 400,90';
  }
  const data = consumedReadData.value;
  const maxVal = Math.max(...data, 1);
  const points = data.map((val, i) => {
    const x = (i / (data.length - 1 || 1)) * 400;
    const y = 90 - (val / maxVal) * 80;
    return `${x},${y}`;
  });
  return points.join(' ');
});

const writeChartPoints = computed(() => {
  if (!consumedWriteData.value.length) {
    return '0,90 400,90';
  }
  const data = consumedWriteData.value;
  const maxVal = Math.max(...data, 1);
  const points = data.map((val, i) => {
    const x = (i / (data.length - 1 || 1)) * 400;
    const y = 90 - (val / maxVal) * 80;
    return `${x},${y}`;
  });
  return points.join(' ');
});

const statusClass = computed(() => {
  const status = tableInfo.value?.status?.toUpperCase();
  return {
    'status-active': status === 'ACTIVE',
    'status-creating': status === 'CREATING',
    'status-updating': status === 'UPDATING',
    'status-deleting': status === 'DELETING',
  };
});

const allIndexes = computed(() => [
  ...(tableInfo.value?.indices?.filter((i: DynamoIndex) => i.type === DynamoIndexType.GSI) || []),
  ...(tableInfo.value?.indices?.filter((i: DynamoIndex) => i.type === DynamoIndexType.LSI) || []),
]);

// Helper functions for table rendering
const getPartitionKey = (row: DynamoIndex): string => {
  const pks = row.keySchema?.filter(k => k.keyType.toUpperCase() === 'HASH') || [];
  if (pks.length === 0) return '-';
  return pks
    .map(pk => {
      const attrDef = tableInfo.value?.attributeDefinitions?.find(
        a => a.attributeName === pk.attributeName,
      );
      return `${pk.attributeName} (${attrDef?.attributeType || 'S'})`;
    })
    .join(', ');
};

const getSortKey = (row: DynamoIndex): string => {
  const sks = row.keySchema?.filter(k => k.keyType.toUpperCase() === 'RANGE') || [];
  if (sks.length === 0) return '-';
  return sks
    .map(sk => {
      const attrDef = tableInfo.value?.attributeDefinitions?.find(
        a => a.attributeName === sk.attributeName,
      );
      return `${sk.attributeName} (${attrDef?.attributeType || 'S'})`;
    })
    .join(', ');
};

const getProjection = (row: DynamoIndex): string => {
  const projectionType = row.projection?.projectionType?.toUpperCase() || 'ALL';
  if (projectionType === 'INCLUDE') {
    const attrs = row.projection?.nonKeyAttributes || [];
    return attrs.length > 0 ? `INCLUDE [${attrs.join(', ')}]` : 'INCLUDE';
  }
  return projectionType;
};

const formatIndexSize = (row: DynamoIndex): string => {
  if (!row.sizeBytes) return '-';
  const sizeInKB = row.sizeBytes / 1024;
  const sizeInMB = sizeInKB / 1024;
  const sizeInGB = sizeInMB / 1024;
  if (sizeInGB >= 1) {
    return `${sizeInGB.toFixed(2)} GB`;
  } else if (sizeInMB >= 1) {
    return `${sizeInMB.toFixed(2)} MB`;
  } else if (sizeInKB >= 1) {
    return `${sizeInKB.toFixed(2)} KB`;
  } else {
    return `${row.sizeBytes} B`;
  }
};

const formatIndexItemCount = (row: DynamoIndex): string => {
  if (row.itemCount === undefined || row.itemCount === null) return '-';
  return row.itemCount.toLocaleString();
};

const formatNumber = (num: number | undefined) => {
  if (num === undefined || num === null) return '-';
  return num.toLocaleString();
};

const formatBytes = (bytes: number | undefined) => {
  if (bytes === undefined || bytes === null) return '-';
  return prettyBytes(bytes);
};

const fetchCloudWatchMetrics = async () => {
  if (!connection.value || connection.value.type !== DatabaseType.DYNAMODB) {
    return;
  }

  const dynCon = connection.value as DynamoDBConnection;
  if (dynCon.endpointUrl) {
    metricsAvailable.value = false;
    metricsMessage.value = lang.t('manage.dynamo.localMetricsNotAvailable');
    return;
  }

  try {
    metricsLoading.value = true;
    const result = await dynamoApi.getTableMetrics(dynCon, activeTableName.value, 24);

    metricsAvailable.value = result.available;
    metricsMessage.value = result.message || '';

    if (result.available && result.metrics) {
      consumedReadData.value = result.metrics.consumedRead || [];
      consumedWriteData.value = result.metrics.consumedWrite || [];
      rcuUtilization.value = result.metrics.rcuUtilization || 0;
      wcuUtilization.value = result.metrics.wcuUtilization || 0;
      provisionedRcu.value = result.metrics.provisionedReadCapacity || 0;
      provisionedWcu.value = result.metrics.provisionedWriteCapacity || 0;
      throttledEvents.value = result.metrics.totalThrottledEvents || 0;
    }
  } catch (err) {
    metricsAvailable.value = false;
    const error = err as CustomError;
    metricsMessage.value = error.details || error.message || 'Failed to fetch CloudWatch metrics';
  } finally {
    metricsLoading.value = false;
  }
};

const handleRefresh = async () => {
  if (!connection.value || connection.value.type !== DatabaseType.DYNAMODB) {
    message.warning(lang.t('editor.establishedRequired'));
    return;
  }

  if (!activeTableName.value) {
    message.warning(lang.t('manage.dynamo.selectTableRequired'));
    return;
  }

  refreshLoading.value = true;
  const timeoutId = setTimeout(() => {
    refreshLoading.value = false;
    message.warning(lang.t('manage.dynamo.refreshTimeout'));
  }, 30000);

  try {
    await withLoadingDelay(
      (async () => {
        await fetchTableInfo(dynamoConnection.value!, activeTableName.value);

        try {
          const pitrData = await dynamoApi.describeContinuousBackups(
            dynamoConnection.value!,
            activeTableName.value,
          );
          pitrEnabled.value = pitrData.pitrEnabled || false;
        } catch (err) {
          console.warn('Failed to fetch PITR status:', err); // eslint-disable-line no-console
          pitrEnabled.value = false;
        }

        try {
          const ttlData = await dynamoApi.describeTimeToLive(
            dynamoConnection.value!,
            activeTableName.value,
          );
          ttlEnabled.value = ttlData.ttlEnabled;
          ttlAttribute.value = ttlData.attributeName;
        } catch (err) {
          console.warn('Failed to fetch TTL status:', err); // eslint-disable-line no-console
          ttlEnabled.value = false;
          ttlAttribute.value = undefined;
        }

        await fetchCloudWatchMetrics();
      })(),
    );
  } catch (err) {
    const error = err as CustomError;
    message.error(`${error.status}: ${error.details}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 5000,
    });
  } finally {
    clearTimeout(timeoutId);
    refreshLoading.value = false;
  }
};

const handleCreateIndex = () => {
  showCreateIndexModal.value = true;
};

const handleDeleteIndex = (index: DynamoIndex) => {
  selectedIndex.value = index;
  showDeleteIndexModal.value = true;
};

const handleIndexDeleted = async () => {
  message.success(lang.t('manage.dynamo.deleteIndexSuccess'));
  await handleRefresh();
};

const handleIndexCreated = async () => {
  message.success(lang.t('manage.dynamo.createIndexSuccess'));
  await handleRefresh();
};

const handleTableDeleted = async () => {
  message.success(lang.t('manage.dynamo.deleteTableSuccess'));
  dynamoManageStore.setManageActiveTable('');
  dynamoManageStore.clearTableInfo();
  if (connection.value && connection.value.type === DatabaseType.DYNAMODB) {
    await connectionStore.fetchTables(connection.value as DynamoDBConnection);
  }
};

const handleTableTruncated = async () => {
  message.success(lang.t('manage.dynamo.truncateTableSuccess'));
  await handleRefresh();
};

const handleTableCreated = async (tableName: string) => {
  message.success(lang.t('manage.dynamo.createTableSuccess'));
  if (connection.value && connection.value.type === DatabaseType.DYNAMODB) {
    await connectionStore.fetchTables(connection.value as DynamoDBConnection);
  }
  dynamoManageStore.setManageActiveTable(tableName);
  // Refresh will be triggered by the watch on manageActiveTable
};

onMounted(async () => {
  if (
    connection.value &&
    connection.value.type === DatabaseType.DYNAMODB &&
    activeTableName.value
  ) {
    await handleRefresh();
  }
});

watch(connection, async newConnection => {
  if (newConnection && newConnection.type === DatabaseType.DYNAMODB && activeTableName.value) {
    await handleRefresh();
  }
});

watch(manageActiveTable, async newTable => {
  if (newTable && connection.value?.type === DatabaseType.DYNAMODB) {
    await handleRefresh();
  }
});

// Expose handleRefresh and showCreateTable so parent can trigger them
const showCreateTable = () => {
  showCreateTableModal.value = true;
};

defineExpose({
  handleRefresh,
  showCreateTable,
});
</script>

<style scoped>
.dynamo-manage-container {
  width: 100%;
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 24px;
  padding-right: 32px;
  background-color: hsl(var(--background));
  box-sizing: border-box;
  position: relative;
  -ms-overflow-style: none;
  scrollbar-width: none;
}

.dynamo-manage-container::-webkit-scrollbar {
  display: none;
}

.empty-state {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-state-with-cta {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}

.create-table-cta {
  margin-top: 8px;
}

.actions-header {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 16px;
}

.actions-buttons {
  display: flex;
  gap: 8px;
}

@keyframes shimmer {
  0% {
    background-position: -200% 0;
  }
  100% {
    background-position: 200% 0;
  }
}

.skeleton {
  border-radius: 4px;
  background: linear-gradient(
    90deg,
    hsl(var(--muted) / 0.6) 25%,
    hsl(var(--muted) / 0.9) 50%,
    hsl(var(--muted) / 0.6) 75%
  );
  background-size: 200% 100%;
  animation: shimmer 1.4s ease-in-out infinite;
}

@media (prefers-reduced-motion: reduce) {
  .skeleton {
    animation: none;
  }
}

.skeleton-label {
  height: 10px;
  width: 60%;
}

.skeleton-value {
  height: 24px;
  width: 80%;
}

.metrics-section {
  margin-bottom: 24px;
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 16px;
}

.metric-card {
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: 12px;
}

.metric-label {
  font-size: var(--font-size-caption);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: hsl(var(--muted-foreground));
}

.metric-value {
  font-size: var(--font-size-page-title);
  font-weight: 700;
  color: hsl(var(--foreground));
}

.metric-value-small {
  font-size: var(--font-size-form);
  font-weight: 600;
  color: hsl(var(--foreground));
}

.status-value {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-indicator {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background-color: hsl(var(--muted-foreground));
}

.status-indicator.status-active {
  background-color: hsl(var(--primary));
  animation: pulse 2s infinite;
}

.status-indicator.status-creating,
.status-indicator.status-updating {
  background-color: hsl(var(--method-put));
}

.status-indicator.status-deleting {
  background-color: hsl(var(--destructive));
}

.status-text {
  font-size: var(--font-size-form);
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 4px;
}

.status-text.status-active {
  color: hsl(var(--primary));
  background-color: hsl(var(--primary) / 0.1);
}

.status-text.status-creating,
.status-text.status-updating {
  color: hsl(var(--method-put));
  background-color: hsl(var(--method-put) / 0.1);
}

.status-text.status-deleting {
  color: hsl(var(--destructive));
  background-color: hsl(var(--destructive) / 0.1);
}

.metric-value-status {
  display: flex;
  align-items: center;
  gap: 6px;
}

.status-enabled {
  color: hsl(var(--primary));
  font-weight: 500;
}

.status-disabled {
  color: hsl(var(--destructive));
  font-weight: 500;
}

.ttl-value {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ttl-value .status-enabled {
  font-size: var(--font-size-form);
}

.ttl-value .status-disabled {
  font-size: var(--font-size-form);
}

.ttl-attribute {
  font-family: monospace;
  font-size: var(--font-size-caption);
  color: hsl(var(--muted-foreground));
}

.performance-section {
  margin-bottom: 24px;
}

.performance-card {
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: 12px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  color: hsl(var(--foreground));
}

.time-range {
  font-size: var(--font-size-caption);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 1px;
  color: hsl(var(--primary));
}

.performance-content {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 32px;
}

@media (max-width: 900px) {
  .performance-content {
    grid-template-columns: 1fr;
  }
}

.chart-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.chart-title {
  font-size: var(--font-size-dense);
  font-weight: 600;
  text-transform: uppercase;
  color: hsl(var(--muted-foreground));
}

.chart-legend {
  display: flex;
  gap: 16px;
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
}

.legend-color {
  width: 12px;
  height: 12px;
  border-radius: 2px;
}

.legend-color.read {
  background-color: hsl(var(--method-get));
}

.legend-color.write {
  background-color: hsl(var(--method-put));
}

.chart-grid {
  stroke: hsl(var(--border));
}

.chart-line-read {
  stroke: hsl(var(--method-get));
}

.chart-line-write {
  stroke: hsl(var(--method-put));
}

.chart-placeholder {
  height: 200px;
  border-left: 1px solid hsl(var(--border));
  border-bottom: 1px solid hsl(var(--border));
  padding: 8px;
}

.chart-svg {
  width: 100%;
  height: 100%;
}

.utilization-section {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 24px;
}

.utilization-item {
  display: flex;
  align-items: center;
  gap: 16px;
}

.utilization-gauge {
  position: relative;
  width: 64px;
  height: 64px;
}

.gauge-svg {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}

.gauge-bg {
  stroke: hsl(var(--border));
}

.gauge-fill.rcu {
  stroke: hsl(var(--method-get));
}

.gauge-fill.wcu {
  stroke: hsl(var(--method-put));
}

.gauge-value {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  font-size: var(--font-size-dense);
  font-weight: 700;
  color: hsl(var(--foreground));
}

.utilization-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.utilization-label {
  font-size: var(--font-size-dense);
  font-weight: 600;
  color: hsl(var(--foreground));
}

.utilization-detail {
  font-size: var(--font-size-caption);
  color: hsl(var(--muted-foreground));
}

.throttled-events {
  display: flex;
  justify-content: space-between;
  align-items: center;
  background: hsl(var(--background));
  padding: 12px 16px;
  border-radius: 8px;
  border: 1px solid hsl(var(--border));
}

.throttled-label {
  font-size: var(--font-size-dense);
  font-weight: 500;
  color: hsl(var(--muted-foreground));
}

.throttled-value {
  font-size: var(--font-size-dense);
  font-weight: 700;
  color: hsl(var(--primary));
  background: hsl(var(--primary) / 0.1);
  padding: 2px 8px;
  border-radius: 4px;
}

.indexes-section {
  margin-bottom: 24px;
}

.indexes-card {
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: 12px;
}

.table-container {
  overflow-x: auto;
}

.gsi-table-container {
  min-height: 150px;
  max-height: 250px;
  overflow-y: auto;
}

.action-buttons {
  display: flex;
  gap: 4px;
}

.settings-section {
  margin-bottom: 24px;
}

.settings-card {
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: 12px;
}

.settings-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.setting-item {
  flex: 1 1 160px;
}

.setting-item {
  background: hsl(var(--background));
  border: 1px solid hsl(var(--border));
  border-radius: 8px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
  min-width: 0;
}

.setting-item[role='button'] {
  cursor: pointer;
}

.setting-item[role='button']:hover {
  border-color: hsl(var(--primary) / 0.5);
  box-shadow: 0 0 0 3px hsl(var(--primary) / 0.06);
}

.setting-item[role='button']:focus-visible {
  outline: none;
  border-color: hsl(var(--primary));
  box-shadow: 0 0 0 3px hsl(var(--primary) / 0.15);
}

.setting-item-header {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.setting-item-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: hsl(var(--muted-foreground));
}

.setting-item-icon--danger {
  color: hsl(var(--destructive));
}

.setting-item-label {
  font-size: var(--font-size-dense);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: hsl(var(--muted-foreground));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}

.setting-item-label--danger {
  color: hsl(var(--destructive));
}

.setting-item-edit-icon {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  color: hsl(var(--muted-foreground) / 0.5);
  opacity: 0;
  transition: opacity 0.15s ease;
  pointer-events: none;
}

.setting-item[role='button']:hover .setting-item-edit-icon {
  opacity: 1;
}

.setting-item-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.setting-item-badge {
  display: inline-block;
  font-size: var(--font-size-dense);
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 4px;
  width: fit-content;
}

.badge-on {
  color: hsl(var(--primary));
  background: hsl(var(--primary) / 0.1);
}

.badge-off {
  color: hsl(var(--muted-foreground));
  background: hsl(var(--muted));
}

.setting-item-value {
  font-size: var(--font-size-body);
  font-weight: 500;
  color: hsl(var(--foreground));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.setting-item-danger {
  border-color: hsl(var(--destructive) / 0.3);
}

.setting-item-danger:hover {
  border-color: hsl(var(--destructive) / 0.6) !important;
  box-shadow: 0 0 0 3px hsl(var(--destructive) / 0.06) !important;
}

.setting-item-danger:focus-visible {
  border-color: hsl(var(--destructive)) !important;
  box-shadow: 0 0 0 3px hsl(var(--destructive) / 0.15) !important;
}

.setting-item-sub {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
}

@media (prefers-reduced-motion: reduce) {
  .skeleton,
  .status-dot {
    animation: none;
  }
}
</style>
