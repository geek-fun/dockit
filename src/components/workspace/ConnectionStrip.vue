<script setup lang="ts">
import { computed, nextTick, ref, watch, onBeforeUnmount } from 'vue';
import { useResizeObserver } from '@vueuse/core';
import { TabsList, TabsTrigger } from 'radix-vue';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Ellipsis,
  ChevronDown,
  FileCode,
  House,
  LoaderCircle,
  Plus,
  Save,
  X,
} from '@lucide/vue';
import { useI18n } from 'vue-i18n';
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from '@/components/ui/context-menu';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { compactTouch } from '@/mobile/viewport';
import { isMobile } from '@/mobile/platform';
import { type WorkspacePanel, type CloseScope, isPanelDirty, isSearchConnection } from '@/store';
import { getDbIcon } from '.';

const props = defineProps<{ panels: WorkspacePanel[]; active: number; creating: boolean }>();
const emit = defineEmits<{
  close: [id: number, scope: CloseScope];
  move: [id: number, index: number];
  select: [id: number];
  create: [];
  save: [id: number];
}>();
const { t } = useI18n();
const root = ref<HTMLElement>();
const track = ref<HTMLElement>();
const listOpen = ref(false);
const expanded = ref<number>();
const picker = ref<HTMLElement>();
watch(
  listOpen,
  open => {
    expanded.value = undefined;
    if (open)
      nextTick(() =>
        picker.value?.querySelector('[data-selected=true]')?.scrollIntoView({ block: 'nearest' }),
      );
  },
  { flush: 'post' },
);
const overflow = ref(false);
const small = ref(false);
const collapsed = computed(() => compactTouch.value || small.value);
const items = computed(() => props.panels.slice(1));
const current = computed(() => props.panels.find(p => p.id === props.active));
const title = (panel: WorkspacePanel) => {
  const c = panel.connection;
  const target = c && isSearchConnection(c) ? c.activeIndex?.index : panel.activeTable;
  const db =
    c?.type === 'MONGODB'
      ? panel.needsDatabaseSelection
        ? t('editor.mongo.selectDatabase')
        : c.activeDatabase || c.database
      : '';
  return [c?.name, db, target].filter(Boolean).join(' / ');
};
const filename = (name: string) => name.split(/[\\/]/).pop() || name;
const compactName = computed(() => {
  const fullName = filename(current.value?.name ?? '');
  return small.value ? fullName.replace(/\.(search|mongo|partiql)$/i, '') || fullName : fullName;
});
const label = (panel: WorkspacePanel) =>
  [
    panel.name,
    title(panel),
    panel.running ? t('dialogOps.executing') : '',
    isPanelDirty(panel) ? t('workspace.unsaved') : '',
    panel.saveError,
  ]
    .filter(Boolean)
    .join(' · ');
const measure = () => {
  const host = root.value?.parentElement;
  if (!host?.clientWidth) return;
  small.value = host.clientWidth < (isMobile ? 320 : 242);
  const el = track.value;
  if (el && !collapsed.value) overflow.value = el.scrollWidth > el.clientWidth + 1;
};
const reveal = (el?: HTMLElement | null) => {
  const rail = track.value;
  const target = el ?? rail?.querySelector<HTMLElement>('[data-selected=true]');
  if (!rail || !target) return;
  const bounds = rail.getBoundingClientRect();
  const tab = target.getBoundingClientRect();
  rail.scrollLeft += Math.min(tab.left - bounds.left, 0) + Math.max(tab.right - bounds.right, 0);
};
const refresh = () => {
  measure();
  nextTick(() => reveal());
};
let resizeFrame = 0;
const scheduleMeasure = () => {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    refresh();
  });
};
useResizeObserver(
  computed(() => root.value?.parentElement),
  scheduleMeasure,
);
useResizeObserver(track, scheduleMeasure);
watch(
  () => [props.active, items.value.map(p => p.name).join(), collapsed.value],
  () => {
    if (!items.value.length) listOpen.value = false;
    refresh();
  },
  { flush: 'post' },
);
const focusSelected = () =>
  nextTick(() =>
    root.value?.querySelector<HTMLElement>('[aria-selected=true]')?.focus({ preventScroll: true }),
  );
defineExpose({ focusSelected });
const openList = () => {
  if (items.value.length) listOpen.value = true;
};
const select = (id: number) => {
  emit('select', id);
  listOpen.value = false;
  focusSelected();
};
const close = (id: number, scope: CloseScope = 'one') => emit('close', id, scope);
const wheel = (event: WheelEvent) => {
  if (
    !track.value ||
    !overflow.value ||
    Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
    event.ctrlKey
  )
    return;
  event.preventDefault();
  track.value.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 20 : 1);
};
const drag = ref<{ id: number; index: number; from: number }>();
let endDrag: (() => void) | undefined;
// Radix normally selects on mouse down. Wait for a click so reordering never mounts another editor.
let dragged = false;
const deferSelection = (event: MouseEvent) => {
  if (event.button === 0 && !event.ctrlKey) event.stopImmediatePropagation();
};
const activate = (event: MouseEvent, id: number) => {
  if (!event.ctrlKey && (!event.detail || !dragged) && props.active !== id) emit('select', id);
};
const startDrag = (event: PointerEvent, id: number, from: number) => {
  dragged = false;
  if (
    event.ctrlKey ||
    event.button !== 0 ||
    event.pointerType === 'touch' ||
    items.value.length < 2
  )
    return;
  endDrag?.();
  const rail = track.value;
  if (!rail) return;
  let frame = 0;
  let x = event.clientX;
  let y = event.clientY;
  const update = () => {
    const r = rail.getBoundingClientRect();
    const distance = x < r.left + 22 ? -9 : x > r.right - 22 ? 9 : 0;
    if (distance) rail.scrollLeft += distance;
    const siblings = [...rail.querySelectorAll<HTMLElement>('[data-tab-id]')].filter(
      el => Number(el.dataset.tabId) !== id,
    );
    const index =
      siblings.filter(el => {
        const box = el.getBoundingClientRect();
        return x > box.left + box.width / 2;
      }).length + 1;
    dragged = true;
    drag.value = { id, from, index };
    frame = distance ? requestAnimationFrame(update) : 0;
  };
  const move = (e: PointerEvent) => {
    x = e.clientX;
    y = e.clientY;
    if (!drag.value && Math.abs(x - event.clientX) < 5) return;
    if (!frame) update();
  };
  const cancel = () => {
    if (frame) cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', cancel);
    window.removeEventListener('keydown', key, true);
    drag.value = undefined;
    endDrag = undefined;
  };
  const finish = () => {
    const bounds = rail.getBoundingClientRect();
    if (
      drag.value &&
      y >= bounds.top - 20 &&
      y <= bounds.bottom + 20 &&
      drag.value.index !== from
    ) {
      emit('move', id, drag.value.index);
    }
    cancel();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      cancel();
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', cancel);
  window.addEventListener('keydown', key, true);
  endDrag = cancel;
};
onBeforeUnmount(() => {
  endDrag?.();
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
});
</script>
<template>
  <div
    ref="root"
    class="workspace-strip"
    :class="{ collapsed, 'touch-strip': isMobile, 'is-dragging': drag }"
    @dragstart.prevent
  >
    <TabsList class="tabs-list" :aria-label="t('workspace.all')">
      <TabsTrigger
        value="0"
        class="strip-control home ui-pressable"
        :title="t('workspace.home')"
        :aria-label="t('workspace.home')"
      >
        <House class="size-4" />
      </TabsTrigger>
      <template v-if="collapsed">
        <TabsTrigger
          v-if="current?.id"
          :value="String(active)"
          class="current ui-pressable"
          aria-haspopup="dialog"
          :aria-expanded="listOpen"
          :aria-label="label(current)"
          @click="openList"
        >
          <LoaderCircle v-if="current.running" class="size-4 motion-safe:animate-spin" />
          <component
            :is="current.connection ? getDbIcon(current.connection.type) : FileCode"
            v-else
            class="size-4"
          />
          <span class="name filename" dir="rtl">
            <bdi>{{ compactName }}</bdi>
          </span>
          <span v-if="isPanelDirty(current)" class="dirty" />
          <span class="count">{{ items.length }}</span>
          <ChevronDown class="size-4" />
        </TabsTrigger>
      </template>
      <div v-else ref="track" class="strip-scroll" @wheel="wheel">
        <ContextMenu v-for="(p, i) in items" :key="p.id">
          <ContextMenuTrigger as-child>
            <div
              class="tab-wrap"
              :data-tab-id="p.id"
              :data-selected="p.id === active"
              :class="{
                dragging: drag?.id === p.id,
                before: drag?.index === i + 1 && drag.from > i + 1,
                after: drag?.index === i + 1 && drag.from < i + 1,
              }"
              @auxclick.middle.prevent="close(p.id)"
              @mousedown.middle.prevent
            >
              <TabsTrigger
                :value="String(p.id)"
                class="tab-trigger ui-pressable"
                :title="label(p)"
                :aria-label="label(p)"
                @pointerdown="startDrag($event, p.id, i + 1)"
                @mousedown.capture="deferSelection"
                @click="activate($event, p.id)"
                @focus="reveal(($event.currentTarget as HTMLElement).parentElement)"
              >
                <LoaderCircle v-if="p.running" class="size-3.5 motion-safe:animate-spin" />
                <component
                  :is="p.connection ? getDbIcon(p.connection.type) : FileCode"
                  v-else
                  class="size-3.5"
                />
                <span class="name filename" dir="rtl">
                  <bdi>{{ filename(p.name) }}</bdi>
                </span>
                <span v-if="isPanelDirty(p)" class="dirty" :class="{ failed: p.saveError }" />
              </TabsTrigger>
              <button
                class="strip-close ui-pressable"
                type="button"
                :aria-label="t('common.close') + ' ' + p.name"
                :tabindex="p.id === active ? 0 : -1"
                :disabled="p.saving"
                @click.stop="close(p.id)"
              >
                <LoaderCircle v-if="p.saving" class="size-3.5 motion-safe:animate-spin" />
                <X v-else class="size-3.5" />
              </button>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem :disabled="i === 0" @select="emit('move', p.id, i)">
              {{ t('workspace.moveLeft') }}
            </ContextMenuItem>
            <ContextMenuItem :disabled="i === items.length - 1" @select="emit('move', p.id, i + 2)">
              {{ t('workspace.moveRight') }}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem :disabled="p.saving" @select="close(p.id)">
              {{ t('common.close') }}
            </ContextMenuItem>
            <ContextMenuItem :disabled="items.length === 1" @select="close(p.id, 'others')">
              {{ t('workspace.others') }}
            </ContextMenuItem>
            <ContextMenuItem :disabled="i === items.length - 1" @select="close(p.id, 'right')">
              {{ t('workspace.right') }}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
    </TabsList>
    <button
      v-if="collapsed && !active"
      type="button"
      class="current ui-pressable"
      :disabled="!items.length"
      aria-haspopup="dialog"
      @click="openList"
    >
      <span class="name">
        {{ items.length ? t('workspace.count', { count: items.length }) : t('workspace.home') }}
      </span>
      <ChevronDown v-if="items.length" class="size-4" />
    </button>
    <button
      v-if="!collapsed && items.length"
      class="strip-control list-trigger ui-pressable"
      :aria-label="t('workspace.all')"
      :title="t('workspace.all')"
      aria-haspopup="dialog"
      :aria-expanded="listOpen"
      @click="openList"
    >
      <span v-if="overflow" class="count">{{ items.length }}</span>
      <ChevronDown class="size-4" />
    </button>
    <button
      class="strip-control create ui-pressable"
      :aria-label="t('workspace.newQuery')"
      :title="t('workspace.newQuery')"
      :disabled="creating"
      @click="emit('create')"
    >
      <LoaderCircle v-if="creating" class="size-4 motion-safe:animate-spin" />
      <Plus v-else class="size-4" />
    </button>
    <Dialog v-model:open="listOpen">
      <DialogContent
        class="tab-picker max-w-[520px]"
        surface="sheet"
        @close-auto-focus.prevent="focusSelected"
      >
        <DialogHeader>
          <DialogTitle>{{ t('workspace.all') }} · {{ items.length }}</DialogTitle>
        </DialogHeader>
        <div ref="picker" class="picker-list">
          <div
            v-for="(p, i) in items"
            :key="p.id"
            class="picker-row"
            :class="{ expanded: expanded === p.id }"
            :data-selected="p.id === active"
          >
            <button class="picker-name ui-pressable" @click="select(p.id)">
              <component
                :is="p.connection ? getDbIcon(p.connection.type) : FileCode"
                class="size-4"
              />
              <span class="min-w-0 flex-1">
                <strong class="font-medium">{{ p.name }}</strong>
                <small v-if="title(p)" class="block text-xs text-muted-foreground">
                  {{ title(p) }}
                </small>
                <small v-if="isPanelDirty(p)" class="block text-xs text-warning-text">
                  {{ p.saveError || t('workspace.unsaved') }}
                </small>
              </span>
              <Check v-if="p.id === active" class="size-4 text-primary" />
            </button>
            <button
              class="strip-control"
              :aria-expanded="expanded === p.id"
              :aria-label="t('dialogOps.moreActions') + ' ' + p.name"
              @click="expanded = expanded === p.id ? undefined : p.id"
            >
              <Ellipsis class="size-4" />
            </button>
            <button
              class="strip-control"
              :aria-label="t('common.close') + ' ' + p.name"
              :disabled="p.saving"
              @click="close(p.id)"
            >
              <X class="size-4" />
            </button>
            <div v-if="expanded === p.id" class="picker-actions">
              <template v-if="items.length > 1">
                <button :disabled="!i" @click="emit('move', p.id, i)">
                  <ArrowLeft class="size-3.5" />
                  {{ t('workspace.moveLeft') }}
                </button>
                <button :disabled="i === items.length - 1" @click="emit('move', p.id, i + 2)">
                  {{ t('workspace.moveRight') }}
                  <ArrowRight class="size-3.5" />
                </button>
                <button @click="close(p.id, 'others')">{{ t('workspace.others') }}</button>
                <button :disabled="i === items.length - 1" @click="close(p.id, 'right')">
                  {{ t('workspace.right') }}
                </button>
              </template>
              <button
                class="save-tab"
                :disabled="p.saving || (!!p.file && !isPanelDirty(p) && !p.saveError)"
                @click="emit('save', p.id)"
              >
                <LoaderCircle v-if="p.saving" class="size-3.5 motion-safe:animate-spin" />
                <Save v-else class="size-3.5" />
                {{
                  t(
                    p.file && !isPanelDirty(p) && !p.saveError
                      ? 'workspace.saved'
                      : 'dialogOps.save',
                  )
                }}
              </button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
<style scoped>
.workspace-strip,
.tabs-list,
.strip-scroll,
.tab-wrap,
.tab-trigger,
.current,
.strip-control,
.strip-close,
.picker-name,
.picker-row,
.picker-actions {
  display: flex;
  align-items: center;
  min-width: 0;
}
.workspace-strip {
  --action: 32px;
  --close: 24px;
  max-width: 100%;
  height: 100%;
  gap: 4px;
  user-select: none;
  color: hsl(var(--muted-foreground));
  font-size: var(--font-size-body);
}
.workspace-strip.touch-strip {
  --action: 44px;
  --close: 44px;
}
.workspace-strip.collapsed {
  width: 100%;
}
.tabs-list {
  gap: 4px;
  max-width: 100%;
  height: 100%;
}
.collapsed .tabs-list:has(.current),
.current {
  flex: 1;
}
.strip-scroll {
  gap: 3px;
  overflow: auto hidden;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  padding-block: 2px;
}
.strip-scroll::-webkit-scrollbar {
  display: none;
}
.strip-control,
.strip-close,
.tab-trigger,
.current,
.picker-name,
.picker-actions button {
  background: transparent;
  border: 0;
  color: inherit;
  cursor: pointer;
  outline-offset: -2px;
  transition:
    background-color 0.12s,
    color 0.12s;
}
.strip-control,
.strip-close {
  height: var(--action, 32px);
  min-width: var(--action, 32px);
  justify-content: center;
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 6px;
  gap: 3px;
}
.tab-wrap,
.current {
  height: var(--action);
  border-radius: 7px;
  position: relative;
}
.tab-wrap {
  flex: none;
  min-width: 112px;
  max-width: min(240px, 100%);
}
.tab-trigger,
.current {
  height: var(--action);
  gap: 7px;
  flex: 1;
  padding: 0 4px 0 10px;
  text-align: start;
  border-radius: 6px;
}
.tab-trigger {
  cursor: grab;
}
.strip-close {
  height: var(--close);
  min-width: var(--close);
  margin-inline-end: 4px;
  border-radius: 5px;
  color: hsl(var(--muted-foreground));
}
.current {
  padding-inline: 10px;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.filename {
  text-align: left;
}
.count {
  font-size: var(--font-size-dense);
  font-variant-numeric: tabular-nums;
}
.dirty {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: hsl(var(--warning));
  flex-shrink: 0;
}
.dirty.failed {
  background: hsl(var(--destructive));
}
.tab-trigger :deep(svg),
.current :deep(svg),
.picker-name :deep(svg) {
  flex-shrink: 0;
}
.tab-wrap:hover,
.strip-control:hover:not(:disabled),
.current:hover:not(:disabled),
.picker-row:hover {
  color: hsl(var(--foreground));
  background: hsl(var(--muted));
}
.strip-close:hover,
.picker-actions button:hover {
  background: hsl(var(--foreground) / 0.1);
  color: hsl(var(--foreground));
}
.workspace-strip [data-selected='true'],
.workspace-strip [aria-selected='true'].home,
.workspace-strip .current[aria-selected='true'],
.picker-row[data-selected='true'] {
  color: hsl(var(--primary-action));
  background: hsl(var(--primary) / 0.105);
  font-weight: 500;
}
.strip-control:disabled,
.strip-close:disabled {
  cursor: default;
  opacity: 0.42;
}
.current:disabled {
  cursor: default;
}
.workspace-strip button:focus-visible,
.tab-picker button:focus-visible {
  outline: 2px solid hsl(var(--ring));
  outline-offset: -2px;
}
.workspace-strip button:active:not(:disabled),
.tab-picker button:active:not(:disabled) {
  background: hsl(var(--primary) / 0.18);
}
.dragging {
  opacity: 0.6;
}
.is-dragging * {
  cursor: grabbing;
}
.before:before,
.after:after {
  content: '';
  position: absolute;
  top: 3px;
  bottom: 3px;
  width: 2px;
  border-radius: 2px;
  background: hsl(var(--primary));
}
.before:before {
  left: -2px;
}
.after:after {
  right: -2px;
}
.picker-list {
  overflow: auto;
  max-height: min(60vh, 520px);
  overscroll-behavior: contain;
}
.picker-row {
  flex-wrap: wrap;
  gap: 2px;
  border-radius: 6px;
  padding: 4px;
  font-size: var(--font-size-body);
}
.picker-name {
  flex: 1;
  gap: 8px;
  padding: 6px;
  text-align: start;
  overflow-wrap: anywhere;
}
.picker-actions {
  width: 100%;
  gap: 4px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-top: 1px solid hsl(var(--border));
  padding-top: 4px;
}
.picker-actions button {
  display: flex;
  gap: 4px;
  align-items: center;
  justify-content: center;
}
.picker-actions .save-tab {
  grid-column: span 2;
}
.picker-actions button:not(:disabled):hover,
.picker-actions button:not(:disabled):active {
  background: hsl(var(--accent));
  color: hsl(var(--accent-foreground));
}
.picker-actions button:disabled {
  opacity: 0.45;
}
.picker-row.expanded {
  box-shadow: inset 0 0 0 1px hsl(var(--border));
}
.picker-row [aria-expanded='true'] {
  background: hsl(var(--foreground) / 0.08);
}
.picker-actions button {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  border-radius: 4px;
  padding: 4px 6px;
  min-height: 28px;
}
:global(.touch-app .tab-picker) {
  --action: 44px;
}
:global(.touch-app .tab-picker .picker-actions button),
:global(.touch-app .tab-picker .picker-name) {
  min-height: 44px;
}
@media (prefers-reduced-motion: reduce) {
  .workspace-strip *,
  .tab-picker * {
    transition: none;
  }
}
</style>
