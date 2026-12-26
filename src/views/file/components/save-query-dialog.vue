<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { ChevronLeft, ChevronRight, Folder, FileText, LoaderCircle } from '@lucide/vue';
import { isSupportedQueryFile } from '@/common';
import { useTabStore, validWorkspaceName } from '@/store';
import { PathTypeEnum, sourceFileApi, type PathInfo } from '@/datasources';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  TaskAction,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const tabs = useTabStore();
const request = computed(() => tabs.saveLocation);
const directory = ref('');
const name = ref('');
const items = ref<PathInfo[]>([]);
const busy = ref(false);
const error = ref('');
const valid = computed(() => validWorkspaceName(name.value));
const proposedName = computed(() => {
  const typed = name.value.trim();
  const suffix = request.value?.filename.match(/\.(search|mongo|partiql)$/i)?.[0];
  return isSupportedQueryFile(typed) || !suffix ? typed : typed + suffix;
});
const folderLabel = computed(
  () => '.dockit' + directory.value.slice(request.value?.root.length ?? 0),
);
const load = async (path: string) => {
  const ticket = request.value;
  if (!ticket || (path !== ticket.root && !path.startsWith(ticket.root + '/'))) return;
  busy.value = true;
  error.value = '';
  try {
    const entries = await sourceFileApi.readDir(path);
    if (ticket !== request.value) return;
    directory.value = path;
    items.value = entries;
  } catch (e) {
    if (ticket === request.value) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (ticket === request.value) busy.value = false;
  }
};
const cancel = () => request.value?.resolve();
const stepBack = () => {
  if (directory.value !== request.value?.root && !busy.value) {
    void load(directory.value.slice(0, directory.value.lastIndexOf('/')));
  } else cancel();
};
const choose = () => {
  if (!valid.value || busy.value || !directory.value || error.value) return;
  request.value?.resolve(directory.value + '/' + proposedName.value);
};
watch(
  request,
  ticket => {
    if (!ticket) return;
    name.value = ticket.filename;
    directory.value = ticket.root;
    items.value = [];
    void load(ticket.root);
  },
  { immediate: true },
);
watch(
  () => tabs.panels,
  panels => {
    if (request.value && !panels.some(p => p.id === request.value?.panelId)) cancel();
  },
);
onBeforeUnmount(cancel);
</script>
<template>
  <Dialog
    :open="!!request"
    @update:open="
      value => {
        if (!value) stepBack();
      }
    "
  >
    <DialogContent v-if="request" surface="page" class="max-w-[520px]">
      <DialogHeader>
        <DialogTitle>{{ $t('workspace.saveQuery') }}</DialogTitle>
      </DialogHeader>
      <form class="grid gap-2" @submit.prevent="choose">
        <label class="text-sm font-medium">
          {{ $t('file.name') }}
          <Input
            v-model="name"
            class="mt-2"
            autocapitalize="off"
            autocomplete="off"
            :spellcheck="false"
            autocorrect="off"
            :aria-invalid="!valid"
          />
        </label>
        <p v-if="!valid" role="alert" class="text-xs text-destructive-text">
          {{ $t('workspace.invalidName') }}
        </p>
        <p
          v-else-if="proposedName !== name.trim()"
          class="text-xs text-muted-foreground break-all"
          aria-live="polite"
        >
          {{ proposedName }}
        </p>
      </form>
      <div class="flex items-center gap-2 border-b border-border pb-2">
        <Button
          v-if="directory !== request.root"
          variant="ghost"
          size="icon"
          class="shrink-0"
          :disabled="busy"
          :aria-label="$t('workspace.back')"
          @click="load(directory.slice(0, directory.lastIndexOf('/')))"
        >
          <ChevronLeft class="size-4" />
        </Button>
        <Folder v-else class="size-4 shrink-0 text-muted-foreground" />
        <span class="flex-1 break-all text-sm font-medium" aria-live="polite">
          {{ folderLabel }}
        </span>
        <LoaderCircle v-if="busy" class="size-4 motion-safe:animate-spin" />
      </div>
      <div v-if="error" role="alert" class="grid gap-2">
        <p class="text-destructive-text break-words text-sm">{{ error }}</p>
        <Button variant="outline" @click="load(directory)">{{ $t('file.open') }}</Button>
      </div>
      <div v-else class="save-files grid gap-1 overflow-y-auto">
        <Button
          v-for="item in items"
          :key="item.path"
          variant="ghost"
          class="h-auto py-2 justify-start gap-3"
          :disabled="busy"
          @click="item.type === PathTypeEnum.FOLDER ? load(item.path) : (name = item.name)"
        >
          <Folder
            v-if="item.type === PathTypeEnum.FOLDER"
            class="size-4 text-muted-foreground shrink-0"
          />
          <FileText v-else class="size-4 text-muted-foreground shrink-0" />
          <span class="flex-1 break-all text-left whitespace-normal">{{ item.name }}</span>
          <ChevronRight
            v-if="item.type === PathTypeEnum.FOLDER"
            class="size-4 text-muted-foreground shrink-0"
          />
        </Button>
      </div>
      <DialogFooter>
        <Button data-task-cancel variant="outline" @click="cancel">
          {{ $t('dialogOps.cancel') }}
        </Button>
        <TaskAction>
          <Button :disabled="busy || !valid || !!error" @click="choose">
            {{ $t('dialogOps.save') }}
          </Button>
        </TaskAction>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
<style scoped>
.save-files {
  max-height: 40vh;
}
[data-mobile-surface='page'] .save-files {
  max-height: none;
  overflow: visible;
}
</style>
