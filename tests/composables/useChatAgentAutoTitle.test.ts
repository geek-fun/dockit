import { computed, ref } from 'vue';
import { useChatAgent } from '@/composables';
import type { ChatSession } from '@/types/chat';

const mockRenameSession = jest.fn().mockResolvedValue(true);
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
  clearSessionError: jest.fn(),
  setSessionError: jest.fn(),
  getSessionError: jest.fn(),
  insertPreparingPlaceholder: jest.fn(),
  setSessionProgress: jest.fn(),
  getSessionProgress: jest.fn(),
  discardUnsentMessage: jest.fn(),
};

const mockRun = jest.fn().mockResolvedValue(undefined);
const mockContext = jest.fn().mockResolvedValue({
  readableConnectionIds: [],
  schema: '',
  effectivePermissions: {},
});
const mockTools = jest.fn().mockResolvedValue({ tools: [], metadata: {} });
const mockGetFeatureModelConfig = jest.fn().mockResolvedValue({
  provider: { apiCompatibility: 'openai' },
  model: { label: 'test-model' },
});

jest.mock('@/store', () => ({
  useAppStore: () => ({
    chatConfig: {},
    getFeatureModelConfig: (...args: unknown[]) => mockGetFeatureModelConfig(...args),
  }),
}));
jest.mock('@/store/dataStudioStore', () => ({ useDataStudioStore: () => mockStore }));
jest.mock('@/store/connectionStore', () => ({ useConnectionStore: () => ({ connections: [] }) }));
jest.mock('@/datasources/agentApi', () => ({
  agentApi: {
    getAiContext: (...args: unknown[]) => mockContext(...args),
    getAvailableTools: (...args: unknown[]) => mockTools(...args),
  },
  runAgentLoop: (...args: unknown[]) => mockRun(...args),
  cancelAgentLoop: jest.fn().mockResolvedValue(undefined),
  confirmToolCall: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/composables/agentRuntime', () => ({
  getSessionRuntime: () => ({}),
  clearSessionRuntime: jest.fn(),
}));
jest.mock('@/composables/useDialogService', () => ({}));
jest.mock('@/composables/useMessageService', () => ({}));
jest.mock('@/composables/useLoadingBarService', () => ({}));
jest.mock('@/composables/useFormValidation', () => ({}));
jest.mock('@/composables/useAppUpdater', () => ({}));
jest.mock('@/composables/useKeyboardShortcuts', () => ({}));
jest.mock('@/composables/useGlobalShortcuts', () => ({}));
jest.mock('@/composables/useAgentContext', () => ({}));
jest.mock('@/composables/useSidebarChatAgent', () => ({}));
jest.mock('@/composables/useDataStudioChatAgent', () => ({}));
jest.mock('@/composables/useEditorInsertCode', () => ({}));
jest.mock('@/composables/useDialogResult', () => ({}));

const createAgent = (sessionId = 's1') => {
  const sessions = ref<ChatSession[]>([
    {
      id: sessionId,
      status: 'idle',
      maxIterations: 10,
      messages: [],
    },
  ]);
  const addMessage = jest.fn();
  const getOrCreateSession = jest.fn().mockResolvedValue(sessionId);
  const agent = useChatAgent({
    feature: 'dataStudio',
    sessionStore: {
      sessions,
      activeSessionId: ref(sessionId),
      activeSession: computed(() => sessions.value[0]),
      addMessage,
      updateStreamingContent: jest.fn(),
      updateStreamingThinking: jest.fn(),
      setMessageStatus: jest.fn(),
      setMessageToolCalls: jest.fn(),
      removeOrphanedStreamingMessages: jest.fn(),
      updateToolCallStatus: jest.fn(),
      setSessionStatus: jest.fn(),
      clearSession: jest.fn(),
      getOrCreateSession,
      reloadSessionMessages: jest.fn(),
    },
  });
  return { agent, addMessage, getOrCreateSession };
};

beforeEach(() => {
  jest.clearAllMocks();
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
