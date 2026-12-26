<template>
  <div class="dynamo-editor">
    <tool-bar
      ref="toolBarRef"
      type="DYNAMO_EDITOR"
      @insert-partiql-sample="handleInsertPartiqlSample"
      @execute-partiql-query="handleExecutePartiqlQuery"
    />
    <ui-editor v-if="baseMode === 'DYNAMO_EDITOR_UI'" />
    <create-item v-else-if="baseMode === 'DYNAMO_EDITOR_CREATE_ITEM'" />
    <sql-editor v-else :ref="el => setSqlEditorRef(el)" />
    <Dialog v-if="isMobile" :open="creating" @update:open="open => !open && returnToEditor()">
      <DialogContent
        surface="page"
        :dirty="itemForm?.dirty ?? false"
        :busy="itemForm?.busy"
        class="sm:max-w-[760px] max-h-[90vh] overflow-auto"
      >
        <DialogHeader>
          <DialogTitle>{{ $t('editor.dynamo.createItem') }}</DialogTitle>
          <p class="text-sm break-all text-muted-foreground">
            {{ [panel.connection?.name, panel.activeTable].filter(Boolean).join(' / ') }}
          </p>
        </DialogHeader>
        <create-item ref="itemForm" task @created="returnToEditor" />
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { isMobile } from '@/mobile/platform';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import ToolBar from '../../../components/tool-bar.vue';
import UiEditor from './components/ui-editor.vue';
import SqlEditor from './components/sql-editor.vue';
import CreateItem from './components/create-item.vue';
import { useTabStore } from '../../../store';

const tabStore = useTabStore();
const panel = tabStore.activePanel;
const itemForm = ref<InstanceType<typeof CreateItem>>();
const creating = computed(() => panel.editorType === 'DYNAMO_EDITOR_CREATE_ITEM');
const previousMode = ref<'DYNAMO_EDITOR_UI' | 'DYNAMO_EDITOR_SQL'>('DYNAMO_EDITOR_UI');
const baseMode = computed(() =>
  isMobile && creating.value ? previousMode.value : panel.editorType,
);
watch(
  () => panel.editorType,
  (mode, previous) => {
    if (
      mode === 'DYNAMO_EDITOR_CREATE_ITEM' &&
      (previous === 'DYNAMO_EDITOR_UI' || previous === 'DYNAMO_EDITOR_SQL')
    )
      previousMode.value = previous;
  },
);
const returnToEditor = () => {
  if (tabStore.activePanel === panel && creating.value) panel.editorType = previousMode.value;
};

const toolBarRef = ref<InstanceType<typeof ToolBar>>();
let sqlEditorRef: InstanceType<typeof SqlEditor> | null = null;

const setSqlEditorRef = (el: any) => {
  sqlEditorRef = el;
};

const handleInsertPartiqlSample = (key: string) => {
  if (sqlEditorRef) {
    sqlEditorRef.insertSampleQuery(key);
  }
};

const insertPartiqlSample = (query: string) => {
  if (sqlEditorRef) {
    sqlEditorRef.insertRawQueryText(query);
  }
};

const handleExecutePartiqlQuery = () => {
  if (sqlEditorRef) {
    sqlEditorRef.executeQuery();
  }
};

defineExpose({
  toggleShortcutsDialog: () => toolBarRef.value?.toggleShortcutsDialog(),
  insertPartiqlSample,
});
</script>

<style scoped></style>
