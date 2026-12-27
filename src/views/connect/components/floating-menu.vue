<template>
  <div ref="root" class="floating-menu-container" @keydown.esc.stop="collapse">
    <Button
      ref="button"
      type="button"
      :aria-label="$t('connection.new')"
      :aria-expanded="isExpanded"
      :data-navigation-back="isMobile && isExpanded ? '' : undefined"
      class="floating-button"
      @click="isExpanded = !isExpanded"
    >
      <DatabaseZap class="size-4" />
      {{ $t('connection.new') }}
      <ChevronDown class="size-3.5" />
    </Button>
    <div v-if="isExpanded" class="secondary-buttons" :class="{ 'touch-options': isMobile }">
      <Button
        v-for="db in databaseTypes"
        :key="db.value"
        variant="ghost"
        class="secondary-button"
        :aria-label="db.label"
        @click="handleSelect(db.value)"
      >
        <component :is="db.icon" class="size-4" />
        {{ db.value === 'sshProfile' ? $t('connection.ssh.profile') : db.label }}
      </Button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { ref, h } from 'vue';
import { onClickOutside } from '@vueuse/core';
import { Key, DatabaseZap, ChevronDown } from '@lucide/vue';
import { Button } from '@/components/ui/button';

import { DatabaseType } from '@/store';
import elasticsearch from '../../../assets/svg/elasticsearch.svg';
import opensearch from '../../../assets/svg/db-opensearch.svg';
import easysearch from '../../../assets/svg/easysearch.svg';
import dynamoDB from '../../../assets/svg/dynamoDB.svg';
import mongodb from '../../../assets/svg/mongodb.svg';

export type FloatingMenuAction = DatabaseType | 'sshProfile';

const emit = defineEmits<{
  select: [action: FloatingMenuAction];
}>();

const isExpanded = ref(false);
const root = ref<HTMLElement>();
const button = ref<InstanceType<typeof Button>>();
const collapse = () => {
  isExpanded.value = false;
  button.value?.$el?.focus();
};
onClickOutside(root, () => (isExpanded.value = false));

const SshIcon = () => h(Key, { class: 'h-5 w-5' });

const databaseTypes: Array<{ value: FloatingMenuAction; icon: any; label: string }> = [
  { value: DatabaseType.ELASTICSEARCH, icon: elasticsearch, label: 'Elasticsearch' },
  { value: DatabaseType.OPENSEARCH, icon: opensearch, label: 'OpenSearch' },
  { value: DatabaseType.EASYSEARCH, icon: easysearch, label: 'EasySearch' },
  { value: DatabaseType.DYNAMODB, icon: dynamoDB, label: 'DynamoDB' },
  { value: DatabaseType.MONGODB, icon: mongodb, label: 'MongoDB' },
  { value: 'sshProfile', icon: SshIcon, label: 'SSH Profile' },
];

const handleSelect = (action: FloatingMenuAction) => {
  isExpanded.value = false;
  emit('select', action);
};
</script>

<style scoped>
.floating-menu-container {
  position: relative;
  flex-shrink: 0;
}
.floating-button {
  gap: 7px;
  padding-inline: 12px;
}
.secondary-buttons {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 15;
  display: grid;
  gap: 2px;
  min-width: 196px;
  padding: 4px;
  background: hsl(var(--popover));
  color: hsl(var(--popover-foreground));
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius);
  box-shadow: 0 6px 20px hsl(var(--foreground) / 0.09);
  max-height: calc(100vh - 126px);
  overflow-y: auto;
}
.secondary-button {
  justify-content: start;
  gap: 12px;
  padding: 0 12px;
}
.touch-options .secondary-button {
  min-height: 44px;
}
</style>
