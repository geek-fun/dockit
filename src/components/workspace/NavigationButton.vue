<script setup lang="ts">
defineProps<{ item: { name: string; iconClass: string }; active: boolean; label?: boolean }>();
</script>
<template>
  <button
    type="button"
    class="icon-item ui-pressable"
    :class="{ active }"
    :aria-label="$t(`aside.${item.name}`)"
    :aria-current="active ? 'page' : undefined"
  >
    <span :class="[item.iconClass, 'h-5 w-5']" aria-hidden="true" />
    <span v-if="label">{{ $t(`aside.${item.name}`) }}</span>
    <slot />
  </button>
</template>
