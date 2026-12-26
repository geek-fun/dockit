<template>
  <header
    role="banner"
    class="app-main-bar shrink-0 h-10 relative overflow-hidden isolate"
    :class="
      leadingTrack
        ? 'app-main-bar--split'
        : ['flex items-center', { 'app-main-bar--native-controls': showWindowControls }]
    "
    :data-tauri-drag-region="isMobile ? undefined : ''"
  >
    <template v-if="leadingTrack">
      <div
        class="app-main-bar-leading flex h-full min-w-0 items-center"
        :class="{ 'app-main-bar-leading--collapsed': leadingTrack === 'collapsed' }"
        :data-tauri-drag-region="isMobile ? undefined : ''"
      >
        <div
          id="app-main-bar-leading"
          class="flex h-full w-full min-w-0 items-center"
          :data-tauri-drag-region="isMobile ? undefined : ''"
        />
      </div>

      <div
        class="app-main-bar-main bg-background flex h-full min-w-0 items-center"
        :class="{
          'app-main-bar-main--open': leadingTrack === 'open',
          'app-main-bar-main--native-controls': showWindowControls,
        }"
        :data-tauri-drag-region="isMobile ? undefined : ''"
      >
        <div
          id="app-main-bar-title"
          class="flex gap-1.5 h-full min-w-0 items-center"
          :data-tauri-drag-region="isMobile ? undefined : ''"
        />

        <div
          class="flex-1 shrink-0 h-full min-w-6"
          :data-tauri-drag-region="isMobile ? undefined : ''"
        />

        <div
          id="app-main-bar-actions"
          class="flex shrink-0 gap-1 items-center"
          :class="{ 'pr-1': Boolean($slots.utilities) || showWindowControls }"
        />

        <div v-if="$slots.utilities" class="flex shrink-0 h-full items-center">
          <slot name="utilities" />
        </div>

        <window-controls v-if="showWindowControls" class="shrink-0" />
      </div>
    </template>

    <template v-else>
      <Transition name="bar-title" mode="out-in">
        <h1
          :key="pageTitle"
          class="text-body font-semibold min-w-0 select-none truncate"
          :title="pageTitle"
          :data-tauri-drag-region="isMobile ? undefined : ''"
        >
          {{ pageTitle }}
        </h1>
      </Transition>

      <div
        class="flex-1 shrink-0 h-full min-w-6"
        :data-tauri-drag-region="isMobile ? undefined : ''"
      />

      <div
        v-if="$slots.utilities"
        class="flex shrink-0 h-full items-center"
        :class="{ 'pr-1': showWindowControls }"
      >
        <slot name="utilities" />
      </div>

      <window-controls v-if="showWindowControls" class="shrink-0" />
    </template>
  </header>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import WindowControls from './window-controls.vue';

defineProps<{
  pageTitle: string;
  showWindowControls: boolean;
  leadingTrack?: 'open' | 'collapsed';
}>();
</script>

<style scoped>
.app-main-bar {
  padding-inline-start: max(12px, var(--app-traffic-light-clearance, 0px));
  padding-inline-end: 8px;
}

.app-main-bar--native-controls {
  padding-inline-end: 0;
}

.app-main-bar:not(.app-main-bar--split)::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  z-index: -1;
  border-bottom: 1px solid var(--workspace-divider);
  pointer-events: none;
}

.app-main-bar--split {
  display: grid;
  grid-template-columns: var(--app-leading-track) minmax(0, 1fr);
  padding-inline: 0;
  transition: grid-template-columns var(--app-leading-motion, 0ms);
}

.app-main-bar-leading {
  padding-inline-start: max(8px, var(--app-traffic-light-clearance, 0px));
  padding-inline-end: 8px;
  border-bottom: 1px solid transparent;
  transition: border-bottom-color var(--app-leading-motion, 0ms);
}

.app-main-bar-leading--collapsed {
  border-bottom-color: var(--workspace-divider);
}

.app-main-bar-main {
  padding-inline-start: 12px;
  padding-inline-end: 8px;
  border-bottom: 1px solid var(--workspace-divider);
  border-top-left-radius: 0;
  transition: border-top-left-radius var(--app-leading-motion, 0ms);
}

.app-main-bar-main--native-controls {
  padding-inline-end: 0;
}

.app-main-bar-main--open {
  border-left: 1px solid var(--workspace-divider);
  border-top-left-radius: var(--radius);
}

.bar-title-enter-active {
  transition:
    opacity 130ms var(--motion-ease-out, cubic-bezier(0.22, 1, 0.36, 1)),
    transform 130ms var(--motion-ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}

.bar-title-leave-active {
  transition: opacity 85ms ease-in;
}

.bar-title-enter-from {
  opacity: 0;
  transform: translateY(2px);
}

.bar-title-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .bar-title-enter-active,
  .bar-title-leave-active {
    transition: none;
  }
}
</style>
