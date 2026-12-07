import { beforeEach, describe, expect, it, vi } from 'vitest';
import { editor, Position } from 'monaco-editor';
import {
  analyzeMongoContext,
  extractCurrentMongoStatement,
  mongodbCompletionProvider,
} from '../../../../src/common/monaco/mongodb/completion';
import { setMongoDynamicOptions } from '../../../../src/common/monaco/mongodb/index';

vi.mock('monaco-editor', () => ({
  self: { MonacoEnvironment: {} },
  editor: {},
  languages: {
    CompletionItemKind: {
      Method: 1,
      Function: 2,
      Constructor: 3,
      Field: 4,
      Variable: 5,
      Class: 6,
      Interface: 7,
      Module: 8,
      Property: 9,
      Unit: 10,
      Value: 11,
      Enum: 12,
      Keyword: 13,
      Snippet: 14,
      Color: 15,
      File: 16,
      Reference: 17,
      Folder: 18,
      EnumMember: 19,
      Constant: 20,
      Struct: 21,
      Event: 22,
      Operator: 23,
      TypeParameter: 24,
    },
    CompletionItemInsertTextRule: {
      None: 0,
      KeepWhitespace: 1,
      InsertAsSnippet: 4,
    },
  },
  Range: class MockRange {
    constructor(
      public _startLineNumber: number,
      public _startColumn: number,
      public _endLineNumber: number,
      public _endColumn: number,
    ) {}
  },
  Position: class MockPosition {
    constructor(
      public _lineNumber: number,
      public _column: number,
    ) {}
  },
  MarkerSeverity: {
    Error: 8,
    Warning: 4,
    Info: 2,
    Hint: 1,
  },
}));

const createMockModel = (textBefore: string, uri = 'test-model-uri'): editor.ITextModel => {
  const lines = textBefore.split('\n');
  const lastLine = lines[lines.length - 1] ?? '';
  const wordMatch = /(\w*)$/.exec(lastLine);
  const word = wordMatch?.[1] ?? '';
  const endColumn = lastLine.length + 1;
  const startColumn = endColumn - word.length;

  return {
    getValueInRange: vi.fn().mockReturnValue(textBefore),
    getWordUntilPosition: vi.fn().mockReturnValue({
      word,
      startColumn,
      endColumn,
    }),
    getValue: vi.fn().mockReturnValue(textBefore),
    getLineContent: vi.fn((lineNum: number) => lines[lineNum - 1] ?? ''),
    getLineCount: vi.fn().mockReturnValue(lines.length),
    getLineMaxColumn: vi.fn((lineNum: number) => (lines[lineNum - 1]?.length ?? 0) + 1),
    uri: { toString: () => uri },
  } as unknown as editor.ITextModel;
};

const createPositionAtEnd = (textBefore: string): Position => {
  const lines = textBefore.split('\n');
  const lineNumber = lines.length;
  const column = (lines[lineNumber - 1]?.length ?? 0) + 1;
  return { lineNumber, column } as Position;
};

const completeAt = (textBefore: string, uri = 'test-model-uri') =>
  mongodbCompletionProvider(createMockModel(textBefore, uri), createPositionAtEnd(textBefore));

describe('MongoDB Completion Provider', () => {
  beforeEach(() => {
    setMongoDynamicOptions('test-model-uri', { collectionNames: [], databaseNames: [] });
  });

  describe('extractCurrentMongoStatement', () => {
    it('isolates the active statement after previous statements separated by blank lines', () => {
      const result = extractCurrentMongoStatement('db.collection.find({}).limit(100)\n\ndb.col');
      expect(result).toEqual({ statement: 'db.col', inComment: false });
    });

    it('isolates the active statement after a semicolon', () => {
      const result = extractCurrentMongoStatement('db.users.find({}); db.orders.');
      expect(result).toEqual({ statement: 'db.orders.', inComment: false });
    });

    it('returns empty statement on a new line after a completed statement', () => {
      const result = extractCurrentMongoStatement('db.users.find({})\n\n');
      expect(result).toEqual({ statement: '', inComment: false });
    });

    it('preserves multi-line chained cursor calls', () => {
      const text = 'db.users.find({ status: "active" })\n  .sort({ createdAt: -1 })\n  .li';
      const result = extractCurrentMongoStatement(text);
      expect(result).toEqual({ statement: text, inComment: false });
    });

    it('preserves multi-line open brackets and braces', () => {
      const text = 'db.users.find({\n  status: "active",\n  age: { $g';
      const result = extractCurrentMongoStatement(text);
      expect(result).toEqual({ statement: text, inComment: false });
    });

    it('ignores preceding comments and detects cursor inside comments', () => {
      expect(extractCurrentMongoStatement('// header\ndb.users.')).toEqual({
        statement: 'db.users.',
        inComment: false,
      });
      expect(extractCurrentMongoStatement('// db.users.')).toEqual({
        statement: '',
        inComment: true,
      });
      expect(extractCurrentMongoStatement('/* db.users.')).toEqual({
        statement: '',
        inComment: true,
      });
    });
  });

  describe('analyzeMongoContext', () => {
    it('detects afterDb after db. and while typing partial collection names', () => {
      expect(analyzeMongoContext('db.').afterDb).toBe(true);
      expect(analyzeMongoContext('db.').afterDot).toBe(true);
      expect(analyzeMongoContext('db.col').afterDb).toBe(true);
      expect(analyzeMongoContext('db.col').partialToken).toBe('col');
      expect(analyzeMongoContext('db.my-col').afterDb).toBe(true);
      expect(analyzeMongoContext('db.my-col').partialToken).toBe('my-col');
      expect(analyzeMongoContext('db').afterDb).toBe(false);
    });

    it('detects afterDb on subsequent lines after previous statements', () => {
      const context = analyzeMongoContext('db.collection.find({}).limit(100)\n\ndb.col');
      expect(context.afterDb).toBe(true);
      expect(context.partialToken).toBe('col');
    });

    it('detects afterCollection for dot, hyphenated, getCollection, and bracket access', () => {
      expect(analyzeMongoContext('db.users.').afterCollection).toBe(true);
      expect(analyzeMongoContext('db.users.fi').afterCollection).toBe(true);
      expect(analyzeMongoContext('db.users.fi').partialToken).toBe('fi');
      expect(analyzeMongoContext('db.my-events.fi').afterCollection).toBe(true);
      expect(analyzeMongoContext('db.getCollection("users").').afterCollection).toBe(true);
      expect(analyzeMongoContext('db.getCollection("users").fi').afterCollection).toBe(true);
      expect(analyzeMongoContext('db["users"].').afterCollection).toBe(true);
      expect(analyzeMongoContext("db['users'].ag").afterCollection).toBe(true);
    });

    it('detects inCollectionArg inside db.getCollection and db[...]', () => {
      expect(analyzeMongoContext('db.getCollection("us').inCollectionArg).toBe(true);
      expect(analyzeMongoContext('db.getCollection("us').inString).toBe(true);
      expect(analyzeMongoContext('db.getCollection(').inCollectionArg).toBe(true);
      expect(analyzeMongoContext('db["us').inCollectionArg).toBe(true);
      expect(analyzeMongoContext('db[').inCollectionArg).toBe(true);
    });

    it('detects afterCursor after method calls including chained cursor calls', () => {
      expect(analyzeMongoContext('db.users.find({}).').afterCursor).toBe(true);
      expect(analyzeMongoContext('db.users.find({}).li').afterCursor).toBe(true);
      expect(analyzeMongoContext('db.users.find({}).li').partialToken).toBe('li');
      expect(analyzeMongoContext('db.users.find({}).sort({ a: 1 }).sk').afterCursor).toBe(true);
      expect(analyzeMongoContext('db.getCollection("users").find().').afterCursor).toBe(true);
    });

    it('detects afterRs, afterSh, and getSiblingDB', () => {
      expect(analyzeMongoContext('rs.').afterRs).toBe(true);
      expect(analyzeMongoContext('rs.st').afterRs).toBe(true);
      expect(analyzeMongoContext('sh.').afterSh).toBe(true);
      expect(analyzeMongoContext('db.getSiblingDB("other").').afterDb).toBe(true);
    });

    it('detects afterShow and afterUse only after whitespace and with partial input', () => {
      expect(analyzeMongoContext('show').afterShow).toBe(false);
      expect(analyzeMongoContext('show ').afterShow).toBe(true);
      expect(analyzeMongoContext('show col').afterShow).toBe(true);
      expect(analyzeMongoContext('show col').partialToken).toBe('col');

      expect(analyzeMongoContext('use').afterUse).toBe(false);
      expect(analyzeMongoContext('use ').afterUse).toBe(true);
      expect(analyzeMongoContext('use loc').afterUse).toBe(true);
      expect(analyzeMongoContext('use "loc').afterUse).toBe(true);
    });

    it('detects inQuery across find, findOne, nested filters, and $ prefixes', () => {
      expect(analyzeMongoContext('db.users.find(').inQuery).toBe(true);
      expect(analyzeMongoContext('db.users.findOne(').inQuery).toBe(true);
      expect(analyzeMongoContext('db.users.find({ age: { $g').inQuery).toBe(true);
      expect(analyzeMongoContext('db.users.find({ age: { $g').partialToken).toBe('$g');
      expect(analyzeMongoContext('db.users.find({ age: { "$g').inQuery).toBe(true);
      expect(analyzeMongoContext('db.users.find({ age: { "$g').inString).toBe(true);
      expect(analyzeMongoContext('db.users.deleteMany({ status: "old", $o').inQuery).toBe(true);
    });

    it('detects inUpdate even when filter has multiple fields or commas', () => {
      expect(analyzeMongoContext('db.users.updateOne({_id: 1}, ').inUpdate).toBe(true);
      expect(analyzeMongoContext('db.users.updateOne({ a: 1, b: 2 }, { $s').inUpdate).toBe(true);
      expect(
        analyzeMongoContext('db.users.updateMany({ a: 1 }, { $set: { x: 1 }, $i').inUpdate,
      ).toBe(true);
      expect(
        analyzeMongoContext('db.users.updateOne({ a: 1 }, { $set: { x: 1 } }, { u').inUpdateOptions,
      ).toBe(true);
    });

    it('detects pipeline stages, $match queries, $group operators, and $lookup options', () => {
      expect(analyzeMongoContext('db.users.aggregate([').inPipeline).toBe(true);
      expect(analyzeMongoContext('db.users.aggregate([').inPipelineObject).toBe(false);
      expect(analyzeMongoContext('db.users.aggregate([{ $m').inPipeline).toBe(true);
      expect(analyzeMongoContext('db.users.aggregate([{ $m').inPipelineObject).toBe(true);
      expect(
        analyzeMongoContext('db.users.aggregate([{ $match: { active: true } }, { $g').inPipeline,
      ).toBe(true);

      expect(analyzeMongoContext('db.users.aggregate([{ $match: { age: { $g').inQuery).toBe(true);
      expect(
        analyzeMongoContext('db.users.aggregate([{ $group: { _id: "$cat", total: { $s')
          .inAggregation,
      ).toBe(true);
      expect(analyzeMongoContext('db.users.aggregate([{ $lookup: { ').inLookup).toBe(true);
      expect(analyzeMongoContext('db.users.aggregate([{ $lookup: { from: "').inLookupFrom).toBe(
        true,
      );
    });

    it('does not leak aggregation context into subsequent statements', () => {
      const ctx = analyzeMongoContext(
        'db.users.aggregate([{ $match: { status: "active" } }])\n\ndb.orders.',
      );
      expect(ctx.inAggregation).toBe(false);
      expect(ctx.afterCollection).toBe(true);
    });

    it('returns false for all specific contexts when empty', () => {
      const context = analyzeMongoContext('');
      expect(context.afterDot).toBe(false);
      expect(context.afterDb).toBe(false);
      expect(context.afterCollection).toBe(false);
      expect(context.afterCursor).toBe(false);
      expect(context.afterShow).toBe(false);
      expect(context.afterUse).toBe(false);
      expect(context.inQuery).toBe(false);
      expect(context.inUpdate).toBe(false);
      expect(context.inPipeline).toBe(false);
      expect(context.inAggregation).toBe(false);
    });
  });

  describe('mongodbCompletionProvider', () => {
    it('returns show subcommands after show keyword', () => {
      const result = completeAt('show ');
      const labels = result.suggestions.map(s => s.label);
      expect(labels).toContain('dbs');
      expect(labels).toContain('collections');
    });

    it('returns database names after use keyword and while typing partial db name', () => {
      setMongoDynamicOptions('test-model-uri', { databaseNames: ['mydb', 'testdb', 'local'] });
      const result = completeAt('use lo');
      const labels = result.suggestions.map(s => s.label);
      expect(labels).toContain('local');
      expect(labels).toContain('mydb');
      expect(result.suggestions[0].range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 5,
        endColumn: 7,
      });
    });

    it('returns collection names and db methods after db. and on multi-line db.col', () => {
      setMongoDynamicOptions('test-model-uri', {
        collectionNames: ['startup_log', 'collections_meta', 'orders'],
      });
      const result = completeAt('db.collection.find({}).limit(100)\n\ndb.col');
      const labels = result.suggestions.map(s => s.label);

      expect(labels).toContain('startup_log');
      expect(labels).toContain('collections_meta');
      expect(labels).toContain('orders');
      expect(labels).toContain('getCollection');
      expect(labels).toContain('createCollection');
      expect(labels).toContain('getCollectionNames');

      // Range must cover only `col` (columns 4..7 on line 3)
      expect(result.suggestions[0].range).toEqual({
        startLineNumber: 3,
        endLineNumber: 3,
        startColumn: 4,
        endColumn: 7,
      });
    });

    it('computes full replacement range for hyphenated collection names after db.', () => {
      setMongoDynamicOptions('test-model-uri', { collectionNames: ['user-events', 'order-logs'] });
      const result = completeAt('db.user-ev');
      const item = result.suggestions.find(s => s.label === 'user-events');

      expect(item).toBeDefined();
      expect(item?.range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 4,
        endColumn: 11,
      });
    });

    it('returns dotted collection names and collection methods for db.system.vi', () => {
      setMongoDynamicOptions('test-model-uri', { collectionNames: ['system.views', 'users'] });
      const result = completeAt('db.system.vi');
      const dotted = result.suggestions.find(s => s.label === 'system.views');
      const findMethod = result.suggestions.find(s => s.label === 'find');

      expect(dotted).toBeDefined();
      expect(dotted?.range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 4,
        endColumn: 13,
      });
      expect(findMethod).toBeDefined();
      expect(findMethod?.range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 11,
        endColumn: 13,
      });
    });

    it('returns db methods even when dynamic collection options are empty', () => {
      setMongoDynamicOptions('empty-test-uri', {});
      const result = completeAt('db.', 'empty-test-uri');
      const labels = result.suggestions.map(s => s.label);

      expect(labels).toContain('getCollection');
      expect(labels).toContain('createCollection');
      expect(labels).toContain('runCommand');
    });

    it('returns collection names inside db.getCollection(...) and db[...]', () => {
      setMongoDynamicOptions('test-model-uri', { collectionNames: ['users', 'orders'] });

      const inQuotedCall = completeAt('db.getCollection("us');
      const userQuoted = inQuotedCall.suggestions.find(s => s.label === 'users');
      expect(userQuoted?.insertText).toBe('users');
      expect(userQuoted?.range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 19,
        endColumn: 21,
      });

      const inUnquotedCall = completeAt('db.getCollection(');
      const userUnquoted = inUnquotedCall.suggestions.find(s => s.label === 'users');
      expect(userUnquoted?.insertText).toBe('"users"');

      const inBracket = completeAt('db["or');
      expect(inBracket.suggestions.map(s => s.label)).toContain('orders');
    });

    it('returns collection methods after db.collection. and while typing partial method', () => {
      const result = completeAt('db.users.fi');
      const labels = result.suggestions.map(s => s.label);

      expect(labels).toContain('find');
      expect(labels).toContain('findOne');
      expect(labels).toContain('insertOne');
      expect(labels).toContain('aggregate');
      expect(result.suggestions[0].range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 10,
        endColumn: 12,
      });
    });

    it('returns cursor methods when chaining after find(...) or sort(...)', () => {
      const result = completeAt('db.users.find({}).li');
      const labels = result.suggestions.map(s => s.label);

      expect(labels).toContain('limit');
      expect(labels).toContain('sort');
      expect(labels).toContain('skip');
      expect(labels).toContain('projection');
      expect(labels).not.toContain('insertOne');
      expect(result.suggestions[0].range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 19,
        endColumn: 21,
      });
    });

    it('escapes $ in snippet insertText for pipeline stages, query, update, and agg operators', () => {
      const cases = [
        completeAt('db.users.aggregate([{ $m'),
        completeAt('db.users.aggregate(['),
        completeAt('db.users.find({ age: { $g'),
        completeAt('db.users.updateOne({ _id: 1 }, { $s'),
        completeAt('db.users.aggregate([{ $group: { _id: "$cat", total: { $s'),
      ];

      cases.forEach(result => {
        expect(result.suggestions.length).toBeGreaterThan(0);
        result.suggestions.forEach(item => {
          if (item.insertTextRules === 4) {
            // Every `$<letter>` in a snippet must be escaped as `\$<letter>` so Monaco does not
            // interpret MongoDB operators as snippet variables.
            expect(item.insertText).not.toMatch(/(?<!\\)\$[a-zA-Z]/);
          }
        });
      });
    });

    it('does not wrap pipeline stage in duplicate braces when already inside {', () => {
      const insideBrace = completeAt('db.users.aggregate([{ $m');
      const matchInside = insideBrace.suggestions.find(s => s.label === '$match');
      expect(matchInside?.insertText).toBe('\\$match: { $1 }');
      expect(matchInside?.range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 23,
        endColumn: 25,
      });

      const outsideBrace = completeAt('db.users.aggregate([');
      const matchOutside = outsideBrace.suggestions.find(s => s.label === '$match');
      expect(matchOutside?.insertText).toBe('{ \\$match: { $1 } }');
    });

    it('inserts plain operator without extra quotes when cursor is inside a quoted key', () => {
      const result = completeAt('db.users.find({ age: { "$g');
      const gt = result.suggestions.find(s => s.label === '$gt');

      expect(gt).toBeDefined();
      expect(gt?.insertText).toBe('$gt');
      expect(gt?.insertTextRules).toBeUndefined();
      expect(gt?.range).toEqual({
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 25,
        endColumn: 27,
      });
    });

    it('returns update operators in updateOne/updateMany second argument', () => {
      const result = completeAt('db.users.updateOne({ status: "pending", age: { $gt: 18 } }, { $s');
      const labels = result.suggestions.map(s => s.label);
      expect(labels).toContain('$set');
      expect(labels).toContain('$inc');
      expect(labels).toContain('$push');
    });

    it('returns query operators in $match and aggregation operators in $group', () => {
      const matchResult = completeAt('db.users.aggregate([{ $match: { age: { $g');
      expect(matchResult.suggestions.map(s => s.label)).toContain('$gt');
      expect(matchResult.suggestions.map(s => s.label)).toContain('$in');

      const groupResult = completeAt('db.users.aggregate([{ $group: { _id: "$cat", sum: { $s');
      expect(groupResult.suggestions.map(s => s.label)).toContain('$sum');
      expect(groupResult.suggestions.map(s => s.label)).toContain('$avg');
    });

    it('suggests collection names for $lookup.from and sort directions for .sort()', () => {
      setMongoDynamicOptions('test-model-uri', { collectionNames: ['orders', 'users'] });
      const lookupFrom = completeAt('db.users.aggregate([{ $lookup: { from: "or');
      expect(lookupFrom.suggestions.map(s => s.label)).toContain('orders');

      const sortVal = completeAt('db.users.find({}).sort({ createdAt: ');
      expect(sortVal.suggestions.map(s => s.label)).toContain('1');
      expect(sortVal.suggestions.map(s => s.label)).toContain('-1');
    });

    it('suggests BSON types after $type and BSON constructors in value positions', () => {
      const typeResult = completeAt('db.users.find({ age: { $type: "st');
      const strType = typeResult.suggestions.find(s => s.label === 'string');
      expect(strType?.insertText).toBe('string');

      const valResult = completeAt('db.users.find({ _id: Ob');
      expect(valResult.suggestions.map(s => s.label)).toContain('ObjectId');
      expect(valResult.suggestions.map(s => s.label)).toContain('ISODate');
    });

    it('suggests bulkWrite operations and operation fields', () => {
      const ops = completeAt('db.users.bulkWrite([{ ');
      expect(ops.suggestions.map(s => s.label)).toContain('insertOne');
      expect(ops.suggestions.map(s => s.label)).toContain('updateOne');

      const fields = completeAt('db.users.bulkWrite([{ updateOne: { ');
      expect(fields.suggestions.map(s => s.label)).toEqual(['filter', 'update', 'upsert']);
    });

    it('returns empty suggestions inside comments and plain string values', () => {
      expect(completeAt('// db.users.').suggestions).toEqual([]);
      expect(completeAt('db.users.find({ status: "act').suggestions).toEqual([]);
    });

    it('returns global objects, shell commands, sort values, and BSON types by default', () => {
      const result = completeAt('');
      const labels = result.suggestions.map(s => s.label);

      expect(labels).toContain('db');
      expect(labels).toContain('show');
      expect(labels).toContain('use');
      expect(labels).toContain('ascending');
      expect(labels).toContain('descending');
      expect(labels).toContain('asc');
      expect(labels).toContain('desc');
      expect(labels).toContain('string');
      expect(labels).toContain('int');
      expect(labels).toContain('objectId');
      expect(labels).toContain('date');
    });
  });
});
