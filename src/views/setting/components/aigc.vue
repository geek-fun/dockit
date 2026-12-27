<template>
  <div class="provider-settings space-y-8 pb-10">
    <div class="space-y-2">
      <h2 class="text-2xl font-semibold tracking-tight">{{ $t('setting.ai.title') }}</h2>
      <p class="max-w-3xl text-sm text-muted-foreground">
        {{ $t('setting.ai.description') }}
      </p>
    </div>

    <section class="space-y-4">
      <div class="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div class="space-y-1">
          <h3 class="text-lg font-semibold">{{ $t('setting.ai.providers.addedTitle') }}</h3>
          <p class="text-sm text-muted-foreground">
            {{ $t('setting.ai.providers.addedDescription') }}
          </p>
        </div>
        <Button class="gap-2 self-start md:self-auto" @click="openCreateProviderDialog">
          <span class="i-carbon-add h-4 w-4" />
          {{ $t('setting.ai.providers.addProvider') }}
        </Button>
      </div>

      <Alert v-if="configuredProviders.length === 0" variant="info">
        <span class="i-carbon-information h-4 w-4" />
        <AlertDescription>
          {{ $t('setting.ai.providers.emptyState') }}
        </AlertDescription>
      </Alert>

      <div v-else class="rounded-3xl border border-border/70 bg-card/70 shadow-sm overflow-hidden">
        <div
          v-for="(provider, index) in configuredProviders"
          :key="provider.id"
          class="provider-row flex flex-col gap-4 px-5 py-4 md:flex-row md:items-center md:justify-between"
          :class="{ 'border-t border-border/60': index > 0 }"
        >
          <div class="min-w-0 space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <span
                aria-hidden="true"
                class="text-muted-foreground shrink-0 h-4 w-4"
                :class="providerIcon(provider.kind)"
              />
              <p class="truncate text-base font-semibold">{{ provider.label }}</p>
              <Badge :variant="provider.connected ? 'default' : 'secondary'">
                {{
                  provider.connected
                    ? $t('setting.ai.providers.connected')
                    : $t('setting.ai.providers.notConnected')
                }}
              </Badge>
              <Badge variant="outline">{{ provider.discoveredModels.length }} models</Badge>
              <Badge variant="outline">{{ providerAuthLabel(provider) }}</Badge>
            </div>
            <div class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span>{{ providerEndpointSummary(provider) }}</span>
              <span>{{ providerSyncLabel(provider) }}</span>
              <span>{{ providerStatusMessage(provider) }}</span>
            </div>
          </div>

          <div class="flex shrink-0 flex-wrap gap-2">
            <Button
              variant="ghost"
              size="sm"
              class="gap-2"
              @click="openEditProviderDialog(provider.id)"
            >
              <span class="i-carbon-edit h-4 w-4" />
              {{ $t('dialogOps.edit') }}
            </Button>
            <Button
              :disabled="providerActionState[provider.id] === 'testing'"
              variant="ghost"
              size="sm"
              class="gap-2"
              @click="testProvider(provider.id)"
            >
              <span
                v-if="providerActionState[provider.id] === 'testing'"
                class="i-carbon-renew h-4 w-4 animate-spin"
              />
              <span v-else class="i-carbon-checkmark-outline h-4 w-4" />
              {{ $t('setting.ai.providers.testConnection') }}
            </Button>
            <Button
              :disabled="providerSyncState[provider.id] === 'loading'"
              variant="ghost"
              size="sm"
              class="gap-2"
              @click="syncProviderModels(provider.id)"
            >
              <span
                v-if="providerSyncState[provider.id] === 'loading'"
                class="i-carbon-renew h-4 w-4 animate-spin"
              />
              <span v-else class="i-carbon-renew h-4 w-4" />
              {{ $t('setting.ai.providers.refreshModels') }}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="gap-2 text-destructive"
              @click="removeProvider(provider.id)"
            >
              <span class="i-carbon-trash-can h-4 w-4" />
              {{ $t('dialogOps.delete') }}
            </Button>
          </div>
        </div>
      </div>
    </section>

    <section class="space-y-4">
      <div class="space-y-1">
        <h3 class="text-lg font-semibold">{{ $t('setting.ai.chat.title') }}</h3>
        <p class="text-sm text-muted-foreground">{{ $t('setting.ai.chat.description') }}</p>
      </div>
      <div
        class="flex flex-col gap-3 rounded-3xl border border-border/70 bg-card/70 px-5 py-4 shadow-sm md:flex-row md:items-center md:justify-between"
      >
        <div class="min-w-0 space-y-1">
          <p class="text-base font-semibold">{{ $t('setting.ai.chat.autoCompactLabel') }}</p>
          <p class="text-sm text-muted-foreground">
            {{ $t('setting.ai.chat.autoCompactDescription') }}
          </p>
        </div>
        <Switch :checked="autoCompactEnabled" @update:checked="setAutoCompact" />
      </div>

      <div
        class="flex flex-col gap-3 rounded-3xl border border-border/70 bg-card/70 px-5 py-4 shadow-sm md:flex-row md:items-center md:justify-between"
      >
        <div class="min-w-0 space-y-1">
          <p class="text-base font-semibold">{{ $t('setting.ai.chat.maxIterationsLabel') }}</p>
          <p class="text-sm text-muted-foreground">
            {{ $t('setting.ai.chat.maxIterationsDescription') }}
          </p>
        </div>
        <Input
          type="number"
          min="1"
          max="1000"
          class="w-32"
          :model-value="maxIterations"
          @update:model-value="value => setMaxIterations(Number(value))"
        />
      </div>

      <div
        class="flex flex-col gap-3 rounded-3xl border border-border/70 bg-card/70 px-5 py-4 shadow-sm md:flex-row md:items-center md:justify-between"
      >
        <div class="min-w-0 space-y-1">
          <p class="text-base font-semibold">
            {{ $t('setting.ai.chat.wallClockBudgetLabel') }}
          </p>
          <p class="text-sm text-muted-foreground">
            {{ $t('setting.ai.chat.wallClockBudgetDescription') }}
          </p>
        </div>
        <Input
          type="number"
          min="1"
          max="240"
          class="w-32"
          :model-value="wallClockBudgetMin"
          @update:model-value="value => setWallClockBudgetMin(Number(value))"
        />
      </div>

      <div
        class="flex flex-col gap-3 rounded-3xl border border-border/70 bg-card/70 px-5 py-4 shadow-sm md:flex-row md:items-center md:justify-between"
      >
        <div class="min-w-0 space-y-1">
          <p class="text-base font-semibold">{{ $t('setting.ai.chat.tokenBudgetLabel') }}</p>
          <p class="text-sm text-muted-foreground">
            {{ $t('setting.ai.chat.tokenBudgetDescription') }}
          </p>
        </div>
        <Input
          type="number"
          min="1000"
          step="1000"
          class="w-40"
          :model-value="tokenBudget"
          @update:model-value="value => setTokenBudget(Number(value))"
        />
      </div>

      <div
        class="flex flex-col gap-3 rounded-3xl border border-border/70 bg-card/70 px-5 py-4 shadow-sm md:flex-row md:items-center md:justify-between"
      >
        <div class="min-w-0 space-y-1">
          <p class="text-base font-semibold">
            {{ $t('setting.ai.chat.archiveRetentionLabel') }}
          </p>
          <p class="text-sm text-muted-foreground">
            {{ $t('setting.ai.chat.archiveRetentionDescription') }}
          </p>
        </div>
        <Select
          :model-value="String(archiveRetentionDays)"
          @update:model-value="value => setArchiveRetentionDays(Number(value))"
        >
          <SelectTrigger class="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem
              v-for="option in archiveRetentionOptions"
              :key="option.value"
              :value="String(option.value)"
            >
              {{ option.label }}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div
        class="flex flex-col gap-3 rounded-3xl border border-border/70 bg-card/70 px-5 py-4 shadow-sm"
      >
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0 space-y-1">
            <p class="text-base font-semibold">{{ $t('setting.ai.chat.systemPromptLabel') }}</p>
            <p class="text-sm text-muted-foreground">
              {{ $t('setting.ai.chat.systemPromptDescription') }}
            </p>
          </div>

          <!-- View mode: add / edit / delete actions -->
          <div v-if="!isEditingPrompt" class="flex shrink-0 items-center gap-1">
            <template v-if="!systemPrompt">
              <Button
                variant="outline"
                size="sm"
                class="gap-1.5"
                :title="$t('setting.ai.chat.systemPromptAdd')"
                @click="startEditPrompt"
              >
                <span class="i-carbon-add h-4 w-4" />
                {{ $t('setting.ai.chat.systemPromptAdd') }}
              </Button>
            </template>
            <template v-else>
              <Button
                variant="ghost"
                size="icon"
                class="h-8 w-8"
                :title="$t('setting.ai.chat.systemPromptEdit')"
                @click="startEditPrompt"
              >
                <span class="i-carbon-edit h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                class="h-8 w-8 text-destructive hover:text-destructive"
                :title="$t('setting.ai.chat.systemPromptDelete')"
                @click="deletePrompt"
              >
                <span class="i-carbon-trash-can h-4 w-4" />
              </Button>
            </template>
          </div>
        </div>

        <!-- Readonly preview of the saved prompt -->
        <div v-if="!isEditingPrompt" class="min-w-0">
          <p
            v-if="systemPrompt"
            class="line-clamp-3 whitespace-pre-wrap rounded-lg bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
            :title="systemPrompt"
          >
            {{ systemPrompt }}
          </p>
          <p v-else class="text-sm text-muted-foreground/60">
            {{ $t('setting.ai.chat.systemPromptEmpty') }}
          </p>
        </div>

        <!-- Edit mode: textarea + cancel/save -->
        <div v-else class="flex flex-col gap-3">
          <textarea
            v-model="draftPrompt"
            class="textarea-input min-h-[120px] w-full resize-y"
            :placeholder="$t('setting.ai.chat.systemPromptLabel')"
          />
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="sm" @click="cancelEditPrompt">
              {{ $t('setting.ai.chat.systemPromptCancel') }}
            </Button>
            <Button size="sm" :disabled="!hasPromptChanges" @click="savePrompt">
              {{ $t('setting.ai.chat.systemPromptSave') }}
            </Button>
          </div>
        </div>
      </div>
    </section>

    <Dialog :open="providerDialogOpen" @update:open="handleProviderDialogOpenChange">
      <DialogContent surface="page" guard-changes :busy="providerBusy" class="sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>{{ providerDialogTitle }}</DialogTitle>
          <DialogDescription>
            {{ providerDialogDescription }}
          </DialogDescription>
        </DialogHeader>

        <div class="space-y-5" :inert="providerBusy">
          <FormItem
            v-if="providerDialogMode === 'create'"
            :label="$t('setting.ai.providers.providerType')"
          >
            <Select
              :model-value="draftProviderKind ?? undefined"
              @update:model-value="updateDraftProviderKind($event)"
            >
              <SelectTrigger :title="selectedProviderKindLabel">
                <SelectValue :placeholder="$t('setting.ai.providers.selectProviderType')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="option in availableProviderOptions"
                  :key="option.value"
                  :value="option.value"
                  :title="option.label"
                >
                  {{ option.label }}
                </SelectItem>
              </SelectContent>
            </Select>
          </FormItem>

          <template v-if="draftProvider">
            <FormItem :label="$t('setting.ai.providers.displayName')">
              <Input
                v-model="draftProvider.label"
                :placeholder="$t('setting.ai.providers.displayNamePlaceholder')"
              />
            </FormItem>

            <div class="space-y-4">
              <FormItem
                v-if="showApiKeyField(draftProvider)"
                :label="$t('setting.ai.apiKey')"
                :error="draftProviderErrors.apiKey"
                :required="
                  draftProvider.kind !== 'ollama' &&
                  draftProvider.kind !== 'lm-studio' &&
                  draftProvider.kind !== 'rapid-mlx'
                "
              >
                <div class="relative">
                  <Input
                    v-model="apiKeyDisplayValue"
                    :type="showApiKey ? 'text' : 'password'"
                    :readonly="hasExistingApiKey"
                    class="pr-9"
                    :placeholder="$t('setting.ai.apiKeyPlaceholder')"
                    @click="beginReplaceApiKey"
                  />
                  <button
                    type="button"
                    class="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground focus-visible:outline-none"
                    :aria-label="showApiKey ? 'Hide API key' : 'Show API key'"
                    @click.stop="showApiKey = !showApiKey"
                  >
                    <span
                      :class="showApiKey ? 'i-carbon-view-off' : 'i-carbon-view'"
                      class="h-4 w-4"
                    />
                  </button>
                </div>
              </FormItem>
            </div>

            <div class="grid gap-4 md:grid-cols-2">
              <FormItem
                v-if="showBaseUrlField(draftProvider)"
                :label="$t('setting.ai.providers.baseUrl')"
                :error="draftProviderErrors.baseUrl"
                :required="
                  draftProvider.kind === 'custom-openai' ||
                  draftProvider.kind === 'ollama' ||
                  draftProvider.kind === 'lm-studio' ||
                  draftProvider.kind === 'rapid-mlx'
                "
              >
                <Input
                  v-model="draftProvider.baseUrl"
                  type="url"
                  :placeholder="providerBaseUrlPlaceholder(draftProvider.kind)"
                />
              </FormItem>

              <FormItem
                v-if="showContextWindowField(draftProvider)"
                :label="$t('setting.ai.providers.contextWindowLabel')"
              >
                <Input
                  v-model="contextWindowOverrideInput"
                  type="number"
                  min="1024"
                  step="1024"
                  :placeholder="$t('setting.ai.providers.contextWindowPlaceholder')"
                />
                <p class="mt-1 text-xs text-muted-foreground">
                  {{ $t('setting.ai.providers.contextWindowDescription') }}
                </p>
              </FormItem>

              <FormItem
                :label="$t('setting.ai.proxy')"
                class="md:col-span-2"
                :error="draftProviderErrors.proxy"
              >
                <div class="space-y-3">
                  <div class="inline-flex rounded-lg bg-muted/60 p-0.5">
                    <button
                      type="button"
                      class="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap"
                      :class="
                        draftProvider.proxyMode === 'none'
                          ? 'text-primary'
                          : 'text-muted-foreground hover:text-foreground'
                      "
                      data-edit
                      @click="draftProvider.proxyMode = 'none'"
                    >
                      <span class="i-carbon-close-outline h-3.5 w-3.5" />
                      {{ $t('setting.ai.providers.proxyNone') }}
                    </button>
                    <button
                      type="button"
                      class="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap"
                      :class="
                        draftProvider.proxyMode === 'system'
                          ? 'text-primary'
                          : 'text-muted-foreground hover:text-foreground'
                      "
                      data-edit
                      @click="draftProvider.proxyMode = 'system'"
                    >
                      <span class="i-carbon-laptop h-3.5 w-3.5" />
                      {{ $t('setting.ai.providers.proxySystem') }}
                    </button>
                    <button
                      type="button"
                      class="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap"
                      :class="
                        draftProvider.proxyMode === 'manual'
                          ? 'text-primary'
                          : 'text-muted-foreground hover:text-foreground'
                      "
                      data-edit
                      @click="draftProvider.proxyMode = 'manual'"
                    >
                      <span class="i-carbon-settings h-3.5 w-3.5" />
                      {{ $t('setting.ai.providers.proxyManual') }}
                    </button>
                  </div>
                  <Input
                    v-if="draftProvider.proxyMode === 'manual'"
                    v-model="draftProvider.proxy"
                    placeholder="http://127.0.0.1:7890"
                  />
                </div>
              </FormItem>
            </div>
          </template>
        </div>

        <DialogFooter class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div class="flex items-center gap-2">
            <Button
              v-if="draftProvider"
              variant="ghost"
              :disabled="providerBusy"
              @click="testDraftProvider"
            >
              <span
                v-if="dialogTestState === 'testing'"
                class="i-carbon-renew mr-2 h-4 w-4 animate-spin"
              />
              <span v-else class="i-carbon-checkmark-outline mr-2 h-4 w-4" />
              {{ $t('setting.ai.providers.testConnection') }}
            </Button>
            <span v-if="dialogTestState === 'success'" class="text-sm text-green-600">
              {{ $t('setting.ai.providers.testSuccess') }}
            </span>
            <span v-if="dialogTestState === 'failed'" class="text-sm text-destructive">
              {{ dialogTestError || $t('setting.ai.providers.testFailed') }}
            </span>
          </div>
          <div class="flex gap-2">
            <Button
              data-task-cancel
              variant="secondary"
              :disabled="providerBusy"
              @click="closeProviderDialog"
            >
              {{ $t('dialogOps.cancel') }}
            </Button>
            <TaskAction>
              <Button :disabled="!draftProvider || providerBusy" @click="saveDraftProvider">
                {{ $t('dialogOps.save') }}
              </Button>
            </TaskAction>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { cloneDeep } from 'lodash';
import { storeToRefs } from 'pinia';
import { ARCHIVE_RETENTION_DEFAULT_DAYS, ARCHIVE_RETENTION_PRESETS } from '@/common';
import { useLang } from '@/lang';
import { useDialogService, useMessageService } from '@/composables';
import {
  type ProviderConfig,
  type ProviderKind,
  llmConnectionCheckProvider,
  useAppStore,
} from '@/store';
import { chatBotApi } from '@/datasources';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  TaskAction,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormItem } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

type ProviderErrorMap = Partial<Record<'apiKey' | 'baseUrl' | 'proxy', string>>;

const API_KEY_SENTINEL = '__UNCHANGED__';

const appStore = useAppStore();
const { llmSettings, chatConfig } = storeToRefs(appStore);
const lang = useLang();
const dialog = useDialogService();
const message = useMessageService();

const providerActionState = reactive<Record<string, 'idle' | 'testing'>>({});
const providerSyncState = reactive<Record<string, 'idle' | 'loading'>>({});

const autoCompactEnabled = computed(() => chatConfig.value.autoCompact);
const maxIterations = computed(() => chatConfig.value.maxIterations);
const wallClockBudgetMin = computed(() => chatConfig.value.wallClockBudgetMin);
const tokenBudget = computed(() => chatConfig.value.tokenBudget);
const archiveRetentionDays = computed(() => chatConfig.value.archiveRetentionDays);
const archiveRetentionOptions = computed(() =>
  ARCHIVE_RETENTION_PRESETS.map(days => ({
    value: days,
    label:
      days === 0
        ? lang.t('setting.ai.chat.archiveRetentionNever')
        : days === ARCHIVE_RETENTION_DEFAULT_DAYS
          ? lang.t('setting.ai.chat.archiveRetentionDefault', { days })
          : lang.t('setting.ai.chat.archiveRetentionDays', { days }),
  })),
);
const systemPrompt = computed<string>({
  get: () => chatConfig.value.systemPrompt,
  set: (value: string) => {
    void setSystemPrompt(value);
  },
});

const isEditingPrompt = ref(false);
const draftPrompt = ref('');
const hasPromptChanges = computed(() => draftPrompt.value !== systemPrompt.value);

const startEditPrompt = () => {
  draftPrompt.value = systemPrompt.value;
  isEditingPrompt.value = true;
};

const cancelEditPrompt = () => {
  draftPrompt.value = '';
  isEditingPrompt.value = false;
};

const savePrompt = async () => {
  if (!hasPromptChanges.value) return;
  const result = await appStore.saveChatSettings({ systemPrompt: draftPrompt.value });
  if (!result.success) {
    message.error(`Failed to persist: ${result.error}`, { closable: true, keepAliveOnHover: true });
    return;
  }
  isEditingPrompt.value = false;
};

const deletePrompt = async () => {
  const result = await appStore.saveChatSettings({ systemPrompt: '' });
  if (!result.success) {
    message.error(`Failed to persist: ${result.error}`, { closable: true, keepAliveOnHover: true });
    return;
  }
  isEditingPrompt.value = false;
  draftPrompt.value = '';
};

const setAutoCompact = async (value: boolean) => {
  const result = await appStore.saveChatSettings({ autoCompact: value });
  if (!result.success) {
    message.error(`Failed to persist: ${result.error}`, { closable: true, keepAliveOnHover: true });
  }
};

const setMaxIterations = async (value: number) => {
  const result = await appStore.saveChatSettings({ maxIterations: Math.max(1, Math.floor(value)) });
  if (!result.success) {
    message.error(`Failed to persist: ${result.error}`, { closable: true, keepAliveOnHover: true });
  }
};

const setWallClockBudgetMin = async (value: number) => {
  const result = await appStore.saveChatSettings({
    wallClockBudgetMin: Math.max(1, Math.floor(value)),
  });
  if (!result.success) {
    message.error(`Failed to persist: ${result.error}`, { closable: true, keepAliveOnHover: true });
  }
};

const setTokenBudget = async (value: number) => {
  const result = await appStore.saveChatSettings({
    tokenBudget: Math.max(1_000, Math.floor(value)),
  });
  if (!result.success) {
    message.error(`Failed to persist: ${result.error}`, { closable: true, keepAliveOnHover: true });
  }
};

const setArchiveRetentionDays = async (days: number) => {
  if (!Number.isFinite(days) || days < 0) return;
  const result = await appStore.saveChatSettings({
    archiveRetentionDays: Math.floor(days),
  });
  if (!result.success) {
    message.error(`Failed to persist: ${result.error}`, { closable: true, keepAliveOnHover: true });
  }
};

const setSystemPrompt = async (value: string) => {
  const result = await appStore.saveChatSettings({ systemPrompt: value });
  if (!result.success) {
    message.error(`Failed to persist: ${result.error}`, { closable: true, keepAliveOnHover: true });
  }
};

const contextWindowOverrideInput = computed<string>({
  get: () =>
    draftProvider.value?.contextWindowOverride
      ? String(draftProvider.value.contextWindowOverride)
      : '',
  set: raw => {
    if (!draftProvider.value) return;
    const trimmed = raw.trim();
    if (!trimmed) {
      draftProvider.value.contextWindowOverride = undefined;
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isFinite(parsed) && parsed >= 1024) {
      draftProvider.value.contextWindowOverride = parsed;
    }
  },
});

const providerDialogOpen = ref(false);
const providerDialogMode = ref<'create' | 'edit'>('create');
const editingProviderId = ref<string | null>(null);
const showApiKey = ref(false);
const draftProviderKind = ref<ProviderKind | null>(null);
const providerAuthTab = ref<string>('api-key');
const draftProvider = ref<ProviderConfig | null>(null);
const draftProviderErrors = reactive<ProviderErrorMap>({});

const dialogTestState = ref<'idle' | 'testing' | 'success' | 'failed'>('idle');
const dialogTestError = ref<string | null>(null);

// URLs already carrying their own version segment (/v1, /v3/compat, /v1beta/openai) are kept as-is;
// mirrors normalize_base_url in data-studio-agent's provider_adapter.
const hasVersionSegment = (url: string): boolean => {
  const withoutScheme = url.split('://')[1] ?? url;
  return withoutScheme
    .split('/')
    .slice(1)
    .some(seg => /^v\d/.test(seg));
};

const normalizeBaseUrl = (url: string): string => {
  const trimmed = url.trim();
  if (!trimmed) return '';

  const withoutSlashes = trimmed.replace(/\/+$/, '');

  if (withoutSlashes.endsWith('/v1') || hasVersionSegment(withoutSlashes)) {
    return withoutSlashes;
  }

  return `${withoutSlashes}/v1`;
};

const providerPresets: Record<
  ProviderKind,
  Partial<ProviderConfig> & { apiCompatibility?: ProviderConfig['apiCompatibility'] }
> = {
  openai: {
    label: 'OpenAI',
    authMode: 'api-key',
    baseUrl: 'https://api.openai.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  deepseek: {
    label: 'DeepSeek',
    authMode: 'api-key',
    baseUrl: 'https://api.deepseek.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  openrouter: {
    label: 'OpenRouter',
    authMode: 'api-key',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiCompatibility: 'openai-compatible',
  },
  requesty: {
    label: 'Requesty',
    authMode: 'api-key',
    baseUrl: 'https://router.requesty.ai/v1',
    apiCompatibility: 'openai-compatible',
  },
  opper: {
    label: 'Opper',
    authMode: 'api-key',
    baseUrl: 'https://api.opper.ai/v3/compat',
    apiCompatibility: 'openai-compatible',
  },
  atlascloud: {
    label: 'Atlas Cloud',
    authMode: 'api-key',
    baseUrl: 'https://api.atlascloud.ai/v1',
    apiCompatibility: 'openai-compatible',
  },
  'api-route': {
    label: 'API Route',
    authMode: 'api-key',
    baseUrl: 'https://global.api-route.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  cheaperinference: {
    label: 'Cheaper Inference',
    authMode: 'api-key',
    baseUrl: 'https://api.cheaperinference.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  runcrate: {
    label: 'Runcrate',
    authMode: 'api-key',
    baseUrl: 'https://api.runcrate.ai/v1',
    apiCompatibility: 'openai-compatible',
  },
  cloudgpu: {
    label: 'CloudGPU',
    authMode: 'api-key',
    baseUrl: 'https://cloudgpu.app/v1',
    apiCompatibility: 'openai-compatible',
  },
  cheapaimodel: {
    label: 'cheapaimodel',
    authMode: 'api-key',
    baseUrl: 'https://api.cheapaimodel.ai/v1',
    apiCompatibility: 'openai-compatible',
  },
  standardcompute: {
    label: 'Standard Compute',
    authMode: 'api-key',
    baseUrl: 'https://api.stdcmpt.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  uberllm: {
    label: 'MartLLM',
    authMode: 'api-key',
    baseUrl: 'https://api.martllm.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  onomeo: {
    label: 'onomeo',
    authMode: 'api-key',
    baseUrl: 'https://onomeo.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  llmtr: {
    label: 'LLMTR',
    authMode: 'api-key',
    baseUrl: 'https://llmtr.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  morse: {
    label: 'Morse',
    authMode: 'api-key',
    baseUrl: 'https://inference.trymorse.ai/v1',
    apiCompatibility: 'openai-compatible',
  },
  worldrouter: {
    label: 'WorldRouter',
    authMode: 'api-key',
    baseUrl: 'https://inference-api.worldrouter.ai/v1',
    apiCompatibility: 'openai-compatible',
  },
  'impact-relay': {
    label: 'Impact Relay',
    authMode: 'api-key',
    baseUrl: 'https://api.impact-relay.com/v1',
    apiCompatibility: 'openai-compatible',
  },
  anthropic: {
    label: 'Anthropic',
    authMode: 'api-key',
    baseUrl: 'https://api.anthropic.com/v1',
    apiCompatibility: 'anthropic',
  },
  gemini: {
    label: 'Google Gemini',
    authMode: 'api-key',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiCompatibility: 'openai-compatible',
  },
  grok: {
    label: 'Grok',
    authMode: 'api-key',
    baseUrl: 'https://api.x.ai/v1',
    apiCompatibility: 'openai-compatible',
  },
  mistral: {
    label: 'Mistral',
    authMode: 'api-key',
    baseUrl: 'https://api.mistral.ai/v1',
    apiCompatibility: 'openai-compatible',
  },
  'azure-openai': {
    label: 'Azure OpenAI',
    authMode: 'api-key',
    baseUrl: '',
    apiCompatibility: 'openai-compatible',
  },
  ollama: {
    label: 'Ollama',
    authMode: 'none',
    baseUrl: 'http://127.0.0.1:11434',
    apiCompatibility: 'local',
  },
  'lm-studio': {
    label: 'LM Studio',
    authMode: 'none',
    baseUrl: 'http://127.0.0.1:1234/v1',
    apiCompatibility: 'openai-compatible',
  },
  'rapid-mlx': {
    label: 'Rapid-MLX',
    authMode: 'none',
    baseUrl: 'http://127.0.0.1:8000/v1',
    apiCompatibility: 'openai-compatible',
  },
  'custom-openai': {
    label: 'Custom OpenAI-Compatible',
    authMode: 'api-key',
    baseUrl: '',
    apiCompatibility: 'openai-compatible',
  },
  'custom-anthropic': {
    label: 'Custom Anthropic-Compatible',
    authMode: 'api-key',
    baseUrl: '',
    apiCompatibility: 'anthropic',
  },
  'opencode-zen': {
    label: 'OpenCode Zen',
    authMode: 'api-key',
    baseUrl: 'https://opencode.ai/zen/v1',
    apiCompatibility: 'openai-compatible',
  },
  'opencode-go': {
    label: 'OpenCode Go',
    authMode: 'api-key',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    apiCompatibility: 'openai-compatible',
  },
};

const configuredProviders = computed(() =>
  llmSettings.value.providers.filter(provider => provider.enabled),
);

// Monochrome brand marks per provider kind; generic glyphs for the long tail.
const PROVIDER_ICONS: Record<string, string> = {
  openai: 'i-simple-icons-openai',
  deepseek: 'i-simple-icons-deepseek',
  openrouter: 'i-simple-icons-openrouter',
  requesty: 'i-lucide-box',
  opper: 'i-lucide-box',
  atlascloud: 'i-lucide-box',
  'api-route': 'i-lucide-box',
  cheaperinference: 'i-lucide-box',
  runcrate: 'i-lucide-box',
  cloudgpu: 'i-lucide-box',
  cheapaimodel: 'i-lucide-box',
  standardcompute: 'i-lucide-box',
  uberllm: 'i-lucide-box',
  onomeo: 'i-lucide-box',
  llmtr: 'i-lucide-box',
  morse: 'i-lucide-box',
  worldrouter: 'i-lucide-box',
  'impact-relay': 'i-lucide-box',
  anthropic: 'i-simple-icons-anthropic',
  gemini: 'i-simple-icons-googlegemini',
  grok: 'i-simple-icons-x',
  mistral: 'i-simple-icons-mistralai',
  'azure-openai': 'i-simple-icons-microsoftazure',
  ollama: 'i-simple-icons-ollama',
  'lm-studio': 'i-lucide-cpu',
  'rapid-mlx': 'i-lucide-cpu',
  'custom-openai': 'i-lucide-plug',
  'custom-anthropic': 'i-lucide-plug',
  'opencode-zen': 'i-lucide-box',
  'opencode-go': 'i-lucide-box',
};

const providerIcon = (kind: ProviderKind): string => PROVIDER_ICONS[kind] ?? 'i-lucide-plug';

const hasExistingApiKey = computed(() => draftProvider.value?.apiKey === API_KEY_SENTINEL);

const API_KEY_MASK = '••••••••••••';

// Sentinel state (existing saved key, not yet replaced):
//   - eye closed → show mask dots (type=password, readonly)
//   - eye open   → show real stored key (type=text, readonly)
// Once the user clicks the field, sentinel is cleared and they type a fresh value.
const apiKeyDisplayValue = computed<string>({
  get: () => {
    if (!hasExistingApiKey.value) return draftProvider.value?.apiKey ?? '';
    if (showApiKey.value) {
      return llmSettings.value.providers.find(p => p.id === draftProvider.value?.id)?.apiKey ?? '';
    }
    return API_KEY_MASK;
  },
  set: (val: string) => {
    // Ignore writes of the mask constant (readonly state emitting its own value back)
    if (val === API_KEY_MASK) return;
    if (draftProvider.value) draftProvider.value.apiKey = val;
  },
});

const beginReplaceApiKey = () => {
  if (hasExistingApiKey.value && draftProvider.value) {
    draftProvider.value.apiKey = '';
    showApiKey.value = false;
  }
};

const isCustomProviderKind = (kind: ProviderKind) => kind.startsWith('custom-');

const availableProviderOptions = computed(() =>
  llmSettings.value.providers
    .filter(provider => !provider.enabled)
    .map(provider => ({ value: provider.kind, label: provider.label }))
    .sort((a, b) => Number(isCustomProviderKind(a.value)) - Number(isCustomProviderKind(b.value))),
);

const selectedProviderKindLabel = computed(
  () =>
    availableProviderOptions.value.find(option => option.value === draftProviderKind.value)
      ?.label ?? '',
);

const providerDialogTitle = computed(() =>
  providerDialogMode.value === 'create'
    ? 'Add provider'
    : `Edit ${draftProvider.value?.label ?? 'provider'}`,
);

const providerDialogDescription = computed(() =>
  providerDialogMode.value === 'create'
    ? 'Choose a provider type, then configure the shared credentials and network options once for both AI Assistant and Data Studio.'
    : 'Update the shared provider credentials, auth method, and network settings used across DocKit.',
);

const resetDraftProviderErrors = () => {
  draftProviderErrors.apiKey = undefined;
  draftProviderErrors.baseUrl = undefined;
  draftProviderErrors.proxy = undefined;
};

const normalizeProviderDraft = (provider: ProviderConfig): ProviderConfig => ({
  ...cloneDeep(provider),
  apiKey: provider.apiKey ? API_KEY_SENTINEL : '',
  baseUrl: provider.baseUrl ?? '',
  proxyMode: provider.proxyMode ?? 'none',
  proxy: provider.proxy ?? '',
  enabled: true,
});

const createDraftProvider = (kind: ProviderKind) => {
  const preset = providerPresets[kind];
  return normalizeProviderDraft({
    id: kind,
    kind,
    apiCompatibility: preset.apiCompatibility ?? 'openai-compatible',
    label: preset.label ?? kind,
    authMode: preset.authMode ?? 'api-key',
    apiKey: '',
    baseUrl: preset.baseUrl ?? '',
    proxyMode: 'none',
    proxy: '',
    headers: {},
    enabled: true,
    connected: false,
    discoveredModels: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
};

const validateDraftProvider = () => {
  resetDraftProviderErrors();
  if (!draftProvider.value) return false;

  const apiKeyValue = draftProvider.value.apiKey?.trim();
  const apiKeyUnchanged = apiKeyValue === API_KEY_SENTINEL;

  if (showApiKeyField(draftProvider.value) && !apiKeyUnchanged && !apiKeyValue) {
    draftProviderErrors.apiKey = 'API key is required for this provider.';
  }

  if (showBaseUrlField(draftProvider.value) && !draftProvider.value.baseUrl?.trim()) {
    draftProviderErrors.baseUrl = 'Base URL is required for this provider.';
  }

  if (draftProvider.value.baseUrl?.trim()) {
    try {
      new URL(draftProvider.value.baseUrl);
    } catch {
      draftProviderErrors.baseUrl = 'Enter a valid URL.';
    }
  }

  if (draftProvider.value.proxy?.trim()) {
    try {
      new URL(draftProvider.value.proxy);
    } catch {
      draftProviderErrors.proxy = 'Enter a valid proxy URL.';
    }
  }

  return !draftProviderErrors.apiKey && !draftProviderErrors.baseUrl && !draftProviderErrors.proxy;
};

const showApiKeyField = (provider: ProviderConfig) =>
  provider.kind !== 'ollama' && provider.kind !== 'lm-studio' && provider.kind !== 'rapid-mlx';

const showBaseUrlField = (provider: ProviderConfig) =>
  provider.kind === 'ollama' ||
  provider.kind === 'lm-studio' ||
  provider.kind === 'rapid-mlx' ||
  provider.kind === 'custom-openai' ||
  provider.kind === 'custom-anthropic';

const showContextWindowField = (provider: ProviderConfig) => provider.apiCompatibility === 'local';

const updateDraftProviderKind = (value: string | number) => {
  draftProviderKind.value = value as ProviderKind;
  draftProvider.value = createDraftProvider(draftProviderKind.value);
  providerAuthTab.value = 'api-key';
  dialogTestState.value = 'idle';
  dialogTestError.value = null;
  resetDraftProviderErrors();
};

const openCreateProviderDialog = () => {
  providerDialogMode.value = 'create';
  editingProviderId.value = null;
  draftProviderKind.value = availableProviderOptions.value[0]?.value ?? null;
  draftProvider.value = draftProviderKind.value
    ? createDraftProvider(draftProviderKind.value)
    : null;
  providerAuthTab.value = 'api-key';
  resetDraftProviderErrors();
  providerDialogOpen.value = true;
};

const openEditProviderDialog = (providerId: string) => {
  const provider = llmSettings.value.providers.find(item => item.id === providerId);
  if (!provider) return;

  providerDialogMode.value = 'edit';
  editingProviderId.value = providerId;
  draftProviderKind.value = provider.kind;
  draftProvider.value = normalizeProviderDraft(provider);
  providerAuthTab.value = 'api-key';
  resetDraftProviderErrors();
  providerDialogOpen.value = true;
};

const providerSaving = ref(false);
const providerBusy = computed(() => providerSaving.value || dialogTestState.value === 'testing');
const testDraftProvider = async () => {
  if (!draftProvider.value || providerBusy.value) return;
  dialogTestState.value = 'testing';
  dialogTestError.value = null;
  const draft = draftProvider.value;
  const draftApiKey = draft.apiKey?.trim();
  const originalProvider = llmSettings.value.providers.find(p => p.id === draft.id);
  const resolvedApiKey =
    draftApiKey === API_KEY_SENTINEL
      ? (originalProvider?.apiKey?.trim() ?? '')
      : (draftApiKey ?? '');

  try {
    const result = await chatBotApi.validateConfig({
      provider: llmConnectionCheckProvider(draft),
      apiKey: resolvedApiKey,
      model: '',
      httpProxy: draft.proxy?.trim() || undefined,
      proxyMode: draft.proxyMode,
      baseUrl: draft.baseUrl?.trim() || undefined,
    });
    dialogTestState.value = result.valid ? 'success' : 'failed';
    dialogTestError.value = result.error ?? null;
  } catch {
    dialogTestState.value = 'failed';
    dialogTestError.value = lang.t('setting.ai.providers.testFailed');
  }
};

const closeProviderDialog = () => {
  providerDialogOpen.value = false;
  editingProviderId.value = null;
  draftProviderKind.value = null;
  draftProvider.value = null;
  providerAuthTab.value = 'api-key';
  dialogTestState.value = 'idle';
  dialogTestError.value = null;
  showApiKey.value = false;
  resetDraftProviderErrors();
};

const handleProviderDialogOpenChange = (openValue: boolean) => {
  if (providerBusy.value) return;
  if (!openValue) {
    closeProviderDialog();
    return;
  }
  providerDialogOpen.value = true;
};

const saveDraftProvider = async () => {
  if (providerBusy.value || !draftProvider.value || !validateDraftProvider()) {
    return;
  }

  // Sentinel means user didn't change the key — keep existing value
  const draftApiKey = draftProvider.value.apiKey?.trim();
  const originalProvider = llmSettings.value.providers.find(p => p.id === draftProvider.value!.id);
  const resolvedApiKey =
    draftApiKey === API_KEY_SENTINEL ? (originalProvider?.apiKey ?? '') : (draftApiKey ?? '');

  providerSaving.value = true;
  try {
    await appStore.updateProviderConfig(draftProvider.value.id, {
      label: draftProvider.value.label.trim() || providerPresets[draftProvider.value.kind].label,
      authMode: draftProvider.value.authMode,
      apiKey: resolvedApiKey,
      baseUrl: normalizeBaseUrl(draftProvider.value.baseUrl ?? ''),
      proxy: draftProvider.value.proxy?.trim() ?? '',
      proxyMode: draftProvider.value.proxyMode ?? 'none',
      contextWindowOverride: draftProvider.value.contextWindowOverride,
      enabled: true,
      connected:
        draftProvider.value.kind === 'ollama' ||
        draftProvider.value.kind === 'lm-studio' ||
        draftProvider.value.kind === 'rapid-mlx'
          ? draftProvider.value.connected
          : false,
    });

    closeProviderDialog();
    message.success(lang.t('setting.ai.providers.message.saved'));
  } catch {
    message.error(lang.t('dialogOps.actionFailed'));
  } finally {
    providerSaving.value = false;
  }
};

const removeProvider = (providerId: string) => {
  dialog.warning({
    title: lang.t('dialogOps.warning'),
    content: lang.t('setting.ai.providers.removeProviderNotice'),
    positiveText: lang.t('dialogOps.delete'),
    negativeText: lang.t('dialogOps.cancel'),
    onPositiveClick: async () => {
      await appStore.resetProviderConfig(providerId);
      message.success(lang.t('setting.ai.providers.message.removed'));
    },
  });
};

const syncProviderModels = async (providerId: string) => {
  providerSyncState[providerId] = 'loading';
  try {
    const models = await appStore.syncProviderModels(providerId);
    message.success(
      models.length > 0
        ? lang.t('setting.ai.providers.message.catalogRefreshed')
        : lang.t('setting.ai.providers.message.noModelsFound'),
    );
  } catch (err) {
    message.error((err as Error).message, { closable: true, keepAliveOnHover: true });
  } finally {
    providerSyncState[providerId] = 'idle';
  }
};

const testProvider = async (providerId: string) => {
  providerActionState[providerId] = 'testing';
  try {
    const result = await appStore.testProvider(providerId);
    if (result.valid) {
      message.success(lang.t('setting.ai.providers.message.connectionSuccess'));
      return;
    }
    message.error(result.error || lang.t('setting.ai.providers.message.connectionFailed'), {
      closable: true,
      keepAliveOnHover: true,
    });
  } finally {
    providerActionState[providerId] = 'idle';
  }
};

const providerAuthLabel = (provider: ProviderConfig) => {
  switch (provider.authMode) {
    case 'none':
      return lang.t('setting.ai.providers.label.localEndpoint');
    default:
      return lang.t('setting.ai.providers.label.apiKey');
  }
};

const providerEndpointSummary = (provider: ProviderConfig) => {
  if (provider.kind === 'ollama') {
    return provider.baseUrl || 'http://127.0.0.1:11434';
  }
  if (provider.kind === 'lm-studio') {
    return provider.baseUrl || 'http://127.0.0.1:1234/v1';
  }
  if (provider.kind === 'rapid-mlx') {
    return provider.baseUrl || 'http://127.0.0.1:8000/v1';
  }
  if (provider.kind === 'custom-openai') {
    return provider.baseUrl || lang.t('setting.ai.providers.label.customEndpoint');
  }
  return provider.proxy?.trim()
    ? lang.t('setting.ai.providers.label.proxyPrefix', { proxy: provider.proxy })
    : lang.t('setting.ai.providers.label.managedEndpoint');
};

const providerStatusMessage = (provider: ProviderConfig) => {
  if (provider.connected) {
    return lang.t('setting.ai.providers.label.ready');
  }
  if (provider.discoveredModels.length > 0) {
    return lang.t('setting.ai.providers.label.modelsAvailable');
  }
  return lang.t('setting.ai.providers.label.refreshModels');
};

const providerSyncLabel = (provider: ProviderConfig) => {
  if (provider.discoveredModels.length === 0) {
    return lang.t('setting.ai.providers.label.noModelsSynced');
  }
  return lang.t('setting.ai.providers.label.modelsCount', { n: provider.discoveredModels.length });
};

const providerBaseUrlPlaceholder = (kind: ProviderKind) => {
  switch (kind) {
    case 'ollama':
      return 'http://127.0.0.1:11434';
    case 'lm-studio':
      return 'http://127.0.0.1:1234/v1';
    case 'rapid-mlx':
      return 'http://127.0.0.1:8000/v1';
    case 'custom-openai':
      return 'https://your-endpoint.example/v1';
    case 'custom-anthropic':
      return 'https://your-endpoint.example';
    default:
      return 'https://api.example.com/v1';
  }
};
</script>

<style scoped>
.textarea-input {
  display: flex;
  min-height: 120px;
  width: 100%;
  border-radius: 0.375rem;
  border: 1px solid hsl(var(--input));
  background-color: hsl(var(--background));
  padding: 0.5rem 0.75rem;
  font-size: var(--font-size-form);
  line-height: 1.25rem;
  resize: vertical;
}
.textarea-input:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px hsl(var(--ring));
}
.textarea-input::placeholder {
  color: hsl(var(--muted-foreground));
}

.provider-settings {
  container-type: inline-size;
  overflow-wrap: anywhere;
}
@container (max-width:680px) {
  .provider-row {
    flex-direction: column;
    align-items: stretch;
    padding: 12px;
    gap: 12px;
  }
  .provider-row button {
    min-width: 0;
    min-height: 36px;
    height: auto;
    white-space: normal;
  }
}
:global(.touch-app .provider-settings .provider-row button) {
  min-height: 44px;
}
</style>
