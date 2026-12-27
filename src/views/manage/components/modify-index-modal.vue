<template>
  <Dialog :open="props.show" @update:open="val => emit('update:show', val)">
    <DialogContent surface="page" guard-changes :busy="loading" class="max-w-[500px]">
      <DialogHeader>
        <DialogTitle>{{ lang.t('manage.dynamo.modifyGsiTitle') }}</DialogTitle>
      </DialogHeader>

      <Form :id="formId" @submit.prevent="handleSubmit">
        <FormItem :label="lang.t('manage.dynamo.indexName')">
          <span class="text-sm">{{ props.indexName }}</span>
        </FormItem>

        <Separator class="my-4" />

        <FormItem
          :label="lang.t('manage.dynamo.rcu')"
          required
          :error="getError('readCapacityUnits', fieldErrors.readCapacityUnits)"
        >
          <InputNumber
            v-model:model-value="formValue.readCapacityUnits"
            :min="1"
            class="w-full"
            @blur="handleBlur('readCapacityUnits')"
          />
        </FormItem>

        <FormItem
          :label="lang.t('manage.dynamo.wcu')"
          required
          :error="getError('writeCapacityUnits', fieldErrors.writeCapacityUnits)"
        >
          <InputNumber
            v-model:model-value="formValue.writeCapacityUnits"
            :min="1"
            class="w-full"
            @blur="handleBlur('writeCapacityUnits')"
          />
        </FormItem>

        <Alert v-if="isError" variant="destructive" class="mt-3">
          <AlertDescription class="flex items-center justify-between">
            <span>{{ message }}</span>
            <button
              class="ml-2 text-sm hover:opacity-70 cursor-pointer"
              aria-label="Dismiss"
              @click="reset()"
            >
              <X class="w-4 h-4" />
            </button>
          </AlertDescription>
        </Alert>

        <DialogFooter class="mt-4">
          <Button
            type="button"
            data-task-cancel
            variant="outline"
            :disabled="loading"
            @click="handleCancel"
          >
            {{ lang.t('dialogOps.cancel') }}
          </Button>
          <TaskAction>
            <Button type="submit" :form="formId" :disabled="loading">
              <Loader2 v-if="loading" class="mr-2 h-4 w-4 animate-spin" />
              {{ lang.t('dialogOps.confirm') }}
            </Button>
          </TaskAction>
        </DialogFooter>
      </Form>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { useId, ref, watch, computed } from 'vue';
import { X, Loader2 } from '@lucide/vue';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  TaskAction,
} from '@/components/ui/dialog';
import { Form, FormItem } from '@/components/ui/form';
import { InputNumber } from '@/components/ui/input-number';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import { MIN_LOADING_TIME } from '../../../common';
import { useLang } from '../../../lang';
import { useFormValidation, useDialogResult } from '@/composables';
import type { DynamoIndex } from '../../../datasources';
import { dynamoApi } from '../../../datasources';
import { useClusterManageStore, DynamoDBConnection, DatabaseType } from '../../../store';
import { storeToRefs } from 'pinia';

const formId = useId();
const lang = useLang();
const clusterManageStore = useClusterManageStore();
const { connection } = storeToRefs(clusterManageStore);
const { handleBlur, getError, markSubmitted, resetValidation } = useFormValidation();

interface Props {
  show: boolean;
  indexName: string;
  tableName: string;
  index: DynamoIndex | null;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'modified'): void;
}>();

const { isError, message, fail, reset } = useDialogResult();
const loading = ref(false);

const formValue = ref({
  readCapacityUnits: 5,
  writeCapacityUnits: 5,
});

const fieldErrors = computed(() => ({
  readCapacityUnits:
    !formValue.value.readCapacityUnits || formValue.value.readCapacityUnits < 1
      ? lang.t('manage.dynamo.rcuRequired')
      : undefined,
  writeCapacityUnits:
    !formValue.value.writeCapacityUnits || formValue.value.writeCapacityUnits < 1
      ? lang.t('manage.dynamo.wcuRequired')
      : undefined,
}));

const validate = (): boolean => {
  return !fieldErrors.value.readCapacityUnits && !fieldErrors.value.writeCapacityUnits;
};

// Reset form when modal opens
watch(
  () => props.show,
  newVal => {
    if (newVal && props.index) {
      formValue.value = {
        readCapacityUnits: props.index.provisionedThroughput?.readCapacityUnits || 5,
        writeCapacityUnits: props.index.provisionedThroughput?.writeCapacityUnits || 5,
      };
      reset();
      resetValidation();
      loading.value = false;
    }
  },
);

const handleCancel = () => {
  emit('update:show', false);
};

const handleSubmit = async () => {
  if (loading.value) return;
  markSubmitted();
  if (!validate()) {
    return;
  }

  if (!props.indexName || !connection.value || connection.value.type !== DatabaseType.DYNAMODB)
    return;

  const startTime = Date.now();

  try {
    loading.value = true;

    // Call backend API to update GSI throughput
    await dynamoApi.updateGlobalSecondaryIndex(
      connection.value as DynamoDBConnection,
      props.tableName,
      {
        indexName: props.indexName,
        readCapacityUnits: formValue.value.readCapacityUnits,
        writeCapacityUnits: formValue.value.writeCapacityUnits,
      },
    );

    // Ensure minimum loading time
    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) {
      await new Promise(resolve => setTimeout(resolve, remainingTime));
    }

    emit('update:show', false);
    emit('modified');
  } catch (error: unknown) {
    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) {
      await new Promise(resolve => setTimeout(resolve, remainingTime));
    }

    const err = error as { details?: string; status?: number; message?: string };
    fail(
      err?.details
        ? `status: ${err?.status ?? 'unknown'}, details: ${err.details}`
        : err?.message || String(error),
    );
  } finally {
    loading.value = false;
  }
};
</script>
