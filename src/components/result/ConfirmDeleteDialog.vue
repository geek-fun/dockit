<template>
  <Dialog :open="show" @update:open="handleOpenChange">
    <DialogContent class="sm:max-w-[400px]" :show-close="false" :show-default-description="false">
      <DialogHeader>
        <DialogTitle>{{ lang.t('dialogOps.delete') }}</DialogTitle>
        <DialogDescription>{{ confirmText }}</DialogDescription>
        <Button
          variant="ghost"
          size="icon-xs"
          class="absolute right-4 top-4"
          :aria-label="lang.t('dialogOps.close')"
          :disabled="loading"
          @click="handleCancel"
        >
          <X class="h-4 w-4" aria-hidden="true" />
        </Button>
      </DialogHeader>

      <div v-if="isSuccess || isError" class="modal-content">
        <Alert v-if="isSuccess" variant="success" class="mb-4">
          <AlertDescription>{{ successText }}</AlertDescription>
        </Alert>
        <Alert v-else-if="isError" variant="destructive" class="mb-4">
          <AlertDescription class="flex items-center justify-between">
            {{ message }}
            <Button
              variant="ghost"
              size="icon-xs"
              :aria-label="lang.t('dialogOps.dismiss')"
              @click="resetResult"
            >
              <X class="w-4 h-4" aria-hidden="true" />
            </Button>
          </AlertDescription>
        </Alert>
      </div>

      <DialogFooter>
        <Button variant="outline" :disabled="loading" @click="handleCancel">
          {{ lang.t('dialogOps.cancel') }}
        </Button>
        <Button v-if="isError" variant="destructive" :disabled="loading" @click="handleRetry">
          <Loader2 v-if="loading" class="mr-2 h-4 w-4 animate-spin" />
          {{ lang.t('dialogOps.retry') }}
        </Button>
        <Button v-else-if="isIdle" variant="destructive" :disabled="loading" @click="handleConfirm">
          <Loader2 v-if="loading" class="mr-2 h-4 w-4 animate-spin" />
          {{ lang.t('dialogOps.delete') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { X, Loader2 } from '@lucide/vue';
import { useLang } from '@/lang';
import { useDialogResult } from '@/composables';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';

const props = withDefaults(
  defineProps<{
    show: boolean;
    confirmText: string;
    successText?: string;
  }>(),
  {
    successText: undefined,
  },
);

const emit = defineEmits<{
  'update:show': [value: boolean];
  confirm: [];
}>();

const lang = useLang();
const {
  isSuccess,
  isError,
  isIdle,
  message,
  succeed,
  fail,
  reset: resetResult,
} = useDialogResult();
const loading = ref(false);

watch(
  () => props.show,
  open => {
    if (open) {
      resetResult();
      loading.value = false;
    }
  },
);

const handleOpenChange = (open: boolean) => {
  if (!open) handleCancel();
};

const handleCancel = () => {
  if (!loading.value) emit('update:show', false);
};

const handleConfirm = () => emit('confirm');

const handleRetry = () => {
  resetResult();
  emit('confirm');
};

const setLoading = (value: boolean) => {
  loading.value = value;
};

const setResult = (type: 'success' | 'error', msg: string) => {
  if (type === 'success') succeed();
  else fail(msg);
  loading.value = false;
};

defineExpose({ setLoading, setResult });
</script>
