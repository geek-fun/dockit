import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';
import { useChatAgent } from '@/composables';
import type { ChatSession, ConfirmationRule } from '@/types/chat';

const mockConfirm = vi.fn().mockResolvedValue(undefined);
const mockSaveRule = vi.fn<(..._args: [ConfirmationRule]) => Promise<void>>();
const mockStore = vi.hoisted(() => ({
  clearSessionError: vi.fn(),
  setSessionError: vi.fn(),
  getSessionError: vi.fn(),
  insertPreparingPlaceholder: vi.fn(),
  setSessionProgress: vi.fn(),
  getSessionProgress: vi.fn(),
}));

const mockRun = vi.fn().mockResolvedValue(undefined);
const { mockContext } = vi.hoisted(() => ({
  mockContext: vi.fn(),
}));
const mockTools = vi.fn().mockResolvedValue({ tools: [], metadata: {} });
vi.mock('@/store', () => ({
  useAppStore: () => ({
    chatConfig: {},
    getFeatureModelConfig: async () => ({
      provider: { apiCompatibility: 'openai' },
      model: { label: 'synthetic-model' },
    }),
  }),
}));
vi.mock('@/store/dataStudioStore', () => ({ useDataStudioStore: () => mockStore }));
vi.mock('@/store/connectionStore', () => ({ useConnectionStore: () => ({ connections: [] }) }));
vi.mock('@/datasources/agentApi', () => ({
  agentApi: {
    getAiContext: (...args: unknown[]) => mockContext(...args),
    getAvailableTools: (...args: unknown[]) => mockTools(...args),
  },
  runAgentLoop: (...args: unknown[]) => mockRun(...args),
  cancelAgentLoop: vi.fn().mockResolvedValue(undefined),
  confirmToolCall: (...args: unknown[]) => mockConfirm(...args),
}));
vi.mock('@/composables/agentRuntime', () => ({
  getSessionRuntime: () => ({}),
  clearSessionRuntime: vi.fn(),
}));
vi.mock('@/composables/useDialogService', () => ({}));
vi.mock('@/composables/useMessageService', () => ({}));
vi.mock('@/composables/useLoadingBarService', () => ({}));
vi.mock('@/composables/useFormValidation', () => ({}));
vi.mock('@/composables/useAppUpdater', () => ({}));
vi.mock('@/composables/useKeyboardShortcuts', () => ({}));
vi.mock('@/composables/useGlobalShortcuts', () => ({}));
vi.mock('@/composables/useAgentContext', () => ({}));
vi.mock('@/composables/useSidebarChatAgent', () => ({}));
vi.mock('@/composables/useDataStudioChatAgent', () => ({}));
vi.mock('@/composables/useEditorInsertCode', () => ({}));
vi.mock('@/composables/useDialogResult', () => ({}));

const setup = () => {
  const sessions = ref<ChatSession[]>([
    {
      id: 'chat',
      status: 'waiting_confirmation',
      maxIterations: 10,
      messages: [
        {
          id: 'assistant',
          role: 'assistant',
          content: '',
          status: 'streaming',
          timestamp: 0,
          toolCalls: [
            {
              id: 'call',
              toolName: 'es__update_document',
              args: {},
              status: 'pending',
              riskLevel: 'elevated',
              requiresConfirmation: true,
            },
          ],
        },
      ],
    },
  ]);
  const config: Parameters<typeof useChatAgent>[0] = {
    feature: 'dataStudio',
    sessionStore: {
      sessions,
      activeSessionId: ref('chat'),
      activeSession: computed(() => sessions.value[0]),
      addMessage: vi.fn(),
      updateStreamingContent: vi.fn(),
      updateStreamingThinking: vi.fn(),
      setMessageStatus: vi.fn(),
      setMessageToolCalls: vi.fn(),
      removeOrphanedStreamingMessages: vi.fn(),
      updateToolCallStatus: vi.fn(),
      setSessionStatus: vi.fn(),
      clearSession: vi.fn(),
      getOrCreateSession: vi.fn(),
      reloadSessionMessages: vi.fn(),
    },
    addConfirmationRule: mockSaveRule,
  };
  return { agent: useChatAgent(config), config };
};

describe('persistent tool confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSaveRule.mockReset().mockResolvedValue(undefined);
  });

  it.each(['allow_always', 'deny_always'] as const)(
    'persists %s before releasing the queued call',
    async action => {
      let finishSaving: () => void = () => undefined;
      mockSaveRule.mockReturnValueOnce(
        new Promise<void>(resolve => {
          finishSaving = resolve;
        }),
      );
      const { agent } = setup();
      const confirmation = agent.handleConfirmation('assistant', 'call', action);
      expect(mockSaveRule).toHaveBeenCalledWith({
        sessionId: 'chat',
        toolName: 'es__update_document',
        action,
      });
      expect(mockConfirm).not.toHaveBeenCalled();

      finishSaving();
      await confirmation;
      expect(mockConfirm).toHaveBeenCalledWith('call', action === 'allow_always');
    },
  );

  it('keeps approval pending and reports a failed rule save', async () => {
    mockSaveRule.mockRejectedValueOnce(new Error('Database is busy'));
    const { agent, config } = setup();
    await agent.handleConfirmation('assistant', 'call', 'allow_always');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(config.sessionStore.updateToolCallStatus).not.toHaveBeenCalled();
    expect(config.sessionStore.setSessionStatus).not.toHaveBeenCalled();
    expect(agent.error.value).toBe('Database is busy');
    expect(mockStore.setSessionError).toHaveBeenCalledWith('chat', 'Database is busy');

    await agent.handleConfirmation('assistant', 'call', 'allow_always');
    expect(mockConfirm).toHaveBeenCalledWith('call', true);
    expect(agent.error.value).toBeUndefined();
    expect(mockStore.clearSessionError).toHaveBeenCalledWith('chat');
  });

  it('allows a one-time approval without writing a persistent rule', async () => {
    const { agent } = setup();
    await agent.handleConfirmation('assistant', 'call', 'allow_once');
    expect(mockSaveRule).not.toHaveBeenCalled();
    expect(mockConfirm).toHaveBeenCalledWith('call', true);
  });
});

it('refreshes resolved permissions on every retry instead of trusting the attachment snapshot', async () => {
  const { agent, config } = setup();
  config.sessionStore.sessions.value[0].status = 'idle';
  (config.sessionStore.getOrCreateSession as Mock).mockResolvedValue('chat');
  const context = {
    databaseTypes: { example: 'ELASTICSEARCH' },
    connections: {
      example: {
        connectionId: '42',
        dbType: 'ELASTICSEARCH',
        permissions: { read: true, create: false, update: false, delete: false, manage: false },
      },
    },
  };
  mockContext.mockResolvedValueOnce({
    readableConnectionIds: ['42'],
    schema: 'orders-live-index',
    effectivePermissions: {
      example: { read: true, create: true, update: true, delete: true, manage: true },
    },
  });
  await agent.sendMessage({ content: 'Retry the blocked index creation', context });
  expect(agent.error.value).toBeUndefined();
  const granted = mockRun.mock.calls[mockRun.mock.calls.length - 1][2];
  expect(granted.systemPrompt).toContain('orders-live-index');
  expect(granted.connections.example.permissions.manage).toBe(true);
  expect(granted.systemPrompt).toContain('allowed actions: read, create, update, delete, manage');
  expect(granted.systemPrompt).toContain(
    'Never claim a new attempt failed without a new tool result',
  );
  mockContext.mockResolvedValueOnce({
    readableConnectionIds: ['42'],
    schema: '',
    effectivePermissions: {
      example: { read: true, create: false, update: false, delete: false, manage: false },
    },
  });
  await agent.sendMessage({ content: 'Try again', context });
  const revoked = mockRun.mock.calls[mockRun.mock.calls.length - 1][2];
  expect(revoked.connections.example.permissions.manage).toBe(false);
  expect(revoked.systemPrompt).toContain('denied actions: create, update, delete, manage');
});

it('labels cancellation by the user separately from policy denial', async () => {
  const { agent, config } = setup();
  await agent.handleConfirmation('assistant', 'call', 'cancel');
  expect(config.sessionStore.setMessageToolCalls).toHaveBeenCalledWith('chat', 'assistant', [
    expect.objectContaining({
      status: 'denied',
      denial: expect.objectContaining({ kind: 'user' }),
      requiresConfirmation: false,
    }),
  ]);
});

it('can cancel while tools are loading and ignores the delayed lookup', async () => {
  const { agent, config } = setup();
  config.sessionStore.sessions.value[0].status = 'idle';
  (config.sessionStore.getOrCreateSession as Mock).mockResolvedValue('chat');
  const progress = ref<{ phase: string }>();
  mockStore.setSessionProgress.mockImplementation((_id, value) => {
    progress.value = value;
  });
  mockStore.getSessionProgress.mockImplementation(() => progress.value);
  (config.sessionStore.setSessionStatus as Mock).mockImplementation(() => {
    progress.value = undefined;
  });
  let finish!: () => void;
  const lookup = new Promise<void>(resolve => {
    finish = resolve;
  });
  mockTools.mockImplementationOnce(async () => {
    await lookup;
    return { tools: [], metadata: {} };
  });
  mockRun.mockClear();
  const pending = agent.sendMessage({ content: 'cancel this' });
  await vi.waitFor(() => expect(agent.isLoading.value).toBe(true));
  await agent.cancelSession();
  expect(agent.isLoading.value).toBe(false);
  finish();
  await pending;
  expect(mockRun).not.toHaveBeenCalled();
});
