import { watch, type ComputedRef } from 'vue';
import type { WorkspacePanel } from '@/store';

// Keep the scope across editor remounts. Returning to the same target after
// selecting a different one must not accept an earlier in-flight response.
const scopes = new WeakMap<WorkspacePanel, { key: string }>();

export const useQueryScope = (
  panel: WorkspacePanel,
  target: ComputedRef<string>,
  clear: () => void,
) => {
  watch(
    target,
    key => {
      const previous = scopes.get(panel);
      if (previous?.key === key) return;
      scopes.set(panel, { key });
      if (!previous) return;
      panel.running = false;
      panel.queryResult = undefined;
      panel.queryError = undefined;
      clear();
    },
    { immediate: true, flush: 'sync' },
  );

  return () => {
    const origin = scopes.get(panel);
    return () => scopes.get(panel) === origin && origin?.key === target.value;
  };
};
