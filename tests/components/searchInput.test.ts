import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

const sfc = read('src/components/ui/search-input/SearchInput.vue');
const iconClass = sfc.match(/class="([^"]*i-carbon-search[^"]*)"/)?.[1] ?? '';
const inputLine = sfc.match(/<Input[\s\S]*?\/>/)?.[0] ?? '';

describe('SearchInput alignment contract', () => {
  it('vertically centers the magnifier with top-1/2 and -translate-y-1/2', () => {
    expect(iconClass).toContain('top-1/2');
    expect(iconClass).toContain('-translate-y-1/2');
  });

  it('always keeps the icon clear of the text via matching left offset and input padding', () => {
    // Icon sits at left-2.5 (10px) and is 14px wide, so text starts at 24px; pl-8 (32px)
    // clears it with room to spare.
    expect(iconClass).toContain('left-2.5');
    expect(inputLine).toContain("cn('pl-8'");
  });

  it('pins the magnifier to one shared size across every search bar', () => {
    expect(iconClass).toContain('h-3.5');
    expect(iconClass).toContain('w-3.5');
  });

  it('never reintroduces the ad-hoc offsets that made the bars drift', () => {
    expect(iconClass).not.toContain('-translate-y-60%');

    // Inline (absolutely positioned) magnifiers over input fields are the drift source — every
    // one of them must go through SearchInput, which owns the position. Large decorative
    // magnifiers in empty states are unaffected.
    const inlineSearchIcons = [
      'src/views/data-studio/index.vue',
      'src/views/history/index.vue',
      'src/components/model-picker.vue',
      'src/views/connect/components/connect-list.vue',
      'src/views/manage/components/cluster-state.vue',
      'src/views/manage/components/mongo-collection-manage.vue',
      'src/views/manage/components/index-docs-browser-body.vue',
    ].flatMap(rel =>
      [...read(rel).matchAll(/class="([^"]*i-carbon-search[^"]*)"/g)]
        .map(([, classes]) => classes)
        .filter(classes => classes.includes('absolute'))
        .map(classes => `${rel}: ${classes}`),
    );

    expect(inlineSearchIcons).toEqual([]);
  });

  it('is adopted by every list search bar so their icons cannot drift apart', () => {
    const adopters = [
      'src/views/connect/components/connect-list.vue',
      'src/views/history/index.vue',
      'src/components/model-picker.vue',
      'src/views/data-studio/index.vue',
      'src/views/manage/components/cluster-state.vue',
      'src/views/manage/components/mongo-collection-manage.vue',
      'src/views/manage/components/index-docs-browser-body.vue',
    ];

    adopters.forEach(rel => {
      expect(read(rel)).toContain('<SearchInput');
    });
  });
});
