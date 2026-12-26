import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';
import { useChatAgent } from '@/composables';
import type { ChatSession } from '@/types/chat';

const mockRenameSession = vi.fn().mockResolvedValue(true);
const mockStore = {
  sessions: [] as Array<{
    id: string;
    title: string;
    title_customized: boolean;
    pinned_at: number | null;
    archived_at: number | null;
    updated_at?: number;
    model_id?: string;
    sources: Array<{ alias: string; detached?: boolean }>;
    messages: Array<{ role: string; content: string }>;
  }>,
  renameSession: (...args: unknown[]) => mockRenameSession(...args),
  clearSessionError: vi.fn(),
  setSessionError: vi.fn(),
  getSessionError: vi.fn(),
  insertPreparingPlaceholder: vi.fn(),
  setSessionProgress: vi.fn(),
  getSessionProgress: vi.fn(),
  discardUnsentMessage: vi.fn(),
};

const mockRun = vi.fn().mockResolvedValue(undefined);
const mockContext = vi.fn().mockResolvedValue({
  readableConnectionIds: [],
  schema: '',
  effectivePermissions: {},
});
const mockTools = vi.fn().mockResolvedValue({ tools: [], metadata: {} });
const mockGetFeatureModelConfig = vi.fn().mockResolvedValue({
  provider: { apiCompatibility: 'openai' },
  model: { label: 'test-model' },
});

vi.mock('@/store', () => ({
  useAppStore: () => ({
    chatConfig: {},
    getFeatureModelConfig: (...args: unknown[]) => mockGetFeatureModelConfig(...args),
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
  confirmToolCall: vi.fn().mockResolvedValue(undefined),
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

const createAgent = (sessionId = 's1') => {
  const sessions = ref<ChatSession[]>([
    {
      id: sessionId,
      status: 'idle',
      maxIterations: 10,
      messages: [],
    },
  ]);
  const addMessage = vi.fn();
  const getOrCreateSession = vi.fn().mockResolvedValue(sessionId);
  const agent = useChatAgent({
    feature: 'dataStudio',
    sessionStore: {
      sessions,
      activeSessionId: ref(sessionId),
      activeSession: computed(() => sessions.value[0]),
      addMessage,
      updateStreamingContent: vi.fn(),
      updateStreamingThinking: vi.fn(),
      setMessageStatus: vi.fn(),
      setMessageToolCalls: vi.fn(),
      removeOrphanedStreamingMessages: vi.fn(),
      updateToolCallStatus: vi.fn(),
      setSessionStatus: vi.fn(),
      clearSession: vi.fn(),
      getOrCreateSession,
      reloadSessionMessages: vi.fn(),
    },
  });
  return { agent, addMessage, getOrCreateSession };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useChatAgent auto-title and archive guard', () => {
  it('derives and persists title on first user message when not customized', async () => {
    mockStore.sessions = [
      {
        id: 's1',
        title: '',
        title_customized: false,
        pinned_at: null,
        archived_at: null,
        sources: [],
        messages: [],
      },
    ];
    const { agent } = createAgent('s1');
    await agent.sendMessage({ content: '## Inspect yellow shards\nacross prod' });

    expect(mockRenameSession).toHaveBeenCalledWith(
      's1',
      'Inspect yellow shards across prod',
      false,
    );
  });

  it('does not overwrite a customized title on send', async () => {
    mockStore.sessions = [
      {
        id: 's1',
        title: 'Custom Audit',
        title_customized: true,
        pinned_at: null,
        archived_at: null,
        sources: [],
        messages: [],
      },
    ];
    const { agent } = createAgent('s1');
    await agent.sendMessage({ content: 'List all indices' });

    expect(mockRenameSession).not.toHaveBeenCalled();
  });

  it('blocks sending messages while the target session is archived', async () => {
    mockStore.sessions = [
      {
        id: 's1',
        title: 'Old chat',
        title_customized: false,
        pinned_at: null,
        archived_at: 123456,
        sources: [],
        messages: [],
      },
    ];
    const { agent, addMessage, getOrCreateSession } = createAgent('s1');
    await agent.sendMessage({ content: 'Should not send' });

    expect(addMessage).not.toHaveBeenCalled();
    expect(getOrCreateSession).not.toHaveBeenCalled();
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockRenameSession).not.toHaveBeenCalled();
  });

  it('drops an unsent message when the conversation is archived during preparation', async () => {
    mockStore.sessions = [
      {
        id: 's1',
        title: '',
        title_customized: false,
        pinned_at: null,
        archived_at: null,
        updated_at: 100,
        sources: [],
        messages: [],
      },
    ];
    let finishLookup!: (_response: unknown) => void;
    const lookup = new Promise(resolve => {
      finishLookup = resolve;
    });
    mockTools.mockReturnValueOnce(lookup);
    const { agent, addMessage } = createAgent();
    const pending = agent.sendMessage({ content: 'Hello' });
    await Promise.resolve();
    expect(mockTools).toHaveBeenCalled();

    mockStore.sessions[0] = { ...mockStore.sessions[0], archived_at: 123 };
    finishLookup({ tools: [], metadata: {} });
    await pending;

    expect(mockRun).not.toHaveBeenCalled();
    expect(mockStore.discardUnsentMessage).toHaveBeenCalledWith(
      's1',
      addMessage.mock.calls[0][1].id,
      100,
    );
    expect(mockRenameSession).not.toHaveBeenCalled();
  });

  it('loads the selected Data Studio conversation’s saved model for the native run', async () => {
    mockStore.sessions = [
      {
        id: 's1',
        title: 'Example',
        title_customized: true,
        pinned_at: null,
        archived_at: null,
        model_id: 'saved-local-model',
        sources: [],
        messages: [],
      },
    ];
    mockGetFeatureModelConfig.mockResolvedValueOnce({
      provider: { apiCompatibility: 'openai' },
      model: { label: 'local-model' },
    });
    const { agent } = createAgent();
    await agent.sendMessage({ content: 'Hello' });

    expect(mockGetFeatureModelConfig).toHaveBeenCalledWith('dataStudio', 'saved-local-model');
    expect(mockRun).toHaveBeenCalledWith(
      's1',
      'Hello',
      expect.objectContaining({ model: 'local-model' }),
    );
  });

  it.each([
    ['trustedrouter', { 'X-Title': 'DocKit' }],
    ['openai', undefined],
  ])('sends the app title header only to TrustedRouter (%s)', async (kind, customHeaders) => {
    mockStore.sessions = [
      {
        id: 's1',
        title: 'Example',
        title_customized: true,
        pinned_at: null,
        archived_at: null,
        sources: [],
        messages: [],
      },
    ];
    mockGetFeatureModelConfig.mockResolvedValueOnce({
      provider: { kind, apiCompatibility: 'openai-compatible' },
      model: { label: 'test-model' },
    });
    const { agent } = createAgent();
    await agent.sendMessage({ content: 'Hello' });

    expect(mockRun.mock.calls[0][2].customHeaders).toEqual(customHeaders);
  });

  it('rolls back the pending message if the native archive guard wins the dispatch race', async () => {
    mockStore.sessions = [
      {
        id: 's1',
        title: '',
        title_customized: false,
        pinned_at: null,
        archived_at: null,
        updated_at: 100,
        sources: [],
        messages: [],
      },
    ];
    mockRun.mockRejectedValueOnce('session_unavailable');
    const { agent, addMessage } = createAgent();
    await agent.sendMessage({ content: 'Hello' });

    expect(mockStore.discardUnsentMessage).toHaveBeenCalledWith(
      's1',
      addMessage.mock.calls[0][1].id,
      100,
    );
    expect(mockStore.setSessionError).not.toHaveBeenCalled();
    expect(mockRenameSession).not.toHaveBeenCalled();
  });
});
