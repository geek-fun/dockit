import {
  canGoBack,
  canGoForward,
  createSessionNavHistory,
  normalizeCustomTitle,
  parseToolArguments,
  pickNextActiveSessionId,
  pruneSessionNav,
  pushSessionNav,
  stepSessionNav,
  type AccessDenial,
  type SessionNavHistory,
  type ToolCallArgs,
} from '@/common';
/* eslint-disable no-console */
import { defineStore } from 'pinia';
import { ulid } from 'ulidx';
import { createTaskQueue } from './persistence';

import {
  clearAgentSessionMessages,
  createAgentSession,
  deleteAgentSession,
  loadAgentSessions,
  loadSessionMessages,
  purgeExpiredArchivedSessions as invokePurgeExpiredArchivedSessions,
  renameAgentSession,
  setSessionArchived,
  setSessionPinned,
  updateSessionStatus,
  updateSessionMeta,
  loadConfirmationRules,
  saveConfirmationRule,
  deleteConfirmationRule,
  loadAttachedSources,
  saveAttachedSource,
  deleteAttachedSource,
  migrateSessionMetadata,
  type AgentSession as BackendAgentSession,
  type AgentMessage as BackendAgentMessage,
} from '../datasources/agentApi';

const persistSessionChange = createTaskQueue();

export type DataSourcePermissions = {
  manage?: boolean;
  read: boolean;
  create: boolean;
  update: boolean;
  delete: boolean;
};

export type PermissionsMode = 'Ask' | 'Auto';

export type SourcePermissionsMode = 'inherit' | 'custom';

export type DatabaseSource = {
  kind: 'database';
  sourceId: string;
  connectionId: number;
  name: string;
  databaseType: 'ELASTICSEARCH' | 'OPENSEARCH' | 'EASYSEARCH' | 'DYNAMODB' | 'MONGODB';
  permissions: DataSourcePermissions;
};

export type FileSource = {
  kind: 'file';
  sourceId: string;
  name: string;
  fileType: 'csv' | 'excel' | 'json' | 'parquet';
  filePath: string;
  permissions: Pick<DataSourcePermissions, 'read'>;
};

export type AttachedSource = DatabaseSource | FileSource;

// ── Session Source Snapshot (frozen at attach time) ──────────────────────────
// Persisted with the session. Alias and kind never change after creation.

export type SessionSource = {
  sourceId: string; // links back to AttachedSource in store
  alias: string; // derived from connection name at attach time; frozen forever
  kind: 'database' | 'file';
  databaseType: string; // frozen (e.g. 'ELASTICSEARCH')
  permissions: DataSourcePermissions;
  permissionsMode: SourcePermissionsMode;
  detached?: boolean; // true = was in session, now removed from workspace
  detachedAt?: number; // timestamp
};

export type RiskLevel = 'safe' | 'elevated' | 'destructive';

export type AgentToolCallStatus =
  'pending' | 'confirmed' | 'denied' | 'executing' | 'done' | 'error' | 'interrupted';

export type AgentToolCall = {
  id: string;
  toolName: string;
  args: ToolCallArgs;
  status: AgentToolCallStatus;
  result?: string;
  retryProgress?: string;
  resultTruncated?: boolean;
  resultFullLength?: number;
  durationMs?: number;
  riskLevel: RiskLevel;
  requiresConfirmation: boolean;
  denial?: AccessDenial;
};

export type AgentMessageRole = 'user' | 'assistant' | 'tool' | 'system';

export type AgentMessageStatus = 'pending' | 'streaming' | 'done' | 'error';

export type CompactionMarker = {
  summary: string;
  preTokens: number;
  postTokens: number;
  trigger: 'auto' | 'manual';
};

export type CompactionMarkerInsertPayload = {
  trigger: string;
  pre_tokens: number;
  post_tokens: number;
  removed_count: number;
  fallback_keep_pairs?: number;
};

export type AgentMessage = {
  id: string;
  role: AgentMessageRole;
  content: string;
  thinking?: string;
  thinkingDuration?: number;
  status: AgentMessageStatus;
  toolCalls?: Array<AgentToolCall>;
  toolCallId?: string;
  timestamp: number;
  compaction?: CompactionMarker;
  compactionInProgress?: boolean;
  preparingInProgress?: boolean;
};

export type AgentSessionStatus =
  'idle' | 'running' | 'waiting_confirmation' | 'blocked' | 'error' | 'stopped';

export type AgentSessionStopReason =
  'iteration_cap' | 'wall_clock_budget' | 'token_budget' | 'llm_error';

export type AgentSession = {
  providerUsage?: import('@/datasources/agentApi').ProviderUsage;
  outputTruncated?: boolean;
  id: string;
  title: string; // from backend
  title_customized: boolean;
  pinned_at: number | null;
  archived_at: number | null;
  sources: SessionSource[]; // ordered snapshots; records are permanent once added
  permissionsMode: PermissionsMode; // session-level — applies uniformly to all sources
  messages: Array<AgentMessage>;
  status: AgentSessionStatus;
  stopReason?: AgentSessionStopReason;
  stopMessage?: string;
  updated_at: number; // from backend AgentSession
  created_at: number; // from backend AgentSession
  model_id: string | null; // from backend agent_sessions.model_id
};

export type ConfirmationRule = {
  id?: string; // optional — backend generates ID on create, present when loaded from DB
  sessionId: string; // scoped to a session, not a source
  toolName: string; // bare tool name without alias prefix
  action: 'allow_always' | 'deny_always';
};

// ── Alias derivation ─────────────────────────────────────────────────────────

export const toAlias = (name: string): string => {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 24);
  return slug || 'source';
};

export const attachSourceToSession = (
  session: AgentSession,
  source: AttachedSource,
  permissionsMode: SourcePermissionsMode = 'inherit',
): AgentSession => {
  const existingAliases = session.sources.map(s => s.alias);
  const base = toAlias(source.name);
  let alias = base;
  let n = 2;
  while (existingAliases.includes(alias)) alias = `${base}_${n++}`;

  const databaseType =
    source.kind === 'database' ? source.databaseType : (source as FileSource).fileType;

  const permissions: DataSourcePermissions =
    source.kind === 'database'
      ? { ...(source as DatabaseSource).permissions }
      : {
          read: true,
          create: false,
          update: false,
          delete: false,
        };

  const snapshot: SessionSource = {
    sourceId: source.sourceId,
    alias,
    kind: source.kind,
    databaseType,
    permissions,
    permissionsMode,
  };

  return { ...session, sources: [...session.sources, snapshot] };
};

// ── Hydration ────────────────────────────────────────────────────────────────

const dedupAdjacentCompactions = (messages: AgentMessage[]): AgentMessage[] => {
  // Keep only the last compaction marker (robust against non-deterministic ordering).
  let found = false;
  return messages.reduceRight((acc, m) => {
    if (!m.compaction || !found) {
      if (m.compaction) found = true;
      acc.unshift(m);
    }
    return acc;
  }, [] as AgentMessage[]);
};

const TOOL_RESULT_PREVIEW_CHARS = 200;

const hydrateMessage = (m: BackendAgentMessage): AgentMessage => {
  const base = {
    id: m.id,
    role: m.role as AgentMessageRole,
    status: 'done' as AgentMessageStatus,
    timestamp: m.created_at,
  };

  if (m.role === 'system') {
    try {
      const parsed = JSON.parse(m.content) as {
        _compact_boundary?: boolean;
        summary?: string;
        pre_tokens?: number;
        post_tokens?: number;
        trigger?: string;
      };
      if (parsed?._compact_boundary) {
        const trigger: CompactionMarker['trigger'] =
          parsed.trigger === 'manual' ? 'manual' : 'auto';
        return {
          ...base,
          content: '',
          compaction: {
            summary: parsed.summary ?? '',
            preTokens: parsed.pre_tokens ?? 0,
            postTokens: parsed.post_tokens ?? 0,
            trigger,
          },
        };
      }
    } catch {
      return { ...base, content: m.content };
    }
    return { ...base, content: m.content };
  }

  if (m.role === 'tool') {
    try {
      const parsed = JSON.parse(m.content) as { content?: string; tool_call_id?: string };
      return { ...base, content: parsed.content ?? m.content, toolCallId: parsed.tool_call_id };
    } catch {
      return { ...base, content: m.content };
    }
  }

  if (m.role === 'user') {
    return { ...base, content: m.content };
  }

  try {
    const parsed = JSON.parse(m.content) as {
      content?: string | null;
      thinking?: string | null;
      tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> | null;
    };
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      ('content' in parsed || 'thinking' in parsed || 'tool_calls' in parsed)
    ) {
      const toolCalls: AgentToolCall[] =
        m.tool_calls?.map(tc => ({
          id: tc.id,
          toolName: tc.tool_name,
          args: parseToolArguments(tc.arguments),
          status:
            tc.status === 'completed'
              ? 'done'
              : tc.status === 'failed' && tc.result
                ? 'error'
                : tc.status === 'denied'
                  ? 'denied'
                  : 'interrupted',
          result: tc.result?.slice(0, TOOL_RESULT_PREVIEW_CHARS) ?? undefined,
          ...(tc.result && tc.result.length > TOOL_RESULT_PREVIEW_CHARS
            ? { resultTruncated: true, resultFullLength: tc.result.length }
            : {}),
          denial: tc.denial ?? undefined,
          riskLevel:
            tc.denial?.action === 'manage' || tc.denial?.action === 'delete'
              ? 'destructive'
              : 'elevated',
          requiresConfirmation: false,
        })) ??
        (parsed.tool_calls ?? []).map(tc => ({
          id: tc.id,
          toolName: tc.function?.name ?? '',
          args: parseToolArguments(tc.function?.arguments ?? '{}'),
          status: 'interrupted' as AgentToolCallStatus,
          riskLevel: 'safe' as RiskLevel,
          requiresConfirmation: false,
        }));
      return {
        ...base,
        content: parsed.content ?? '',
        thinking: parsed.thinking ?? undefined,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      };
    }
  } catch {
    const isLlmError = m.role === 'assistant' && m.content.startsWith('LLM HTTP ');
    return { ...base, status: isLlmError ? 'error' : 'done', content: m.content };
  }
  const isLlmError = m.role === 'assistant' && m.content.startsWith('LLM HTTP ');
  return { ...base, status: isLlmError ? 'error' : 'done', content: m.content };
};

// ── Store ────────────────────────────────────────────────────────────────────

export type SessionProgressPhase =
  'idle' | 'preparing' | 'iterating' | 'waiting_llm' | 'compacting';
export type SessionProgress = {
  phase: SessionProgressPhase;
  iter?: number;
  maxIter?: number;
  updatedAt: number;
};

export const useDataStudioStore = defineStore('dataStudio', {
  state: (): {
    attachedSources: Array<AttachedSource>;
    sessions: Array<AgentSession>;
    activeSessionId: string | undefined;
    sidebarSessionId: string | undefined;
    sidebarOpen: boolean;
    // Session-only sidebar search state; DataStudio has keepAlive: false so it must live here
    // to survive nav switches (intentionally excluded from persist.pick).
    sidebarSearchOpen: boolean;
    sidebarSearchQuery: string;
    confirmationRules: Array<ConfirmationRule>;
    toolResultFullBodies: Record<string, string>;
    sessionErrors: Record<string, string>;
    sessionProgress: Record<string, SessionProgress>;
    sessionHistoryRevision: number;
    navHistory: SessionNavHistory;
  } => ({
    attachedSources: [],
    sessions: [],
    activeSessionId: undefined,
    sidebarSessionId: undefined,
    sidebarOpen: true,
    sidebarSearchOpen: false,
    sidebarSearchQuery: '',
    confirmationRules: [],
    toolResultFullBodies: {},
    sessionErrors: {},
    sessionProgress: {},
    sessionHistoryRevision: 0,
    navHistory: createSessionNavHistory(),
  }),
  persist: {
    pick: ['activeSessionId', 'sidebarSessionId', 'sidebarOpen'],
  },
  getters: {
    activeSession(state): AgentSession | undefined {
      return state.sessions.find(s => s.id === state.activeSessionId);
    },
    canNavigateBack(state): boolean {
      return canGoBack(state.navHistory);
    },
    canNavigateForward(state): boolean {
      return canGoForward(state.navHistory);
    },
    getSessionProgress: state => {
      return (sessionId: string): SessionProgress | undefined => {
        return state.sessionProgress[sessionId];
      };
    },
  },
  actions: {
    // ── Attached source management ──────────────────────────────────────────

    async addAttachedSource(source: AttachedSource): Promise<boolean> {
      const exists = this.attachedSources.some(s => s.sourceId === source.sourceId);
      if (exists) return false;

      await saveAttachedSource({
        id: source.sourceId,
        kind: source.kind,
        alias: source.name,
        name: source.name,
        database_type: source.kind === 'database' ? (source as DatabaseSource).databaseType : null,
        file_type: source.kind === 'file' ? (source as FileSource).fileType : null,
        file_path: source.kind === 'file' ? (source as FileSource).filePath : null,
        connection_id: source.kind === 'database' ? (source as DatabaseSource).connectionId : null,
        created_at: Date.now(),
        updated_at: Date.now(),
      });

      this.attachedSources = [...this.attachedSources, source];
      return true;
    },

    async updateAttachedSource(
      sourceId: string,
      patch: Partial<Omit<AttachedSource, 'sourceId' | 'kind'>>,
    ) {
      this.attachedSources = this.attachedSources.map(s =>
        s.sourceId === sourceId ? ({ ...s, ...patch } as AttachedSource) : s,
      );
      const updated = this.attachedSources.find(s => s.sourceId === sourceId);
      if (updated) {
        await saveAttachedSource({
          id: updated.sourceId,
          kind: updated.kind,
          alias: updated.name,
          name: updated.name,
          database_type:
            updated.kind === 'database' ? (updated as DatabaseSource).databaseType : null,
          file_type: updated.kind === 'file' ? (updated as FileSource).fileType : null,
          file_path: updated.kind === 'file' ? (updated as FileSource).filePath : null,
          connection_id:
            updated.kind === 'database' ? (updated as DatabaseSource).connectionId : null,
          created_at: undefined, // preserve existing DB value
          updated_at: Date.now(),
        });
      }
    },

    async removeAttachedSource(sourceId: string) {
      this.attachedSources = this.attachedSources.filter(s => s.sourceId !== sourceId);
      await deleteAttachedSource(sourceId);
    },

    getAttachedSourceById(sourceId: string): AttachedSource | undefined {
      return this.attachedSources.find(s => s.sourceId === sourceId);
    },

    async loadAttachedSourcesFromDb(): Promise<void> {
      const rows = await loadAttachedSources();
      this.attachedSources = rows.map(row => {
        const base = {
          sourceId: row.id,
          name: row.name ?? '',
        };
        if (row.kind === 'database') {
          return {
            ...base,
            kind: 'database' as const,
            connectionId: row.connection_id ?? 0,
            databaseType: (row.database_type ?? 'ELASTICSEARCH') as DatabaseSource['databaseType'],
            permissions: { read: true, create: false, update: false, delete: false },
          } as DatabaseSource;
        }
        return {
          ...base,
          kind: 'file' as const,
          fileType: (row.file_type ?? 'json') as FileSource['fileType'],
          filePath: row.file_path ?? '',
          permissions: { read: true },
        } as FileSource;
      });
    },

    // ── Backward compat: create a DatabaseSource from a connectionId + Connection ──
    async addDatabaseSourceFromConnection(params: {
      connectionId: number;
      name: string;
      databaseType: 'ELASTICSEARCH' | 'OPENSEARCH' | 'EASYSEARCH' | 'DYNAMODB' | 'MONGODB';
      permissions: DataSourcePermissions;
    }): Promise<DatabaseSource> {
      const existing = this.attachedSources.find(
        s => s.kind === 'database' && (s as DatabaseSource).connectionId === params.connectionId,
      ) as DatabaseSource | undefined;
      if (existing) {
        const updated = { ...existing, permissions: params.permissions };
        this.attachedSources = this.attachedSources.map(s =>
          s.sourceId === existing.sourceId ? updated : s,
        );
        return updated;
      }

      const source: DatabaseSource = {
        kind: 'database',
        sourceId: ulid(),
        connectionId: params.connectionId,
        name: params.name,
        databaseType: params.databaseType,
        permissions: params.permissions,
      };
      this.attachedSources = [...this.attachedSources, source];
      await saveAttachedSource({
        id: source.sourceId,
        kind: 'database',
        alias: source.name,
        name: source.name,
        database_type: source.databaseType,
        file_type: null,
        file_path: null,
        connection_id: source.connectionId,
        created_at: Date.now(),
        updated_at: Date.now(),
      });
      return source;
    },

    // ── Session source management ────────────────────────────────────────────

    async persistSessionSourceChange(
      sessionId: string,
      transform: (session: AgentSession) => AgentSession,
    ): Promise<boolean> {
      return persistSessionChange(async () => {
        const session = this.sessions.find(s => s.id === sessionId);
        if (!session) return false;
        const updated = transform(session);
        await updateSessionMeta(
          sessionId,
          JSON.stringify(updated.sources),
          updated.permissionsMode,
        );
        this.sessions = this.sessions.map(s =>
          s.id === sessionId
            ? { ...s, sources: updated.sources, permissionsMode: updated.permissionsMode }
            : s,
        );
        return true;
      });
    },

    async attachSourceToActiveSession(
      source: AttachedSource,
      mode: SourcePermissionsMode = 'inherit',
    ): Promise<boolean> {
      const sessionId = this.activeSessionId;
      if (!sessionId) return false;
      return this.persistSessionSourceChange(sessionId, session =>
        attachSourceToSession(session, source, mode),
      );
    },

    async detachSourceFromSession(sessionId: string, sourceId: string) {
      return this.persistSessionSourceChange(sessionId, session => ({
        ...session,
        sources: session.sources.map(s =>
          s.sourceId === sourceId ? { ...s, detached: true, detachedAt: Date.now() } : s,
        ),
      }));
    },

    async setSessionPermissionsMode(sessionId: string, mode: PermissionsMode) {
      return this.persistSessionSourceChange(sessionId, session => ({
        ...session,
        permissionsMode: mode,
      }));
    },

    async updateSessionSourcePermissions(
      sessionId: string,
      sourceId: string,
      permissions: DataSourcePermissions,
    ) {
      return this.persistSessionSourceChange(sessionId, session => ({
        ...session,
        sources: session.sources.map(s =>
          s.sourceId === sourceId ? { ...s, permissions, permissionsMode: 'custom' as const } : s,
        ),
      }));
    },

    async updateSessionSourceMode(
      sessionId: string,
      sourceId: string,
      mode: SourcePermissionsMode,
    ) {
      return this.persistSessionSourceChange(sessionId, session => ({
        ...session,
        sources: session.sources.map(s =>
          s.sourceId === sourceId ? { ...s, permissionsMode: mode } : s,
        ),
      }));
    },

    // ── One-time migration from localStorage to SQLite ─────────────────────

    async migrateFromLocalStorage(): Promise<void> {
      try {
        const raw = localStorage.getItem('dataStudio');
        if (!raw) return;
        const parsed = JSON.parse(raw);
        const hasMeta = parsed?.sessionMeta && Object.keys(parsed.sessionMeta).length > 0;
        const hasRules = parsed?.confirmationRules?.length > 0;
        const hasSources = parsed?.attachedSources?.length > 0;
        if (!hasMeta && !hasRules && !hasSources) return;

        await migrateSessionMetadata(
          JSON.stringify(parsed.sessionMeta ?? {}),
          JSON.stringify(parsed.confirmationRules ?? []),
          JSON.stringify(parsed.attachedSources ?? []),
        );

        const state = { ...parsed };
        delete state.sessionMeta;
        delete state.confirmationRules;
        delete state.attachedSources;
        localStorage.setItem('dataStudio', JSON.stringify(state));

        await this.loadAttachedSourcesFromDb();
      } catch (e) {
        console.error('[migrateFromLocalStorage] Migration failed:', e);
      }
    },

    // ── Session lifecycle ────────────────────────────────────────────────────

    setSidebarOpen(open: boolean) {
      this.sidebarOpen = open;
      if (!open) {
        this.sidebarSearchOpen = false;
        this.sidebarSearchQuery = '';
      }
    },

    toggleSidebar() {
      this.setSidebarOpen(!this.sidebarOpen);
    },

    setSidebarSearchOpen(open: boolean) {
      this.sidebarSearchOpen = open;
      if (!open) {
        this.sidebarSearchQuery = '';
      }
    },

    async createSession(
      initialSources: SessionSource[] = [],
      permissionsMode: PermissionsMode = 'Ask',
      setActive = true,
      title?: string,
    ): Promise<string> {
      const explicitTitle = typeof title === 'string' ? title.trim() : '';
      const hasExplicitTitle = explicitTitle.length > 0;
      const sourcesJson = JSON.stringify(initialSources);
      const backend = await createAgentSession(
        explicitTitle,
        sourcesJson,
        permissionsMode,
        null,
        hasExplicitTitle,
      );
      const newSession: AgentSession = {
        id: backend.id,
        title: backend.title,
        title_customized: Boolean(backend.title_customized),
        pinned_at: backend.pinned_at ?? null,
        archived_at: backend.archived_at ?? null,
        sources: initialSources,
        permissionsMode,
        messages: [],
        status: 'idle',
        updated_at: backend.updated_at,
        created_at: backend.created_at,
        model_id: backend.model_id,
      };
      this.sessionHistoryRevision += 1;
      this.sessions = [...this.sessions, newSession];
      if (setActive) {
        this.activeSessionId = backend.id;
        this.navHistory = pushSessionNav(this.navHistory, backend.id, { replaceEmpty: true });
      }
      return backend.id;
    },

    setActiveSession(sessionId: string) {
      this.activeSessionId = sessionId;
      this.navHistory = pushSessionNav(this.navHistory, sessionId);
    },

    navigateBack(): string | undefined {
      const result = stepSessionNav(this.navHistory, -1);
      if (result.targetId === undefined) return undefined;
      this.navHistory = result.history;
      this.activeSessionId = result.targetId;
      return result.targetId;
    },

    navigateForward(): string | undefined {
      const result = stepSessionNav(this.navHistory, 1);
      if (result.targetId === undefined) return undefined;
      this.navHistory = result.history;
      this.activeSessionId = result.targetId;
      return result.targetId;
    },

    async getOrCreateSession(sourcesToAttach: AttachedSource[] = []): Promise<string> {
      // Reuse the active session if it exists and is not archived
      if (
        this.activeSessionId &&
        this.sessions.some(s => s.id === this.activeSessionId && s.archived_at == null)
      ) {
        return this.activeSessionId;
      }

      const initialSession: AgentSession = {
        id: '',
        title: '',
        title_customized: false,
        pinned_at: null,
        archived_at: null,
        sources: [],
        permissionsMode: 'Ask',
        messages: [],
        status: 'idle',
        updated_at: 0,
        created_at: 0,
        model_id: null,
      };
      const withSources = sourcesToAttach.reduce(
        (acc, source) => attachSourceToSession(acc, source),
        initialSession,
      );

      return this.createSession(withSources.sources);
    },

    async getOrCreateSidebarSession(): Promise<string> {
      if (
        this.sidebarSessionId &&
        this.sessions.some(s => s.id === this.sidebarSessionId && s.archived_at == null)
      ) {
        return this.sidebarSessionId;
      }
      const id = await this.createSession([], 'Ask', false);
      this.sidebarSessionId = id;
      return id;
    },

    // ── Message management ───────────────────────────────────────────────────

    addMessage(sessionId: string, message: AgentMessage) {
      const bumpActivity = !message.preparingInProgress && !message.compactionInProgress;
      this.sessions = this.sessions.map(s =>
        s.id === sessionId
          ? {
              ...s,
              ...(message.role === 'user'
                ? { providerUsage: undefined, outputTruncated: false }
                : {}),
              messages: [...s.messages, message],
              updated_at: bumpActivity ? Math.max(s.updated_at, message.timestamp) : s.updated_at,
            }
          : s,
      );
    },

    discardUnsentMessage(sessionId: string, messageId: string, previousUpdatedAt: number) {
      this.sessions = this.sessions.map(session => {
        if (session.id !== sessionId) return session;
        const unsent = session.messages.find(message => message.id === messageId);
        if (!unsent) return session;
        const messages = session.messages.filter(message => message.id !== messageId);
        const updatedAt =
          session.updated_at === unsent.timestamp
            ? messages.reduce(
                (latest, message) =>
                  message.preparingInProgress || message.compactionInProgress
                    ? latest
                    : Math.max(latest, message.timestamp),
                previousUpdatedAt,
              )
            : session.updated_at;
        return { ...session, messages, updated_at: updatedAt };
      });
    },

    updateStreamingContent(sessionId: string, messageId: string, chunk: string) {
      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          messages: s.messages.map(m =>
            m.id === messageId ? { ...m, content: m.content + chunk } : m,
          ),
        };
      });
    },

    updateStreamingThinking(sessionId: string, messageId: string, chunk: string) {
      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          messages: s.messages.map(m =>
            m.id === messageId ? { ...m, thinking: (m.thinking ?? '') + chunk } : m,
          ),
        };
      });
    },

    setMessageStatus(sessionId: string, messageId: string, status: AgentMessageStatus) {
      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          messages: s.messages.map(m => {
            if (m.id !== messageId) return m;
            const thinkingDuration =
              status === 'done' && m.thinking && m.status === 'streaming'
                ? Math.round((Date.now() - m.timestamp) / 1000)
                : m.thinkingDuration;
            return { ...m, status, thinkingDuration };
          }),
        };
      });
    },

    setMessageToolCalls(sessionId: string, messageId: string, toolCalls: Array<AgentToolCall>) {
      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          messages: s.messages.map(m => (m.id === messageId ? { ...m, toolCalls } : m)),
        };
      });
    },

    removeOrphanedStreamingMessages(sessionId: string, finalizedMessageId: string) {
      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          messages: s.messages.filter(
            m =>
              !(m.role === 'assistant' && m.status === 'streaming' && m.id !== finalizedMessageId),
          ),
        };
      });
    },

    updateToolCallStatus(
      sessionId: string,
      messageId: string,
      toolCallId: string,
      status: AgentToolCallStatus,
      result?: string,
      durationMs?: number,
    ) {
      let storedResult = result;
      let resultTruncated = false;
      let resultFullLength: number | undefined;
      if (result !== undefined && result.length > TOOL_RESULT_PREVIEW_CHARS) {
        this.toolResultFullBodies = { ...this.toolResultFullBodies, [toolCallId]: result };
        storedResult = result.slice(0, TOOL_RESULT_PREVIEW_CHARS);
        resultTruncated = true;
        resultFullLength = result.length;
      } else if (result !== undefined) {
        const { [toolCallId]: _previous, ...remaining } = this.toolResultFullBodies;
        this.toolResultFullBodies = remaining;
      }
      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          messages: s.messages.map(m => {
            if (m.id !== messageId || !m.toolCalls) return m;
            return {
              ...m,
              toolCalls: m.toolCalls.map(tc => {
                if (tc.id !== toolCallId) return tc;
                return {
                  ...tc,
                  status,
                  retryProgress: undefined,
                  requiresConfirmation: status === 'pending',
                  ...(storedResult !== undefined
                    ? { result: storedResult, resultTruncated, resultFullLength }
                    : {}),
                  ...(durationMs !== undefined ? { durationMs } : {}),
                };
              }),
            };
          }),
        };
      });
    },

    insertCompactionMarker(sessionId: string, payload: CompactionMarkerInsertPayload) {
      const trigger: CompactionMarker['trigger'] = payload.trigger === 'manual' ? 'manual' : 'auto';
      const fallbackSummary =
        payload.fallback_keep_pairs != null
          ? `\n\nDeep compaction fallback applied (keep_pairs=${payload.fallback_keep_pairs}).`
          : '';
      const summary = `Compaction removed ${payload.removed_count} messages.${fallbackSummary}`;

      const marker: AgentMessage = {
        id: `compaction-${sessionId}-${Date.now()}`,
        role: 'system',
        content: '',
        status: 'done',
        timestamp: Date.now(),
        compaction: {
          summary,
          preTokens: payload.pre_tokens,
          postTokens: payload.post_tokens,
          trigger,
        },
      };

      this.sessions = this.sessions.map(s =>
        s.id === sessionId ? { ...s, messages: [...s.messages, marker] } : s,
      );
    },

    replaceCompactionInProgressWithMarker(
      sessionId: string,
      payload: CompactionMarkerInsertPayload,
    ) {
      const trigger: CompactionMarker['trigger'] = payload.trigger === 'manual' ? 'manual' : 'auto';
      const fallbackSummary =
        payload.fallback_keep_pairs != null
          ? `\n\nDeep compaction fallback applied (keep_pairs=${payload.fallback_keep_pairs}).`
          : '';
      const summary = `Compaction removed ${payload.removed_count} messages.${fallbackSummary}`;

      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        let found = false;
        const messages = s.messages.map(m => {
          if (m.id === `compacting-${sessionId}`) {
            found = true;
            return {
              ...m,
              id: `compaction-${sessionId}-${Date.now()}`,
              compactionInProgress: false,
              status: 'done' as AgentMessageStatus,
              compaction: {
                summary,
                preTokens: payload.pre_tokens,
                postTokens: payload.post_tokens,
                trigger,
              },
            };
          }
          return m;
        });

        if (!found) {
          messages.push({
            id: `compaction-${sessionId}-${Date.now()}`,
            role: 'system',
            content: '',
            status: 'done',
            timestamp: Date.now(),
            compaction: {
              summary,
              preTokens: payload.pre_tokens,
              postTokens: payload.post_tokens,
              trigger,
            },
          });
        }
        return { ...s, messages };
      });
    },

    getToolResultFullBody(toolCallId: string): string | undefined {
      return this.toolResultFullBodies[toolCallId];
    },

    insertPreparingPlaceholder(sessionId: string) {
      const placeholderId = `preparing-${sessionId}`;
      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        if (s.messages.some(m => m.id === placeholderId)) return s;
        return {
          ...s,
          messages: [
            ...s.messages,
            {
              id: placeholderId,
              role: 'system' as AgentMessageRole,
              content: '',
              status: 'streaming' as AgentMessageStatus,
              timestamp: Date.now(),
              preparingInProgress: true,
            },
          ],
        };
      });
    },

    removePreparingPlaceholder(sessionId: string) {
      const placeholderId = `preparing-${sessionId}`;
      this.sessions = this.sessions.map(s => {
        if (s.id !== sessionId) return s;
        if (!s.messages.some(m => m.id === placeholderId)) return s;
        return { ...s, messages: s.messages.filter(m => m.id !== placeholderId) };
      });
    },

    setSessionProgress(sessionId: string, partial: Partial<Omit<SessionProgress, 'updatedAt'>>) {
      const existing = this.sessionProgress[sessionId];
      this.sessionProgress = {
        ...this.sessionProgress,
        [sessionId]: {
          ...existing,
          ...partial,
          updatedAt: Date.now(),
        } as SessionProgress,
      };
    },

    clearSessionProgress(sessionId: string) {
      const { [sessionId]: _removed, ...rest } = this.sessionProgress;
      this.sessionProgress = rest;
    },

    setSessionStatus(sessionId: string, status: AgentSessionStatus) {
      this.sessions = this.sessions.map(s => (s.id === sessionId ? { ...s, status } : s));
      if (status !== 'error') {
        const { [sessionId]: _removed, ...rest } = this.sessionErrors;
        this.sessionErrors = rest;
      }
      if (status === 'idle' || status === 'stopped' || status === 'error') {
        this.clearSessionProgress(sessionId);
        this.removePreparingPlaceholder(sessionId);
      }
      updateSessionStatus(sessionId, status === 'stopped' ? 'idle' : status).catch(() => undefined);
    },

    setSessionError(sessionId: string, error: string) {
      this.sessionErrors = { ...this.sessionErrors, [sessionId]: error };
    },

    clearSessionError(sessionId: string) {
      const { [sessionId]: _removed, ...rest } = this.sessionErrors;
      this.sessionErrors = rest;
    },

    getSessionError(sessionId: string): string | undefined {
      return this.sessionErrors[sessionId];
    },

    setSessionStopped(sessionId: string, reason: AgentSessionStopReason, message: string) {
      this.sessions = this.sessions.map(s =>
        s.id === sessionId
          ? {
              ...s,
              status: 'stopped' as AgentSessionStatus,
              stopReason: reason,
              stopMessage: message,
            }
          : s,
      );
      this.clearSessionProgress(sessionId);
      updateSessionStatus(sessionId, 'idle').catch(() => undefined);
    },

    setProviderUsage(sessionId: string, usage: AgentSession['providerUsage']) {
      this.sessions = this.sessions.map(s =>
        s.id === sessionId ? { ...s, providerUsage: usage } : s,
      );
    },

    markOutputTruncated(sessionId: string) {
      this.sessions = this.sessions.map(s =>
        s.id === sessionId ? { ...s, outputTruncated: true } : s,
      );
    },

    clearSessionStop(sessionId: string) {
      this.sessions = this.sessions.map(s =>
        s.id === sessionId
          ? {
              ...s,
              status: s.status === 'stopped' ? 'idle' : s.status,
              outputTruncated: false,
              stopReason: undefined,
              stopMessage: undefined,
            }
          : s,
      );
    },

    async setSessionModelId(sessionId: string, modelId: string | null) {
      this.sessions = this.sessions.map(s =>
        s.id === sessionId && s.model_id !== modelId
          ? { ...s, model_id: modelId, providerUsage: undefined, outputTruncated: false }
          : s,
      );
      await updateSessionMeta(sessionId, undefined, undefined, modelId);
      this.sessionHistoryRevision += 1;
    },

    cacheSessionToolResults(messages: BackendAgentMessage[]) {
      this.toolResultFullBodies = {
        ...this.toolResultFullBodies,
        ...Object.fromEntries(
          messages.flatMap(message =>
            (message.tool_calls ?? []).flatMap(call =>
              call.result && call.result.length > TOOL_RESULT_PREVIEW_CHARS
                ? [[call.id, call.result]]
                : [],
            ),
          ),
        ),
      };
    },

    async reloadSessionMessages(sessionId: string) {
      const backendMessages = await loadSessionMessages(sessionId).catch(
        () => [] as BackendAgentMessage[],
      );
      this.cacheSessionToolResults(backendMessages);
      const existing = this.sessions.find(s => s.id === sessionId)?.messages ?? [];
      const existingById = new Map(existing.map(m => [m.id, m]));
      const messages: Array<AgentMessage> = dedupAdjacentCompactions(
        backendMessages.map(msg => {
          const hydrated = hydrateMessage(msg);
          const inMemory = existingById.get(hydrated.id);
          if (!inMemory) return hydrated;
          return {
            ...hydrated,
            toolCalls: hydrated.toolCalls ?? inMemory.toolCalls,
            status: inMemory.status ?? hydrated.status,
          };
        }),
      );
      this.sessions = this.sessions.map(s => (s.id === sessionId ? { ...s, messages } : s));
    },

    // ── Confirmation rules ───────────────────────────────────────────────────

    async loadConfirmationRulesFromDb(sessionId: string): Promise<void> {
      const rows = await loadConfirmationRules(sessionId);
      const sessionRules = rows.map(row => ({
        id: row.id,
        sessionId: row.session_id,
        toolName: row.tool_name,
        action: row.action as 'allow_always' | 'deny_always',
      }));
      // Merge: keep rules for other sessions, replace rules for this session
      this.confirmationRules = [
        ...this.confirmationRules.filter(r => r.sessionId !== sessionId),
        ...sessionRules,
      ];
    },

    findConfirmationRule(sessionId: string, toolName: string): ConfirmationRule | undefined {
      return this.confirmationRules.find(r => r.sessionId === sessionId && r.toolName === toolName);
    },

    async addConfirmationRule(rule: ConfirmationRule): Promise<void> {
      await saveConfirmationRule(rule.sessionId, rule.toolName, rule.action);
      await this.loadConfirmationRulesFromDb(rule.sessionId);
    },

    async removeConfirmationRule(id: string): Promise<void> {
      await deleteConfirmationRule(id);
      this.confirmationRules = this.confirmationRules.filter(r => r.id !== id);
    },

    // ── Session CRUD ─────────────────────────────────────────────────────────

    async clearSession(sessionId: string) {
      await clearAgentSessionMessages(sessionId);
      this.sessionHistoryRevision += 1;
      const session = this.sessions.find(s => s.id === sessionId);
      const toolCallIds = (session?.messages ?? []).flatMap(m =>
        (m.toolCalls ?? []).map(tc => tc.id),
      );
      const now = Date.now();
      this.sessions = this.sessions.map(s =>
        s.id === sessionId
          ? {
              ...s,
              messages: [],
              providerUsage: undefined,
              outputTruncated: false,
              status: 'idle',
              updated_at: now,
              title: s.title_customized ? s.title : '',
            }
          : s,
      );
      this.clearSessionError(sessionId);
      if (toolCallIds.length > 0) {
        const next = { ...this.toolResultFullBodies };
        toolCallIds.forEach(id => delete next[id]);
        this.toolResultFullBodies = next;
      }
    },

    async renameSession(sessionId: string, rawTitle: string, customized = true): Promise<boolean> {
      const session = this.sessions.find(s => s.id === sessionId);
      if (!session) return false;
      if (!customized && session.title_customized) return false;

      const nextTitle = customized ? normalizeCustomTitle(rawTitle) : rawTitle.trim();
      if (!nextTitle) return false;

      await renameAgentSession(sessionId, nextTitle, customized);
      const current = this.sessions.find(s => s.id === sessionId);
      if (!current || (!customized && current.title_customized)) return false;
      this.sessionHistoryRevision += 1;
      this.sessions = this.sessions.map(s =>
        s.id === sessionId
          ? {
              ...s,
              title: nextTitle,
              title_customized: customized ? true : s.title_customized,
            }
          : s,
      );
      return true;
    },

    async togglePinSession(sessionId: string): Promise<boolean> {
      const session = this.sessions.find(s => s.id === sessionId);
      if (!session || session.archived_at != null) return false;

      const nextPinned = session.pinned_at == null;
      const pinnedAt = await setSessionPinned(sessionId, nextPinned);
      this.sessionHistoryRevision += 1;
      this.sessions = this.sessions.map(s =>
        s.id === sessionId && s.archived_at == null ? { ...s, pinned_at: pinnedAt } : s,
      );
      return nextPinned;
    },

    async archiveSession(sessionId: string): Promise<void> {
      const session = this.sessions.find(s => s.id === sessionId);
      if (!session) return;

      const archivedAt = await setSessionArchived(sessionId, true);
      this.sessionHistoryRevision += 1;
      this.sessions = this.sessions.map(s =>
        s.id === sessionId
          ? {
              ...s,
              archived_at: archivedAt,
              pinned_at: null,
              status:
                s.status === 'running' || s.status === 'waiting_confirmation' ? 'idle' : s.status,
            }
          : s,
      );
      this.clearSessionProgress(sessionId);
      this.removePreparingPlaceholder(sessionId);
      if (this.activeSessionId === sessionId) {
        this.activeSessionId = pickNextActiveSessionId(this.sessions, sessionId);
        if (this.activeSessionId !== undefined) {
          this.navHistory = pushSessionNav(this.navHistory, this.activeSessionId);
        }
      }
      if (this.sidebarSessionId === sessionId) {
        this.sidebarSessionId = undefined;
      }
    },

    async unarchiveSession(sessionId: string): Promise<void> {
      const session = this.sessions.find(s => s.id === sessionId);
      if (!session) return;

      await setSessionArchived(sessionId, false);
      this.sessionHistoryRevision += 1;
      this.sessions = this.sessions.map(s =>
        s.id === sessionId ? { ...s, archived_at: null } : s,
      );
    },

    async purgeExpiredArchivedSessions(retentionDays: number): Promise<string[]> {
      if (retentionDays <= 0) return [];
      const purgedIds = await invokePurgeExpiredArchivedSessions(retentionDays);
      if (purgedIds.length === 0) return [];

      this.sessionHistoryRevision += 1;
      const purgedSet = new Set(purgedIds);
      this.sessions = this.sessions.filter(s => !purgedSet.has(s.id));
      purgedIds.forEach(id => {
        this.clearSessionError(id);
        this.clearSessionProgress(id);
      });
      if (this.activeSessionId && purgedSet.has(this.activeSessionId)) {
        this.activeSessionId = pickNextActiveSessionId(this.sessions);
      }
      this.navHistory = pruneSessionNav(
        this.navHistory,
        new Set(this.sessions.map(s => s.id)),
        this.activeSessionId,
      );
      if (this.sidebarSessionId && purgedSet.has(this.sidebarSessionId)) {
        this.sidebarSessionId = undefined;
      }
      return purgedIds;
    },

    async loadSessions(): Promise<void> {
      const revision = this.sessionHistoryRevision;
      const backendSessions = await loadAgentSessions();
      const snapshots = await Promise.all(
        backendSessions.map(async (session: BackendAgentSession) => ({
          session,
          history: await loadSessionMessages(session.id).catch(() => [] as BackendAgentMessage[]),
        })),
      );
      if (revision !== this.sessionHistoryRevision) return this.loadSessions();

      const loaded = snapshots.map(({ session: s, history }) => {
        this.cacheSessionToolResults(history);
        const messages: Array<AgentMessage> = dedupAdjacentCompactions(history.map(hydrateMessage));
        const sources: SessionSource[] = s.sources ? JSON.parse(s.sources) : [];
        return {
          id: s.id,
          title: s.title,
          title_customized: Boolean(s.title_customized),
          pinned_at: s.pinned_at ?? null,
          archived_at: s.archived_at ?? null,
          sources,
          permissionsMode: s.permissions_mode as PermissionsMode,
          messages,
          status: s.status as AgentSessionStatus,
          updated_at: s.updated_at,
          created_at: s.created_at,
          model_id: s.model_id ?? null,
        };
      });
      this.sessionHistoryRevision += 1;
      this.sessions = loaded;
      if (this.sessions.length > 0) {
        const stillValid =
          this.activeSessionId &&
          this.sessions.some(s => s.id === this.activeSessionId && s.archived_at == null);
        if (!stillValid) {
          this.activeSessionId = pickNextActiveSessionId(this.sessions);
        }
      } else {
        this.activeSessionId = undefined;
      }
      if (this.sidebarSessionId && !this.sessions.some(s => s.id === this.sidebarSessionId)) {
        this.sidebarSessionId = undefined;
      }
      this.navHistory = pruneSessionNav(
        this.navHistory,
        new Set(this.sessions.map(s => s.id)),
        this.activeSessionId,
      );
    },

    async removeSession(sessionId: string) {
      await deleteAgentSession(sessionId);
      this.sessionHistoryRevision += 1;
      this.sessions = this.sessions.filter(s => s.id !== sessionId);
      this.clearSessionError(sessionId);
      this.clearSessionProgress(sessionId);
      // confirmation_rules are CASCADE deleted by the DB — no cleanup needed
      if (this.activeSessionId === sessionId) {
        this.activeSessionId = pickNextActiveSessionId(this.sessions);
      }
      if (this.sidebarSessionId === sessionId) {
        this.sidebarSessionId = undefined;
      }
      this.navHistory = pruneSessionNav(
        this.navHistory,
        new Set(this.sessions.map(s => s.id)),
        this.activeSessionId,
      );
    },
  },
});
