<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { X } from '@lucide/vue';
import { Button } from '@/components/ui/button';
defineProps<{ title: string; full?: boolean }>();
const emit = defineEmits<{ dismiss: [] }>();
const sheet = ref<HTMLDialogElement>();
const initial = document.activeElement;
const outside = (event: MouseEvent) => {
  const rect = sheet.value?.getBoundingClientRect();
  if (
    rect &&
    (event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom)
  )
    emit('dismiss');
};
onMounted(() => sheet.value?.showModal());
onBeforeUnmount(() => {
  sheet.value?.close();
  if (initial instanceof HTMLElement && initial.isConnected) initial.focus({ preventScroll: true });
});
</script>
<template>
  <dialog
    ref="sheet"
    :aria-label="title"
    class="sheet"
    :class="{ 'full-sheet': full }"
    @click.self="outside"
    @cancel.prevent="emit('dismiss')"
  >
    <header class="topline">
      <h2>{{ title }}</h2>
      <Button
        variant="ghost"
        type="button"
        :aria-label="$t('common.close')"
        @click="emit('dismiss')"
      >
        <X />
      </Button>
    </header>
    <slot />
  </dialog>
</template>
