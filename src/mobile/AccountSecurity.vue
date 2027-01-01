<script setup lang="ts">
import { WorkspaceSync, purgeWorkspace, workspaceSyncVisible } from '@/sync';
import { appStoreBilling, type MobileProviders } from './account';
import type { Merge, Operation, Profile } from './accountSecurity';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DialogTitle } from '@/components/ui/dialog';
import { useEntitlementStore } from '@/store/entitlementStore';
import { useUserStore } from '@/store/userStore';
import {
  changeFields,
  credential,
  linked,
  security,
  socialMethods,
  usableMethods,
} from './accountSecurity';
import AccountDevices from './AccountDevices.vue';
import VerifyIdentity from './VerifyIdentity.vue';
import MergeReview from './MergeReview.vue';

const props = defineProps<{ providers: MobileProviders }>();
const busy = defineModel<boolean>('busy', { required: true });
const emit = defineEmits<{ billing: []; dismiss: []; signedOut: [message: string] }>();
const { t } = useI18n();
const label = (key: string) => t(`accountSecurity.${key}`);
const plan = useEntitlementStore();
const account = useUserStore();
const handle = account.refreshToken;
const userId = account.userId;
const profile = ref<Profile>();
const loading = ref(false);
const devices = ref(false);
const op = ref<Operation>();
const owner = ref(credential());
const other = ref(credential());
const preview = ref<Merge>();
const challenge = ref('');
const code = ref('');
const email = ref('');
const password = ref('');
const repeat = ref('');
const confirmed = ref(false);
const failure = ref('');
const notice = ref('');
const heading = ref<HTMLElement>();
let mounted = true;
const current = () => mounted && account.refreshToken === handle && account.userId === userId;
const methods = computed(() =>
  profile.value ? usableMethods(props.providers, profile.value) : [],
);
const otherMethods = computed(() => usableMethods(props.providers));
const rows = computed(() => {
  const p = profile.value;
  if (!p) return [];
  return socialMethods.map(provider => {
    const exists = p.methods.includes(provider);
    const last = exists && !p.methods.some(m => m !== provider && linked(p, m));
    return {
      provider,
      name: provider === 'apple' ? 'Apple' : 'Google',
      exists,
      disabled: last || (!exists && !props.providers[provider]),
      status: last
        ? 'last'
        : exists
          ? linked(p, provider)
            ? 'linked'
            : 'revoked'
          : props.providers[provider]
            ? 'unlinked'
            : 'unavailable',
    };
  });
});
const canAddPassword = computed(
  () => profile.value?.verified || profile.value?.methods.includes('password'),
);
const title = computed(() => {
  const action = op.value;
  if (!action) return devices.value ? label('devices') : t('mobileAccount.manage');
  if (challenge.value) return label('verifyEmail');
  if (preview.value) return label('review');
  if (action.kind === 'link' || action.kind === 'unlink')
    return t(`accountSecurity.${action.kind}`, {
      provider: action.provider === 'apple' ? 'Apple' : 'Google',
    });
  if (action.kind === 'delete') return t('mobileAccount.delete');
  if (action.kind === 'password' && !profile.value?.methods.includes('password'))
    return label('setPassword');
  return label(action.kind);
});
const destructive = computed(
  () =>
    op.value &&
    ['revoke-mobile', 'revoke-desktop', 'logout-others', 'unlink', 'delete'].includes(
      op.value.kind,
    ),
);
const progress = computed(() => {
  if (preview.value) return label('merge');
  if (challenge.value) return label('verifyEmail');
  if (op.value?.kind === 'email') return t('mobileAccount.send');
  if (op.value?.kind === 'merge') return label('review');
  return title.value;
});
const conflict = computed(
  () => op.value?.kind === 'password' && repeat.value && password.value !== repeat.value,
);
const focusTitle = () =>
  void nextTick(() => {
    heading.value?.closest('[role="dialog"]')?.scrollTo({ top: 0 });
    heading.value?.focus({ preventScroll: true });
  });
const errorLabels: Record<string, string> = {
  '4001': 'wrong',
  '4012': 'owned',
  '4013': 'owned',
  '4014': 'last',
  '4020': 'wrong',
  '4021': 'unavailable',
  '4022': 'expired',
  '4023': 'verifyFirst',
  '4024': 'mailFailed',
  '4290': 'limited',
  '429': 'limited',
  '5045': 'stale',
  unavailable: 'unavailable',
};
const reset = () => {
  owner.value = credential(methods.value[0]);
  other.value = credential();
  password.value = '';
  repeat.value = '';
  email.value = '';
  code.value = '';
  challenge.value = '';
  preview.value = undefined;
  confirmed.value = false;
  failure.value = '';
  notice.value = '';
  op.value = undefined;
};
const showDevices = () => {
  devices.value = true;
  notice.value = '';
  focusTitle();
};
const begin = (operation?: Operation) => {
  if (busy.value) return;
  reset();
  op.value = operation;
  focusTitle();
};
const cancelPreview = async () => {
  const confirmation = preview.value?.confirmation;
  if (confirmation) await security(handle, { kind: 'cancel-merge', confirmation });
};
const reportError = async (e: unknown) => {
  const key = e instanceof Error ? e.message : String(e);
  if (!current() || key === 'cancelled') return;
  if (key.includes('SESSION_REJECTED')) {
    try {
      await plan.clearSessionState('changed');
      if (mounted && !account.isLoggedIn)
        emit(
          'signedOut',
          t('mobileAccount.expired') +
            (plan.sessionRemovalFailed ? ' ' + t('mobileAccount.storage') : ''),
        );
    } catch {
      failure.value = t('mobileAccount.storage');
    }
    return;
  }
  if (preview.value && (key === '4013' || key === '4022')) {
    void cancelPreview().catch(() => {});
    reset();
    op.value = { kind: 'merge' };
    failure.value = label('recheckMerge');
    return;
  }
  failure.value =
    key === 'network'
      ? t('mobileAccount.network')
      : key === 'account_storage'
        ? t('mobileAccount.storage')
        : key === '4022' && challenge.value
          ? label('codeError')
          : key === '4013' && op.value?.kind === 'merge'
            ? label('distinct')
            : errorLabels[key]
              ? label(errorLabels[key])
              : t('mobileAccount.failed');
};
const load = async () => {
  if (props.providers.sandbox || loading.value || !current()) return;
  loading.value = true;
  failure.value = '';
  try {
    const result = await security<Profile>(handle, { kind: 'summary' });
    if (!current()) return;
    if (
      !result ||
      result.accountId !== userId ||
      !Array.isArray(result.methods) ||
      !result.access?.mobile
    )
      throw new Error();
    profile.value = result;
  } catch (e) {
    profile.value = undefined;
    await reportError(e);
  } finally {
    loading.value = false;
  }
};
const run = async (fn: () => Promise<void>) => {
  if (busy.value || !current()) return;
  busy.value = true;
  failure.value = '';
  notice.value = '';
  try {
    await fn();
  } catch (e) {
    await reportError(e);
  } finally {
    busy.value = false;
  }
};
const back = () =>
  run(async () => {
    if (preview.value?.confirmation) {
      try {
        await cancelPreview();
      } catch (e) {
        if (String(e) !== '4022') throw e;
      }
    }
    if (!op.value) devices.value = false;
    reset();
    if (devices.value) await load();
    focusTitle();
  });
const backFromChild = () => {
  if (!op.value && !devices.value) return false;
  void back();
  return true;
};
defineExpose({ backFromChild });
const submit = () =>
  run(async () => {
    const operation = op.value;
    if (
      !operation ||
      conflict.value ||
      (!methods.value.length && !challenge.value && !preview.value)
    )
      return;
    if ((operation.kind === 'delete' || preview.value) && !confirmed.value) return;
    if (preview.value && (!preview.value.confirmation || preview.value.reason)) return;
    const change = preview.value
      ? { kind: 'confirm-merge', confirmation: preview.value.confirmation }
      : challenge.value
        ? { kind: 'verify-email', challenge: challenge.value, code: code.value }
        : changeFields(
            operation,
            owner.value,
            other.value,
            email.value,
            password.value,
            confirmed.value,
          );
    const result = await security(handle, change);
    if (!current()) return;
    if ('challenge' in result && result.challenge) {
      owner.value = credential();
      challenge.value = result.challenge;
      focusTitle();
      return;
    }
    if ('keep' in result && result.remove) {
      owner.value = credential();
      other.value = credential();
      preview.value = result;
      focusTitle();
      return;
    }
    if (!('signOut' in result) || typeof result.signOut !== 'boolean') throw new Error();
    reset();
    if (result.signOut) {
      const deleted = operation.kind === 'delete';
      const cleanup = deleted
        ? purgeWorkspace(userId).then(
            () => true,
            () => false,
          )
        : Promise.resolve(true);
      await plan.clearSessionState('changed');
      const cleaned = await cleanup;
      if (mounted && !account.isLoggedIn) {
        const message = label(deleted ? 'deleted' : 'changed');
        const incomplete = !cleaned || result.storageError || plan.sessionRemovalFailed;
        emit('signedOut', incomplete ? message + ' ' + label('cleanupFailed') : message);
      }
      return;
    }
    notice.value = label('updated');
    focusTitle();
    await load();
  });
const refresh = () =>
  run(async () => {
    await load();
    if (current()) await plan.refreshEntitlement(true);
  });
const logout = () =>
  run(async () => {
    await plan.clearSessionState();
    emit('dismiss');
  });
watch(methods, list => {
  if (!list.includes(owner.value.method)) owner.value = credential(list[0]);
});
watch(
  [() => account.refreshToken, () => account.userId, busy, loading],
  () => {
    if (mounted && !current() && !busy.value && !loading.value) emit('dismiss');
  },
  { flush: 'post' },
);
watch(failure, value => {
  if (value) focusTitle();
});
onMounted(load);
watch(
  () => props.providers.sandbox,
  sandbox => {
    if (!sandbox) void load();
  },
);
onBeforeUnmount(() => {
  mounted = false;
  void cancelPreview().catch(() => {});
  reset();
});
</script>

<template>
  <div class="security grid gap-3 min-w-0">
    <DialogTitle class="font-semibold text-base pr-9">
      <span ref="heading" tabindex="-1" class="outline-none">{{ title }}</span>
    </DialogTitle>
    <p v-if="notice && !loading" role="status">{{ notice }}</p>
    <p v-if="failure" role="alert" class="text-destructive">{{ failure }}</p>
    <p v-if="loading" role="status">{{ t('mobileAccount.wait') }}</p>
    <form v-else-if="op" @submit.prevent="submit">
      <fieldset :disabled="busy" class="grid gap-3 min-w-0">
        <MergeReview v-if="preview" :preview="preview" />
        <template v-else-if="challenge">
          <p class="break-all">{{ email.trim() }}</p>
          <label class="grid gap-1">
            {{ t('mobileAccount.code') }}
            <Input
              v-model="code"
              name="code"
              autocomplete="one-time-code"
              inputmode="numeric"
              pattern="[0-9]{6}"
              maxlength="6"
              required
            />
          </label>
          <button type="button" class="underline" @click="begin({ kind: 'email' })">
            {{ label('restart') }}
          </button>
        </template>
        <template v-else>
          <p v-if="op.kind === 'delete'">{{ t('mobileAccount.impact') }}</p>
          <p v-else-if="op.kind === 'logout-others'">{{ label('keepHere') }}</p>
          <p v-else-if="op.kind === 'revoke-mobile'" class="break-words">
            <strong>{{ op.device.model }}</strong>
            · {{ label('remote') }}
          </p>
          <p v-else-if="op.kind === 'revoke-desktop'" class="break-words">
            <strong>{{ op.device.name }}</strong>
            · {{ label('release') }}
          </p>
          <p v-else-if="op.kind === 'merge'">{{ label('mergeHint') }}</p>
          <p v-else>{{ label('relogin') }}</p>
          <p v-if="!methods.length" role="alert">{{ label('noMethod') }}</p>
          <VerifyIdentity v-else v-model="owner" :methods="methods" />
          <VerifyIdentity
            v-if="op.kind === 'merge'"
            v-model="other"
            :methods="otherMethods"
            other
          />
          <label v-if="op.kind === 'email'" class="grid gap-1">
            {{ t('mobileAccount.email') }}
            <Input
              v-model="email"
              type="email"
              name="new-email"
              inputmode="email"
              autocomplete="email"
              maxlength="254"
              autocorrect="off"
              required
            />
          </label>
          <template v-if="op.kind === 'password'">
            <label class="grid gap-1">
              {{ label('newPassword') }}
              <Input
                v-model="password"
                type="password"
                name="new-password"
                minlength="8"
                maxlength="1024"
                autocomplete="new-password"
                required
              />
              <span class="text-muted-foreground text-xs">{{ t('mobileAccount.minimum') }}</span>
            </label>
            <label class="grid gap-1">
              {{ label('repeat') }}
              <Input
                v-model="repeat"
                type="password"
                name="repeat"
                maxlength="1024"
                autocomplete="new-password"
                required
              />
            </label>
            <p v-if="conflict" role="alert" class="text-destructive">{{ label('mismatch') }}</p>
          </template>
        </template>
        <label
          v-if="op.kind === 'delete' || preview?.confirmation"
          class="flex items-center gap-2 min-h-11"
        >
          <input v-model="confirmed" type="checkbox" class="shrink-0 h-5 w-5" required />
          {{ preview ? label('confirmMerge') : t('mobileAccount.confirmDelete') }}
        </label>
        <Button
          v-if="!preview || (preview.confirmation && !preview.reason)"
          :variant="destructive || preview ? 'destructive' : 'default'"
          type="submit"
          :disabled="
            busy ||
            !!conflict ||
            (!preview && !challenge && !methods.length) ||
            ((op.kind === 'delete' || !!preview) && !confirmed)
          "
        >
          {{ busy ? t('mobileAccount.wait') : progress }}
        </Button>
        <Button type="button" variant="outline" :disabled="busy" @click="back">
          {{ t('mobileAccount.cancel') }}
        </Button>
      </fieldset>
    </form>
    <template v-else>
      <div v-if="!devices || !profile" class="flex gap-2 items-center justify-between">
        <div class="grid min-w-0">
          <strong class="break-all">
            {{ account.email || profile?.email || account.username }}
          </strong>
          <span class="text-xs text-muted-foreground">{{ t(`plan.state.${plan.planState}`) }}</span>
        </div>
        <Button variant="outline" size="sm" :disabled="busy" @click="refresh">
          {{ t('plan.section.refresh') }}
        </Button>
      </div>
      <Button
        v-if="appStoreBilling && !devices"
        type="button"
        variant="outline"
        :disabled="busy"
        @click="emit('billing')"
      >
        {{ t('appleBilling.title') }}
      </Button>
      <WorkspaceSync v-if="workspaceSyncVisible && !devices && !providers.sandbox" />
      <template v-if="profile">
        <template v-if="devices">
          <AccountDevices :profile="profile" :disabled="busy" @select="begin" />
          <Button variant="outline" :disabled="busy" @click="begin({ kind: 'logout-others' })">
            {{ label('logout-others') }}
          </Button>
          <Button variant="ghost" :disabled="busy" @click="back">{{ label('back') }}</Button>
        </template>
        <template v-else>
          <section class="divide-y divide-border">
            <button type="button" class="row" :disabled="busy" @click="begin({ kind: 'email' })">
              <span>{{ label('email') }}</span>
              <span>
                {{
                  label(
                    profile.relayDisabled ? 'relay' : profile.verified ? 'verified' : 'notVerified',
                  )
                }}
              </span>
            </button>
            <button
              type="button"
              class="row"
              :disabled="busy || !canAddPassword"
              @click="begin({ kind: 'password' })"
            >
              <span>
                {{ label(profile.methods.includes('password') ? 'password' : 'setPassword') }}
              </span>
              <span v-if="!canAddPassword">{{ label('verifyFirst') }}</span>
            </button>
            <button
              v-for="row in rows"
              :key="row.provider"
              type="button"
              class="row"
              :disabled="busy || row.disabled"
              @click="begin({ kind: row.exists ? 'unlink' : 'link', provider: row.provider })"
            >
              <span>
                {{
                  row.disabled
                    ? row.name
                    : t(row.exists ? 'accountSecurity.unlink' : 'accountSecurity.link', {
                        provider: row.name,
                      })
                }}
              </span>
              <span>{{ label(row.status) }}</span>
            </button>
            <button type="button" class="row" :disabled="busy" @click="begin({ kind: 'merge' })">
              {{ label('merge') }}
            </button>
            <button
              type="button"
              class="row"
              :disabled="busy || !profile.currentDeviceId"
              @click="showDevices"
            >
              {{ label('devices') }}
              <span v-if="!profile.currentDeviceId">{{ label('unavailable') }}</span>
            </button>
          </section>
          <Button
            variant="ghost"
            class="text-destructive"
            :disabled="busy"
            @click="begin({ kind: 'delete' })"
          >
            {{ t('mobileAccount.delete') }}
          </Button>
        </template>
      </template>
      <Button v-if="!devices || !profile" variant="outline" :disabled="busy" @click="logout">
        {{ t('plan.section.logout') }}
      </Button>
    </template>
  </div>
</template>

<style scoped>
.security {
  overflow-wrap: anywhere;
}
.security :deep(button) {
  min-height: 44px;
  height: auto;
  white-space: normal;
  overflow-wrap: anywhere;
}
.security :deep(input:not([type='checkbox'])) {
  min-height: 44px;
}
.security .row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding-block: 10px;
  text-align: start;
  font-weight: 500;
}
.security .row > span:nth-child(2) {
  margin-inline-start: auto;
  text-align: end;
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  font-weight: 400;
}
.security .row:not(:disabled)::after {
  content: '';
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  margin-inline-start: auto;
  border-top: 1.5px solid currentColor;
  border-right: 1.5px solid currentColor;
  transform: rotate(45deg);
}
.security .row:has(span:nth-child(2))::after {
  margin-inline-start: 0;
}
.security .row:disabled {
  opacity: 0.7;
}
.security .row:active:not(:disabled) {
  background: hsl(var(--muted));
}
</style>
