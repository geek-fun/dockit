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
          <component :is="mongodbIcon" class="h-5 w-5" />
          {{ modalTitle }}
        </DialogTitle>
        <button
          class="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none"
          :aria-label="$t('dialogOps.close')"
          @click="closeModal"
        >
          <X class="h-4 w-4" />
        </button>
      </DialogHeader>

      <div class="modal-content min-h-[320px]">
        <Alert v-if="isSuccess" variant="success" class="mb-4">
          <AlertDescription class="flex items-center justify-between">
            {{ message }}
            <button
              class="ml-2 hover:opacity-70 cursor-pointer"
              :aria-label="$t('dialogOps.dismiss')"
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
              :aria-label="$t('dialogOps.dismiss')"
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

            <GridItem :span="8">
              <FormItem :label="$t('connection.connectionMethod')">
                <Tabs
                  :model-value="authMode"
                  @update:model-value="value => onAuthModeChange(value as string)"
                >
                  <TabsList class="w-full h-8">
                    <TabsTrigger class="flex-1 py-0.5" value="none">
                      {{ $t('connection.mongodb.authNone') }}
                    </TabsTrigger>
                    <TabsTrigger class="flex-1 py-0.5" value="uri">
                      {{ $t('connection.mongodb.authUri') }}
                    </TabsTrigger>
                    <TabsTrigger class="flex-1 py-0.5" value="scram">
                      {{ $t('connection.mongodb.authScram') }}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </FormItem>
            </GridItem>

            <template v-if="authMode === 'uri'">
              <GridItem :span="8">
                <FormItem
                  :label="$t('connection.mongodb.uri')"
                  required
                  :error="getError('uri', errors.uri)"
                >
                  <Input
                    v-model="uriValue"
                    :placeholder="$t('connection.mongodb.uriPlaceholder')"
                    @blur="handleBlur('uri')"
                  />
                </FormItem>
              </GridItem>
            </template>

            <template v-else>
              <GridItem :span="5">
                <FormItem
                  :label="$t('connection.host')"
                  required
                  :error="getError('host', errors.host)"
                >
                  <Input
                    v-model="formData.host"
                    placeholder="localhost"
                    @blur="handleBlur('host')"
                  />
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
                    placeholder="27017"
                    @blur="handleBlur('port')"
                  />
                </FormItem>
              </GridItem>

              <template v-if="authMode === 'scram'">
                <GridItem :span="8">
                  <FormItem
                    :label="$t('connection.username')"
                    required
                    :error="getError('username', errors.username)"
                  >
                    <Input
                      v-model="usernameValue"
                      :placeholder="$t('connection.username')"
                      @blur="handleBlur('username')"
                    />
                  </FormItem>
                </GridItem>

                <GridItem :span="8">
                  <FormItem
                    :label="$t('connection.password')"
                    required
                    :error="getError('password', errors.password)"
                  >
                    <div class="relative">
                      <Input
                        v-model="passwordValue"
                        :type="showPassword ? 'text' : 'password'"
                        :placeholder="$t('connection.password')"
                        class="pr-9"
                        @blur="handleBlur('password')"
                      />
                      <button
                        type="button"
                        class="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        @click="showPassword = !showPassword"
                      >
                        <EyeOff v-if="showPassword" class="h-4 w-4" />
                        <Eye v-else class="h-4 w-4" />
                      </button>
                    </div>
                  </FormItem>
                </GridItem>

                <GridItem :span="8">
                  <FormItem :label="$t('connection.mongodb.authSource')">
                    <Input
                      v-model="authSourceValue"
                      :placeholder="$t('connection.mongodb.authSourcePlaceholder')"
                    />
                  </FormItem>
                </GridItem>

                <GridItem :span="8">
                  <FormItem :label="$t('connection.mongodb.authMechanism')">
                    <Select v-model="authMechanismValue">
                      <SelectTrigger>
                        <SelectValue :placeholder="$t('connection.mongodb.authMechanism')" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="SCRAM-SHA-256">SCRAM-SHA-256</SelectItem>
                        <SelectItem value="SCRAM-SHA-1">SCRAM-SHA-1</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormItem>
                </GridItem>
              </template>
            </template>

            <template v-if="authMode !== 'uri'">
              <GridItem :span="8">
                <FormItem :label="$t('connection.mongodb.database')">
                  <Input
                    v-model="formData.database"
                    :placeholder="$t('connection.mongodb.databasePlaceholder')"
                  />
                </FormItem>
              </GridItem>

              <GridItem :span="8">
                <FormItem :label="$t('connection.mongodb.tls')">
                  <Switch v-model:checked="tlsChecked" />
                </FormItem>
              </GridItem>
            </template>

            <GridItem :span="8">
              <SafetyFields
                v-model:label="formData.environmentLabel"
                v-model:environment="formData.environment"
                v-model:read-only="formData.readOnly"
                v-model:protected-mode="formData.protectedMode"
              />
            </GridItem>
            <!-- Advanced Section -->
            <GridItem :span="8">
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
                    :test-disabled="Boolean(sshTunnelIssue)"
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
                      :title="
                        promptValue ? $t('connection.prompt.edit') : $t('connection.prompt.add')
                      "
                      @click="openPromptDialog"
                    >
                      <Plus v-if="!promptValue" class="h-4 w-4" />
                      <Pencil v-else class="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <p v-if="sshTunnelIssue" class="mt-2 text-xs text-destructive">
                    {{ sshTunnelIssue }}
                  </p>
                </div>
              </div>
            </GridItem>
          </Grid>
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
import { ConnectionPermissionEditor } from '@/components/ai-permissions';

import { computed, ref, watch } from 'vue';
import { X, Loader2, ChevronRight, Eye, EyeOff, Plus, Pencil } from '@lucide/vue';
import { cloneDeep } from 'lodash';
import { useForm } from 'vee-validate';
import { toTypedSchema } from '@vee-validate/zod';
import * as z from 'zod';
import { CustomError, MIN_LOADING_TIME, UPGRADE_URL } from '../../../common';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import mongodbIcon from '../../../assets/svg/mongodb.svg';
import { DatabaseType, MongoDBConnection, useConnectionStore } from '../../../store';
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const { freshConnection, saveConnection } = useConnectionStore();
const lang = useLang();

const showModal = ref(false);
const showPassword = ref(false);
const modalTitle = ref(lang.t('connection.new'));
const testLoading = ref(false);
defineProps<{ useAfterSave?: boolean }>();
const emitSaved = defineEmits<{ saved: [id: string | number] }>();
const saveLoading = ref(false);
const { message, isSuccess, isError, succeed, fail, reset: resetResult } = useDialogResult();
const authMode = ref<'none' | 'scram' | 'uri'>('none');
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
  host: 'localhost',
  port: 27017,
  auth: { kind: 'none' as const },
  database: '',
  tls: false,
  type: DatabaseType.MONGODB,
} as MongoDBConnection;

const aiPermissionEditor = ref<InstanceType<typeof ConnectionPermissionEditor> | null>(null);
const formData = ref<MongoDBConnection>(cloneDeep(defaultFormData));
const uriValue = ref('');
const usernameValue = ref('');
const passwordValue = ref('');
const authSourceValue = ref('');
const authMechanismValue = ref('');
const tlsChecked = ref(false);

const parseMongoTunnelTarget = (uri: string): { host: string; port: number } | null => {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'mongodb:' || !parsed.hostname || parsed.hostname.includes(',')) {
      return null;
    }
    const port = parsed.port ? Number(parsed.port) : 27017;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return null;
    }
    return { host: parsed.hostname.replace(/^\[(.*)\]$/, '$1'), port };
  } catch {
    return null;
  }
};

const uriTunnelTarget = computed(() => parseMongoTunnelTarget(uriValue.value));
const sshRemoteHost = computed(() =>
  authMode.value === 'uri' ? (uriTunnelTarget.value?.host ?? '') : formData.value.host,
);
const sshRemotePort = computed(() =>
  authMode.value === 'uri' ? (uriTunnelTarget.value?.port ?? 0) : formData.value.port,
);
const sshTunnelIssue = computed(() => {
  if (authMode.value !== 'uri' || !sshConfig.value.enabled || uriTunnelTarget.value) {
    return '';
  }
  return lang.t('connection.mongodb.sshTunnelUnsupportedUri');
});

const formSchema = toTypedSchema(
  z
    .object({
      name: z.string().min(1, lang.t('connection.formValidation.nameRequired')),
      host: z.string().optional(),
      port: z.number().optional(),
      authMode: z.enum(['none', 'scram', 'uri']),
      uri: z.string().optional(),
      username: z.string().optional(),
      password: z.string().optional(),
      authSource: z.string().optional(),
      database: z.string().optional(),
      tls: z.boolean().optional(),
      type: z.nativeEnum(DatabaseType),
    })
    .superRefine((data, ctx) => {
      if (data.authMode === 'uri') {
        if (!data.uri?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['uri'],
            message: lang.t('connection.formValidation.uriRequired'),
          });
        } else if (!data.uri.startsWith('mongodb://') && !data.uri.startsWith('mongodb+srv://')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['uri'],
            message: lang.t('connection.formValidation.invalidUri'),
          });
        }
      }
      if (data.authMode === 'scram') {
        if (!data.username?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['username'],
            message: lang.t('connection.formValidation.usernameRequired'),
          });
        }
        if (!data.password?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['password'],
            message: lang.t('connection.formValidation.passwordRequired'),
          });
        }
      }
      if (data.authMode !== 'uri') {
        if (!data.host?.trim()) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['host'],
            message: lang.t('connection.formValidation.hostRequired'),
          });
        }
        if (data.port == null || data.port < 1 || data.port > 65535) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['port'],
            message: lang.t('connection.formValidation.portRequired'),
          });
        }
      }
    }),
);

const {
  errors,
  validate,
  resetForm: _veeResetForm,
  setValues,
} = useForm({
  validationSchema: formSchema,
  initialValues: {
    ...cloneDeep(defaultFormData),
    authMode: 'none' as const,
    uri: '',
    username: '',
    password: '',
    authSource: '',
  },
});

watch(
  formData,
  () => {
    setValues({
      ...formData.value,
      authMode: authMode.value,
      uri: uriValue.value,
      username: usernameValue.value,
      password: passwordValue.value,
      authSource: authSourceValue.value,
      tls: tlsChecked.value,
    });
  },
  { deep: true },
);

// Sync separate input refs with vee-validate to clear validation errors on input
watch([usernameValue, passwordValue, uriValue, authSourceValue], () => {
  setValues({
    ...formData.value,
    authMode: authMode.value,
    uri: uriValue.value,
    username: usernameValue.value,
    password: passwordValue.value,
    authSource: authSourceValue.value,
    tls: tlsChecked.value,
  });
});

const isFormValid = computed(() => {
  const hasName = formData.value.name && formData.value.name.trim() !== '';

  if (authMode.value === 'uri') {
    return hasName && uriValue.value.trim() !== '' && !sshTunnelIssue.value;
  }

  const hasHost = formData.value.host && formData.value.host.trim() !== '';
  if (authMode.value === 'scram') {
    return (
      hasName && hasHost && usernameValue.value.trim() !== '' && passwordValue.value.trim() !== ''
    );
  }

  return hasName && hasHost;
});

const onAuthModeChange = (value: string) => {
  authMode.value = value as 'none' | 'scram' | 'uri';
  if (value === 'uri') {
    formData.value.host = '';
    formData.value.port = 27017;
    formData.value.database = '';
    tlsChecked.value = false;
    usernameValue.value = '';
    passwordValue.value = '';
    authSourceValue.value = '';
    authMechanismValue.value = '';
  } else if (value === 'scram') {
    uriValue.value = '';
  } else {
    uriValue.value = '';
    usernameValue.value = '';
    passwordValue.value = '';
    authSourceValue.value = '';
    authMechanismValue.value = '';
  }
  resetValidation();
};

const handleOpenChange = (open: boolean) => {
  if (!open) {
    closeModal();
  }
};

const buildConnection = (): MongoDBConnection => {
  const base = {
    ...formData.value,
    tls: tlsChecked.value,
    database: formData.value.database || undefined,
    sshTunnel: { ...sshConfig.value },
  };

  if (authMode.value === 'uri') {
    const tunnelTarget = uriTunnelTarget.value;
    return {
      ...base,
      host: tunnelTarget?.host ?? '',
      port: tunnelTarget?.port ?? 0,
      database: undefined,
      tls: undefined,
      auth: { kind: 'uri', uri: uriValue.value },
    };
  }

  if (authMode.value === 'scram') {
    return {
      ...base,
      auth: {
        kind: 'scram',
        username: usernameValue.value,
        password: passwordValue.value,
        authSource: authSourceValue.value || undefined,
        authMechanism: authMechanismValue.value || undefined,
      },
    };
  }

  return {
    ...base,
    auth: { kind: 'none' },
  };
};

const showMedal = (con: MongoDBConnection | null) => {
  showModal.value = true;
  resetResult();

  if (con) {
    formData.value = { ...cloneDeep(con), prompt: con.prompt ?? undefined };
    tlsChecked.value = con.tls ?? false;
    sshConfig.value = con.sshTunnel ? { ...con.sshTunnel } : { enabled: false };

    if (con.auth.kind === 'uri') {
      authMode.value = 'uri';
      uriValue.value = con.auth.uri;
      formData.value.database = '';
      tlsChecked.value = false;
    } else if (con.auth.kind === 'scram') {
      authMode.value = 'scram';
      usernameValue.value = con.auth.username;
      passwordValue.value = con.auth.password;
      authSourceValue.value = con.auth.authSource ?? '';
      authMechanismValue.value = con.auth.authMechanism ?? '';
    } else {
      authMode.value = 'none';
    }

    modalTitle.value = lang.t(con.id == null ? 'connection.new' : 'connection.edit');
  } else {
    formData.value = cloneDeep(defaultFormData);
    authMode.value = 'none';
    uriValue.value = '';
    usernameValue.value = '';
    passwordValue.value = '';
    authSourceValue.value = '';
    authMechanismValue.value = '';
    tlsChecked.value = false;
    sshConfig.value = { enabled: false };
    modalTitle.value = lang.t('connection.new');
  }
  resetValidation();
};

const closeModal = () => {
  showModal.value = false;
  formData.value = cloneDeep(defaultFormData);
  authMode.value = 'none';
  uriValue.value = '';
  usernameValue.value = '';
  passwordValue.value = '';
  authSourceValue.value = '';
  authMechanismValue.value = '';
  tlsChecked.value = false;
  sshConfig.value = { enabled: false };
  modalTitle.value = lang.t('connection.new');
  resetResult();
  resetValidation();
};

const testConnect = async (event: MouseEvent) => {
  event.preventDefault();
  resetResult();
  markSubmitted();

  if (sshTunnelIssue.value) {
    fail(sshTunnelIssue.value);
    return;
  }

  const { valid } = await validate();
  if (!valid) {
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
    await freshConnection(buildConnection());

    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) {
      await new Promise(resolve => setTimeout(resolve, remainingTime));
    }

    succeed(lang.t('connection.mongodb.connectSuccess'));
  } catch (e) {
    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) {
      await new Promise(resolve => setTimeout(resolve, remainingTime));
    }

    const error = e as CustomError;
    fail(error.details || `Connection failed (status: ${error.status})`);
  } finally {
    testLoading.value = false;
  }
};

const saveConnect = async (event: Event) => {
  event.preventDefault();
  if (testLoading.value || saveLoading.value) return;
  resetResult();
  markSubmitted();

  if (sshTunnelIssue.value) {
    fail(sshTunnelIssue.value);
    return;
  }

  const { valid } = await validate();
  if (!valid) {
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
    const result = await saveConnection(buildConnection());
    if (result.success) {
      closeModal();
      if (result.id != null) emitSaved('saved', result.id);
    } else {
      fail(result.message);
    }
  } catch (e) {
    const error = e as CustomError;
    fail(error.details || `Connection failed (status: ${error.status})`);
  } finally {
    saveLoading.value = false;
  }
};

const draftChanged = useTaskDraft(
  () => showModal.value,
  () => [formData.value, sshConfig.value, authMode.value],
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
