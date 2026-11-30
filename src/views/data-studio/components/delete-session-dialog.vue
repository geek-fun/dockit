<template>
  <AlertDialog :open="open" @update:open="value => emit('update:open', value)">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ $t('dataStudio.history.deleteConfirmTitle') }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{ $t('dataStudio.history.deleteConfirmDescription', { title: displayedTitle }) }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ $t('dialogOps.cancel') }}</AlertDialogCancel>
        <Button type="button" variant="destructive" @click="emit('confirm')">
          {{ $t('dataStudio.history.deleteConfirmAction') }}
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

const props = defineProps<{
  open: boolean;
  sessionTitle: string;
}>();

const emit = defineEmits<{
  'update:open': [open: boolean];
  confirm: [];
}>();

const displayedTitle = ref(props.sessionTitle);

watch(
  () => props.sessionTitle,
  title => {
    if (title) displayedTitle.value = title;
  },
);
</script>
