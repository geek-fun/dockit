<template>
  <aside
    ref="asideRef"
    class="left-aside bg-chrome"
    :class="{
      'left-aside--seamless': props.hideDivider,
      'left-aside--liquid-ready': asideBarVisible,
    }"
  >
    <span
      v-show="asideWashVisible"
      aria-hidden="true"
      class="aside-liquid-wash"
      :class="{ 'aside-liquid-wash--moving': asideWashMoving }"
      :style="asideWashStyle"
    />
    <span
      v-show="asideBarVisible"
      aria-hidden="true"
      class="aside-liquid-bar"
      :class="{ 'aside-liquid-bar--moving': asideBarMoving }"
      :style="asideBarStyle"
    />
    <div
      class="shrink-0 h-[var(--app-rail-top-inset,0px)]"
      :data-tauri-drag-region="isMobile ? undefined : ''"
      aria-hidden="true"
    />
    <TooltipProvider disable-hoverable-content>
      <div ref="mainNavRef" class="main-nav">
        <the-aside-icon
          v-for="item in mainNavList"
          :key="item.path"
          :popover-content="$t(`aside.${item.name}`)"
        >
          <NavigationButton :item="item" :active="isActive(item)" @click="navClick(item)">
            <ProBadge v-if="showProDot(item)" size="dot" class="icon-pro-dot" />
          </NavigationButton>
        </the-aside-icon>
      </div>
      <div class="samll-nav">
        <user-chip />
        <the-aside-icon
          v-for="item in samllNavList"
          :key="item.path"
          :popover-content="$t(`aside.${item.name}`)"
        >
          <NavigationButton
            :item="item"
            :active="isActive(item)"
            @click="navClick(item)"
          ></NavigationButton>
        </the-aside-icon>
      </div>
    </TooltipProvider>
  </aside>
</template>

<script setup lang="ts">
import { isMobile } from '@/mobile/platform';
import { ref } from 'vue';
import { mainRoutes as mainNavList, utilityRoutes as samllNavList } from '@/common/workspace';
import { NavigationButton } from '@/components/workspace';
import { open } from '@tauri-apps/plugin-shell';
import { useRouter, useRoute } from 'vue-router';
import { useAppStore, useEntitlementStore } from '../../store';
import TheAsideIcon from './the-aside-icon.vue';
import UserChip from './user-chip.vue';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ProBadge } from '@/components/upgrade';
import { useLiquidIndicator } from '@/composables';

const props = defineProps<{
  hideDivider?: boolean;
}>();

const router = useRouter();
const route = useRoute();
const appStore = useAppStore();
const entitlementStore = useEntitlementStore();
const { setConnectPanel } = appStore;

interface RouteItem {
  path: string;
  id: string;
  iconClass: string;
  name: string;
  isLink: boolean;
}

const gatedNavIds = new Set(['manage', 'data-studio', 'import-export']);

const showProDot = (item: RouteItem) =>
  !entitlementStore.isLocalUltimate && gatedNavIds.has(item.id);

const isActive = (item: RouteItem) => {
  if (!item.path || item.isLink) return false;
  return route.path === item.path || route.path.startsWith(item.path + '/');
};
// nav click handler method
const navClick = (item: RouteItem) => {
  if (item.path === '/connect' && route.name === 'Connect') return;
  if (item.isLink && item.id === 'github') {
    open('https://github.com/geek-fun/dockit');
  } else {
    if (route.path === item.path) {
      setConnectPanel();
    } else {
      router.push({
        path: item.path,
      });
    }
  }
};
const asideRef = ref<HTMLElement | null>(null);
const mainNavRef = ref<HTMLElement | null>(null);
const getActiveNavButton = () =>
  asideRef.value?.querySelector<HTMLElement>('button.icon-item.active') ?? null;

const {
  visible: asideBarVisible,
  isMoving: asideBarMoving,
  indicatorStyle: asideBarStyle,
} = useLiquidIndicator({
  containerRef: asideRef,
  scrollRef: mainNavRef,
  getActiveElement: getActiveNavButton,
  watchSources: [() => route.path],
  jellyIntensity: 0,
  mapRect: rect => ({
    left: 0,
    top: rect.top,
    width: 3,
    height: rect.height,
  }),
});

const {
  visible: asideWashVisible,
  isMoving: asideWashMoving,
  indicatorStyle: asideWashStyle,
} = useLiquidIndicator({
  containerRef: asideRef,
  scrollRef: mainNavRef,
  getActiveElement: getActiveNavButton,
  watchSources: [() => route.path],
  jellyIntensity: 1,
  mapRect: rect => ({
    left: 8,
    top: rect.top,
    width: Math.max(24, rect.width - 16),
    height: rect.height,
  }),
});
</script>

<style scoped>
.left-aside {
  position: relative;
  isolation: isolate;
  width: var(--app-nav-rail-width);
  height: 100%;
  flex-shrink: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--workspace-divider);
  transition: border-right-color var(--app-leading-motion, 0ms);
}

.left-aside--seamless {
  border-right-color: transparent;
}

.aside-liquid-bar {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 2;
  background-color: hsl(var(--primary));
  border-radius: 0 2px 2px 0;
  pointer-events: none;
  transform-origin: center center;
}

.aside-liquid-bar--moving {
  will-change: transform, height;
}

.aside-liquid-wash {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 0;
  border-radius: 8px;
  background-color: var(--list-active-bg);
  opacity: 1;
  pointer-events: none;
  transform-origin: center center;
  transition: box-shadow 180ms ease-out;
}

.aside-liquid-wash--moving {
  box-shadow: var(--liquid-sheen);
  will-change: transform, width, height;
}

.main-nav {
  position: relative;
  z-index: 1;
  flex: 1;
  height: 0;
}

.samll-nav {
  position: relative;
  z-index: 1;
}

.icon-item {
  position: relative;
  width: 100%;
  height: 36px;
  margin: 8px 0;
  padding: 0;
  border: none;
  background: transparent;
  display: flex;
  box-sizing: border-box;
  justify-content: center;
  align-items: center;
  color: hsl(var(--foreground));
  cursor: pointer;
}

.icon-pro-dot {
  position: absolute;
  top: 5px;
  right: 7px;
}

.icon-item > :deep(span:first-child) {
  opacity: 0.4;
  transition: opacity var(--motion-fast, 150ms) ease-out;
}

.icon-item:focus-visible {
  outline: 2px solid hsl(var(--foreground));
  outline-offset: -2px;
}

.icon-item.active {
  position: relative;
}

.icon-item::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 3px;
  background-color: hsl(var(--primary));
  opacity: 0;
  transform: scaleY(0.45);
  transform-origin: center;
  pointer-events: none;
  transition:
    opacity var(--motion-fast, 150ms) ease-out,
    transform var(--motion-fast, 150ms) var(--motion-ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}

.icon-item.active::before {
  opacity: 1;
  transform: scaleY(1);
}

.left-aside--liquid-ready .icon-item::before {
  opacity: 0;
}

.icon-item.active > :deep(span:first-child) {
  opacity: 1;
  color: hsl(var(--primary));
}

.icon-item:hover > :deep(span:first-child) {
  opacity: 0.9;
}

@media (prefers-reduced-motion: reduce) {
  .left-aside,
  .aside-liquid-wash,
  .icon-item > :deep(span:first-child),
  .icon-item::before {
    transition: none;
  }
}
</style>
