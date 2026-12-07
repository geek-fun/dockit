import { describe, expect, it } from 'vitest';
import {
  canGoBack,
  canGoForward,
  createSessionNavHistory,
  MAX_SESSION_NAV_HISTORY,
  pruneSessionNav,
  pushSessionNav,
  stepSessionNav,
} from '@/common';

describe('sessionNavigation', () => {
  it('creates empty and initialized history states', () => {
    const empty = createSessionNavHistory();
    expect(empty).toEqual({ entries: [], index: -1 });
    expect(canGoBack(empty)).toBe(false);
    expect(canGoForward(empty)).toBe(false);

    const initialized = createSessionNavHistory('s1');
    expect(initialized).toEqual({ entries: ['s1'], index: 0 });
    expect(canGoBack(initialized)).toBe(false);
    expect(canGoForward(initialized)).toBe(false);

    const draft = createSessionNavHistory('');
    expect(draft).toEqual({ entries: [''], index: 0 });
  });

  it('pushes entries immutably, deduplicates adjacent hits, and drops forward branch', () => {
    const h0 = createSessionNavHistory();
    const h1 = pushSessionNav(h0, 's1');
    const h2 = pushSessionNav(h1, 's2');
    const h2Dup = pushSessionNav(h2, 's2');
    const h3 = pushSessionNav(h2, 's3');

    expect(h0).toEqual({ entries: [], index: -1 });
    expect(h2Dup).toBe(h2);
    expect(h3).toEqual({ entries: ['s1', 's2', 's3'], index: 2 });

    const stepped = stepSessionNav(h3, -1);
    expect(stepped.targetId).toBe('s2');
    expect(canGoBack(stepped.history)).toBe(true);
    expect(canGoForward(stepped.history)).toBe(true);

    const branched = pushSessionNav(stepped.history, 's4');
    expect(branched).toEqual({ entries: ['s1', 's2', 's4'], index: 2 });
    expect(canGoForward(branched)).toBe(false);
  });

  it('replaces empty draft entry when replaceEmpty is set and deduplicates preceding match', () => {
    const withDraft = pushSessionNav(createSessionNavHistory('s1'), '');
    const replaced = pushSessionNav(withDraft, 's2', { replaceEmpty: true });
    expect(replaced).toEqual({ entries: ['s1', 's2'], index: 1 });

    const deduped = pushSessionNav(withDraft, 's1', { replaceEmpty: true });
    expect(deduped).toEqual({ entries: ['s1'], index: 0 });

    const normal = pushSessionNav(withDraft, 's2');
    expect(normal).toEqual({ entries: ['s1', '', 's2'], index: 2 });
  });

  it('trims entries to maxLength', () => {
    const built = ['s1', 's2', 's3', 's4'].reduce(
      (acc, id) => pushSessionNav(acc, id, { maxLength: 3 }),
      createSessionNavHistory(),
    );
    expect(built).toEqual({ entries: ['s2', 's3', 's4'], index: 2 });
    expect(MAX_SESSION_NAV_HISTORY).toBe(50);
  });

  it('steps back and forward within bounds without mutating history', () => {
    const history = { entries: ['s1', 's2', 's3'], index: 1 };
    const back = stepSessionNav(history, -1);
    expect(back).toEqual({ history: { entries: ['s1', 's2', 's3'], index: 0 }, targetId: 's1' });
    expect(stepSessionNav(back.history, -1)).toEqual({
      history: back.history,
      targetId: undefined,
    });

    const forward = stepSessionNav(history, 1);
    expect(forward).toEqual({
      history: { entries: ['s1', 's2', 's3'], index: 2 },
      targetId: 's3',
    });
    expect(stepSessionNav(forward.history, 1)).toEqual({
      history: forward.history,
      targetId: undefined,
    });
    expect(history.index).toBe(1);
  });

  it('prunes invalid ids, keeps empty draft, collapses adjacent duplicates, and syncs activeId', () => {
    const history = { entries: ['s1', 'deleted', 's1', '', 's2', 'gone'], index: 4 };
    const pruned = pruneSessionNav(history, new Set(['s1', 's2']));
    expect(pruned).toEqual({ entries: ['s1', '', 's2'], index: 2 });

    const syncedExisting = pruneSessionNav(history, new Set(['s1', 's2']), 's2');
    expect(syncedExisting).toEqual({ entries: ['s1', '', 's2'], index: 2 });

    const syncedNew = pruneSessionNav(history, new Set(['s1', 's2']), 's3');
    expect(syncedNew).toEqual({ entries: ['s1', '', 's2', 's3'], index: 3 });

    const allRemoved = pruneSessionNav(
      { entries: ['a', 'b'], index: 1 },
      new Set<string>(),
      'fallback',
    );
    expect(allRemoved).toEqual({ entries: ['fallback'], index: 0 });

    const allRemovedNoActive = pruneSessionNav(
      { entries: ['a', 'b'], index: 1 },
      new Set<string>(),
    );
    expect(allRemovedNoActive).toEqual({ entries: [], index: -1 });

    const leadingDeleted = pruneSessionNav(
      { entries: ['deleted', 's2'], index: 0 },
      new Set(['s2']),
    );
    expect(leadingDeleted).toEqual({ entries: ['s2'], index: 0 });
  });
});
