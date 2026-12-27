<script setup lang="ts">
import { ref, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Menu, UserRound, Check } from '@lucide/vue';
import { open } from '@tauri-apps/plugin-shell';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { mainRoutes, utilityRoutes } from '@/common/workspace';
import { openAccount } from '@/mobile/account';
import { useUserStore, useImportExportStore } from '@/store';
import type { UtilityPanel } from './app-utility-buttons.vue';

const props = defineProps<{ disableAssistant: boolean }>();
const emit = defineEmits<{ toggle: [panel: UtilityPanel] }>();
const { t } = useI18n();
const account = useUserStore();
const tasks = useImportExportStore();
const route = useRoute();
const router = useRouter();
const expanded = ref(false);
const run = async (action: () => unknown) => {
  expanded.value = false;
  await nextTick();
  action();
};
const navigate = (path: string) =>
  run(() => {
    if (!path) return open('https://github.com/geek-fun/dockit');
    if (path === '/connect' && route.name === 'Connect') return;
    if (route.path !== path) return router.push(path);
  });
</script>
<template>
  <Dialog v-model:open="expanded">
    <DialogTrigger as-child>
      <Button
        id="workspace-menu"
        variant="ghost"
        size="icon"
        class="shrink-0 relative"
        :aria-label="t('workspace.menu')"
      >
        <Menu class="size-5" />
        <span
          v-if="tasks.runningTaskCount"
          class="absolute top-1 right-1 h-2 w-2 bg-primary rounded-full"
        />
      </Button>
    </DialogTrigger>
    <DialogContent surface="sheet" class="mobile-navigation">
      <DialogHeader>
        <DialogTitle>{{ t('workspace.menu') }}</DialogTitle>
      </DialogHeader>
      <nav class="grid grid-cols-2 gap-1">
        <Button
          v-for="item in [...mainRoutes, ...utilityRoutes]"
          :key="item.id"
          variant="ghost"
          :aria-current="item.path && route.path.startsWith(item.path) ? 'page' : undefined"
          @click="navigate(item.path)"
        >
          <span class="size-4 shrink-0" :class="item.iconClass" />
          {{ t(`aside.${item.name}`) }}
          <Check
            v-if="item.path && route.path.startsWith(item.path)"
            class="size-3.5 shrink-0 ml-auto"
          />
        </Button>
      </nav>
      <div class="border-t border-border pt-1 grid gap-1">
        <Button
          variant="ghost"
          :disabled="props.disableAssistant"
          @click="run(() => emit('toggle', 'chat-bot'))"
        >
          <span class="i-carbon-chat-bot size-4" />
          {{ t('aside.chatBot') }}
        </Button>
        <small v-if="props.disableAssistant" class="text-xs text-muted-foreground px-2">
          {{ t('aside.chatBotInDataStudio') }}
        </small>
        <Button variant="ghost" @click="run(() => emit('toggle', 'task-manager'))">
          <span class="i-carbon-task size-4" />
          {{ t('aside.taskManager') }}
          <span v-if="tasks.runningTaskCount">{{ tasks.runningTaskCount }}</span>
        </Button>
        <Button
          variant="ghost"
          @click="run(() => openAccount(account.isLoggedIn ? 'manage' : 'login'))"
        >
          <UserRound class="size-4" />
          {{ account.isLoggedIn ? account.displayName : t('aside.user') }}
        </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
<style scoped>
.mobile-navigation button:not(.dialog-close-button) {
  justify-content: flex-start;
  gap: 8px;
  padding-inline: 8px;
  white-space: normal;
  height: auto;
  overflow-wrap: anywhere;
  text-align: start;
}
.mobile-navigation [aria-current='page'] {
  color: hsl(var(--primary));
  background: hsl(var(--primary) / 0.1);
}
</style>
