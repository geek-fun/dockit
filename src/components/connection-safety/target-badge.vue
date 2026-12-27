<template>
  <TooltipProvider v-if="summary">
    <Tooltip>
      <TooltipTrigger as-child>
        <button
          type="button"
          class="text-xs rounded px-2 h-7 shrink truncate max-w-80 focus-visible:ring-2 focus-visible:ring-ring"
          :class="warning ? 'bg-destructive/10 text-destructive' : 'bg-muted text-foreground'"
          :aria-label="summary"
          @click="details = true"
        >
          {{ summary }}
        </button>
      </TooltipTrigger>
      <TooltipContent class="max-w-sm break-words">{{ summary }}</TooltipContent>
    </Tooltip>
    <Dialog v-model:open="details">
      <DialogContent class="max-w-md">
        <DialogHeader>
          <DialogTitle>{{ connection?.name }}</DialogTitle>
          <DialogDescription class="break-words">{{ summary }}</DialogDescription>
        </DialogHeader>
        <p
          v-for="warningText in connection?.discoveryWarnings"
          :key="warningText"
          class="text-sm text-muted-foreground break-words"
        >
          {{ warningText }}
        </p>
        <p v-if="expires" class="text-sm text-muted-foreground">
          {{ $t('connection.credsExpireAt', { time: expires }) }}
        </p>
        <p v-if="endpoint" class="text-sm font-mono break-all">{{ endpoint }}</p>
      </DialogContent>
    </Dialog>
  </TooltipProvider>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue';
import { useLang } from '@/lang';
import { connectionAuth, isSearchConnection, type Connection } from '@/store';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { TooltipProvider, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
const props = defineProps<{ connection?: Connection | null; target?: string }>();
const lang = useLang();
const details = ref(false);
const warning = computed(
  () =>
    props.connection?.environment === 'production' ||
    props.connection?.readOnly ||
    props.connection?.protectedMode,
);
const expires = computed(() => {
  const timestamp = props.connection && connectionAuth(props.connection)?.expirationTimestamp;
  return timestamp ? new Date(timestamp * 1000).toLocaleString() : undefined;
});
const endpoint = computed(() => {
  const c = props.connection;
  if (!c) return '';
  if ('host' in c) return c.host;
  return c.endpointUrl;
});
const summary = computed(() => {
  const c = props.connection;
  if (!c) return '';
  const a = connectionAuth(c);
  const context = [
    c.discoveryWarnings?.length ? lang.t('connection.awsPartial') : undefined,
    c.environment && lang.t(`connection.safety.${c.environment}`),
    c.environmentLabel,
    c.readOnly
      ? lang.t('connection.safety.readOnly')
      : c.protectedMode
        ? lang.t('connection.safety.approval')
        : undefined,
    a?.accountId || a?.principalId?.split(':')[2],
    a?.principalRole || a?.roleName || a?.roleArn,
    a?.profileName,
    a && 'region' in c && c.region,
    isSearchConnection(c) && (c.collectionName || c.collectionId),
  ].filter(Boolean);
  return context.length ? [...context, props.target].filter(Boolean).join(' · ') : '';
});
</script>
