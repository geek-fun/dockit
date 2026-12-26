<template>
  <Dialog :open="showModal" @update:open="handleOpenChange">
    <DialogContent
      surface="page"
      :dirty="draftChanged"
      :busy="saveLoading || testLoading"
      class="max-h-[90vh] overflow-y-auto sm:max-w-[600px]"
      :show-close="false"
      @escape-key-down="dismissSuggestions"
    >
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <component :is="dynamoDBIcon" class="h-5 w-5" />
          {{ modalTitle }}
        </DialogTitle>
        <button
          class="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none"
          aria-label="Close"
          @click="closeModal"
        >
          <X class="h-4 w-4" />
        </button>
      </DialogHeader>

      <div class="modal-content">
        <Alert v-if="isSuccess" variant="success" class="mb-4">
          <AlertDescription class="flex items-center justify-between">
            {{ message }}
            <button
              class="ml-2 hover:opacity-70 cursor-pointer"
              aria-label="Dismiss"
              @click="resetResult()"
            >
              <X class="w-4 h-4" />
            </button>
          </AlertDescription>
        </Alert>
        <Alert v-if="isError" variant="destructive" class="mb-4">
          <AlertDescription class="flex items-center justify-between">
            {{ message }}
            <button
              class="ml-2 hover:opacity-70 cursor-pointer"
              aria-label="Dismiss"
              @click="resetResult()"
            >
              <X class="w-4 h-4" />
            </button>
          </AlertDescription>
        </Alert>

        <Alert v-if="showTunnelSkipped" variant="warning" class="mb-4">
          <AlertDescription>
            <p>{{ $t('connection.ssh.tunnelSkippedHint') }}</p>
            <Button variant="default" size="sm" class="mt-3" @click="openUpgrade">
              {{ $t(isMobile ? 'mobileAccount.manage' : 'plan.upgrade.cta') }}
            </Button>
          </AlertDescription>
        </Alert>

        <Form @submit.prevent="saveConnect">
          <FormItem :label="$t('connection.name')" required :error="getError('name', errors.name)">
            <Input
              v-model="formData.name"
              :placeholder="$t('connection.name')"
              @blur="handleBlur('name')"
            />
          </FormItem>
          <AwsIdentityFields
            v-if="showModal"
            v-model="formData.auth"
            v-model:region="formData.region"
            v-model:endpoint="formData.endpointUrl"
            allow-local
          />
          <FormItem :label="$t('connection.tableFilter.label')">
            <RadioGroup
              class="flex flex-row flex-wrap gap-x-5 gap-y-1.5"
              :model-value="filterKind"
              @update:model-value="onFilterKindChange"
            >
              <label
                v-for="opt in filterKindOptions"
                :key="opt.value"
                class="flex items-center gap-1.5 cursor-pointer text-sm select-none"
              >
                <RadioGroupItem :value="opt.value" />
                {{ opt.label }}
              </label>
            </RadioGroup>

            <div class="flex flex-wrap items-center gap-2 mt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                class="h-7"
                :disabled="discoveryBusy || !isAwsReady(formData.auth) || !formData.region"
                @click="discoverTables"
              >
                <span v-if="discoveryBusy" class="i-carbon-circle-dash animate-spin" />
                {{ $t('connection.tableFilter.refresh') }}
              </Button>
              <span role="status" class="text-xs text-muted-foreground">
                {{ discoveryMessage }}
              </span>
            </div>
            <div class="mt-2.5 space-y-2">
              <template v-if="filterKind === 'explicit' || filterKind === 'exclude'">
                <div class="relative">
                  <Input
                    v-model="filterTableNameInput"
                    :placeholder="$t('connection.tableFilter.searchPlaceholder')"
                    autocomplete="off"
                    @focus="showSuggestions = true"
                    @blur="onInputBlur"
                    @keydown="handleSuggestionKeyDown"
                  />
                  <div
                    v-if="showSuggestions && filteredSuggestions.length"
                    class="absolute z-50 w-full mt-1 bg-popover border border-border rounded-md shadow-md max-h-48 overflow-y-scroll suggestion-list macos-scrollable"
                  >
                    <button
                      v-for="(name, index) in filteredSuggestions"
                      :key="name"
                      type="button"
                      :class="[
                        'w-full text-left px-3 py-1.5 text-sm hover:bg-accent cursor-pointer',
                        index === highlightedSuggestionIndex && 'bg-accent',
                      ]"
                      @mousedown.prevent="addFilterTableName(name)"
                    >
                      {{ name }}
                    </button>
                  </div>
                </div>
                <div v-if="filterTableNames.length" class="flex flex-wrap gap-1.5">
                  <Badge
                    v-for="name in filterTableNames"
                    :key="name"
                    variant="secondary"
                    class="flex items-center gap-1 cursor-pointer hover:opacity-70"
                    @click="removeFilterTableName(name)"
                  >
                    {{ name }}
                    <X class="h-3 w-3" />
                  </Badge>
                </div>
                <details
                  v-if="formData.tableFilter?.kind === 'explicit' && filterTableNames.length"
                  class="text-xs"
                >
                  <summary class="cursor-pointer py-2 text-muted-foreground">
                    {{ $t('connection.manualKeys') }}
                  </summary>
                  <div v-for="name in filterTableNames" :key="name" class="space-y-2 mb-2">
                    <label class="flex items-center gap-2 min-h-8">
                      <input
                        type="checkbox"
                        :checked="!!manualKey(name)"
                        @change="toggleManual(name)"
                      />
                      {{ name }}
                    </label>
                    <div
                      v-for="key in formData.tableFilter.manual?.filter(k => k.table === name)"
                      :key="key.table"
                      class="grid grid-cols-2 gap-2"
                    >
                      <FormItem
                        v-for="attribute in keyParts"
                        :key="attribute.field"
                        :label="attribute.label"
                        :required="attribute.field === 'pk'"
                      >
                        <div class="flex gap-1">
                          <Input v-model="key[attribute.field]" :placeholder="attribute.label" />
                          <SearchableSelect
                            v-model="key[attribute.type]"
                            class="w-20 shrink-0"
                            :options="scalarTypes"
                          />
                        </div>
                      </FormItem>
                    </div>
                  </div>
                </details>
                <p v-if="matchPreview" class="text-xs text-muted-foreground">
                  {{ matchPreview }}
                </p>
              </template>

              <template v-else-if="filterKind === 'regex'">
                <Input
                  :model-value="filterRegex"
                  :placeholder="$t('connection.tableFilter.regexPlaceholder')"
                  @update:model-value="v => onFilterStringChange('regex', v as string)"
                />
                <p v-if="matchPreview" class="text-xs text-muted-foreground">
                  {{ matchPreview }}
                </p>
              </template>

              <template v-else>
                <p v-if="matchPreview" class="text-xs text-muted-foreground">
                  {{ matchPreview }}
                </p>
              </template>
            </div>
          </FormItem>

          <SafetyFields
            v-model:label="formData.environmentLabel"
            v-model:environment="formData.environment"
            v-model:read-only="formData.readOnly"
            v-model:protected-mode="formData.protectedMode"
          />
          <!-- Advanced Section -->
          <div class="advanced-section">
            <button type="button" class="advanced-toggle" @click="showAdvanced = !showAdvanced">
              <ChevronRight
                class="h-4 w-4 transition-transform duration-200"
                :class="{ 'rotate-90': showAdvanced }"
              />
              <span class="text-sm font-medium">{{ $t('connection.advanced') }}</span>
            </button>
            <div v-show="showAdvanced" class="advanced-content">
              <SshTunnelSection
                v-model="sshConfig"
                :remote-host="sshRemoteHost"
                :remote-port="sshRemotePort"
                @create-profile="openSshProfileDialog(null)"
                @edit-profile="openSshProfileDialog($event)"
              />
              <div class="mt-3 pt-3 border-t border-border">
                <ConnectionPermissionEditor
                  ref="aiPermissionEditor"
                  v-model="formData.aiPermissions"
                  :connection-id="formData.id"
                />
              </div>
              <div v-if="entitlementStore.isLocalUltimate" class="prompt-header-row">
                <span class="i-carbon-chat-bot h-4 w-4 shrink-0 text-muted-foreground" />
                <span class="text-sm font-medium whitespace-nowrap">
                  {{ $t('connection.prompt.label') }}
                </span>
                <span v-if="promptValue" class="prompt-summary" :title="promptValue">
                  {{ $t('connection.prompt.configured') }}
                </span>
                <Button
                  variant="outline"
                  size="icon"
                  type="button"
                  class="ml-auto h-8 w-8 shrink-0"
                  :title="promptValue ? $t('connection.prompt.edit') : $t('connection.prompt.add')"
                  @click="openPromptDialog"
                >
                  <Plus v-if="!promptValue" class="h-4 w-4" />
                  <Pencil v-else class="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </Form>
      </div>

      <DialogFooter class="flex justify-between sm:justify-between">
        <div class="left">
          <Button
            variant="secondary"
            :disabled="!isFormValid || testLoading || saveLoading"
            @click="testConnect"
          >
            <Loader2 v-if="testLoading" class="mr-2 h-4 w-4 animate-spin" />
            {{ $t('connection.test') }}
          </Button>
        </div>
        <div class="right flex gap-2">
          <Button data-task-cancel variant="outline" @click="closeModal">
            {{ $t('dialogOps.cancel') }}
          </Button>
          <TaskAction>
            <Button :disabled="!isFormValid || saveLoading || testLoading" @click="saveConnect">
              <Loader2 v-if="saveLoading" class="mr-2 h-4 w-4 animate-spin" />
              {{ $t(useAfterSave ? 'workspace.saveUse' : 'dialogOps.save') }}
            </Button>
          </TaskAction>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <SshProfileDialog ref="sshProfileDialogRef" @created="attachProfile" />
  <ConnectionPromptDialog ref="promptDialogRef" @save="onPromptSave" />
</template>

<script setup lang="ts">
import { TaskAction, useTaskDraft } from '@/components/ui/dialog';
import { isMobile } from '@/mobile/platform';
import { openPlan } from '@/mobile/account';
import { SearchableSelect } from '@/components/ui/combobox';
import { SafetyFields } from '@/components/connection-safety';
import { ConnectionPermissionEditor } from '@/components/ai-permissions';

import { computed, ref, watch } from 'vue';
import { X, Loader2, ChevronRight, Plus, Pencil } from '@lucide/vue';
import { cloneDeep } from 'lodash';
import { useForm } from 'vee-validate';
import { toTypedSchema } from '@vee-validate/zod';
import * as z from 'zod';
import { CustomError, MIN_LOADING_TIME, UPGRADE_URL } from '../../../common';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import dynamoDBIcon from '../../../assets/svg/dynamoDB.svg';
import { useLang } from '../../../lang';
import { useConnectionStore } from '../../../store';
import {
  DatabaseType,
  DynamoDBConnection,
  type DynamoTableFilter,
  type SshConnectionConfig,
  applyTableFilter,
} from '../../../store';
import { useSshProfileStore, useEntitlementStore } from '../../../store';
import { ApiClientError } from '../../../datasources/ApiClients';
import { dynamoApi } from '../../../datasources/dynamoApi';
import { useFormValidation, useDialogResult } from '@/composables';
import { SshTunnelSection } from '@/components/ssh';
import SshProfileDialog from './ssh-profile-dialog.vue';
import ConnectionPromptDialog from './connection-prompt-dialog.vue';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Form, FormItem } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import AwsIdentityFields from './aws-identity-fields.vue';
import { isAwsReady } from '@/datasources';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Badge } from '@/components/ui/badge';

const connectionStore = useConnectionStore();
const entitlementStore = useEntitlementStore();
const lang = useLang();
const showModal = ref(false);
const modalTitle = ref(lang.t('connection.new'));
const testLoading = ref(false);
defineProps<{ useAfterSave?: boolean }>();
const emitSaved = defineEmits<{ saved: [id: string | number] }>();
const saveLoading = ref(false);
const { message, isSuccess, isError, succeed, fail, reset: resetResult } = useDialogResult();
const { handleBlur, getError, markSubmitted, resetValidation } = useFormValidation();
const sshConfig = ref<SshConnectionConfig>({ enabled: false });
const attachProfile = (id: string) => {
  const ids = sshConfig.value.profileIds ?? [];
  if (!ids.includes(id))
    sshConfig.value = { ...sshConfig.value, enabled: true, profileIds: [...ids, id] };
};
const sshProfileDialogRef = ref<InstanceType<typeof SshProfileDialog> | null>(null);
const promptDialogRef = ref<InstanceType<typeof ConnectionPromptDialog> | null>(null);
const showAdvanced = ref(false);
const promptValue = computed(() => formData.value.prompt ?? '');

function openSshProfileDialog(profileId: string | null) {
  if (sshProfileDialogRef.value) {
    const profile = profileId
      ? (useSshProfileStore().profiles.find(p => p.id === profileId) ?? null)
      : null;
    sshProfileDialogRef.value.show(profile);
  }
}

function openPromptDialog() {
  if (promptDialogRef.value) {
    promptDialogRef.value.show(formData.value.prompt);
  }
}

function onPromptSave(value: string) {
  formData.value.prompt = value.trim() || undefined;
}

const sshRemoteHost = computed(() => {
  if (formData.value.endpointUrl) {
    try {
      return new URL(formData.value.endpointUrl).hostname;
    } catch {
      return formData.value.endpointUrl;
    }
  }
  const region = formData.value.region || 'us-east-1';
  return `dynamodb.${region}.amazonaws.com`;
});

const sshRemotePort = computed(() => {
  if (formData.value.endpointUrl) {
    try {
      const url = new URL(formData.value.endpointUrl);
      return url.port ? parseInt(url.port, 10) : url.protocol === 'https:' ? 443 : 80;
    } catch {
      return 443;
    }
  }
  return 443;
});

const formSchema = computed(() =>
  toTypedSchema(
    z.object({
      name: z.string().min(1, lang.t('connection.formValidation.nameRequired')),
      region: z.string().min(1, lang.t('connection.formValidation.regionRequired')),
      endpointUrl: z.string().optional(),
      type: z.nativeEnum(DatabaseType),
    }),
  ),
);

const defaultFormData: DynamoDBConnection = {
  name: '',
  type: DatabaseType.DYNAMODB,
  region: '',
  endpointUrl: '',
  auth: { kind: 'accessKey', accessKeyId: '', secretAccessKey: '' },
};

const aiPermissionEditor = ref<InstanceType<typeof ConnectionPermissionEditor> | null>(null);
const formData = ref<DynamoDBConnection>(cloneDeep(defaultFormData));

const {
  errors,
  validate,
  resetForm: veeResetForm,
  setValues,
} = useForm({
  validationSchema: formSchema,
  initialValues: cloneDeep(defaultFormData),
});

watch(formData, newVal => setValues(newVal), { deep: true });

const handleOpenChange = (open: boolean) => {
  if (!open) closeModal();
};

const showMedal = (con: DynamoDBConnection | null) => {
  showModal.value = true;
  resetResult();
  if (con) {
    formData.value = cloneDeep(con);
    sshConfig.value = con.sshTunnel ? { ...con.sshTunnel } : { enabled: false };
    veeResetForm({ values: { ...con } });
    modalTitle.value = lang.t(con.id == null ? 'connection.new' : 'connection.edit');
  } else {
    formData.value = cloneDeep(defaultFormData);
    veeResetForm({ values: cloneDeep(defaultFormData) });
    sshConfig.value = { enabled: false };
  }
};

const closeModal = () => {
  showModal.value = false;
  formData.value = cloneDeep(defaultFormData);
  veeResetForm({ values: cloneDeep(defaultFormData) });
  modalTitle.value = lang.t('connection.new');
  resetResult();
  availableTables.value = [];
  filterTableNameInput.value = '';
  showSuggestions.value = false;
  sshConfig.value = { enabled: false };
  resetValidation();
};

const keyParts = computed(
  () =>
    [
      { field: 'pk', type: 'pkType', label: lang.t('editor.dynamo.partitionKey') },
      { field: 'sk', type: 'skType', label: lang.t('editor.dynamo.sortKey') },
    ] as const,
);
const scalarTypes = ['S', 'N', 'B'].map(value => ({ value, label: value }));
const manualKey = (name: string) => {
  const f = formData.value.tableFilter;
  return f?.kind === 'explicit' ? f.manual?.find(k => k.table === name) : undefined;
};
const toggleManual = (name: string) => {
  const f = formData.value.tableFilter;
  if (f?.kind !== 'explicit') return;
  f.manual = manualKey(name)
    ? f.manual?.filter(k => k.table !== name)
    : [...(f.manual ?? []), { table: name, pk: '', pkType: 'S', sk: '', skType: 'S' }];
};

const isFormValid = computed(() => {
  const { name, auth, region, endpointUrl, tableFilter } = formData.value;
  if (!name.trim() || !region.trim() || !isAwsReady(auth)) return false;
  if (auth.kind !== 'accessKey' && !entitlementStore.isLocalUltimate) return false;
  if (auth.accessKeyId === 'dummy' && !endpointUrl) return false;
  if (
    tableFilter?.kind === 'explicit' &&
    (!tableFilter.tableNames.length || tableFilter.manual?.some(k => !k.pk.trim() || k.pk === k.sk))
  )
    return false;
  return true;
});

const tunnelSkipped = () => sshConfig.value.enabled && !entitlementStore.isLocalUltimate;
const showTunnelSkipped = computed(() => (isSuccess.value || isError.value) && tunnelSkipped());
const openUpgrade = () => {
  void openPlan(() => openExternal(UPGRADE_URL));
};

const testConnect = async () => {
  resetResult();
  if (!isFormValid.value || testLoading.value || saveLoading.value) return;
  markSubmitted();

  const { valid } = await validate();
  if (!valid) {
    fail(lang.t('connection.validationFailed'));
    return;
  }

  testLoading.value = true;
  const startTime = Date.now();

  try {
    const result = await dynamoApi.testConnection({
      ...formData.value,
      sshTunnel: { ...sshConfig.value },
    });

    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) await new Promise(resolve => setTimeout(resolve, remainingTime));

    if (result.success) {
      succeed(
        result.empty
          ? lang.t('connection.tableFilter.empty')
          : [lang.t('connection.testSuccess'), ...(result.warnings ?? [])].join(' · '),
      );
    } else {
      fail(result.message);
    }
  } catch (error: unknown) {
    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) await new Promise(resolve => setTimeout(resolve, remainingTime));

    if (error instanceof CustomError) {
      fail(error.details || `Connection failed (status: ${error.status})`);
    } else if (error instanceof ApiClientError) {
      fail(error.details || `Connection failed (status: ${error.status})`);
    } else if (error instanceof Error) {
      fail(error.message);
    } else {
      fail(String(error));
    }
  } finally {
    testLoading.value = false;
  }
};

const saveConnect = async () => {
  if (aiPermissionEditor.value && !aiPermissionEditor.value.ready) return;
  resetResult();
  if (!isFormValid.value || testLoading.value || saveLoading.value) return;
  markSubmitted();

  const { valid } = await validate();
  if (!valid) {
    fail(lang.t('connection.validationFailed'));
    return;
  }

  if (testLoading.value || saveLoading.value) return;
  saveLoading.value = true;
  try {
    const result = await connectionStore.saveConnection({
      ...formData.value,
      sshTunnel: { ...sshConfig.value },
    });
    if (result.success) {
      closeModal();
      if (result.id != null) emitSaved('saved', result.id);
    } else {
      fail(result.message);
    }
  } catch (e) {
    fail(String(e));
  } finally {
    saveLoading.value = false;
  }
};

// ── Table filter ─────────────────────────────────────────────────────────────

const filterKindOptions = computed(() => [
  { value: 'all', label: lang.t('connection.tableFilter.kindAll') },
  { value: 'explicit', label: lang.t('connection.tableFilter.kindExplicit') },
  { value: 'exclude', label: lang.t('connection.tableFilter.kindExclude') },
  { value: 'regex', label: lang.t('connection.tableFilter.kindRegex') },
]);

const filterKind = computed<DynamoTableFilter['kind']>(
  () => formData.value.tableFilter?.kind ?? 'all',
);

const filterTableNames = computed<string[]>(() => {
  const f = formData.value.tableFilter;
  return f && (f.kind === 'explicit' || f.kind === 'exclude') ? f.tableNames : [];
});

const filterRegex = computed<string>(() => {
  const f = formData.value.tableFilter;
  return f?.kind === 'regex' ? f.pattern : '';
});

const availableTables = ref<string[]>([]);
const discoveryBusy = ref(false);
const discoveryMessage = ref('');
let fetchAbortFlag = 0;

watch(
  [
    () => formData.value.auth,
    () => formData.value.region,
    () => formData.value.endpointUrl,
    sshConfig,
  ],
  () => {
    fetchAbortFlag++;
    availableTables.value = [];
    discoveryMessage.value = '';
    discoveryBusy.value = false;
  },
  { deep: true },
);

const discoverTables = async () => {
  const tick = ++fetchAbortFlag;
  discoveryBusy.value = true;
  discoveryMessage.value = '';
  availableTables.value = [];
  try {
    const tables = await dynamoApi.listTables({
      ...formData.value,
      id: undefined,
      sshTunnel: { ...sshConfig.value },
      tableFilter: { kind: 'all' },
    });
    if (tick !== fetchAbortFlag) return;
    availableTables.value = tables;
    if (!tables.length) discoveryMessage.value = lang.t('connection.tableFilter.empty');
  } catch (error) {
    if (tick === fetchAbortFlag)
      discoveryMessage.value = error instanceof CustomError ? error.details : String(error);
  } finally {
    if (tick === fetchAbortFlag) discoveryBusy.value = false;
  }
};

// Match preview (count + sample names, max 3)
const PREVIEW_SAMPLE = 3;
const matchedTables = computed(() =>
  applyTableFilter(availableTables.value, formData.value.tableFilter),
);

const matchPreview = computed(() => {
  if (!availableTables.value.length) return '';
  const matched = matchedTables.value;
  const sample = matched.slice(0, PREVIEW_SAMPLE).join(', ');
  const suffix =
    matched.length > PREVIEW_SAMPLE ? `, +${matched.length - PREVIEW_SAMPLE} more` : '';
  return lang.t('connection.tableFilter.matchPreview', {
    count: matched.length,
    sample: sample + suffix,
  });
});

// Autocomplete for explicit / exclude
const filterTableNameInput = ref('');
const showSuggestions = ref(false);

const filteredSuggestions = computed(() => {
  const q = filterTableNameInput.value.trim().toLowerCase();
  const selected = new Set(filterTableNames.value);
  return availableTables.value.filter(
    name => !selected.has(name) && (!q || name.toLowerCase().includes(q)),
  );
});

const onInputBlur = () => {
  setTimeout(() => {
    showSuggestions.value = false;
  }, 150);
};

const addFromInputOrFirst = () => {
  const name = filterTableNameInput.value.trim();
  if (name) {
    addFilterTableName(name);
  } else if (filteredSuggestions.value.length) {
    addFilterTableName(filteredSuggestions.value[0]);
  }
};

const highlightedSuggestionIndex = ref(-1);

watch(filterTableNameInput, () => {
  highlightedSuggestionIndex.value = -1;
});

const dismissSuggestions = (event: KeyboardEvent) => {
  if (!showSuggestions.value || !filteredSuggestions.value.length) return;
  event.preventDefault();
  if (event.isComposing) return;
  showSuggestions.value = false;
  highlightedSuggestionIndex.value = -1;
};

const handleSuggestionKeyDown = (e: KeyboardEvent) => {
  if (e.isComposing) return;
  const suggestions = filteredSuggestions.value;

  switch (e.key) {
    case 'ArrowDown':
      if (!suggestions.length) return;
      e.preventDefault();
      highlightedSuggestionIndex.value =
        highlightedSuggestionIndex.value < suggestions.length - 1
          ? highlightedSuggestionIndex.value + 1
          : 0;
      break;
    case 'ArrowUp':
      if (!suggestions.length) return;
      e.preventDefault();
      highlightedSuggestionIndex.value =
        highlightedSuggestionIndex.value > 0
          ? highlightedSuggestionIndex.value - 1
          : suggestions.length - 1;
      break;
    case 'Enter':
      e.preventDefault();
      if (highlightedSuggestionIndex.value >= 0 && suggestions[highlightedSuggestionIndex.value]) {
        addFilterTableName(suggestions[highlightedSuggestionIndex.value]);
      } else {
        addFromInputOrFirst();
      }
      break;
  }
};

const onFilterKindChange = (kind: string) => {
  filterTableNameInput.value = '';
  showSuggestions.value = false;
  const k = kind as DynamoTableFilter['kind'];
  if (k === 'all') {
    formData.value = { ...formData.value, tableFilter: { kind: 'all' } };
  } else if (k === 'explicit' || k === 'exclude') {
    formData.value = { ...formData.value, tableFilter: { kind: k, tableNames: [] } };
  } else {
    formData.value = { ...formData.value, tableFilter: { kind: 'regex', pattern: '' } };
  }
};

const addFilterTableName = (name: string) => {
  const trimmed = name.trim();
  if (!trimmed) return;
  const f = formData.value.tableFilter;
  if (!f || (f.kind !== 'explicit' && f.kind !== 'exclude')) return;
  if (f.tableNames.includes(trimmed)) {
    filterTableNameInput.value = '';
    return;
  }
  formData.value = {
    ...formData.value,
    tableFilter: { ...f, tableNames: [...f.tableNames, trimmed] },
  };
  filterTableNameInput.value = '';
  showSuggestions.value = false;
};

const removeFilterTableName = (name: string) => {
  if (manualKey(name)) toggleManual(name);
  const f = formData.value.tableFilter;
  if (!f || (f.kind !== 'explicit' && f.kind !== 'exclude')) return;
  formData.value = {
    ...formData.value,
    tableFilter: { ...f, tableNames: f.tableNames.filter(n => n !== name) },
  };
};

const onFilterStringChange = (_field: 'regex', value: string) => {
  formData.value = { ...formData.value, tableFilter: { kind: 'regex', pattern: value } };
};

const draftChanged = useTaskDraft(
  () => showModal.value,
  () => [formData.value, sshConfig.value],
);
defineExpose({ showMedal });
</script>

<style scoped>
.advanced-section {
  margin-top: 16px;
  border-top: 1px solid hsl(var(--border));
  padding-top: 12px;
}

.advanced-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  background: none;
  border: none;
  cursor: pointer;
  padding: 4px 0;
  color: hsl(var(--muted-foreground));
  transition: color 0.15s ease;
}

.advanced-toggle:hover {
  color: hsl(var(--foreground));
}

.advanced-content {
  padding-top: 12px;
}

.prompt-header-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid hsl(var(--border));
}

.prompt-summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
}
</style>
