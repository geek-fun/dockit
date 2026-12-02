import {
  clampPopoverTop,
  computeTickWidthPx,
  extractChatTurns,
  findActiveTurnForMessageIndex,
  findActiveTurnFromOffsets,
  loadBookmarkedTurnIds,
  saveBookmarkedTurnIds,
  stripMarkdownForPreview,
  toggleBookmarkedTurnId,
} from '@/common';

const createMemoryStorage = (): Storage => {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: key => store.get(key) ?? null,
    key: index => [...store.keys()][index] ?? null,
    removeItem: key => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
};

beforeAll(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  });
});

describe('chatTurnHistory', () => {
  it('strips markdown formatting into clean preview text', () => {
    const raw = [
      '## Summary',
      '- Created **DocKit #558** — [Add browser UI smoke tests](https://example.com)',
      '> Running `PartiQL` checks',
      '```sql\nSELECT 1\n```',
    ].join('\n');

    expect(stripMarkdownForPreview(raw)).toBe(
      'Summary Created DocKit #558 — Add browser UI smoke tests Running PartiQL checks SELECT 1',
    );
  });

  it('groups multi-step agent loop messages into turns with message indices', () => {
    const turns = extractChatTurns([
      { id: 'u1', role: 'user', content: '## Inspect **orders** table', timestamp: 100 },
      { id: 'a1-tool', role: 'assistant', content: '' },
      { id: 't1', role: 'tool', content: '{"rows": 42}' },
      { id: 'a1-final', role: 'assistant', content: 'Found **42** rows in `orders`.' },
      { id: 'u2', role: 'USER', content: 'Rank top blends' },
      { id: 'a2', role: 'BOT', content: 'Top blend is Espresso Roast.' },
    ]);

    expect(turns).toEqual([
      {
        id: 'u1',
        messageIndex: 0,
        turnIndex: 0,
        prompt: 'Inspect orders table',
        replyPreview: 'Found 42 rows in orders.',
        timestamp: 100,
      },
      {
        id: 'u2',
        messageIndex: 4,
        turnIndex: 1,
        prompt: 'Rank top blends',
        replyPreview: 'Top blend is Espresso Roast.',
        timestamp: undefined,
      },
    ]);
  });

  it('computes fisheye wave widths on focus and resting widths otherwise', () => {
    expect(computeTickWidthPx(3, 3, 0, false)).toBe(24);
    expect(computeTickWidthPx(2, 3, 0, false)).toBe(17);
    expect(computeTickWidthPx(4, 3, 0, false)).toBe(17);
    expect(computeTickWidthPx(1, 3, 0, false)).toBe(12);
    expect(computeTickWidthPx(0, 3, 0, false)).toBe(9);
    expect(computeTickWidthPx(8, 3, 0, false)).toBe(6);

    expect(computeTickWidthPx(2, null, 2, false)).toBe(16);
    expect(computeTickWidthPx(1, null, 2, true)).toBe(11);
    expect(computeTickWidthPx(0, null, 2, false)).toBe(6);
  });

  it('resolves the active turn from message indices and scroll offsets', () => {
    const turns = extractChatTurns([
      { id: 'u1', role: 'user', content: 'One' },
      { id: 'a1', role: 'assistant', content: 'Reply 1' },
      { id: 'u2', role: 'user', content: 'Two' },
      { id: 'a2', role: 'assistant', content: 'Reply 2' },
      { id: 'u3', role: 'user', content: 'Three' },
    ]);

    expect(findActiveTurnForMessageIndex([], 0)).toBe(-1);
    expect(findActiveTurnForMessageIndex(turns, 0)).toBe(0);
    expect(findActiveTurnForMessageIndex(turns, 1)).toBe(0);
    expect(findActiveTurnForMessageIndex(turns, 2)).toBe(1);
    expect(findActiveTurnForMessageIndex(turns, 3)).toBe(1);
    expect(findActiveTurnForMessageIndex(turns, 4)).toBe(2);

    expect(findActiveTurnFromOffsets([], 0)).toBe(-1);
    expect(findActiveTurnFromOffsets([20, 340, 700], 0, 72)).toBe(0);
    expect(findActiveTurnFromOffsets([20, 340, 700], 280, 72)).toBe(1);
    expect(findActiveTurnFromOffsets([20, 340, 700], 680, 72)).toBe(2);
  });

  it('clamps floating preview popover vertically within the container', () => {
    expect(clampPopoverTop(10, 100, 500, 12)).toBe(12);
    expect(clampPopoverTop(250, 100, 500, 12)).toBe(200);
    expect(clampPopoverTop(495, 100, 500, 12)).toBe(388);
  });

  it('toggles and persists bookmarked turn IDs cleanly', () => {
    localStorage.clear();
    const key = 'dockit:chat-bookmarks:s1';

    expect(toggleBookmarkedTurnId([], 'u1')).toEqual(['u1']);
    expect(toggleBookmarkedTurnId(['u1', 'u2'], 'u1')).toEqual(['u2']);

    saveBookmarkedTurnIds(key, ['u1', 'u3']);
    expect(loadBookmarkedTurnIds(key)).toEqual(['u1', 'u3']);

    saveBookmarkedTurnIds(key, []);
    expect(localStorage.getItem(key)).toBeNull();

    localStorage.setItem(key, '{bad json');
    expect(loadBookmarkedTurnIds(key)).toEqual([]);
  });
});
