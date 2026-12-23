import type { AccessDenial, AiPermissions } from '@/common';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { jsonify } from '../common';

export type QueryHistoryEntry = {
  id: string;
  timestamp: number;
  databaseType?: string | null;
  method: string;
  path: string;
  indexName?: string | null;
  qdsl?: string | null;
  connectionName: string;
  connectionId: string;
  mongoOperation?: string | null;
  mongoCollection?: string | null;
  mongoDatabase?: string | null;
  mongoDuration?: number | null;
  mongoResultCount?: number | null;
  starred: boolean;
};

export type AddQueryHistoryInput = {
  databaseType?: string | null;
  method: string;
  path: string;
  indexName?: string | null;
  qdsl?: string | null;
  connectionName: string;
  connectionId: string;
  mongoOperation?: string | null;
  mongoCollection?: string | null;
  mongoDatabase?: string | null;
  mongoDuration?: number | null;
  mongoResultCount?: number | null;
  historyCap: number;
};

export type AgentSession = {
  id: string;
  title: string;
  status: 'idle' | 'running' | 'waiting_confirmation' | 'blocked' | 'error' | 'stopped';
  sources: string;
  permissions_mode: string;
  model_id: string | null;
  created_at: number;
  updated_at: number;
  pinned_at: number | null;
  archived_at: number | null;
  title_customized: boolean;
};

export type AgentMessage = {
  id: string;
  session_id: string;
  role: string;
  content: string;
  created_at: number;
  tool_calls?: Array<{
    id: string;
    tool_name: string;
    arguments: string;
    status: string;
    result?: string | null;
    denial?: AccessDenial | null;
  }>;
};

export type ToolResultMetadata = {
  tool_name: string;
  duration_ms: number;
  truncated: boolean;
};

export type ToolEnvelope = {
  summary: string;
  full_result?: string;
  metadata?: ToolResultMetadata;
};

export type AgentDeltaEvent = {
  requestId: string;
  content: string;
};

export type AgentToolCallEvent = {
  requestId: string;
  id: string;
  name: string;
  arguments: string;
};

export type AgentStepDoneEvent = {
  requestId: string;
  finishReason: 'stop' | 'tool_calls' | 'length' | 'content_filter';
};

export type AgentStepResult = {
  finishReason: 'stop' | 'tool_calls' | 'length' | 'content_filter';
  toolCalls: Array<AgentToolCallEvent>;
};

export type ToolFunction = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type ToolDefinition = {
  type: 'function';
  function: ToolFunction;
};

export type ToolMetadata = {
  riskLevel: 'safe' | 'elevated' | 'destructive';
  requiredPermission: string;
};

export type ToolsResponse = {
  tools: Array<ToolDefinition>;
  metadata: Record<string, ToolMetadata>;
};

export type MultiSourceToolPermissions = {
  read: boolean;
  create: boolean;
  update: boolean;
  delete: boolean;
};

export type AttachedSourceRow = {
  id: string;
  kind: string;
  alias: string | null;
  name: string | null;
  database_type: string | null;
  file_type: string | null;
  file_path: string | null;
  connection_id: number | null;
  created_at: number;
  updated_at: number;
};

export type ConfirmationRuleRow = {
  id: string;
  session_id: string;
  tool_name: string;
  action: string;
  created_at: number;
};

const agentApi = {
  getAiContext: (
    sessionId: string,
    connections: Record<string, unknown>,
    contextKind: string,
  ): Promise<{
    readableConnectionIds: string[];
    schema: string;
    effectivePermissions: Record<string, AiPermissions>;
  }> => invoke('get_ai_context', { sessionId, connections, contextKind }),

  runAgentStep: async (params: {
    requestId: string;
    provider: string;
    model: string;
    messages: Array<Record<string, unknown>>;
    tools: Array<ToolDefinition>;
    httpProxy?: string;
    proxyMode?: string;
    apiKey: string;
    baseUrl?: string;
  }): Promise<AgentStepResult> => {
    const result = await invoke<string>('run_agent_step', params);
    return jsonify.parse(result) as AgentStepResult;
  },

  getAllTools: async (): Promise<ToolsResponse> => {
    const result = await invoke<string>('get_all_tools');
    return jsonify.parse(result) as ToolsResponse;
  },

  getAvailableTools: async (sourceKinds?: string[]): Promise<ToolsResponse> => {
    const result = await invoke<string>('get_available_tools', {
      sourceKinds: sourceKinds ?? [],
    });
    return jsonify.parse(result) as ToolsResponse;
  },

  onAgentDelta: (callback: (event: AgentDeltaEvent) => void): Promise<() => void> => {
    return listen<string>('agent-delta', event => {
      callback(jsonify.parse(event.payload) as AgentDeltaEvent);
    });
  },

  onAgentToolCall: (callback: (event: AgentToolCallEvent) => void): Promise<() => void> => {
    return listen<string>('agent-tool-call', event => {
      callback(jsonify.parse(event.payload) as AgentToolCallEvent);
    });
  },

  onAgentStepDone: (callback: (event: AgentStepDoneEvent) => void): Promise<() => void> => {
    return listen<string>('agent-step-done', event => {
      callback(jsonify.parse(event.payload) as AgentStepDoneEvent);
    });
  },
};

const loadQueryHistory = () => invoke<QueryHistoryEntry[]>('load_query_history');
const addQueryHistoryEntry = (input: AddQueryHistoryInput) =>
  invoke<QueryHistoryEntry>('add_query_history_entry', { input });
const toggleQueryHistoryStar = (id: string) => invoke<void>('toggle_query_history_star', { id });
const deleteQueryHistoryEntry = (id: string) => invoke<void>('delete_query_history_entry', { id });
const clearQueryHistory = () => invoke<void>('clear_query_history');

const loadAgentSessions = () => invoke<AgentSession[]>('load_agent_sessions');
const createAgentSession = (
  title: string,
  sources?: string,
  permissionsMode?: string,
  modelId?: string | null,
  titleCustomized?: boolean,
) => {
  const args: Record<string, unknown> = { title };
  if (sources !== undefined) args.sources = sources;
  if (permissionsMode !== undefined) args.permissionsMode = permissionsMode;
  if (modelId !== undefined) args.modelId = modelId;
  if (titleCustomized !== undefined) args.titleCustomized = titleCustomized;
  return invoke<AgentSession>('create_agent_session', args);
};
const updateSessionStatus = (sessionId: string, status: string) =>
  invoke<void>('update_session_status', { sessionId, status });
const renameAgentSession = (sessionId: string, title: string, customized: boolean) =>
  invoke<void>('rename_agent_session', { sessionId, title, customized });
const setSessionPinned = (sessionId: string, pinned: boolean) =>
  invoke<number | null>('set_session_pinned', { sessionId, pinned });
const setSessionArchived = (sessionId: string, archived: boolean) =>
  invoke<number | null>('set_session_archived', { sessionId, archived });
const purgeExpiredArchivedSessions = (retentionDays: number) =>
  invoke<string[]>('purge_expired_archived_sessions', { retentionDays });
const deleteAgentSession = (sessionId: string) =>
  invoke<void>('delete_agent_session', { sessionId });
const clearAgentSessionMessages = (sessionId: string) =>
  invoke<void>('clear_agent_session_messages', { sessionId });
const loadSessionMessages = (sessionId: string) =>
  invoke<AgentMessage[]>('load_session_messages', { sessionId });
const exportAgentSession = (sessionId: string) =>
  invoke<unknown>('export_agent_session', { sessionId });
const importAgentSession = (data: unknown) =>
  invoke<AgentSession>('import_agent_session', { data });

const validateLlmConfig = (params: {
  provider: string;
  apiKey: string;
  model: string;
  httpProxy?: string;
  proxyMode?: string;
  baseUrl?: string;
}): Promise<boolean> => invoke<boolean>('validate_llm_config', params);

const runAgentLoop = (sessionId: string, userMessage: string, settings: unknown) =>
  invoke<void>('run_agent_loop', { sessionId, userMessage, settings });
const cancelAgentLoop = (sessionId: string) => invoke<void>('cancel_agent_loop', { sessionId });
const confirmToolCall = (toolCallId: string, allowed: boolean) =>
  invoke<void>('confirm_tool_call', { toolCallId, allowed });
const getToolFullResult = (toolCallId: string) =>
  invoke<string>('get_tool_full_result', { toolCallId });

const updateSessionMeta = async (
  sessionId: string,
  sources?: string,
  permissionsMode?: string,
  modelId?: string | null,
): Promise<void> => {
  const args: Record<string, unknown> = { sessionId };
  if (sources !== undefined) args.sources = sources;
  if (permissionsMode !== undefined) args.permissionsMode = permissionsMode;
  if (modelId !== undefined) args.modelId = modelId;
  await invoke<void>('update_session_meta', args);
};

const loadConfirmationRules = (sessionId: string) =>
  invoke<ConfirmationRuleRow[]>('load_confirmation_rules', { sessionId });

const saveConfirmationRule = (sessionId: string, toolName: string, action: string) =>
  invoke<ConfirmationRuleRow>('save_confirmation_rule', { sessionId, toolName, action });

const deleteConfirmationRule = (id: string) => invoke<void>('delete_confirmation_rule', { id });

const clearSessionConfirmationRules = (sessionId: string) =>
  invoke<void>('clear_session_confirmation_rules', { sessionId });

const loadAttachedSources = () => invoke<AttachedSourceRow[]>('load_attached_sources');

// Tauri matches command arguments by camelCase key, and silently treats missing
// optional keys as `None` — so the row-shaped payload must be translated here.
const saveAttachedSource = (
  fields: Omit<AttachedSourceRow, 'created_at' | 'updated_at'> & {
    created_at?: number;
    updated_at?: number;
  },
) =>
  invoke<AttachedSourceRow>('save_attached_source', {
    id: fields.id,
    kind: fields.kind,
    alias: fields.alias,
    name: fields.name,
    databaseType: fields.database_type,
    fileType: fields.file_type,
    filePath: fields.file_path,
    connectionId: fields.connection_id,
    createdAt: fields.created_at,
    updatedAt: fields.updated_at,
  });

const deleteAttachedSource = (id: string) => invoke<void>('delete_attached_source', { id });

const migrateSessionMetadata = (
  sessionMeta: string,
  confirmationRules: string,
  attachedSources: string,
) => invoke<void>('migrate_session_metadata', { sessionMeta, confirmationRules, attachedSources });

const onAgentLoopDelta = (handler: (payload: { session_id: string; content: string }) => void) =>
  listen('agent-loop-delta', e => handler(e.payload as { session_id: string; content: string }));

const onAgentLoopThinkingDelta = (
  handler: (payload: { session_id: string; content: string }) => void,
) =>
  listen('agent-loop-thinking-delta', e =>
    handler(e.payload as { session_id: string; content: string }),
  );

const onAgentLoopToolCall = (
  handler: (payload: {
    session_id: string;
    tool_call_id: string;
    tool_name: string;
    risk_level?: 'safe' | 'elevated' | 'destructive';
    confirmation_required?: boolean;
    arguments: Record<string, unknown>;
  }) => void,
) => listen('agent-loop-tool-call', e => handler(e.payload as any));

const onAgentLoopToolResult = (
  handler: (payload: {
    session_id: string;
    tool_call_id: string;
    envelope: ToolEnvelope;
    error?: boolean;
    denied?: boolean;
    denial?: AccessDenial;
    tool_name?: string;
    arguments?: Record<string, unknown>;
  }) => void,
) => listen('agent-loop-tool-result', e => handler(e.payload as any));

const onAgentLoopBlocked = (handler: (payload: { session_id: string }) => void) =>
  listen('agent-loop-blocked', e => handler(e.payload as any));

const onAgentLoopStepDone = (
  handler: (payload: { session_id: string; message_id: string }) => void,
) => listen('agent-loop-step-done', e => handler(e.payload as any));

const onAgentLoopDone = (handler: (payload: { session_id: string }) => void) =>
  listen('agent-loop-done', e => handler(e.payload as any));

const onAgentLoopStopped = (
  handler: (payload: { session_id: string; reason: string; message: string }) => void,
) => listen('agent-loop-stopped', e => handler(e.payload as any));

const onAgentLoopError = (handler: (payload: { session_id: string; error: string }) => void) =>
  listen('agent-loop-error', e => handler(e.payload as any));

const onAgentLoopSummaryInjected = (
  handler: (payload: {
    session_id: string;
    trigger: string;
    pre_tokens: number;
    post_tokens: number;
    removed_count: number;
    fallback_keep_pairs?: number;
  }) => void,
) => listen('agent-loop-summary-injected', e => handler(e.payload as any));

const onAgentLoopIteration = (
  handler: (payload: { session_id: string; iter_count: number; max_iterations: number }) => void,
) => listen('agent-loop-iteration', e => handler(e.payload as any));

const onAgentLoopWaitingLlm = (
  handler: (payload: { session_id: string; iter_count: number }) => void,
) => listen('agent-loop-waiting-llm', e => handler(e.payload as any));

const onAgentLoopCompacting = (
  handler: (payload: { session_id: string; phase: 'start' | 'end' }) => void,
) => listen('agent-loop-compacting', e => handler(e.payload as any));

export const onAgentLoopUsage = (
  handler: (payload: { session_id: string; usage: ProviderUsage }) => void,
) =>
  listen<{ session_id: string; usage: ProviderUsage }>('agent-loop-usage', e => handler(e.payload));

export const onAgentOutputTruncated = (handler: (payload: { session_id: string }) => void) =>
  listen<{ session_id: string }>('agent-loop-output-truncated', e => handler(e.payload));

type RetryEvent = {
  session_id: string;
  tool_call_id: string;
  attempt: number;
  max_attempts: number;
  delay_secs: number;
};
export const onAgentLoopToolRetry = (handler: (payload: RetryEvent) => void) =>
  listen<RetryEvent>('agent-loop-tool-retry', e => handler(e.payload));

const onAgentLoopWarning = (handler: (payload: { session_id: string; warning: string }) => void) =>
  listen('agent-loop-warning', e => handler(e.payload as any));

export type ProviderUsage = {
  input_tokens: number;
  output_tokens: number;
  cached_tokens?: number;
  reasoning_tokens?: number;
};

export type ContextUsage = {
  session_id: string;
  used_tokens: number;
  capacity: number;
  context_window: number;
  output_reserve: number;
  trigger_at: number;
  should_compact: boolean;
  model: string;
};

const compactAgentSession = (sessionId: string, settings: unknown) =>
  invoke<ContextUsage>('compact_agent_session', { sessionId, settings });

const getAgentContextUsage = (sessionId: string, settings: unknown) =>
  invoke<ContextUsage>('get_agent_context_usage', { sessionId, settings });

const onAgentContextUsage = (handler: (payload: ContextUsage) => void) =>
  listen('agent-context-usage', e => handler(e.payload as ContextUsage));

export {
  agentApi,
  loadQueryHistory,
  addQueryHistoryEntry,
  toggleQueryHistoryStar,
  deleteQueryHistoryEntry,
  clearQueryHistory,
  validateLlmConfig,
  loadAgentSessions,
  createAgentSession,
  updateSessionStatus,
  renameAgentSession,
  setSessionPinned,
  setSessionArchived,
  purgeExpiredArchivedSessions,
  deleteAgentSession,
  clearAgentSessionMessages,
  loadSessionMessages,
  exportAgentSession,
  importAgentSession,
  runAgentLoop,
  cancelAgentLoop,
  confirmToolCall,
  getToolFullResult,
  updateSessionMeta,
  loadConfirmationRules,
  saveConfirmationRule,
  deleteConfirmationRule,
  clearSessionConfirmationRules,
  loadAttachedSources,
  saveAttachedSource,
  deleteAttachedSource,
  migrateSessionMetadata,
  compactAgentSession,
  getAgentContextUsage,
  onAgentLoopDelta,
  onAgentLoopThinkingDelta,
  onAgentLoopToolCall,
  onAgentLoopToolResult,
  onAgentLoopStepDone,
  onAgentLoopBlocked,
  onAgentLoopDone,
  onAgentLoopStopped,
  onAgentLoopError,
  onAgentLoopSummaryInjected,
  onAgentLoopIteration,
  onAgentLoopWaitingLlm,
  onAgentLoopCompacting,
  onAgentLoopWarning,
  onAgentContextUsage,
};
