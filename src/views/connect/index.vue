<template>
  <Tabs
    :model-value="activePanel.name"
    class="connect-tab-container"
    @update:model-value="value => handleTabChange(value as string, 'CHANGE')"
  >
    <TabsList class="tabs-list">
      <div v-for="(panel, index) in panels" :key="panel.id" class="tab-trigger-wrapper">
        <TabsTrigger
          :value="panel.name"
          :class="['tab-trigger', { 'tab-trigger-closable': index > 0 }]"
        >
          <component
            :is="getDbIcon(panel.connection.type)"
            v-if="panel.connection"
            class="tab-trigger-icon"
          />
          <span class="tab-trigger-label" :title="panel.name">{{ panel.name }}</span>
        </TabsTrigger>
        <button
          v-if="index > 0"
          class="tab-close-btn ui-pressable"
          @click.stop="handleTabChange(panel.name, 'CLOSE')"
        >
          <X class="w-3 h-3" />
        </button>
      </div>
    </TabsList>
    <TabsContent
      v-for="panel in panels"
      :key="panel.id"
      :value="panel.name"
      class="tab-pane-container"
    >
      <connect-list v-if="panel.id === 0" @tab-panel="tabPanelHandler" />
      <template v-else-if="panel.connection && panel.connection.type === DatabaseType.DYNAMODB">
        <div class="dynamo-editor">
          <dynamo-editor :ref="el => setDynamoEditorRef(el, panel.id)" />
        </div>
      </template>
      <template v-else-if="panel.connection && panel.connection.type === DatabaseType.MONGODB">
        <div class="mongo-editor">
          <tool-bar
            type="MONGO_EDITOR"
            @insert-sample-query="handleInsertMongoSampleQuery"
            @execute-mongo-query="handleExecuteMongoQuery"
          />
          <div class="mongo-editor-container">
            <mongo-editor :ref="el => setMongoEditorRef(el, panel.id)" />
          </div>
        </div>
      </template>
      <template v-else>
        <div class="es-editor">
          <es-editor :ref="el => setEditorRef(el, panel.id)" />
        </div>
      </template>
    </TabsContent>
  </Tabs>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { X } from '@lucide/vue';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Connection,
  DatabaseType,
  isSearchConnection,
  useConnectionStore,
  useTabStore,
  useDbDataStore,
} from '../../store';
import ConnectList from './components/connect-list.vue';
import EsEditor from '../editor/es-editor/index.vue';
import DynamoEditor from '../editor/dynamo-editor/index.vue';
import MongoEditor from '../editor/mongo-editor/index.vue';
import { useLang } from '../../lang';
import elasticsearchIcon from '../../assets/svg/elasticsearch.svg';
import opensearchIcon from '../../assets/svg/db-opensearch.svg';
import easysearchIcon from '../../assets/svg/easysearch.svg';
import dynamoDBIcon from '../../assets/svg/dynamoDB.svg';
import mongodbIcon from '../../assets/svg/mongodb.svg';
import { CustomError, editorTypeFromConnectView, parseConnectRouteQuery } from '../../common';
import { useDialogService, useMessageService, setupGlobalShortcuts } from '@/composables';

const route = useRoute();
const dialog = useDialogService();
const message = useMessageService();
const lang = useLang();

const tabStore = useTabStore();
const connectionStore = useConnectionStore();
const { establishPanel, closePanel, setActivePanel, checkFileExists } = tabStore;
const { selectIndex } = connectionStore;
const { panels, activePanel } = storeToRefs(tabStore);

const dbIcons: Record<string, any> = {
  [DatabaseType.DYNAMODB]: dynamoDBIcon,
  [DatabaseType.OPENSEARCH]: opensearchIcon,
  [DatabaseType.EASYSEARCH]: easysearchIcon,
  [DatabaseType.MONGODB]: mongodbIcon,
  [DatabaseType.ELASTICSEARCH]: elasticsearchIcon,
};
const getDbIcon = (dbType?: string) => dbIcons[dbType ?? ''] ?? elasticsearchIcon;

const dbDataStore = useDbDataStore();
watch(
  () => [
    activePanel.value,
    activePanel.value.connection?.id,
    activePanel.value.connection?.revision,
    activePanel.value.activeTable,
  ],
  () => {
    const panel = activePanel.value;
    if (panel.connection?.type === DatabaseType.DYNAMODB)
      dbDataStore.bindDynamoPanel(panel, panel.connection, panel.activeTable);
  },
  { immediate: true },
);

const esEditorRefs = new Map<number, InstanceType<typeof EsEditor>>();
const dynamoEditorRefs = new Map<number, InstanceType<typeof DynamoEditor>>();
const mongoEditorRefs = new Map<number, InstanceType<typeof MongoEditor>>();
let cleanupGlobalShortcuts: (() => void) | null = null;

const setEditorRef = (el: any, panelId: number) => {
  if (el) {
    esEditorRefs.set(panelId, el);
  } else {
    esEditorRefs.delete(panelId);
  }
};

const setDynamoEditorRef = (el: any, panelId: number) => {
  if (el) {
    dynamoEditorRefs.set(panelId, el);
  } else {
    dynamoEditorRefs.delete(panelId);
  }
};

const setMongoEditorRef = (el: any, panelId: number) => {
  if (el) {
    mongoEditorRefs.set(panelId, el);
  } else {
    mongoEditorRefs.delete(panelId);
  }
};

const handleInsertMongoSampleQuery = (query: string) => {
  const editor = mongoEditorRefs.get(activePanel.value.id);
  editor?.insertSampleQuery(query);
};

const handleExecuteMongoQuery = () => {
  const editor = mongoEditorRefs.get(activePanel.value.id);
  editor?.executeCurrentStatement();
};

const applyConnectQueryParams = async () => {
  const { index, view } = parseConnectRouteQuery(route.query);
  const conn = activePanel.value.connection;
  if (!conn || !isSearchConnection(conn)) return;

  if (index && index !== conn.activeIndex?.index) {
    await selectIndex(conn, index);
  }
  const editorType = editorTypeFromConnectView(view);
  if (editorType) {
    activePanel.value.editorType = editorType;
  }
};

const handleToggleShortcutsDialog = () => {
  const panelId = activePanel.value.id;
  const esEditor = esEditorRefs.get(panelId);
  if (esEditor) {
    esEditor.toggleShortcutsDialog();
  } else if (dynamoEditorRefs.has(panelId)) {
    dynamoEditorRefs.get(panelId)?.toggleShortcutsDialog();
  }
};

const tabPanelHandler = async ({
  action,
  connection,
}: {
  action: 'ADD_PANEL';
  connection: Connection;
}) => {
  if (action === 'ADD_PANEL') {
    await establishPanel(connection);
  }
};

const handleTabChange = async (panelName: string, action: 'CHANGE' | 'CLOSE') => {
  const panel = panels.value.find(panel => panel.name === panelName);
  if (!panel) {
    return;
  }
  if (action === 'CHANGE') {
    setActivePanel(panel.id);
  } else if (action === 'CLOSE') {
    const exists = await checkFileExists(panel);
    if (!exists) {
      dialog.warning({
        title: lang.t('file.saveFileBeforeClose.title'),
        content: lang.t('file.saveFileBeforeClose.content'),
        positiveText: lang.t('file.saveFileBeforeClose.positiveText'),
        negativeText: lang.t('file.saveFileBeforeClose.negativeText'),
        positiveVariant: 'default',
        negativeVariant: 'destructive',
        onPositiveClick: async () => {
          try {
            await closePanel(panel, true);
            message.success(lang.t('dialogOps.fileSaveSuccess'));
          } catch (err) {
            message.error(
              lang.t('dialogOps.fileSaveFailed') + `details: ${(err as CustomError).details}`,
            );
          }
        },
        onNegativeClick: async () => {
          await closePanel(panel, false);
        },
      });
    } else {
      await closePanel(panel, true);
    }
  }
};

onMounted(async () => {
  // Global shortcuts work when any editor tab is active (not the connect-list)
  cleanupGlobalShortcuts = setupGlobalShortcuts({
    shortcuts: [
      {
        key: ['/', '?'],
        ctrlOrMeta: true,
        shift: true,
        handler: handleToggleShortcutsDialog,
      },
    ],
    isActive: () => activePanel.value.id !== 0,
  });

  if (route.params.filePath && route.params.filePath !== ':filePath') {
    await establishPanel(route.params.filePath as string);
  }

  await applyConnectQueryParams();
});

watch(
  () => route.query,
  () => {
    applyConnectQueryParams();
  },
);

onUnmounted(() => {
  cleanupGlobalShortcuts?.();
});
</script>

<style scoped>
.connect-tab-container {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.tabs-list {
  flex-shrink: 0;
  width: 100%;
  justify-content: flex-start;
  background-color: hsl(var(--muted));
  border-radius: 0;
  height: auto;
  padding: 0;
  border-bottom: 1px solid hsl(var(--border));
  --tabs-indicator-bg: hsl(var(--card));
  --tabs-indicator-radius: 0px;
  --tabs-indicator-shadow: none;
}

.tab-trigger-wrapper {
  display: flex;
  align-items: center;
  position: relative;
}

.tab-trigger {
  border-radius: 0;
  padding: 6px 16px 6px 10px;
  font-size: var(--font-size-body);
  max-width: 280px;
  min-width: 0;
  overflow: hidden;
}

/* Reserve room for the absolutely positioned close button (right: 4px, 20px wide). */
.tab-trigger-closable {
  padding-right: 28px;
}

.tab-trigger-icon {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  margin-right: 4px;
  object-fit: contain;
}

/* Shrinks instead of sliding under the close button; keeps short titles centred. */
.tab-trigger-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-trigger[data-state='active'] {
  background-color: hsl(var(--card));
}

.tab-close-btn {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  background: none;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: var(--font-size-form);
  line-height: 1;
  padding: 2px 4px;
  color: inherit;
  opacity: 0.6;
  transition: opacity 150ms ease-out;
}

.tab-close-btn:hover {
  opacity: 1;
}

.tab-close-btn:focus-visible {
  outline: 1px solid hsl(var(--ring));
  opacity: 1;
}

.connect-tab-container :deep([role='tabpanel'][data-state='active']) {
  animation: connect-tab-in 140ms var(--motion-ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}

@keyframes connect-tab-in {
  from {
    opacity: 0.88;
  }
  to {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tab-close-btn {
    transition: none;
  }

  .connect-tab-container :deep([role='tabpanel'][data-state='active']) {
    animation: none;
  }
}

.tab-pane-container {
  width: 100%;
  flex: 1;
  background-color: hsl(var(--card));
  margin-top: 0;
  overflow: hidden;
}

.es-editor {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.dynamo-editor {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.mongo-editor {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.mongo-editor-container {
  flex: 1;
  overflow: hidden;
  position: relative;
}
</style>
