<script setup lang="ts">
import { ulid } from 'ulidx';
import { Eye, EyeOff } from '@lucide/vue';
import { computed, nextTick, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import Sheet from './Sheet.vue';
import { labels as m } from './messages';
import { formEvents } from './formEvents';
import { useOperation } from './useOperation';
import { discover, profileOf, type Connection, type Profile, type Catalog } from './search';

const props = defineProps<{ initial: Connection; hidden: boolean }>();
const emit = defineEmits<{ connected: [Connection, Catalog | null]; close: [] }>();
const draft = ref({ ...props.initial });
const form = ref<HTMLFormElement>();
const reveal = ref(false);
const confirm = ref(false);
const { busy, error, cancel, run } = useOperation();
const status = ref<'success' | 'restricted'>();
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(props.initial));
const close = () => {
  if (confirm.value) {
    confirm.value = false;
    return;
  }
  cancel(false);
  if (dirty.value) confirm.value = true;
  else emit('close');
};
watch(
  draft,
  () => {
    status.value = undefined;
    error.value = null;
  },
  { deep: true },
);
watch(
  () => props.hidden,
  hidden => {
    if (hidden) {
      reveal.value = false;
      cancel();
    }
  },
);
watch(error, async reason => {
  const field =
    reason === 'invalidHost'
      ? 'host'
      : reason === 'invalidPort'
        ? 'port'
        : reason === 'invalidAuth' || reason === 'authentication'
          ? 'secret'
          : null;
  if (!field) return;
  await nextTick();
  form.value?.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
});
const submit = (test: boolean) => {
  if (busy.value || !form.value?.reportValidity()) return;
  status.value = undefined;
  reveal.value = false;
  const target = {
    ...draft.value,
    name: draft.value.name.trim(),
    username: draft.value.username.trim(),
    host: draft.value.host.trim(),
    port: draft.value.port.trim(),
  };
  if (!target.name) {
    form.value?.querySelector<HTMLInputElement>('[name=name]')?.focus();
    return;
  }
  void run(
    test ? 'test' : 'connect',
    () => discover(target),
    indices => {
      if (test) {
        status.value = indices === null ? 'restricted' : 'success';
        return;
      }
      const profile: Profile = profileOf(target);
      emit('connected', { ...target, ...profile, id: target.id || ulid() }, indices);
    },
  );
};
const formHandlers = formEvents(() => submit(false));
</script>
<template>
  <Sheet :title="initial.engine" full :class="{ 'connection-sheet': !confirm }" @dismiss="close">
    <form v-show="!confirm" ref="form" class="column fill" v-on="formHandlers">
      <fieldset class="scroll stack pad" :disabled="!!busy">
        <label>
          {{ $t('connection.name') }}
          <Input v-model="draft.name" name="name" required maxlength="100" autocomplete="off" />
        </label>
        <label>
          {{ $t('connection.host') }} · HTTPS
          <Input
            v-model="draft.host"
            name="host"
            required
            inputmode="url"
            placeholder="logs.example.com"
            autocapitalize="off"
            autocomplete="off"
            :spellcheck="false"
            :aria-invalid="error === 'invalidHost'"
          />
        </label>
        <label>
          {{ $t('connection.port') }}
          <Input
            v-model="draft.port"
            name="port"
            inputmode="numeric"
            required
            maxlength="5"
            :aria-invalid="error === 'invalidPort'"
          />
        </label>
        <label>
          {{ m.auth }}
          <select
            v-model="draft.auth"
            @change="
              draft.secret = '';
              reveal = false;
            "
          >
            <option value="basic">Basic</option>
            <option value="apiKey">API Key</option>
          </select>
        </label>
        <label v-if="draft.auth === 'basic'">
          {{ $t('connection.username') }}
          <Input
            v-model="draft.username"
            required
            autocomplete="username"
            autocapitalize="off"
            :spellcheck="false"
          />
        </label>
        <div>
          <label for="secret">
            {{ draft.auth === 'basic' ? $t('connection.password') : 'API Key' }}
          </label>
          <div class="line">
            <Input
              id="secret"
              v-model="draft.secret"
              class="grow"
              name="secret"
              required
              :type="reveal ? 'text' : 'password'"
              autocomplete="off"
              :spellcheck="false"
              autocapitalize="off"
              :aria-invalid="error === 'invalidAuth' || error === 'authentication'"
            />
            <Button
              type="button"
              variant="outline"
              :aria-label="$t(reveal ? 'connection.hidePassword' : 'connection.showPassword')"
              :aria-pressed="reveal"
              @click="reveal = !reveal"
            >
              <EyeOff v-if="reveal" />
              <Eye v-else />
            </Button>
          </div>
        </div>
        <p class="hint">{{ m.session }}</p>
      </fieldset>
      <div class="actions">
        <p v-if="error" role="alert">{{ m[error] }}</p>
        <p v-else-if="status" role="status">
          {{ status === 'restricted' ? m.restricted : $t('connection.testSuccess') }}
        </p>
        <div v-if="busy" class="line">
          <span role="status">{{ m.pending }}</span>
          <Button variant="outline" type="button" @click="cancel()">{{ m.stop }}</Button>
        </div>
        <div v-else class="line wrap">
          <Button variant="outline" class="grow" type="button" @click="submit(true)">
            {{ $t('connection.test') }}
          </Button>
          <Button type="submit" class="grow">{{ m.save }}</Button>
        </div>
      </div>
    </form>
    <div v-if="confirm" class="stack pad scroll">
      <h3>{{ m.dirty }}</h3>
      <Button variant="outline" @click="confirm = false">{{ $t('common.cancel') }}</Button>
      <Button variant="destructive" @click="emit('close')">{{ $t('common.confirm') }}</Button>
    </div>
  </Sheet>
</template>
