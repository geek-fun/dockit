import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useDataStudioStore, type AgentSession } from '@/store/dataStudioStore';

const { mockCreate } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
}));
const { mockLoadSessions } = vi.hoisted(() => ({
  mockLoadSessions: vi.fn(),
}));
const { mockLoadMessages } = vi.hoisted(() => ({
  mockLoadMessages: vi.fn(),
}));
const { mockRename } = vi.hoisted(() => ({
  mockRename: vi.fn(),
}));
const { mockSetPinned } = vi.hoisted(() => ({
  mockSetPinned: vi.fn(),
}));
const { mockSetArchived } = vi.hoisted(() => ({
  mockSetArchived: vi.fn(),
}));
const { mockPurge } = vi.hoisted(() => ({
  mockPurge: vi.fn(),
}));
const { mockDelete } = vi.hoisted(() => ({
  mockDelete: vi.fn(),
}));
const { mockClear } = vi.hoisted(() => ({
  mockClear: vi.fn(),
}));

vi.mock('@/datasources/agentApi', () => ({
  createAgentSession: (...args: unknown[]) => mockCreate(...args),
  loadAgentSessions: (...args: unknown[]) => mockLoadSessions(...args),
  loadSessionMessages: (...args: unknown[]) => mockLoadMessages(...args),
  renameAgentSession: (...args: unknown[]) => mockRename(...args),
  setSessionPinned: (...args: unknown[]) => mockSetPinned(...args),
  setSessionArchived: (...args: unknown[]) => mockSetArchived(...args),
  purgeExpiredArchivedSessions: (...args: unknown[]) => mockPurge(...args),
  deleteAgentSession: (...args: unknown[]) => mockDelete(...args),
  clearAgentSessionMessages: (...args: unknown[]) => mockClear(...args),
  updateSessionStatus: vi.fn().mockResolvedValue(undefined),
  updateSessionMeta: vi.fn().mockResolvedValue(undefined),
}));

const makeSession = (overrides: Partial<AgentSession> = {}): AgentSession => ({
  id: 's1',
  title: '',
  title_customized: false,
  pinned_at: null,
  archived_at: null,
  sources: [],
  permissionsMode: 'Ask',
  messages: [],
  status: 'idle',
  created_at: 1000,
  updated_at: 2000,
  model_id: null,
  ...overrides,
});

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mockLoadMessages.mockResolvedValue([]);
  mockRename.mockResolvedValue(undefined);
  mockDelete.mockResolvedValue(undefined);
  mockClear.mockResolvedValue(undefined);
});

describe('dataStudioStore conversation lifecycle', () => {
  it('scopes last-request metrics to the current model, turn and session', async () => {
    const store = useDataStudioStore();
    const usage = { input_tokens: 25, output_tokens: 8 };
    store.sessions = [
      makeSession({ model_id: 'first' }),
      makeSession({ id: 's2', providerUsage: usage, outputTruncated: true }),
    ];
    store.setProviderUsage('s1', usage);
    store.markOutputTruncated('s1');
    await store.setSessionModelId('s1', 'first');
    expect(store.sessions[0]).toMatchObject({ providerUsage: usage, outputTruncated: true });
    await store.setSessionModelId('s1', 'second');
    expect(store.sessions[0]).toMatchObject({ providerUsage: undefined, outputTruncated: false });
    store.setProviderUsage('s1', usage);
    store.markOutputTruncated('s1');
    const message = { id: 'a', content: 'test', timestamp: 1, status: 'done' as const };
    store.addMessage('s1', { ...message, role: 'assistant' });
    expect(store.sessions[0].providerUsage).toEqual(usage);
    store.addMessage('s1', { ...message, id: 'u', role: 'user' });
    expect(store.sessions[0]).toMatchObject({ providerUsage: undefined, outputTruncated: false });
    expect(store.sessions[1]).toMatchObject({ providerUsage: usage, outputTruncated: true });
  });

  it('dismisses a budget stop without changing active sessions', () => {
    const store = useDataStudioStore();
    store.sessions = [makeSession(), makeSession({ id: 's2', status: 'running' })];
    store.setSessionStopped('s1', 'token_budget', 'limit');
    store.clearSessionStop('s1');
    store.clearSessionStop('s2');
    expect(store.sessions[0]).toMatchObject({
      status: 'idle',
      stopReason: undefined,
      stopMessage: undefined,
    });
    expect(store.sessions[1].status).toBe('running');
  });

  it('replaces retry progress with the final tool output', () => {
    const store = useDataStudioStore();
    store.sessions = [makeSession()];
    store.addMessage('s1', {
      id: 'assistant',
      role: 'assistant',
      status: 'streaming',
      content: '',
      timestamp: 1,
      toolCalls: [
        {
          id: 'call',
          toolName: 'read',
          status: 'executing',
          args: {},
          riskLevel: 'safe',
          requiresConfirmation: false,
          retryProgress: 'retrying',
        },
      ],
    });
    store.updateToolCallStatus('s1', 'assistant', 'call', 'done', 'result');
    expect(store.sessions[0].messages[0].toolCalls?.[0]).toMatchObject({
      result: 'result',
      retryProgress: undefined,
      status: 'done',
    });
  });

  it('defaults sidebarOpen to true and supports toggling', () => {
    const store = useDataStudioStore();
    expect(store.sidebarOpen).toBe(true);
    store.toggleSidebar();
    expect(store.sidebarOpen).toBe(false);
    store.setSidebarOpen(true);
    expect(store.sidebarOpen).toBe(true);
  });

  it('creates new empty sessions with empty title and title_customized = false even when sources are attached', async () => {
    mockCreate.mockResolvedValueOnce({
      id: 'new-1',
      title: '',
      status: 'idle',
      sources: '[]',
      permissions_mode: 'Ask',
      model_id: null,
      created_at: 5000,
      updated_at: 5000,
      pinned_at: null,
      archived_at: null,
      title_customized: false,
    });

    const store = useDataStudioStore();
    const id = await store.createSession([
      {
        sourceId: 'src-1',
        alias: 'prod_es',
        kind: 'database',
        databaseType: 'ELASTICSEARCH',
        permissions: { read: true, create: false, update: false, delete: false },
        permissionsMode: 'inherit',
      },
    ]);

    expect(id).toBe('new-1');
    expect(mockCreate).toHaveBeenCalledWith('', expect.any(String), 'Ask', null, false);
    expect(store.sessions[0]).toMatchObject({
      id: 'new-1',
      title: '',
      title_customized: false,
      pinned_at: null,
      archived_at: null,
    });
  });

  it('syncs updated_at in memory when addMessage appends real messages', () => {
    const store = useDataStudioStore();
    store.sessions = [makeSession({ id: 's1', updated_at: 2000 })];

    store.addMessage('s1', {
      id: 'm1',
      role: 'user',
      content: 'Cluster health?',
      status: 'done',
      timestamp: 9500,
    });
    expect(store.sessions[0].updated_at).toBe(9500);

    // Compaction in-progress placeholder must not bump updated_at
    store.addMessage('s1', {
      id: 'compacting-s1',
      role: 'system',
      content: '',
      status: 'streaming',
      timestamp: 15000,
      compactionInProgress: true,
    });
    expect(store.sessions[0].updated_at).toBe(9500);
  });

  it('renames sessions without modifying updated_at and protects custom titles from auto-title', async () => {
    const store = useDataStudioStore();
    store.sessions = [makeSession({ id: 's1', title: '', updated_at: 2000 })];

    // Reject empty custom title
    expect(await store.renameSession('s1', '   ', true)).toBe(false);
    expect(mockRename).not.toHaveBeenCalled();

    // Auto-title works when not customized
    expect(await store.renameSession('s1', 'Slow query debug', false)).toBe(true);
    expect(mockRename).toHaveBeenCalledWith('s1', 'Slow query debug', false);
    expect(store.sessions[0].title).toBe('Slow query debug');
    expect(store.sessions[0].title_customized).toBe(false);
    expect(store.sessions[0].updated_at).toBe(2000);

    // Manual custom rename marks title_customized = true and preserves updated_at
    expect(await store.renameSession('s1', '  My   Pinned\nAudit  ', true)).toBe(true);
    expect(mockRename).toHaveBeenLastCalledWith('s1', 'My Pinned Audit', true);
    expect(store.sessions[0].title).toBe('My Pinned Audit');
    expect(store.sessions[0].title_customized).toBe(true);
    expect(store.sessions[0].updated_at).toBe(2000);

    // Subsequent auto-title is ignored
    mockRename.mockClear();
    expect(await store.renameSession('s1', 'Overwritten', false)).toBe(false);
    expect(mockRename).not.toHaveBeenCalled();
    expect(store.sessions[0].title).toBe('My Pinned Audit');
  });

  it('pins, unpins, archives (clearing pinned_at and switching active), and unarchives without changing updated_at', async () => {
    const store = useDataStudioStore();
    store.sessions = [
      makeSession({ id: 's1', updated_at: 3000, status: 'running' }),
      makeSession({ id: 's2', updated_at: 2500 }),
      makeSession({ id: 's3', updated_at: 4000, archived_at: 5000 }),
    ];
    store.activeSessionId = 's1';

    // Pin s1
    mockSetPinned.mockResolvedValueOnce(10_000);
    expect(await store.togglePinSession('s1')).toBe(true);
    expect(store.sessions[0].pinned_at).toBe(10_000);
    expect(store.sessions[0].updated_at).toBe(3000);

    // Cannot pin archived s3
    expect(await store.togglePinSession('s3')).toBe(false);

    // The native archive command owns cancellation. The store clears transient state.
    store.setSessionProgress('s1', { phase: 'preparing' });
    store.insertPreparingPlaceholder('s1');
    mockSetArchived.mockResolvedValueOnce(12_000);
    await store.archiveSession('s1');
    expect(mockSetArchived).toHaveBeenCalledWith('s1', true);
    expect(store.sessions[0].archived_at).toBe(12_000);
    expect(store.sessions[0].pinned_at).toBeNull();
    expect(store.sessions[0].updated_at).toBe(3000);
    expect(store.sessions[0].messages).toEqual([]);
    expect(store.getSessionProgress('s1')).toBeUndefined();
    expect(store.activeSessionId).toBe('s2');

    // Unarchive s1 preserves updated_at
    mockSetArchived.mockResolvedValueOnce(null);
    await store.unarchiveSession('s1');
    expect(store.sessions[0].archived_at).toBeNull();
    expect(store.sessions[0].updated_at).toBe(3000);
  });

  it('clears auto-derived titles on clearSession while preserving custom titles', async () => {
    const store = useDataStudioStore();
    store.sessions = [
      makeSession({ id: 'auto', title: 'Auto derived', title_customized: false }),
      makeSession({ id: 'custom', title: 'User named', title_customized: true }),
    ];

    await store.clearSession('auto');
    await store.clearSession('custom');

    expect(store.sessions[0].title).toBe('');
    expect(store.sessions[1].title).toBe('User named');
  });

  it('never auto-selects an archived session on loadSessions', async () => {
    mockLoadSessions.mockResolvedValueOnce([
      {
        id: 'arch-newest',
        title: 'Old archived',
        status: 'idle',
        sources: '[]',
        permissions_mode: 'Ask',
        model_id: null,
        created_at: 100,
        updated_at: 9999,
        pinned_at: null,
        archived_at: 8000,
        title_customized: true,
      },
      {
        id: 'active-1',
        title: 'Active chat',
        status: 'idle',
        sources: '[]',
        permissions_mode: 'Ask',
        model_id: null,
        created_at: 100,
        updated_at: 5000,
        pinned_at: null,
        archived_at: null,
        title_customized: false,
      },
    ]);

    const store = useDataStudioStore();
    store.activeSessionId = 'arch-newest';
    await store.loadSessions();

    expect(store.activeSessionId).toBe('active-1');
  });

  it('selects the next unarchived session after confirmed native deletion', async () => {
    const store = useDataStudioStore();
    store.sessions = [
      makeSession({ id: 's1', updated_at: 5000 }),
      makeSession({ id: 'arch', updated_at: 6000, archived_at: 7000 }),
      makeSession({ id: 's2', updated_at: 4000 }),
    ];
    store.activeSessionId = 's1';

    await store.removeSession('s1');

    expect(mockDelete).toHaveBeenCalledWith('s1');
    expect(store.activeSessionId).toBe('s2');
  });

  it('keeps the conversation and selection when native deletion fails', async () => {
    const store = useDataStudioStore();
    store.sessions = [makeSession()];
    store.activeSessionId = 's1';
    mockDelete.mockRejectedValueOnce(new Error('Database is read-only'));

    await expect(store.removeSession('s1')).rejects.toThrow('Database is read-only');
    expect(store.sessions.map(s => s.id)).toEqual(['s1']);
    expect(store.activeSessionId).toBe('s1');
  });

  it('keeps a manual title when the automatic rename resolves later', async () => {
    const store = useDataStudioStore();
    store.sessions = [makeSession()];
    let finishAutoRename!: () => void;
    mockRename.mockReturnValueOnce(
      new Promise<void>(resolve => {
        finishAutoRename = resolve;
      }),
    );

    const automaticRename = store.renameSession('s1', 'Auto title', false);
    await store.renameSession('s1', 'My title');
    finishAutoRename();

    await expect(automaticRename).resolves.toBe(false);
    expect(store.sessions[0]).toMatchObject({ title: 'My title', title_customized: true });
  });

  it('purges expired archived sessions and skips backend call when retentionDays is 0', async () => {
    const store = useDataStudioStore();
    store.sessions = [
      makeSession({ id: 'exp', archived_at: 100 }),
      makeSession({ id: 'keep', archived_at: null }),
    ];
    store.activeSessionId = 'exp';

    expect(await store.purgeExpiredArchivedSessions(0)).toEqual([]);
    expect(mockPurge).not.toHaveBeenCalled();

    mockPurge.mockResolvedValueOnce(['exp']);
    const purged = await store.purgeExpiredArchivedSessions(30);
    expect(purged).toEqual(['exp']);
    expect(store.sessions.map(s => s.id)).toEqual(['keep']);
    expect(store.activeSessionId).toBe('keep');
  });

  it('reloads the conversation list if its snapshot contains an archive purged during hydration', async () => {
    const store = useDataStudioStore();
    mockLoadSessions
      .mockResolvedValueOnce([
        {
          id: 'expired',
          title: 'Archived',
          status: 'idle',
          sources: '[]',
          permissions_mode: 'Ask',
          model_id: null,
          created_at: 100,
          updated_at: 200,
          archived_at: 300,
          pinned_at: null,
          title_customized: false,
        },
      ])
      .mockResolvedValueOnce([]);
    let finishHydration!: (_messages: unknown[]) => void;
    mockLoadMessages.mockReturnValueOnce(
      new Promise(resolve => {
        finishHydration = resolve;
      }),
    );

    const loading = store.loadSessions();
    await Promise.resolve();
    expect(mockLoadMessages).toHaveBeenCalledWith('expired');
    mockPurge.mockResolvedValueOnce(['expired']);
    await store.purgeExpiredArchivedSessions(30);
    finishHydration([]);
    await loading;

    expect(mockLoadSessions).toHaveBeenCalledTimes(2);
    expect(store.sessions).toEqual([]);
  });
});
