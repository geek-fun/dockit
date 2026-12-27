<template>
  <Dialog
    :open="showModal"
    @update:open="
      value => {
        if (!value && !createLoading) closeModal();
      }
    "
  >
    <DialogContent
      surface="page"
      :guard-changes="!isSuccess"
      :busy="createLoading"
      class="sm:max-w-[800px]"
    >
      <DialogHeader>
        <DialogTitle>{{ $t('manage.index.newTemplateForm.title') }}</DialogTitle>
      </DialogHeader>

      <div v-if="isSuccess" class="text-center py-4">
        <div class="text-green-500 text-4xl mb-2">✓</div>
        <p class="text-sm font-medium">{{ lang.t('dialogOps.createSuccess') }}</p>
      </div>

      <Alert v-else-if="isError" variant="destructive" class="mb-3">
        <AlertDescription class="flex items-center justify-between">
          <span>{{ message }}</span>
          <button class="ml-2 text-sm hover:opacity-70 cursor-pointer" @click="reset()">
            <X class="w-4 h-4" />
          </button>
        </AlertDescription>
      </Alert>

      <Form
        v-if="!isSuccess"
        :id="formId"
        :inert="createLoading"
        class="mt-4"
        @submit.prevent="submitCreate"
      >
        <div class="form-grid">
          <!-- Row 1: Template Name -->
          <div class="form-row-full">
            <FormItem :label="$t('manage.index.newTemplateForm.templateName')" required>
              <Input
                v-model="formData.name"
                autocapitalize="off"
                autocomplete="off"
                :spellcheck="false"
                autocorrect="off"
                :placeholder="$t('manage.index.newTemplateForm.templateName')"
              />
              <p v-if="errors.name" class="text-sm text-destructive mt-1">
                {{ errors.name }}
              </p>
            </FormItem>
          </div>

          <!-- Row 2: Type | master_timeout | Fail if exists (each 1/3) -->
          <div class="form-row-third">
            <div v-if="supportsComponentTemplates" class="form-col-third">
              <FormItem :label="$t('manage.index.newTemplateForm.type')">
                <Select v-model="templateType">
                  <SelectTrigger>
                    <SelectValue :placeholder="$t('manage.index.newTemplateForm.selectType')" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem :value="TemplateType.INDEX_TEMPLATE">
                      {{ $t('manage.index.newTemplateForm.indexTemplate') }}
                    </SelectItem>
                    <SelectItem :value="TemplateType.COMPONENT_TEMPLATE">
                      {{ $t('manage.index.newTemplateForm.componentTemplate') }}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </FormItem>
            </div>
            <div class="form-col-third">
              <FormItem :label="precedenceLabel">
                <InputNumber v-model="formData.precedence" class="flex-1" />
                <p class="text-xs text-muted-foreground mt-1">
                  {{
                    $t('manage.index.newTemplateForm.precedenceDesc', { field: precedenceLabel })
                  }}
                </p>
              </FormItem>
            </div>
            <div class="form-col-third">
              <FormItem :label="$t('manage.index.newTemplateForm.masterTimeout')">
                <div class="flex items-center gap-2">
                  <InputNumber v-model="formData.master_timeout" class="flex-1" />
                </div>
              </FormItem>
            </div>
            <div class="form-col-third">
              <FormItem :label="$t('manage.index.newTemplateForm.failIfExists')">
                <Switch v-model:checked="formData.create" />
                <p class="text-xs text-muted-foreground mt-1">
                  {{ $t('manage.index.newTemplateForm.failIfExistsDesc') }}
                </p>
              </FormItem>
            </div>
          </div>

          <!-- Row 3: Body -->
          <div class="form-row-full">
            <FormItem :label="$t('manage.index.newTemplateForm.body')" required>
              <textarea
                v-model="formData.body"
                class="textarea-input"
                :placeholder="$t('manage.index.newTemplateForm.bodyPlaceholder')"
              />
              <p v-if="errors.body" class="text-sm text-destructive mt-1">
                {{ errors.body }}
              </p>
            </FormItem>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            data-task-cancel
            variant="outline"
            :disabled="createLoading"
            @click="closeModal"
          >
            {{ isSuccess ? $t('dialogOps.close') : $t('dialogOps.cancel') }}
          </Button>
          <TaskAction>
            <Button
              v-if="isError"
              type="button"
              variant="destructive"
              :disabled="createLoading"
              @click="handleRetry"
            >
              <Loader2 v-if="createLoading" class="mr-2 h-4 w-4 animate-spin" />
              {{ $t('dialogOps.retry') }}
            </Button>
            <Button v-else-if="isIdle" type="submit" :form="formId" :disabled="createLoading">
              <Loader2 v-if="createLoading" class="mr-2 h-4 w-4 animate-spin" />
              {{ $t('dialogOps.create') }}
            </Button>
          </TaskAction>
        </DialogFooter>
      </Form>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { useId } from 'vue';
import {
  useDialogService,
  useDialogResult,
  useMessageService,
  formatApiError,
} from '@/composables';
import { storeToRefs } from 'pinia';
import { Loader2, X } from '@lucide/vue';
import { jsonify, withLoadingDelay } from '../../../common';
import { useClusterManageStore } from '../../../store';
import { useLang } from '../../../lang';
import { TemplateApiMode, TemplateType } from '../../../datasources';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  TaskAction,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { InputNumber } from '@/components/ui/input-number';
import { Form, FormItem } from '@/components/ui/form';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const clusterManageStore = useClusterManageStore();
const { createTemplate, refreshStates } = clusterManageStore;
const { templateApiMode, templates } = storeToRefs(clusterManageStore);

const formId = useId();
const notice = useMessageService();
const lang = useLang();
const dialog = useDialogService();

const { message, isIdle, isSuccess, isError, succeed, fail, reset } = useDialogResult();

const showModal = ref(false);
const createLoading = ref(false);

const templateType = ref(TemplateType.INDEX_TEMPLATE);

const defaultFormData = {
  name: '',
  create: undefined as boolean | undefined,
  precedence: null as number | null,
  master_timeout: null as number | null,
  body: '',
};

type TemplateFormData = {
  name: string;
  create?: boolean;
  precedence: number | null;
  master_timeout: number | null;
  body: string;
};

const formData = ref<TemplateFormData>({ ...defaultFormData });

const errors = ref<{ name?: string; body?: string }>({});

const supportsComponentTemplates = computed(() => {
  return templateApiMode.value === TemplateApiMode.COMPOSABLE;
});

const precedenceLabel = computed(() => {
  return templateApiMode.value === TemplateApiMode.LEGACY
    ? lang.t('manage.index.newTemplateForm.orderLabel')
    : lang.t('manage.index.newTemplateForm.priorityLabel');
});

watch(
  supportsComponentTemplates,
  supports => {
    if (!supports) {
      templateType.value = TemplateType.INDEX_TEMPLATE;
    }
  },
  { immediate: true },
);

watch(
  formData,
  () => {
    errors.value = validateForm(formData.value);
  },
  { deep: true },
);

const isValidJson = (value: string): boolean => {
  if (!value) return false;
  try {
    jsonify.parse(value);
    return true;
  } catch {
    return false;
  }
};

const validateForm = (data: TemplateFormData): { name?: string; body?: string } => {
  const result: { name?: string; body?: string } = {};

  if (!data.name?.trim()) {
    result.name = lang.t('manage.index.newTemplateForm.templateRequired');
  }

  if (!data.body?.trim()) {
    result.body = lang.t('manage.index.newTemplateForm.bodyJsonRequired');
  } else if (!isValidJson(data.body)) {
    result.body = lang.t('manage.index.newTemplateForm.bodyJsonRequired');
  }

  return result;
};

const getTemplatePrecedence = (bodyJson: Record<string, unknown>): number => {
  const precedenceField =
    templateApiMode.value === TemplateApiMode.LEGACY ? bodyJson.order : bodyJson.priority;
  return (precedenceField as number | undefined) ?? 0;
};

const getPatternPrefix = (pattern: string): string => {
  const wildcardIndex = pattern.indexOf('*');
  return wildcardIndex > 0 ? pattern.slice(0, wildcardIndex) : pattern;
};

const patternsOverlap = (patterns1: string[], patterns2: string[]): boolean => {
  for (const p1 of patterns1) {
    const prefix1 = getPatternPrefix(p1);
    for (const p2 of patterns2) {
      const prefix2 = getPatternPrefix(p2);
      if (prefix1 && prefix2 && (prefix1.startsWith(prefix2) || prefix2.startsWith(prefix1))) {
        return true;
      }
    }
  }
  return false;
};

const checkTemplateConflict = (
  bodyJson: Record<string, unknown>,
): { hasConflict: boolean; conflicts: string[] } => {
  if (templateType.value !== TemplateType.INDEX_TEMPLATE) {
    return { hasConflict: false, conflicts: [] };
  }

  const newIndexPatterns = (bodyJson.index_patterns as string[] | undefined) || [];
  const newPriority = getTemplatePrecedence(bodyJson);

  if (newIndexPatterns.length === 0) {
    return { hasConflict: false, conflicts: [] };
  }

  const conflicts: string[] = [];

  for (const template of templates.value) {
    if (template.type !== TemplateType.INDEX_TEMPLATE) continue;

    if (template.name === formData.value.name) continue;

    const existingPatterns = template.index_patterns || [];
    const existingPriority = template.precedence ?? 0;

    if (existingPatterns.length > 0 && existingPriority === newPriority) {
      if (patternsOverlap(newIndexPatterns, existingPatterns)) {
        conflicts.push(
          `${template.name} (patterns: ${existingPatterns.join(', ')}, ${precedenceLabel.value}: ${existingPriority})`,
        );
      }
    }
  }

  return { hasConflict: conflicts.length > 0, conflicts };
};

const toggleModal = () => {
  if (showModal.value) {
    closeModal();
  } else {
    reset();
    showModal.value = true;
  }
};

let closeTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(closeTimer));
const closeModal = () => {
  clearTimeout(closeTimer);
  showModal.value = false;
  templateType.value = TemplateType.INDEX_TEMPLATE;
  formData.value = { ...defaultFormData };
  errors.value = {};
  reset();
};

const buildTemplateBody = () => {
  const parsedBody = jsonify.parse(formData.value.body) as Record<string, unknown>;
  const precedenceKey = templateApiMode.value === TemplateApiMode.LEGACY ? 'order' : 'priority';
  const incompatibleKey = templateApiMode.value === TemplateApiMode.LEGACY ? 'priority' : 'order';

  const { [incompatibleKey]: _, ...bodyWithoutIncompatible } = parsedBody;

  return jsonify.stringify({
    ...bodyWithoutIncompatible,
    ...(formData.value.precedence !== null ? { [precedenceKey]: formData.value.precedence } : {}),
  });
};

const submitCreate = async (event: Event) => {
  event.preventDefault();
  if (createLoading.value || isSuccess.value) return;

  const currentErrors = validateForm(formData.value);
  errors.value = currentErrors;

  if (Object.keys(currentErrors).length > 0) {
    return;
  }

  const bodyJson = jsonify.parse(buildTemplateBody()) as Record<string, unknown>;
  const { hasConflict, conflicts } = checkTemplateConflict(bodyJson);

  if (hasConflict) {
    dialog.warning({
      title: lang.t('manage.index.newTemplateForm.conflictWarning'),
      content: lang.t('manage.index.newTemplateForm.conflictDesc') + '\n\n' + conflicts.join('\n'),
      positiveText: lang.t('dialogOps.confirm'),
      negativeText: lang.t('dialogOps.cancel'),
      onPositiveClick: async () => {
        await doCreateTemplate();
      },
    });
  } else {
    await doCreateTemplate();
  }
};

const handleRetry = () => {
  reset();
  void submitCreate(new MouseEvent('click'));
};

const doCreateTemplate = async () => {
  if (!showModal.value || createLoading.value || isSuccess.value) return;
  createLoading.value = true;
  reset();
  try {
    await withLoadingDelay(
      createTemplate({
        name: formData.value.name,
        create: formData.value.create,
        master_timeout: formData.value.master_timeout,
        type: supportsComponentTemplates.value ? templateType.value : TemplateType.INDEX_TEMPLATE,
        body: buildTemplateBody(),
      }),
    );
    succeed();
    await refreshStates().catch(error => notice.warning(formatApiError(error)));
    closeTimer = setTimeout(closeModal, 1500);
  } catch (err) {
    fail(formatApiError(err));
  } finally {
    createLoading.value = false;
  }
};

defineExpose({ toggleModal });
</script>

<style scoped>
.form-grid {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.form-row-full {
  width: 100%;
}

.form-row-third {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
}

[data-mobile-surface='page'] .form-row-third {
  grid-template-columns: minmax(0, 1fr);
}
.form-col-third {
  min-width: 0;
}

.textarea-input {
  display: flex;
  min-height: 200px;
  max-height: 300px;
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

.textarea-input:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.textarea-input::placeholder {
  color: hsl(var(--muted-foreground));
}
</style>
