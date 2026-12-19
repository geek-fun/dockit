import { onBeforeUnmount, ref } from 'vue';
import { SearchError, type OperationError } from './search';

type Job = 'test' | 'connect' | 'search' | 'more' | 'document';
export const useOperation = () => {
  const busy = ref<Job | null>(null);
  const error = ref<OperationError | null>(null);
  let current: ReturnType<typeof setTimeout> | undefined;
  const cancel = (show = true) => {
    clearTimeout(current);
    current = undefined;
    error.value = show && busy.value ? 'cancelled' : null;
    busy.value = null;
  };
  const run = async <T>(
    job: Job,
    call: () => Promise<T>,
    apply: (result: T) => void,
  ): Promise<void> => {
    if (busy.value) return;
    busy.value = job;
    error.value = null;
    const timer = setTimeout(() => {
      cancel(false);
      error.value = 'timeout';
    }, 15000);
    current = timer;
    try {
      const result = await call();
      if (current === timer) apply(result);
    } catch (e) {
      if (current === timer) error.value = e instanceof SearchError ? e.reason : 'failed';
    } finally {
      if (current === timer) {
        clearTimeout(timer);
        current = undefined;
        busy.value = null;
      }
    }
  };
  onBeforeUnmount(() => cancel(false));
  return { busy, error, cancel, run };
};
