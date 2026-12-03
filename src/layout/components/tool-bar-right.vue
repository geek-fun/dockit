<template>
  <task-manager-box v-if="taskManager.active" id="task-manager-pane" @close="closeTaskManager" />
  <chatbot-box v-if="chatBot.active" />
  <div class="tool-bar-right">
    <TooltipProvider>
      <the-aside-icon
        v-for="item in smallNavList"
        :key="item.id"
        :popover-content="$t(`aside.${item.name}`)"
      >
        <div
          class="icon-item"
          :class="{ active: isPanelOpen(item.id) }"
          :aria-label="$t(`aside.${item.name}`)"
          :aria-expanded="isPanelOpen(item.id)"
          :aria-controls="isPanelOpen(item.id) ? item.panelId : undefined"
          role="button"
          tabindex="0"
          @click="navClick(item)"
          @keydown.enter="navClick(item)"
          @keydown.space.prevent="navClick(item)"
        >
          <span :class="[item.iconClass, 'h-5 w-5']" />
          <span v-if="item.id === 'task-manager' && runningTaskCount > 0" class="task-badge">
            {{ runningTaskCount > 9 ? '9+' : runningTaskCount }}
          </span>
        </div>
      </the-aside-icon>
    </TooltipProvider>
  </div>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { ref } from 'vue';
import TheAsideIcon from './the-aside-icon.vue';
import ChatbotBox from './chatbot-box.vue';
import TaskManagerBox from './task-manager-box.vue';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useImportExportStore } from '../../store';

const importExportStore = useImportExportStore();
const { runningTaskCount } = storeToRefs(importExportStore);

const chatBot = ref({ active: false });
const taskManager = ref({ active: false });

const isPanelOpen = (id: string) =>
  id === 'chat-bot' ? chatBot.value.active : taskManager.value.active;

const navClick = (item: { id: string }) => {
  if (item.id === 'chat-bot') {
    chatBot.value.active = !chatBot.value.active;
    if (chatBot.value.active) taskManager.value.active = false;
  } else if (item.id === 'task-manager') {
    taskManager.value.active = !taskManager.value.active;
    if (taskManager.value.active) chatBot.value.active = false;
  }
};

const closeTaskManager = () => {
  taskManager.value.active = false;
};

const smallNavList = ref([
  {
    id: 'task-manager',
    panelId: 'task-manager-pane',
    iconClass: 'i-carbon-task',
    name: 'taskManager',
  },
  {
    id: 'chat-bot',
    panelId: 'assistant-pane',
    iconClass: 'i-carbon-chat-bot',
    name: 'chatBot',
  },
]);
</script>

<style scoped>
.tool-bar-right {
  --aside-width: 40px;
  padding-top: var(--workspace-rail-inset-top, 0px);
  width: var(--aside-width);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--workspace-divider);
}

.icon-item {
  height: var(--aside-width);
  margin: 10px 0;
  display: flex;
  box-sizing: border-box;
  justify-content: center;
  align-items: center;
  color: hsl(var(--foreground));
  cursor: pointer;
  position: relative;
}

.icon-item :deep(span) {
  opacity: 0.4;
  transition: 0.3s;
}

.icon-item:focus-visible {
  outline: 2px solid hsl(var(--foreground));
  outline-offset: -2px;
}

.icon-item:active {
  background: hsl(var(--accent));
}

.icon-item.active {
  position: relative;
}

.icon-item.active :deep(span) {
  opacity: 1;
}

.icon-item:hover :deep(span) {
  opacity: 0.9;
}

.task-badge {
  position: absolute;
  top: -2px;
  right: -2px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  background: hsl(var(--destructive));
  color: hsl(var(--destructive-foreground));
  font-size: var(--font-size-caption);
  font-weight: 700;
  border-radius: 7px;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 1 !important;
  animation: pulse-badge 1.5s ease-in-out infinite;
}

@media (prefers-reduced-motion: reduce) {
  .task-badge {
    animation: none;
  }
}

@keyframes pulse-badge {
  0%,
  100% {
    transform: scale(1);
  }
  50% {
    transform: scale(1.15);
  }
}
</style>
