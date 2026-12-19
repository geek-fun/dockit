<template>
  <Dialog
    :open="!!store.credentialError && !pending && !recovery"
    @update:open="
      v => {
        if (!v) store.credentialError = '';
      }
    "
  >
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{{ $t('connection.safety.reconnect') }}</DialogTitle>
        <DialogDescription>{{ store.credentialError }}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button @click="store.credentialError = ''">{{ $t('dialogOps.close') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <Dialog :open="!!pending" @update:open="value => !value && decide(false)">
    <DialogContent
      v-if="pending"
      class="sm:max-w-2xl max-h-[88vh] overflow-auto"
      :show-close="false"
      @interact-outside.prevent
    >
      <DialogHeader>
        <DialogTitle>{{ $t('connection.safety.review') }}</DialogTitle>
        <DialogDescription>
          {{ pending.source }} · {{ pending.name }} · {{ pending.operation }}
        </DialogDescription>
      </DialogHeader>
      <p class="text-sm break-words font-medium text-destructive">{{ target }}</p>
      <div v-if="fields.length" tabindex="0" class="max-h-52 overflow-auto rounded-md border">
        <div
          v-for="(change, i) in fields"
          :key="i"
          class="grid grid-cols-3 gap-2 border-b last:border-0 text-xs px-3 py-2 break-all"
        >
          <strong>{{ change.field }}</strong>
          <del v-if="change.before != null" class="text-destructive">{{ change.before }}</del>
          <span v-else class="text-muted-foreground">—</span>
          <span>→ {{ change.after ?? '∅' }}</span>
        </div>
      </div>
      <pre
        class="p-3 bg-muted rounded text-xs font-mono max-h-[42vh] whitespace-pre-wrap break-all overflow-auto"
        tabindex="0"
        >{{ pending.preview }}</pre>
      <p v-if="pending.truncated" class="text-xs text-muted-foreground">
        {{ $t('connection.safety.limited') }}
      </p>
      <p v-if="error" class="text-destructive text-sm" role="alert">{{ error }}</p>
      <DialogFooter>
        <Button type="button" variant="outline" :disabled="submitting" @click="decide(false)">
          {{ $t('dialogOps.cancel') }}
        </Button>
        <Button type="button" variant="destructive" :disabled="submitting" @click="decide(true)">
          {{ $t('connection.safety.approve') }} · {{ remaining }}s
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <Dialog :open="!pending && !!recovery" @update:open="value => !value && dismiss()">
    <DialogContent v-if="recovery" class="sm:max-w-lg max-h-[88vh] overflow-auto">
      <DialogHeader>
        <DialogTitle>{{ $t('connection.safety.reconnect') }}</DialogTitle>
        <DialogDescription>{{ recovery.name }} · {{ recovery.reason }}</DialogDescription>
      </DialogHeader>
      <p class="text-body">{{ $t('connection.safety.retry') }}</p>
      <AwsIdentityFields
        v-if="
          recovery.auth.startUrl || (recovery.auth.roleArn && recovery.auth.kind === 'assumeRole')
        "
        :key="recovery.key"
        v-model="recovery.auth"
        v-model:region="recovery.region"
        recovery
      />
      <code
        v-else-if="recovery.auth.profileName && /^[\w.-]+$/.test(recovery.auth.profileName)"
        class="rounded bg-muted p-2 text-xs break-words"
      >
        aws sso login --profile {{ recovery.auth.profileName }}
      </code>
      <DialogFooter>
        <Button variant="outline" @click="dismiss">{{ $t('dialogOps.close') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
<script setup lang="ts">
import { proposalFields } from './proposals';
import { computed, ref, onBeforeUnmount, watch } from 'vue';
import { useNow, useIntervalFn } from '@vueuse/core';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogContent,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useConnectionStore, connectionAuth, useTabStore } from '@/store';
import { awsIdentityKey, type AwsAuth } from '@/datasources';
import { useLang } from '@/lang';
import AwsIdentityFields from '@/views/connect/components/aws-identity-fields.vue';

type Approval = {
  requestId: string;
  operation: string;
  name: string;
  source: string;
  target?: string;
  account?: string;
  role?: string;
  profile?: string;
  region?: string;
  environment?: string;
  label?: string;
  endpoint?: string;
  collection?: string;
  preview: string;
  truncated: boolean;
  expiresAt: number;
};
type Recovery = { auth: AwsAuth; key: string; name: string; reason: string; region: string };
const lang = useLang();
const store = useConnectionStore();
const tabs = useTabStore();
const approvals = ref<Approval[]>([]);
const pending = computed(() => approvals.value[0]);
const fields = computed(() => proposalFields(pending.value?.preview ?? ''));
const recoveries = ref<Recovery[]>([]);
const recovery = computed(() => recoveries.value[0]);
const dismiss = () => {
  const key = recovery.value?.key;
  if (key) void invoke('aws_dismiss_recovery', { key });
  recoveries.value = recoveries.value.slice(1);
};
const submitting = ref(false);
const error = ref('');
const clock = useNow({ scheduler: cb => useIntervalFn(cb, 1000) });
const remaining = computed(() =>
  Math.max(0, (pending.value?.expiresAt ?? 0) - Math.floor(clock.value.getTime() / 1000)),
);
watch(clock, () => {
  if (pending.value && remaining.value === 0)
    approvals.value = approvals.value.filter(item => item.expiresAt > clock.value.getTime() / 1000);
});
const target = computed(() => {
  const p = pending.value;
  return p
    ? [
        p.environment && lang.t(`connection.safety.${p.environment}`),
        p.label,
        p.account,
        p.role,
        p.profile,
        p.region,
        p.endpoint,
        p.collection,
        p.target,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
});
const decide = async (approved: boolean) => {
  if (!pending.value || submitting.value) return;
  const { requestId } = pending.value;
  submitting.value = true;
  error.value = '';
  try {
    await invoke('resolve_write_approval', { requestId, approved });
    approvals.value = approvals.value.filter(p => p.requestId !== requestId);
  } catch (e) {
    error.value = String(e);
  } finally {
    submitting.value = false;
  }
};
const subscriptions = [
  listen<Approval>('write-approval', ({ payload }) => {
    approvals.value = [...approvals.value, payload];
  }),
  listen<AwsAuth & { reason: string }>('aws-session-required', ({ payload }) => {
    const key = awsIdentityKey(payload);
    if (!key || recoveries.value.some(item => item.key === key)) return;
    const c = store.connections.find(c => awsIdentityKey(connectionAuth(c)) === key);
    const auth = c && connectionAuth(c);
    if (!c || !auth) return;
    recoveries.value = [
      ...recoveries.value,
      {
        auth: { ...auth },
        key,
        name: c.name,
        reason: payload.reason,
        region: 'region' in c ? (c.region ?? '') : '',
      },
    ];
  }),
  listen<AwsAuth & { principal: { account: string; role: string; id: string } }>(
    'aws-principal-verified',
    ({ payload }) => {
      const key =
        payload.identityId ?? (payload.profileName ? 'profile:' + payload.profileName : undefined);
      if (!key) return;
      void store.pinAwsPrincipal(key, payload.principal);
      [
        ...store.connections,
        ...tabs.panels.map(p => p.connection),
        tabs.activePanel.connection,
      ].forEach(c => {
        const a = c && connectionAuth(c);
        if (a && awsIdentityKey(a) === key && !a.principalId)
          Object.assign(a, {
            principalId: payload.principal.id,
            principalRole: payload.principal.role,
          });
      });
    },
  ),
  listen<AwsAuth>('aws-session-updated', ({ payload }) => {
    const key =
      payload.identityId ?? (payload.profileName ? 'profile:' + payload.profileName : undefined);
    if (!key) return;
    recoveries.value = recoveries.value.filter(item => item.key !== key);
    [
      ...store.connections,
      ...tabs.panels.map(p => p.connection),
      tabs.activePanel.connection,
    ].forEach(c => {
      const auth = c && connectionAuth(c);
      if (auth && awsIdentityKey(auth) === key)
        auth.expirationTimestamp = payload.expirationTimestamp;
    });
  }),
];
onBeforeUnmount(() =>
  subscriptions.forEach(subscription => void subscription.then(stop => stop())),
);
</script>
