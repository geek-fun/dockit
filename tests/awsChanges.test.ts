import { it, expect, vi } from 'vitest';
import {
  applyDynamoChanges,
  editablePartiqlTable,
  planDynamoChanges,
  type ChangeResult,
} from '../src/views/editor/dynamo-editor/utils/dynamo-changes';
import { proposalFields } from '../src/components/connection-safety/proposals';
vi.mock('@/common', () => ({ jsonify: JSON }));
const keys = [{ name: 'id', type: 'N' }];
const rows = ['old', 'ok', undefined, 'later'].map((state, i) => ({
  item: { id: 9007199254740993n + BigInt(i), state },
  types: { state: 'S' },
}));
const replacement = { key: 'state', type: 'S', value: 'new' };
it('builds a conditional proposal for each real change without rounding numeric keys', () => {
  const plans = planDynamoChanges(rows, keys, 'state', replacement);
  expect(plans).toHaveLength(4);
  expect(plans[0].keys[0].value).toBe('9007199254740993');
  expect(plans[2].expected).toEqual([]);
  expect(planDynamoChanges(rows, keys, 'state')).toHaveLength(3);
  expect(planDynamoChanges(rows, keys, 'id')).toEqual([]);
  expect(planDynamoChanges(rows, keys, 'state', { ...replacement, value: 'ok' })).toHaveLength(3);
  expect(proposalFields(JSON.stringify(plans[0]))).toEqual([
    { field: 'state', before: 'S · "old"', after: 'S · "new"' },
  ]);
  expect(proposalFields(JSON.stringify({ body: { doc: { amount: 0 } } }))).toEqual([
    { field: 'amount', after: '0' },
  ]);
  expect(
    proposalFields(JSON.stringify({ update: { $set: { flag: false }, $unset: { old: '' } } })),
  ).toEqual([{ field: 'flag', after: 'false' }, { field: 'old' }]);
});
it('continues after an optimistic conflict but stops on an unknown outcome', async () => {
  const write = vi
    .fn()
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce({ status: 409 })
    .mockRejectedValueOnce(new Error('network'));
  const results: ChangeResult[] = [];
  await applyDynamoChanges(
    planDynamoChanges(rows, keys, 'state', replacement),
    write,
    () => true,
    r => results.push(r),
  );
  expect(results.map(r => r.status)).toEqual(['success', 'conflict', 'failed', 'cancelled']);
  expect(write).toHaveBeenCalledTimes(3);
});
it('stops queued row writes if the current connection changes', async () => {
  let current = true;
  const write = vi.fn(async () => {
    current = false;
  });
  await applyDynamoChanges(
    planDynamoChanges(rows, keys, 'state', replacement),
    write,
    () => current,
    () => undefined,
  );
  expect(write).toHaveBeenCalledTimes(1);
});

it('binds item edits to complete rows from the queried table', () => {
  expect(editablePartiqlTable('SELECT * FROM "orders"."byDate" WHERE id=1')).toBe('orders');
  expect(editablePartiqlTable('select * from archive;')).toBe('archive');
  expect(editablePartiqlTable('SELECT id AS pk FROM orders')).toBeUndefined();
  expect(editablePartiqlTable('DELETE FROM orders RETURNING ALL OLD *')).toBeUndefined();
});
