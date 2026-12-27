<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { LoaderCircle } from '@lucide/vue';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { type WorkspacePanel, type CloseScope, isPanelDirty, useTabStore } from '@/store';

const tabs = useTabStore();
const { t } = useI18n();
const emit = defineEmits<{ closed: [] }>();
const snapshot = (panel: WorkspacePanel) => ({
  content: panel.content,
  owner: panel.workspaceOwner,
  version: panel.editVersion,
});
type Review = {
  anchor: WorkspacePanel;
  targets: WorkspacePanel[];
  review: WorkspacePanel[];
  versions: Map<WorkspacePanel, ReturnType<typeof snapshot>>;
};
const request = shallowRef<Review>();
const decisions = ref<Record<number, boolean>>({});
const error = ref('');
const busy = ref(false);
const single = computed(() => request.value?.review.length === 1);
const dismiss = () => {
  if (!busy.value) request.value = undefined;
};
const refreshReview = (group: Review) => {
  const changed = group.targets.filter(panel => {
    if (!isPanelDirty(panel)) return false;
    const seen = group.versions.get(panel);
    return (
      !seen ||
      seen.owner !== panel.workspaceOwner ||
      seen.content !== panel.content ||
      seen.version !== panel.editVersion
    );
  });
  if (!changed.length) return false;
  changed.forEach(panel => {
    group.versions.set(panel, snapshot(panel));
    decisions.value[panel.id] = true;
  });
  request.value = { ...group, review: group.targets.filter(p => group.versions.has(p)) };
  return true;
};
const apply = async (discard = false) => {
  const group = request.value;
  if (!group || busy.value) return;
  if (refreshReview(group)) {
    error.value = t('workspace.changed');
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    await tabs.closeGroup(
      group.targets,
      group.anchor,
      discard
        ? []
        : group.review.filter(p => decisions.value[p.id] && isPanelDirty(p)).map(p => p.id),
    );
    request.value = undefined;
    await nextTick();
    emit('closed');
  } catch (e) {
    if (request.value === group) refreshReview(group);
    error.value = (e as { details?: string }).details || String(e);
  } finally {
    busy.value = false;
  }
};
const start = (id: number, scope: CloseScope) => {
  const anchor = tabs.panels.find(p => p.id === id);
  const targets = tabs.closeTargets(id, scope);
  if (!anchor || !targets.length || busy.value || targets.some(p => p.saving)) return;
  const review = targets.filter(isPanelDirty);
  decisions.value = Object.fromEntries(review.map(p => [p.id, true]));
  error.value = '';
  request.value = { anchor, targets, review, versions: new Map(review.map(p => [p, snapshot(p)])) };
  if (!review.length) void apply();
};
watch(
  () => tabs.panels,
  panels => {
    if (request.value?.targets.some(p => !panels.includes(p))) request.value = undefined;
  },
);
defineExpose({ start });
</script>
<template>
  <Dialog
    :open="!!request && (!!request.review.length || !!error)"
    @update:open="
      value => {
        if (!value) dismiss();
      }
    "
  >
    <DialogContent
      :surface="single ? 'confirm' : 'page'"
      :busy="busy"
      :show-close="!busy"
      class="sm:max-w-[520px]"
    >
      <DialogHeader>
        <DialogTitle class="pr-6">{{ t('workspace.review') }}</DialogTitle>
      </DialogHeader>
      <div v-if="request" class="overflow-y-auto max-h-[50vh] divide-y divide-border">
        <div
          v-for="p in request.review"
          :key="p.id"
          class="flex flex-wrap gap-2 items-center justify-between py-2 text-sm"
        >
          <div class="min-w-0 break-all">
            {{ p.name }}
            <span v-if="p.connection" class="block text-xs text-muted-foreground">
              {{ p.connection.name }}
            </span>
          </div>
          <template v-if="!single">
            <span v-if="!isPanelDirty(p)" class="text-primary">{{ t('workspace.saved') }}</span>
            <div v-else class="flex gap-1" role="group" :aria-label="p.name">
              <Button
                v-for="save in [true, false]"
                :key="String(save)"
                :variant="decisions[p.id] === save ? 'secondary' : 'ghost'"
                size="sm"
                :class="{ 'ring-1 ring-inset ring-primary': decisions[p.id] === save }"
                :aria-pressed="decisions[p.id] === save"
                :disabled="busy"
                @click="decisions[p.id] = save"
              >
                {{ t(save ? 'dialogOps.save' : 'workspace.discard') }}
              </Button>
            </div>
          </template>
          <span v-if="p.saveError && !single" class="text-xs text-destructive break-all w-full">
            {{ p.saveError }}
          </span>
        </div>
      </div>
      <p v-if="error" role="alert" class="text-sm text-destructive break-all">{{ error }}</p>
      <DialogFooter class="flex-wrap gap-y-2">
        <Button variant="outline" :disabled="busy" @click="dismiss">
          {{ t('dialogOps.cancel') }}
        </Button>
        <Button v-if="single" variant="destructive" :disabled="busy" @click="apply(true)">
          {{ t('workspace.discard') }}
        </Button>
        <Button :disabled="busy" @click="apply()">
          <LoaderCircle v-if="busy" class="size-4 motion-safe:animate-spin mr-2" />
          {{ t(single ? 'dialogOps.save' : 'workspace.apply') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
