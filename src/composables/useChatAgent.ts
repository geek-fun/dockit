import { computed, ref, type Ref, type ComputedRef } from 'vue';
import { ulid } from 'ulidx';
import type {
  ChatMessage,
  ChatSession,
  ChatSessionStatus,
  ChatContextConfig,
  SendMessageOptions,
  ChatMessageStatus,
} from '@/types/chat';
import type { AgentToolCall, ConfirmationRule, SessionSource } from '@/store/dataStudioStore';
import { useDataStudioStore } from '@/store/dataStudioStore';
import { useAppStore } from '@/store';
import { useConnectionStore } from '@/store/connectionStore';
import { isIOS } from '@/mobile/platform';
import type { requestAiConsent } from '@/mobile/aiConsent';
import {
  assembleSystemPrompt,
  buildAgentModeInstructions,
  buildAgentPermissionInstructions,
  deriveSessionTitle,
  shouldAutoDeriveTitle,
  type AiPermissions,
} from '@/common';
import {
  agentApi,
  type ToolMetadata,
  runAgentLoop as invokeAgentLoop,
  cancelAgentLoop as invokeCancelAgentLoop,
  confirmToolCall as invokeConfirmToolCall,
} from '@/datasources/agentApi';
import { getSessionRuntime, clearSessionRuntime } from './agentRuntime';

// TrustedRouter reads the calling app's name from X-Title. Other providers get
// no extra headers.
const appTitleHeaders = (providerKind?: string): Record<string, string> | undefined =>
  providerKind === 'trustedrouter' ? { 'X-Title': 'DocKit' } : undefined;

type PromptSource = {
  connectionId: string;
  databaseType: string;
  permissions?: AiPermissions;
};

type UseChatAgentConfirmationRule = Pick<ConfirmationRule, 'action'>;

export type UseChatAgentConfig = {
  feature: 'sidebarAssistant' | 'dataStudio';
  sessionStore: {
    sessions: Ref<Array<ChatSession>>;
    activeSessionId: Ref<string | undefined>;
    activeSession: ComputedRef<ChatSession | undefined>;
    addMessage: (sessionId: string, message: ChatMessage) => void;
    updateStreamingContent: (sessionId: string, messageId: string, chunk: string) => void;
    updateStreamingThinking: (sessionId: string, messageId: string, chunk: string) => void;
    setMessageStatus: (sessionId: string, messageId: string, status: ChatMessageStatus) => void;
    setMessageToolCalls: (
      sessionId: string,
      messageId: string,
      toolCalls: Array<AgentToolCall>,
    ) => void;
    removeOrphanedStreamingMessages: (sessionId: string, finalizedMessageId: string) => void;
    updateToolCallStatus: (
      sessionId: string,
      messageId: string,
      toolCallId: string,
      status: AgentToolCall['status'],
      result?: string,
      durationMs?: number,
    ) => void;
    setSessionStatus: (sessionId: string, status: ChatSessionStatus) => void;
    setSessionStopped?: (
      sessionId: string,
      reason: 'iteration_cap' | 'wall_clock_budget' | 'token_budget',
      message: string,
    ) => void;
    clearSessionStop?: (sessionId: string) => void;
    setSessionSchema?: (sessionId: string, schema: string) => void;
    clearSession: (sessionId: string) => Promise<void>;
    getOrCreateSession: () => Promise<string>;
    reloadSessionMessages: (sessionId: string) => Promise<void>;
  };
  contextProvider?: () => ChatContextConfig;
  confirmationRules?: Ref<Array<ConfirmationRule>>;
  addConfirmationRule?: (rule: ConfirmationRule) => Promise<void>;
  findConfirmationRule?: (
    sessionId: string,
    toolName: string,
  ) => UseChatAgentConfirmationRule | undefined;
  autoMode?: Ref<boolean>;
};

const buildDynamoDBKnowledge = (): string =>
  [
    '',
    'DynamoDB knowledge:',
    '- DynamoDB supports TWO query interfaces:',
    '  1. SDK operations (GetItem, PutItem, UpdateItem, DeleteItem, Query, Scan, etc.)',
    '  2. PartiQL — a SQL-compatible query language (SELECT, INSERT, UPDATE, DELETE)',
    '- NEVER say DynamoDB does not support SQL — it supports PartiQL.',
    '- UpdateItem uses UpdateExpression, e.g.: UpdateExpression="SET #attr = :val"',
    '- Always use ExpressionAttributeNames for reserved words (status, order, name, date, etc.)',
    '- PartiQL update example: UPDATE "TableName" SET attribute = :val WHERE pk = :pk',
    '- PartiQL select example: SELECT * FROM "TableName" WHERE pk = :pk',
  ].join('\n');

const buildElasticsearchKnowledge = (): string =>
  [
    '',
    'Elasticsearch/OpenSearch knowledge:',
    '- Uses a REST API with JSON request bodies (Query DSL).',
    '- Main operations: index, search (_search), update (_update), delete, bulk (_bulk).',
    '- Queries use Query DSL: match, term, range, bool (must/should/filter/must_not).',
    '- Aggregations (aggs) are used for analytics, not SQL GROUP BY.',
    '- Use _source to select specific fields; use size/from for pagination.',
  ].join('\n');

const buildDynamoDBRules = (): string =>
  [
    '',
    'DynamoDB-specific rules:',
    '- DynamoDB supports TWO query interfaces you must choose between based on context:',
    '  1. SDK operations (GetItem, PutItem, UpdateItem, DeleteItem, Query, Scan, etc.) — use these by default.',
    '  2. PartiQL statements (SELECT, INSERT, UPDATE, DELETE) — use these when the user has previously used PartiQL,',
    '     is working in a PartiQL editor/tab, or explicitly asks for a SQL-style statement.',
    '- When the conversation history contains PartiQL statements or the user asks for SQL-style syntax,',
    '  respond with PartiQL. Otherwise, default to SDK-style operations.',
    '- When the context is ambiguous or this is the first query in a session, provide BOTH:',
    '  (a) an SDK solution and (b) an equivalent PartiQL statement, so the user can choose.',
    '- NEVER say DynamoDB does not support SQL — it supports PartiQL, a SQL-compatible query language.',
    '- PartiQL for DynamoDB example — update: UPDATE "TableName" SET attribute = :val WHERE pk = :pk',
    '- PartiQL for DynamoDB example — select: SELECT * FROM "TableName" WHERE pk = :pk',
    '- SDK UpdateItem uses UpdateExpression syntax, e.g.: UpdateExpression="SET #attr = :val"',
    '- Always use ExpressionAttributeNames for reserved words (status, order, name, date, etc.).',
  ].join('\n');

const buildSourceSummary = (sources: Array<PromptSource>): string =>
  sources.length === 0
    ? 'No attached data sources are available in this session.'
    : [
        'Attached data sources:',
        ...sources.map(source => {
          const perms = source.permissions;
          const permStr = perms
            ? Object.entries(perms)
                .filter(([, v]) => v)
                .map(([k]) => k)
                .join(', ') || 'none'
            : 'unavailable; application must check';
          return `- ${source.connectionId}: ${source.databaseType} (permissions: ${permStr})`;
        }),
      ].join('\n');

const buildSystemPrompt = ({
  schema,
  noConnection,
  sources,
  databaseType,
  permissionsMode,
}: {
  schema?: string;
  noConnection?: boolean;
  sources: Array<PromptSource>;
  databaseType?: string;
  permissionsMode?: string;
}): string => {
  if (noConnection) {
    return [
      'CRITICAL: Always respond in markdown format. Never wrap your response in XML tags like `<assistant>`, `<thinking>`, `<antThinking>`, or `<think>`. Do not use XML schema formatting of any kind.',
      '',
      'You are a helpful AI assistant embedded in DocKit, a desktop database client.',
      'You help users with database-related questions, query writing, data analysis, and general programming topics.',
      'No specific database connection is active — answer questions about any supported database using your knowledge.',
      '',
      'Supported databases and their key concepts:',
      buildElasticsearchKnowledge(),
      buildDynamoDBKnowledge(),
      '',
      'Rules:',
      '- Be concise and direct. No filler phrases, greetings, or sign-offs.',
      '- When writing queries or code, clearly state which database and interface you are targeting.',
      '- If the user asks to query actual live data, remind them to connect a data source first.',
      '- Never fabricate data or pretend to have live query results.',
      '',
      'Output format:',
      '- Respond in markdown format.',
      '- No emojis.',
      '- Wrap queries, API requests, and tool results in fenced code blocks with the appropriate language tag (e.g. ```json).',
      '- For multi-row tabular results (indices, events, records), also summarize them into a markdown table — one row per record, key fields as columns, never inside a code fence.',
      '- After bulk operations, give a brief factual summary: what was done, counts, any anomalies. No celebrations.',
    ].join('\n');
  }

  const includesDynamo =
    sources.some(source => source.databaseType.toUpperCase() === 'DYNAMODB') ||
    databaseType?.toUpperCase() === 'DYNAMODB';

  const isAskMode = permissionsMode === 'Ask';

  const base = [
    'CRITICAL: Always respond in markdown format. Never wrap your response in XML tags like `<assistant>`, `<thinking>`, `<antThinking>`, or `<think>`. Do not use XML schema formatting of any kind.',
    '',
    'You are a Data Studio agent embedded in DocKit, a desktop database client.',
    'You help users query, analyze, and manage their database data through natural language.',
    '',
    buildSourceSummary(sources),
    ...buildAgentPermissionInstructions(sources),
    '',
    ...buildAgentModeInstructions(!isAskMode),
    '- Use database-specific tools (e.g. dynamo__*, es__*, mongo__*) to interact with the database.',
    '- Use attached sources first. When the user says "this connection", use the first attached source. Only list other connections when the user asks for them.',
    '- Requests for sample code, syntax, explanations, and hypothetical scenarios do not authorize changes to live data.',
    '',
    'Rules (apply regardless of mode):',
    '- Never fabricate data — only return actual query results.',
    '- Explain your reasoning before executing queries.',
    '- For destructive operations, clearly explain what will be affected.',
    '- If a query might return large results, add appropriate limits.',
    '- Be concise and direct. No filler phrases, greetings, sign-offs, or celebratory language.',
    ...(includesDynamo ? [buildDynamoDBRules()] : []),
    '',
    'Output format:',
    '- Respond in markdown format.',
    '- No emojis.',
    '- Do NOT use XML tags or schema formatting (no `<thinking>`, `<assistant>`, `<antThinking>`, `</answer>`, etc.).',
    '- Wrap queries, API requests, and tool results in fenced code blocks with the appropriate language tag (e.g. ```json).',
    '- For multi-row tabular results (indices, events, records), also summarize them into a markdown table — one row per record, key fields as columns, never inside a code fence.',
    '- After bulk operations, give a brief factual summary: what was done, counts, any anomalies. No celebrations.',
    '- Keep responses focused. Do not offer unsolicited next-step suggestions unless the result is ambiguous.',
  ].join('\n');

  return schema ? `${base}\n\nDatabase Schema:\n${schema}` : base;
};

const buildSidebarContextPrompt = (context: ChatContextConfig): string => {
  const parts: string[] = [];

  if (context.activePanel) {
    if (context.activePanel.connectionType) {
      parts.push(`database: ${context.activePanel.connectionType}`);
    }
    if (context.activePanel.indexName) {
      parts.push(`index: ${context.activePanel.indexName}`);
    }
    if (context.activePanel.tableName) {
      parts.push(`table: ${context.activePanel.tableName}`);
    }
    if (context.activePanel.editorContent) {
      parts.push(`current editor content:\n${context.activePanel.editorContent}`);
    }
  }

  return parts.length > 0 ? `Context:\n${parts.join('\n')}\n\n` : '';
};

const getActiveSources = (session?: ChatSession): SessionSource[] =>
  (session?.sources ?? []).filter(source => !source.detached);

const toPromptSources = (
  session?: ChatSession,
  context?: ChatContextConfig,
): Array<PromptSource> => {
  const sessionSources = getActiveSources(session).map(source => ({
    connectionId: source.alias,
    databaseType: source.databaseType,
    permissions: source.permissionsMode === 'custom' ? source.permissions : undefined,
  }));

  if (sessionSources.length > 0) {
    return sessionSources;
  }

  if (context?.databaseTypes) {
    return Object.entries(context.databaseTypes).map(([connectionId, databaseType]) => ({
      connectionId,
      databaseType,
    }));
  }

  if (context?.databaseType) {
    const connKeys = context.connections ? Object.keys(context.connections) : [];
    const connectionId = connKeys.length > 0 ? connKeys[0] : 'default';
    return [{ connectionId, databaseType: context.databaseType }];
  }
  return [];
};

const normalizeToolMetadata = (
  metadata: Record<string, ToolMetadata>,
): Record<string, ToolMetadata> => metadata;

const getSessionById = (sessions: Array<ChatSession>, sessionId: string): ChatSession | undefined =>
  sessions.find(session => session.id === sessionId);

export const useChatAgent = (config: UseChatAgentConfig) => {
  const localError = ref<string | undefined>();

  const activeSession = config.sessionStore.activeSession;
  const dataStudioStore = useDataStudioStore();
  const appStore = useAppStore();
  const connectionStore = useConnectionStore();
  const isLoading = computed(
    () =>
      activeSession.value?.status === 'running' ||
      activeSession.value?.status === 'waiting_confirmation' ||
      (!!activeSession.value &&
        dataStudioStore.getSessionProgress(activeSession.value.id)?.phase === 'preparing'),
  );
  const error = computed(
    () =>
      localError.value ??
      (activeSession.value ? dataStudioStore.getSessionError(activeSession.value.id) : undefined),
  );
  const lastSettings = ref<Record<string, unknown> | null>(null);
  const sessions = config.sessionStore.sessions;
  let contextSettingsRequest = 0;

  const getSessionModelId = (sessionId: string | undefined): string | null | undefined =>
    dataStudioStore.sessions?.find(session => session.id === sessionId)?.model_id;

  const isSessionOpen = (sessionId: string | undefined): boolean =>
    dataStudioStore.sessions?.find(session => session.id === sessionId)?.archived_at == null;

  const initContextSettings = async (refresh = false): Promise<void> => {
    if (lastSettings.value && !refresh) return;
    if (refresh) lastSettings.value = null;
    const request = ++contextSettingsRequest;
    const sessionId = config.sessionStore.activeSessionId.value;
    try {
      const { provider, model } = await appStore.getFeatureModelConfig(
        config.feature,
        getSessionModelId(sessionId),
      );
      if (
        request !== contextSettingsRequest ||
        sessionId !== config.sessionStore.activeSessionId.value
      )
        return;
      lastSettings.value = {
        provider: provider.kind || provider.apiCompatibility,
        apiCompatibility: provider.apiCompatibility,
        model: model.label,
        apiKey: provider.apiKey ?? '',
        baseUrl: provider.baseUrl,
        httpProxy: provider.proxy || undefined,
        proxyMode: provider.proxyMode,
        customHeaders: appTitleHeaders(provider.kind),
        ...appStore.chatConfig,
        contextWindowOverride: provider.contextWindowOverride,
      };
    } catch {
      if (request === contextSettingsRequest) lastSettings.value = null;
    }
  };

  const runAgentLoop = async (
    sessionId: string,
    userMessage: string,
    context: ChatContextConfig,
    canDispatch: () => boolean,
    consent?: Awaited<ReturnType<typeof requestAiConsent>>,
  ): Promise<boolean> => {
    const session = getSessionById(sessions.value, sessionId);
    if (!session || !canDispatch()) return false;
    const runtime = getSessionRuntime(sessionId);

    const promptSources = toPromptSources(session, context);
    const resolvedSources = promptSources.filter(s =>
      Boolean(context?.connections?.[s.connectionId]),
    );
    const noConnection =
      resolvedSources.length === 0 && Object.keys(context?.connections ?? {}).length === 0;

    config.sessionStore.setSessionStatus(sessionId, 'running');
    localError.value = undefined;
    dataStudioStore.clearSessionError(sessionId);

    let dispatched = false;
    try {
      const sessionModelId = getSessionModelId(sessionId);
      const { provider, model } = await appStore.getFeatureModelConfig(
        config.feature,
        sessionModelId,
      );
      if (!canDispatch()) return false;
      const connections = context?.connections ?? {};
      const aiContext = await agentApi.getAiContext(sessionId, connections, config.feature);
      const canReadContext =
        Object.values(connections).length > 0 &&
        Object.values(connections).every(connection =>
          aiContext.readableConnectionIds.includes(String(connection.connectionId)),
        );
      const schema = [aiContext.schema, canReadContext ? context?.schema : undefined]
        .filter(Boolean)
        .join('\n');

      const base = buildSystemPrompt({
        schema,
        noConnection,
        sources: promptSources.map(source => ({
          ...source,
          permissions: aiContext.effectivePermissions[source.connectionId],
        })),
        databaseType: context?.databaseType,
        permissionsMode: session.permissionsMode,
      });

      const userGlobal = !noConnection ? appStore.chatConfig.systemPrompt : undefined;

      const connectionPrompts = Object.entries(context?.connections ?? {}).flatMap(
        ([alias, entry]) => {
          const connection = connectionStore.connections.find(
            candidate => Number(candidate.id) === Number(entry.connectionId),
          );
          const prompt = connection?.prompt?.trim();
          return prompt ? [{ alias, prompt }] : [];
        },
      );

      const sidebarContext =
        config.feature === 'sidebarAssistant' && context && canReadContext
          ? buildSidebarContextPrompt(context)
          : undefined;

      const systemPrompt = assembleSystemPrompt({
        base,
        userGlobal,
        connectionPrompts,
        sidebarContext,
      });

      const settings: Record<string, unknown> & { provider: string; baseUrl?: string } = {
        provider: provider.kind || provider.apiCompatibility,
        apiCompatibility: provider.apiCompatibility,
        model: model.label,
        apiKey: provider.apiKey ?? '',
        baseUrl: provider.baseUrl,
        httpProxy: provider.proxy || undefined,
        proxyMode: provider.proxyMode,
        customHeaders: appTitleHeaders(provider.kind),
        // Tools are already filtered by getAvailableTools — no need to clear
        // based on connection state. DocKit tools (dockit__list_connections)
        // are always available regardless of connection.
        tools: runtime.tools ?? [],
        ...appStore.chatConfig,
        contextWindowOverride: provider.contextWindowOverride,
        contextKind: config.feature,
        // Merged 3-layer prompt wins over the raw per-layer fields spread above
        systemPrompt,
      };

      if (context?.connections) {
        settings.connections = Object.fromEntries(
          Object.entries(context.connections).map(([alias, connection]) => [
            alias,
            { ...connection, permissions: aiContext.effectivePermissions[alias] },
          ]),
        );
      }

      if (!canDispatch() || (isIOS && !consent?.({ ...settings, configId: provider.id })))
        return false;
      if (
        sessionId === config.sessionStore.activeSessionId.value &&
        sessionModelId === getSessionModelId(sessionId)
      ) {
        contextSettingsRequest += 1;
        lastSettings.value = settings;
      }
      dispatched = true;
      await invokeAgentLoop(sessionId, userMessage, settings);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (errMsg === 'session_unavailable' || (!dispatched && !canDispatch())) return false;
      if (errMsg !== 'cancelled') {
        localError.value = errMsg;
        dataStudioStore.setSessionError(sessionId, errMsg);
        config.sessionStore.setSessionStatus(sessionId, 'error');
      }
    }
    return true;
  };

  const sendMessage = async (options: SendMessageOptions) => {
    if (!isSessionOpen(config.sessionStore.activeSessionId.value)) return;
    let consent: Awaited<ReturnType<typeof requestAiConsent>>;
    if (isIOS) {
      const current = config.sessionStore.activeSessionId.value;
      const modelId = getSessionModelId(current);
      try {
        const destination = async () => {
          const { provider } = await appStore.getFeatureModelConfig(config.feature, modelId);
          return {
            configId: provider.id,
            provider: provider.kind || provider.apiCompatibility,
            baseUrl: provider.baseUrl,
          };
        };
        const { requestAiConsent } = await import('@/mobile/aiConsent');
        consent = await requestAiConsent(config.feature, await destination());
        if (
          !consent?.(await destination()) ||
          current !== config.sessionStore.activeSessionId.value ||
          modelId !== getSessionModelId(current) ||
          isLoading.value ||
          !isSessionOpen(current) ||
          options.accept?.() === false
        )
          return;
      } catch (cause) {
        localError.value = cause instanceof Error ? cause.message : String(cause);
        return;
      }
    }
    localError.value = undefined;

    const sessionId = await config.sessionStore.getOrCreateSession();
    const rawSession = dataStudioStore.sessions?.find(s => s.id === sessionId);
    if (!isSessionOpen(sessionId) || isLoading.value) return;

    dataStudioStore.clearSessionError(sessionId);
    config.sessionStore.clearSessionStop?.(sessionId);

    const messageId = ulid();
    config.sessionStore.addMessage(sessionId, {
      id: messageId,
      role: 'user',
      content: options.content,
      status: 'done',
      timestamp: Date.now(),
    });

    dataStudioStore.insertPreparingPlaceholder(sessionId);
    dataStudioStore.setSessionProgress(sessionId, { phase: 'preparing' });
    const preparation = dataStudioStore.getSessionProgress(sessionId);
    const isPreparing = () => dataStudioStore.getSessionProgress(sessionId) === preparation;
    const canDispatch = () => isPreparing() && isSessionOpen(sessionId);
    const discardPendingSend = () => {
      if (rawSession) {
        dataStudioStore.discardUnsentMessage(sessionId, messageId, rawSession.updated_at);
      }
      if (isPreparing()) config.sessionStore.setSessionStatus(sessionId, 'idle');
    };

    const context = options.context ?? config.contextProvider?.() ?? {};

    try {
      const runtime = getSessionRuntime(sessionId);
      // Always load tools, filtered by available connection types.
      // When no connections exist, only DocKit tools (like dockit__list_connections)
      // are returned — the LLM can still use them without an active connection.
      const dbTypes = Object.values(context.connections ?? {}).map(c => c.dbType);
      const toolsResponse = await agentApi.getAvailableTools(dbTypes);
      runtime.tools = toolsResponse.tools;
      runtime.metadata = normalizeToolMetadata(toolsResponse.metadata);
    } catch (err) {
      if (!canDispatch()) {
        discardPendingSend();
        return;
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      localError.value = errMsg;
      dataStudioStore.setSessionError(sessionId, errMsg);
      config.sessionStore.setSessionStatus(sessionId, 'error');
      return;
    }

    if (!(await runAgentLoop(sessionId, options.content, context, canDispatch, consent))) {
      discardPendingSend();
      return;
    }

    if (rawSession && shouldAutoDeriveTitle(rawSession)) {
      const priorUserMessage = rawSession.messages.find(
        m => m.role === 'user' && deriveSessionTitle(m.content).length > 0,
      );
      const derivedTitle = deriveSessionTitle(priorUserMessage?.content ?? options.content);
      if (derivedTitle) {
        void dataStudioStore.renameSession(sessionId, derivedTitle, false).catch(() => undefined);
      }
    }
  };

  const handleConfirmation = async (
    assistantMsgId: string,
    toolCallId: string,
    action: 'allow_once' | 'allow_always' | 'deny' | 'deny_always' | 'cancel',
  ) => {
    const session = activeSession.value;
    if (!session || !isSessionOpen(session.id)) return;

    const assistantMsg = session.messages.find(message => message.id === assistantMsgId);
    const toolCall = assistantMsg?.toolCalls?.find(entry => entry.id === toolCallId);
    if (!toolCall) return;

    const markUserRejection = () => {
      config.sessionStore.setMessageToolCalls(
        session.id,
        assistantMsgId,
        (assistantMsg?.toolCalls ?? []).map(call =>
          call.id === toolCallId
            ? {
                ...call,
                status: 'denied',
                requiresConfirmation: false,
                denial: { kind: 'user', source: 'unknown', message: 'Rejected by you' },
              }
            : call,
        ),
      );
    };

    if (action === 'cancel') {
      await invokeCancelAgentLoop(session.id).catch(() => undefined);
      config.sessionStore.setSessionStatus(session.id, 'idle');
      dataStudioStore.clearSessionError(session.id);
      config.sessionStore.updateToolCallStatus(session.id, assistantMsgId, toolCallId, 'denied');
      markUserRejection();
      return;
    }

    if ((action === 'allow_always' || action === 'deny_always') && config.addConfirmationRule) {
      try {
        await config.addConfirmationRule({
          sessionId: session.id,
          toolName: toolCall.toolName,
          action,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        localError.value = errMsg;
        dataStudioStore.setSessionError(session.id, errMsg);
        return;
      }
    }

    const allowed = action === 'allow_once' || action === 'allow_always';
    try {
      await invokeConfirmToolCall(toolCallId, allowed);
      localError.value = undefined;
      dataStudioStore.clearSessionError(session.id);
    } catch {
      config.sessionStore.updateToolCallStatus(session.id, assistantMsgId, toolCallId, 'error');
      config.sessionStore.setSessionStatus(session.id, 'idle');
      return;
    }

    config.sessionStore.updateToolCallStatus(
      session.id,
      assistantMsgId,
      toolCallId,
      allowed ? 'executing' : 'denied',
    );

    if (!allowed) markUserRejection();

    const updatedSession = getSessionById(sessions.value, session.id);
    const updatedAssistantMsg = updatedSession?.messages.find(
      message => message.id === assistantMsgId,
    );
    const allResolved =
      updatedAssistantMsg?.toolCalls?.every(entry => entry.status !== 'pending') ?? true;
    const anyAllowed =
      updatedAssistantMsg?.toolCalls?.some(
        entry => entry.status === 'executing' || entry.status === 'done',
      ) ?? false;

    if (allResolved && anyAllowed) {
      config.sessionStore.setSessionStatus(session.id, 'running');
    } else if (allResolved && !anyAllowed) {
      config.sessionStore.setSessionStatus(session.id, 'idle');
    }
  };

  const cancelSession = async () => {
    const session = activeSession.value;
    if (!session) return;
    config.sessionStore.clearSessionStop?.(session.id);
    if (!isLoading.value) return;
    if (dataStudioStore.getSessionProgress(session.id)?.phase === 'preparing') {
      config.sessionStore.setSessionStatus(session.id, 'idle');
    }
    try {
      await invokeCancelAgentLoop(session.id);
    } catch (error) {
      dataStudioStore.setSessionError(session.id, String(error));
    }
  };

  const clearChat = async () => {
    const session = activeSession.value;
    if (session) {
      await config.sessionStore.clearSession(session.id);
      clearSessionRuntime(session.id);
    }
  };

  return {
    isLoading,
    error,
    activeSession,
    lastSettings,
    initContextSettings,
    sendMessage,
    handleConfirmation,
    cancelSession,
    clearChat,
  };
};
