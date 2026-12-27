import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(__dirname, '../../src/assets/styles/index.css'), 'utf8');
const iconSfc = readFileSync(join(__dirname, '../../src/components/file-type-icon.vue'), 'utf8');
const fileListSfc = readFileSync(
  join(__dirname, '../../src/views/file/components/file-list.vue'),
  'utf8',
);

const parseTokens = (block: string): Set<string> =>
  new Set([...block.matchAll(/--([\w-]+)\s*:/g)].map(([, name]) => name));

const lightTokens = parseTokens(css.match(/:root\s*\{([^}]+)\}/)![1]);
const darkTokens = parseTokens(css.match(/\[theme='dark'\]\s*\{([^}]+)\}/)![1]);

describe('FileTypeIcon design and theme contract', () => {
  it('defines every referenced --file-icon-* token in both light and dark themes', () => {
    const referenced = new Set(
      [...iconSfc.matchAll(/var\(--(file-icon-[\w-]+)\)/g)].map(([, name]) => name),
    );

    expect(referenced.size).toBeGreaterThan(0);

    referenced.forEach(token => {
      expect(lightTokens.has(token)).toBe(true);
      expect(darkTokens.has(token)).toBe(true);
    });
  });

  it('keeps FileTypeIcon free of hardcoded hex or rgb colors', () => {
    expect(iconSfc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(iconSfc).not.toMatch(/rgba?\(/);
  });

  it('uses corner badges for db query files and centered lines for unknown files', () => {
    expect(iconSfc).toContain('v-if="kind === \'unknown\'" class="unknown-lines"');
    expect(iconSfc).toContain('class="corner-badge"');
    expect(iconSfc).toContain('v-if="kind === \'search\'"');
    expect(iconSfc).toContain('v-else-if="kind === \'partiql\'"');
    expect(iconSfc).toContain('v-else-if="kind === \'mongo\'"');
    expect(iconSfc).toContain('prefers-reduced-motion: reduce');
  });

  it('renders 48px desktop tiles and 32px touch list icons', () => {
    expect(fileListSfc).toContain('<FileTypeIcon');
    expect(fileListSfc).toContain(':size="isMobile ? 32 : 48"');
    expect(fileListSfc).toContain('resolveFileIconKind');
    expect(fileListSfc).toContain('isSupportedQueryFile');
    expect(fileListSfc).toContain('prefers-reduced-motion: reduce');
  });
});
