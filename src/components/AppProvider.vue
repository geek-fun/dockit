<template>
  <div class="app-provider h-full w-full">
    <slot></slot>
    <AboutDialog ref="aboutDialog" />
    <MobileAccount v-if="isMobile" />
    <UpgradeDialog v-else />
    <DeviceReplaceDialog v-if="!isMobile" />
  </div>
</template>

<script lang="ts" setup>
import MobileAccount from '@/mobile/MobileAccount.vue';
import { restoreMobile } from '@/mobile/account';
import { isMobile } from '@/mobile/platform';
import { watch, onMounted, onUnmounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import {
  ThemeType,
  useAppStore,
  useDeviceStore,
  useEntitlementStore,
  useUserStore,
} from '../store';
import {
  configureAvatarRefresh,
  createSessionLifecycle,
  ensureFreshAvatar,
  parseJwtStringClaim,
  resolveAvatarExpiresSec,
  type AvatarRefreshPorts,
} from '../common';
import { useAppUpdater, useMessageService } from '@/composables';
import { currentUiLocaleTag, lang } from '../lang';
import { resolveAvatarUrl } from '../datasources';
import AboutDialog from './AboutDialog.vue';
import UpgradeDialog from './upgrade/UpgradeDialog.vue';
import DeviceReplaceDialog from './DeviceReplaceDialog.vue';

const appStore = useAppStore();
const { setUiThemeType } = appStore;
const { uiThemeType, themeType } = storeToRefs(appStore);

const userStore = useUserStore();
const entitlementStore = useEntitlementStore();
const deviceStore = useDeviceStore();
const { checkForUpdates } = useAppUpdater();
const message = useMessageService();

const aboutDialog = ref<InstanceType<typeof AboutDialog> | null>(null);
let showAboutListener: UnlistenFn | undefined;
let checkForUpdatesListener: UnlistenFn | undefined;

const sysPreferLight = window.matchMedia('(prefers-color-scheme: light)');

const avatarRefreshPorts: AvatarRefreshPorts = {
  read: () =>
    userStore.isLoggedIn
      ? { url: userStore.avatar, expiresAtSec: userStore.avatarExpiresAt }
      : null,
  apply: (url, expiresAtSec) => userStore.setAvatar(url, expiresAtSec),
  fetch: async () => {
    // Handoffs from older console builds can omit userId — the JWT carries
    // the stable account id.
    const userId = userStore.userId || parseJwtStringClaim(userStore.accessToken, 'id') || '';
    if (!userStore.accessToken || !userId) {
      throw new Error('avatar refresh requires an authenticated session');
    }
    const result = await invoke<{ avatarUrl?: string; expiresAt?: number | null }>(
      'refresh_avatar',
      { token: userStore.accessToken, userId },
    );
    return { avatarUrl: result.avatarUrl ?? '', expiresAtSec: result.expiresAt ?? null };
  },
};

watch(
  () => userStore.sessionRevision,
  () => configureAvatarRefresh(avatarRefreshPorts),
  {
    immediate: true,
    flush: 'sync',
  },
);

const sessionLifecycle = createSessionLifecycle({
  syncUiLocale: () => invoke<void>('set_ui_locale', { locale: currentUiLocaleTag() }),
  read: () => ({
    token: userStore.accessToken,
    refreshToken: userStore.refreshToken,
    revision: userStore.sessionRevision,
  }),
  authenticate: payload => {
    entitlementStore.view = null;
    entitlementStore.sessionRejections = 0;
    deviceStore.$reset();
    const avatar = resolveAvatarUrl(payload.avatar ?? '');
    userStore.setAuth(
      payload.token,
      payload.username ?? '',
      payload.email ?? '',
      payload.userId ?? '',
      avatar,
      resolveAvatarExpiresSec(avatar, payload.avatarExpiresAt ?? 0) ?? 0,
    );
    if (isMobile) userStore.setRefreshToken(payload.token);
  },
  applyRotation: payload =>
    userStore.applySessionRefresh(
      payload.previousRefreshToken,
      payload.accessToken,
      payload.refreshToken,
    ),
  seed: payload => entitlementStore.seedFromHandoff(payload),
  hydrate: () => entitlementStore.hydrate(),
  refresh: () => entitlementStore.refreshEntitlement(true),
  ensureFreshAvatar: () => (isMobile ? Promise.resolve() : ensureFreshAvatar()),
  // Mobile sign-in must not register a desktop activation or replace a desktop device.
  activate: force => (isMobile ? Promise.resolve() : deviceStore.ensureActivated(force)),
  clearCache: () => entitlementStore.clearCachedEntitlement(),
  rotate: refreshToken => invoke('rotate_session_now', { refreshToken }),
  listenAuth: handler =>
    isMobile
      ? Promise.resolve(() => {})
      : listen('dockit://auth', event => handler(event.payload as Parameters<typeof handler>[0])),
  listenRotation: handler =>
    listen('session-refreshed', event => handler(event.payload as Parameters<typeof handler>[0])),
  consumeAuth: () => (isMobile ? restoreMobile() : invoke('consume_pending_auth')),
});

const handleSystemThemeChange = (event: MediaQueryListEvent | MediaQueryList) => {
  setUiThemeType(event.matches ? ThemeType.LIGHT : ThemeType.DARK);
};

watch(() => lang.global.locale.value, sessionLifecycle.syncUiLocale);

onMounted(async () => {
  if (themeType.value === ThemeType.AUTO) {
    handleSystemThemeChange(sysPreferLight);
    sysPreferLight.addEventListener('change', handleSystemThemeChange);
  }

  showAboutListener = await listen('showAbout', () => {
    aboutDialog.value?.show();
  });

  checkForUpdatesListener = await listen('checkForUpdates', () => {
    checkForUpdates(true);
  });

  await sessionLifecycle.start();
});

onUnmounted(() => {
  sysPreferLight.removeEventListener('change', handleSystemThemeChange);
  showAboutListener?.();
  checkForUpdatesListener?.();
  sessionLifecycle.dispose();
  configureAvatarRefresh(null);
});

// Definite session loss (lease rejected, or bearer dead without a lease) is
// resolved to the logged-out look in the store — surface the single notice.
watch(
  () => entitlementStore.sessionLostNotice,
  noticeAt => {
    if (!noticeAt) return;
    const messageText = [lang.global.t('plan.section.sessionLostSignedOut')];
    if (entitlementStore.sessionRemovalFailed)
      messageText.push(lang.global.t('mobileAccount.storage'));
    message.warning(messageText.join(' '), {
      duration: 6000,
      closable: true,
    });
  },
);

watch(
  uiThemeType,
  newTheme => {
    document.documentElement.setAttribute('theme', newTheme);
  },
  { immediate: true },
);
</script>
