<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="user-nav-item ui-pressable"
        :class="{ 'user-avatar-item': userStore.isLoggedIn }"
        :aria-label="userStore.isLoggedIn ? userStore.displayName : $t('aside.user')"
        :title="userStore.isLoggedIn ? userStore.displayName : $t('aside.user')"
      >
        <template v-if="userStore.isLoggedIn">
          <img
            v-if="avatarRenderable"
            :src="userStore.avatar"
            class="user-avatar"
            alt=""
            @error="onAvatarError"
          />
          <DefaultAvatar v-else class="user-avatar shrink-0" :seed="userStore.displayName" />
          <span class="plan-dot" :class="planDotClass" />
        </template>
        <span v-else class="i-carbon-user-avatar nav-icon h-6 w-6" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverContent
      side="right"
      align="end"
      class="w-72 p-0"
      @open-auto-focus.prevent="panelRef?.focus()"
    >
      <div ref="panelRef" tabindex="-1" class="user-panel">
        <div class="user-panel-header">
          <img
            v-if="userStore.isLoggedIn && avatarRenderable"
            :src="userStore.avatar"
            class="user-panel-avatar"
            alt=""
            @error="onAvatarError"
          />
          <DefaultAvatar
            v-else-if="userStore.isLoggedIn"
            class="user-panel-avatar shrink-0"
            :seed="userStore.displayName"
          />
          <div class="user-panel-identity">
            <p class="user-panel-name">
              {{ userStore.isLoggedIn ? userStore.displayName : $t('plan.section.notLoggedIn') }}
            </p>
            <p v-if="userStore.isLoggedIn && userStore.email" class="user-panel-email">
              {{ userStore.email }}
            </p>
          </div>
          <TooltipProvider v-if="showRefreshAction" :delay-duration="300" disable-hoverable-content>
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  class="user-refresh-btn text-muted-foreground shrink-0 hover:text-foreground"
                  :class="isBusy && 'opacity-60 hover:bg-transparent hover:text-muted-foreground'"
                  :aria-label="refreshLabel"
                  :aria-disabled="isBusy || undefined"
                  :aria-busy="isBusy || undefined"
                  @click="handleRefresh"
                >
                  <RefreshCw
                    aria-hidden="true"
                    class="h-3.5 w-3.5"
                    :class="{ 'motion-safe:animate-spin': isBusy }"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ refreshLabel }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>

        <template v-if="userStore.isLoggedIn">
          <div class="user-panel-plan">
            <div class="flex items-center justify-between gap-2">
              <Badge :variant="badgeVariant">
                <Loader2
                  v-if="showBadgeSpinner"
                  aria-hidden="true"
                  class="mr-1 h-3 w-3 motion-safe:animate-spin"
                />
                {{ $t(`plan.state.${entitlementStore.planState}`) }}
              </Badge>
              <span v-if="cancelScheduled" class="user-panel-note">
                {{ $t('plan.section.cancelScheduled') }}
              </span>
            </div>
            <p
              v-if="planLine"
              ref="planNoteRef"
              aria-live="polite"
              class="user-panel-note"
              :style="planNoteStyle"
            >
              {{ planLine }}
            </p>
          </div>

          <div class="user-panel-actions">
            <Button
              v-if="entitlementStore.sessionExpired"
              size="sm"
              class="w-full"
              :disabled="isBusy"
              @click="handleLogin"
            >
              {{ $t('plan.section.loginLink') }}
            </Button>
            <Button
              variant="outline"
              size="sm"
              class="w-full"
              :disabled="isBusy"
              @click="handleManage"
            >
              <span class="i-carbon-launch mr-2 h-3.5 w-3.5" />
              {{ $t(isMobile ? 'mobileAccount.manage' : 'plan.nav.manage') }}
            </Button>
            <Button
              v-if="!isMobile && !entitlementStore.isLocalUltimate"
              size="sm"
              class="w-full user-upgrade-cta"
              :disabled="isBusy"
              @click="handleUpgrade"
            >
              <Sparkles class="mr-1.5 h-3.5 w-3.5" />
              {{ $t('plan.upgrade.cta') }}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="w-full"
              :disabled="isBusy"
              @click="handleLogout"
            >
              <span class="i-carbon-logout mr-2 h-3.5 w-3.5" />
              {{ $t('plan.section.logout') }}
            </Button>
          </div>
        </template>

        <div v-else class="user-panel-actions">
          <Button size="sm" class="w-full" @click="handleStartFree">
            {{ $t(isMobile ? 'mobileAccount.register' : 'plan.upgrade.startFree') }}
          </Button>
          <Button variant="outline" size="sm" class="w-full" @click="handleLogin">
            {{ $t('plan.section.loginLink') }}
          </Button>
        </div>
      </div>
    </PopoverContent>
  </Popover>
</template>

<script lang="ts" setup>
import { isMobile } from '@/mobile/platform';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { Loader2, RefreshCw, Sparkles } from '@lucide/vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import DefaultAvatar from '@/components/DefaultAvatar.vue';
import { openUpgradeDialog } from '@/components/upgrade';
import { authService, isSafeAvatarUrl } from '../../datasources/authService';
import { createAvatarFailureGuard, refreshAvatar, withLoadingDelay } from '../../common';
import { useEntitlementStore, useUserStore } from '../../store';

const { t } = useI18n();
const userStore = useUserStore();
const entitlementStore = useEntitlementStore();
const { view } = storeToRefs(entitlementStore);

const open = ref(false);
const recovering = ref(false);
const refreshing = ref(false);
const panelRef = ref<HTMLElement | null>(null);
const planNoteRef = ref<HTMLElement | null>(null);
const lockedNoteMinHeight = ref<number | null>(null);

const isBusy = computed(() => recovering.value || refreshing.value);
const showRefreshAction = computed(() => userStore.isLoggedIn && !entitlementStore.sessionExpired);
const showBadgeSpinner = computed(
  () => entitlementStore.planState === 'checking' || (recovering.value && !showRefreshAction.value),
);
const refreshLabel = computed(() =>
  isBusy.value ? t('plan.state.checking') : t('plan.section.refresh'),
);
const planNoteStyle = computed(() =>
  lockedNoteMinHeight.value ? { minHeight: `${lockedNoteMinHeight.value}px` } : undefined,
);

const isSafeAvatar = computed(() => isSafeAvatarUrl(userStore.avatar, import.meta.env.DEV));

const avatarBroken = ref(false);
const avatarFailure = createAvatarFailureGuard(() => {
  avatarBroken.value = false;
});

const avatarRenderable = computed(() => isSafeAvatar.value && !avatarBroken.value);

const onAvatarError = () => {
  avatarBroken.value = true;
  if (avatarFailure.recordFailed(userStore.avatar)) void refreshAvatar();
};

watch(
  [() => userStore.avatar, () => userStore.sessionRevision],
  ([, revision], [, previousRevision]) => {
    if (revision === previousRevision) avatarFailure.cancelRetry();
    else avatarFailure.reset();
    avatarBroken.value = false;
  },
);
onBeforeUnmount(avatarFailure.cancelRetry);

const badgeVariant = computed(() => {
  // A dead session degrades the badge — the cached entitlement is no longer
  // a verified server answer, the login CTA is the primary action.
  if (entitlementStore.sessionExpired) return 'outline' as const;
  if (entitlementStore.planState === 'ultimate') return 'default' as const;
  if (entitlementStore.planState === 'unknown') return 'outline' as const;
  return 'secondary' as const;
});
const planDotClass = computed(() => {
  if (entitlementStore.sessionExpired) return 'unknown';
  return entitlementStore.planState === 'unknown' ? 'unknown' : entitlementStore.planState;
});

const cancelScheduled = computed(() => entitlementStore.cancelScheduled);

const planLine = computed(() => {
  // Active recovery in flight — show the checking copy, never a stale answer.
  if (recovering.value) {
    return t('plan.state.checking');
  }
  // A stale cached entitlement must never out-voice the re-login instruction.
  if (entitlementStore.sessionExpired) {
    return t('plan.section.sessionExpired');
  }
  const release = view.value?.appReleaseDate;
  if (entitlementStore.isCloudUltimate && view.value?.ultimateExpiresAt) {
    return t('plan.section.expiresAt', {
      time: new Date(view.value.ultimateExpiresAt).toLocaleDateString(),
    });
  }
  if (entitlementStore.isLocalUltimate) {
    return t('plan.section.versionPermanent');
  }
  if (view.value === null) {
    return t('plan.state.checking');
  }
  if (entitlementStore.hasEntitlementError) {
    return t('plan.section.checkFailed');
  }
  return t('plan.section.versionLockedOut', { date: release ?? '' });
});

const handleManage = async () => {
  open.value = false;
  await authService.openConsoleUrl();
};

const handleUpgrade = () => {
  open.value = false;
  openUpgradeDialog();
};

// One silent recovery attempt per panel open while the session is degraded:
// rotate the lease / re-verify entitlements, and if the session is
// definitively unrenewable the store resolves it to the logged-out look.
const runSync = async (mode: 'recover' | 'refresh') => {
  if (isBusy.value) return;
  const activeFlag = mode === 'recover' ? recovering : refreshing;
  if (mode === 'recover' && planNoteRef.value) {
    lockedNoteMinHeight.value = planNoteRef.value.offsetHeight;
  }
  activeFlag.value = true;
  try {
    const task =
      mode === 'recover'
        ? entitlementStore.attemptSessionRecovery()
        : entitlementStore.refreshEntitlement(true);
    await withLoadingDelay(task.catch(() => undefined));
  } finally {
    activeFlag.value = false;
    lockedNoteMinHeight.value = null;
  }
};

const recoveryNeeded = () => {
  if (entitlementStore.sessionPhase === 'anonymous') return false;
  return entitlementStore.sessionExpired || entitlementStore.hasEntitlementError;
};

watch(open, isOpen => {
  if (isOpen && recoveryNeeded()) {
    void runSync('recover');
  }
});

const handleRefresh = () => {
  void runSync(entitlementStore.hasEntitlementError ? 'recover' : 'refresh');
};

// account-scoped — revoke the lease server-side (best-effort) before clearing
const handleLogout = async () => {
  open.value = false;
  await entitlementStore.clearSessionState();
};

const handleLogin = async () => {
  open.value = false;
  await authService.openLoginUrl();
};

const handleStartFree = async () => {
  open.value = false;
  await authService.openRegisterUrl();
};
</script>

<style scoped>
.user-nav-item {
  width: 100%;
  height: 40px;
  margin: 10px 0;
  padding: 0;
  border: none;
  background: transparent;
  display: flex;
  box-sizing: border-box;
  justify-content: center;
  align-items: center;
  color: hsl(var(--foreground));
  cursor: pointer;
}

.user-nav-item:focus-visible {
  outline: 2px solid hsl(var(--foreground));
  outline-offset: -2px;
}

.user-nav-item .nav-icon {
  opacity: 0.4;
  transition: opacity var(--motion-fast, 150ms) ease-out;
}

.user-nav-item:hover .nav-icon {
  opacity: 0.9;
}

@media (prefers-reduced-motion: reduce) {
  .user-nav-item .nav-icon {
    transition: none;
  }
}

.user-avatar-item {
  position: relative;
}

.user-avatar {
  height: 26px;
  width: 26px;
  border-radius: 50%;
  object-fit: cover;
}

.user-initials {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--font-size-dense);
  font-weight: 600;
  color: hsl(var(--foreground));
  background: hsl(var(--accent));
  letter-spacing: 0.02em;
}

.plan-dot {
  position: absolute;
  right: 4px;
  bottom: 4px;
  height: 9px;
  width: 9px;
  border-radius: 50%;
  border: 2px solid hsl(var(--chrome));
  box-sizing: content-box;
}

.plan-dot.ultimate {
  background: hsl(var(--primary));
}

.plan-dot.community {
  background: hsl(var(--muted-foreground));
}

.plan-dot.unknown {
  background: rgb(245 158 11);
}

.user-panel {
  display: flex;
  flex-direction: column;
}

.user-panel:focus {
  outline: none;
}

.user-panel-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 10px 12px 14px;
  border-bottom: 1px solid hsl(var(--border));
}

.user-panel-avatar {
  height: 38px;
  width: 38px;
  border-radius: 50%;
  object-fit: cover;
  border: 1px solid hsl(var(--border));
  flex-shrink: 0;
}

.user-panel-identity {
  flex: 1;
  min-width: 0;
}

.user-refresh-btn {
  margin-left: auto;
}

.user-panel-name {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: hsl(var(--foreground));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.user-panel-email {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.user-panel-plan {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 14px;
  border-bottom: 1px solid hsl(var(--border));
}

.user-panel-note {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
}

.user-panel-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
}

.user-upgrade-cta {
  border: 1px solid hsl(var(--primary) / 0.55);
  background-color: hsl(var(--primary) / 0.08);
  color: hsl(var(--primary));
  font-weight: 600;
}

.user-upgrade-cta:hover {
  background-color: hsl(var(--primary) / 0.15);
  color: hsl(var(--primary));
}
</style>
