import { computed, type Ref, type ComputedRef } from 'vue';
import { storeToRefs } from 'pinia';
import {
  useDataStudioStore,
  type AgentToolCall,
  type AgentToolCallStatus,
  type AgentSession,
  type AgentMessage,
  type AttachedSource,
  type ConfirmationRule,
  type SessionSource,
} from '@/store/dataStudioStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useAppStore } from '@/store/appStore';
import { useChatAgent, type UseChatAgentConfig } from './useChatAgent';
import type {
  ChatMessage,
  ChatSession,
  ChatSessionStatus,
  ChatMessageStatus,
  ChatMessageRole,
  ConnectionEntry,
} from '@/types/chat';

const adaptDataStudioMessage = (msg: AgentMessage): ChatMessage => ({
  id: msg.id,
  role: msg.role as ChatMessageRole,
  content: msg.content,
  status: msg.status as ChatMessageStatus,
  timestamp: msg.timestamp,
  thinking: msg.thinking,
  thinkingDuration: msg.thinkingDuration,
  toolCalls: msg.toolCalls,
  toolCallId: msg.toolCallId,
  compaction: msg.compaction,
  compactionInProgress: msg.compactionInProgress,
  preparingInProgress: msg.preparingInProgress,
});

const adaptDataStudioSession = (session: AgentSession): ChatSession => ({
  id: session.id,
  messages: session.messages.map(adaptDataStudioMessage),
  status: session.status as ChatSessionStatus,
  sources: session.sources,
  permissionsMode: session.permissionsMode,
  maxIterations: useAppStore().chatConfig.maxIterations,
  stopReason: session.stopReason,
  stopMessage: session.stopMessage,
});

const getNonDetachedSources = (sources: SessionSource[]): SessionSource[] =>
  sources.filter(source => !source.detached);

const resolveDatabaseSource = (
  attachedSources: AttachedSource[],
  sessionSource: SessionSource,
): AttachedSource | undefined =>
  attachedSources.find(source => source.sourceId === sessionSource.sourceId);

export const useDataStudioChatAgent = () => {
  const dataStudioStore = useDataStudioStore();
  const connectionStore = useConnectionStore();
  const {
    attachedSources,
    confirmationRules,
    sessions: rawSessions,
    activeSessionId: rawActiveSessionId,
  } = storeToRefs(dataStudioStore);

  const sessions = computed(() => rawSessions.value.map(adaptDataStudioSession));
  const activeSession = computed(() => {
    const found = rawSessions.value.find(session => session.id === dataStudioStore.activeSessionId);
    return found ? adaptDataStudioSession(found) : undefined;
  });

  const activeSessionSources = computed(() => {
    const session = rawSessions.value.find(entry => entry.id === dataStudioStore.activeSessionId);
    return session ? getNonDetachedSources(session.sources) : [];
  });

  const contextProvider = () => {
    const session = rawSessions.value.find(entry => entry.id === dataStudioStore.activeSessionId);
    const activeSources = session ? getNonDetachedSources(session.sources) : [];

    const connections = activeSources.reduce<Record<string, ConnectionEntry>>(
      (acc, sessionSource) => {
        const attachedSource = resolveDatabaseSource(attachedSources.value, sessionSource);
        if (!attachedSource || attachedSource.kind !== 'database') {
          return acc;
        }

        const connection = connectionStore.connections.find(
          candidate => String(candidate.id) === String(attachedSource.connectionId),
        );

        if (!connection || connection.id == null) {
          return acc;
        }

        acc[sessionSource.alias] = {
          sourceId: sessionSource.sourceId,
          connectionId: String(connection.id),
          dbType: sessionSource.databaseType,
          database:
            connection.type === 'MONGODB'
              ? connection.activeDatabase || connection.database
              : undefined,
          permissions:
            sessionSource.permissionsMode === 'custom' ? sessionSource.permissions : undefined,
        };
        return acc;
      },
      {},
    );

    return { connections };
  };

  const config: UseChatAgentConfig = {
    feature: 'dataStudio',
    sessionStore: {
      sessions: sessions as unknown as Ref<Array<ChatSession>>,
      activeSessionId: rawActiveSessionId,
      activeSession: activeSession as ComputedRef<ChatSession | undefined>,
      addMessage: (sessionId: string, message: ChatMessage) => {
        dataStudioStore.addMessage(sessionId, {
          id: message.id,
          role: message.role as 'user' | 'assistant' | 'tool' | 'system',
          content: message.content,
          status: message.status as 'pending' | 'streaming' | 'done' | 'error',
          timestamp: message.timestamp,
          thinking: message.thinking,
          thinkingDuration: message.thinkingDuration,
          toolCalls: message.toolCalls,
          toolCallId: message.toolCallId,
          compaction: message.compaction,
        });
      },
      updateStreamingContent: (sessionId: string, messageId: string, chunk: string) =>
        dataStudioStore.updateStreamingContent(sessionId, messageId, chunk),
      updateStreamingThinking: (sessionId: string, messageId: string, chunk: string) =>
        dataStudioStore.updateStreamingThinking(sessionId, messageId, chunk),
      setMessageStatus: (sessionId: string, messageId: string, status: ChatMessageStatus) =>
        dataStudioStore.setMessageStatus(
          sessionId,
          messageId,
          status as 'pending' | 'streaming' | 'done' | 'error',
        ),
      setMessageToolCalls: (
        sessionId: string,
        messageId: string,
        toolCalls: Array<AgentToolCall>,
      ) => dataStudioStore.setMessageToolCalls(sessionId, messageId, toolCalls),
      removeOrphanedStreamingMessages: (sessionId: string, finalizedMessageId: string) =>
        dataStudioStore.removeOrphanedStreamingMessages(sessionId, finalizedMessageId),
      updateToolCallStatus: (
        sessionId: string,
        messageId: string,
        toolCallId: string,
        status: AgentToolCallStatus,
        result?: string,
        durationMs?: number,
      ) =>
        dataStudioStore.updateToolCallStatus(
          sessionId,
          messageId,
          toolCallId,
          status,
          result,
          durationMs,
        ),
      setSessionStatus: (sessionId: string, status: ChatSessionStatus) =>
        dataStudioStore.setSessionStatus(
          sessionId,
          status as 'idle' | 'running' | 'waiting_confirmation' | 'error' | 'stopped',
        ),
      setSessionStopped: (sessionId, reason, message) =>
        dataStudioStore.setSessionStopped(sessionId, reason, message),
      clearSessionStop: (sessionId: string) => dataStudioStore.clearSessionStop(sessionId),
      setSessionSchema: (_sessionId: string, _schema: string) => undefined,
      clearSession: (sessionId: string) => dataStudioStore.clearSession(sessionId),
      getOrCreateSession: () => dataStudioStore.getOrCreateSession(),
      reloadSessionMessages: (sessionId: string) =>
        dataStudioStore.reloadSessionMessages(sessionId),
    },
    contextProvider,
    confirmationRules: confirmationRules as Ref<ConfirmationRule[]>,
    addConfirmationRule: rule => dataStudioStore.addConfirmationRule(rule),
    findConfirmationRule: (sessionId: string, toolName: string) =>
      dataStudioStore.findConfirmationRule(sessionId, toolName),
    autoMode: computed(() => {
      const session = rawSessions.value.find(entry => entry.id === dataStudioStore.activeSessionId);
      return session?.permissionsMode === 'Auto';
    }) as Ref<boolean>,
  };

  const agent = useChatAgent(config);

  const messages = computed(() => agent.activeSession.value?.messages ?? []);

  const sendMessage = async (content: string, accept?: () => boolean) => {
    await agent.sendMessage({
      content,
      accept,
      context: contextProvider(),
    });
  };

  return {
    isLoading: agent.isLoading,
    error: agent.error,
    activeSession: agent.activeSession,
    activeSessionSources,
    messages,
    lastSettings: agent.lastSettings,
    initContextSettings: agent.initContextSettings,
    sendMessage,
    handleConfirmation: agent.handleConfirmation,
    cancelSession: agent.cancelSession,
    clearChat: agent.clearChat,
    attachedSources,
    confirmationRules,
  };
};
