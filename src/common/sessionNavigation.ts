export const MAX_SESSION_NAV_HISTORY = 50;

export type SessionNavHistory = {
  entries: ReadonlyArray<string>;
  index: number;
};

export const createSessionNavHistory = (initialId?: string): SessionNavHistory =>
  initialId === undefined
    ? { entries: [], index: -1 }
    : {
        entries: [initialId],
        index: 0,
      };

export const canGoBack = (history: SessionNavHistory): boolean => history.index > 0;

export const canGoForward = (history: SessionNavHistory): boolean =>
  history.index >= 0 && history.index < history.entries.length - 1;

const trimHistory = (entries: ReadonlyArray<string>, maxLength: number): SessionNavHistory => {
  const trimmed = entries.length > maxLength ? entries.slice(entries.length - maxLength) : entries;
  return {
    entries: trimmed,
    index: trimmed.length - 1,
  };
};

export const pushSessionNav = (
  history: SessionNavHistory,
  targetId: string,
  options?: { replaceEmpty?: boolean; maxLength?: number },
): SessionNavHistory => {
  const maxLength = options?.maxLength ?? MAX_SESSION_NAV_HISTORY;
  if (history.index < 0 || history.entries.length === 0) {
    return {
      entries: [targetId],
      index: 0,
    };
  }

  const current = history.entries[history.index];
  if (current === targetId) return history;

  if (options?.replaceEmpty && current === '' && targetId !== '') {
    const before = history.entries.slice(0, history.index);
    const next = before[before.length - 1] === targetId ? before : [...before, targetId];
    return trimHistory(next, maxLength);
  }

  return trimHistory([...history.entries.slice(0, history.index + 1), targetId], maxLength);
};

export const stepSessionNav = (
  history: SessionNavHistory,
  delta: -1 | 1,
): { history: SessionNavHistory; targetId: string | undefined } => {
  const nextIndex = history.index + delta;
  if (nextIndex < 0 || nextIndex >= history.entries.length) {
    return { history, targetId: undefined };
  }

  return {
    history: {
      entries: history.entries,
      index: nextIndex,
    },
    targetId: history.entries[nextIndex],
  };
};

export const pruneSessionNav = (
  history: SessionNavHistory,
  validIds: ReadonlySet<string>,
  activeId?: string,
): SessionNavHistory => {
  const reduced = history.entries.reduce<{ entries: string[]; index: number }>(
    (acc, id, originalIndex) => {
      if (id !== '' && !validIds.has(id)) return acc;
      const previous = acc.entries[acc.entries.length - 1];
      const nextEntries = previous === id ? acc.entries : [...acc.entries, id];
      const nextIndex = originalIndex <= history.index ? nextEntries.length - 1 : acc.index;
      return { entries: nextEntries, index: nextIndex };
    },
    { entries: [], index: -1 },
  );

  const base: SessionNavHistory =
    reduced.entries.length === 0
      ? { entries: [], index: -1 }
      : {
          entries: reduced.entries,
          index: reduced.index === -1 ? 0 : reduced.index,
        };

  if (activeId === undefined) return base;
  if (base.index === -1) return createSessionNavHistory(activeId);
  if (base.entries[base.index] === activeId) return base;
  return pushSessionNav(base, activeId);
};
