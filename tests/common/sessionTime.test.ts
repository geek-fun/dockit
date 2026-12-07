import { describe, expect, it } from 'vitest';
import {
  calendarDayDiff,
  formatSessionFullTimestamp,
  formatSessionRelativeTime,
  getArchiveDeletionTimestamp,
  getArchiveRemainingDays,
  toBcp47Locale,
  type SessionTimeLabels,
} from '@/common';

const enLabels: SessionTimeLabels = {
  justNow: 'Just now',
  minutesAgo: n => `${n}m ago`,
  yesterday: 'Yesterday',
};

const zhLabels: SessionTimeLabels = {
  justNow: '刚刚',
  minutesAgo: n => `${n}分钟前`,
  yesterday: '昨天',
};

describe('sessionTime', () => {
  it('maps app locales to BCP-47 tags without falling back to OS default', () => {
    expect(toBcp47Locale('zhCN')).toBe('zh-CN');
    expect(toBcp47Locale('zhTW')).toBe('zh-TW');
    expect(toBcp47Locale('enUS')).toBe('en-US');
    expect(toBcp47Locale('jaJP')).toBe('ja-JP');
    expect(toBcp47Locale('koKR')).toBe('ko-KR');
    expect(toBcp47Locale('esES')).toBe('es-ES');
    expect(toBcp47Locale('ptBR')).toBe('pt-BR');
    expect(toBcp47Locale('invalid locale!')).toBe('en-US');
  });

  it('uses calendar-day midnight boundaries (23:00 yesterday viewed at 09:00 today is Yesterday)', () => {
    const yesterdayLate = new Date(2026, 10, 29, 23, 0, 0).getTime();
    const todayMorning = new Date(2026, 10, 30, 9, 0, 0).getTime();

    expect(calendarDayDiff(yesterdayLate, todayMorning)).toBe(1);
    expect(formatSessionRelativeTime(yesterdayLate, todayMorning, 'enUS', enLabels)).toBe(
      'Yesterday',
    );
    expect(formatSessionRelativeTime(yesterdayLate, todayMorning, 'zhCN', zhLabels)).toBe('昨天');
  });

  it('formats <1m, 1-59m, same-day HH:mm, within 6 days weekday, same year, and prior year', () => {
    const now = new Date(2026, 10, 30, 15, 30, 0).getTime(); // Mon Nov 30, 2026 15:30

    // < 1 min
    expect(formatSessionRelativeTime(now - 30_000, now, 'enUS', enLabels)).toBe('Just now');
    expect(formatSessionRelativeTime(now - 30_000, now, 'zhCN', zhLabels)).toBe('刚刚');

    // 1–59 min
    expect(formatSessionRelativeTime(now - 10 * 60_000, now, 'enUS', enLabels)).toBe('10m ago');
    expect(formatSessionRelativeTime(now - 59 * 60_000, now, 'zhCN', zhLabels)).toBe('59分钟前');

    // Same calendar day (>= 60 min) -> HH:mm
    const earlierToday = new Date(2026, 10, 30, 9, 5, 0).getTime();
    expect(formatSessionRelativeTime(earlierToday, now, 'enUS', enLabels)).toBe('09:05');

    // 3 calendar days ago -> short weekday in requested locale
    const threeDaysAgo = new Date(2026, 10, 27, 14, 0, 0).getTime(); // Fri Nov 27
    const enWeekday = formatSessionRelativeTime(threeDaysAgo, now, 'enUS', enLabels);
    const zhWeekday = formatSessionRelativeTime(threeDaysAgo, now, 'zhCN', zhLabels);
    expect(enWeekday).toBe(
      new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(new Date(threeDaysAgo)),
    );
    expect(zhWeekday).toBe(
      new Intl.DateTimeFormat('zh-CN', { weekday: 'short' }).format(new Date(threeDaysAgo)),
    );
    expect(enWeekday).not.toBe(zhWeekday);

    // Same calendar year (> 6 days ago) -> short month + day without year
    const sameYear = new Date(2026, 10, 18, 12, 0, 0).getTime();
    const formattedSameYear = formatSessionRelativeTime(sameYear, now, 'enUS', enLabels);
    expect(formattedSameYear).toContain('18');
    expect(formattedSameYear).not.toContain('2026');

    // Previous calendar year -> includes year
    const prevYear = new Date(2025, 11, 12, 12, 0, 0).getTime();
    const formattedPrevYear = formatSessionRelativeTime(prevYear, now, 'enUS', enLabels);
    expect(formattedPrevYear).toContain('2025');
  });

  it('handles future clock skew gracefully without negative values', () => {
    const now = new Date(2026, 10, 30, 12, 0, 0).getTime();
    expect(formatSessionRelativeTime(now + 15_000, now, 'enUS', enLabels)).toBe('Just now');
    const laterToday = formatSessionRelativeTime(now + 2 * 3_600_000, now, 'enUS', enLabels);
    expect(laterToday).toBe('14:00');
    expect(laterToday).not.toContain('-');

    const nextYear = new Date(2027, 0, 5, 10, 0, 0).getTime();
    const formattedNextYear = formatSessionRelativeTime(nextYear, now, 'enUS', enLabels);
    expect(formattedNextYear).toContain('2027');
    expect(formattedNextYear).not.toContain('-');
  });

  it('formats full localized timestamp for hover tooltips', () => {
    const ts = new Date(2026, 10, 30, 10, 15, 0).getTime();
    const fullEn = formatSessionFullTimestamp(ts, 'enUS');
    const fullZh = formatSessionFullTimestamp(ts, 'zhCN');
    expect(fullEn).toContain('2026');
    expect(fullZh).toContain('2026');
    expect(formatSessionFullTimestamp(0, 'enUS')).toBe('');
  });

  it('computes archive deletion timestamp and remaining days accurately', () => {
    const archivedAt = new Date(2026, 10, 1, 11, 0, 0).getTime();
    expect(getArchiveDeletionTimestamp(archivedAt, 0)).toBeNull();
    expect(getArchiveRemainingDays(archivedAt, 0, archivedAt)).toBeNull();

    // Right after archiving with 30-day retention -> 30 days remaining
    expect(getArchiveRemainingDays(archivedAt, 30, archivedAt + 1000)).toBe(30);

    // 18 days later -> 12 days remaining
    const day18 = new Date(2026, 10, 19, 11, 0, 0).getTime();
    expect(getArchiveRemainingDays(archivedAt, 30, day18)).toBe(12);

    // Same calendar day as deletion -> 0 ("Deletes today")
    const deleteDayMorning = new Date(2026, 11, 1, 8, 0, 0).getTime();
    expect(getArchiveRemainingDays(archivedAt, 30, deleteDayMorning)).toBe(0);

    // Already past deletion -> 0
    const pastDelete = new Date(2026, 11, 5, 8, 0, 0).getTime();
    expect(getArchiveRemainingDays(archivedAt, 30, pastDelete)).toBe(0);
  });
});
