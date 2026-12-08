import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { enUS } from '../../src/lang/enUS';

type Nested = { [key: string]: unknown };

const isPlainObject = (value: unknown): value is Nested =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const keyPaths = (source: Nested, prefix = ''): Array<string> =>
  Object.entries(source).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return isPlainObject(value) ? keyPaths(value, path) : [path];
  });

const sourceRoot = join(__dirname, '../../src');
const collectSources = (dir: string): Array<string> =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return collectSources(path);
    return /\.(vue|ts)$/.test(name) ? [path] : [];
  });

// Matches lang.t('key'), $t('key') and t('key'). Template literals containing
// interpolation (e.g. `connection.sortBy.${key}`) are skipped — they cannot be
// verified statically.
const KEY_USAGE = /\b(?:lang\.t|\$t|t)\(\s*(['"])([A-Za-z0-9_.-]+)\1/g;

const usedKeys = collectSources(sourceRoot).flatMap(file => {
  const source = readFileSync(file, 'utf8');
  return [...source.matchAll(KEY_USAGE)].map(([, , key]) => ({
    key,
    file: relative(sourceRoot, file),
  }));
});

describe('i18n key usage', () => {
  const enSet = new Set(keyPaths(enUS as Nested));

  it('defines every statically referenced translation key in enUS', () => {
    const missing = usedKeys
      .filter(({ key }) => !enSet.has(key))
      .map(({ key, file }) => `${key} (used in src/${file})`);

    expect([...new Set(missing)]).toEqual([]);
  });
});
