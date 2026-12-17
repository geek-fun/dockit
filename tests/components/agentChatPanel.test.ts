// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import ChatPanel from '@/components/chat-panel.vue';

vi.mock('@/store', () => ({
  useAppStore: () =>
    reactive({
      llmSettings: ref({ providers: [], models: { sidebarAssistant: {}, dataStudio: {} } }),
    }),
}));
vi.mock('@/store/dataStudioStore', () => ({
  useDataStudioStore: () => ({ sessions: [{ id: 'chat', outputTruncated: true }] }),
}));
vi.mock('@/composables', () => ({ useMessageService: () => ({}) }));
vi.mock('vue-router', () => ({ useRouter: () => ({}) }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ai-permissions', () => ({ ToolPermissionReview: {} }));
vi.mock('@/components/agent-message-bubble.vue', () => ({ default: {} }));
vi.mock('@/components/context-indicator.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/model-picker.vue', () => ({ default: { render: () => null } }));
vi.mock('@/views/data-studio/components/tool-confirmation-card.vue', () => ({ default: {} }));

describe('agent composer', () => {
  it.each(['sidebarAssistant', 'dataStudio'] as const)(
    'can stop a %s run with an empty composer',
    async feature => {
      const root = document.createElement('div');
      document.body.appendChild(root);
      const loading = ref(true);
      const stop = vi.fn();
      const send = vi.fn();
      const app = createApp(() =>
        h(ChatPanel, {
          feature,
          sessionId: 'chat',
          messages: [],
          isLoading: loading.value,
          onStopLoop: stop,
          onSend: send,
        }),
      );
      vi.stubGlobal(
        'ResizeObserver',
        vi.fn(function () {
          return { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
        }),
      );
      try {
        app.mount(root);
        await nextTick();
        const control = root.querySelector<HTMLButtonElement>('button.send-button')!;
        expect(control.disabled).toBe(false);
        expect(control.getAttribute('aria-label')).toBe('dataStudio.agent.stop');
        control.focus();
        expect(document.activeElement).toBe(control);
        control.click();
        expect(stop).toHaveBeenCalledTimes(1);
        expect(send).not.toHaveBeenCalled();
        loading.value = false;
        await nextTick();
        expect(control.disabled).toBe(true);
        expect(root.textContent).toContain('dataStudio.contextIndicator.outputTruncated');
      } finally {
        app.unmount();
        vi.unstubAllGlobals();
        root.remove();
      }
    },
  );
});
