import { editor, IRange, languages, Position } from 'monaco-editor';
import {
  crudMethods,
  aggregationMethods,
  indexMethods,
  collectionManagementMethods,
  cursorMethods,
  dbMethods,
  rsMethods,
  shMethods,
  aggregationStages,
  aggregationOperators,
  queryOperators,
  updateOperators,
  shellCommands,
  showSubcommands,
  bsonTypes,
  bsonConstructors,
  sortValues,
  mongoGlobalObjects,
  bulkWriteOperations,
  lookupFields,
  updateOptions,
  indexOptions,
} from './keywords';
import { getMongoDynamicOptions } from './state';

type CallFrame = {
  kind: 'call';
  methodName: string;
  argIndex: number;
  targetBeforeCall: string;
};

type ObjectFrame = {
  kind: 'object';
  expectKey: boolean;
  currentKey?: string;
};

type ArrayFrame = {
  kind: 'array';
  isBracketAccess: boolean;
  targetBeforeBracket: string;
};

type ScopeFrame = CallFrame | ObjectFrame | ArrayFrame;

type StatementExtraction = {
  statement: string;
  inComment: boolean;
};

type ScopeScanResult = {
  stack: readonly ScopeFrame[];
  inString: '"' | "'" | '`' | null;
  stringContent: string;
  stringStartOffset: number;
  inComment: boolean;
};

export type MongoCompletionContext = {
  inComment: boolean;
  inString: boolean;
  afterDot: boolean;
  afterDb: boolean;
  afterRs: boolean;
  afterSh: boolean;
  afterCollection: boolean;
  afterCursor: boolean;
  inCollectionArg: boolean;
  afterShow: boolean;
  afterUse: boolean;
  inPipeline: boolean;
  inPipelineObject: boolean;
  inQuery: boolean;
  inQueryObject: boolean;
  inUpdate: boolean;
  inUpdateObject: boolean;
  inUpdateOptions: boolean;
  inAggregation: boolean;
  inLookup: boolean;
  inLookupFrom: boolean;
  inSort: boolean;
  inProjectionValue: boolean;
  inIndexKeyValue: boolean;
  inIndexOptions: boolean;
  inBulkWrite: boolean;
  inBulkWriteObject: boolean;
  bulkWriteOp?: string;
  inBsonType: boolean;
  inNewExpression: boolean;
  inValue: boolean;
  needsOperator: boolean;
  collectionPrefix?: string;
  partialToken: string;
};

const QUERY_FIRST_ARG_METHODS = new Set([
  'find',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'countDocuments',
  'count',
  'deleteOne',
  'deleteMany',
  'updateOne',
  'updateMany',
  'replaceOne',
]);

const UPDATE_SECOND_ARG_METHODS = new Set(['updateOne', 'updateMany', 'findOneAndUpdate']);

const PROJECTION_SECOND_ARG_METHODS = new Set(['find', 'findOne']);

const EXPRESSION_STAGES = new Set([
  '$group',
  '$project',
  '$addFields',
  '$set',
  '$bucket',
  '$bucketAuto',
  '$redact',
  '$replaceRoot',
  '$replaceWith',
  '$facet',
]);

const QUERY_STAGES = new Set(['$match', '$geoNear']);

const ARRAY_QUERY_OPERATORS = new Set(['$and', '$or', '$nor', '$in', '$nin', '$all']);
const OBJECT_QUERY_OPERATORS = new Set(['$elemMatch', '$not', '$expr', '$jsonSchema']);

const SCALAR_STAGES: Record<string, string> = {
  $limit: '$1',
  $skip: '$1',
  $count: '"$1"',
  $unwind: '"\\$$1"',
  $out: '"$1"',
  $sortByCount: '"\\$$1"',
};

const BULK_OP_FIELDS: Record<string, readonly string[]> = {
  insertOne: ['document'],
  updateOne: ['filter', 'update', 'upsert'],
  updateMany: ['filter', 'update', 'upsert'],
  replaceOne: ['filter', 'replacement', 'upsert'],
  deleteOne: ['filter'],
  deleteMany: ['filter'],
};

const METHOD_SNIPPETS: Record<string, string> = {
  find: 'find({ $1 })',
  findOne: 'findOne({ $1 })',
  findOneAndUpdate: 'findOneAndUpdate({ $1 }, { \\$set: { $2 } })',
  findOneAndReplace: 'findOneAndReplace({ $1 }, { $2 })',
  findOneAndDelete: 'findOneAndDelete({ $1 })',
  insertOne: 'insertOne({ $1 })',
  insertMany: 'insertMany([{ $1 }])',
  updateOne: 'updateOne({ $1 }, { \\$set: { $2 } })',
  updateMany: 'updateMany({ $1 }, { \\$set: { $2 } })',
  replaceOne: 'replaceOne({ $1 }, { $2 })',
  deleteOne: 'deleteOne({ $1 })',
  deleteMany: 'deleteMany({ $1 })',
  countDocuments: 'countDocuments({ $1 })',
  estimatedDocumentCount: 'estimatedDocumentCount()',
  distinct: 'distinct("$1")',
  bulkWrite: 'bulkWrite([\n  { $1 }\n])',
  aggregate: 'aggregate([\n  { $1 }\n])',
  createIndex: 'createIndex({ $1: 1 })',
  dropIndex: 'dropIndex("$1")',
  dropIndexes: 'dropIndexes()',
  getIndexes: 'getIndexes()',
  drop: 'drop()',
  stats: 'stats()',
  sort: 'sort({ $1: -1 })',
  limit: 'limit($1)',
  skip: 'skip($1)',
  projection: 'projection({ $1: 1 })',
  explain: 'explain($1)',
  hint: 'hint({ $1: 1 })',
  toArray: 'toArray()',
  getCollection: 'getCollection("$1")',
  getCollectionNames: 'getCollectionNames()',
  createCollection: 'createCollection("$1")',
  runCommand: 'runCommand({ $1 })',
  adminCommand: 'adminCommand({ $1 })',
  getSiblingDB: 'getSiblingDB("$1")',
  dropDatabase: 'dropDatabase()',
  getName: 'getName()',
  version: 'version()',
  serverStatus: 'serverStatus()',
  hostInfo: 'hostInfo()',
  listCommands: 'listCommands()',
  currentOp: 'currentOp()',
  getUsers: 'getUsers()',
  getRoles: 'getRoles()',
};

const BSON_CONSTRUCTOR_SNIPPETS: Record<string, string> = {
  ObjectId: 'ObjectId("$1")',
  ISODate: 'ISODate("$1")',
  Date: 'new Date($1)',
  NumberLong: 'NumberLong("$1")',
  NumberDecimal: 'NumberDecimal("$1")',
  NumberInt: 'NumberInt($1)',
  Long: 'Long("$1")',
  Decimal128: 'Decimal128("$1")',
  Timestamp: 'Timestamp($1)',
  UUID: 'UUID("$1")',
  BinData: 'BinData($1, "$2")',
  RegExp: 'RegExp("$1")',
};

const PRIORITY_CRUD_METHODS = new Set([
  'find',
  'findOne',
  'aggregate',
  'countDocuments',
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany',
  'replaceOne',
  'distinct',
  'createIndex',
  'dropIndex',
  'bulkWrite',
  'estimatedDocumentCount',
]);

const PRIORITY_CURSOR_METHODS = new Set(['sort', 'limit', 'skip', 'projection', 'explain', 'hint']);

const escapeSnippetDollar = (value: string): string => value.replace(/\$/g, '\\$');

const isIdentChar = (ch: string): boolean => /[a-zA-Z0-9_$-]/.test(ch);

const createCompletionItem = (
  label: string,
  kind: languages.CompletionItemKind,
  detail: string,
  options: {
    insertText?: string;
    isSnippet?: boolean;
    documentation?: string;
    range: IRange;
    sortText?: string;
    filterText?: string;
  },
): languages.CompletionItem => ({
  label,
  kind,
  detail,
  insertText: options.insertText ?? label,
  documentation: options.documentation,
  ...(options.isSnippet
    ? { insertTextRules: languages.CompletionItemInsertTextRule.InsertAsSnippet }
    : {}),
  range: options.range,
  ...(options.sortText !== undefined ? { sortText: options.sortText } : {}),
  ...(options.filterText !== undefined ? { filterText: options.filterText } : {}),
});

const findNextNonWhitespaceChar = (text: string, startIndex: number): string | undefined => {
  const rest = text.slice(startIndex);
  const match = /^\s*(\S)/.exec(rest);
  return match?.[1];
};

type ExtractState = {
  inString: '"' | "'" | '`' | null;
  escaped: boolean;
  inLineComment: boolean;
  inBlockComment: boolean;
  skipNext: boolean;
  depth: number;
  stmtStart: number;
  lastNonWsChar: string;
};

export const extractCurrentMongoStatement = (textBefore: string): StatementExtraction => {
  const chars = Array.from(textBefore);
  const finalState = chars.reduce<ExtractState>(
    (state, ch, i) => {
      if (state.skipNext) {
        return { ...state, skipNext: false };
      }

      const nextCh = chars[i + 1];

      if (state.inLineComment) {
        if (ch === '\n') {
          const resetStart = state.depth === 0 && state.lastNonWsChar === '';
          return {
            ...state,
            inLineComment: false,
            stmtStart: resetStart ? i + 1 : state.stmtStart,
          };
        }
        return state;
      }

      if (state.inBlockComment) {
        if (ch === '*' && nextCh === '/') {
          return { ...state, inBlockComment: false, skipNext: true };
        }
        return state;
      }

      if (state.inString) {
        if (state.escaped) {
          return { ...state, escaped: false };
        }
        if (ch === '\\') {
          return { ...state, escaped: true };
        }
        if (ch === state.inString) {
          return { ...state, inString: null, lastNonWsChar: ch };
        }
        return state;
      }

      if (ch === '/' && nextCh === '/') {
        return { ...state, inLineComment: true, skipNext: true };
      }

      if (ch === '/' && nextCh === '*') {
        return { ...state, inBlockComment: true, skipNext: true };
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        return { ...state, inString: ch };
      }

      if (ch === '(' || ch === '[' || ch === '{') {
        return { ...state, depth: state.depth + 1, lastNonWsChar: ch };
      }

      if (ch === ')' || ch === ']' || ch === '}') {
        return { ...state, depth: Math.max(0, state.depth - 1), lastNonWsChar: ch };
      }

      if (ch === ';' && state.depth === 0) {
        return { ...state, stmtStart: i + 1, lastNonWsChar: '' };
      }

      if (ch === '\n' && state.depth === 0) {
        if (state.lastNonWsChar === '') {
          return { ...state, stmtStart: i + 1 };
        }
        if (state.lastNonWsChar !== '.') {
          const nextNonWs = findNextNonWhitespaceChar(textBefore, i + 1);
          if (nextNonWs !== '.') {
            return { ...state, stmtStart: i + 1, lastNonWsChar: '' };
          }
        }
        return state;
      }

      if (/\s/.test(ch)) {
        return state;
      }

      return { ...state, lastNonWsChar: ch };
    },
    {
      inString: null,
      escaped: false,
      inLineComment: false,
      inBlockComment: false,
      skipNext: false,
      depth: 0,
      stmtStart: 0,
      lastNonWsChar: '',
    },
  );

  if (finalState.inLineComment || finalState.inBlockComment) {
    return { statement: '', inComment: true };
  }

  return {
    statement: textBefore.slice(finalState.stmtStart).trimStart(),
    inComment: false,
  };
};

type ScopeState = {
  stack: readonly ScopeFrame[];
  inString: '"' | "'" | '`' | null;
  escaped: boolean;
  stringContent: string;
  stringStartOffset: number;
  lastClosedString: string | null;
  inLineComment: boolean;
  inBlockComment: boolean;
  skipNext: boolean;
  currentIdent: string;
  lastIdent: string;
  prevBeforeDot: string;
  sawDot: boolean;
  lastNonWsChar: string;
};

const updateTopFrame = (
  stack: readonly ScopeFrame[],
  updater: (frame: ScopeFrame) => ScopeFrame,
): readonly ScopeFrame[] =>
  stack.length === 0 ? stack : [...stack.slice(0, -1), updater(stack[stack.length - 1])];

const scanStatementScope = (statement: string): ScopeScanResult => {
  const chars = Array.from(statement);
  const finalState = chars.reduce<ScopeState>(
    (state, ch, i) => {
      if (state.skipNext) {
        return { ...state, skipNext: false };
      }

      const nextCh = chars[i + 1];

      if (state.inLineComment) {
        return ch === '\n' ? { ...state, inLineComment: false } : state;
      }

      if (state.inBlockComment) {
        return ch === '*' && nextCh === '/'
          ? { ...state, inBlockComment: false, skipNext: true }
          : state;
      }

      if (state.inString) {
        if (state.escaped) {
          return { ...state, escaped: false, stringContent: state.stringContent + ch };
        }
        if (ch === '\\') {
          return { ...state, escaped: true, stringContent: state.stringContent + ch };
        }
        if (ch === state.inString) {
          return {
            ...state,
            inString: null,
            lastClosedString: state.stringContent,
            stringContent: '',
            lastNonWsChar: ch,
          };
        }
        return { ...state, stringContent: state.stringContent + ch };
      }

      if (ch === '/' && nextCh === '/') {
        return { ...state, inLineComment: true, skipNext: true };
      }

      if (ch === '/' && nextCh === '*') {
        return { ...state, inBlockComment: true, skipNext: true };
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        return {
          ...state,
          inString: ch,
          stringContent: '',
          stringStartOffset: i + 1,
          currentIdent: '',
          lastNonWsChar: ch,
        };
      }

      if (isIdentChar(ch)) {
        return {
          ...state,
          currentIdent: state.currentIdent + ch,
          lastClosedString: null,
          lastNonWsChar: ch,
        };
      }

      const resolvedIdent = state.currentIdent || state.lastIdent;

      if (ch === '.') {
        return {
          ...state,
          prevBeforeDot: resolvedIdent,
          currentIdent: '',
          lastIdent: resolvedIdent,
          sawDot: true,
          lastNonWsChar: ch,
        };
      }

      if (ch === '(') {
        const methodName = state.currentIdent || state.lastIdent;
        const targetBeforeCall = state.sawDot ? state.prevBeforeDot : '';
        const frame: CallFrame = {
          kind: 'call',
          methodName,
          argIndex: 0,
          targetBeforeCall,
        };
        return {
          ...state,
          stack: [...state.stack, frame],
          currentIdent: '',
          lastIdent: '',
          prevBeforeDot: '',
          sawDot: false,
          lastClosedString: null,
          lastNonWsChar: ch,
        };
      }

      if (ch === '[') {
        const isBracketAccess =
          state.lastNonWsChar === ')' ||
          state.lastNonWsChar === ']' ||
          (state.lastNonWsChar !== '' && isIdentChar(state.lastNonWsChar));
        const targetBeforeBracket = isBracketAccess ? resolvedIdent : '';
        const frame: ArrayFrame = {
          kind: 'array',
          isBracketAccess,
          targetBeforeBracket,
        };
        return {
          ...state,
          stack: [...state.stack, frame],
          currentIdent: '',
          lastIdent: '',
          prevBeforeDot: '',
          sawDot: false,
          lastClosedString: null,
          lastNonWsChar: ch,
        };
      }

      if (ch === '{') {
        const frame: ObjectFrame = {
          kind: 'object',
          expectKey: true,
          currentKey: undefined,
        };
        return {
          ...state,
          stack: [...state.stack, frame],
          currentIdent: '',
          lastIdent: '',
          prevBeforeDot: '',
          sawDot: false,
          lastClosedString: null,
          lastNonWsChar: ch,
        };
      }

      if (ch === ':') {
        const keyName = state.lastClosedString ?? (state.currentIdent || state.lastIdent);
        const nextStack = updateTopFrame(state.stack, frame =>
          frame.kind === 'object'
            ? { ...frame, expectKey: false, currentKey: keyName || frame.currentKey }
            : frame,
        );
        return {
          ...state,
          stack: nextStack,
          currentIdent: '',
          lastIdent: '',
          lastClosedString: null,
          lastNonWsChar: ch,
        };
      }

      if (ch === ',') {
        const nextStack = updateTopFrame(state.stack, frame => {
          if (frame.kind === 'object') {
            return { ...frame, expectKey: true, currentKey: undefined };
          }
          if (frame.kind === 'call') {
            return { ...frame, argIndex: frame.argIndex + 1 };
          }
          return frame;
        });
        return {
          ...state,
          stack: nextStack,
          currentIdent: '',
          lastIdent: '',
          lastClosedString: null,
          lastNonWsChar: ch,
        };
      }

      if (ch === ')' || ch === ']' || ch === '}') {
        const expectedKind = ch === ')' ? 'call' : ch === ']' ? 'array' : 'object';
        const top = state.stack[state.stack.length - 1];
        const nextStack = top?.kind === expectedKind ? state.stack.slice(0, -1) : state.stack;
        return {
          ...state,
          stack: nextStack,
          currentIdent: '',
          lastIdent: '',
          prevBeforeDot: '',
          sawDot: false,
          lastClosedString: null,
          lastNonWsChar: ch,
        };
      }

      if (/\s/.test(ch)) {
        return state.currentIdent
          ? { ...state, lastIdent: state.currentIdent, currentIdent: '' }
          : state;
      }

      return {
        ...state,
        currentIdent: '',
        lastIdent: '',
        sawDot: false,
        lastNonWsChar: ch,
      };
    },
    {
      stack: [],
      inString: null,
      escaped: false,
      stringContent: '',
      stringStartOffset: 0,
      lastClosedString: null,
      inLineComment: false,
      inBlockComment: false,
      skipNext: false,
      currentIdent: '',
      lastIdent: '',
      prevBeforeDot: '',
      sawDot: false,
      lastNonWsChar: '',
    },
  );

  return {
    stack: finalState.stack,
    inString: finalState.inString,
    stringContent: finalState.stringContent,
    stringStartOffset: finalState.stringStartOffset,
    inComment: finalState.inLineComment || finalState.inBlockComment,
  };
};

const emptyContext = (partialToken = ''): MongoCompletionContext => ({
  inComment: false,
  inString: false,
  afterDot: false,
  afterDb: false,
  afterRs: false,
  afterSh: false,
  afterCollection: false,
  afterCursor: false,
  inCollectionArg: false,
  afterShow: false,
  afterUse: false,
  inPipeline: false,
  inPipelineObject: false,
  inQuery: false,
  inQueryObject: false,
  inUpdate: false,
  inUpdateObject: false,
  inUpdateOptions: false,
  inAggregation: false,
  inLookup: false,
  inLookupFrom: false,
  inSort: false,
  inProjectionValue: false,
  inIndexKeyValue: false,
  inIndexOptions: false,
  inBulkWrite: false,
  inBulkWriteObject: false,
  inBsonType: false,
  inNewExpression: false,
  inValue: false,
  needsOperator: false,
  partialToken,
});

const findLastCallIndex = (stack: readonly ScopeFrame[]): number =>
  stack.reduce((found, frame, idx) => (frame.kind === 'call' ? idx : found), -1);

const extractPartialToken = (
  statement: string,
  inString: '"' | "'" | '`' | null,
  stringStartOffset: number,
): string => {
  if (inString) {
    return statement.slice(stringStartOffset);
  }
  const match = /(\$[a-zA-Z0-9_]*|\$|[a-zA-Z0-9_$-]+)$/.exec(statement);
  return match?.[1] ?? '';
};

const analyzeNestedContext = (
  statement: string,
  scope: ScopeScanResult,
): MongoCompletionContext => {
  const { stack, inString, stringStartOffset } = scope;
  const partialToken = extractPartialToken(statement, inString, stringStartOffset);
  const base: MongoCompletionContext = {
    ...emptyContext(partialToken),
    inString: inString !== null,
  };

  const top = stack[stack.length - 1];
  const lastCallIdx = findLastCallIndex(stack);
  const callFrame = lastCallIdx >= 0 ? (stack[lastCallIdx] as CallFrame) : undefined;
  const framesInsideCall = lastCallIdx >= 0 ? stack.slice(lastCallIdx + 1) : stack;

  if (
    callFrame?.methodName === 'getCollection' &&
    callFrame.targetBeforeCall === 'db' &&
    callFrame.argIndex === 0 &&
    framesInsideCall.length === 0
  ) {
    return { ...base, inCollectionArg: true };
  }

  if (top?.kind === 'array' && top.isBracketAccess && top.targetBeforeBracket === 'db') {
    return { ...base, inCollectionArg: true };
  }

  if (top?.kind === 'object' && !top.expectKey && top.currentKey === '$type') {
    return { ...base, inBsonType: true };
  }

  if (!inString && /\bnew\s+[a-zA-Z_]*$/.test(statement)) {
    return { ...base, inNewExpression: true };
  }

  if (callFrame?.methodName === 'aggregate' && callFrame.argIndex === 0) {
    const firstFrame = framesInsideCall[0];
    if (firstFrame?.kind === 'array') {
      if (framesInsideCall.length === 1) {
        return { ...base, inPipeline: true, inPipelineObject: false };
      }

      const stageFrame = framesInsideCall[1];
      if (stageFrame?.kind === 'object') {
        if (framesInsideCall.length === 2 && stageFrame.expectKey) {
          return { ...base, inPipeline: true, inPipelineObject: true };
        }

        const stageKey = stageFrame.currentKey;
        const innerFrames = framesInsideCall.slice(2);
        const innerTop = innerFrames[innerFrames.length - 1];

        if (stageKey === '$lookup') {
          if (innerFrames.length === 1 && innerTop?.kind === 'object') {
            if (innerTop.expectKey) {
              return { ...base, inLookup: true };
            }
            if (innerTop.currentKey === 'from') {
              return { ...base, inLookupFrom: true };
            }
          }
          if (
            innerFrames.length === 2 &&
            innerFrames[0]?.kind === 'object' &&
            innerFrames[0].currentKey === 'pipeline' &&
            innerTop?.kind === 'array'
          ) {
            return { ...base, inPipeline: true, inPipelineObject: false };
          }
          if (
            innerFrames.length === 3 &&
            innerFrames[0]?.kind === 'object' &&
            innerFrames[0].currentKey === 'pipeline' &&
            innerTop?.kind === 'object' &&
            innerTop.expectKey
          ) {
            return { ...base, inPipeline: true, inPipelineObject: true };
          }
        }

        if (stageKey === '$sort' && innerTop?.kind === 'object' && !innerTop.expectKey) {
          return { ...base, inSort: true };
        }

        if (stageKey && QUERY_STAGES.has(stageKey)) {
          if (innerTop?.kind === 'object' && innerTop.expectKey) {
            return { ...base, inQuery: true, inQueryObject: true };
          }
          if (innerTop?.kind === 'object' && !innerTop.expectKey && !inString) {
            return { ...base, inValue: true };
          }
        }

        if (stageKey && EXPRESSION_STAGES.has(stageKey)) {
          if (innerTop?.kind === 'object' && innerTop.expectKey) {
            return { ...base, inAggregation: true };
          }
          if (innerTop?.kind === 'object' && !innerTop.expectKey && !inString) {
            return { ...base, inValue: true };
          }
        }
      }
    }
  }

  if (callFrame?.methodName === 'bulkWrite' && callFrame.argIndex === 0) {
    const firstFrame = framesInsideCall[0];
    if (firstFrame?.kind === 'array') {
      if (framesInsideCall.length === 1) {
        return { ...base, inBulkWrite: true, inBulkWriteObject: false };
      }
      const opFrame = framesInsideCall[1];
      if (opFrame?.kind === 'object') {
        if (framesInsideCall.length === 2 && opFrame.expectKey) {
          return { ...base, inBulkWrite: true, inBulkWriteObject: true };
        }
        const opName = opFrame.currentKey;
        const opBodyFrame = framesInsideCall[2];
        if (opName && opBodyFrame?.kind === 'object') {
          if (framesInsideCall.length === 3 && opBodyFrame.expectKey) {
            return { ...base, inBulkWrite: true, inBulkWriteObject: true, bulkWriteOp: opName };
          }
          const sectionKey = opBodyFrame.currentKey;
          const deepTop = framesInsideCall[framesInsideCall.length - 1];
          if (sectionKey === 'filter' && deepTop?.kind === 'object' && deepTop.expectKey) {
            return { ...base, inQuery: true, inQueryObject: true };
          }
          if (sectionKey === 'update' && deepTop?.kind === 'object' && deepTop.expectKey) {
            return { ...base, inUpdate: true, inUpdateObject: true };
          }
          if (deepTop?.kind === 'object' && !deepTop.expectKey && !inString) {
            return { ...base, inValue: true };
          }
        }
      }
    }
  }

  if (callFrame?.methodName === 'sort' && callFrame.argIndex === 0) {
    if (top?.kind === 'object' && !top.expectKey && !inString) {
      return { ...base, inSort: true };
    }
  }

  if (callFrame?.methodName === 'createIndex') {
    if (callFrame.argIndex === 0 && top?.kind === 'object' && !top.expectKey) {
      return { ...base, inIndexKeyValue: true };
    }
    if (
      callFrame.argIndex === 1 &&
      (framesInsideCall.length === 0 || (top?.kind === 'object' && top.expectKey))
    ) {
      return { ...base, inIndexOptions: true };
    }
  }

  if (callFrame && UPDATE_SECOND_ARG_METHODS.has(callFrame.methodName)) {
    if (callFrame.argIndex === 1) {
      if (framesInsideCall.length === 0) {
        return { ...base, inUpdate: true, inUpdateObject: false };
      }
      if (framesInsideCall.length === 1 && top?.kind === 'object' && top.expectKey) {
        return { ...base, inUpdate: true, inUpdateObject: true };
      }
      const outerUpdate = framesInsideCall[0];
      if (outerUpdate?.kind === 'object') {
        if (outerUpdate.currentKey === '$pull' && top?.kind === 'object' && top.expectKey) {
          return { ...base, inQuery: true, inQueryObject: true };
        }
        if (
          (outerUpdate.currentKey === '$push' || outerUpdate.currentKey === '$addToSet') &&
          framesInsideCall.length >= 3 &&
          top?.kind === 'object' &&
          top.expectKey
        ) {
          return { ...base, inUpdate: true, inUpdateObject: true };
        }
        if (top?.kind === 'object' && !top.expectKey && !inString) {
          return { ...base, inValue: true };
        }
        if (top?.kind === 'object' && top.expectKey && partialToken.startsWith('$')) {
          return { ...base, inUpdate: true, inUpdateObject: true };
        }
      }
      return base;
    }
    if (
      callFrame.argIndex === 2 &&
      (framesInsideCall.length === 0 || (top?.kind === 'object' && top.expectKey))
    ) {
      return { ...base, inUpdateOptions: true };
    }
  }

  if (
    callFrame &&
    PROJECTION_SECOND_ARG_METHODS.has(callFrame.methodName) &&
    callFrame.argIndex === 1
  ) {
    if (top?.kind === 'object' && !top.expectKey && !inString) {
      return { ...base, inProjectionValue: true };
    }
    if (top?.kind === 'object' && top.expectKey && partialToken.startsWith('$')) {
      return { ...base, inQuery: true, inQueryObject: true };
    }
    return base;
  }

  if (
    callFrame &&
    ((QUERY_FIRST_ARG_METHODS.has(callFrame.methodName) && callFrame.argIndex === 0) ||
      (callFrame.methodName === 'distinct' && callFrame.argIndex === 1))
  ) {
    if (framesInsideCall.length === 0) {
      return { ...base, inQuery: true, inQueryObject: false };
    }
    if (top?.kind === 'object' && top.expectKey) {
      return { ...base, inQuery: true, inQueryObject: true };
    }
    if (top?.kind === 'object' && !top.expectKey && !inString) {
      return { ...base, inValue: true };
    }
    return base;
  }

  const enclosingStage = stack.find(
    (frame): frame is ObjectFrame =>
      frame.kind === 'object' &&
      frame.currentKey !== undefined &&
      (EXPRESSION_STAGES.has(frame.currentKey) || QUERY_STAGES.has(frame.currentKey)),
  );
  if (enclosingStage?.currentKey) {
    if (QUERY_STAGES.has(enclosingStage.currentKey)) {
      if (top?.kind === 'object' && top.expectKey) {
        return { ...base, inQuery: true, inQueryObject: true };
      }
    } else if (top?.kind === 'object' && top.expectKey) {
      return { ...base, inAggregation: true };
    }
  }

  if (top?.kind === 'object' && top.expectKey && partialToken.startsWith('$')) {
    return { ...base, needsOperator: true, inQueryObject: true };
  }

  if (top?.kind === 'object' && !top.expectKey && !inString) {
    return { ...base, inValue: true };
  }

  return base;
};

export const analyzeMongoContext = (textBefore: string): MongoCompletionContext => {
  const { statement, inComment } = extractCurrentMongoStatement(textBefore);
  if (inComment) {
    return { ...emptyContext(), inComment: true };
  }

  const scope = scanStatementScope(statement);
  if (scope.inComment) {
    return { ...emptyContext(), inComment: true };
  }

  if (scope.stack.length > 0) {
    return analyzeNestedContext(statement, scope);
  }

  const trimmedEnd = statement.trimEnd();
  const afterDot = /\.\s*$/.test(trimmedEnd);

  const showMatch = /^show\s+([a-zA-Z]*)$/i.exec(statement);
  if (showMatch) {
    return { ...emptyContext(showMatch[1]), afterShow: true };
  }

  const useMatch = /^use\s+(["']?)([a-zA-Z0-9_$-]*)$/i.exec(statement);
  if (useMatch) {
    return {
      ...emptyContext(useMatch[2]),
      afterUse: true,
      inString: useMatch[1].length > 0,
    };
  }

  const dbMatch = /^db\s*\.\s*([a-zA-Z0-9_$-]*)$/.exec(statement);
  if (dbMatch) {
    return {
      ...emptyContext(dbMatch[1]),
      afterDot: dbMatch[1].length === 0,
      afterDb: true,
    };
  }

  const rsMatch = /^rs\s*\.\s*([a-zA-Z0-9_$]*)$/.exec(statement);
  if (rsMatch) {
    return {
      ...emptyContext(rsMatch[1]),
      afterDot: rsMatch[1].length === 0,
      afterRs: true,
    };
  }

  const shMatch = /^sh\s*\.\s*([a-zA-Z0-9_$]*)$/.exec(statement);
  if (shMatch) {
    return {
      ...emptyContext(shMatch[1]),
      afterDot: shMatch[1].length === 0,
      afterSh: true,
    };
  }

  const siblingDbMatch =
    /^db\s*\.\s*getSiblingDB\s*\(\s*["'][^"']*["']\s*\)\s*\.\s*([a-zA-Z0-9_$-]*)$/.exec(statement);
  if (siblingDbMatch) {
    return {
      ...emptyContext(siblingDbMatch[1]),
      afterDot: siblingDbMatch[1].length === 0,
      afterDb: true,
    };
  }

  const explicitCollectionAccessMatch =
    /^db\s*(?:\.\s*getCollection\s*\(\s*["'][^"']*["']\s*\)|\[\s*["'][^"']*["']\s*\])\s*\.\s*([a-zA-Z0-9_$]*)$/.exec(
      statement,
    );
  if (explicitCollectionAccessMatch) {
    return {
      ...emptyContext(explicitCollectionAccessMatch[1]),
      afterDot: explicitCollectionAccessMatch[1].length === 0,
      afterCollection: true,
    };
  }

  const cursorChainMatch = /\)\s*\.\s*([a-zA-Z0-9_$]*)$/.exec(statement);
  if (cursorChainMatch) {
    return {
      ...emptyContext(cursorChainMatch[1]),
      afterDot: cursorChainMatch[1].length === 0,
      afterCursor: true,
    };
  }

  const collectionMethodMatch =
    /^db\s*\.\s*([a-zA-Z0-9_$-]+(?:\.[a-zA-Z0-9_$-]+)*)\s*\.\s*([a-zA-Z0-9_$-]*)$/.exec(statement);
  if (collectionMethodMatch) {
    return {
      ...emptyContext(collectionMethodMatch[2]),
      afterDot: collectionMethodMatch[2].length === 0,
      afterCollection: true,
      collectionPrefix: collectionMethodMatch[1],
    };
  }

  const topPartial = extractPartialToken(statement, scope.inString, scope.stringStartOffset);
  return {
    ...emptyContext(topPartial),
    afterDot,
    inString: scope.inString !== null,
  };
};

const computeRange = (
  position: Position,
  partialTokenLength: number,
  fallbackWord: { startColumn: number; endColumn: number },
): IRange => {
  if (partialTokenLength > 0) {
    return {
      startLineNumber: position.lineNumber,
      endLineNumber: position.lineNumber,
      startColumn: Math.max(1, position.column - partialTokenLength),
      endColumn: position.column,
    };
  }

  return {
    startLineNumber: position.lineNumber,
    endLineNumber: position.lineNumber,
    startColumn: position.column,
    endColumn: Math.max(position.column, fallbackWord.endColumn),
  };
};

const buildMethodItem = (
  method: string,
  kind: languages.CompletionItemKind,
  detail: string,
  range: IRange,
  sortPrefix: string,
): languages.CompletionItem => {
  const snippet = METHOD_SNIPPETS[method] ?? `${method}($1)`;
  const hasPlaceholder = /\$\d/.test(snippet);
  return createCompletionItem(method, kind, detail, {
    insertText: snippet,
    isSnippet: hasPlaceholder,
    range,
    sortText: `${sortPrefix}_${method}`,
  });
};

const buildQueryOperatorItem = (
  op: string,
  range: IRange,
  inString: boolean,
  inObject: boolean,
): languages.CompletionItem => {
  if (inString) {
    return createCompletionItem(op, languages.CompletionItemKind.Operator, 'Query Operator', {
      insertText: op,
      isSnippet: false,
      range,
    });
  }

  const escaped = escapeSnippetDollar(op);
  const valueSnippet = ARRAY_QUERY_OPERATORS.has(op)
    ? '[$1]'
    : OBJECT_QUERY_OPERATORS.has(op)
      ? '{ $1 }'
      : '$1';
  const body = `${escaped}: ${valueSnippet}`;
  return createCompletionItem(op, languages.CompletionItemKind.Operator, 'Query Operator', {
    insertText: inObject ? body : `{ ${body} }`,
    isSnippet: true,
    range,
  });
};

const buildUpdateOperatorItem = (
  op: string,
  range: IRange,
  inString: boolean,
  inObject: boolean,
): languages.CompletionItem => {
  if (inString) {
    return createCompletionItem(op, languages.CompletionItemKind.Operator, 'Update Operator', {
      insertText: op,
      isSnippet: false,
      range,
    });
  }

  const escaped = escapeSnippetDollar(op);
  const body = op === '$each' ? `${escaped}: [$1]` : `${escaped}: { $1 }`;
  return createCompletionItem(op, languages.CompletionItemKind.Operator, 'Update Operator', {
    insertText: inObject ? body : `{ ${body} }`,
    isSnippet: true,
    range,
  });
};

const buildPipelineStageItem = (
  stage: string,
  range: IRange,
  inString: boolean,
  inObject: boolean,
): languages.CompletionItem => {
  if (inString) {
    return createCompletionItem(stage, languages.CompletionItemKind.Keyword, 'Pipeline Stage', {
      insertText: stage,
      isSnippet: false,
      range,
    });
  }

  const escaped = escapeSnippetDollar(stage);
  const valueSnippet = SCALAR_STAGES[stage] ?? '{ $1 }';
  const body = `${escaped}: ${valueSnippet}`;
  return createCompletionItem(stage, languages.CompletionItemKind.Keyword, 'Pipeline Stage', {
    insertText: inObject ? body : `{ ${body} }`,
    isSnippet: true,
    range,
  });
};

const buildAggregationOperatorItem = (
  op: string,
  range: IRange,
  inString: boolean,
): languages.CompletionItem => {
  if (inString) {
    return createCompletionItem(op, languages.CompletionItemKind.Operator, 'Aggregation Operator', {
      insertText: op,
      isSnippet: false,
      range,
    });
  }

  const escaped = escapeSnippetDollar(op);
  return createCompletionItem(op, languages.CompletionItemKind.Operator, 'Aggregation Operator', {
    insertText: `${escaped}: $1`,
    isSnippet: true,
    range,
  });
};

const buildCollectionItems = (
  collectionNames: readonly string[],
  range: IRange,
  options: { quoted?: boolean; sortPrefix?: string } = {},
): languages.CompletionItem[] =>
  collectionNames.map(col =>
    createCompletionItem(col, languages.CompletionItemKind.Struct, 'Collection', {
      insertText: options.quoted ? `"${col}"` : col,
      isSnippet: false,
      documentation: `Collection: ${col}`,
      range,
      sortText: `${options.sortPrefix ?? '0'}_${col}`,
    }),
  );

export const mongodbCompletionProvider = (
  model: editor.ITextModel,
  position: Position,
): languages.CompletionList => {
  const word = model.getWordUntilPosition(position);
  const textBefore = model.getValueInRange({
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: position.lineNumber,
    endColumn: position.column,
  });

  const context = analyzeMongoContext(textBefore);
  if (context.inComment) {
    return { suggestions: [] };
  }

  const range = computeRange(position, context.partialToken.length, word);
  const dynamicOptions = getMongoDynamicOptions(model.uri.toString());
  const collectionNames = dynamicOptions.collectionNames ?? [];
  const databaseNames = dynamicOptions.databaseNames ?? [];

  if (context.afterShow) {
    return {
      suggestions: showSubcommands.map(cmd =>
        createCompletionItem(cmd, languages.CompletionItemKind.Keyword, 'Show command', {
          insertText: cmd,
          documentation: `Show ${cmd}`,
          range,
        }),
      ),
    };
  }

  if (context.afterUse) {
    return {
      suggestions: databaseNames.map(db =>
        createCompletionItem(db, languages.CompletionItemKind.Module, 'Database', {
          insertText: db,
          documentation: `Switch to database: ${db}`,
          range,
        }),
      ),
    };
  }

  if (context.inCollectionArg) {
    return {
      suggestions: buildCollectionItems(collectionNames, range, {
        quoted: !context.inString,
        sortPrefix: '0',
      }),
    };
  }

  if (context.afterDb) {
    const collections = buildCollectionItems(collectionNames, range, { sortPrefix: '0' });
    const methods = dbMethods.map(method =>
      buildMethodItem(method, languages.CompletionItemKind.Method, 'Database Method', range, '1'),
    );
    return { suggestions: [...collections, ...methods] };
  }

  if (context.afterRs) {
    return {
      suggestions: rsMethods.map(method =>
        buildMethodItem(
          method,
          languages.CompletionItemKind.Method,
          'Replica Set Method',
          range,
          '0',
        ),
      ),
    };
  }

  if (context.afterSh) {
    return {
      suggestions: shMethods.map(method =>
        buildMethodItem(method, languages.CompletionItemKind.Method, 'Sharding Method', range, '0'),
      ),
    };
  }

  if (context.afterCollection) {
    const dottedCollections = context.collectionPrefix
      ? collectionNames
          .filter(col => col.startsWith(`${context.collectionPrefix}.`))
          .map(col => {
            const fullPrefixLen =
              context.collectionPrefix!.length + 1 + context.partialToken.length;
            const fullRange = computeRange(position, fullPrefixLen, word);
            return createCompletionItem(col, languages.CompletionItemKind.Struct, 'Collection', {
              insertText: col,
              documentation: `Collection: ${col}`,
              range: fullRange,
              sortText: `0_${col}`,
            });
          })
      : [];

    const crud = crudMethods.map(method =>
      buildMethodItem(
        method,
        languages.CompletionItemKind.Method,
        'CRUD',
        range,
        PRIORITY_CRUD_METHODS.has(method) ? '1' : '2',
      ),
    );
    const agg = aggregationMethods.map(method =>
      buildMethodItem(
        method,
        languages.CompletionItemKind.Method,
        'Aggregation',
        range,
        method === 'aggregate' ? '1' : '3',
      ),
    );
    const idx = indexMethods.map(method =>
      buildMethodItem(method, languages.CompletionItemKind.Method, 'Index', range, '3'),
    );
    const mgmt = collectionManagementMethods.map(method =>
      buildMethodItem(method, languages.CompletionItemKind.Method, 'Management', range, '4'),
    );

    return { suggestions: [...dottedCollections, ...crud, ...agg, ...idx, ...mgmt] };
  }

  if (context.afterCursor) {
    return {
      suggestions: cursorMethods.map(method =>
        buildMethodItem(
          method,
          languages.CompletionItemKind.Method,
          'Cursor',
          range,
          PRIORITY_CURSOR_METHODS.has(method) ? '0' : '1',
        ),
      ),
    };
  }

  if (context.inBsonType) {
    return {
      suggestions: bsonTypes.map(type =>
        createCompletionItem(type, languages.CompletionItemKind.TypeParameter, 'BSON Type', {
          insertText: context.inString ? type : `"${type}"`,
          range,
        }),
      ),
    };
  }

  if (context.inLookupFrom) {
    return {
      suggestions: buildCollectionItems(collectionNames, range, {
        quoted: !context.inString,
        sortPrefix: '0',
      }),
    };
  }

  if (context.inLookup) {
    return {
      suggestions: lookupFields.map(field =>
        createCompletionItem(field, languages.CompletionItemKind.Property, '$lookup Option', {
          insertText: context.inString
            ? field
            : field === 'pipeline'
              ? `${field}: [$1]`
              : field === 'let'
                ? `${field}: { $1 }`
                : `${field}: "$1"`,
          isSnippet: !context.inString,
          range,
        }),
      ),
    };
  }

  if (context.inBulkWrite) {
    if (context.bulkWriteOp) {
      const fields = BULK_OP_FIELDS[context.bulkWriteOp] ?? [];
      return {
        suggestions: fields.map(field =>
          createCompletionItem(
            field,
            languages.CompletionItemKind.Property,
            `${context.bulkWriteOp} field`,
            {
              insertText: context.inString
                ? field
                : field === 'upsert'
                  ? `${field}: true`
                  : `${field}: { $1 }`,
              isSnippet: !context.inString && field !== 'upsert',
              range,
            },
          ),
        ),
      };
    }

    return {
      suggestions: bulkWriteOperations.map(op =>
        createCompletionItem(op, languages.CompletionItemKind.Method, 'Bulk Operation', {
          insertText: context.inString
            ? op
            : context.inBulkWriteObject
              ? `${op}: { $1 }`
              : `{ ${op}: { $1 } }`,
          isSnippet: !context.inString,
          range,
        }),
      ),
    };
  }

  if (context.inPipeline) {
    return {
      suggestions: aggregationStages.map(stage =>
        buildPipelineStageItem(stage, range, context.inString, context.inPipelineObject),
      ),
    };
  }

  if (context.inUpdate) {
    return {
      suggestions: updateOperators.map(op =>
        buildUpdateOperatorItem(op, range, context.inString, context.inUpdateObject),
      ),
    };
  }

  if (context.inUpdateOptions) {
    return {
      suggestions: updateOptions.map(opt =>
        createCompletionItem(opt, languages.CompletionItemKind.Property, 'Update Option', {
          insertText: context.inString ? opt : opt === 'upsert' ? `${opt}: true` : `${opt}: $1`,
          isSnippet: !context.inString && opt !== 'upsert',
          range,
        }),
      ),
    };
  }

  if (context.inIndexOptions) {
    return {
      suggestions: indexOptions.map(opt =>
        createCompletionItem(opt, languages.CompletionItemKind.Property, 'Index Option', {
          insertText: context.inString
            ? opt
            : opt === 'unique' || opt === 'sparse' || opt === 'background'
              ? `${opt}: true`
              : `${opt}: $1`,
          isSnippet:
            !context.inString && opt !== 'unique' && opt !== 'sparse' && opt !== 'background',
          range,
        }),
      ),
    };
  }

  if (context.inSort) {
    return {
      suggestions: [
        createCompletionItem('1', languages.CompletionItemKind.EnumMember, 'Ascending', {
          insertText: '1',
          range,
          sortText: '0_1',
        }),
        createCompletionItem('-1', languages.CompletionItemKind.EnumMember, 'Descending', {
          insertText: '-1',
          range,
          sortText: '0_2',
        }),
        ...sortValues.map(val =>
          createCompletionItem(val, languages.CompletionItemKind.Enum, 'Sort Order', {
            insertText: `"${val}"`,
            range,
            sortText: `1_${val}`,
          }),
        ),
      ],
    };
  }

  if (context.inProjectionValue) {
    return {
      suggestions: [
        createCompletionItem('1', languages.CompletionItemKind.Value, 'Include field', {
          insertText: '1',
          range,
        }),
        createCompletionItem('0', languages.CompletionItemKind.Value, 'Exclude field', {
          insertText: '0',
          range,
        }),
      ],
    };
  }

  if (context.inIndexKeyValue) {
    return {
      suggestions: [
        createCompletionItem('1', languages.CompletionItemKind.Value, 'Ascending index', {
          insertText: '1',
          range,
          sortText: '0_1',
        }),
        createCompletionItem('-1', languages.CompletionItemKind.Value, 'Descending index', {
          insertText: '-1',
          range,
          sortText: '0_2',
        }),
        ...(['text', '2dsphere', '2d', 'hashed'] as const).map(indexType =>
          createCompletionItem(indexType, languages.CompletionItemKind.Value, 'Index Type', {
            insertText: context.inString ? indexType : `"${indexType}"`,
            range,
            sortText: `1_${indexType}`,
          }),
        ),
      ],
    };
  }

  if (context.inQuery || context.needsOperator) {
    return {
      suggestions: queryOperators.map(op =>
        buildQueryOperatorItem(op, range, context.inString, context.inQueryObject),
      ),
    };
  }

  if (context.inAggregation) {
    return {
      suggestions: aggregationOperators.map(op =>
        buildAggregationOperatorItem(op, range, context.inString),
      ),
    };
  }

  if (context.inNewExpression) {
    return {
      suggestions: [
        createCompletionItem('Date', languages.CompletionItemKind.Constructor, 'BSON Date', {
          insertText: 'Date($1)',
          isSnippet: true,
          range,
        }),
      ],
    };
  }

  if (context.inString) {
    return { suggestions: [] };
  }

  if (context.inValue) {
    const constructors = bsonConstructors.map(ctor =>
      createCompletionItem(ctor, languages.CompletionItemKind.Constructor, 'BSON Constructor', {
        insertText: BSON_CONSTRUCTOR_SNIPPETS[ctor] ?? `${ctor}($1)`,
        isSnippet: true,
        range,
        sortText: `0_${ctor}`,
      }),
    );
    const literals = (['true', 'false', 'null'] as const).map(lit =>
      createCompletionItem(lit, languages.CompletionItemKind.Keyword, 'Literal', {
        insertText: lit,
        range,
        sortText: `1_${lit}`,
      }),
    );
    return { suggestions: [...constructors, ...literals] };
  }

  return {
    suggestions: [
      ...mongoGlobalObjects.map(obj =>
        createCompletionItem(obj, languages.CompletionItemKind.Variable, 'MongoDB Shell', {
          insertText: obj,
          range,
          sortText: `0_${obj}`,
        }),
      ),
      ...shellCommands.map(cmd =>
        createCompletionItem(cmd, languages.CompletionItemKind.Keyword, 'Shell Command', {
          insertText: cmd === 'show' || cmd === 'use' ? `${cmd} ` : cmd,
          range,
          sortText: `1_${cmd}`,
        }),
      ),
      ...bsonConstructors.map(ctor =>
        createCompletionItem(ctor, languages.CompletionItemKind.Constructor, 'BSON Constructor', {
          insertText: BSON_CONSTRUCTOR_SNIPPETS[ctor] ?? `${ctor}($1)`,
          isSnippet: true,
          range,
          sortText: `2_${ctor}`,
        }),
      ),
      ...sortValues.map(val =>
        createCompletionItem(val, languages.CompletionItemKind.Enum, 'Sort Order', {
          insertText: val,
          range,
          sortText: `3_${val}`,
        }),
      ),
      ...bsonTypes.map(type =>
        createCompletionItem(type, languages.CompletionItemKind.TypeParameter, 'BSON Type', {
          insertText: type,
          range,
          sortText: `4_${type}`,
        }),
      ),
    ],
  };
};
