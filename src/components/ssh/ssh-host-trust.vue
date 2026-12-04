<script setup lang="ts">
import { invoke } from '@tauri-apps/api/core';
import { computed, ref, watch } from 'vue';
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

const props = defineProps<{ host: string; port: number; refreshKey?: unknown }>();
const { t } = useLang();
const endpoint = computed(() => ({ host: props.host.trim(), port: Number(props.port) }));
const valid = computed(
  () =>
    Boolean(endpoint.value.host) &&
    Number.isInteger(endpoint.value.port) &&
    endpoint.value.port > 0 &&
    endpoint.value.port <= 65535,
);
const fingerprint = ref<string | null>();
const error = ref('');
const pending = ref(false);
const confirming = ref(false);
const trigger = ref<InstanceType<typeof Button>>();
const confirmedEndpoint = ref<{ host: string; port: number }>();
let request = 0;

const refresh = async () => {
  const revision = ++request;
  if (!valid.value) return;
  try {
    const value = await invoke<string | null>('ssh_host_fingerprint', endpoint.value);
    if (revision === request) {
      fingerprint.value = value ?? null;
      error.value = '';
    }
  } catch {
    if (revision === request) error.value = t('sshTrust.readFailed');
  }
};

watch(
  [endpoint, () => props.refreshKey],
  () => {
    fingerprint.value = undefined;
    error.value = '';
    void refresh();
  },
  { immediate: true },
);

const open = () => {
  confirmedEndpoint.value = endpoint.value;
  confirming.value = true;
};
const setOpen = (value: boolean) => {
  if (!pending.value) confirming.value = value;
};
const clear = async () => {
  if (pending.value || !confirmedEndpoint.value) return;
  pending.value = true;
  error.value = '';
  try {
    await invoke('unpin_ssh_host', confirmedEndpoint.value);
    confirming.value = false;
    await refresh();
  } catch {
    error.value = t('sshTrust.clearFailed');
  } finally {
    pending.value = false;
  }
};
const restoreFocus = (event: Event) => {
  event.preventDefault();
  const control = trigger.value?.$el ?? document.getElementById('ssh-host-fingerprint');
  control?.focus();
};
</script>

<template>
  <div v-if="valid" class="grid gap-1.5 border-t border-border pt-3">
    <span class="text-sm font-medium">{{ t('sshTrust.title') }}</span>
    <p
      id="ssh-host-fingerprint"
      tabindex="-1"
      class="text-xs text-muted-foreground break-all"
      role="status"
    >
      {{
        error ||
        (fingerprint === undefined
          ? t('sshTrust.loading')
          : (fingerprint ?? t('sshTrust.firstUse')))
      }}
    </p>
    <Button
      v-if="fingerprint"
      ref="trigger"
      type="button"
      variant="outline"
      size="sm"
      class="justify-self-start"
      @click="open"
    >
      {{ t('sshTrust.clear') }}
    </Button>
  </div>
  <AlertDialog :open="confirming" @update:open="setOpen">
    <AlertDialogContent @close-auto-focus="restoreFocus">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('sshTrust.clear') }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{
            t('sshTrust.confirm', { host: confirmedEndpoint?.host, port: confirmedEndpoint?.port })
          }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <p v-if="error" role="alert" class="text-sm text-destructive-text">{{ error }}</p>
      <AlertDialogFooter>
        <AlertDialogCancel :disabled="pending">{{ t('sshTrust.cancel') }}</AlertDialogCancel>
        <Button type="button" variant="destructive" :disabled="pending" @click="clear">
          {{ t(pending ? 'sshTrust.clearing' : 'sshTrust.clear') }}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
