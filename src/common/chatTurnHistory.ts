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

export const MAX_PROMPT_PREVIEW_CHARS = 120;
export const MAX_REPLY_PREVIEW_CHARS = 180;

const HORIZONTAL_RULE_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

const isTableSeparatorLine = (line: string): boolean => {
  const trimmed = line.trim();
  return trimmed.includes('|') && trimmed.includes('-') && /^[\s|:-]+$/.test(trimmed);
};

const normalizeRole = (role: string): 'user' | 'assistant' | 'other' => {
  if (role === 'user' || role === 'USER') return 'user';
  if (role === 'assistant' || role === 'BOT') return 'assistant';
  return 'other';
};

const isTableRowLine = (line: string): boolean => {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes('|')) return false;
  if (isTableSeparatorLine(trimmed)) return true;
  const pipeCount = trimmed.split('|').length - 1;
  return pipeCount >= 2 && (trimmed.startsWith('|') || trimmed.endsWith('|') || pipeCount >= 3);
};

const stripInlineMarkdown = (text: string): string =>
  text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

const joinSegments = (segments: ReadonlyArray<string>): string =>
  segments.reduce((acc, segment) => {
    if (!segment) return acc;
    if (!acc) return segment;
    const endsWithPunctuation = /[.!?。！？:：—]$/.test(acc);
    return endsWithPunctuation ? `${acc} ${segment}` : `${acc} · ${segment}`;
  }, '');

export const truncatePreviewText = (text: string, maxChars: number): string => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,.;:·—-]+$/, '')}…`;
};

const removeFencedCodeBlocks = (raw: string): string =>
  raw
    .split(/\r?\n/)
    .reduce<{ inFence: boolean; lines: ReadonlyArray<string> }>(
      (acc, line) => {
        if (/^\s*```/.test(line)) return { inFence: !acc.inFence, lines: acc.lines };
        return acc.inFence ? acc : { inFence: false, lines: [...acc.lines, line] };
      },
      { inFence: false, lines: [] },
    )
    .lines.join('\n');

const extractFencedCodeFallback = (raw: string): string =>
  raw
    .split(/\r?\n/)
    .reduce<{ inFence: boolean; lines: ReadonlyArray<string> }>(
      (acc, line) => {
        if (/^\s*```/.test(line)) return { inFence: !acc.inFence, lines: acc.lines };
        return acc.inFence ? { inFence: true, lines: [...acc.lines, line.trim()] } : acc;
      },
      { inFence: false, lines: [] },
    )
    .lines.filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

const summarizeMarkdownTable = (raw: string): string => {
  const rows = raw
    .split(/\r?\n/)
    .filter(line => isTableRowLine(line) && !isTableSeparatorLine(line))
    .map(line =>
      line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map(cell => stripInlineMarkdown(cell))
        .filter(Boolean),
    )
    .filter(cells => cells.length > 0);

  if (rows.length === 0) return '';

  const dataRows = rows.length > 1 ? rows.slice(1) : rows;
  const formattedRows = dataRows
    .slice(0, 4)
    .map(cells => (cells.length === 2 ? `${cells[0]}: ${cells[1]}` : cells.join(', ')));
  return joinSegments(formattedRows);
};

export const stripMarkdownForPreview = (raw: string): string => {
  const withoutCode = removeFencedCodeBlocks(raw);
  const proseLines = withoutCode
    .split(/\r?\n/)
    .filter(line => !isTableRowLine(line) && !HORIZONTAL_RULE_RE.test(line))
    .map(stripInlineMarkdown)
    .filter(Boolean);

  if (proseLines.length > 0) return joinSegments(proseLines);

  const tableSummary = summarizeMarkdownTable(withoutCode);
  if (tableSummary) return tableSummary;

  return extractFencedCodeFallback(raw);
};

export const formatPromptPreview = (raw: string): string => {
  const cleaned = stripMarkdownForPreview(raw) || raw.replace(/\s+/g, ' ').trim();
  return truncatePreviewText(cleaned, MAX_PROMPT_PREVIEW_CHARS);
};

export const formatReplyPreview = (raw: string): string => {
  const cleaned = stripMarkdownForPreview(raw);
  return cleaned ? truncatePreviewText(cleaned, MAX_REPLY_PREVIEW_CHARS) : '';
};

type TurnAccumulator = {
  turns: ReadonlyArray<ChatTurnItem>;
};

export const extractChatTurns = (messages: ReadonlyArray<ChatTurnMessageLike>): ChatTurnItem[] => [
  ...messages.reduce<TurnAccumulator>(
    (acc, message, index) => {
      const role = normalizeRole(message.role);
      if (role === 'user') {
        const prompt = formatPromptPreview(message.content ?? '');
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
        const preview = formatReplyPreview(message.content ?? '');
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
