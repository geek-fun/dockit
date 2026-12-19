import type { DynamoAttributeItem } from '@/datasources';
import { buildDynamoEditForm } from './dynamo-edit-form';

export type DynamoChange = {
  keys: DynamoAttributeItem[];
  attributes: DynamoAttributeItem[];
  removed: string[];
  expected: DynamoAttributeItem[];
};

export const planDynamoChanges = (
  rows: Array<{ item: Record<string, unknown>; types: Record<string, string> }>,
  keys: { name: string; type: string }[],
  field: string,
  replacement?: DynamoAttributeItem,
): DynamoChange[] => {
  if (
    !field ||
    !keys.length ||
    keys.some(key => key.name === field) ||
    (replacement && replacement.key !== field)
  )
    return [];
  return rows.flatMap(({ item, types }) => {
    const original = buildDynamoEditForm(item, types, keys);
    if (original.keys.length !== keys.length) throw new Error('Missing item key');
    const expected = original.attributes.filter(a => a.key === field);
    if (!replacement && !expected.length) return [];
    if (
      replacement &&
      expected.length &&
      expected[0].type === replacement.type &&
      expected[0].value === replacement.value
    )
      return [];
    return [
      {
        keys: original.keys,
        attributes: replacement ? [replacement] : [],
        removed: replacement ? [] : [field],
        expected,
      },
    ];
  });
};

export type ChangeResult = {
  status: 'success' | 'conflict' | 'failed' | 'cancelled';
  detail?: string;
};
export const applyDynamoChanges = async (
  changes: readonly DynamoChange[],
  write: (change: DynamoChange) => Promise<unknown>,
  current: () => boolean,
  report: (result: ChangeResult) => void,
): Promise<void> => {
  let stop = false;
  for (const change of changes) {
    if (stop || !current()) {
      report({ status: 'cancelled' });
      continue;
    }
    try {
      await write(change);
      report({ status: 'success' });
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      const conflict = (e as { status?: number })?.status === 409;
      report({ status: conflict ? 'conflict' : 'failed', detail });
      if (!conflict) stop = true;
    }
  }
};

// Only complete rows from an unambiguous table can back an edit or delete.
export const editablePartiqlTable = (statement?: string | null): string | undefined => {
  const match = statement?.match(
    /^\s*select\s+\*\s+from\s+(?:"([\w.-]+)"|([a-zA-Z_][\w-]*))(?=\s|\.|;|$)/i,
  );
  return match?.[1] ?? match?.[2];
};
