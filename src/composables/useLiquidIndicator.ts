import type { CSSProperties, Ref, WatchSource } from 'vue';
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { usePreferredReducedMotion } from '@vueuse/core';
import {
  DEFAULT_LIQUID_SPRING,
  retargetLiquidState,
  snapLiquidState,
  stepLiquidIndicator,
  type IndicatorRect,
  type LiquidIndicatorState,
  type LiquidSpringConfig,
} from '@/common';

export type UseLiquidIndicatorOptions = {
  containerRef: Ref<HTMLElement | null | undefined>;
  getActiveElement: () => HTMLElement | null | undefined;
  scrollRef?: Ref<HTMLElement | null | undefined>;
  observeMutations?: boolean;
  watchSources?: WatchSource<unknown>[];
  jellyIntensity?: number;
  copyBorderRadius?: boolean;
  mapRect?: (rect: IndicatorRect, activeEl: HTMLElement, container: HTMLElement) => IndicatorRect;
};

const measureRelativeRect = (
  activeEl: HTMLElement,
  container: HTMLElement,
): IndicatorRect | null => {
  const activeRect = activeEl.getBoundingClientRect();
  if (activeRect.width <= 0 || activeRect.height <= 0) return null;
  const containerRect = container.getBoundingClientRect();
  if (containerRect.width <= 0 && containerRect.height <= 0) return null;
  return {
    left: activeRect.left - containerRect.left - container.clientLeft + container.scrollLeft,
    top: activeRect.top - containerRect.top - container.clientTop + container.scrollTop,
    width: activeRect.width,
    height: activeRect.height,
  };
};

export const useLiquidIndicator = (options: UseLiquidIndicatorOptions) => {
  const reducedMotion = usePreferredReducedMotion();
  const config: LiquidSpringConfig = {
    ...DEFAULT_LIQUID_SPRING,
    jellyIntensity: options.jellyIntensity ?? DEFAULT_LIQUID_SPRING.jellyIntensity,
  };

  const visible = ref(false);
  const isMoving = ref(false);
  const renderedRect = ref<IndicatorRect>({ left: 0, top: 0, width: 0, height: 0 });
  const scaleX = ref(1);
  const scaleY = ref(1);
  const borderRadius = ref<string | undefined>(undefined);

  let springState: LiquidIndicatorState | null = null;
  let targetRect: IndicatorRect | null = null;
  let lastActiveEl: HTMLElement | null = null;
  let rafId: number | null = null;
  let lastTimestamp = 0;
  let resizeObserver: ResizeObserver | null = null;
  let mutationObserver: MutationObserver | null = null;
  let observedActiveEl: HTMLElement | null = null;
  let observedContainerEl: HTMLElement | null = null;
  let scrollEl: HTMLElement | null = null;

  const stopLoop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastTimestamp = 0;
  };

  const applySnap = (rect: IndicatorRect) => {
    stopLoop();
    springState = snapLiquidState(rect);
    targetRect = rect;
    renderedRect.value = rect;
    scaleX.value = 1;
    scaleY.value = 1;
    isMoving.value = false;
    visible.value = true;
  };

  const tick = (timestamp: number) => {
    rafId = null;
    if (!springState || !targetRect) {
      isMoving.value = false;
      return;
    }
    const dt = lastTimestamp > 0 ? (timestamp - lastTimestamp) / 1000 : 1 / 60;
    lastTimestamp = timestamp;

    const { state, frame } = stepLiquidIndicator(springState, targetRect, dt, config);
    springState = state;
    renderedRect.value = frame.rect;
    scaleX.value = frame.scaleX;
    scaleY.value = frame.scaleY;

    if (frame.settled) {
      isMoving.value = false;
      lastTimestamp = 0;
      return;
    }

    rafId = requestAnimationFrame(tick);
  };

  const startLoop = () => {
    if (rafId !== null) return;
    isMoving.value = true;
    lastTimestamp = 0;
    rafId = requestAnimationFrame(tick);
  };

  const updateObservedActive = (activeEl: HTMLElement | null) => {
    if (observedActiveEl === activeEl) return;
    if (observedActiveEl && resizeObserver) resizeObserver.unobserve(observedActiveEl);
    observedActiveEl = activeEl;
    if (activeEl && resizeObserver) resizeObserver.observe(activeEl);
  };

  const sync = (syncOptions?: { immediate?: boolean }) => {
    const container = options.containerRef.value;
    const activeEl = options.getActiveElement() ?? null;
    updateObservedActive(activeEl);

    if (!container || !activeEl) {
      stopLoop();
      visible.value = false;
      isMoving.value = false;
      springState = null;
      targetRect = null;
      lastActiveEl = null;
      return;
    }

    const rawRect = measureRelativeRect(activeEl, container);
    if (!rawRect) {
      stopLoop();
      visible.value = false;
      isMoving.value = false;
      return;
    }

    const nextRect = options.mapRect ? options.mapRect(rawRect, activeEl, container) : rawRect;

    if (options.copyBorderRadius) {
      const computedRadius = getComputedStyle(activeEl).borderRadius;
      borderRadius.value = computedRadius || undefined;
    }

    const changedTarget =
      lastActiveEl !== null && lastActiveEl !== activeEl && lastActiveEl.isConnected;
    lastActiveEl = activeEl;

    if (
      syncOptions?.immediate ||
      !visible.value ||
      !springState ||
      reducedMotion.value === 'reduce' ||
      (!changedTarget && !isMoving.value)
    ) {
      applySnap(nextRect);
      return;
    }

    const prevTarget = targetRect;
    const hasMoved =
      !prevTarget ||
      Math.abs(nextRect.left - prevTarget.left) > 0.5 ||
      Math.abs(nextRect.top - prevTarget.top) > 0.5 ||
      Math.abs(nextRect.width - prevTarget.width) > 0.5 ||
      Math.abs(nextRect.height - prevTarget.height) > 0.5;

    if (!hasMoved && !isMoving.value) {
      applySnap(nextRect);
      return;
    }

    targetRect = nextRect;
    springState = retargetLiquidState(springState, nextRect);
    startLoop();
  };

  watch(reducedMotion, preference => {
    if (preference === 'reduce' && isMoving.value) sync({ immediate: true });
  });

  const scheduleSync = (immediate = false) => {
    void nextTick(() => sync({ immediate }));
  };

  const handleScroll = () => {
    if (!isMoving.value) sync({ immediate: true });
  };

  const attachObservers = () => {
    const container = options.containerRef.value;
    if (container && container !== observedContainerEl) {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      observedActiveEl = null;
      observedContainerEl = container;

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
          sync({ immediate: !isMoving.value });
        });
        resizeObserver.observe(container);
      }

      if (options.observeMutations && typeof MutationObserver !== 'undefined') {
        mutationObserver = new MutationObserver(() => {
          scheduleSync(false);
        });
        mutationObserver.observe(container, {
          attributes: true,
          attributeFilter: ['data-state', 'aria-selected', 'aria-current', 'class'],
          childList: true,
          subtree: true,
        });
      }
    }

    const nextScrollEl = options.scrollRef?.value ?? null;
    if (nextScrollEl !== scrollEl) {
      scrollEl?.removeEventListener('scroll', handleScroll);
      scrollEl = nextScrollEl;
      scrollEl?.addEventListener('scroll', handleScroll, { passive: true });
    }
  };

  watch(
    () => [options.containerRef.value, options.scrollRef?.value],
    () => {
      attachObservers();
      scheduleSync(true);
    },
    { flush: 'post' },
  );

  if (options.watchSources?.length) {
    watch(
      options.watchSources,
      () => {
        sync({ immediate: false });
      },
      { flush: 'post' },
    );
  }

  onMounted(() => {
    attachObservers();
    scheduleSync(true);
  });

  onActivated(() => {
    attachObservers();
    scheduleSync(true);
  });

  onBeforeUnmount(() => {
    stopLoop();
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    scrollEl?.removeEventListener('scroll', handleScroll);
  });

  const indicatorStyle = computed<CSSProperties>(() => {
    const { left, top, width, height } = renderedRect.value;
    const transform =
      isMoving.value && (scaleX.value !== 1 || scaleY.value !== 1)
        ? `translate3d(${left}px, ${top}px, 0) scale(${scaleX.value}, ${scaleY.value})`
        : `translate3d(${left}px, ${top}px, 0)`;

    return {
      transform,
      width: `${width}px`,
      height: `${height}px`,
      ...(borderRadius.value ? { borderRadius: borderRadius.value } : {}),
    };
  });

  return {
    visible,
    isMoving,
    indicatorStyle,
    sync,
  };
};
