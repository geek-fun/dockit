<template>
  <Dialog :open="showModal" @update:open="handleOpenChange">
    <DialogContent
      surface="page"
      :dirty="draftChanged"
      :busy="saveLoading || testLoading"
      class="max-h-[90vh] overflow-y-auto sm:max-w-[600px]"
      :show-close="false"
    >
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <component :is="dialogIcon" class="h-5 w-5" />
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
          <Grid :cols="8" :x-gap="10" :y-gap="10">
            <GridItem :span="8">
              <FormItem
                :label="$t('connection.name')"
                required
                :error="getError('name', errors.name)"
              >
                <Input
                  v-model="formData.name"
                  :placeholder="$t('connection.name')"
                  @blur="handleBlur('name')"
                />
              </FormItem>
            </GridItem>

            <template
              v-if="
                formData.type === DatabaseType.ELASTICSEARCH ||
                formData.type === DatabaseType.OPENSEARCH ||
                formData.type === DatabaseType.EASYSEARCH
              "
            >
              <GridItem :span="5">
                <FormItem
                  :label="$t('connection.host')"
                  required
                  :error="getError('host', errors.host) || hostValidate.feedback"
                >
                  <div class="flex">
                    <Input
                      v-model="formData.host"
                      class="flex-1 rounded-r-none"
                      placeholder="http://localhost"
                      @input="handleHostInput"
                      @blur="
                        handleBlur('host');
                        authType === 'aws' && formData.host !== lastHost && applyEndpoint();
                      "
                      @focus="lastHost = formData.host"
                    />
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger as-child>
                          <button
                            type="button"
                            class="inline-flex items-center justify-center px-3 border border-l-0 border-input rounded-r-md bg-muted hover:bg-accent"
                            :disabled="authType === 'aws'"
                            @click="switchSSL(!formData.sslCertVerification)"
                          >
                            <span
                              :class="[
                                formData.sslCertVerification
                                  ? 'i-carbon-locked ssl-checked-icon'
                                  : 'i-carbon-unlocked ssl-unchecked-icon',
                                'h-6 w-6',
                              ]"
                            />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>
                          <span>{{ $t('connection.sslCertVerification') }}</span>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                </FormItem>
              </GridItem>

              <GridItem :span="3">
                <FormItem
                  :label="$t('connection.port')"
                  required
                  :error="getError('port', errors.port)"
                >
                  <InputNumber
                    v-model="formData.port"
                    :show-button="false"
                    :placeholder="$t('connection.port')"
                    @blur="handleBlur('port')"
                  />
                </FormItem>
              </GridItem>

              <GridItem :span="8">
                <FormItem :label="$t('connection.indexName')">
                  <Input
                    v-model="formData.selectedIndex"
                    :placeholder="$t('connection.indexName')"
                  />
                </FormItem>
              </GridItem>

              <GridItem :span="8">
                <FormItem :label="$t('connection.queryParameters')">
                  <Input
                    v-model="formData.queryParameters"
                    :placeholder="$t('connection.queryParameters')"
                  />
                </FormItem>
              </GridItem>

              <GridItem :span="8">
                <FormItem :label="$t('connection.authenticationType')">
                  <Tabs
                    :model-value="authType"
                    @update:model-value="value => onAuthTypeChange(value as string)"
                  >
                    <TabsList class="w-full h-8">
                      <TabsTrigger class="flex-1 py-0.5" value="basic">
                        {{ $t('connection.authTypeBasic') }}
                      </TabsTrigger>
                      <TabsTrigger class="flex-1 py-0.5" value="apiKey">
                        {{ $t('connection.authTypeApiKey') }}
                      </TabsTrigger>
                      <TabsTrigger
                        v-if="formData.type === DatabaseType.OPENSEARCH"
                        class="flex-1 py-0.5"
                        value="aws"
                      >
                        AWS IAM
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>
                </FormItem>
              </GridItem>

              <GridItem :span="8">
                <div class="auth-fields-container">
                  <template v-if="authType === 'basic'">
                    <FormItem :label="$t('connection.username')">
                      <Input v-model="formData.username" :placeholder="$t('connection.username')" />
                    </FormItem>
                    <FormItem :label="$t('connection.password')" class="mt-[10px]">
                      <div class="relative">
                        <Input
                          v-model="formData.password"
                          :type="showPassword ? 'text' : 'password'"
                          :placeholder="$t('connection.password')"
                          class="pr-9"
                        />
                        <button
                          type="button"
                          class="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          :aria-label="
                            showPassword
                              ? $t('connection.hidePassword')
                              : $t('connection.showPassword')
                          "
                          @click="showPassword = !showPassword"
                        >
                          <EyeOff v-if="showPassword" class="h-4 w-4" />
                          <Eye v-else class="h-4 w-4" />
                        </button>
                      </div>
                    </FormItem>
                  </template>

                  <template v-else-if="authType === 'aws' && formData.auth">
                    <AwsIdentityFields v-model="formData.auth" v-model:region="formData.region" />
                    <FormItem class="mt-3" :label="$t('connection.awsService')" required>
                      <Tabs
                        :model-value="formData.awsService"
                        @update:model-value="val => selectService(String(val))"
                      >
                        <TabsList class="w-full h-8">
                          <TabsTrigger class="flex-1" value="es">OpenSearch · es</TabsTrigger>
                          <TabsTrigger class="flex-1" value="aoss">Serverless · aoss</TabsTrigger>
                        </TabsList>
                      </Tabs>
                    </FormItem>
                    <div class="flex items-center gap-2 mt-3">
                      <Button
                        type="button"
                        variant="outline"
                        :disabled="discovering || !formData.region || !isAwsReady(formData.auth)"
                        @click="discover"
                      >
                        <Loader2 v-if="discovering" class="h-4 w-4 animate-spin" />
                        {{ $t('connection.awsDiscover') }}
                      </Button>
                      <SearchableSelect
                        v-if="resources.length"
                        :model-value="formData.host"
                        class="flex-1 min-w-0"
                        :placeholder="$t('connection.host')"
                        :options="resources"
                        :search-threshold="0"
                        @update:model-value="chooseEndpoint"
                      />
                    </div>
                    <p
                      v-if="discoveryResult"
                      role="status"
                      class="text-xs mt-2 break-words text-muted-foreground"
                    >
                      {{ discoveryResult }}
                    </p>
                    <div
                      v-if="formData.awsService === 'aoss' && endpointInfo.accountEndpoint"
                      class="flex gap-2 mt-3"
                    >
                      <FormItem class="flex-1" :label="$t('connection.awsCollectionName')">
                        <Input
                          v-model="formData.collectionName"
                          :disabled="!!formData.collectionId"
                        />
                      </FormItem>
                      <FormItem class="flex-1" :label="$t('connection.awsCollectionId')">
                        <Input
                          v-model="formData.collectionId"
                          :disabled="!!formData.collectionName"
                        />
                      </FormItem>
                    </div>
                  </template>
                  <template v-else>
                    <FormItem
                      :label="$t('connection.apiKey')"
                      :error="getError('apiKey', errors.apiKey)"
                    >
                      <div class="relative">
                        <Input
                          v-model="formData.apiKey"
                          :type="showApiKey ? 'text' : 'password'"
                          :placeholder="$t('connection.apiKeyPlaceholder')"
                          class="pr-9"
                          @blur="handleBlur('apiKey')"
                        />
                        <button
                          type="button"
                          class="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          :aria-label="
                            showApiKey
                              ? $t('connection.hidePassword')
                              : $t('connection.showPassword')
                          "
                          @click="showApiKey = !showApiKey"
                        >
                          <EyeOff v-if="showApiKey" class="h-4 w-4" />
                          <Eye v-else class="h-4 w-4" />
                        </button>
                      </div>
                    </FormItem>
                    <div class="auth-fields-placeholder" />
                  </template>
                </div>
              </GridItem>
            </template>
          </Grid>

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
                v-if="formData.type !== DatabaseType.EASYSEARCH"
                v-model="sshConfig"
                :remote-host="formData.host"
                :remote-port="formData.port"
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
import { SafetyFields } from '@/components/connection-safety';
import AwsIdentityFields from './aws-identity-fields.vue';
import { SearchableSelect } from '@/components/ui/combobox';
import { awsApi, inferOpenSearch, isAwsReady } from '@/datasources';
import { ConnectionPermissionEditor } from '@/components/ai-permissions';

import { computed, ref, watch } from 'vue';
import { X, Loader2, ChevronRight, Eye, EyeOff, Plus, Pencil } from '@lucide/vue';
import { cloneDeep } from 'lodash';
import { useForm } from 'vee-validate';
import { toTypedSchema } from '@vee-validate/zod';
import * as z from 'zod';
import { CustomError, MIN_LOADING_TIME, UPGRADE_URL } from '../../../common';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import elasticsearchIcon from '../../../assets/svg/elasticsearch.svg';
import opensearchIcon from '../../../assets/svg/db-opensearch.svg';
import easysearchIcon from '../../../assets/svg/easysearch.svg';
import { Connection, DatabaseType, SearchConnection, useConnectionStore } from '../../../store';
import type { SshConnectionConfig } from '../../../store';
import { useSshProfileStore, useEntitlementStore } from '../../../store';
import { useLang } from '../../../lang';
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
import { InputNumber } from '@/components/ui/input-number';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Grid, GridItem } from '@/components/ui/grid';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

const { freshConnection, saveConnection } = useConnectionStore();
const lang = useLang();

const showModal = ref(false);
const modalTitle = ref(lang.t('connection.new'));
const testLoading = ref(false);
defineProps<{ useAfterSave?: boolean }>();
const emitSaved = defineEmits<{ saved: [id: string | number] }>();
const saveLoading = ref(false);
const { message, isSuccess, isError, succeed, fail, reset: resetResult } = useDialogResult();
const showPassword = ref(false);
const showApiKey = ref(false);
const authType = ref<'basic' | 'apiKey' | 'aws'>('basic');
const { handleBlur, getError, markSubmitted, resetValidation } = useFormValidation();
const sshConfig = ref<SshConnectionConfig>({ enabled: false });
const attachProfile = (id: string) => {
  const ids = sshConfig.value.profileIds ?? [];
  if (!ids.includes(id))
    sshConfig.value = { ...sshConfig.value, enabled: true, profileIds: [...ids, id] };
};
const sshProfileDialogRef = ref<InstanceType<typeof SshProfileDialog> | null>(null);
const promptDialogRef = ref<InstanceType<typeof ConnectionPromptDialog> | null>(null);
const entitlementStore = useEntitlementStore();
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

const defaultFormData = {
  name: '',
  host: '',
  port: 9200,
  username: '',
  password: '',
  apiKey: '',
  authType: 'basic' as 'basic' | 'apiKey' | 'aws',
  selectedIndex: '',
  queryParameters: '',
  sslCertVerification: true,
  type: DatabaseType.ELASTICSEARCH,
} as SearchConnection & { selectedIndex: string };

const aiPermissionEditor = ref<InstanceType<typeof ConnectionPermissionEditor> | null>(null);
const formData = ref<SearchConnection & { selectedIndex: string }>(cloneDeep(defaultFormData));

const dialogIcon = computed(() => {
  if (formData.value.type === DatabaseType.OPENSEARCH) return opensearchIcon;
  if (formData.value.type === DatabaseType.EASYSEARCH) return easysearchIcon;
  return elasticsearchIcon;
});

const hostValidate = ref<{
  status: 'error' | undefined;
  feedback: string;
}>({ status: undefined, feedback: '' });

// Zod validation schema
const formSchema = toTypedSchema(
  z
    .object({
      name: z.string().min(1, lang.t('connection.formValidation.nameRequired')),
      host: z.string().min(1, lang.t('connection.formValidation.hostRequired')),
      port: z.number({ required_error: lang.t('connection.formValidation.portRequired') }).min(1),
      authType: z.enum(['basic', 'apiKey', 'aws']).default('basic'),
      username: z.string().optional(),
      password: z.string().optional(),
      apiKey: z.string().optional(),
      selectedIndex: z.string().optional(),
      queryParameters: z.string().optional(),
      sslCertVerification: z.boolean().optional(),
      type: z.nativeEnum(DatabaseType),
    })
    .superRefine((data, ctx) => {
      if (data.authType === 'apiKey' && !data.apiKey?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['apiKey'],
          message: lang.t('connection.formValidation.apiKeyRequired'),
        });
      }
    }),
);

const {
  errors,
  validate,
  resetForm: veeResetForm,
  setValues,
} = useForm({
  validationSchema: formSchema,
  initialValues: cloneDeep(defaultFormData),
});

// Watch formData changes and sync with vee-validate
watch(
  formData,
  newVal => {
    setValues(newVal);
  },
  { deep: true },
);

const discovering = ref(false);
const discoveryResult = ref('');
const resources = ref<{ label: string; value: string }[]>([]);
let discoveryVersion = 0;
watch(
  [
    () => formData.value.auth,
    () => formData.value.region,
    () => formData.value.awsService,
    sshConfig,
  ],
  () => {
    discoveryVersion++;
    resources.value = [];
    discoveryResult.value = '';
    discovering.value = false;
  },
  { deep: true },
);
const chooseEndpoint = (host: string) => {
  formData.value.host = host;
  lastHost.value = host;
  formData.value.port = 443;
  formData.value.selectedIndex = '';
  formData.value.collectionName = formData.value.collectionId = undefined;
};
const discover = async () => {
  const tick = ++discoveryVersion;
  const { region, auth, awsService } = formData.value;
  discovering.value = true;
  resources.value = [];
  discoveryResult.value = '';
  try {
    const result = await awsApi.discover({ region, auth, awsService, sshTunnel: sshConfig.value });
    if (tick !== discoveryVersion) return;
    resources.value = result.resources.flatMap(({ name, endpoint }) =>
      endpoint ? [{ label: name + ' · ' + endpoint, value: endpoint }] : [],
    );
    discoveryResult.value = result.resources.length
      ? result.warnings.join(' · ')
      : lang.t('connection.awsNone');
  } catch (e) {
    if (tick === discoveryVersion) discoveryResult.value = String(e);
  } finally {
    if (tick === discoveryVersion) discovering.value = false;
  }
};
const lastHost = ref('');
const endpointInfo = computed(() => inferOpenSearch(formData.value.host));
const selectService = (service: string) => {
  formData.value.awsService = service === 'aoss' ? 'aoss' : 'es';
  formData.value.collectionName = undefined;
  formData.value.collectionId = undefined;
};
const applyEndpoint = () => {
  if (authType.value !== 'aws') return;
  const host = formData.value.host.trim();
  formData.value.host = host && !host.includes('://') ? 'https://' + host : host;
  formData.value.host = formData.value.host.replace(/\/+$/, '');
  if (formData.value.host === lastHost.value && formData.value.awsService) return;
  lastHost.value = formData.value.host;
  selectService(endpointInfo.value.service);
  if (endpointInfo.value.region) formData.value.region = endpointInfo.value.region;
  formData.value.sslCertVerification = true;
};
const isFormValid = computed(() => {
  const hasName = formData.value.name && formData.value.name.trim() !== '';
  const hasHost = formData.value.host && formData.value.host.trim() !== '';
  if (authType.value === 'aws') {
    const { region, host, port, auth, awsService, collectionId, collectionName, selectedIndex } =
      formData.value;
    return !!(
      hasName &&
      /^https:\/\/[a-z0-9.-]+$/i.test(host) &&
      port > 0 &&
      port <= 65535 &&
      region &&
      isAwsReady(auth) &&
      (!selectedIndex || !/[/*?,#\s]/.test(selectedIndex)) &&
      (awsService !== 'aoss' ||
        !endpointInfo.value.accountEndpoint ||
        !!collectionName?.trim() !== !!collectionId?.trim())
    );
  }
  const hasPort = formData.value.port !== null && formData.value.port !== undefined;

  if (
    formData.value.type === DatabaseType.ELASTICSEARCH ||
    formData.value.type === DatabaseType.OPENSEARCH ||
    formData.value.type === DatabaseType.EASYSEARCH
  ) {
    return hasName && hasHost && hasPort;
  }
  return hasName;
});

const handleHostInput = () => {
  if (authType.value === 'aws') return;
  if (
    formData.value.type === DatabaseType.ELASTICSEARCH ||
    formData.value.type === DatabaseType.OPENSEARCH ||
    formData.value.type === DatabaseType.EASYSEARCH
  ) {
    const value = formData.value.host;
    if (value.length >= 'http://'.length) {
      if (value.startsWith('http://') && formData.value.sslCertVerification) {
        formData.value.sslCertVerification = false;
      }
      switchSSL(formData.value.sslCertVerification as boolean);
    }
  }
};

const switchSSL = (target: boolean) => {
  if (
    formData.value.type === DatabaseType.ELASTICSEARCH ||
    formData.value.type === DatabaseType.OPENSEARCH ||
    formData.value.type === DatabaseType.EASYSEARCH
  ) {
    if (formData.value.host.startsWith('https') || !target) {
      formData.value.sslCertVerification = target;
      hostValidate.value.status = undefined;
      hostValidate.value.feedback = '';
    } else {
      hostValidate.value.status = 'error';
      hostValidate.value.feedback = lang.t('connection.formValidation.sslCertOnlyHttps');
    }
  }
};

const onAuthTypeChange = (value: string) => {
  authType.value = value as 'basic' | 'apiKey' | 'aws';
  formData.value.authType = authType.value;
  if (value === 'aws') {
    formData.value.auth = { kind: 'accessKey' };
    formData.value.port = 443;
    formData.value.username = formData.value.password = formData.value.apiKey = '';
    applyEndpoint();
  } else {
    formData.value.auth = undefined;
    formData.value.awsService = undefined;
    formData.value.collectionId =
      formData.value.collectionName =
      formData.value.targetIndex =
        undefined;
  }
  if (value === 'apiKey') {
    formData.value.username = '';
    formData.value.password = '';
  } else {
    formData.value.apiKey = '';
  }
  resetValidation();
};

const handleOpenChange = (open: boolean) => {
  if (!open) {
    closeModal();
  }
};

const showMedal = (
  con: SearchConnection | null,
  initialType?: DatabaseType.ELASTICSEARCH | DatabaseType.OPENSEARCH | DatabaseType.EASYSEARCH,
) => {
  lastHost.value = con?.host ?? '';
  showModal.value = true;
  resetResult();
  hostValidate.value = { status: undefined, feedback: '' };
  if (con) {
    const selectedIndex =
      con.authType === 'aws' ? (con.targetIndex ?? '') : con.activeIndex?.index || '';
    const resolvedAuthType = (con.authType as 'basic' | 'apiKey' | 'aws' | undefined) || 'basic';
    formData.value = {
      ...cloneDeep(con),
      prompt: con.prompt ?? undefined,
      selectedIndex,
      authType: resolvedAuthType,
    };
    authType.value = resolvedAuthType;
    sshConfig.value = con.sshTunnel ? { ...con.sshTunnel } : { enabled: false };
    veeResetForm({
      values: { ...cloneDeep(con), selectedIndex, authType: resolvedAuthType },
    });
    modalTitle.value = lang.t(con.id == null ? 'connection.new' : 'connection.edit');
  } else {
    const type = initialType ?? DatabaseType.ELASTICSEARCH;
    const typeDefaults =
      type === DatabaseType.EASYSEARCH
        ? { host: 'https://localhost', username: 'admin', sslCertVerification: false }
        : {};
    const initialFormData = { ...cloneDeep(defaultFormData), type, ...typeDefaults };
    formData.value = initialFormData;
    authType.value = 'basic';
    sshConfig.value = { enabled: false };
    veeResetForm({ values: initialFormData });
  }
  resetValidation();
};

const closeModal = () => {
  showModal.value = false;
  showPassword.value = false;
  showApiKey.value = false;
  formData.value = cloneDeep(defaultFormData);
  veeResetForm({ values: cloneDeep(defaultFormData) });
  modalTitle.value = lang.t('connection.new');
  resetResult();
  hostValidate.value = { status: undefined, feedback: '' };
  authType.value = 'basic';
  sshConfig.value = { enabled: false };
  resetValidation();
};

const testConnect = async (event: MouseEvent) => {
  event.preventDefault();
  resetResult();
  markSubmitted();

  const { valid } = await validate();
  if (!valid || !isFormValid.value) {
    fail(lang.t('connection.validationFailed'));
    return;
  }

  testConnectConfirm();
};

const tunnelSkipped = () => sshConfig.value.enabled && !entitlementStore.isLocalUltimate;
const showTunnelSkipped = computed(() => (isSuccess.value || isError.value) && tunnelSkipped());
const openUpgrade = () => {
  void openPlan(() => openExternal(UPGRADE_URL));
};

const testConnectConfirm = async () => {
  testLoading.value = true;
  resetResult();
  const startTime = Date.now();

  try {
    const checked = await freshConnection({
      ...formData.value,
      id: undefined,
      targetIndex:
        authType.value === 'aws' ? formData.value.selectedIndex.trim() || undefined : undefined,
      activeIndex: formData.value.selectedIndex
        ? { index: formData.value.selectedIndex }
        : undefined,
      sshTunnel: { ...sshConfig.value },
    } as Connection);

    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) {
      await new Promise(resolve => setTimeout(resolve, remainingTime));
    }

    succeed([lang.t('connection.testSuccess'), ...(checked.discoveryWarnings ?? [])].join(' · '));
  } catch (e) {
    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) {
      await new Promise(resolve => setTimeout(resolve, remainingTime));
    }

    const error = e as CustomError;
    fail(error.details || error.message || String(e));
  } finally {
    testLoading.value = false;
  }
};

const saveConnect = async (event: Event) => {
  event.preventDefault();
  if (testLoading.value || saveLoading.value) return;
  resetResult();
  markSubmitted();

  const { valid } = await validate();
  if (!valid || !isFormValid.value) {
    fail(lang.t('connection.validationFailed'));
    return;
  }

  await saveConnectConfirm();
};

const saveConnectConfirm = async () => {
  if (testLoading.value || saveLoading.value) return;
  if (aiPermissionEditor.value && !aiPermissionEditor.value.ready) return;
  saveLoading.value = true;
  try {
    const result = await saveConnection({
      ...formData.value,
      targetIndex:
        authType.value === 'aws' ? formData.value.selectedIndex.trim() || undefined : undefined,
      activeIndex: formData.value.selectedIndex
        ? { index: formData.value.selectedIndex }
        : undefined,
      sshTunnel: { ...sshConfig.value },
    } as Connection);
    if (result.success) {
      closeModal();
      if (result.id != null) emitSaved('saved', result.id);
    } else {
      fail(result.message);
    }
  } catch (e) {
    const error = e as CustomError;
    fail(error.details || error.message || String(e));
  } finally {
    saveLoading.value = false;
  }
};

const draftChanged = useTaskDraft(
  () => showModal.value,
  () => [formData.value, sshConfig.value, authType.value],
);
defineExpose({ showMedal });
</script>

<style scoped>
.modal-content .auth-fields-placeholder {
  height: 70px;
}

.modal-content .ssl-unchecked-icon {
  transition: 0.3s;
  overflow: hidden;
  color: hsl(var(--destructive));
}

.modal-content .ssl-checked-icon {
  transition: 0.3s;
  overflow: hidden;
  color: hsl(var(--primary));
}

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
