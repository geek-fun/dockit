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
    sources: Array<{ alias: string; detached?: boolean }>;
    messages: Array<{ role: string; content: string }>;
  }>,
  renameSession: (...args: unknown[]) => mockRenameSession(...args),
  clearSessionError: jest.fn(),
  setSessionError: jest.fn(),
  getSessionError: jest.fn(),
  insertPreparingPlaceholder: jest.fn(),
  setSessionProgress: jest.fn(),
};

const mockRun = jest.fn().mockResolvedValue(undefined);
const mockContext = jest.fn().mockResolvedValue({
  readableConnectionIds: [],
  schema: '',
  effectivePermissions: {},
});
const mockTools = jest.fn().mockResolvedValue({ tools: [], metadata: {} });

jest.mock('@/store', () => ({
  useAppStore: () => ({
    chatConfig: {},
    getFeatureModelConfig: async () => ({
      provider: { apiCompatibility: 'openai' },
      model: { label: 'test-model' },
    }),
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
      getOrCreateSession: jest.fn().mockResolvedValue(sessionId),
      reloadSessionMessages: jest.fn(),
    },
  });
  return { agent, addMessage };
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
    const { agent, addMessage } = createAgent('s1');
    await agent.sendMessage({ content: 'Should not send' });

    expect(addMessage).not.toHaveBeenCalled();
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockRenameSession).not.toHaveBeenCalled();
  });
});
