// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import ChatPanel from '@/components/chat-panel.vue';

vi.mock('@/store', () => ({
  useAppStore: () =>
    reactive({
      setFeatureModelRoute: vi.fn().mockResolvedValue(undefined),
      verifyModelAvailability: vi.fn().mockResolvedValue(false),
      llmSettings: ref({ providers: [], models: { sidebarAssistant: {}, dataStudio: {} } }),
    }),
}));
vi.mock('@/store/dataStudioStore', () => ({
  useDataStudioStore: () => ({ sessions: [{ id: 'chat', outputTruncated: true }] }),
}));
vi.mock('@/composables', () => ({ useMessageService: () => ({ warning: vi.fn() }) }));
vi.mock('vue-router', () => ({ useRouter: () => ({}) }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ai-permissions', () => ({ ToolPermissionReview: {} }));
vi.mock('@/components/agent-message-bubble.vue', () => ({ default: {} }));
vi.mock('@/components/context-indicator.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/model-picker.vue', () => ({
  default: {
    emits: ['update:modelValue'],
    setup:
      (_props: unknown, { emit }: { emit: (_event: string, _id: string) => void }) =>
      () =>
        h('button', { class: 'verify', onClick: () => emit('update:modelValue', 'model') }),
  },
}));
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
          showModelPicker: true,
          sessionModelId: 'model',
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
        expect(control.type).toBe('button');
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

        root.querySelector<HTMLButtonElement>('button.verify')!.click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(control.classList.contains('send-button--blocked')).toBe(true);
        loading.value = true;
        await nextTick();
        expect(control.classList.contains('send-button--blocked')).toBe(false);
        expect(control.disabled).toBe(false);
        control.click();
        expect(stop).toHaveBeenCalledTimes(2);
        expect(send).not.toHaveBeenCalled();
      } finally {
        app.unmount();
        vi.unstubAllGlobals();
        root.remove();
      }
    },
  );
});

const environment = vi.hoisted(() => ({ ios: false }));
vi.mock('@/mobile/platform', () => ({
  get isIOS() {
    return environment.ios;
  },
}));
it('preserves the iOS composer until consent and refuses an outdated draft', async () => {
  environment.ios = true;
  const root = document.createElement('div');
  const send = vi.fn();
  const app = createApp(() =>
    h(ChatPanel, {
      sessionId: 'chat',
      messages: [],
      showModelPicker: false,
      isLoading: false,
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
    const draft = root.querySelector('textarea')!;
    const submit = async (text: string) => {
      draft.value = text;
      draft.dispatchEvent(new Event('input'));
      await nextTick();
      root.querySelector<HTMLButtonElement>('button.send-button')!.click();
      await nextTick();
    };
    await submit('keep this');
    expect(draft.value).toBe('keep this');
    await submit('new draft');
    expect(send.mock.calls[0][1]()).toBe(false);
    expect(draft.value).toBe('new draft');
    expect(send.mock.calls[1][1]()).toBe(true);
    await nextTick();
    expect(draft.value).toBe('');
  } finally {
    environment.ios = false;
    app.unmount();
    vi.unstubAllGlobals();
  }
});
