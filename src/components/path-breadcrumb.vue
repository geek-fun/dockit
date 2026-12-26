<template>
  <div ref="container" class="tool-bar-path-breadcrumb" :class="{ touch: isMobile }">
    <template v-if="props.clickable && breadCrumbPath">
      <template v-for="(path, index) in segments" :key="index">
        <span v-if="index !== 0" class="breadcrumb-separator">/</span>
        <span
          class="breadcrumb-item clickable"
          role="link"
          tabindex="0"
          @click="handleBreadcrumb(index)"
          @keydown.enter="handleBreadcrumb(index)"
          @keydown.space.prevent="handleBreadcrumb(index)"
        >
          <span v-if="index !== 0" class="i-carbon-folder breadcrumb-icon" />
          {{ path }}
        </span>
      </template>
    </template>
    <template v-else>
      <template v-for="(path, index) in segments" :key="index">
        <span v-if="index !== 0" class="breadcrumb-separator">/</span>
        <span class="breadcrumb-item">
          {{ path }}
        </span>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, watch, ref } from 'vue';
import { isMobile } from '@/mobile/platform';
import { useFileStore } from '../store';
import { storeToRefs } from 'pinia';
import { CustomError } from '../common';
import { useMessageService } from '@/composables';

const fileStore = useFileStore();
const { changeDirectory } = fileStore;
const { breadCrumbPath } = storeToRefs(fileStore);

const segments = computed(() => {
  const parts = breadCrumbPath.value.split('/');
  const start = parts.indexOf('.dockit');
  return isMobile && start >= 0 ? parts.slice(start) : parts;
});
const container = ref<HTMLElement>();
watch(
  segments,
  () => {
    if (isMobile && container.value) container.value.scrollLeft = container.value.scrollWidth;
  },
  { flush: 'post' },
);
const props = defineProps({ clickable: { type: Boolean, default: true } });

const message = useMessageService();

const handleBreadcrumb = async (index: number) => {
  const subPath = segments.value.slice(0, index + 1).join('/') || '/';
  try {
    await changeDirectory(subPath);
  } catch (error) {
    const { status, details } = error as CustomError;
    message.error(`status: ${status}, details: ${details}`, {
      closable: true,
      keepAliveOnHover: true,
      duration: 3600,
    });
  }
};
</script>

<style scoped>
.tool-bar-path-breadcrumb {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  overflow: scroll;
  scrollbar-width: none; /* For Firefox */
  -ms-overflow-style: none; /* For Internet Explorer and Edge */
}

.tool-bar-path-breadcrumb::-webkit-scrollbar {
  display: none; /* For Chrome, Safari, and Opera */
}

.breadcrumb-item {
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
}

.breadcrumb-item.clickable {
  cursor: pointer;
}

.breadcrumb-item.clickable:hover {
  text-decoration: underline;
}

.breadcrumb-separator {
  margin: 0 4px;
  color: hsl(var(--foreground));
  opacity: 0.5;
}

.breadcrumb-icon {
  margin-right: 4px;
}
.touch .breadcrumb-item {
  min-height: 44px;
  min-width: 44px;
  padding-inline: 4px;
  justify-content: center;
  font-size: var(--font-size-body);
}
.touch .breadcrumb-item:last-child {
  font-weight: 600;
}
</style>
