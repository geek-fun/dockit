<template>
  <Tabs
    :model-value="String(activePanel.id)"
    class="connect-tab-container"
    activation-mode="manual"
    @update:model-value="value => setActivePanel(Number(value))"
  >
    <Teleport v-if="visible" to="#workspace-tab-host" defer>
      <ConnectionStrip
        ref="strip"
        :panels="panels"
        :active="activePanel.id"
        :creating="creating"
        @create="launcher?.start()"
        @select="setActivePanel"
        @move="tabStore.movePanel"
        @save="saveTab"
        @close="(id, scope) => closing?.start(id, scope)"
      />
    </Teleport>
    <QueryLauncher v-if="visible" ref="launcher" v-model:pending="creating" />
    <CloseTabs v-if="visible" ref="closing" @closed="focusAfterClose" />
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
import { useI18n } from 'vue-i18n';
import QueryLauncher from './components/query-launcher.vue';
import CloseTabs from './components/close-tabs.vue';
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

import { editorTypeFromConnectView, parseConnectRouteQuery } from '../../common';
import { useMessageService, setupGlobalShortcuts } from '@/composables';

const route = useRoute();
const router = useRouter();

const message = useMessageService();

const tabStore = useTabStore();
const connectionStore = useConnectionStore();
const { establishPanel, setActivePanel } = tabStore;
const { selectIndex } = connectionStore;
const { panels, activePanel } = storeToRefs(tabStore);

const visible = computed(() => route.name === 'Connect');
const strip = ref<InstanceType<typeof ConnectionStrip>>();
const launcher = ref<InstanceType<typeof QueryLauncher>>();
const closing = ref<InstanceType<typeof CloseTabs>>();
const creating = ref(false);
const { t } = useI18n();
const saveTab = async (id: number) => {
  const panel = panels.value.find(p => p.id === id);
  if (!panel || panel.saving) return;
  try {
    await tabStore.saveContent(panel, panel.content ?? '', true);
    if (panels.value.includes(panel)) message.success(t('dialogOps.fileSaveSuccess'));
  } catch (error) {
    const failure = error as { status?: number; details?: string };
    if (failure.status !== 404 && panels.value.includes(panel))
      message.error(failure.details || String(error));
  }
};
const focusAfterClose = () => {
  if (document.activeElement?.closest('[role=tabpanel]')) return;
  if (!document.querySelector('[role=dialog][data-state=open]')) strip.value?.focusSelected();
};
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
    else dbDataStore.releaseDynamoPanel();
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
  const panel = activePanel.value;
  const conn = panel.connection;
  if (!conn || !isSearchConnection(conn)) return;

  if (index && index !== conn.activeIndex?.index) {
    await selectIndex(conn, index);
  }
  const editorType = editorTypeFromConnectView(view);
  if (editorType && panel === activePanel.value && visible.value) {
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
    const source = activePanel.value;
    try {
      await establishPanel(
        connection,
        undefined,
        undefined,
        () => visible.value && activePanel.value === source,
      );
    } catch (error) {
      message.error((error as { details?: string }).details || String(error));
    }
  }
};

onMounted(() => {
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
    isActive: () => visible.value && activePanel.value.id !== 0,
  });
});

watch(
  () => route.fullPath,
  async pathAtStart => {
    if (!visible.value) return;
    try {
      const path = route.params.filePath;
      const source = activePanel.value;
      if (typeof path === 'string' && path && path !== ':filePath')
        await establishPanel(
          path,
          undefined,
          undefined,
          () => route.fullPath === pathAtStart && activePanel.value === source,
        );
      if (route.fullPath !== pathAtStart) return;
      if (route.query.index || route.query.view) await applyConnectQueryParams();
    } catch (err) {
      message.error((err as { details?: string }).details || String(err));
    } finally {
      if (
        route.fullPath === pathAtStart &&
        (route.params.filePath || route.query.index || route.query.view)
      ) {
        const { index: _index, view: _view, ...query } = route.query;
        await router.replace({ path: '/connect', query });
      }
    }
  },
  { immediate: true },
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
