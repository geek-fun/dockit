<template>
  <div
    ref="fileListRef"
    class="file-list-container"
    tabindex="-1"
    @contextmenu.prevent="!isMobile && showContextMenu($event, undefined)"
  >
    <ScrollArea class="h-full">
      <div class="grid-container" :class="{ touch: isMobile }">
        <div v-for="(file, index) in sortedFileList" :key="file.path" class="file-row">
          <div
            :class="getClass(file)"
            class="focus-visible:ring-2 focus-visible:ring-primary focus:outline-none"
            role="button"
            tabindex="0"
            :aria-pressed="activeRef?.path === file.path"
            @click="handleClick(isMobile ? ClickType.DOUBLE : ClickType.SINGLE, file)"
            @dblclick="!isMobile && handleClick(ClickType.DOUBLE, file)"
            @pointermove="handleTilePointerMove"
            @pointerleave="handleTilePointerLeave"
            @keydown.enter="handleClick(ClickType.DOUBLE, file)"
            @keydown.space.prevent="handleClick(ClickType.SINGLE, file)"
            @keydown.right.prevent="focusFileNode(index + 1)"
            @keydown.left.prevent="focusFileNode(index - 1)"
            @keydown.down.prevent="focusFileNode(index + getGridColumns())"
            @keydown.up.prevent="focusFileNode(index - getGridColumns())"
            @keydown.shift.f10.prevent="
              isMobile ? showActions(file) : openContextMenuForKeyboard($event, file)
            "
            @contextmenu.prevent.stop="isMobile ? showActions(file) : showContextMenu($event, file)"
          >
            <div class="file-icon">
              <FileTypeIcon
                :kind="resolveFileIconKind(file.name, file.type === PathTypeEnum.FOLDER)"
                :size="isMobile ? 32 : 48"
              />
            </div>
            <div class="file-info">
              <span class="file-item-name">{{ file.name }}</span>
              <span v-if="file.lastModified" class="file-item-meta">
                {{ formatDate(file.lastModified) }}
              </span>
              <span
                v-if="file.type === PathTypeEnum.FILE && file.size !== undefined"
                class="file-item-meta"
              >
                {{ formatSize(file.size) }}
              </span>
            </div>
          </div>
          <Button
            v-if="isMobile"
            variant="ghost"
            size="icon"
            class="size-11 shrink-0"
            :aria-label="$t('dialogOps.moreActions') + ' ' + file.name"
            @click="showActions(file)"
          >
            <span class="i-carbon-overflow-menu-horizontal size-5" />
          </Button>
        </div>
        <Dialog v-if="isMobile" v-model:open="actionsOpen">
          <DialogContent surface="sheet">
            <DialogHeader>
              <DialogTitle class="break-all pr-6">{{ selectedFile?.name }}</DialogTitle>
            </DialogHeader>
            <Button
              v-for="item in actions"
              :key="item.action"
              variant="ghost"
              class="justify-start gap-3"
              :class="{
                'text-destructive-text':
                  item.action === ContextMenuAction.CONTEXT_MENU_ACTION_DELETE,
              }"
              @click="handleContextMenu(item.action)"
            >
              <span :class="[item.icon, 'size-4']" />
              {{ item.label }}
            </Button>
          </DialogContent>
        </Dialog>
        <context-menu
          v-if="contextMenuVisible"
          :position="contextMenuPosition"
          :file="selectedFile"
          @context-menu-action-emit="handleContextMenu"
          @close="closeContextMenu"
        />
        <new-file-dialog ref="newFileDialogRef" />
      </div>
    </ScrollArea>
  </div>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { ContextMenuAction, useFileStore } from '../../../store';
import { useLang } from '../../../lang';
import ContextMenu from './context-menu.vue';
import NewFileDialog from './new-file-dialog.vue';
import { PathInfo, PathTypeEnum } from '../../../datasources';
import prettyBytes from 'pretty-bytes';
import { isSupportedQueryFile, resolveFileIconKind } from '@/common';
import FileTypeIcon from '@/components/file-type-icon.vue';
import { useDialogService, useMessageService } from '@/composables';
import { ScrollArea } from '@/components/ui/scroll-area';

const router = useRouter();
const message = useMessageService();
const dialog = useDialogService();
const lang = useLang();
const fileStore = useFileStore();
const { deleteFileOrFolder, changeDirectory } = fileStore;
const { sortedFileList } = storeToRefs(fileStore);

const activeRef = ref<PathInfo>();

const isSupportedFile = (path: string): boolean => isSupportedQueryFile(path);

const handleTilePointerMove = (event: PointerEvent) => {
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const nx = (event.clientX - rect.left) / rect.width - 0.5;
  const ny = (event.clientY - rect.top) / rect.height - 0.5;
  target.style.setProperty('--file-sheen-x', `${(nx * 14).toFixed(1)}px`);
  target.style.setProperty('--file-sheen-y', `${(ny * 10).toFixed(1)}px`);
};

const handleTilePointerLeave = (event: PointerEvent) => {
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return;
  target.style.setProperty('--file-sheen-x', '0px');
  target.style.setProperty('--file-sheen-y', '0px');
};

enum ClickType {
  SINGLE = 'SINGLE',
  DOUBLE = 'DOUBLE',
}

const formatDate = (date: Date | null | undefined): string => {
  if (!date) return '';
  const d = new Date(date);
  return (
    d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  );
};

const formatSize = (size: number): string => {
  return prettyBytes(size);
};

const handleClick = async (type: ClickType, file: PathInfo) => {
  activeRef.value = file;
  if (type === ClickType.DOUBLE) {
    if (file.type === PathTypeEnum.FOLDER) {
      await changeDirectory(file.path).catch(error => message.error(String(error)));
    } else {
      if (isSupportedFile(file.path)) {
        await router.push({ name: 'Connect', params: { filePath: file.path } });
      } else {
        message.error(lang.t('editor.unsupportedFile'), {
          closable: true,
          keepAliveOnHover: true,
          duration: 3600,
        });
      }
    }
  }
};

const fileListRef = ref<HTMLElement>();
const selectedFile = ref<PathInfo>();
const newFileDialogRef = ref();
const contextMenuVisible = ref(false);
const contextMenuPosition = ref({ x: 0, y: 0 });
const actionsOpen = ref(false);
const actions = computed(() => [
  {
    action: ContextMenuAction.CONTEXT_MENU_ACTION_OPEN,
    label: lang.t('file.contextMenu.open'),
    icon: 'i-carbon-launch',
  },
  {
    action: ContextMenuAction.CONTEXT_MENU_ACTION_RENAME,
    label: lang.t('file.contextMenu.rename'),
    icon: 'i-carbon-edit',
  },
  {
    action: ContextMenuAction.CONTEXT_MENU_ACTION_DELETE,
    label: lang.t('file.contextMenu.delete'),
    icon: 'i-carbon-trash-can',
  },
]);
const showActions = (file: PathInfo) => {
  selectedFile.value = file;
  activeRef.value = file;
  actionsOpen.value = true;
};
const previousFocus = ref<HTMLElement | null>(null);

const showContextMenu = (event: MouseEvent, file?: PathInfo) => {
  // Prevent the event from propagating further
  event.stopPropagation();
  previousFocus.value = event.currentTarget as HTMLElement;
  activeRef.value = file;
  selectedFile.value = file;
  contextMenuPosition.value = { x: event.layerX, y: event.layerY };
  contextMenuVisible.value = true;
};

const openContextMenuForKeyboard = (event: KeyboardEvent, file: PathInfo) => {
  previousFocus.value = event.currentTarget as HTMLElement;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  contextMenuPosition.value = { x: rect.left, y: rect.bottom };
  selectedFile.value = file;
  contextMenuVisible.value = true;
};

const closeContextMenu = () => {
  contextMenuVisible.value = false;
  if (previousFocus.value) {
    const el = previousFocus.value;
    nextTick(() => {
      el.focus();
    });
    previousFocus.value = null;
  }
};

const handleClickOutside = (event: MouseEvent) => {
  if (!(event.target as HTMLElement).closest('.context-menu')) {
    closeContextMenu();
  }
};

const handleContextMenu = async (action: ContextMenuAction) => {
  closeContextMenu();
  if (actionsOpen.value) {
    actionsOpen.value = false;
    await nextTick();
  }
  if (action === ContextMenuAction.CONTEXT_MENU_ACTION_OPEN) {
    if (selectedFile.value) await handleClick(ClickType.DOUBLE, selectedFile.value);
  } else if (action === ContextMenuAction.CONTEXT_MENU_ACTION_DELETE) {
    const file = selectedFile.value;
    if (!file) return;
    await nextTick();
    dialog.warning({
      title: lang.t('dialogOps.delete'),
      content: lang.t(
        file.type === PathTypeEnum.FOLDER ? 'file.deleteFolderConfirm' : 'file.deleteFileConfirm',
        { name: file.name },
      ),
      positiveText: lang.t('dialogOps.delete'),
      positivePendingText: lang.t('dialogOps.deleting'),
      focusFallback: () =>
        fileListRef.value?.querySelector<HTMLElement>('.file-item') ?? fileListRef.value ?? null,
      negativeText: lang.t('dialogOps.cancel'),
      onPositiveClick: async () => {
        await deleteFileOrFolder(file);
        message.success(lang.t('dialogOps.deleteSuccess'));
      },
    });
  } else {
    newFileDialogRef.value.showModal(action, selectedFile.value);
  }
};

const getGridColumns = () => {
  const container = document.querySelector('.grid-container');
  if (!container) return 1;
  const gridComputedStyle = window.getComputedStyle(container);
  return gridComputedStyle.getPropertyValue('grid-template-columns').split(' ').length;
};

const focusFileNode = (index: number) => {
  const items = document.querySelectorAll('.file-item');
  if (index >= 0 && index < items.length) {
    (items[index] as HTMLElement)?.focus();
  }
};

const getClass = (file: PathInfo) =>
  activeRef.value?.path === file.path ? 'file-item file-item-active' : 'file-item';

const reload = () => changeDirectory().catch(error => message.error(String(error)));
let returning = false;
onDeactivated(() => {
  returning = true;
});
onActivated(() => {
  if (returning) void reload();
});
void reload();

onMounted(() => {
  document.addEventListener('click', handleClickOutside);
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
});
</script>

<style scoped>
.file-list-container {
  flex: 1;
  height: 0;
  padding-bottom: 10px;
  background-color: hsl(var(--card));
}

.grid-container {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 10px;
  padding: 10px;
}

.file-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 10px 8px 8px;
  cursor: pointer;
  border-radius: 8px;
  transition:
    background-color 160ms ease,
    box-shadow 160ms ease;
}

.file-icon {
  display: flex;
  justify-content: center;
  align-items: center;
  width: 48px;
  height: 48px;
  margin-bottom: 8px;
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.file-info {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  text-align: center;
}

.file-item-name {
  font-size: var(--font-size-body);
  word-break: break-word;
  margin-bottom: 4px;
}

.file-item-meta {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  margin-top: 2px;
}

.file-item:hover,
.file-item:focus-visible {
  background-color: hsl(var(--accent) / 0.72);
  --file-sheen-opacity: 1;
  --file-glow-opacity: 1;
}

.file-item:hover .file-icon,
.file-item:focus-visible .file-icon {
  transform: translateY(-2px);
}

.file-item:active {
  background-color: hsl(var(--accent));
  box-shadow: inset 0 0 0 1px hsl(var(--border));
}

.file-item:active .file-icon {
  transform: translateY(0) scale(0.97);
}

.file-item-active {
  background-color: hsl(var(--accent));
  box-shadow: inset 0 0 0 1px hsl(var(--primary) / 0.45);
  --file-glow-opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .file-item,
  .file-icon {
    transition: none;
  }

  .file-item:hover .file-icon,
  .file-item:focus-visible .file-icon,
  .file-item:active .file-icon {
    transform: none;
  }
}

.file-row {
  display: contents;
}
.touch.grid-container {
  display: block;
  padding: 0 12px;
}
.touch .file-row {
  display: flex;
  align-items: center;
  border-bottom: 1px solid hsl(var(--border));
  padding-block: 4px;
}
.touch .file-item {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: row;
  justify-content: flex-start;
  gap: 12px;
  padding: 8px 4px;
}
.touch .file-icon {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  margin: 0;
}
.touch .file-info {
  align-items: flex-start;
  text-align: start;
  min-width: 0;
}
.touch .file-item-meta {
  font-size: var(--font-size-dense);
}
.touch .file-item-name {
  overflow-wrap: anywhere;
  font-weight: 500;
  margin: 0;
}
</style>
