<template>
  <div
    class="flex shrink-0 gap-0.5 h-full items-center"
    role="group"
    :aria-label="`${t('aside.chatBot')} / ${t('aside.taskManager')}`"
  >
    <TooltipProvider disable-hoverable-content>
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            ref="assistantButton"
            type="button"
            variant="ghost"
            size="icon"
            class="text-muted-foreground shrink-0 h-8 w-8 hover:text-foreground aria-expanded:text-primary aria-expanded:bg-secondary"
            :class="
              disableAiButton &&
              'opacity-50 cursor-not-allowed hover:bg-transparent hover:text-muted-foreground'
            "
            :aria-label="t('aside.chatBot')"
            :aria-disabled="disableAiButton || undefined"
            :aria-expanded="activePanel === 'chat-bot'"
            :aria-controls="activePanel === 'chat-bot' ? 'app-utility-pane' : undefined"
            @click="emit('toggle', 'chat-bot')"
          >
            <span class="i-carbon-chat-bot h-4 w-4" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {{ assistantTooltip }}
        </TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            ref="tasksButton"
            type="button"
            variant="ghost"
            size="icon"
            class="text-muted-foreground shrink-0 h-8 w-8 relative hover:text-foreground aria-expanded:text-primary aria-expanded:bg-secondary"
            :aria-label="t('aside.taskManager')"
            :aria-expanded="activePanel === 'task-manager'"
            :aria-controls="activePanel === 'task-manager' ? 'app-utility-pane' : undefined"
            @click="emit('toggle', 'task-manager')"
          >
            <span class="i-carbon-task h-4 w-4" aria-hidden="true" />
            <span
              v-if="runningTaskCount > 0"
              class="text-caption text-destructive-foreground font-semibold px-1 rounded-full bg-destructive flex h-4 min-w-4 items-center right-0 top-0 justify-center absolute"
            >
              {{ runningTaskCount > 9 ? '9+' : runningTaskCount }}
            </span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {{ t('aside.taskManager') }}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  </div>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useImportExportStore } from '@/store';

export type UtilityPanel = 'chat-bot' | 'task-manager';

const props = defineProps<{
  activePanel: UtilityPanel | null;
  disableAiButton?: boolean;
  aiButtonDisabledReason?: string;
}>();

const emit = defineEmits<{
  toggle: [panel: UtilityPanel];
}>();

const { t } = useI18n();
const { runningTaskCount } = storeToRefs(useImportExportStore());
const assistantButton = ref<InstanceType<typeof Button> | null>(null);
const tasksButton = ref<InstanceType<typeof Button> | null>(null);

const assistantTooltip = computed(() =>
  props.disableAiButton && props.aiButtonDisabledReason
    ? props.aiButtonDisabledReason
    : t('aside.chatBot'),
);

const focus = (panel: UtilityPanel): void => {
  const button = panel === 'chat-bot' ? assistantButton.value : tasksButton.value;
  (button?.$el as HTMLButtonElement | undefined)?.focus();
};

defineExpose({ focus });
</script>
