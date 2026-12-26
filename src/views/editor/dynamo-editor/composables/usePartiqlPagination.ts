import { computed, reactive, watch, type Ref } from 'vue';
import type { PaginationConfig } from '@/components/result';

type PartiqlBatch = { data: readonly unknown[]; nextToken: string | null };
type BatchCursor = { token: string | null; firstPage: number };

const FIRST_BATCH: BatchCursor = { token: null, firstPage: 1 };
type PageState = { pageSize: number; pageInBatch: number; batches: BatchCursor[] };
const pageStates = new WeakMap<PartiqlBatch, PageState>();
const pagesFor = (result: PartiqlBatch) => {
  const saved = pageStates.get(result);
  if (saved) return saved;
  const initial = reactive<PageState>({ pageSize: 25, pageInBatch: 1, batches: [FIRST_BATCH] });
  pageStates.set(result, initial);
  return initial;
};

export const usePartiqlPagination = (
  result: Ref<PartiqlBatch>,
  loading: Ref<boolean>,
  fetchBatch: (token: string | null) => Promise<boolean>,
) => {
  const pages = computed(() => pagesFor(result.value));
  const pagesInBatch = computed(() =>
    Math.max(1, Math.ceil(result.value.data.length / pages.value.pageSize)),
  );
  const page = computed(
    () =>
      pages.value.batches[pages.value.batches.length - 1].firstPage + pages.value.pageInBatch - 1,
  );
  const pagination = computed<PaginationConfig>(() => ({
    mode: 'cursor',
    page: page.value,
    pageSize: pages.value.pageSize,
    rowOffset: (pages.value.pageInBatch - 1) * pages.value.pageSize,
    hasNext: pages.value.pageInBatch < pagesInBatch.value || !!result.value.nextToken,
  }));

  watch(
    [pages, pagesInBatch],
    ([state, count]) => {
      state.pageInBatch = Math.min(state.pageInBatch, count);
    },
    { immediate: true },
  );

  const reset = (): void => {
    pages.value.batches = [FIRST_BATCH];
    pages.value.pageInBatch = 1;
  };

  const navigateBatch = async (
    target: BatchCursor[],
    localPage: 'first' | 'last',
    size = pages.value.pageSize,
  ): Promise<void> => {
    const current = result.value;
    const success = await fetchBatch(target[target.length - 1].token);
    if (!success) return;
    const origin = pagesFor(current);
    origin.batches = target;
    origin.pageSize = size;
    origin.pageInBatch =
      localPage === 'last' ? Math.max(1, Math.ceil(current.data.length / size)) : 1;
  };

  const nextPage = async (): Promise<void> => {
    if (loading.value) return;
    if (pages.value.pageInBatch < pagesInBatch.value) {
      pages.value.pageInBatch += 1;
      return;
    }

    const token = result.value.nextToken;
    if (token)
      await navigateBatch([...pages.value.batches, { token, firstPage: page.value + 1 }], 'first');
  };

  const previousPage = async (): Promise<void> => {
    if (loading.value) return;
    if (pages.value.pageInBatch > 1) {
      pages.value.pageInBatch -= 1;
    } else if (pages.value.batches.length > 1) {
      await navigateBatch(pages.value.batches.slice(0, -1), 'last');
    }
  };

  const firstPage = async (): Promise<void> => {
    if (loading.value) return;
    if (pages.value.batches.length > 1) {
      await navigateBatch([FIRST_BATCH], 'first');
    } else {
      pages.value.pageInBatch = 1;
    }
  };

  const setPageSize = async (size: number): Promise<void> => {
    if (loading.value || size === pages.value.pageSize) return;
    if (pages.value.batches.length > 1) {
      await navigateBatch([FIRST_BATCH], 'first', size);
    } else {
      pages.value.pageSize = size;
      pages.value.pageInBatch = 1;
    }
  };

  return { pagination, nextPage, previousPage, firstPage, setPageSize, reset };
};
