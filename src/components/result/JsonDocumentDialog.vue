<template>
  <Dialog :open="show" @update:open="handleOpenChange">
    <DialogContent
      surface="page"
      :dirty="dirty"
      :busy="loading"
      class="sm:max-w-[700px]"
      :show-close="false"
    >
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <button
          class="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none"
          aria-label="Close"
          @click="handleClose"
        >
          <X class="h-5 w-5" />
        </button>
      </DialogHeader>

      <p v-if="hint" class="dialog-hint">{{ hint }}</p>

      <Alert v-if="errorMessage" variant="destructive" class="mb-2">
        <AlertDescription>{{ errorMessage }}</AlertDescription>
      </Alert>

      <div ref="editorRef" class="document-editor" />

      <DialogFooter>
        <Button data-task-cancel variant="outline" :disabled="loading" @click="handleClose">
          {{ $t('dialogOps.cancel') }}
        </Button>
        <TaskAction>
          <Button :disabled="loading" @click="handleSubmit">
            <Loader2 v-if="loading" class="mr-2 h-4 w-4 animate-spin" />
            {{ confirmText || $t('dialogOps.confirm') }}
          </Button>
        </TaskAction>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { TaskAction } from '@/components/ui/dialog';
import { ref, watch, onUnmounted } from 'vue';
import { X, Loader2 } from '@lucide/vue';
import { storeToRefs } from 'pinia';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { bindTouchEditor, Editor, monaco } from '@/common/monaco';
import { useAppStore } from '@/store';
import { useLang } from '@/lang';

const props = withDefaults(
  defineProps<{
    show: boolean;
    title: string;
    initialValue?: string;
    confirmText?: string;
    stripFields?: string[];
    hint?: string;
  }>(),
  {
    initialValue: undefined,
    confirmText: undefined,
    stripFields: () => [],
    hint: undefined,
  },
);

const emit = defineEmits<{
  'update:show': [value: boolean];
  submit: [document: string];
}>();

const appStore = useAppStore();
const { getEditorTheme, getEditorOptions } = appStore;
const { themeType } = storeToRefs(appStore);
const lang = useLang();

const editorRef = ref<HTMLElement>();
const loading = ref(false);
const errorMessage = ref('');
const dirty = ref(false);
let editorInstance: Editor | null = null;

const initEditor = (retries = 0) => {
  if (!editorRef.value) {
    if (retries < 10) {
      setTimeout(() => initEditor(retries + 1), 30);
    }
    return;
  }
  if (editorInstance) return;
  const options = getEditorOptions();
  editorInstance = monaco.editor.create(editorRef.value, {
    theme: getEditorTheme(),
    value: props.initialValue ?? '{\n  \n}',
    language: 'json',
    automaticLayout: true,
    scrollBeyondLastLine: false,
    ...options,
    minimap: { enabled: false },
    lineNumbers: 'on',
  });
  dirty.value = false;
  editorInstance.onDidChangeModelContent(() => {
    dirty.value = editorInstance?.getValue() !== (props.initialValue ?? '{\n  \n}');
  });
  bindTouchEditor(editorInstance);
};

const disposeEditor = () => {
  editorInstance?.dispose();
  editorInstance = null;
};

watch(
  () => props.show,
  open => {
    if (open) {
      errorMessage.value = '';
      requestAnimationFrame(() => {
        initEditor();
        if (editorInstance) {
          editorInstance.setValue(props.initialValue ?? '{\n  \n}');
        }
      });
    } else {
      disposeEditor();
    }
  },
);

watch(themeType, () => editorInstance?.updateOptions({ theme: getEditorTheme() }));

onUnmounted(() => disposeEditor());

const handleClose = () => emit('update:show', false);

const handleOpenChange = (open: boolean) => {
  if (!open) handleClose();
};

const handleSubmit = () => {
  const value = editorInstance?.getValue() ?? '';
  errorMessage.value = '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    errorMessage.value = lang.t('editor.mongo.invalidJson');
    return;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    errorMessage.value = lang.t('editor.mongo.invalidJsonObject');
    return;
  }
  const doc = parsed as Record<string, unknown>;
  for (const key of props.stripFields) delete doc[key];
  emit('submit', JSON.stringify(doc));
};

const setLoading = (value: boolean) => {
  loading.value = value;
};

const setError = (msg: string) => {
  errorMessage.value = msg;
};

defineExpose({ setLoading, setError });
</script>

<style scoped>
.dialog-hint {
  font-size: var(--font-size-dense);
  line-height: 1.4;
  color: hsl(var(--muted-foreground));
  margin-bottom: 8px;
}

.document-editor {
  height: 320px;
  border: 1px solid hsl(var(--border));
  border-radius: 4px;
  overflow: hidden;
}
</style>
