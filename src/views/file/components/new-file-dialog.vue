<template>
  <Dialog
    :open="showModal"
    @update:open="
      value => {
        if (!value && !saveLoading) closeModal();
      }
    "
  >
    <DialogContent
      surface="sheet"
      :busy="saveLoading"
      :show-close="!saveLoading"
      class="sm:max-w-[600px]"
    >
      <DialogHeader>
        <DialogTitle>{{ modalTitle }}</DialogTitle>
      </DialogHeader>
      <div class="modal-content">
        <Form :id="formId" @submit.prevent="submitNewFile">
          <FormItem
            :label="$t('file.name')"
            required
            :error="
              failure ||
              (formData.path && !validationPassed ? $t('workspace.invalidName') : undefined)
            "
          >
            <Input
              v-model="formData.path"
              :disabled="saveLoading"
              autocapitalize="off"
              autocomplete="off"
              :spellcheck="false"
              autocorrect="off"
              :placeholder="$t('file.name')"
              @update:model-value="failure = ''"
            />
          </FormItem>
        </Form>
      </div>
      <DialogFooter>
        <Button variant="outline" :disabled="saveLoading" @click="closeModal">
          {{ $t('dialogOps.cancel') }}
        </Button>
        <Button type="submit" :form="formId" :disabled="!validationPassed || saveLoading">
          <Loader2 v-if="saveLoading" class="mr-2 h-4 w-4 animate-spin" />
          {{ $t('dialogOps.confirm') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { ref, computed, useId } from 'vue';
import { Loader2 } from '@lucide/vue';
import { cloneDeep } from 'lodash';
import { useLang } from '../../../lang';
import { validWorkspaceName, ContextMenuAction, ToolBarAction, useFileStore } from '../../../store';
import { PathInfo } from '../../../datasources';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Form, FormItem } from '@/components/ui/form';

const lang = useLang();
const fileStore = useFileStore();
const { createFileOrFolder, renameFileOrFolder } = fileStore;

const showModal = ref(false);
const modalTitle = ref('');
const saveLoading = ref(false);
const selectedFileRef = ref<PathInfo>();

const defaultFormData = { path: '' };
const formData = ref<{ path: string }>(cloneDeep(defaultFormData));

const formId = useId();
const failure = ref('');
const command = ref<ContextMenuAction>();

const cleanUp = () => {
  formData.value = cloneDeep(defaultFormData);
  modalTitle.value = '';
};

const openModal = (action: ContextMenuAction, selectedFile?: PathInfo) => {
  cleanUp();
  selectedFileRef.value = selectedFile;
  command.value = action;
  failure.value = '';
  if (action === ContextMenuAction.CONTEXT_MENU_ACTION_NEW_FOLDER) {
    modalTitle.value = lang.t('file.newFolder');
  } else if (action === ContextMenuAction.CONTEXT_MENU_ACTION_NEW_FILE) {
    modalTitle.value = lang.t('file.newFile');
  } else if (action === ContextMenuAction.CONTEXT_MENU_ACTION_RENAME) {
    modalTitle.value = lang.t('file.rename');
    formData.value.path = selectedFile?.name ?? '';
  }
  showModal.value = true;
};

const closeModal = () => {
  cleanUp();
  showModal.value = false;
};

const validationPassed = computed(() => validWorkspaceName(formData.value.path));

const submitNewFile = async () => {
  if (!validationPassed.value || saveLoading.value) return;
  const name = formData.value.path.trim();
  try {
    saveLoading.value = true;
    failure.value = '';
    if (command.value === ContextMenuAction.CONTEXT_MENU_ACTION_NEW_FILE) {
      await createFileOrFolder(ToolBarAction.ADD_DOCUMENT, name);
    } else if (command.value === ContextMenuAction.CONTEXT_MENU_ACTION_NEW_FOLDER) {
      await createFileOrFolder(ToolBarAction.ADD_FOLDER, name);
    } else if (
      command.value === ContextMenuAction.CONTEXT_MENU_ACTION_RENAME &&
      selectedFileRef.value
    ) {
      const old = selectedFileRef.value.path;
      const folder = old.slice(0, Math.max(old.lastIndexOf('/'), old.lastIndexOf('\\')) + 1);
      await renameFileOrFolder(old, folder + name);
    }
    closeModal();
  } catch (e) {
    failure.value = e instanceof Error ? e.message : String(e);
  } finally {
    saveLoading.value = false;
  }
};

defineExpose({ showModal: openModal });
</script>

<style scoped>
.modal-content {
  padding: 1rem 0;
}
</style>
