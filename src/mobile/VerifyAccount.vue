<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{ register: boolean }>();
const emit = defineEmits<{ verified: [token: string]; failed: [] }>();
const { t } = useI18n();
const frame = ref<HTMLIFrameElement>();
const origin = 'https://console.geekfun.club';
let active: MessagePort | undefined;
let complete = false;
const finish = (token?: string) => {
  if (complete) return;
  complete = true;
  active?.close();
  active = undefined;
  if (token) emit('verified', token);
  else emit('failed');
};
const timeout = window.setTimeout(() => finish(), 60000);
const start = () => {
  if (complete || !frame.value?.contentWindow) return;
  active?.close();
  const channel = new MessageChannel();
  active = channel.port1;
  active.onmessage = ({ data }) => {
    if (active !== channel.port1) return;
    if (data?.status === 'verified' && typeof data.token === 'string' && data.token.length <= 2048)
      finish(data.token);
    else finish();
  };
  try {
    frame.value?.contentWindow?.postMessage(
      { action: props.register ? 'register' : 'login' },
      origin,
      [channel.port2],
    );
  } catch {
    finish();
  }
};
onBeforeUnmount(() => {
  complete = true;
  window.clearTimeout(timeout);
  active?.close();
});
</script>
<template>
  <iframe
    ref="frame"
    :src="`${origin}/mobile-verification.html`"
    :title="t('mobileAccount.verify')"
    sandbox="allow-scripts allow-same-origin"
    referrerpolicy="no-referrer"
    class="h-20 w-full border-0"
    @load="start"
    @error="finish()"
  />
</template>
