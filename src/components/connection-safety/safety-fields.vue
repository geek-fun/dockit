<template>
  <div class="border-t mt-4 pt-3 space-y-3">
    <div class="grid grid-cols-2 gap-3">
      <FormItem :label="$t('connection.safety.environment')">
        <SearchableSelect
          class="w-full"
          :options="options"
          :model-value="environment || ''"
          :placeholder="$t('connection.safety.unset')"
          clearable
          @update:model-value="setEnvironment"
        />
      </FormItem>
      <FormItem :label="$t('connection.safety.label')">
        <Input v-model="label" maxlength="40" :placeholder="$t('connection.safety.label')" />
      </FormItem>
    </div>
    <label class="flex items-center justify-between gap-3 min-h-8 cursor-pointer text-body">
      {{ $t('connection.safety.readOnly') }}
      <Switch v-model:checked="readOnly" />
    </label>
    <label
      v-if="!readOnly"
      class="flex items-center justify-between gap-3 min-h-8 text-body cursor-pointer"
    >
      {{ $t('connection.safety.approval') }}
      <Switch
        :checked="environment === 'production' || protectedMode"
        :disabled="environment === 'production'"
        @update:checked="value => (protectedMode = value)"
      />
    </label>
    <p
      v-if="readOnly || protectedMode || environment === 'production'"
      class="text-xs text-muted-foreground"
      role="status"
    >
      {{ $t(readOnly ? 'connection.safety.readOnlyHelp' : 'connection.safety.approvalHelp') }}
    </p>
  </div>
</template>
<script setup lang="ts">
import { computed } from 'vue';
import { useLang } from '@/lang';
import type { ConnectionSafety } from '@/store';
import { SearchableSelect } from '@/components/ui/combobox';
import { FormItem } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
const lang = useLang();
const environment = defineModel<ConnectionSafety['environment']>('environment');
const label = defineModel<string>('label');
const readOnly = defineModel<boolean>('readOnly');
const protectedMode = defineModel<boolean>('protectedMode');
const options = computed(() =>
  (['development', 'test', 'staging', 'production'] as const).map(value => ({
    value,
    label: lang.t(`connection.safety.${value}`),
  })),
);
const setEnvironment = (value: string) => {
  environment.value = options.value.find(o => o.value === value)?.value;
};
</script>
