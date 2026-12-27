<script setup lang="ts">
import type { Method, Verification } from './accountSecurity';
import { useI18n } from 'vue-i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { credential } from './accountSecurity';

defineProps<{ methods: Method[]; other?: boolean }>();
const value = defineModel<Verification>({ required: true });
const { t } = useI18n();
</script>

<template>
  <fieldset class="grid gap-2 min-w-0">
    <legend class="text-sm font-medium mb-2">
      {{ t(other ? 'accountSecurity.other' : 'accountSecurity.owner') }}
    </legend>
    <div v-if="methods.length > 1" class="flex flex-wrap gap-1.5">
      <Button
        v-for="m in methods"
        :key="m"
        type="button"
        size="sm"
        :variant="m === value.method ? 'default' : 'outline'"
        :aria-pressed="m === value.method"
        @click="value = credential(m)"
      >
        {{ m === 'password' ? t('mobileAccount.password') : m === 'apple' ? 'Apple' : 'Google' }}
      </Button>
    </div>
    <template v-if="value.method === 'password'">
      <label v-if="other" class="grid gap-1">
        {{ t('mobileAccount.email') }}
        <Input
          v-model="value.email"
          type="email"
          name="other-email"
          autocomplete="section-other username"
          inputmode="email"
          required
        />
      </label>
      <label class="grid gap-1">
        {{ t(other ? 'mobileAccount.password' : 'accountSecurity.current') }}
        <Input
          v-model="value.password"
          type="password"
          :name="other ? 'other-password' : 'password'"
          :autocomplete="
            other ? 'section-other current-password' : 'section-owner current-password'
          "
          maxlength="1024"
          required
        />
      </label>
    </template>
    <p v-else class="text-muted-foreground">
      {{
        t('accountSecurity.verifyWith', { provider: value.method === 'apple' ? 'Apple' : 'Google' })
      }}
    </p>
  </fieldset>
</template>
