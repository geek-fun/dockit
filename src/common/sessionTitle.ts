export const AUTO_TITLE_MAX_GRAPHEMES = 50;
export const CUSTOM_TITLE_MAX_GRAPHEMES = 120;

export type SessionTitleSource = {
  title: string;
  title_customized?: boolean;
  sources: ReadonlyArray<{ alias: string; detached?: boolean }>;
  messages: ReadonlyArray<{ role: string; content: string }>;
};

const LEGACY_DEFAULT_TITLES = new Set(['New Session', 'New Chat']);

type SegmenterLike = {
  segment: (input: string) => Iterable<{ segment: string }>;
};

const splitGraphemes = (text: string): string[] => {
  const intlWithSegmenter = Intl as typeof Intl & {
    Segmenter?: new (
      locale?: string,
      options?: { granularity: 'grapheme' | 'word' | 'sentence' },
    ) => SegmenterLike;
  };
  if (typeof intlWithSegmenter.Segmenter === 'function') {
    const segmenter = new intlWithSegmenter.Segmenter('en', { granularity: 'grapheme' });
    return Array.from(segmenter.segment(text), item => item.segment);
  }
  return Array.from(text);
};

const stripMarkdownNoise = (raw: string): string => {
  const withoutFences = raw.replace(/^\s*```[\w-]*\s*\n?/gm, '').replace(/```\s*$/gm, '');
  const firstMeaningfulLine = withoutFences
    .split(/\r?\n/)
    .map(line =>
      line
        .trim()
        .replace(/^#{1,6}\s+/, '')
        .replace(/^>\s*/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/^\d+\.\s+/, '')
        .replace(/^`+([^`]+)`+$/, '$1')
        .replace(/^\*\*([^*]+)\*\*$/, '$1')
        .replace(/^__([^_]+)__$/, '$1')
        .trim(),
    )
    .filter(Boolean)
    .join(' ');

  return firstMeaningfulLine.replace(/\s+/g, ' ').trim();
};

export const deriveSessionTitle = (
  content: string,
  maxGraphemes = AUTO_TITLE_MAX_GRAPHEMES,
): string => {
  const cleaned = stripMarkdownNoise(content);
  if (!cleaned) return '';

  const graphemes = splitGraphemes(cleaned);
  if (graphemes.length <= maxGraphemes) return cleaned;

  const limit = Math.max(1, maxGraphemes - 1);
  const head = graphemes.slice(0, limit).join('');
  const nextChar = graphemes[limit] ?? '';

  if (!/\s/.test(nextChar)) {
    const lastSpace = head.lastIndexOf(' ');
    if (lastSpace >= Math.floor(head.length * 0.6)) {
      return `${head.slice(0, lastSpace).trimEnd()}…`;
    }
  }

  return `${head.trimEnd()}…`;
};

export const normalizeCustomTitle = (
  raw: string,
  maxGraphemes = CUSTOM_TITLE_MAX_GRAPHEMES,
): string | null => {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;

  const graphemes = splitGraphemes(collapsed);
  const capped =
    graphemes.length <= maxGraphemes
      ? collapsed
      : graphemes.slice(0, maxGraphemes).join('').trimEnd();

  return capped || null;
};

export const isLegacyDefaultTitle = (
  title: string,
  activeSourceAliases: ReadonlyArray<string>,
): boolean => {
  const trimmed = title.trim();
  if (!trimmed) return true;
  if (LEGACY_DEFAULT_TITLES.has(trimmed)) return true;
  return activeSourceAliases.length > 0 && trimmed === activeSourceAliases.join(', ');
};

export const shouldAutoDeriveTitle = (session: SessionTitleSource): boolean => {
  if (session.title_customized) return false;
  const activeAliases = session.sources.filter(s => !s.detached).map(s => s.alias);
  return isLegacyDefaultTitle(session.title, activeAliases);
};

export const resolveSessionDisplayTitle = (
  session: SessionTitleSource,
  fallbackLabel: string,
): string => {
  const trimmed = session.title.trim();
  const activeAliases = session.sources.filter(s => !s.detached).map(s => s.alias);

  if (session.title_customized && trimmed) return trimmed;
  if (trimmed && !isLegacyDefaultTitle(trimmed, activeAliases)) return trimmed;

  const derivedFromUser = session.messages
    .filter(m => m.role === 'user')
    .map(m => deriveSessionTitle(m.content))
    .find(Boolean);
  if (derivedFromUser) return derivedFromUser;

  if (activeAliases.length > 0) return activeAliases.join(', ');

  return fallbackLabel;
};
