<template>
  <AlertDialog :open="open" @update:open="handleOpenChange">
    <AlertDialogContent :show-default-description="false">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ $t('dataStudio.history.deleteConfirmTitle') }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{ $t('dataStudio.history.deleteConfirmDescription', { title: displayedTitle }) }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <div role="alert" :class="error ? 'text-sm text-destructive-text break-words' : 'sr-only'">
        {{ error }}
      </div>
      <span class="sr-only" role="status">{{ pending ? $t('dialogOps.deleting') : '' }}</span>
      <AlertDialogFooter>
        <AlertDialogCancel :disabled="pending">{{ $t('dialogOps.cancel') }}</AlertDialogCancel>
        <Button type="button" variant="destructive" :disabled="pending" @click="confirmDelete">
          {{ pending ? $t('dialogOps.deleting') : $t('dataStudio.history.deleteConfirmAction') }}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useLang } from '@/lang';

const props = defineProps<{
  open: boolean;
  sessionTitle: string;
  deleteSession: () => Promise<void>;
}>();

const emit = defineEmits<{
  'update:open': [open: boolean];
}>();

const lang = useLang();
const pending = ref(false);
const error = ref('');
const displayedTitle = ref(props.sessionTitle);

watch(
  () => props.sessionTitle,
  title => {
    if (title) displayedTitle.value = title;
  },
);

const handleOpenChange = (open: boolean) => {
  if (pending.value) return;
  error.value = '';
  emit('update:open', open);
};

const confirmDelete = async () => {
  if (pending.value) return;
  pending.value = true;
  error.value = '';
  try {
    await props.deleteSession();
    emit('update:open', false);
  } catch (cause) {
    const details = cause instanceof Error ? cause.message : String(cause ?? '');
    error.value = details || lang.t('dialogOps.actionFailed');
  } finally {
    pending.value = false;
  }
};

watch(
  () => props.open,
  open => {
    if (open) error.value = '';
  },
);
</script>
