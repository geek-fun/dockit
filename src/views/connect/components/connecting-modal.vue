<template>
  <Dialog :open="showModal" @update:open="handleDialogOpenChange">
    <DialogContent
      class="connecting-modal-card !p-0"
      @interact-outside="(e: Event) => e.preventDefault()"
      @escape-key-down="(e: Event) => e.preventDefault()"
    >
      <DialogTitle class="sr-only">
        {{ $t('connection.connecting', { name: connectionName }) }}
      </DialogTitle>
      <div class="modal-content">
        <Alert v-if="isError" variant="destructive" class="alert-container">
          <AlertTitle>{{ $t('connection.connectionError') }}</AlertTitle>
          <AlertDescription>{{ message }}</AlertDescription>
          <button class="alert-close-btn" @click="resetResult()">
            <X class="w-4 h-4" />
          </button>
        </Alert>
        <Alert v-if="isError && errorHint" variant="warning" class="alert-container">
          <AlertDescription>
            <p>{{ errorHint }}</p>
            <Button variant="default" size="sm" class="mt-3" @click="openUpgrade">
              {{ $t(isMobile ? 'mobileAccount.manage' : 'plan.upgrade.cta') }}
            </Button>
          </AlertDescription>
        </Alert>
        <div v-if="isIdle" class="loading-container">
          <Spinner size="lg" />
        </div>
        <div class="connecting-text" role="status">
          {{ $t('connection.connecting', { name: connectionName }) }}
        </div>
        <div v-if="isIdle" class="connecting-subtext">
          {{ $t('connection.connectingSubtext') }}
        </div>
        <div v-if="warning && isIdle" class="connecting-warning">
          {{ warning }}
        </div>
      </div>
      <div class="modal-footer">
        <Button v-if="isError" variant="default" @click="handleRetry">
          {{ $t('dialogOps.retry') }}
        </Button>
        <Button :variant="isError ? 'outline' : 'secondary'" @click="handleCancel">
          {{ $t('dialogOps.cancel') }}
        </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { openPlan } from '@/mobile/account';
import { ref } from 'vue';
import { open } from '@tauri-apps/plugin-shell';
import { useDialogResult } from '@/composables';
import { X } from '@lucide/vue';
import { UPGRADE_URL } from '../../../common';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';

const { isError, isIdle, message, fail, reset: resetResult } = useDialogResult();

const openUpgrade = () => {
  void openPlan(() => open(UPGRADE_URL));
};
const showModal = ref(false);
const connectionName = ref('');
const warning = ref<string | null>(null);
const errorHint = ref<string | null>(null);
const cancelCallback = ref<(() => void) | null>(null);
const retryCallback = ref<(() => void) | null>(null);

const show = (name: string, onCancel: () => void, onRetry: () => void, warn?: string | null) => {
  connectionName.value = name;
  cancelCallback.value = onCancel;
  retryCallback.value = onRetry;
  warning.value = warn ?? null;
  errorHint.value = null;
  resetResult();
  showModal.value = true;
};

const hide = () => {
  showModal.value = false;
  connectionName.value = '';
  warning.value = null;
  errorHint.value = null;
  resetResult();
  cancelCallback.value = null;
  retryCallback.value = null;
};

const setWarning = (value: string) => {
  warning.value = value;
};

const showError = (error: string, hint?: string | null) => {
  errorHint.value = hint ?? null;
  fail(error);
};

const handleDialogOpenChange = (open: boolean) => {
  if (!open) {
    handleCancel();
  }
};

const handleCancel = () => {
  if (cancelCallback.value && isIdle.value) {
    cancelCallback.value();
  }
  resetResult();
  hide();
};

const handleRetry = () => {
  resetResult();
  if (retryCallback.value) {
    retryCallback.value();
  }
};

defineExpose({
  show,
  hide,
  showError,
  setWarning,
});
</script>

<style scoped>
.connecting-modal-card {
  width: 500px;
  background-color: hsl(var(--background));
}

.modal-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40px calc(var(--spacing) * 6) 16px;
}

.alert-container {
  margin-bottom: 24px;
  width: 100%;
  position: relative;
}

.alert-close-btn {
  position: absolute;
  right: 8px;
  top: 8px;
  background: none;
  border: none;
  padding: 4px;
  color: inherit;
  opacity: 0.7;
  transition: opacity 0.2s;
}

.alert-close-btn:hover {
  opacity: 1;
}

.loading-container {
  margin-bottom: 32px;
}

.connecting-text {
  font-size: var(--font-size-title);
  font-weight: 500;
  color: hsl(var(--foreground));
  margin-bottom: 12px;
  text-align: center;
}

.connecting-subtext {
  font-size: var(--font-size-form);
  color: hsl(var(--muted-foreground));
  text-align: center;
}

.connecting-warning {
  margin-top: 12px;
  padding: 8px 12px;
  width: 100%;
  border-radius: 6px;
  background: hsl(var(--warning) / 0.12);
  color: hsl(var(--warning-text));
  font-size: var(--font-size-body);
  text-align: center;
}

.modal-footer {
  width: 100%;
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  padding: 8px 8px 8px 16px;
  border-top: 1px solid hsl(var(--border));
}

.modal-footer button {
  min-width: 100px;
}
</style>
