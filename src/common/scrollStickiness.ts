// Pure scroll-decision logic for the chat panel.
// Extracted to a testable module (no DOM access) so the sticky-to-bottom
// contract can be unit-tested without mounting the Vue component.

export const STICKY_THRESHOLD_PX = 32;
export const SCROLL_UP_THRESHOLD_PX = 2;

export type ScrollStickDecision = 'stick' | 'release' | 'keep';

export type ScrollPosition = {
  top: number;
  height: number;
  viewportHeight: number;
};

export type ScrollableMessage = {
  content?: string;
  thinking?: string;
  status?: string;
  toolCalls?: Array<{
    status: string;
    result?: string;
    requiresConfirmation: boolean;
  }>;
};

export const isNearBottom = (
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  threshold: number = STICKY_THRESHOLD_PX,
): boolean => scrollHeight - (scrollTop + clientHeight) <= threshold;

export const decideStickOnScroll = (
  position: ScrollPosition,
  previous: ScrollPosition,
  scrollUpThreshold: number = SCROLL_UP_THRESHOLD_PX,
): ScrollStickDecision => {
  // Virtualizer measurements can move the viewport as well as resize the transcript.
  if (position.height !== previous.height || position.viewportHeight !== previous.viewportHeight)
    return 'keep';
  if (isNearBottom(position.height, position.top, position.viewportHeight)) return 'stick';
  if (position.top < previous.top - scrollUpThreshold) return 'release';
  return 'keep';
};

export const shouldScrollOnAppend = (
  stickToBottom: boolean,
  newLen: number,
  oldLen: number,
): boolean => stickToBottom && newLen > oldLen;

// Watch-key signature for the last message. Covers every source of visual
// growth: content/thinking length, status (streaming → done = answer ready),
// and per-tool-call state (status, result length, confirmation card).
export const computeStreamingSignature = (message: ScrollableMessage | undefined): string => {
  if (!message) return '';
  const toolCallsSig = (message.toolCalls ?? [])
    .map(tc => `${tc.status}:${tc.result?.length ?? 0}:${tc.requiresConfirmation ? 1 : 0}`)
    .join(',');
  return `${message.content?.length ?? 0}:${message.thinking?.length ?? 0}:${message.status ?? ''}:${toolCallsSig}`;
};

export const isStatusDoneTransition = (
  oldStatus: string | undefined,
  newStatus: string | undefined,
): boolean => oldStatus !== 'done' && newStatus === 'done';
