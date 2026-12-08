import { describe, expect, it } from 'vitest';
import { isSupportedQueryFile, resolveFileIconKind } from '../../src/common/fileIcon';

describe('resolveFileIconKind', () => {
  it('returns folder whenever isFolder is true regardless of name', () => {
    expect(resolveFileIconKind('queries', true)).toBe('folder');
    expect(resolveFileIconKind('archive.search', true)).toBe('folder');
  });

  it('maps supported query extensions to their dedicated icon kind', () => {
    expect(resolveFileIconKind('single-local.search', false)).toBe('search');
    expect(resolveFileIconKind('es-9.4-bastion.SEARCH', false)).toBe('search');
    expect(resolveFileIconKind('/Users/dev/.dockit/dynamodb-local.partiql', false)).toBe('partiql');
    expect(resolveFileIconKind('C:\\dockit\\MAC-MONGO-V8.MONGO', false)).toBe('mongo');
  });

  it('falls back to unknown for unsupported files, empty names, and bare dotfiles', () => {
    expect(resolveFileIconKind('notes.txt', false)).toBe('unknown');
    expect(resolveFileIconKind('export.json', false)).toBe('unknown');
    expect(resolveFileIconKind('README', false)).toBe('unknown');
    expect(resolveFileIconKind('.search', false)).toBe('unknown');
    expect(resolveFileIconKind('/home/user/.mongo', false)).toBe('unknown');
    expect(resolveFileIconKind('', false)).toBe('unknown');
  });
});

describe('isSupportedQueryFile', () => {
  it('accepts .search, .partiql, and .mongo files case-insensitively', () => {
    expect(isSupportedQueryFile('aws-bastion-test.search')).toBe(true);
    expect(isSupportedQueryFile('/tmp/table.PARTIQL')).toBe(true);
    expect(isSupportedQueryFile('C:\\queries\\users.mongo')).toBe(true);
  });

  it('rejects unsupported extensions and bare dotfiles', () => {
    expect(isSupportedQueryFile('notes.txt')).toBe(false);
    expect(isSupportedQueryFile('backup.json')).toBe(false);
    expect(isSupportedQueryFile('.partiql')).toBe(false);
    expect(isSupportedQueryFile('')).toBe(false);
  });
});
