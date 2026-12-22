<script setup lang="ts">
import { nextTick, ref, shallowRef, watch } from 'vue';
import { Copy, Star, ChevronLeft } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { lang } from '@/lang';
import { labels as m } from './messages';
import { useOperation } from './useOperation';
import {
  displayValue,
  readDocument,
  type Bookmark,
  type Connection,
  type DocumentData,
  type Filter,
} from './search';
import DocumentTree from './DocumentTree.vue';

const props = defineProps<{
  con: Connection;
  hit: Bookmark;
  pinned: boolean;
  back?: boolean;
  active: boolean;
}>();
const emit = defineEmits<{ back: []; pin: []; authenticate: []; filter: [Filter] }>();
const { busy, error, cancel, run } = useOperation();
const body = shallowRef<DocumentData>();
const detail = ref<HTMLElement>();
const notice = ref('');
const load = () => {
  const hit = props.hit;
  cancel(false);
  body.value = undefined;
  notice.value = '';
  void run(
    'document',
    () => readDocument(props.con, hit),
    data => {
      body.value = data;
    },
  );
  void nextTick(() => {
    if (detail.value) {
      detail.value.scrollTop = 0;
      detail.value.focus({ preventScroll: true });
    }
  });
};
watch(() => props.hit, load, { immediate: true });
watch(
  () => props.active,
  active => {
    if (!active && busy.value) cancel();
  },
);
const copy = async (text: string) => {
  const hit = props.hit;
  try {
    await navigator.clipboard.writeText(text);
    if (hit === props.hit) notice.value = lang.global.t('common.jsonViewer.copied');
  } catch {
    if (hit === props.hit) notice.value = lang.global.t('common.jsonViewer.copyFailed');
  }
};
</script>
<template>
  <div class="column fill">
    <div class="topline">
      <Button v-if="back" variant="ghost" :aria-label="m.back" @click="emit('back')">
        <ChevronLeft />
      </Button>
      <h2>{{ m.details }}</h2>
      <Button v-if="body" variant="outline" @click="copy(displayValue(body))">
        <Copy />
        {{ $t('common.jsonViewer.copy') }}
      </Button>
      <Button
        variant="ghost"
        :aria-label="(pinned ? m.unpin : m.pin) + ' ' + hit._id"
        :aria-pressed="pinned"
        @click="emit('pin')"
      >
        <Star :fill="pinned ? 'currentColor' : 'none'" />
      </Button>
    </div>
    <p v-if="notice" class="hint inset" role="status">{{ notice }}</p>
    <div ref="detail" tabindex="-1" class="scroll pad">
      <p class="hint">{{ hit._index }} / {{ hit._id }}</p>
      <div v-if="busy" class="line">
        <p class="grow" role="status">{{ m.pending }}</p>
        <Button variant="outline" @click="cancel()">{{ m.stop }}</Button>
      </div>
      <div v-else-if="error" class="line wrap">
        <p class="grow" role="alert">{{ m[error] }}</p>
        <Button v-if="error === 'authentication'" @click="emit('authenticate')">
          {{ $t('aside.connect') }}
        </Button>
        <Button v-else-if="error !== 'changed'" variant="outline" @click="load">
          {{ m.retry }}
        </Button>
      </div>
      <DocumentTree v-if="body" :data="body" @filter="emit('filter', $event)" @copy="copy" />
    </div>
  </div>
</template>
