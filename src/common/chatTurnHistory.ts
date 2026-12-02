export type ChatTurnMessageLike = {
  id: string;
  role: string;
  content?: string;
  timestamp?: number;
};

export type ChatTurnItem = {
  id: string;
  messageIndex: number;
  turnIndex: number;
  prompt: string;
  replyPreview: string;
  timestamp?: number;
};

const normalizeRole = (role: string): 'user' | 'assistant' | 'other' => {
  if (role === 'user' || role === 'USER') return 'user';
  if (role === 'assistant' || role === 'BOT') return 'assistant';
  return 'other';
};

export const stripMarkdownForPreview = (raw: string): string =>
  raw
    .replace(/```[^\n`]*\n?/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

type TurnAccumulator = {
  turns: ReadonlyArray<ChatTurnItem>;
};

export const extractChatTurns = (messages: ReadonlyArray<ChatTurnMessageLike>): ChatTurnItem[] => [
  ...messages.reduce<TurnAccumulator>(
    (acc, message, index) => {
      const role = normalizeRole(message.role);
      if (role === 'user') {
        const cleaned = stripMarkdownForPreview(message.content ?? '');
        const prompt = cleaned || (message.content ?? '').trim();
        const nextTurn: ChatTurnItem = {
          id: message.id,
          messageIndex: index,
          turnIndex: acc.turns.length,
          prompt,
          replyPreview: '',
          timestamp: message.timestamp,
        };
        return { turns: [...acc.turns, nextTurn] };
      }
      if (role === 'assistant' && acc.turns.length > 0) {
        const preview = stripMarkdownForPreview(message.content ?? '');
        if (!preview) return acc;
        const lastIndex = acc.turns.length - 1;
        const updatedLast: ChatTurnItem = {
          ...acc.turns[lastIndex],
          replyPreview: preview,
        };
        return {
          turns: [...acc.turns.slice(0, lastIndex), updatedLast],
        };
      }
      return acc;
    },
    { turns: [] },
  ).turns,
];

const WAVE_WIDTHS_PX = [24, 17, 12, 9] as const;
const BASE_TICK_WIDTH_PX = 6;
const ACTIVE_TICK_WIDTH_PX = 16;
const BOOKMARKED_TICK_WIDTH_PX = 11;

export const computeTickWidthPx = (
  index: number,
  focusIndex: number | null,
  activeIndex: number,
  isBookmarked: boolean,
): number => {
  if (focusIndex !== null) {
    const distance = Math.abs(index - focusIndex);
    return WAVE_WIDTHS_PX[distance] ?? BASE_TICK_WIDTH_PX;
  }
  if (index === activeIndex) return ACTIVE_TICK_WIDTH_PX;
  if (isBookmarked) return BOOKMARKED_TICK_WIDTH_PX;
  return BASE_TICK_WIDTH_PX;
};

export const findActiveTurnForMessageIndex = (
  turns: ReadonlyArray<ChatTurnItem>,
  messageIndex: number,
): number => {
  if (turns.length === 0) return -1;
  return turns.reduce(
    (active, turn) => (turn.messageIndex <= messageIndex ? turn.turnIndex : active),
    0,
  );
};

export const findActiveTurnFromOffsets = (
  turnOffsets: ReadonlyArray<number>,
  scrollTop: number,
  readingOffsetPx = 72,
): number => {
  if (turnOffsets.length === 0) return -1;
  const threshold = scrollTop + readingOffsetPx;
  return turnOffsets.reduce((active, offset, index) => (offset <= threshold ? index : active), 0);
};

export const clampPopoverTop = (
  anchorCenterY: number,
  popoverHeight: number,
  containerHeight: number,
  marginPx = 12,
): number => {
  const idealTop = anchorCenterY - popoverHeight / 2;
  const maxTop = Math.max(marginPx, containerHeight - popoverHeight - marginPx);
  return Math.min(Math.max(idealTop, marginPx), maxTop);
};

export const toggleBookmarkedTurnId = (ids: ReadonlyArray<string>, turnId: string): string[] =>
  ids.includes(turnId) ? ids.filter(id => id !== turnId) : [...ids, turnId];

export const loadBookmarkedTurnIds = (storageKey: string): string[] => {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
};

export const saveBookmarkedTurnIds = (storageKey: string, ids: ReadonlyArray<string>): void => {
  try {
    if (ids.length === 0) {
      localStorage.removeItem(storageKey);
      return;
    }
    localStorage.setItem(storageKey, JSON.stringify(ids));
  } catch {
    // Ignore storage write errors
  }
};
