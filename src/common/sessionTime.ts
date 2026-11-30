const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

const LOCALE_TO_BCP47: Record<string, string> = {
  zhCN: 'zh-CN',
  zhTW: 'zh-TW',
  enUS: 'en-US',
  ptBR: 'pt-BR',
  jaJP: 'ja-JP',
  koKR: 'ko-KR',
  esES: 'es-ES',
};

export type SessionTimeLabels = {
  justNow: string;
  minutesAgo: (minutes: number) => string;
  yesterday: string;
};

export const toBcp47Locale = (appLocale: string): string => {
  if (LOCALE_TO_BCP47[appLocale]) return LOCALE_TO_BCP47[appLocale];
  if (/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(appLocale)) return appLocale;
  return 'en-US';
};

const startOfLocalDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

export const calendarDayDiff = (timestampMs: number, nowMs: number): number =>
  Math.round(
    (startOfLocalDay(new Date(nowMs)) - startOfLocalDay(new Date(timestampMs))) / MS_PER_DAY,
  );

const formatLocalTime24 = (date: Date, locale: string): string =>
  new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);

export const formatSessionRelativeTime = (
  timestampMs: number,
  nowMs: number,
  appLocale: string,
  labels: SessionTimeLabels,
): string => {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';

  const locale = toBcp47Locale(appLocale);
  const date = new Date(timestampMs);
  const now = new Date(nowMs);
  const diffMs = nowMs - timestampMs;
  const dayDiff = calendarDayDiff(timestampMs, nowMs);

  // Graceful fallback for future clock skew — never render negative offsets
  if (diffMs < 0) {
    if (diffMs > -MS_PER_MINUTE) return labels.justNow;
    if (dayDiff === 0) return formatLocalTime24(date, locale);
    if (date.getFullYear() === now.getFullYear()) {
      return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date);
    }
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(date);
  }

  if (diffMs < MS_PER_MINUTE) return labels.justNow;
  if (diffMs < MS_PER_HOUR) return labels.minutesAgo(Math.floor(diffMs / MS_PER_MINUTE));

  if (dayDiff === 0) return formatLocalTime24(date, locale);
  if (dayDiff === 1) return labels.yesterday;
  if (dayDiff >= 2 && dayDiff <= 6) {
    return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(date);
  }

  if (date.getFullYear() === now.getFullYear()) {
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(date);
  }

  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
};

export const formatSessionFullTimestamp = (timestampMs: number, appLocale: string): string => {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  return new Intl.DateTimeFormat(toBcp47Locale(appLocale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestampMs));
};

export const getArchiveDeletionTimestamp = (
  archivedAt: number,
  retentionDays: number,
): number | null => {
  if (!archivedAt || !Number.isFinite(archivedAt) || retentionDays <= 0) return null;
  return archivedAt + retentionDays * MS_PER_DAY;
};

export const getArchiveRemainingDays = (
  archivedAt: number,
  retentionDays: number,
  nowMs: number,
): number | null => {
  const deleteAt = getArchiveDeletionTimestamp(archivedAt, retentionDays);
  if (deleteAt === null) return null;
  const remainingMs = deleteAt - nowMs;
  if (remainingMs <= 0) return 0;
  if (startOfLocalDay(new Date(deleteAt)) <= startOfLocalDay(new Date(nowMs))) return 0;
  return Math.max(1, Math.ceil(remainingMs / MS_PER_DAY));
};
