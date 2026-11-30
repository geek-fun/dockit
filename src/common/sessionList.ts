export type SessionListItem = {
  id: string;
  updated_at: number;
  created_at?: number;
  pinned_at?: number | null;
  archived_at?: number | null;
};

export type PartitionedSessions<T extends SessionListItem> = {
  pinned: T[];
  recent: T[];
  archived: T[];
};

const comparePinned = (a: SessionListItem, b: SessionListItem): number =>
  (b.updated_at ?? 0) - (a.updated_at ?? 0) || (b.pinned_at ?? 0) - (a.pinned_at ?? 0);

const compareRecent = (a: SessionListItem, b: SessionListItem): number =>
  (b.updated_at ?? 0) - (a.updated_at ?? 0) || (b.created_at ?? 0) - (a.created_at ?? 0);

const compareArchived = (a: SessionListItem, b: SessionListItem): number =>
  (b.archived_at ?? 0) - (a.archived_at ?? 0) || (b.updated_at ?? 0) - (a.updated_at ?? 0);

export const partitionSessions = <T extends SessionListItem>(
  sessions: ReadonlyArray<T>,
): PartitionedSessions<T> => ({
  pinned: sessions.filter(s => s.archived_at == null && s.pinned_at != null).sort(comparePinned),
  recent: sessions.filter(s => s.archived_at == null && s.pinned_at == null).sort(compareRecent),
  archived: sessions.filter(s => s.archived_at != null).sort(compareArchived),
});

export const pickNextActiveSessionId = <T extends SessionListItem>(
  sessions: ReadonlyArray<T>,
  excludeId?: string,
): string | undefined => {
  const candidates = sessions
    .filter(s => s.id !== excludeId && s.archived_at == null)
    .sort(compareRecent);
  return candidates[0]?.id;
};
