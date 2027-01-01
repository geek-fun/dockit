<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useEntitlementStore } from '@/store/entitlementStore';
import { useDeviceStore } from '@/store/deviceStore';
import { useUserStore } from '@/store/userStore';
import {
  accountPage as page,
  accountRequest,
  appStoreBilling,
  type AccountPage,
  type AuthResult,
  type MobileProviders,
} from './account';
import AccountSecurity from './AccountSecurity.vue';
import SubscriptionPage from './SubscriptionPage.vue';
import { useAppleBilling } from './appleBilling';
import VerifyAccount from './VerifyAccount.vue';

const { t } = useI18n();
const billing = useAppleBilling();
let returnToBilling = false;
const account = useUserStore();
const plan = useEntitlementStore();
const device = useDeviceStore();
const email = ref('');
const password = ref('');
const code = ref('');
const consent = ref(false);
const byCode = ref(false);
const busy = ref(false);
const verifying = ref(false);
const message = ref('');
const error = ref('');
const cooldown = ref(0);
const providers = ref<MobileProviders>({ apple: false, google: false });
const pending = ref<{ confirmation: string; model: string; deviceClass: 'phone' | 'tablet' }>();
const registration = ref('');
const guest = computed(() => page.value === 'login' || page.value === 'register');
const signUp = computed(() => page.value === 'register');
const needsCode = computed(() => signUp.value || byCode.value);
const locked = computed(() => verifying.value || busy.value);
let interval: number | undefined;
let providerRequest = 0;
const label = (key: string) => t(`mobileAccount.${key}`);

const clear = () => {
  message.value = '';
  error.value = '';
  password.value = '';
  consent.value = false;
  code.value = '';
  verifying.value = false;
  byCode.value = false;
};

watch(
  page,
  (next, old) => {
    clear();
    if (next !== 'replace') pending.value = undefined;
    if (next !== 'consent') registration.value = '';
    if (!next) {
      providerRequest++;
      email.value = '';
      returnToBilling = false;
    }
    if (next === 'billing' && (!appStoreBilling || !account.isLoggedIn)) {
      returnToBilling = appStoreBilling;
      page.value = 'manage';
      return;
    }
    if (next === 'manage' && !account.isLoggedIn) page.value = 'login';
    if (next && (!old || (next === 'login' && old === 'manage'))) {
      providers.value = { apple: false, google: false, sandbox: appStoreBilling };
      email.value = account.email;
      const request = ++providerRequest;
      void accountRequest<MobileProviders>('providers')
        .then(result => {
          if (!result || request !== providerRequest) return;
          providers.value = result;
          if (result.sandbox && (page.value === 'register' || page.value === 'reset')) {
            page.value = 'login';
          }
        })
        .catch(() => {
          if (request === providerRequest && appStoreBilling && guest.value) {
            error.value = t('appleBilling.unverified');
          }
        });
    }
  },
  { flush: 'sync' },
);

watch(
  () => account.sessionRevision,
  () => {
    if (page.value === 'billing') {
      busy.value = false;
      page.value = null;
    }
  },
  { flush: 'sync' },
);

const navigate = (next: AccountPage | null) => {
  if (busy.value) return;
  if (page.value === 'replace' || page.value === 'consent')
    void accountRequest('cancel').catch(() => {});
  page.value = next;
};

const security = ref<InstanceType<typeof AccountSecurity>>();
const returnFromAccount = () => {
  if (busy.value || security.value?.backFromChild()) return;
  if (page.value === 'billing') {
    navigate('manage');
    return;
  }
  if (verifying.value) {
    verifying.value = false;
    return;
  }
  navigate(
    page.value === 'reset' || page.value === 'consent' || page.value === 'replace' ? 'login' : null,
  );
};
const showError = (e: unknown) => {
  const reason = String(e);
  if (reason.includes('SESSION_REJECTED')) return label('expired');
  if (reason === '429' || reason === '4291' || reason === '4292')
    return label(reason === '429' ? 'slow' : 'verifyError');
  if (reason === '5041' || reason === '5044') return label('modelError');
  if (reason === '5043') return label('expired');
  if (reason === '4012' || reason === '4013') return label('conflict');
  if (reason === '4014') return label('needPassword');
  if (reason === 'network') return label('network');
  if (reason === 'account_storage') return label('storage');
  return label('failed');
};

const run = async (task: () => Promise<void>) => {
  if (busy.value) return;
  busy.value = true;
  message.value = '';
  error.value = '';
  try {
    await task();
  } catch (e) {
    if (String(e) !== 'cancelled') error.value = showError(e);
  } finally {
    busy.value = false;
  }
};

const sendCode = () =>
  run(async () => {
    if (cooldown.value) return;
    await accountRequest('code', { email: email.value.trim(), register: signUp.value });
    cooldown.value = 60;
    message.value = label('sent');
    window.clearInterval(interval);
    interval = window.setInterval(() => {
      if (--cooldown.value <= 0) window.clearInterval(interval);
    }, 1000);
  });

const accept = async (result: AuthResult) => {
  if ('confirmation' in result) {
    pending.value = result;
    page.value = 'replace';
    return;
  }
  if ('registration' in result) {
    registration.value = result.registration;
    page.value = 'consent';
    return;
  }
  if (!result.handle || !result.accountId) throw new Error();
  plan.view = null;
  plan.sessionRejections = 0;
  device.$reset();
  account.setAuth(result.handle, result.email, result.email, result.accountId);
  account.setRefreshToken(result.handle);
  await plan.clearCachedEntitlement();
  await plan.refreshEntitlement(true);
  page.value = returnToBilling && account.isLoggedIn ? 'billing' : null;
  returnToBilling = false;
};

const verifyEmail = (verification: string) => {
  if (!verifying.value) return;
  verifying.value = false;
  const fields = { email: email.value.trim(), verification };
  void run(async () => {
    if (signUp.value) {
      await accept(
        await accountRequest<AuthResult>('register', {
          ...fields,
          password: password.value,
          code: code.value,
          consent: consent.value,
        }),
      );
    } else if (byCode.value) {
      await accept(await accountRequest<AuthResult>('loginCode', { ...fields, code: code.value }));
    } else {
      await accept(
        await accountRequest<AuthResult>('login', { ...fields, password: password.value }),
      );
    }
  });
};

const signIn = (provider: 'apple' | 'google') =>
  run(async () => {
    await accept(await accountRequest<AuthResult>('provider', { provider }));
  });
const legal = (document: 'terms' | 'privacy') =>
  run(async () => {
    await accountRequest('legal', { document });
  });
const submit = () => {
  if (locked.value) return;
  if (guest.value) {
    error.value = '';
    message.value = '';
    verifying.value = true;
    return;
  }
  void run(async () => {
    if (page.value === 'reset') {
      await accountRequest('reset', { email: email.value.trim() });
      page.value = 'login';
      message.value = label('resetSent');
    } else if (page.value === 'replace' && pending.value) {
      await accept(
        await accountRequest<AuthResult>('confirm', { confirmation: pending.value.confirmation }),
      );
    } else if (page.value === 'consent') {
      await accept(
        await accountRequest<AuthResult>('consent', {
          registration: registration.value,
          consent: consent.value,
        }),
      );
    }
  });
};
const signedOut = (info: string) => {
  page.value = 'login';
  email.value = '';
  message.value = info;
};
const toggleMethod = () => {
  byCode.value = !byCode.value;
  password.value = '';
  code.value = '';
  error.value = '';
  message.value = '';
};
onBeforeUnmount(() => window.clearInterval(interval));
</script>

<template>
  <Dialog :open="Boolean(page)" @update:open="value => !value && returnFromAccount()">
    <DialogContent
      v-if="page"
      surface="page"
      :busy="busy"
      class="account-sheet gap-3 rounded-xl p-5"
      :class="page === 'manage' || page === 'billing' ? 'max-w-[440px]' : 'max-w-[400px]'"
      :show-close="!busy"
    >
      <DialogTitle
        v-if="page !== 'manage' && page !== 'billing'"
        class="text-base font-semibold pr-7"
      >
        {{ label(guest ? 'manage' : page) }}
      </DialogTitle>
      <SubscriptionPage
        v-if="page === 'billing' && appStoreBilling"
        :billing="billing"
        @update:busy="busy = $event"
      />
      <AccountSecurity
        v-else-if="page === 'manage'"
        ref="security"
        v-model:busy="busy"
        :providers="providers"
        @billing="navigate('billing')"
        @dismiss="page = null"
        @signed-out="signedOut"
      />
      <form v-else class="grid gap-3" @submit.prevent="submit">
        <div v-if="guest && !providers.sandbox" class="grid grid-cols-2 rounded-lg bg-muted p-1">
          <button
            v-for="mode in ['login', 'register'] as const"
            :key="mode"
            type="button"
            :disabled="locked"
            class="rounded-md font-medium"
            :class="page === mode ? 'bg-background shadow-sm' : 'text-muted-foreground'"
            :aria-pressed="page === mode"
            @click="navigate(mode)"
          >
            {{ label(mode) }}
          </button>
        </div>
        <label v-if="guest || page === 'reset'" class="grid gap-1.5">
          {{ label('email') }}
          <Input
            v-model="email"
            type="email"
            inputmode="email"
            name="email"
            autocomplete="username"
            required
            :disabled="locked"
            autocorrect="off"
            :spellcheck="false"
          />
        </label>
        <div v-if="guest && needsCode" class="flex items-end gap-2">
          <label class="min-w-0 flex-1 grid gap-1.5">
            {{ label('code') }}
            <Input
              v-model="code"
              name="code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              pattern="[0-9]{6}"
              maxlength="6"
              required
              :disabled="locked"
            />
          </label>
          <Button
            type="button"
            variant="outline"
            :disabled="locked || !!cooldown || !/^\S+@\S+\.\S+$/.test(email.trim())"
            @click="sendCode"
          >
            {{ cooldown ? cooldown + ' s' : label('send') }}
          </Button>
        </div>
        <label v-if="guest && !byCode" class="grid gap-1.5">
          {{ label('password') }}
          <Input
            v-model="password"
            name="password"
            type="password"
            :autocomplete="signUp ? 'new-password' : 'current-password'"
            :minlength="signUp ? 8 : 1"
            maxlength="1024"
            required
            :disabled="locked"
          />
          <span v-if="signUp" class="text-xs text-muted-foreground">{{ label('minimum') }}</span>
        </label>
        <p v-if="page === 'replace' && pending">
          {{ t('mobileAccount.replaceHint', { model: pending.model }) }}
        </p>
        <label v-if="signUp || page === 'consent'" class="flex gap-2 items-center">
          <input
            v-model="consent"
            type="checkbox"
            class="shrink-0 h-5 w-5"
            required
            :disabled="locked"
          />
          {{ label('agree') }}
        </label>
        <div v-if="verifying" role="status" class="grid gap-1">
          {{ label('verify') }}
          <VerifyAccount
            :register="signUp"
            @verified="verifyEmail"
            @failed="
              verifying = false;
              error = label('verifyError');
            "
          />
        </div>
        <p v-if="message" role="status" class="text-muted-foreground">{{ message }}</p>
        <Button
          v-if="!verifying"
          class="w-full"
          type="submit"
          :disabled="busy || ((signUp || page === 'consent') && !consent)"
        >
          {{ busy ? label('wait') : label(page === 'reset' ? 'sendReset' : page) }}
        </Button>
        <Button v-else type="button" variant="outline" @click="verifying = false">
          {{ label('cancel') }}
        </Button>
        <div
          v-if="page === 'login' && !providers.sandbox"
          class="flex flex-wrap justify-between gap-x-3"
        >
          <button
            type="button"
            class="text-primary underline"
            :disabled="locked"
            @click="toggleMethod"
          >
            {{ label(byCode ? 'usePassword' : 'useCode') }}
          </button>
          <button
            type="button"
            class="text-primary underline"
            :disabled="locked"
            @click="navigate('reset')"
          >
            {{ label('reset') }}
          </button>
        </div>
        <template v-if="guest && !locked">
          <button
            v-if="providers.apple"
            class="rounded-lg bg-black text-white dark:bg-white dark:text-black font-medium"
            type="button"
            @click="signIn('apple')"
          >
            {{ label('apple') }}
          </button>
          <button
            v-if="providers.google"
            class="rounded-lg border border-border font-medium"
            type="button"
            @click="signIn('google')"
          >
            {{ label('google') }}
          </button>
        </template>
        <Button
          v-if="!guest"
          type="button"
          variant="outline"
          :disabled="busy"
          @click="navigate('login')"
        >
          {{ label('cancel') }}
        </Button>
      </form>
      <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
      <div
        v-if="page !== 'billing'"
        class="flex flex-wrap justify-center gap-x-4 text-xs text-muted-foreground"
      >
        <button type="button" class="underline" :disabled="locked" @click="legal('terms')">
          {{ label('terms') }}
        </button>
        <button type="button" class="underline" :disabled="locked" @click="legal('privacy')">
          {{ label('privacy') }}
        </button>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.account-sheet {
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.account-sheet input:not([type='checkbox']),
.account-sheet button {
  min-height: 44px;
  touch-action: manipulation;
}
.account-sheet label {
  font-weight: 500;
}
.account-sheet input[type='checkbox'] {
  accent-color: var(--primary);
}
</style>
