<template>
  <Dialog :open="true" @update:open="open => !open && close()">
    <DialogContent
      surface="page"
      :busy="busy"
      :dirty="isMobile && !finished && !!(field || value || removing || kind !== 'S')"
      class="sm:max-w-2xl max-h-[90vh] overflow-y-auto"
      :show-close="false"
      @interact-outside.prevent
    >
      <DialogHeader>
        <DialogTitle>{{ $t('connection.safety.review') }} · {{ rows.length }}</DialogTitle>
        <DialogDescription>{{ connection.name }} · {{ table }}</DialogDescription>
      </DialogHeader>
      <TargetBadge :connection="connection" :target="table" />
      <fieldset :disabled="busy || finished" class="space-y-3 min-w-0">
        <FormItem :label="$t('editor.dynamo.attributeName')">
          <SearchableSelect
            v-model="field"
            class="w-full"
            :options="fields"
            allow-create
            :search-threshold="0"
            :placeholder="$t('editor.dynamo.inputAttrName')"
          />
        </FormItem>
        <label class="flex items-center gap-2 text-sm">
          <Checkbox v-model:checked="removing" />
          {{
            $t('editor.dynamo.removeNamedAttribute', {
              name: field || $t('editor.dynamo.attributeName'),
            })
          }}
        </label>
        <div v-if="!removing" class="flex gap-2">
          <SearchableSelect v-model="kind" :options="types" class="w-34" />
          <SearchableSelect
            v-if="kind === 'BOOL'"
            v-model="value"
            :options="booleans"
            class="flex-1"
          />
          <Input
            v-else-if="kind !== 'NULL'"
            v-model="value"
            :aria-label="$t('editor.dynamo.attributeValue')"
            :placeholder="$t('editor.dynamo.inputAttrValue')"
          />
        </div>
      </fieldset>
      <p v-if="invalid" role="alert" class="text-sm text-destructive">
        {{ $t('connection.validationFailed') }}
      </p>
      <div v-if="changes.length" class="max-h-72 overflow-auto border rounded" tabindex="0">
        <div
          v-for="(change, i) in changes"
          :key="i"
          class="grid grid-cols-3 gap-2 border-b p-2 text-xs break-all"
        >
          <div class="font-mono">
            {{ change.keys.map(k => k.key + '=' + String(k.value)).join(' · ') }}
          </div>
          <del class="text-destructive">{{ show(change.expected[0]) }}</del>
          <div>→ {{ show(change.attributes[0]) }}</div>
          <p
            v-if="results[i]"
            class="col-span-3"
            :class="results[i].status === 'success' ? 'text-primary' : 'text-destructive'"
            role="status"
          >
            {{ $t(`connection.safety.${results[i].status}`) }} {{ results[i].detail }}
          </p>
        </div>
      </div>
      <DialogFooter>
        <Button
          :data-task-cancel="!finished ? '' : undefined"
          variant="outline"
          :disabled="busy"
          @click="close"
        >
          {{ $t('dialogOps.close') }}
        </Button>
        <Button
          v-if="!finished"
          :disabled="busy || !changes.length || invalid || connection.readOnly"
          @click="apply"
        >
          <Loader2 v-if="busy" class="h-4 w-4 animate-spin" />
          {{ $t('dialogOps.confirm') }} · {{ changes.length }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { isMobile } from '@/mobile/platform';
import { Loader2 } from '@lucide/vue';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { TargetBadge } from '@/components/connection-safety';
import { FormItem } from '@/components/ui/form';
import { SearchableSelect } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { useLang } from '@/lang';
import type { DynamoAttributeItem } from '@/datasources';
import { useConnectionStore, useTabStore, type DynamoDBConnection } from '@/store';
import {
  applyDynamoChanges,
  planDynamoChanges,
  validateAttributeValue,
  type ChangeResult,
} from '../utils';
const props = defineProps<{
  rows: Array<{ item: Record<string, unknown>; types: Record<string, string> }>;
  connection: DynamoDBConnection;
  table: string;
  keys: { name: string; type: string }[];
}>();
const emit = defineEmits<{ close: [changed: boolean] }>();
const lang = useLang();
const store = useConnectionStore();
const tabs = useTabStore();
const field = ref('');
const kind = ref('S');
const value = ref('');
const removing = ref(false);
const busy = ref(false);
const finished = ref(false);
const results = ref<ChangeResult[]>([]);
const fields = computed(() =>
  Array.from(
    new Set(
      props.rows.flatMap(r =>
        Object.keys(r.item).filter(
          k => r.item[k] !== undefined && !props.keys.some(key => key.name === k),
        ),
      ),
    ),
  ).map(value => ({ label: value, value })),
);
const types = computed(() =>
  ['S', 'N', 'B', 'BOOL', 'NULL', 'SS', 'NS', 'BS', 'M', 'L'].map(value => ({
    value,
    label: lang.t(`editor.dynamo.attributeTypes.${value}`),
  })),
);
const booleans = ['true', 'false'].map(value => ({ label: value, value }));
watch(field, name => {
  kind.value = props.rows.find(r => r.types[name])?.types[name] ?? 'S';
});
watch(kind, type => {
  value.value = type === 'BOOL' ? 'true' : '';
});
const replacement = computed<DynamoAttributeItem | undefined>(() =>
  removing.value
    ? undefined
    : {
        key: field.value,
        type: kind.value,
        value:
          kind.value === 'NULL'
            ? null
            : kind.value === 'BOOL'
              ? value.value === 'true'
              : value.value,
      },
);
const invalid = computed(
  () =>
    props.keys.some(k => k.name === field.value) ||
    !props.keys.length ||
    props.rows.some(r => props.keys.some(k => r.item[k.name] == null)) ||
    !!(replacement.value && validateAttributeValue(kind.value, replacement.value.value)),
);
const changes = computed(() =>
  invalid.value ? [] : planDynamoChanges(props.rows, props.keys, field.value, replacement.value),
);
const show = (attribute?: DynamoAttributeItem) =>
  attribute ? attribute.type + ' · ' + String(attribute.value) : '∅';
let mounted = true;
onBeforeUnmount(() => {
  mounted = false;
});
const apply = async () => {
  if (busy.value || finished.value || !changes.value.length) return;
  busy.value = true;
  const panel = tabs.activePanel;
  const { connection, table } = props;
  const current = () =>
    mounted &&
    panel === tabs.activePanel &&
    panel.connection?.id === connection.id &&
    panel.activeTable === table &&
    store.connections.some(c => c.id === connection.id && c.revision === connection.revision);
  try {
    await applyDynamoChanges(
      changes.value,
      change =>
        store.updateItem(
          connection,
          table,
          change.keys,
          change.attributes,
          change.removed,
          change.expected,
        ),
      current,
      result => {
        results.value = [...results.value, result];
      },
    );
    finished.value = true;
  } finally {
    busy.value = false;
  }
};
const close = () => {
  if (!busy.value)
    emit(
      'close',
      results.value.some(r => r.status === 'success'),
    );
};
</script>
