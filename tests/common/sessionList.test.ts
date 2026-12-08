import { describe, expect, it } from 'vitest';
import {
  filterSessions,
  partitionSessions,
  pickNextActiveSessionId,
  type SearchableSessionItem,
  type SessionListItem,
} from '@/common';

describe('sessionList', () => {
  const sample: SessionListItem[] = [
    { id: 'r1', updated_at: 100, pinned_at: null, archived_at: null },
    { id: 'p1', updated_at: 200, pinned_at: 10, archived_at: null },
    { id: 'p2', updated_at: 200, pinned_at: 20, archived_at: null },
    { id: 'p3', updated_at: 300, pinned_at: 5, archived_at: null },
    { id: 'r2', updated_at: 400, pinned_at: null, archived_at: null },
    { id: 'a1', updated_at: 999, pinned_at: null, archived_at: 50 },
    { id: 'a2', updated_at: 10, pinned_at: null, archived_at: 80 },
  ];

  it('partitions into pinned, recent, and archived with proper ordering and without mutating input', () => {
    const snapshot = sample.map(s => ({ ...s }));
    const { pinned, recent, archived } = partitionSessions(sample);

    // Pinned: updated_at DESC, tie-breaker pinned_at DESC
    expect(pinned.map(s => s.id)).toEqual(['p3', 'p2', 'p1']);
    // Recent: updated_at DESC
    expect(recent.map(s => s.id)).toEqual(['r2', 'r1']);
    // Archived: archived_at DESC
    expect(archived.map(s => s.id)).toEqual(['a2', 'a1']);
    // Input untouched
    expect(sample).toEqual(snapshot);
  });

  it('picks next active unarchived session skipping excluded and archived items', () => {
    expect(pickNextActiveSessionId(sample)).toBe('r2');
    expect(pickNextActiveSessionId(sample, 'r2')).toBe('p3');

    const onlyArchived: SessionListItem[] = [
      { id: 'a1', updated_at: 500, archived_at: 100 },
      { id: 'a2', updated_at: 400, archived_at: 200 },
    ];
    expect(pickNextActiveSessionId(onlyArchived)).toBeUndefined();
  });

  it('filters sessions by title, non-detached source alias, and message content', () => {
    const items: Array<SearchableSessionItem & { title: string }> = [
      {
        id: 's1',
        title: 'Cluster Health Audit',
        updated_at: 300,
        sources: [{ alias: 'prod-es' }, { alias: 'legacy-removed', detached: true }],
        messages: [{ content: 'Check unassigned shards' }],
      },
      {
        id: 's2',
        title: 'Untitled',
        updated_at: 200,
        sources: [{ alias: 'analytics-dynamo' }],
        messages: [{ content: 'Inspect order latency spike' }],
      },
    ];

    const all = filterSessions(items, '   ', s => s.title);
    expect(all.map(s => s.id)).toEqual(['s1', 's2']);
    expect(all).not.toBe(items);

    expect(filterSessions(items, 'HEALTH', s => s.title).map(s => s.id)).toEqual(['s1']);
    expect(filterSessions(items, 'dynamo', s => s.title).map(s => s.id)).toEqual(['s2']);
    expect(filterSessions(items, 'legacy-removed', s => s.title)).toEqual([]);
    expect(filterSessions(items, 'LATENCY', s => s.title).map(s => s.id)).toEqual(['s2']);
    expect(filterSessions(items, 'no-such-term', s => s.title)).toEqual([]);
  });
});
