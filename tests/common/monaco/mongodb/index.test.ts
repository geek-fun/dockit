import { describe, expect, it, vi } from 'vitest';
import {
  registerMongodbLanguage,
  mongoSampleQueries,
  setMongoDynamicOptions,
  getMongoDynamicOptions,
  mongodb,
} from '../../../../src/common/monaco/mongodb/index';

vi.mock('monaco-editor', () => ({
  self: { MonacoEnvironment: {} },
  editor: {
    setModelMarkers: vi.fn(),
  },
  languages: {
    register: vi.fn(),
    setMonarchTokensProvider: vi.fn(),
    setLanguageConfiguration: vi.fn(),
    registerCompletionItemProvider: vi.fn(),
    CompletionItemKind: {},
    CompletionItemInsertTextRule: {},
  },
  Range: {},
  Position: {},
  MarkerSeverity: {
    Error: 8,
    Warning: 4,
  },
}));

describe('MongoDB Language Registration', () => {
  describe('mongodb language definition', () => {
    it('should have mongodb id', () => {
      expect(mongodb.id).toBe('mongodb');
    });

    it('should have rules', () => {
      expect(mongodb.rules).toBeDefined();
    });

    it('should have languageConfiguration', () => {
      expect(mongodb.languageConfiguration).toBeDefined();
    });

    it('should have tokenizer in rules', () => {
      expect(mongodb.rules.tokenizer).toBeDefined();
    });

    it('should have keywords in rules', () => {
      expect(mongodb.rules.keywords).toBeDefined();
      expect(Array.isArray(mongodb.rules.keywords)).toBe(true);
    });

    it('should have mongoGlobals in rules', () => {
      expect(mongodb.rules.mongoGlobals).toBeDefined();
      expect(Array.isArray(mongodb.rules.mongoGlobals)).toBe(true);
    });

    it('should have mongoMethods in rules', () => {
      expect(mongodb.rules.mongoMethods).toBeDefined();
      expect(Array.isArray(mongodb.rules.mongoMethods)).toBe(true);
    });

    it('should have aggregationStages in rules', () => {
      expect(mongodb.rules.aggregationStages).toBeDefined();
      expect(Array.isArray(mongodb.rules.aggregationStages)).toBe(true);
    });

    it('should have comments configuration', () => {
      expect(mongodb.languageConfiguration.comments).toBeDefined();
      expect(mongodb.languageConfiguration.comments.lineComment).toBe('//');
      expect(mongodb.languageConfiguration.comments.blockComment).toEqual(['/*', '*/']);
    });

    it('should have brackets configuration', () => {
      expect(mongodb.languageConfiguration.brackets).toBeDefined();
      expect(mongodb.languageConfiguration.brackets).toContainEqual(['{', '}']);
      expect(mongodb.languageConfiguration.brackets).toContainEqual(['[', ']']);
      expect(mongodb.languageConfiguration.brackets).toContainEqual(['(', ')']);
    });

    it('should have autoClosingPairs configuration', () => {
      expect(mongodb.languageConfiguration.autoClosingPairs).toBeDefined();
      expect(mongodb.languageConfiguration.autoClosingPairs.length).toBeGreaterThan(0);
    });

    it('should have surroundingPairs configuration', () => {
      expect(mongodb.languageConfiguration.surroundingPairs).toBeDefined();
      expect(mongodb.languageConfiguration.surroundingPairs.length).toBeGreaterThan(0);
    });

    it('should have wordPattern matching $ operators', () => {
      const pattern = mongodb.languageConfiguration.wordPattern;
      expect(pattern).toBeInstanceOf(RegExp);
      expect('$match'.match(pattern)?.[0]).toBe('$match');
      expect('$'.match(pattern)?.[0]).toBe('$');
      expect('collection'.match(pattern)?.[0]).toBe('collection');
    });

    it('should keep numbers and non-ASCII identifiers as whole words', () => {
      const pattern = mongodb.languageConfiguration.wordPattern;
      expect('100'.match(pattern)?.[0]).toBe('100');
      expect('0x1F'.match(pattern)?.[0]).toBe('0x1F');
      expect('9223372036854775807'.match(pattern)?.[0]).toBe('9223372036854775807');
      expect('café'.match(pattern)?.[0]).toBe('café');
      expect('用户'.match(pattern)?.[0]).toBe('用户');
      expect('limit(100) { $gte: 18 }'.match(new RegExp(pattern.source, 'g'))).toEqual([
        'limit',
        '100',
        '$gte',
        '18',
      ]);
    });
  });

  describe('registerMongodbLanguage', () => {
    it('should register the language', () => {
      const mockMonaco = {
        languages: {
          register: vi.fn(),
          setMonarchTokensProvider: vi.fn(),
          setLanguageConfiguration: vi.fn(),
          registerCompletionItemProvider: vi.fn(),
        },
      };

      registerMongodbLanguage(mockMonaco as any);

      expect(mockMonaco.languages.register).toHaveBeenCalledWith({ id: 'mongodb' });
    });

    it('should set monarch tokens provider', () => {
      const mockMonaco = {
        languages: {
          register: vi.fn(),
          setMonarchTokensProvider: vi.fn(),
          setLanguageConfiguration: vi.fn(),
          registerCompletionItemProvider: vi.fn(),
        },
      };

      registerMongodbLanguage(mockMonaco as any);

      expect(mockMonaco.languages.setMonarchTokensProvider).toHaveBeenCalledWith(
        'mongodb',
        expect.any(Object),
      );
    });

    it('should set language configuration', () => {
      const mockMonaco = {
        languages: {
          register: vi.fn(),
          setMonarchTokensProvider: vi.fn(),
          setLanguageConfiguration: vi.fn(),
          registerCompletionItemProvider: vi.fn(),
        },
      };

      registerMongodbLanguage(mockMonaco as any);

      expect(mockMonaco.languages.setLanguageConfiguration).toHaveBeenCalledWith(
        'mongodb',
        expect.any(Object),
      );
    });

    it('should register completion item provider', () => {
      const mockMonaco = {
        languages: {
          register: vi.fn(),
          setMonarchTokensProvider: vi.fn(),
          setLanguageConfiguration: vi.fn(),
          registerCompletionItemProvider: vi.fn(),
        },
      };

      registerMongodbLanguage(mockMonaco as any);

      expect(mockMonaco.languages.registerCompletionItemProvider).toHaveBeenCalledWith(
        'mongodb',
        expect.objectContaining({
          triggerCharacters: expect.any(Array),
          provideCompletionItems: expect.any(Function),
        }),
      );
    });
  });

  describe('setMongoDynamicOptions', () => {
    it('should set collection names', () => {
      const testUri = 'test-uri-1';
      setMongoDynamicOptions(testUri, { collectionNames: ['users', 'orders'] });
      const options = getMongoDynamicOptions(testUri);
      expect(options.collectionNames).toEqual(['users', 'orders']);
    });

    it('should set database names', () => {
      const testUri = 'test-uri-2';
      setMongoDynamicOptions(testUri, { databaseNames: ['mydb', 'testdb'] });
      const options = getMongoDynamicOptions(testUri);
      expect(options.databaseNames).toEqual(['mydb', 'testdb']);
    });

    it('should set active collection', () => {
      const testUri = 'test-uri-3';
      setMongoDynamicOptions(testUri, { activeCollection: 'users' });
      const options = getMongoDynamicOptions(testUri);
      expect(options.activeCollection).toBe('users');
    });

    it('should handle empty options', () => {
      const testUri = 'test-uri-4';
      setMongoDynamicOptions(testUri, {});
      const options = getMongoDynamicOptions(testUri);
      expect(options.collectionNames).toBeUndefined();
      expect(options.databaseNames).toBeUndefined();
      expect(options.activeCollection).toBeUndefined();
    });
  });

  describe('getMongoDynamicOptions', () => {
    it('should return empty options by default', () => {
      const testUri = 'test-uri-get-1';
      const options = getMongoDynamicOptions(testUri);
      expect(options).toEqual({});
    });

    it('should return previously set options', () => {
      const testUri = 'test-uri-get-2';
      setMongoDynamicOptions(testUri, {
        collectionNames: ['col1'],
        databaseNames: ['db1'],
        activeCollection: 'col1',
      });

      const options = getMongoDynamicOptions(testUri);
      expect(options.collectionNames).toEqual(['col1']);
      expect(options.databaseNames).toEqual(['db1']);
      expect(options.activeCollection).toBe('col1');
    });
  });

  describe('mongoSampleQueries', () => {
    it('should have all required sample queries', () => {
      const requiredQueries = [
        'findAll',
        'findOne',
        'findWithFilter',
        'aggregate',
        'countDocuments',
        'insertOne',
        'insertMany',
        'updateOne',
        'updateMany',
        'deleteOne',
        'deleteMany',
        'createIndex',
        'distinct',
        'bulkWrite',
      ];

      requiredQueries.forEach(query => {
        expect(mongoSampleQueries[query as keyof typeof mongoSampleQueries]).toBeDefined();
      });
    });

    it('should have valid MongoDB shell syntax in all samples', () => {
      Object.entries(mongoSampleQueries).forEach(([_key, query]) => {
        expect(query).toBeDefined();
        expect(typeof query).toBe('string');
        expect(query.length).toBeGreaterThan(0);
        expect(query).toContain('db.');
      });
    });
  });
});
