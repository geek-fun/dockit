<template>
  <div class="tool-bar-container" :class="{ touch: isMobile }">
    <Button
      v-if="parentPath"
      data-navigation-back
      variant="ghost"
      size="icon"
      :aria-label="$t('workspace.back')"
      @click="up"
    >
      <span class="i-carbon-arrow-left size-5" />
    </Button>
    <TooltipProvider>
      <Tooltip v-for="toolBar in toolBarList" :key="toolBar.id">
        <TooltipTrigger as-child>
          <Button
            :aria-label="toolBar.title"
            variant="ghost"
            size="icon"
            class="tool-bar-item"
            @click="handleToolBarAction(toolBar.id)"
          >
            <span :class="[toolBar.iconClass, 'size-4']" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {{ toolBar.title }}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
    <path-breadcrumb />
    <div class="sort-container">
      <Select v-model="sortBy" @update:model-value="handleSortChange">
        <SelectTrigger class="w-[140px] h-8">
          <SelectValue :placeholder="$t('file.sortBy.name')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="option in sortOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
    <new-file-dialog ref="newFileDialogRef" />
  </div>
</template>

<script setup lang="ts">
import { useMessageService } from '@/composables';
import { Button } from '@/components/ui/button';
import { isMobile } from '@/mobile/platform';
import { ContextMenuAction, SortBy, ToolBarAction, useFileStore } from '../../../store';
import { useLang } from '../../../lang';
import NewFileDialog from './new-file-dialog.vue';
import PathBreadcrumb from '../../../components/path-breadcrumb.vue';
import { storeToRefs } from 'pinia';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const fileStore = useFileStore();
const messages = useMessageService();
const up = async () => {
  if (parentPath.value)
    await fileStore.changeDirectory(parentPath.value).catch(error => messages.error(String(error)));
};
const { selectDirectory, setSortBy } = fileStore;
const { sortBy, activePath } = storeToRefs(fileStore);
const parentPath = computed(() => {
  const path = activePath.value?.path;
  if (!isMobile || !path || !path.includes('/.dockit/')) return;
  return path.slice(0, path.lastIndexOf('/'));
});

const lang = useLang();

const newFileDialogRef = ref();

const sortOptions = computed(() => [
  { label: lang.t('file.sortBy.name'), value: SortBy.NAME },
  { label: lang.t('file.sortBy.dateModified'), value: SortBy.DATE },
  { label: lang.t('file.sortBy.size'), value: SortBy.SIZE },
]);

const toolBarList = computed(() =>
  [
    {
      id: ToolBarAction.ADD_DOCUMENT,
      iconClass: 'i-carbon-document-add',
      title: lang.t('file.newFile'),
    },
    {
      id: ToolBarAction.ADD_FOLDER,
      iconClass: 'i-carbon-folder-add',
      title: lang.t('file.newFolder'),
    },
    {
      id: ToolBarAction.OPEN_FOLDER,
      iconClass: 'i-carbon-folder-open',
      title: lang.t('file.open'),
    },
  ].filter(item => !isMobile || item.id !== ToolBarAction.OPEN_FOLDER),
);

const handleToolBarAction = async (id: ToolBarAction) => {
  if (id === ToolBarAction.ADD_DOCUMENT) {
    newFileDialogRef.value.showModal(ContextMenuAction.CONTEXT_MENU_ACTION_NEW_FILE);
  } else if (id === ToolBarAction.ADD_FOLDER) {
    newFileDialogRef.value.showModal(ContextMenuAction.CONTEXT_MENU_ACTION_NEW_FOLDER);
  } else if (id === ToolBarAction.OPEN_FOLDER) {
    await selectDirectory();
  }
};

const handleSortChange = (value: string) => {
  setSortBy(value as SortBy);
};
</script>

<style scoped>
.tool-bar-container {
  height: var(--tool-bar-height);
  width: 100%;
  display: flex;
  align-items: center;
  border-bottom: 1px solid hsl(var(--border));
}

.tool-bar-item {
  margin-inline: 2px;
  color: hsl(var(--muted-foreground));
  flex-shrink: 0;
}
.touch {
  height: auto;
  flex-wrap: wrap;
  padding: 4px 8px;
  gap: 4px;
}
.touch > button {
  width: 44px;
  height: 44px;
  margin: 0;
}
.touch .sort-container {
  margin-right: 0;
}
.touch .sort-container button {
  min-height: 44px;
  width: 128px;
}
.touch :deep(.tool-bar-path-breadcrumb) {
  flex-basis: 100%;
  order: 3;
  min-width: 0;
  border-top: 1px solid hsl(var(--border));
}
.sort-container {
  margin-left: auto;
  margin-right: 10px;
}
</style>
