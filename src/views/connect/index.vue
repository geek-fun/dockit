<template>
  <Tabs
    :model-value="String(activePanel.id)"
    class="connect-tab-container"
    @update:model-value="value => handleTabChange(Number(value), 'CHANGE')"
  >
    <ConnectionStrip
      :panels="stripPanels"
      :home-icon="isMobile ? Database : undefined"
      :active="activePanel.id"
      @close="id => handleTabChange(id, 'CLOSE')"
    />
    <TabsContent
      v-for="panel in panels"
      :key="panel.id"
      :value="String(panel.id)"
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
import { isMobile } from '@/mobile/platform';
import { Database } from '@lucide/vue';
import { storeToRefs } from 'pinia';
import { ConnectionStrip } from '@/components/workspace';
import { Tabs, TabsContent } from '@/components/ui/tabs';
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

const stripPanels = computed(() =>
  panels.value.map(({ id, name, connection }) => ({ id, name, type: connection?.type })),
);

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

const handleTabChange = async (panelId: number, action: 'CHANGE' | 'CLOSE') => {
  const panel = panels.value.find(panel => panel.id === panelId);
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
