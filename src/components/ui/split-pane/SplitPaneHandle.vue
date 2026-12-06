<script setup lang="ts">
import { onDeactivated, ref } from 'vue';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const props = withDefaults(
  defineProps<{
    axis: 'x' | 'y';
    label: string;
    controls: string;
    value: number;
    min: number;
    max: number;
    step: number;
    unit: '%' | 'px';
    valuePerPixel?: () => number;
    reverse?: boolean;
  }>(),
  {
    valuePerPixel: undefined,
    reverse: false,
  },
);

const emit = defineEmits<{
  'update:value': [value: number];
  dragging: [active: boolean];
}>();
const drag = ref<{ pointer: number; origin: number; value: number; scale: number }>();
const positionOf = (event: PointerEvent) => (props.axis === 'x' ? event.clientX : event.clientY);

const resize = (value: number) => {
  const bounded = Math.max(props.min, Math.min(props.max, value));
  if (bounded !== props.value) emit('update:value', bounded);
};

const startDrag = (event: PointerEvent) => {
  if (event.button !== 0 || drag.value) return;
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  handle.focus({ preventScroll: true });
  drag.value = {
    pointer: event.pointerId,
    origin: positionOf(event),
    value: props.value,
    scale: (props.valuePerPixel?.() ?? 1) * (props.reverse ? -1 : 1),
  };
  emit('dragging', true);
  event.preventDefault();
};

const moveDrag = (event: PointerEvent) => {
  const start = drag.value;
  if (start?.pointer !== event.pointerId) return;
  resize(start.value + (positionOf(event) - start.origin) * start.scale);
};

const endDrag = (event: PointerEvent) => {
  if (drag.value?.pointer === event.pointerId) {
    drag.value = undefined;
    emit('dragging', false);
  }
};

onDeactivated(() => {
  if (drag.value) {
    drag.value = undefined;
    emit('dragging', false);
  }
});

const handleKey = (event: KeyboardEvent) => {
  const forward = props.axis === 'x' ? 'ArrowRight' : 'ArrowDown';
  const backward = props.axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
  const step = props.reverse ? -props.step : props.step;
  const targets: Record<string, number> = {
    [forward]: props.value + step,
    [backward]: props.value - step,
    Home: props.min,
    End: props.max,
  };
  const target = targets[event.key];
  if (typeof target !== 'number') return;
  event.preventDefault();
  resize(target);
};
</script>

<template>
  <div class="split-pane-handle" :data-axis="axis">
    <div
      class="split-pane-grab"
      role="separator"
      tabindex="0"
      :aria-label="label"
      :aria-controls="controls"
      :aria-orientation="axis === 'x' ? 'vertical' : 'horizontal'"
      :aria-valuemin="min"
      :aria-valuemax="max"
      :aria-valuenow="Math.round(value)"
      :aria-valuetext="`${Math.round(value)}${unit}`"
      :data-dragging="Boolean(drag)"
      @keydown="handleKey"
      @pointerdown="startDrag"
      @pointermove="moveDrag"
      @pointerup="endDrag"
      @pointercancel="endDrag"
      @lostpointercapture="endDrag"
    />
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button
          variant="outline"
          size="icon-xs"
          type="button"
          class="split-pane-menu"
          :aria-label="label"
          :title="label"
        >
          <span
            aria-hidden="true"
            class="h-3 w-3"
            :class="
              axis === 'x' ? 'i-carbon-overflow-menu-vertical' : 'i-carbon-overflow-menu-horizontal'
            "
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" :side="axis === 'x' ? 'right' : 'bottom'">
        <DropdownMenuItem :disabled="value <= min" @select="resize(value - step)">
          {{ $t('dialogOps.decreasePaneSize') }}
        </DropdownMenuItem>
        <DropdownMenuItem :disabled="value >= max" @select="resize(value + step)">
          {{ $t('dialogOps.increasePaneSize') }}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
</template>

<style scoped>
.split-pane-handle {
  position: relative;
  flex: none;
  z-index: 2;
}

.split-pane-handle[data-axis='x'] {
  width: 8px;
  cursor: col-resize;
}

.split-pane-handle[data-axis='y'] {
  height: 8px;
  cursor: row-resize;
}

.split-pane-grab {
  position: absolute;
  inset: 0;
  touch-action: none;
  display: grid;
  place-items: stretch center;
}

.split-pane-grab::before {
  content: '';
  width: 1px;
  background: hsl(var(--border));
}

[data-axis='y'] .split-pane-grab {
  place-items: center stretch;
}

[data-axis='y'] .split-pane-grab::before {
  width: auto;
  height: 1px;
}

.split-pane-grab:is(:hover, :focus-visible, [data-dragging='true']) {
  background: hsl(var(--accent));
}

.split-pane-grab:focus-visible {
  outline: 2px solid hsl(var(--foreground));
  outline-offset: -2px;
}

.split-pane-menu {
  position: absolute;
  inset: 50% auto auto 50%;
  transform: translate(-50%, -50%);
  opacity: 0.35;
  transition: opacity 150ms ease;
}

.split-pane-handle:hover .split-pane-menu,
.split-pane-handle:focus-within .split-pane-menu,
.split-pane-menu[data-state='open'] {
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .split-pane-menu {
    transition: none;
  }
}
</style>
