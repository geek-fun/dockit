import type { ColumnDef } from '@/components/result';
import { inferColumnTypes } from '@/components/result/columnTypes';

export type MongoResultState = {
  documents: Record<string, unknown>[];
  total?: number;
  truncated?: boolean;
  hasData: boolean;
  error: string | null;
  queryTime?: number;
  collection?: string;
  columns: ColumnDef[];
  executed: boolean;
};

const ACTION_COLUMN_WIDTH = '80px' as const;

/**
 * Normalize a raw Mongo query result into the state shape consumed by
 * ResultPanel. Replicates the legacy logic in index.vue's showResultPanel:
 * arrays map 1:1 to documents, single objects wrap into one document, scalars
 * wrap under a "result" key, and a truthy error short-circuits to an empty
 * error state.
 */
export const normalizeMongoResult = (
  content: unknown,
  error?: string | null,
  queryTime?: number,
  collection?: string,
): MongoResultState => {
  if (error) {
    return {
      documents: [],
      error,
      queryTime,
      collection,
      columns: [],
      executed: true,
      hasData: false,
    };
  }

  let documents: Record<string, unknown>[];
  let total: number;
  let hasData: boolean;

  if (Array.isArray(content)) {
    documents = content as Record<string, unknown>[];
    total = content.length;
    hasData = true;
  } else if (
    content !== null &&
    content !== undefined &&
    content !== '' &&
    typeof content === 'object' &&
    Array.isArray((content as Record<string, unknown>)['documents']) &&
    (content as Record<string, unknown>)['truncated'] === true
  ) {
    // Truncated find from the Rust layer: the capped documents plus a flag,
    // and (for unfiltered finds) the server's estimated grand total.
    const payload = content as { documents: Record<string, unknown>[]; total?: unknown };
    documents = payload.documents;
    total =
      typeof payload.total === 'number' && payload.total > payload.documents.length
        ? payload.total
        : payload.documents.length;
    hasData = true;
    return {
      documents,
      total,
      truncated: true,
      hasData,
      error: null,
      queryTime,
      collection,
      columns: deriveMongoColumns(documents, !!collection, 'Actions'),
      executed: true,
    };
  } else if (content !== null && content !== undefined && content !== '') {
    // Plain objects (e.g., write acknowledgments like insertOne result) spread
    // their keys as columns so they render in table view. Scalars wrap under a
    // "result" column.
    if (typeof content === 'object') {
      documents = [content as Record<string, unknown>];
    } else {
      documents = [{ result: content }];
    }
    total = 1;
    hasData = true;
  } else {
    documents = [];
    total = 0;
    hasData = false;
  }

  return {
    documents,
    total,
    hasData,
    error: null,
    queryTime,
    collection,
    columns: deriveMongoColumns(documents, !!collection, 'Actions'),
    executed: true,
  };
};

/**
 * Derive table columns from the first 20 documents. Keys are collected in
 * insertion order (never sorted) and an optional trailing actions column is
 * appended when row actions are shown.
 */
export const deriveMongoColumns = (
  documents: Record<string, unknown>[],
  withActions: boolean,
  actionsTitle: string,
): ColumnDef[] => {
  const keys = new Set<string>();
  for (const doc of documents.slice(0, 20)) {
    for (const key of Object.keys(doc)) {
      keys.add(key);
    }
  }
  const typeHints = inferColumnTypes(documents.slice(0, 20));
  const columns: ColumnDef[] = Array.from(keys).map(key => ({
    key,
    title: key,
    dataType: typeHints[key],
  }));
  if (withActions) {
    columns.push({
      key: 'actions',
      title: actionsTitle,
      width: ACTION_COLUMN_WIDTH,
      align: 'center',
      sticky: 'right',
    });
  }
  return columns;
};

// The native executor returns only the final statement's result. An unknown
// accessor must not make a row editable against the toolbar selection.
export const mongoResultTarget = (code: string) => {
  let offset = 0;
  let depth = 0;
  let last = '';
  const accept = (end: number) => {
    const statement = code.slice(offset, end).trim();
    if (statement.startsWith('db')) last = statement;
    offset = end + 1;
  };
  // Quoted strings can contain separators and even complete example queries.
  const tokens = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[()[\]{};\n]/gs;
  Array.from(code.matchAll(tokens)).forEach(match => {
    const token = match[0];
    if (token.length !== 1) return;
    if ('([{'.includes(token)) depth++;
    else if (')]}'.includes(token)) depth = Math.max(0, depth - 1);
    else if (depth === 0) accept(match.index!);
  });
  accept(code.length);
  const accessor = last.match(
    /^db(?:\.([^\s.(]+)|\.getCollection\(\s*(["'])([^"')]+)\2\s*\)|\[\s*(["'])([^"'\]]+)\4\s*\])\.(\w+)\s*\(/,
  );
  if (!accessor) return;
  return { collection: accessor[1] ?? accessor[3] ?? accessor[5], operation: accessor[6] };
};
