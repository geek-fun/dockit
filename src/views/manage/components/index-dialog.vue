<template>
  <Dialog
    :open="showIndexModal"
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
        <DialogTitle>{{ $t('manage.index.newIndexForm.title') }}</DialogTitle>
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

      <Form v-if="!isSuccess" :id="formId" :inert="createLoading" @submit.prevent="submitCreate">
        <div class="modal-content">
          <Grid :cols="8" :x-gap="10" :y-gap="10">
            <GridItem :span="8">
              <FormItem
                :label="$t('manage.index.newIndexForm.indexName')"
                required
                :error="getError('indexName', errors.indexName)"
              >
                <Input
                  v-model="formData.indexName"
                  autocapitalize="off"
                  autocomplete="off"
                  :spellcheck="false"
                  autocorrect="off"
                  :placeholder="$t('manage.index.newIndexForm.indexName')"
                  @blur="handleBlur('indexName')"
                />
              </FormItem>
            </GridItem>

            <GridItem :span="compactTouch ? 8 : 4">
              <FormItem :label="$t('manage.index.newIndexForm.shards')">
                <InputNumber
                  v-model="formData.shards"
                  :placeholder="$t('manage.index.newIndexForm.shards')"
                />
              </FormItem>
            </GridItem>

            <GridItem :span="compactTouch ? 8 : 4">
              <FormItem :label="$t('manage.index.newIndexForm.replicas')">
                <InputNumber
                  v-model="formData.replicas"
                  :placeholder="$t('manage.index.newIndexForm.replicas')"
                />
              </FormItem>
            </GridItem>
          </Grid>
          <Collapse class="mt-4">
            <CollapseItem :title="$t('manage.index.newIndexForm.advanced')" name="Advanced">
              <Grid :cols="8" :x-gap="10" :y-gap="10">
                <GridItem :span="compactTouch ? 8 : 4">
                  <FormItem :label="$t('manage.index.newIndexForm.masterTimeout')">
                    <div class="flex items-center gap-2">
                      <InputNumber
                        v-model="formData.master_timeout"
                        class="flex-1"
                        placeholder="30"
                      />
                      <span class="text-sm text-muted-foreground">s</span>
                    </div>
                    <p class="text-xs text-muted-foreground mt-1">
                      {{ $t('manage.index.newIndexForm.masterTimeoutDesc') }}
                    </p>
                  </FormItem>
                </GridItem>
                <GridItem :span="compactTouch ? 8 : 4">
                  <FormItem :label="$t('manage.index.newIndexForm.timeout')">
                    <div class="flex items-center gap-2">
                      <InputNumber v-model="formData.timeout" class="flex-1" placeholder="30" />
                      <span class="text-sm text-muted-foreground">s</span>
                    </div>
                    <p class="text-xs text-muted-foreground mt-1">
                      {{ $t('manage.index.newIndexForm.timeoutDesc') }}
                    </p>
                  </FormItem>
                </GridItem>
                <GridItem :span="compactTouch ? 8 : 4">
                  <FormItem :label="$t('manage.index.newIndexForm.waitForActiveShards')">
                    <InputNumber v-model="formData.wait_for_active_shards" placeholder="1" />
                    <p class="text-xs text-muted-foreground mt-1">
                      {{ $t('manage.index.newIndexForm.waitForActiveShardsDesc') }}
                    </p>
                  </FormItem>
                </GridItem>
                <GridItem :span="8">
                  <FormItem
                    :label="$t('manage.index.newIndexForm.body')"
                    :error="getError('body', errors.body)"
                  >
                    <textarea
                      v-model="formData.body"
                      class="textarea-input"
                      :placeholder="$t('manage.index.newIndexForm.bodyPlaceholder')"
                      @blur="handleBlur('body')"
                    />
                  </FormItem>
                </GridItem>
              </Grid>
            </CollapseItem>
          </Collapse>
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
            <Button
              v-else-if="isIdle"
              type="submit"
              :form="formId"
              :disabled="!validationPassed || createLoading"
            >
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
import { compactTouch } from '@/mobile/viewport';
import { useId, ref, computed, watch } from 'vue';
import { useForm } from 'vee-validate';
import { toTypedSchema } from '@vee-validate/zod';
import * as z from 'zod';
import { Loader2, X } from '@lucide/vue';
import { jsonify, withLoadingDelay } from '../../../common';
import { useClusterManageStore } from '../../../store';
import { useLang } from '../../../lang';
import {
  useFormValidation,
  useDialogResult,
  useMessageService,
  formatApiError,
} from '@/composables';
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
import { Grid, GridItem } from '@/components/ui/grid';
import { Collapse, CollapseItem } from '@/components/ui/collapse';

const clusterManageStore = useClusterManageStore();
const { createIndex, refreshStates } = clusterManageStore;

const formId = useId();
const notice = useMessageService();
const lang = useLang();

const showIndexModal = ref(false);
const createLoading = ref(false);
const { message, isIdle, isSuccess, isError, succeed, fail, reset } = useDialogResult();
const { handleBlur, getError, markSubmitted, resetValidation } = useFormValidation();

const defaultFormData = {
  indexName: '',
  shards: null as number | null,
  replicas: null as number | null,
  master_timeout: null as number | null,
  wait_for_active_shards: null as number | null,
  timeout: null as number | null,
  body: null as string | null,
};

const formData = ref<{
  indexName: string;
  shards: number | null;
  replicas: number | null;
  master_timeout: number | null;
  wait_for_active_shards: number | null;
  timeout: number | null;
  body: string | null;
}>({ ...defaultFormData });

const isValidJson = (value: string | null | undefined): boolean => {
  if (!value) return true;
  try {
    jsonify.parse(value);
    return true;
  } catch {
    return false;
  }
};

// Zod validation schema
const formSchema = toTypedSchema(
  z.object({
    indexName: z.string().min(1, lang.t('manage.index.newIndexForm.indexRequired')),
    shards: z.number().nullable().optional(),
    replicas: z.number().nullable().optional(),
    master_timeout: z.number().nullable().optional(),
    wait_for_active_shards: z.number().nullable().optional(),
    timeout: z.number().nullable().optional(),
    body: z
      .string()
      .nullable()
      .optional()
      .refine(val => isValidJson(val), {
        message: lang.t('manage.index.newIndexForm.bodyJsonRequired'),
      }),
  }),
);

const {
  errors,
  validate,
  resetForm: veeResetForm,
  setValues,
} = useForm({
  validationSchema: formSchema,
  initialValues: { ...defaultFormData },
});

// Watch formData changes and sync with vee-validate
watch(
  formData,
  newVal => {
    setValues(newVal);
  },
  { deep: true },
);

const validationPassed = computed(() => {
  return !!formData.value.indexName?.trim() && isValidJson(formData.value.body);
});

const toggleModal = () => {
  if (showIndexModal.value) {
    closeModal();
  } else {
    reset();
    showIndexModal.value = true;
  }
};

let closeTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(closeTimer));
const closeModal = () => {
  clearTimeout(closeTimer);
  showIndexModal.value = false;
  formData.value = { ...defaultFormData };
  veeResetForm({ values: { ...defaultFormData } });
  resetValidation();
  reset();
};

const handleRetry = () => {
  reset();
  submitCreate(new MouseEvent('click'));
};

const submitCreate = async (event: Event) => {
  event.preventDefault();
  if (createLoading.value || isSuccess.value) return;
  markSubmitted();

  const { valid } = await validate();
  if (!valid || createLoading.value || isSuccess.value || !showIndexModal.value) return;

  createLoading.value = true;
  reset();
  try {
    await withLoadingDelay(createIndex(formData.value));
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
.modal-content {
  padding: 1rem 0;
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
