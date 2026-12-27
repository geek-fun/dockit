import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useDataStudioStore } from '@/store/dataStudioStore';
import { disposeAgentRuntime, initAgentRuntime } from '@/composables/agentRuntime';

const mockHandlers: Record<string, (_payload: any) => void> = vi.hoisted(() => ({}));
const mockCancel = vi.fn().mockResolvedValue(undefined);
const mockConfirm = vi.fn().mockResolvedValue(undefined);
let store: ReturnType<typeof useDataStudioStore>;
const session = () => store.sessions[0];
const calls = () => session().messages[0].toolCalls!;

vi.mock('@/datasources/agentApi', () => {
  const register = (name: string) => async (handler: (_payload: any) => void) => {
    mockHandlers[name] = handler;
    return () => undefined;
  };
  const api = {
    updateSessionStatus: vi.fn().mockResolvedValue(undefined),
    onAgentLoopCompacting: register('onAgentLoopCompacting'),
    onAgentLoopDelta: register('onAgentLoopDelta'),
    onAgentLoopDone: register('onAgentLoopDone'),
    onAgentLoopError: register('onAgentLoopError'),
    onAgentLoopIteration: register('onAgentLoopIteration'),
    onAgentLoopStepDone: register('onAgentLoopStepDone'),
    onAgentLoopBlocked: register('onAgentLoopBlocked'),
    onAgentLoopStopped: register('onAgentLoopStopped'),
    onAgentLoopSummaryInjected: register('onAgentLoopSummaryInjected'),
    onAgentLoopThinkingDelta: register('onAgentLoopThinkingDelta'),
    onAgentLoopToolCall: register('onAgentLoopToolCall'),
    onAgentLoopToolResult: register('onAgentLoopToolResult'),
    onAgentLoopWaitingLlm: register('onAgentLoopWaitingLlm'),
    onAgentLoopToolRetry: register('onAgentLoopToolRetry'),
    onAgentLoopUsage: register('onAgentLoopUsage'),
    onAgentOutputTruncated: register('onAgentOutputTruncated'),
    onAgentLoopWarning: register('onAgentLoopWarning'),
    cancelAgentLoop: (...args: unknown[]) => mockCancel(...args),
    confirmToolCall: (...args: unknown[]) => mockConfirm(...args),
  };
  return { ...api, agentApi: api };
});

const call = (confirmation_required?: boolean) => ({
  session_id: 'chat',
  tool_call_id: 'call',
  tool_name: 'update',
  arguments: { value: 1 },
  risk_level: 'elevated',
  confirmation_required,
});

describe('agent permission events', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setActivePinia(createPinia());
    store = useDataStudioStore();
    store.sessions = [
      {
        id: 'chat',
        title: '',
        title_customized: false,
        model_id: null,
        pinned_at: null,
        archived_at: null,
        created_at: 1,
        updated_at: 1,
        sources: [],
        permissionsMode: 'Auto',
        status: 'running',
        messages: [
          {
            id: 'assistant',
            role: 'assistant',
            status: 'streaming',
            content: '',
            timestamp: 1,
            toolCalls: [],
          },
        ],
      },
    ];
    vi.spyOn(store, 'updateToolCallStatus');
    vi.spyOn(store, 'clearSessionProgress');
    vi.spyOn(store, 'setSessionStatus');
    vi.spyOn(store, 'setMessageStatus');
    await initAgentRuntime();
  });
  afterEach(() => {
    disposeAgentRuntime();
    vi.useRealTimers();
  });

  it.each([true, false])(
    'does not time out a batched tool while a sibling waits or runs (confirmation=%s)',
    async manual => {
      mockHandlers.onAgentLoopToolCall(call(false));
      mockHandlers.onAgentLoopToolCall({ ...call(manual), tool_call_id: 'second' });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(store.updateToolCallStatus).not.toHaveBeenCalled();
      expect(mockCancel).not.toHaveBeenCalled();
      mockHandlers.onAgentLoopToolResult({ ...call(false), envelope: { summary: 'ok' } });
      expect(store.updateToolCallStatus).toHaveBeenCalledWith(
        'chat',
        'assistant',
        'call',
        'done',
        'ok',
        undefined,
      );
    },
  );

  it('reports a stalled confirmation and keeps its error after backend cancellation', async () => {
    mockConfirm.mockReturnValueOnce(new Promise(() => {}));
    mockHandlers.onAgentLoopToolCall(call(false));
    await vi.advanceTimersByTimeAsync(60_001);
    expect(store.updateToolCallStatus).toHaveBeenCalledWith(
      'chat',
      'assistant',
      'call',
      'error',
      expect.stringContaining('timed out'),
    );
    expect(mockCancel).toHaveBeenCalledWith('chat');
    mockHandlers.onAgentLoopStopped({ session_id: 'chat', reason: 'cancelled' });
    mockHandlers.onAgentLoopDone({ session_id: 'chat' });
    expect(session().status).toBe('error');
    expect(store.getSessionError('chat')).toContain('timed out');
    expect(calls()[0].status).toBe('error');
  });

  it.each([true, false])('surfaces a rejected automatic decision (allow=%s)', async allowed => {
    if (!allowed)
      store.confirmationRules = [{ sessionId: 'chat', toolName: 'update', action: 'deny_always' }];
    mockConfirm.mockRejectedValueOnce(new Error('IPC unavailable'));
    mockHandlers.onAgentLoopToolCall(call(false));
    await vi.advanceTimersByTimeAsync(0);
    expect(mockConfirm).toHaveBeenCalledWith('call', allowed);
    expect(store.getSessionError('chat')).toContain('IPC unavailable');
    expect(calls()[0]).toMatchObject({ status: 'error', result: 'IPC unavailable' });
    expect(session().status).toBe('error');
    expect(mockCancel).toHaveBeenCalledWith('chat');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['done', 'budget', 'result', 'reopened', 'disposed'])(
    'ignores a late decision failure after %s',
    async event => {
      let reject!: (_error: Error) => void;
      mockConfirm.mockReturnValueOnce(
        new Promise((_, fail) => {
          reject = fail;
        }),
      );
      mockHandlers.onAgentLoopToolCall(call(false));
      if (event === 'result')
        mockHandlers.onAgentLoopToolResult({ ...call(false), envelope: { summary: 'ok' } });
      if (event === 'reopened') mockHandlers.onAgentLoopToolCall(call(true));
      if (event === 'disposed') disposeAgentRuntime();
      if (event === 'budget')
        mockHandlers.onAgentLoopStopped({
          session_id: 'chat',
          reason: 'token_budget',
          message: 'limit',
        });
      if (event === 'done') mockHandlers.onAgentLoopDone({ session_id: 'chat' });
      expect(vi.getTimerCount()).toBe(0);
      reject(new Error('late rejection'));
      await vi.advanceTimersByTimeAsync(60_001);
      expect(mockCancel).not.toHaveBeenCalled();
      expect(store.getSessionError('chat')).toBeUndefined();
    },
  );

  it('isolates pending decisions even when two sessions reuse a tool ID', async () => {
    store.sessions = [...store.sessions, { ...session(), id: 'second' }];
    mockConfirm.mockReturnValueOnce(new Promise(() => {}));
    mockHandlers.onAgentLoopToolCall(call(false));
    mockHandlers.onAgentLoopToolCall({ ...call(false), session_id: 'second' });
    mockHandlers.onAgentLoopDone({ session_id: 'second' });
    await vi.advanceTimersByTimeAsync(60_001);
    expect(mockCancel).toHaveBeenCalledExactlyOnceWith('chat');
    expect(store.sessions[1].status).toBe('idle');
    expect(store.getSessionError('second')).toBeUndefined();
  });

  it('keeps retry progress out of results, including after interruption', async () => {
    mockHandlers.onAgentLoopToolCall(call(false));
    const retry = { ...call(false), attempt: 2, max_attempts: 3, delay_secs: 3 };
    mockHandlers.onAgentLoopToolRetry(retry);
    await vi.advanceTimersByTimeAsync(90_000);
    const tool = () => calls()[0];
    expect(tool().retryProgress).toBe('↻ 2/3 · 3s');
    expect(tool().result).toBeUndefined();
    mockHandlers.onAgentLoopStopped({
      session_id: 'chat',
      reason: 'token_budget',
      message: 'limit',
    });
    mockHandlers.onAgentLoopDone({ session_id: 'chat' });
    mockHandlers.onAgentLoopToolRetry(retry);
    expect(tool().status).toBe('interrupted');
    expect(tool().retryProgress).toBeUndefined();
    expect(tool().result).toBeUndefined();
    expect(session().status).toBe('stopped');
  });

  it('separates user cancellation from a budget stop', () => {
    mockHandlers.onAgentLoopToolCall(call(true));
    mockHandlers.onAgentLoopStopped({
      session_id: 'chat',
      reason: 'cancelled',
      message: 'Stopped by user.',
    });
    mockHandlers.onAgentLoopDone({ session_id: 'chat' });
    expect(session().status).toBe('idle');
    expect(session().stopReason).toBeUndefined();
    expect(calls()[0].status).toBe('interrupted');
  });

  it('records provider usage and truncation for the addressed session', () => {
    const usage = { input_tokens: 23, output_tokens: 9 };
    mockHandlers.onAgentLoopUsage({ session_id: 'chat', usage });
    mockHandlers.onAgentOutputTruncated({ session_id: 'chat' });
    expect(session()).toMatchObject({ providerUsage: usage, outputTruncated: true });
  });

  it('honors current host confirmation requirements over stale frontend Auto and allow rules', () => {
    store.confirmationRules = [{ sessionId: 'chat', toolName: 'update', action: 'allow_always' }];
    mockHandlers.onAgentLoopToolCall(call(true));
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(calls()[0].status).toBe('pending');
    expect(store.setSessionStatus).toHaveBeenCalledWith('chat', 'waiting_confirmation');
  });

  it('reopens one queued call for approval without duplicating it or keeping its execution timer', () => {
    mockHandlers.onAgentLoopToolCall(call(false));
    expect(mockConfirm).toHaveBeenCalledWith('call', true);
    mockConfirm.mockClear();
    mockHandlers.onAgentLoopToolCall(call(true));
    expect(calls()).toHaveLength(1);
    expect(calls()[0].requiresConfirmation).toBe(true);
    vi.advanceTimersByTime(61_000);
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(store.updateToolCallStatus).not.toHaveBeenCalled();
  });

  it('uses the full envelope result for the expanded tool result', () => {
    mockHandlers.onAgentLoopToolCall(call(false));
    mockHandlers.onAgentLoopToolResult({
      ...call(false),
      envelope: { summary: 'Preview', full_result: 'Full result with remaining rows' },
    });
    expect(store.updateToolCallStatus).toHaveBeenCalledWith(
      'chat',
      'assistant',
      'call',
      'done',
      'Full result with remaining rows',
      undefined,
    );
  });

  it('renders a preflight denial without requesting confirmation', () => {
    mockHandlers.onAgentLoopToolResult({
      ...call(),
      denied: true,
      error: true,
      envelope: { summary: 'Read access denied' },
    });
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toMatchObject({
      status: 'denied',
      result: 'Read access denied',
      requiresConfirmation: false,
    });
  });

  it('clears queued approvals when unavailable infrastructure stops the run', () => {
    mockHandlers.onAgentLoopToolCall(call(true));
    mockHandlers.onAgentLoopError({ session_id: 'chat', error: 'Cannot load AI permissions' });
    expect(calls()[0].status).toBe('interrupted');
    expect(calls()[0].requiresConfirmation).toBe(false);
    expect(store.setSessionStatus).toHaveBeenCalledWith('chat', 'error');
    expect(store.clearSessionProgress).toHaveBeenCalledWith('chat');
  });

  it('renders a preflight infrastructure error even without a tool-call event', () => {
    mockHandlers.onAgentLoopToolResult({
      ...call(),
      denied: false,
      error: true,
      denial: { kind: 'unavailable', source: 'unknown', message: 'Cannot load policy' },
      envelope: { summary: 'Cannot load policy' },
    });
    expect(calls()[0]).toMatchObject({
      status: 'error',
      result: 'Cannot load policy',
      requiresConfirmation: false,
      denial: { kind: 'unavailable' },
    });
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it('reports execution-time revocation as denial', () => {
    mockHandlers.onAgentLoopToolCall(call(false));
    mockHandlers.onAgentLoopToolResult({
      ...call(),
      denied: true,
      error: true,
      envelope: { summary: 'Permission revoked' },
    });
    expect(store.updateToolCallStatus).toHaveBeenCalledWith(
      'chat',
      'assistant',
      'call',
      'denied',
      'Permission revoked',
      undefined,
    );
  });

  it('retains structured denial context and clears queued approvals', () => {
    mockHandlers.onAgentLoopToolCall(call(true));
    const denial = {
      kind: 'permission',
      source: 'connection',
      connectionId: '42',
      action: 'manage',
      message: 'Manage access denied',
    };
    mockHandlers.onAgentLoopToolResult({
      ...call(),
      denied: true,
      denial,
      error: true,
      envelope: { summary: denial.message },
    });
    expect(calls()[0]).toMatchObject({
      denial,
      requiresConfirmation: false,
    });
    mockHandlers.onAgentLoopBlocked({ session_id: 'chat' });
    expect(store.setSessionStatus).toHaveBeenCalledWith('chat', 'blocked');
    expect(store.setMessageStatus).toHaveBeenCalledWith('chat', 'assistant', 'done');
    expect(store.clearSessionProgress).toHaveBeenCalledWith('chat');
  });

  it('marks unresolved calls unavailable when another action blocks the run', () => {
    mockHandlers.onAgentLoopToolCall(call(true));
    mockHandlers.onAgentLoopBlocked({ session_id: 'chat' });
    expect(calls()[0]).toMatchObject({
      status: 'interrupted',
      requiresConfirmation: false,
    });
  });

  it('retains existing confirmation behavior for runtimes without host metadata', () => {
    mockHandlers.onAgentLoopToolCall({ ...call(), risk_level: 'destructive' });
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(calls()[0].requiresConfirmation).toBe(true);
  });
});
