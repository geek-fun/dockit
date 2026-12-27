import { type ComputedRef, type InjectionKey, computed, shallowRef, watch } from 'vue';
import { cloneDeep, isEqual } from 'lodash';
import { isMobile } from '@/mobile/platform';

export const taskHeader: InjectionKey<ComputedRef<string | undefined>> = Symbol('task-header');

// Keep the comparison local to the mounted task. Closing it releases the snapshot.
export const useTaskDraft = (open: () => boolean, read: () => unknown) => {
  const initial = shallowRef<unknown>();
  watch(
    open,
    visible => {
      initial.value = isMobile && visible ? cloneDeep(read()) : undefined;
    },
    { flush: 'post', immediate: true },
  );
  return computed(() => initial.value !== undefined && !isEqual(initial.value, read()));
};
