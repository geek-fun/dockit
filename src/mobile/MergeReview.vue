<script setup lang="ts">
import type { Merge } from './accountSecurity';
import { useI18n } from 'vue-i18n';
defineProps<{ preview: Merge }>();
const { t } = useI18n();
</script>
<template>
  <section class="grid gap-3">
    <div
      v-for="key in ['keep', 'remove'] as const"
      :key="key"
      class="grid gap-1 border-b border-border pb-3"
    >
      <strong class="font-semibold break-words">
        {{ t(`accountSecurity.${key}`) }} · {{ preview[key].email || preview[key].accountId }}
      </strong>
      <span
        v-if="preview.keep.email && preview.keep.email === preview.remove.email"
        class="break-all text-xs"
      >
        {{ preview[key].accountId }}
      </span>
      <span>
        {{
          preview[key].methods
            .map(method =>
              method === 'password'
                ? t('mobileAccount.password')
                : method === 'google'
                  ? 'Google'
                  : 'Apple',
            )
            .join(' · ')
        }}
      </span>
      <span class="text-muted-foreground text-xs">
        {{ t('accountSecurity.desktop') }} {{ preview[key].desktop }} ·
        {{ t('accountSecurity.mobile') }} {{ preview[key].mobile }}
      </span>
      <span class="text-muted-foreground text-xs">
        {{
          t('accountSecurity.history', {
            trials: preview[key].trials.length,
            objects: preview[key].cloudObjects,
          })
        }}
      </span>
      <span v-for="(item, i) in preview[key].subscriptions" :key="i" class="break-words">
        {{ item.source }} · {{ item.plan }} · {{ item.status }}
        <strong v-if="item.renewalPossible">· {{ t('accountSecurity.renew') }}</strong>
      </span>
    </div>
    <p v-if="preview.reason" role="alert">
      {{ t(`accountSecurity.${preview.reason}`) }} {{ t('accountSecurity.blocked') }}
    </p>
    <p v-else>{{ t('accountSecurity.loss') }}</p>
  </section>
</template>
