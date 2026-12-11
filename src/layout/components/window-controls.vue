<script setup lang="ts">
import { useWindowControls } from '@/composables';

const { isMaximized, minimize, toggleMaximize, close } = useWindowControls();
</script>

<template>
  <div class="flex items-stretch">
    <button
      class="ui-pressable inline-flex h-10 w-11 transition-colors duration-150 items-center justify-center focus-visible:outline-none hover:bg-foreground/10 focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none"
      @click="minimize"
    >
      <svg width="12" height="12" viewBox="0 0 12 12">
        <rect x="2" y="5.5" width="8" height="1" fill="currentColor" />
      </svg>
    </button>
    <button
      class="ui-pressable inline-flex h-10 w-11 transition-colors duration-150 items-center justify-center focus-visible:outline-none hover:bg-foreground/10 focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none"
      @click="toggleMaximize"
    >
      <svg v-if="isMaximized" width="12" height="12" viewBox="0 0 12 12">
        <rect
          x="1.5"
          y="3.5"
          width="7"
          height="7"
          rx="0.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1"
        />
        <rect
          x="3.5"
          y="1.5"
          width="7"
          height="7"
          rx="0.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1"
        />
      </svg>
      <svg v-else width="12" height="12" viewBox="0 0 12 12">
        <rect
          x="1.5"
          y="1.5"
          width="9"
          height="9"
          rx="1"
          fill="none"
          stroke="currentColor"
          stroke-width="1"
        />
      </svg>
    </button>
    <button
      class="ui-pressable inline-flex h-10 w-11 transition-colors duration-150 items-center justify-center hover:text-white focus-visible:outline-none hover:bg-red-500 focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none"
      @click="close"
    >
      <svg width="12" height="12" viewBox="0 0 12 12">
        <line x1="2" y1="2" x2="10" y2="10" stroke="currentColor" stroke-width="1.2" />
        <line x1="10" y1="2" x2="2" y2="10" stroke="currentColor" stroke-width="1.2" />
      </svg>
    </button>
  </div>
</template>
