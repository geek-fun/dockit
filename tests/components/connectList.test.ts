import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sfc = readFileSync(
  join(__dirname, '../../src/views/connect/components/connect-list.vue'),
  'utf8',
);
const script = sfc.slice(sfc.indexOf('<script setup'), sfc.indexOf('</script>'));

describe('connect-list filter persistence contract', () => {
  it('binds the filter and sort to the connection store, not to component-local refs', () => {
    const storeBindings = script.match(/storeToRefs\(connectionStore\)/g) ?? [];

    expect(storeBindings).toHaveLength(1);
    expect(script).toMatch(
      /const \{[^}]*\blistFilter\b[^}]*\blistSortKey\b[^}]*\blistSortDir\b[^}]*\} = storeToRefs\(connectionStore\)/,
    );
    expect(script).not.toMatch(/const (listFilter|listSortKey|listSortDir) = ref\(/);
  });

  it('wires the filter input, its clear button and both sort controls to the store bindings', () => {
    const input = sfc.match(/<SearchInput[\s\S]*?\/>/)?.[0] ?? '';
    const clearButton = sfc.match(/<button v-if="[^"]*" class="filter-clear-btn"[^>]*>/)?.[0] ?? '';

    expect(input).toContain('v-model="listFilter"');
    expect(clearButton).toContain('v-if="listFilter"');
    expect(clearButton).toContain('@click="listFilter = \'\'"');
    expect(sfc).toContain('connection.sortBy.${listSortKey}');
    expect(sfc).toContain('v-if="listSortKey === option.key"');
    expect(sfc).toContain('connection.sortBy.${listSortDir ===');
  });
});
