<script setup lang="ts">
import { CircleCheck, Loader2 } from '@lucide/vue';

withDefaults(
  defineProps<{
    message?: string;
    success?: boolean;
  }>(),
  { message: undefined, success: false },
);
</script>

<template>
  <div
    role="status"
    aria-atomic="true"
    class="feedback-overlay"
    :class="{ 'feedback-overlay-active': message }"
  >
    <Transition name="feedback-fade">
      <div v-if="message" class="feedback-message">
        <CircleCheck
          v-if="success"
          class="h-5 w-5 shrink-0 text-primary-action"
          aria-hidden="true"
        />
        <Loader2
          v-else
          class="h-5 w-5 shrink-0 text-primary-action motion-safe:animate-spin"
          aria-hidden="true"
        />
        <span>{{ message }}</span>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.feedback-overlay {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: grid;
  place-items: center;
  padding: 0.5rem;
  pointer-events: none;
  background: transparent;
  transition: background-color 150ms ease-out;
}

.feedback-overlay-active {
  pointer-events: auto;
  background: hsl(var(--background) / 0.65);
}

.feedback-message {
  display: flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 0.625rem;
  padding: 0.5rem 0.75rem;
  overflow-wrap: anywhere;
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius);
  background: hsl(var(--popover));
  color: hsl(var(--popover-foreground));
  font-size: var(--font-size-form);
  font-weight: 500;
}

.feedback-fade-enter-active {
  transition:
    opacity 150ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
}

.feedback-fade-leave-active {
  transition:
    opacity 110ms ease-out,
    transform 110ms ease-out;
}

.feedback-fade-enter-from,
.feedback-fade-leave-to {
  opacity: 0;
  transform: scale(0.97);
}

@media (prefers-reduced-motion: reduce) {
  .feedback-overlay,
  .feedback-fade-enter-active,
  .feedback-fade-leave-active {
    transition: none;
  }
}
</style>
