<template>
  <section class="space-y-3">
    <FormItem v-if="!recovery" :label="$t('connection.connectionMethod')">
      <SearchableSelect
        :model-value="choice"
        :options="choices"
        class="w-full"
        @update:model-value="selectMethod"
      />
    </FormItem>
    <Alert v-if="paid && !entitlement.isLocalUltimate" variant="info">
      <AlertDescription>
        <Button variant="link" type="button" @click="openPlan(() => open(UPGRADE_URL))">
          {{ $t(isMobile ? 'mobileAccount.manage' : 'connection.awsUltimateOnly') }}
        </Button>
      </AlertDescription>
    </Alert>
    <template v-else>
      <template v-if="local && allowLocal">
        <FormItem :label="$t('connection.endpointUrl')" required>
          <Input v-model="endpoint" placeholder="http://localhost:8000" />
        </FormItem>
        <p class="text-xs text-muted-foreground">{{ $t('connection.localLimitations') }}</p>
      </template>
      <template v-else>
        <FormItem v-if="!recovery" :label="$t('connection.region')" required>
          <SearchableSelect
            v-model="region"
            class="w-full"
            :options="regions"
            allow-create
            :placeholder="$t('connection.selectRegion')"
          />
        </FormItem>
        <div
          v-if="bound"
          class="flex gap-2 items-center justify-between rounded-md border p-3 text-body"
        >
          <div class="min-w-0 break-words">
            <p>{{ description }}</p>
            <p
              v-if="expiry"
              class="text-xs"
              :class="expiry <= clock.getTime() ? 'text-destructive' : 'text-muted-foreground'"
            >
              {{ $t('connection.credsExpireAt', { time: new Date(expiry).toLocaleString() }) }}
            </p>
          </div>
          <Button
            v-if="!recovery"
            type="button"
            size="sm"
            variant="outline"
            @click="selectMethod(auth.kind)"
          >
            {{ $t('connection.awsReplace') }}
          </Button>
        </div>
        <template v-if="auth.kind === 'accessKey' && !bound">
          <FormItem :label="$t('connection.accessKeyId')" required>
            <Input v-model="auth.accessKeyId" autocomplete="off" />
          </FormItem>
          <FormItem :label="$t('connection.secretAccessKey')" required>
            <div class="flex gap-1">
              <Input
                v-model="auth.secretAccessKey"
                :type="showSecret ? 'text' : 'password'"
                autocomplete="new-password"
              />
              <Button
                type="button"
                variant="ghost"
                class="w-8 h-8 shrink-0"
                :aria-pressed="showSecret"
                :aria-label="$t('connection.secretAccessKey')"
                @click="showSecret = !showSecret"
              >
                <EyeOff v-if="showSecret" class="h-4 w-4" />
                <Eye v-else class="h-4 w-4" />
              </Button>
            </div>
          </FormItem>
          <FormItem :label="$t('connection.awsToken')">
            <Input v-model="auth.sessionToken" type="password" autocomplete="new-password" />
          </FormItem>
        </template>
        <template v-if="(auth.kind === 'profile' || auth.kind === 'assumeRole') && !bound">
          <FormItem
            :label="
              auth.kind === 'profile'
                ? $t('connection.profileName')
                : $t('connection.assumeRoleSourceProfile')
            "
            required
          >
            <div class="flex gap-1">
              <SearchableSelect
                class="w-full"
                :model-value="profileName"
                :options="profileOptions"
                :search-threshold="0"
                :placeholder="$t('connection.selectProfile')"
                :loading="profilesBusy"
                @update:model-value="selectProfile"
              />
              <Button
                type="button"
                variant="ghost"
                class="w-8 h-8 shrink-0"
                :aria-label="$t('connection.awsRefreshProfiles')"
                :disabled="profilesBusy"
                @click="loadProfiles"
              >
                <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': profilesBusy }" />
              </Button>
            </div>
            <p v-if="!profilesBusy && !profiles.length" class="text-xs text-muted-foreground">
              {{ $t('connection.noProfilesDetected') }}
            </p>
          </FormItem>
        </template>
        <template v-if="auth.kind === 'assumeRole'">
          <template v-if="!bound">
            <FormItem :label="$t('connection.assumeRoleArn')" required>
              <SearchableSelect
                v-if="roleOptions.length"
                :model-value="auth.roleArn ?? ''"
                class="w-full"
                :options="roleOptions"
                allow-create
                :placeholder="$t('connection.assumeRoleArnPlaceholder')"
                @update:model-value="val => (auth.roleArn = String(val))"
              />
              <Input
                v-else
                :model-value="auth.roleArn ?? ''"
                :placeholder="$t('connection.assumeRoleArnPlaceholder')"
                @update:model-value="val => (auth.roleArn = String(val))"
              />
            </FormItem>
            <FormItem :label="$t('connection.assumeRoleExternalId')">
              <Input v-model="externalId" type="password" autocomplete="new-password" />
            </FormItem>
            <FormItem :label="$t('connection.assumeRoleMfaSerial')">
              <Input v-model="auth.mfaSerial" />
            </FormItem>
          </template>
          <FormItem v-if="auth.mfaSerial" :label="$t('connection.assumeRoleMfaToken')" required>
            <Input v-model="mfa" inputmode="numeric" autocomplete="one-time-code" maxlength="6" />
          </FormItem>
          <Button
            type="button"
            variant="outline"
            :disabled="
              busy ||
              !auth.sourceProfileName ||
              !auth.roleArn ||
              !region ||
              (!!auth.mfaSerial && !/^\d{6}$/.test(mfa))
            "
            @click="assume"
          >
            <Loader2 v-if="busy" class="h-4 w-4 animate-spin" />
            {{ $t('connection.assumeRoleButton') }}
          </Button>
        </template>
        <template v-if="auth.kind === 'sso'">
          <template v-if="!bound">
            <FormItem :label="$t('connection.ssoStartUrl')" required>
              <Input
                v-model="auth.startUrl"
                :disabled="!!device || busy"
                placeholder="https://my-sso-portal.awsapps.com/start"
                @update:model-value="inferRegion"
              />
            </FormItem>
            <FormItem :label="$t('connection.ssoRegion')" required>
              <SearchableSelect
                :model-value="auth.ssoRegion ?? ''"
                class="w-full"
                :options="regions"
                allow-create
                :disabled="!!device || busy"
                :placeholder="$t('connection.ssoRegion')"
                @update:model-value="val => (auth.ssoRegion = String(val))"
              />
            </FormItem>
          </template>
          <Alert v-if="device && waiting" variant="info">
            <AlertDescription class="space-y-2">
              <p role="status">{{ $t('connection.ssoWaiting') }}</p>
              <button
                type="button"
                class="underline break-all text-left"
                @click="open(device.verificationUri)"
              >
                {{ device.verificationUri }}
              </button>
              <p>
                {{ $t('connection.ssoEnterCode') }}
                <strong class="font-mono">{{ device.userCode }}</strong>
              </p>
            </AlertDescription>
          </Alert>
          <template v-if="device && authorized">
            <FormItem :label="$t('connection.ssoSelectAccount')" required>
              <SearchableSelect
                :model-value="account"
                :options="accounts"
                :search-threshold="0"
                :placeholder="$t('connection.ssoAccountPlaceholder')"
                :disabled="busy"
                class="w-full"
                @update:model-value="selectAccount"
              />
            </FormItem>
            <FormItem :label="$t('connection.ssoSelectRole')" required>
              <SearchableSelect
                v-model="role"
                :options="roles"
                :search-threshold="0"
                :loading="rolesBusy"
                :placeholder="$t('connection.ssoRolePlaceholder')"
                :disabled="!account || rolesBusy || busy"
                class="w-full"
              />
            </FormItem>
          </template>
          <div class="flex gap-2">
            <Button
              v-if="!device || authorized"
              type="button"
              variant="outline"
              :disabled="busy || !auth.startUrl || !auth.ssoRegion || (authorized && !role)"
              @click="authorized ? finishSso() : login()"
            >
              <Loader2 v-if="busy" class="h-4 w-4 animate-spin" />
              {{ authorized ? $t('dialogOps.confirm') : $t('connection.ssoLogin') }}
            </Button>
            <Button v-if="device || busy" type="button" variant="ghost" @click="cancel">
              {{ $t('dialogOps.cancel') }}
            </Button>
          </div>
        </template>
        <p v-if="success" class="text-primary text-xs" role="status">
          {{ $t('connection.testSuccess') }}
        </p>
        <p v-if="error" class="text-destructive text-body break-words" role="alert">{{ error }}</p>
      </template>
    </template>
  </section>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { openPlan } from '@/mobile/account';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useNow, useIntervalFn } from '@vueuse/core';
import { open } from '@tauri-apps/plugin-shell';
import { Eye, EyeOff, Loader2, RefreshCw } from '@lucide/vue';
import { useLang } from '@/lang';
import { UPGRADE_URL } from '@/common';
import { useConnectionStore, useEntitlementStore, connectionAuth } from '@/store';
import {
  awsApi,
  forgetAwsAuth,
  awsIdentityKey,
  awsExpiry,
  waitForSso,
  type AwsAuth,
  type AwsProfile,
  type AwsDevice,
} from '@/datasources';
import { SearchableSelect } from '@/components/ui/combobox';
import { FormItem } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';

const props = defineProps<{ allowLocal?: boolean; recovery?: boolean }>();
const emit = defineEmits<{ authorized: [auth: AwsAuth] }>();
const auth = defineModel<AwsAuth>({ required: true });
const region = defineModel<string>('region', { default: '' });
const endpoint = defineModel<string>('endpoint', { default: '' });
const store = useConnectionStore();
const entitlement = useEntitlementStore();
const lang = useLang();
const local = ref(!!(props.allowLocal && endpoint.value));
const showSecret = ref(false);
const busy = ref(false);
const success = ref(false);
const error = ref('');
const paid = computed(() => auth.value.kind !== 'accessKey');
const bound = computed(() => !!auth.value.identityId);
const clock = useNow({ scheduler: cb => useIntervalFn(cb, 1000) });
const expiry = computed(() => awsExpiry(auth.value) * 1000);
const describe = (a: AwsAuth) =>
  [a.profileName, a.accountId, a.principalRole || a.roleName || a.roleArn]
    .filter(Boolean)
    .join(' · ') || lang.t('connection.authAccessKey');
const description = computed(() => describe(auth.value));
const reusable = computed(() =>
  store.connections
    .flatMap(c => {
      const identity = connectionAuth(c);
      const key = awsIdentityKey(identity);
      return identity && key && (identity.kind === 'accessKey' || entitlement.isLocalUltimate)
        ? [{ label: c.name + ' · ' + describe(identity), value: key, identity }]
        : [];
    })
    .filter((row, i, rows) => rows.findIndex(r => r.value === row.value) === i),
);
const choices = computed(() => [
  ...reusable.value.map(({ label, value }) => ({ label, value })),
  { value: 'accessKey', label: lang.t('connection.authAccessKey') },
  { value: 'profile', label: lang.t('connection.authProfile') },
  { value: 'sso', label: lang.t('connection.authSso') },
  { value: 'assumeRole', label: lang.t('connection.authAssumeRole') },
  ...(props.allowLocal ? [{ value: 'local', label: lang.t('connection.localTarget') }] : []),
]);
const choice = computed(() =>
  local.value
    ? 'local'
    : (reusable.value.find(r => r.value === awsIdentityKey(auth.value))?.value ?? auth.value.kind),
);
const regions = computed(() =>
  Array.from(
    new Set([
      'us-east-1',
      'us-east-2',
      'us-west-1',
      'us-west-2',
      'af-south-1',
      'ap-east-1',
      'ap-east-2',
      'ap-south-1',
      'ap-south-2',
      'ap-southeast-1',
      'ap-southeast-2',
      'ap-southeast-3',
      'ap-southeast-4',
      'ap-southeast-5',
      'ap-southeast-6',
      'ap-southeast-7',
      'ap-northeast-1',
      'ap-northeast-2',
      'ap-northeast-3',
      'ca-central-1',
      'ca-west-1',
      'eu-central-1',
      'eu-central-2',
      'eu-west-1',
      'eu-west-2',
      'eu-west-3',
      'eu-north-1',
      'eu-south-1',
      'eu-south-2',
      'il-central-1',
      'me-central-1',
      'me-south-1',
      'mx-central-1',
      'sa-east-1',
      'cn-north-1',
      'cn-northwest-1',
      'us-gov-east-1',
      'us-gov-west-1',
      region.value,
      auth.value.ssoRegion,
    ]),
  ).flatMap(value => (value ? [{ label: value, value }] : [])),
);
const profiles = ref<AwsProfile[]>([]);
const profilesBusy = ref(false);
const profileName = computed(
  () =>
    (auth.value.kind === 'profile' ? auth.value.profileName : auth.value.sourceProfileName) ?? '',
);
const profileOptions = computed(() =>
  profiles.value.map(p => ({ value: p.profileName, label: p.profileName })),
);
const roleOptions = computed(() =>
  profiles.value.flatMap(p =>
    p.roleArn && p.sourceProfile === profileName.value
      ? [{ label: p.profileName + ' · ' + p.roleArn, value: p.roleArn }]
      : [],
  ),
);
const loadProfiles = async () => {
  if (!entitlement.isLocalUltimate || profilesBusy.value) return;
  profilesBusy.value = true;
  try {
    profiles.value = await awsApi.profiles();
  } catch (e) {
    error.value = String(e);
  } finally {
    profilesBusy.value = false;
  }
};
watch(
  () => auth.value.kind,
  kind => {
    if (['profile', 'assumeRole'].includes(kind)) void loadProfiles();
  },
  { immediate: true },
);
const selectProfile = (name: string) => {
  const p = profiles.value.find(p => p.profileName === name);
  if (!region.value && p?.region) region.value = p.region;
  auth.value =
    auth.value.kind === 'profile'
      ? {
          kind: 'profile',
          profileName: name,
          accountId: p?.accountId,
          roleName: p?.roleName,
          roleArn: p?.roleArn,
        }
      : { kind: 'assumeRole', sourceProfileName: name };
};
const inferRegion = (url: string | number) => {
  try {
    const host = new URL(String(url)).hostname;
    const guess =
      host.match(/\.([a-z0-9-]+)\.portal\.amazonaws\.com$/)?.[1] ??
      host.match(/\.portal\.([a-z0-9-]+)\.app\.aws$/)?.[1];
    if (guess) auth.value.ssoRegion = guess;
  } catch {
    /* Incomplete URL. */
  }
};
const device = ref<AwsDevice>();
const waiting = ref(false);
const authorized = ref(false);
const account = ref('');
const role = ref('');
const rolesBusy = ref(false);
type Option = { label: string; value: string };
const accounts = ref<Option[]>([]);
const roles = ref<Option[]>([]);
const externalId = ref('');
const mfa = ref('');
let generation = 0;
let controller: AbortController | undefined;
const cancel = () => {
  generation++;
  controller?.abort();
  if (device.value) void awsApi.cancel(device.value.requestId);
  device.value = undefined;
  accounts.value = [];
  roles.value = [];
  role.value = '';
  account.value = '';
  waiting.value = authorized.value = busy.value = rolesBusy.value = false;
  success.value = false;
  error.value = '';
  mfa.value = externalId.value = '';
};
const draftIdentities = new Set<string>();
const releaseDraft = (id: string) => {
  if (store.connections.some(c => connectionAuth(c)?.identityId === id)) return;
  void forgetAwsAuth(id).catch(reason => {
    store.credentialError = String(reason);
  });
};
onBeforeUnmount(() => {
  cancel();
  draftIdentities.forEach(releaseDraft);
});
const selectMethod = (value: string) => {
  cancel();
  showSecret.value = false;
  local.value = value === 'local';
  const existing = reusable.value.find(r => r.value === value);
  endpoint.value = local.value ? 'http://localhost:8000' : '';
  if (local.value) region.value = 'us-east-1';
  auth.value = existing
    ? { ...existing.identity }
    : local.value
      ? { kind: 'accessKey', accessKeyId: 'dummy', secretAccessKey: 'dummy' }
      : { kind: value as AwsAuth['kind'] };
};
const complete = async (reference: AwsAuth) => {
  if (props.recovery) {
    const original = auth.value;
    if (reference.identityId !== original.identityId) throw new Error('AWS identity changed');
    await awsApi.verify({ ...reference, principalId: original.principalId }, region.value);
  }
  cancel();
  auth.value = reference;
  success.value = true;
  emit('authorized', reference);
};
const assume = async () => {
  const tick = ++generation;
  busy.value = true;
  error.value = '';
  const request = {
    ...auth.value,
    stsRegion: auth.value.stsRegion || region.value,
    mfaSerial: auth.value.mfaSerial || undefined,
  };
  try {
    const result = await awsApi.assume(
      request,
      mfa.value || undefined,
      externalId.value || undefined,
    );
    if (result.identityId && result.identityId !== request.identityId) {
      if (tick !== generation) return releaseDraft(result.identityId);
      draftIdentities.add(result.identityId);
    }
    if (tick === generation) await complete(result);
  } catch (e) {
    if (tick === generation) error.value = String(e);
  } finally {
    if (tick === generation) {
      busy.value = false;
      mfa.value = '';
    }
  }
};
const finishSso = async () => {
  if (!device.value || !account.value || !role.value) return;
  const tick = generation;
  busy.value = true;
  try {
    const previousId = auth.value.identityId;
    const result = await awsApi.sso(device.value.requestId, account.value, role.value, previousId);
    if (result.identityId && result.identityId !== previousId) {
      if (tick !== generation) return releaseDraft(result.identityId);
      draftIdentities.add(result.identityId);
    }
    if (tick === generation) await complete(result);
  } catch (e) {
    if (tick === generation) error.value = String(e);
  } finally {
    if (tick === generation) busy.value = false;
  }
};
const selectAccount = async (id: string) => {
  if (!device.value) return;
  const tick = ++generation;
  account.value = id;
  roles.value = [];
  role.value = '';
  error.value = '';
  rolesBusy.value = true;
  try {
    const list = await awsApi.roles(device.value.requestId, id);
    if (tick !== generation) return;
    roles.value = list.map(r => ({ label: r.roleName, value: r.roleName }));
    if (!list.length) error.value = lang.t('connection.ssoNoRoles');
  } catch (e) {
    if (tick === generation) error.value = String(e);
  } finally {
    if (tick === generation) rolesBusy.value = false;
  }
};
const login = async () => {
  cancel();
  const tick = generation;
  const abort = new AbortController();
  controller = abort;
  busy.value = true;
  try {
    const d = await awsApi.start(auth.value.startUrl!, auth.value.ssoRegion!);
    if (tick !== generation) {
      await awsApi.cancel(d.requestId);
      return;
    }
    device.value = d;
    waiting.value = true;
    void open(d.verificationUri).catch(() => undefined);
    const status = await waitForSso(d, abort.signal);
    if (tick !== generation) return;
    waiting.value = false;
    if (status !== 'success') {
      cancel();
      if (status !== 'cancelled')
        error.value = lang.t(
          status === 'expired'
            ? 'connection.awsTimedOut'
            : status === 'denied'
              ? 'connection.awsDenied'
              : 'connection.awsLoginFailed',
        );
      return;
    }
    if (bound.value && auth.value.accountId && auth.value.roleName) {
      account.value = auth.value.accountId;
      role.value = auth.value.roleName;
      await finishSso();
      return;
    }
    const list = await awsApi.accounts(d.requestId);
    if (tick !== generation) return;
    accounts.value = list.map(a => ({
      label: a.accountName + ' (' + a.accountId + ')',
      value: a.accountId,
    }));
    authorized.value = true;
    if (!list.length) error.value = lang.t('connection.ssoNoAccounts');
  } catch (e) {
    if (tick === generation) {
      cancel();
      error.value = String(e);
    }
  } finally {
    if (tick === generation) busy.value = false;
  }
};
</script>
