<template>
  <Card class="step-card">
    <CardHeader class="flex flex-row items-center justify-between space-y-0 pb-4">
      <div class="step-header">
        <span class="i-carbon-data-base h-5 w-5" style="color: #18a058" />
        <span class="step-title">{{ $t('import.targetOutput') }}</span>
      </div>
      <span class="step-badge">{{ $t('export.step') }} 01</span>
    </CardHeader>
    <CardContent>
      <TargetBadge
        v-if="importConnection"
        class="mb-2"
        :connection="importConnection"
        :target="inputData.selectedIndex"
      />
      <Grid :cols="importConnection?.type === DatabaseType.MONGODB ? 3 : 2" :x-gap="16" :y-gap="16">
        <GridItem>
          <div class="field-label">{{ $t('import.targetDatabase') }}</div>
          <SearchableSelect
            :model-value="inputData.selectedConnection"
            :options="connectionOptions"
            :loading="loadingStat.connection"
            :search-threshold="0"
            :placeholder="$t('connection.selectConnection')"
            class="w-full"
            @update:model-value="handleConnectionChange"
          />
        </GridItem>
        <GridItem v-if="importConnection?.type === DatabaseType.MONGODB">
          <div class="field-label">{{ $t('import.importDatabase') }}</div>
          <SearchableSelect
            :model-value="importDatabase"
            :options="databaseOptions"
            :loading="loadingStat.database"
            :search-threshold="0"
            :placeholder="$t('import.importDatabasePlaceholder')"
            class="w-full"
            @update:model-value="handleDatabaseChange"
            @open="isOpen => isOpen && handleDatabaseOpen()"
          />
        </GridItem>
        <GridItem>
          <div class="field-label">{{ $t('import.collectionName') }}</div>
          <SearchableSelect
            :model-value="inputData.selectedIndex"
            :options="indexOptions"
            :loading="loadingStat.index"
            :placeholder="$t('import.selectOrCreateIndex')"
            :disabled="!inputData.selectedConnection || loadingStat.connection"
            :empty-text="$t('import.noIndicesFound')"
            allow-create
            :create-text="$t('import.createNew')"
            :search-threshold="0"
            class="w-full"
            @update:model-value="handleIndexChange"
            @open="isOpen => isOpen && handleIndexOpen()"
          />
          <span class="field-hint">
            {{
              importIsNewCollection
                ? $t('import.newCollectionHint')
                : $t('import.existingCollectionHint')
            }}
          </span>
        </GridItem>
      </Grid>

      <!-- Collection Type Indicator -->
      <div v-if="inputData.selectedIndex" class="collection-indicator">
        <Badge :variant="importIsNewCollection ? 'warning' : 'success'">
          {{ importIsNewCollection ? $t('import.newCollection') : $t('import.existingCollection') }}
        </Badge>
        <span class="indicator-text">
          {{
            importIsNewCollection ? $t('import.metadataRequired') : $t('import.noMetadataRequired')
          }}
        </span>
      </div>
    </CardContent>
  </Card>
</template>

<script setup lang="ts">
import { TargetBadge } from '@/components/connection-safety';
import { storeToRefs } from 'pinia';
import { Card, CardHeader, CardContent } from '@/components/ui/card';
import { Grid, GridItem } from '@/components/ui/grid';
import { Badge } from '@/components/ui/badge';
import { SearchableSelect } from '@/components/ui/combobox';
import {
  useImportExportStore,
  useConnectionStore,
  MongoDBConnection,
  SearchConnection,
  DynamoDBConnection,
  DatabaseType,
  isSearchConnection,
} from '../../../store';
import { mongoApi } from '../../../datasources';
import { CustomError } from '../../../common';
import { useLang } from '../../../lang';
import { useMessageService } from '@/composables';

const message = useMessageService();
const lang = useLang();

const connectionStore = useConnectionStore();
const { fetchConnections, fetchIndices, freshConnection } = connectionStore;
const { connections } = storeToRefs(connectionStore);

const importExportStore = useImportExportStore();
const { importConnection, importTargetIndex, importIsNewCollection, importDatabase } =
  storeToRefs(importExportStore);

const inputData = ref({
  selectedConnection: '',
  selectedIndex: '',
});

const loadingStat = ref({
  connection: false,
  index: false,
  database: false,
});

const databaseOptions = ref<Array<{ label: string; value: string }>>([]);
const indexOptions = ref<Array<{ label: string; value: string }>>([]);
const currentExistingIndices = ref<string[]>([]);

const connectionOptions = computed(() =>
  connections.value
    .map(c => ({
      label: [
        c.name,
        c.environmentLabel,
        'region' in c && c.region,
        connections.value.some(d => d.name === c.name && d.id !== c.id) && c.id,
      ]
        .filter(Boolean)
        .join(' · '),
      value: String(c.id),
    }))
    .sort((a, b) => a.label.localeCompare(b.label)),
);

const handleConnectionOpen = async () => {
  loadingStat.value.connection = true;
  try {
    await fetchConnections();
  } catch (err) {
    const error = err as CustomError;
    message.error(`${error.details || 'Operation failed (status: ' + error.status + ')'}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3000,
    });
  } finally {
    loadingStat.value.connection = false;
  }
};

const handleDatabaseOpen = async () => {
  if (!importConnection.value) return;
  loadingStat.value.database = true;
  try {
    const result = await mongoApi.listDatabases(importConnection.value as MongoDBConnection);
    if (result.databases) {
      const systemDbs = new Set(['admin', 'config', 'local']);
      databaseOptions.value = result.databases
        .filter(db => db.name)
        .map(db => ({ label: db.name, value: db.name }))
        .sort((a, b) => {
          const aIsSystem = systemDbs.has(a.label);
          const bIsSystem = systemDbs.has(b.label);
          if (aIsSystem !== bIsSystem) return aIsSystem ? 1 : -1;
          return a.label.localeCompare(b.label);
        });
    }
  } catch (err) {
    const error = err as CustomError;
    message.error(`${error.details || 'Operation failed (status: ' + error.status + ')'}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3000,
    });
  } finally {
    loadingStat.value.database = false;
  }
};

const handleDatabaseChange = async (db: string) => {
  importExportStore.setImportDatabase(db);
  loadingStat.value.index = true;
  try {
    const result = await mongoApi.listCollections(importConnection.value as MongoDBConnection, db);
    if (result.collections) {
      const collections = result.collections.map(c => c.name).sort((a, b) => a.localeCompare(b));
      currentExistingIndices.value = collections;
      indexOptions.value = collections.map(c => ({ label: c, value: c }));
    } else {
      indexOptions.value = [];
      currentExistingIndices.value = [];
    }
  } catch (err) {
    const error = err as CustomError;
    message.error(`${error.details || 'Operation failed (status: ' + error.status + ')'}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3000,
    });
    indexOptions.value = [];
    currentExistingIndices.value = [];
  } finally {
    loadingStat.value.index = false;
  }
};

const handleIndexOpen = async () => {
  if (!importConnection.value) {
    message.error(lang.t('editor.establishedRequired'), {
      closable: true,
      keepAliveOnHover: true,
      duration: 3000,
    });
    return;
  }

  loadingStat.value.index = true;
  try {
    // Only fetch indices for Elasticsearch/OpenSearch — DynamoDB metadata is already populated by freshConnection.
    if (importConnection.value && isSearchConnection(importConnection.value)) {
      await fetchIndices(importConnection.value);
    }
    // For MongoDB with a database selected, fetch collections for that database
    if (importConnection.value?.type === DatabaseType.MONGODB && importDatabase.value) {
      const result = await mongoApi.listCollections(
        importConnection.value as MongoDBConnection,
        importDatabase.value,
      );
      if (result.collections) {
        currentExistingIndices.value = result.collections.map(c => c.name);
        indexOptions.value = result.collections
          .map(c => ({ label: c.name, value: c.name }))
          .sort((a, b) => a.label.localeCompare(b.label));
      }
    }
    updateIndexOptions();
  } catch (err) {
    const error = err as CustomError;
    message.error(`${error.details || 'Operation failed (status: ' + error.status + ')'}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3000,
    });
  } finally {
    loadingStat.value.index = false;
  }
};

const updateIndexOptions = () => {
  if (!importConnection.value) {
    indexOptions.value = [];
    currentExistingIndices.value = [];
    return;
  }

  if (isSearchConnection(importConnection.value)) {
    // fetchIndices hits the server and updates connectionStore.connections[] in-place by id.
    // importConnection.value (importExportStore copy) is a separate object and is not mutated,
    // so look up the freshly updated entry from the connectionStore.
    const updatedCon =
      connections.value.find(c => c.id === importConnection.value?.id) ?? importConnection.value;
    const indices = (updatedCon as SearchConnection)?.indices?.map(index => index.index) ?? [];
    currentExistingIndices.value = indices;
    const sortedIndices = indices
      .map(index => ({ label: index, value: index }))
      .sort((a, b) => {
        const aIsSystem = a.label.startsWith('.');
        const bIsSystem = b.label.startsWith('.');
        if (aIsSystem !== bIsSystem) return aIsSystem ? 1 : -1;
        return a.label.localeCompare(b.label);
      });
    indexOptions.value = sortedIndices;
  } else if (importConnection.value.type === DatabaseType.DYNAMODB) {
    const dynamoConn = importConnection.value as DynamoDBConnection;
    const tables = dynamoConn.tables ?? [];
    currentExistingIndices.value = tables.map(t => t.name);
    indexOptions.value = tables
      .map(t => ({ label: t.name, value: t.name }))
      .sort((a, b) => a.label.localeCompare(b.label));
  } else if (importConnection.value.type === DatabaseType.MONGODB) {
    if (importDatabase.value) {
      // Collections for the selected database were already loaded via handleDatabaseChange
      // and stored in indexOptions / currentExistingIndices. Keep them.
    } else {
      const mongoConn = importConnection.value as MongoDBConnection;
      const collections = mongoConn.collections ?? [];
      currentExistingIndices.value = collections.map(c => c.name);
      indexOptions.value = collections
        .map(c => ({ label: c.name, value: c.name }))
        .sort((a, b) => a.label.localeCompare(b.label));
    }
  }
};

let selection = 0;
const handleConnectionChange = async (value: string) => {
  const request = ++selection;
  const con = connections.value.find(({ id }) => String(id) === value);
  if (!con) return;
  importExportStore.detachActiveTask('import');
  loadingStat.value.connection = true;
  try {
    const refreshed = await freshConnection(con);
    if (request !== selection || !connections.value.includes(con)) return;
    importExportStore.setImportConnection(refreshed);
    inputData.value.selectedConnection = value;
    inputData.value.selectedIndex = '';
    importExportStore.setImportDatabase('');
    databaseOptions.value = [];
    indexOptions.value = [];
    currentExistingIndices.value = [];
    // Fetch indices after connection change
    await handleIndexOpen();
  } catch (err) {
    const error = err as CustomError;
    message.error(`${error.details || 'Operation failed (status: ' + error.status + ')'}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3000,
    });
  } finally {
    loadingStat.value.connection = false;
  }
};

const handleIndexChange = (value: string) => {
  importExportStore.detachActiveTask('import');
  loadingStat.value.index = true;
  try {
    inputData.value.selectedIndex = value;
    importExportStore.setImportTargetIndex(value, currentExistingIndices.value);
  } finally {
    loadingStat.value.index = false;
  }
};

// Initialize from store
onMounted(async () => {
  // Always refresh the connections list first
  await handleConnectionOpen();
  if (importConnection.value) {
    inputData.value.selectedConnection = String(importConnection.value.id);
    // Repopulate indexOptions from stored connection without resetting the selection
    await handleIndexOpen();
    // Restore the previously selected index
    if (importTargetIndex.value) {
      inputData.value.selectedIndex = importTargetIndex.value;
    }
  }
});

watch(importConnection, newConn => {
  if (newConn) {
    inputData.value.selectedConnection = String(newConn.id);
  }
});

watch(importTargetIndex, newIdx => {
  inputData.value.selectedIndex = newIdx;
});
</script>

<style scoped>
.step-card .step-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.step-card .step-header .step-title {
  font-size: var(--font-size-title);
  font-weight: 600;
}

.step-card .step-badge {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  font-weight: 500;
}

.step-card .field-label {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  margin-bottom: 8px;
  text-transform: uppercase;
  font-weight: 500;
}

.step-card .field-hint {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  margin-top: 4px;
  display: block;
}

.step-card .collection-indicator {
  margin-top: 16px;
  padding: 12px;
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: 8px;
  display: flex;
  align-items: center;
  gap: 12px;
}

.step-card .collection-indicator .indicator-text {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
}
</style>
