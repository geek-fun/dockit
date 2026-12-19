import { jsonify } from '@/common';

type FieldChange = { field: string; before?: string; after?: string };
type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const render = (v: unknown): string => (v === undefined ? '∅' : jsonify.stringify(v));
const typed = (v: Row): string => String(v.type ?? '') + ' · ' + render(v.value);

export const proposalFields = (preview: string): FieldChange[] => {
  let data: unknown;
  try {
    data = jsonify.parse(preview);
  } catch {
    return [];
  }
  if (!record(data)) return [];
  const fields: FieldChange[] = [];
  const append = (item: Row, prefix: string) => {
    const original = Array.isArray(item.expected) ? item.expected.filter(record) : undefined;
    const before = (key: string) => {
      const prior = original?.find(entry => entry.key === key);
      return prior ? typed(prior) : original ? '∅' : undefined;
    };
    if (Array.isArray(item.attributes)) {
      item.attributes.filter(record).forEach(a => {
        if (typeof a.key === 'string')
          fields.push({ field: prefix + a.key, before: before(a.key), after: typed(a) });
      });
    }
    if (Array.isArray(item.removed)) {
      item.removed.forEach(key => {
        if (typeof key === 'string') fields.push({ field: prefix + key, before: before(key) });
      });
    }
    const patch = item.update ?? item.body ?? item.document;
    if (record(patch)) {
      const changes = patch.doc ?? patch.$set ?? (patch.$unset ? undefined : patch);
      if (record(changes))
        Object.entries(changes).forEach(([field, v]) =>
          fields.push({ field: prefix + field, after: render(v) }),
        );
      if (record(patch.$unset))
        Object.keys(patch.$unset).forEach(field => fields.push({ field: prefix + field }));
    }
  };
  append(data, '');
  for (const list of [data.items, data.documents, data.body]) {
    if (Array.isArray(list))
      list.forEach((entry, i) => {
        if (!record(entry)) return;
        const op = Object.keys(entry)[0];
        if (
          list === data.body &&
          ['create', 'delete', 'index', 'update'].includes(op) &&
          record(entry[op])
        )
          return;
        append(entry.attributes ? entry : { body: entry }, '#' + (i + 1) + ' · ');
      });
  }
  return fields.slice(0, 200);
};
