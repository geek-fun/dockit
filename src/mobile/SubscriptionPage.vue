<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Check, Circle, CircleCheck } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { DialogTitle } from '@/components/ui/dialog';
import { useEntitlementStore } from '@/store/entitlementStore';
import { useUserStore } from '@/store/userStore';
import { type Offer, type useAppleBilling } from './appleBilling';
import { accountRequest, openAccount } from './account';

const props = defineProps<{ billing: ReturnType<typeof useAppleBilling> }>();
const busy = ref(false);
const emit = defineEmits<{ 'update:busy': [value: boolean] }>();
watch(busy, value => emit('update:busy', value), { flush: 'sync' });
const { t } = useI18n();
const user = useUserStore();
const plan = useEntitlementStore();
const label = (key: string) => t(`appleBilling.${key}`);
const heading = ref<HTMLElement>();
const selected = ref('');
const products = ref<Offer[]>([]);
const offer = computed(() => products.value.find(product => product.sku === selected.value));
const loading = ref(false);
const error = ref('');
const blocked = ref<'restoreRequired' | 'owner' | ''>('');
const notice = ref('');
const pending = ref(false);
const active = computed(() => {
  const paid = plan.view?.paidExpiresAt;
  return plan.isCloudUltimate && (paid === undefined || Date.parse(paid ?? '') > Date.now());
});
const message = ref<HTMLElement>();
let generation = 0;
let mounted = true;

const failure = (cause: unknown) => {
  const code = cause instanceof Error ? cause.message : String(cause);
  if (code === 'cancelled') return '';
  if (code.includes('SESSION_REJECTED')) return t('mobileAccount.expired');
  if (code === 'network') return t('mobileAccount.network');
  if (code === '5102' || code === 'billing_restore_required') {
    blocked.value = code === '5102' ? 'owner' : 'restoreRequired';
    products.value = [];
    selected.value = '';
    return '';
  }
  if (code === 'billing_changed') return label('changed');
  if (code === 'billing_busy') return label('busy');
  if (code === 'billing_unverified') return label('unverified');
  return label('unavailable');
};
const load = async () => {
  const attempt = ++generation;
  products.value = [];
  selected.value = '';
  loading.value = !pending.value;
  if (!loading.value) return;
  try {
    const next = await props.billing.offers();
    if (attempt !== generation) return;
    blocked.value = '';
    products.value = next;
    selected.value = next[0]?.sku || '';
  } catch (cause) {
    if (attempt !== generation) return;
    const nextError = failure(cause);
    if (blocked.value || !error.value) error.value = nextError;
  } finally {
    if (attempt === generation) loading.value = false;
  }
};
const retry = () => {
  error.value = '';
  notice.value = '';
  void load();
};
type Command = 'purchase' | 'restore' | 'manage' | 'terms' | 'privacy';
const run = async (kind: Command) => {
  const target = offer.value;
  if (busy.value || (kind === 'purchase' && (!target || pending.value))) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    if (kind === 'privacy') {
      await accountRequest('legal', { document: 'privacy' });
      return;
    }
    const result = await props.billing.perform(
      kind === 'purchase' ? { kind, sku: target!.sku, price: target!.price } : { kind },
    );
    if (!mounted || kind === 'terms' || kind === 'manage' || result === 'cancelled') return;
    if (result === 'empty') {
      pending.value = false;
      notice.value = label('empty');
      void load();
    } else if (result === 'pending') pending.value = true;
    else {
      blocked.value = '';
      pending.value = false;
      notice.value = label('synced');
    }
  } catch (cause) {
    if (!mounted) return;
    error.value = failure(cause);
    if (kind === 'purchase' && error.value && !blocked.value) void load();
  } finally {
    if (mounted) {
      busy.value = false;
      await nextTick();
      message.value?.scrollIntoView?.({ block: 'nearest' });
    }
  }
};
watch(props.billing.revision, ({ settled }) => {
  if (settled) pending.value = false;
  if (!busy.value && (settled || active.value)) error.value = '';
  void load();
});
onMounted(() => {
  heading.value?.closest('[role=dialog]')?.scrollTo?.({ top: 0 });
  heading.value?.focus({ preventScroll: true });
  void load();
});
onBeforeUnmount(() => {
  mounted = false;
  generation++;
});
</script>

<template>
  <section class="subscriptions grid min-w-0 gap-3">
    <DialogTitle class="pr-8 font-semibold">
      <span ref="heading" tabindex="-1" class="outline-none">{{ label('title') }}</span>
    </DialogTitle>
    <div class="grid gap-1">
      <strong class="text-lg">GEEKFUN Data Studio Ultimate</strong>
      <span class="text-muted-foreground break-all">{{ user.email || user.username }}</span>
    </div>
    <ul class="grid gap-2">
      <li v-for="key in ['studio', 'tools']" :key="key" class="flex items-start gap-2">
        <Check aria-hidden="true" class="mt-0.5 size-4 shrink-0 text-primary" />
        <span>{{ label(key) }}</span>
      </li>
    </ul>
    <p class="text-xs leading-relaxed text-muted-foreground">{{ label('model') }}</p>
    <p v-if="active" role="status" class="font-medium text-primary">{{ label('active') }}</p>
    <p v-else-if="plan.isCloudUltimate" role="status" class="text-muted-foreground">
      {{ label('trial') }}
    </p>
    <p v-else-if="plan.view?.ultimateActive" role="status" class="text-muted-foreground">
      {{ label('localOnly') }}
    </p>
    <p v-if="loading" role="status">{{ t('mobileAccount.wait') }}</p>
    <fieldset v-else-if="products.length && !pending" :disabled="busy" class="min-w-0 grid gap-2">
      <legend class="sr-only">{{ label('title') }}</legend>
      <label
        v-for="item in products"
        :key="item.sku"
        class="choice ui-pressable"
        :class="item.sku === selected ? 'border-primary bg-primary/5' : 'border-border'"
      >
        <input v-model="selected" class="sr-only" type="radio" name="plan" :value="item.sku" />
        <component
          :is="item.sku === selected ? CircleCheck : Circle"
          aria-hidden="true"
          class="size-5 shrink-0 text-primary"
        />
        <span class="min-w-0">
          {{ item.name }}
          <span class="block text-xs text-muted-foreground">{{ label(item.plan) }}</span>
        </span>
        <strong class="ml-auto text-end text-base tabular-nums">{{ item.price }}</strong>
      </label>
      <p class="text-xs leading-relaxed text-muted-foreground">{{ label('renewal') }}</p>
      <Button type="button" :disabled="busy || !offer" @click="run('purchase')">
        {{ label('subscribe') }}
      </Button>
    </fieldset>
    <div v-if="error || blocked || notice || pending || busy" ref="message">
      <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
      <p v-else-if="blocked && !busy" role="alert">{{ label(blocked) }}</p>
      <p v-else role="status">
        {{ busy ? t('mobileAccount.wait') : pending ? label('pending') : notice }}
      </p>
    </div>
    <template v-if="!active && !blocked && !pending && !loading && !products.length">
      <p v-if="!error" role="status">{{ label('unavailable') }}</p>
      <Button variant="outline" type="button" :disabled="busy" @click="retry">
        {{ t('plan.section.refresh') }}
      </Button>
    </template>
    <div class="grid border-t border-border pt-1">
      <Button
        v-if="blocked"
        type="button"
        variant="outline"
        :disabled="busy"
        @click="openAccount('manage')"
      >
        {{ label('switchAccount') }}
      </Button>
      <Button
        type="button"
        :variant="blocked ? 'default' : 'ghost'"
        :disabled="busy"
        @click="run('restore')"
      >
        {{ label('restore') }}
      </Button>
      <Button type="button" variant="ghost" :disabled="busy" @click="run('manage')">
        {{ label('manage') }}
      </Button>
    </div>
    <div class="flex flex-wrap justify-center gap-x-4 text-xs text-muted-foreground">
      <button type="button" class="underline" :disabled="busy" @click="run('terms')">
        {{ label('terms') }}
      </button>
      <button type="button" class="underline" :disabled="busy" @click="run('privacy')">
        {{ t('mobileAccount.privacy') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.subscriptions {
  overflow-wrap: anywhere;
}
.subscriptions :deep(button) {
  min-height: 44px;
  height: auto;
  white-space: normal;
  touch-action: manipulation;
}
.choice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-height: 56px;
  padding: 10px 12px;
  border-width: 1px;
  border-radius: 8px;
  cursor: pointer;
}
.choice:focus-within {
  outline: 2px solid hsl(var(--ring));
  outline-offset: 2px;
}
.choice:has(:disabled) {
  cursor: wait;
  opacity: 0.65;
}
</style>
