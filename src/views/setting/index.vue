<template>
  <div ref="container" class="setting-container" :class="{ single }">
    <Tabs v-model="activeTab" orientation="vertical" class="h-full flex">
      <div v-if="single" class="border-b border-border px-3 py-2">
        <select
          v-model="activeTab"
          class="w-full text-sm rounded-md border border-input bg-background px-3 min-h-11"
          :aria-label="$t('aside.setting')"
        >
          <option value="Basic">{{ $t('setting.basic') }}</option>
          <option value="Editor">{{ $t('setting.editor.title') }}</option>
          <option value="AI">{{ $t('setting.ai.title') }}</option>
          <option v-if="!isMobile" value="MCP">{{ $t('setting.mcp.title') }}</option>
          <option value="About">{{ $t('setting.about') }}</option>
        </select>
      </div>
      <TabsList
        v-else
        class="setting-tabs-list flex flex-col h-full w-[200px] justify-start rounded-none border-r border-border bg-background p-2 gap-1"
      >
        <TabsTrigger
          value="Basic"
          class="w-full justify-end rounded-md data-[state=active]:bg-accent data-[state=active]:text-accent-foreground data-[state=active]:shadow-sm py-2.5 px-4 text-sm hover:bg-accent/50"
        >
          {{ $t('setting.basic') }}
        </TabsTrigger>
        <TabsTrigger
          value="Editor"
          class="w-full justify-end rounded-md data-[state=active]:bg-accent data-[state=active]:text-accent-foreground data-[state=active]:shadow-sm py-2.5 px-4 text-sm hover:bg-accent/50"
        >
          {{ $t('setting.editor.title') }}
        </TabsTrigger>
        <TabsTrigger
          value="AI"
          class="w-full justify-end rounded-md data-[state=active]:bg-accent data-[state=active]:text-accent-foreground data-[state=active]:shadow-sm py-2.5 px-4 text-sm hover:bg-accent/50"
        >
          {{ $t('setting.ai.title') }}
        </TabsTrigger>
        <TabsTrigger
          v-if="!isMobile"
          value="MCP"
          class="w-full justify-end rounded-md data-[state=active]:bg-accent data-[state=active]:text-accent-foreground data-[state=active]:shadow-sm py-2.5 px-4 text-sm hover:bg-accent/50"
        >
          {{ $t('setting.mcp.title') }}
        </TabsTrigger>
        <TabsTrigger
          value="About"
          class="w-full justify-end rounded-md data-[state=active]:bg-accent data-[state=active]:text-accent-foreground data-[state=active]:shadow-sm py-2.5 px-4 text-sm hover:bg-accent/50"
        >
          {{ $t('setting.about') }}
        </TabsTrigger>
      </TabsList>
      <div class="flex-1 overflow-y-auto flex flex-col">
        <div class="px-8 py-6 flex-1 flex flex-col">
          <TabsContent value="Basic" class="m-0">
            <basic-setting />
          </TabsContent>
          <TabsContent value="Editor" class="m-0">
            <editor-setting />
          </TabsContent>
          <TabsContent value="AI" class="m-0 flex-1 flex flex-col">
            <PaidGate feature="ai" compact>
              <aigc />
            </PaidGate>
          </TabsContent>
          <TabsContent v-if="!isMobile" value="MCP" class="m-0 flex-1 flex flex-col gap-6">
            <!-- Bridge status stays outside the gate: users without an active
                 subscription need the "why is it stopped" answer most. -->
            <bridge-status />
            <PaidGate feature="mcp_bridge" compact>
              <mcp-bridge />
            </PaidGate>
          </TabsContent>
          <TabsContent value="About" class="m-0">
            <about-us />
          </TabsContent>
        </div>
      </div>
    </Tabs>
  </div>
</template>

<script setup lang="ts">
import { useElementSize } from '@vueuse/core';
import { compactTouch } from '@/mobile/viewport';
const container = ref<HTMLElement>();
const { width } = useElementSize(container);
const single = computed(() => compactTouch.value || (width.value > 0 && width.value < 740));

import { isMobile } from '@/mobile/platform';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import BasicSetting from './components/basic.vue';
import EditorSetting from './components/editor.vue';
import Aigc from './components/aigc.vue';
import AboutUs from './components/about-us.vue';
import McpBridge from './components/mcp-bridge.vue';
import BridgeStatus from './components/bridge-status.vue';
import { PaidGate } from '@/components/upgrade';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';

const VALID_TABS = new Set(['Basic', 'Editor', 'AI', 'MCP', 'About']);

if (isMobile) VALID_TABS.delete('MCP');
const route = useRoute();
const resolveTab = (raw: unknown): string =>
  typeof raw === 'string' && VALID_TABS.has(raw) ? raw : 'Basic';

const activeTab = ref<string>(resolveTab(route.query.tab));

watch(
  () => route.query.tab,
  tab => {
    if (typeof tab === 'string' && VALID_TABS.has(tab)) {
      activeTab.value = tab;
    }
  },
);
</script>

<style scoped>
.setting-container {
  height: 100%;
  width: 100%;
}

.setting-tabs-list {
  --tabs-indicator-bg: var(--list-active-bg);
  --tabs-indicator-radius: 8px;
  --tabs-indicator-shadow: none;
}

.setting-container :deep([role='tabpanel'][data-state='active']) {
  animation: setting-tab-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes setting-tab-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .setting-container :deep([role='tabpanel'][data-state='active']) {
    animation-duration: 0.01ms !important;
  }
}
.single > div {
  flex-direction: column;
}
.single .px-8 {
  padding: 16px;
}
</style>
