import { ulid } from 'ulidx';
import { parseToolArguments } from '@/common';
import {
  confirmToolCall as invokeConfirmToolCall,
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
  onAgentLoopUsage,
  onAgentOutputTruncated,
  onAgentLoopToolRetry,
} from '@/datasources/agentApi';
import {
  useDataStudioStore,
  type AgentSession,
  type AgentToolCall,
  type AgentSessionStopReason,
} from '@/store/dataStudioStore';
import type { ToolDefinition, ToolMetadata } from '@/datasources/agentApi';

type SessionRuntime = {
  tools?: Array<ToolDefinition>;
  metadata?: Record<string, ToolMetadata>;
};

const sessionRuntime = new Map<string, SessionRuntime>();

let runtimeInitPromise: Promise<void> | null = null;
let runtimeInitialized = false;
let runtimeDisposed = false;
let runtimeUnlisteners: Array<() => void> = [];

const getSessionRuntime = (sessionId: string): SessionRuntime => {
  if (!sessionRuntime.has(sessionId)) {
    sessionRuntime.set(sessionId, {});
  }
  return sessionRuntime.get(sessionId)!;
};

const clearSessionRuntime = (sessionId: string) => {
  sessionRuntime.delete(sessionId);
};

const getSessionById = (
  sessions: Array<AgentSession>,
  sessionId: string,
): AgentSession | undefined => sessions.find(session => session.id === sessionId);

const getPendingConfirmation = (sessionId: string, toolName: string) => {
  const store = useDataStudioStore();
  return store.findConfirmationRule(sessionId, toolName);
};

const shouldRequireConfirmation = (
  session: AgentSession,
  toolName: string,
  riskLevel: AgentToolCall['riskLevel'],
): boolean => {
  const rule = getPendingConfirmation(session.id, toolName);
  if (rule?.action === 'allow_always' || rule?.action === 'deny_always') {
    return false;
  }
  if (riskLevel === 'safe') return false;
  if (riskLevel === 'destructive') return true;
  return session.permissionsMode !== 'Auto';
};

const isDeniedByRule = (sessionId: string, toolName: string): boolean =>
  getPendingConfirmation(sessionId, toolName)?.action === 'deny_always';

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const clearTool = (id: string) => {
  clearTimeout(timers.get(id));
  timers.delete(id);
};
const watchTool = (sessionId: string, id: string, delay = 0) => {
  clearTool(id);
  timers.set(
    id,
    setTimeout(
      () => {
        timers.delete(id);
        const store = useDataStudioStore();
        const message = getSessionById(store.sessions, sessionId)?.messages.find(m =>
          m.toolCalls?.some(c => c.id === id && c.status === 'executing'),
        );
        if (message)
          store.updateToolCallStatus(
            sessionId,
            message.id,
            id,
            'error',
            'Tool execution timed out',
          );
      },
      60_000 + delay * 1000,
    ),
  );
};

const finishSessionTools = (sessionId: string, status: 'done' | 'error') => {
  const store = useDataStudioStore();
  const session = getSessionById(store.sessions, sessionId);
  session?.messages.forEach(message => {
    const calls = message.toolCalls ?? [];
    if (calls.some(call => ['pending', 'confirmed', 'executing'].includes(call.status))) {
      store.setMessageToolCalls(
        sessionId,
        message.id,
        calls.map(call => {
          if (!['pending', 'confirmed', 'executing'].includes(call.status)) return call;
          clearTool(call.id);
          return { ...call, status: 'interrupted', requiresConfirmation: false };
        }),
      );
    }
    if (message.status === 'streaming') store.setMessageStatus(sessionId, message.id, status);
  });
};

const initAgentRuntime = async (): Promise<void> => {
  if (runtimeInitialized) return;
  if (runtimeInitPromise) return runtimeInitPromise;

  runtimeDisposed = false;

  runtimeInitPromise = Promise.all([
    onAgentLoopDelta(({ session_id, content }) => {
      const store = useDataStudioStore();
      store.removePreparingPlaceholder(session_id);
      const session = getSessionById(store.sessions, session_id);
      if (!session) return;

      const streamingMsg = [...session.messages]
        .reverse()
        .find(message => message.role === 'assistant' && message.status === 'streaming');

      if (streamingMsg) {
        store.updateStreamingContent(session_id, streamingMsg.id, content);
        return;
      }

      const lastAssistant = [...session.messages]
        .reverse()
        .find(message => message.role === 'assistant');
      const hasUnresolvedTools = lastAssistant?.toolCalls?.some(
        toolCall => toolCall.status === 'executing' || toolCall.status === 'pending',
      );

      if (!hasUnresolvedTools) {
        store.addMessage(session_id, {
          id: ulid(),
          role: 'assistant',
          content,
          status: 'streaming',
          timestamp: Date.now(),
        });
      }
    }),
    onAgentLoopThinkingDelta(({ session_id, content }) => {
      const store = useDataStudioStore();
      store.removePreparingPlaceholder(session_id);
      const session = getSessionById(store.sessions, session_id);
      if (!session) return;

      const streamingMsg = [...session.messages]
        .reverse()
        .find(message => message.role === 'assistant' && message.status === 'streaming');

      if (streamingMsg) {
        store.updateStreamingThinking(session_id, streamingMsg.id, content);
        return;
      }

      store.addMessage(session_id, {
        id: ulid(),
        role: 'assistant',
        content: '',
        thinking: content,
        status: 'streaming',
        timestamp: Date.now(),
      });
    }),
    onAgentLoopToolCall(
      ({
        session_id,
        tool_call_id,
        tool_name,
        arguments: args,
        risk_level,
        confirmation_required,
      }) => {
        const store = useDataStudioStore();
        store.removePreparingPlaceholder(session_id);
        const session = getSessionById(store.sessions, session_id);
        if (!session) return;

        const runtime = getSessionRuntime(session_id);
        const riskLevel = risk_level ?? runtime.metadata?.[tool_name]?.riskLevel ?? 'elevated';
        const needsConfirmation =
          confirmation_required ?? shouldRequireConfirmation(session, tool_name, riskLevel);
        const denied = isDeniedByRule(session_id, tool_name);

        const toolCall: AgentToolCall = {
          id: tool_call_id,
          toolName: tool_name,
          args: parseToolArguments(args),
          status: denied ? 'denied' : needsConfirmation ? 'pending' : 'executing',
          riskLevel,
          requiresConfirmation: needsConfirmation,
        };

        const existingAssistant = session.messages.find(message =>
          message.toolCalls?.some(call => call.id === tool_call_id),
        );
        const streamingAssistant = [...session.messages]
          .reverse()
          .find(message => message.role === 'assistant' && message.status === 'streaming');
        const lastAssistant =
          existingAssistant ??
          streamingAssistant ??
          [...session.messages].reverse().find(message => message.role === 'assistant');

        if (lastAssistant) {
          store.setMessageToolCalls(session_id, lastAssistant.id, [
            ...(lastAssistant.toolCalls ?? []).filter(call => call.id !== tool_call_id),
            toolCall,
          ]);
        } else {
          store.addMessage(session_id, {
            id: ulid(),
            role: 'assistant',
            content: '',
            status: 'streaming',
            timestamp: Date.now(),
            toolCalls: [toolCall],
          });
        }

        clearTool(tool_call_id);
        if (denied) {
          invokeConfirmToolCall(tool_call_id, false).catch(() => undefined);
          return;
        }

        if (!needsConfirmation) {
          watchTool(session_id, tool_call_id);
          invokeConfirmToolCall(tool_call_id, true).catch(() => undefined);
        } else {
          store.setSessionStatus(session_id, 'waiting_confirmation');
        }
      },
    ),
    onAgentLoopToolResult(
      ({
        session_id,
        tool_call_id,
        envelope,
        error,
        denied,
        denial,
        tool_name,
        arguments: args,
      }) => {
        clearTool(tool_call_id);
        const store = useDataStudioStore();
        const session = getSessionById(store.sessions, session_id);
        if (!session) return;

        const assistantMsg = [...session.messages]
          .reverse()
          .find(
            message =>
              message.role === 'assistant' &&
              message.toolCalls?.some(toolCall => toolCall.id === tool_call_id),
          );

        if (!assistantMsg && (denied || error) && tool_name) {
          const target = [...session.messages]
            .reverse()
            .find(message => message.role === 'assistant');
          if (target) {
            const rejected: AgentToolCall = {
              id: tool_call_id,
              toolName: tool_name,
              args: parseToolArguments(args),
              status: denied ? 'denied' : 'error',
              riskLevel: 'safe',
              requiresConfirmation: false,
              result: envelope.summary,
              denial,
            };
            store.setMessageToolCalls(session_id, target.id, [
              ...(target.toolCalls ?? []),
              rejected,
            ]);
          }
        }

        if (assistantMsg) {
          store.updateToolCallStatus(
            session_id,
            assistantMsg.id,
            tool_call_id,
            denied ? 'denied' : error ? 'error' : 'done',
            envelope.full_result ?? envelope.summary,
            envelope.metadata?.duration_ms,
          );
        }
        if (assistantMsg && denial) {
          const updated = getSessionById(store.sessions, session_id)?.messages.find(
            message => message.id === assistantMsg.id,
          );
          store.setMessageToolCalls(
            session_id,
            assistantMsg.id,
            (updated?.toolCalls ?? []).map(call =>
              call.id === tool_call_id ? { ...call, denial, requiresConfirmation: false } : call,
            ),
          );
        }
      },
    ),
    onAgentLoopBlocked(({ session_id }) => {
      const store = useDataStudioStore();
      finishSessionTools(session_id, 'done');
      store.setSessionStatus(session_id, 'blocked');
      store.clearSessionProgress(session_id);
      store.removeOrphanedStreamingMessages(session_id, '');
    }),
    onAgentLoopStepDone(({ session_id }) => {
      const store = useDataStudioStore();
      const session = getSessionById(store.sessions, session_id);
      if (!session) return;

      const streamingMsg = [...session.messages]
        .reverse()
        .find(message => message.role === 'assistant' && message.status === 'streaming');

      if (streamingMsg) {
        store.setMessageStatus(session_id, streamingMsg.id, 'done');
        store.removeOrphanedStreamingMessages(session_id, streamingMsg.id);
      }
    }),
    onAgentLoopDone(({ session_id }) => {
      const store = useDataStudioStore();
      const session = getSessionById(store.sessions, session_id);
      if (session) {
        session.messages
          .filter(message => message.role === 'assistant' && message.status === 'streaming')
          .forEach(message => store.setMessageStatus(session_id, message.id, 'done'));
      }

      store.setSessionStatus(session_id, 'idle');
      store.clearSessionError(session_id);
    }),
    onAgentLoopStopped(({ session_id, reason, message }) => {
      const store = useDataStudioStore();
      if (reason === 'cancelled') {
        finishSessionTools(session_id, 'done');
        store.clearSessionStop(session_id);
        store.setSessionStatus(session_id, 'idle');
        return;
      }
      const validReasons: Array<AgentSessionStopReason> = [
        'iteration_cap',
        'wall_clock_budget',
        'token_budget',
        'llm_error',
      ];
      const normalized = validReasons.includes(reason as AgentSessionStopReason)
        ? (reason as AgentSessionStopReason)
        : 'iteration_cap';

      store.setSessionStopped(session_id, normalized, message);
      store.clearSessionError(session_id);
    }),
    onAgentLoopError(({ session_id, error }) => {
      const store = useDataStudioStore();
      if (error === 'cancelled') {
        finishSessionTools(session_id, 'done');
        store.setSessionStatus(session_id, 'idle');
        return;
      }
      store.setSessionError(session_id, error);
      store.setSessionStatus(session_id, 'error');
      finishSessionTools(session_id, 'error');
      store.clearSessionProgress(session_id);
      store.removePreparingPlaceholder(session_id);
    }),
    onAgentLoopSummaryInjected(payload => {
      const store = useDataStudioStore();
      const session = getSessionById(store.sessions, payload.session_id);
      if (!session) return;

      store.replaceCompactionInProgressWithMarker(payload.session_id, {
        trigger: payload.trigger,
        pre_tokens: payload.pre_tokens,
        post_tokens: payload.post_tokens,
        removed_count: payload.removed_count,
        fallback_keep_pairs: payload.fallback_keep_pairs,
      });
    }),
    onAgentLoopIteration(({ session_id, iter_count, max_iterations }) => {
      const store = useDataStudioStore();
      store.setSessionProgress(session_id, {
        phase: 'iterating',
        iter: iter_count,
        maxIter: max_iterations,
      });
    }),
    onAgentLoopWaitingLlm(({ session_id, iter_count }) => {
      const store = useDataStudioStore();
      store.removePreparingPlaceholder(session_id);
      store.setSessionProgress(session_id, {
        phase: 'waiting_llm',
        iter: iter_count,
      });
      // Insert empty streaming assistant message so the bubble shows
      // "Waiting for model..." while the LLM is processing, before
      // any thinking/content deltas arrive.
      const session = store.sessions.find(s => s.id === session_id);
      if (
        session &&
        !session.messages.some(m => m.role === 'assistant' && m.status === 'streaming')
      ) {
        store.addMessage(session_id, {
          id: ulid(),
          role: 'assistant',
          content: '',
          status: 'streaming',
          timestamp: Date.now(),
        });
      }
    }),
    onAgentLoopCompacting(({ session_id, phase }) => {
      const store = useDataStudioStore();
      if (phase === 'start') {
        store.removePreparingPlaceholder(session_id);
        store.setSessionProgress(session_id, { phase: 'compacting' });
        store.addMessage(session_id, {
          id: 'compacting-' + session_id,
          role: 'system',
          content: '',
          timestamp: Date.now(),
          status: 'streaming',
          compactionInProgress: true,
        });
      } else if (phase === 'end') {
        const existing = store.getSessionProgress(session_id);
        store.setSessionProgress(session_id, {
          phase: 'iterating',
          iter: existing?.iter,
          maxIter: existing?.maxIter,
        });
      }
    }),
    onAgentLoopUsage(({ session_id, usage }) => {
      const session = getSessionById(useDataStudioStore().sessions, session_id);
      if (session) session.providerUsage = usage;
    }),
    onAgentOutputTruncated(({ session_id }) => {
      const session = getSessionById(useDataStudioStore().sessions, session_id);
      if (session) session.outputTruncated = true;
    }),
    onAgentLoopToolRetry(({ session_id, tool_call_id, attempt, max_attempts, delay_secs }) => {
      const store = useDataStudioStore();
      const message = getSessionById(store.sessions, session_id)?.messages.find(m =>
        m.toolCalls?.some(c => c.id === tool_call_id),
      );
      if (!message) return;
      watchTool(session_id, tool_call_id, delay_secs);
      store.updateToolCallStatus(
        session_id,
        message.id,
        tool_call_id,
        'executing',
        `↻ ${attempt}/${max_attempts} · ${delay_secs}s`,
      );
    }),
    onAgentLoopWarning(() => {}),
  ])
    .then(unlisteners => {
      if (runtimeDisposed) {
        unlisteners.forEach(unlisten => unlisten());
        return;
      }
      runtimeUnlisteners = unlisteners;
      runtimeInitialized = true;
    })
    .finally(() => {
      runtimeInitPromise = null;
    });

  return runtimeInitPromise;
};

const disposeAgentRuntime = () => {
  runtimeDisposed = true;
  runtimeUnlisteners.forEach(unlisten => unlisten());
  runtimeUnlisteners = [];
  runtimeInitialized = false;
  timers.forEach(timer => clearTimeout(timer));
  timers.clear();
  sessionRuntime.clear();
};

export { initAgentRuntime, disposeAgentRuntime, getSessionRuntime, clearSessionRuntime };
