// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, type App } from 'vue';
import * as tokenizer from '@/common/monaco/tokenlizer';
import { bindTouchEditor, monaco } from '@/common/monaco';
import QueryEditor from '@/views/editor/es-editor/components/query-editor.vue';

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => vi.fn()) }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'ios' }));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('@/components/ui/split-pane', () => ({
  SplitPane: {
    template: '<section><slot name="1"/><slot name="2" :can-change-direction="true"/></section>',
  },
}));
vi.mock('@/views/editor/es-editor/components/result-panel.vue', () => ({
  default: {
    template: '<div :data-error="error"/>',
    props: ['error'],
    methods: { display: vi.fn(), dispose: vi.fn() },
  },
}));
vi.mock('@/composables', () => ({
  useMessageService: () => ({}),
  useLoadingBarService: () => ({ start: vi.fn(), finish: vi.fn(), error: vi.fn() }),
  setupEditorKeyboardShortcuts: vi.fn(),
  useEditorInsertCode: vi.fn(),
}));
vi.mock('@/lang', () => ({ useLang: () => ({ t: (key: string) => key }) }));
vi.mock('@/common', () => ({}));
vi.mock('pinia', () => ({ storeToRefs: (store: unknown) => store }));
vi.mock('@/store', () => ({
  useAppStore: () => ({
    getEditorTheme: () => 'light',
    getEditorOptions: () => ({}),
    editorConfig: ref({}),
    themeType: ref('light'),
    esPanelDirection: ref('horizontal'),
  }),
  resolveSearchIndex: (
    index: string | undefined,
    path: string,
    connection: { activeIndex?: { index: string } },
  ) => index || (path.startsWith('_cluster/') ? undefined : connection.activeIndex?.index),
  useConnectionStore: () => ({ searchQDSL, fetchIndices: vi.fn() }),
  useHistoryStore: () => ({ addEntry }),
  useTabStore: () => ({
    activeConnection,
    activePanel,
    panels,
    saveQueryResult,
    saveContent: vi.fn(),
    defaultSnippet: ref(''),
  }),
}));

vi.mock('@/common/monaco', async () => {
  const { executeActions } = await import('@/common/monaco/searchdsl/lexerRules');
  return {
    executeActions,
    get buildSearchToken() {
      return tokenizer.buildSearchToken;
    },
    get getAction() {
      return tokenizer.getAction;
    },
    get formatQDSL() {
      return tokenizer.formatQDSL;
    },
    get transformQDSL() {
      return tokenizer.transformQDSL;
    },
    get getActionMarksDecorations() {
      return tokenizer.getActionMarksDecorations;
    },
    get executionGutterClass() {
      return tokenizer.executionGutterClass;
    },
    get searchTokens() {
      return tokenizer.searchTokens;
    },
    monaco: {
      editor: { create: () => editor },
      KeyMod: { CtrlCmd: 256, Alt: 512, Shift: 1024 },
      KeyCode: { Enter: 1, UpArrow: 2, DownArrow: 3, KeyI: 4, Space: 5, KeyL: 6, KeyD: 7 },
    },
    bindTouchEditor: vi.fn(),
    createDebouncedValidator: () => vi.fn(),
    validateEsModel: vi.fn(),
    clearEsValidation: vi.fn(),
  };
});

const query = 'GET orders/_search\n{"size":1}\n\nGET logs/_search?format=json\n{"size":2}';
const activePanel = ref({ id: 1, content: query });
const activeConnection = ref({ id: 'one', name: 'First', type: 'ELASTICSEARCH' });
const panels: unknown[] = [];
const searchQDSL = vi.fn();
const saveQueryResult = vi.fn();
const addEntry = vi.fn();
const model = {
  getLineCount: () => activePanel.value.content.split('\n').length,
  getLineContent: (line: number) => activePanel.value.content.split('\n')[line - 1],
  getLineLength: (line: number) => activePanel.value.content.split('\n')[line - 1].length,
  getValueInRange: ({
    startLineNumber,
    endLineNumber,
  }: {
    startLineNumber: number;
    endLineNumber: number;
  }) =>
    activePanel.value.content
      .split('\n')
      .slice(startLineNumber - 1, endLineNumber)
      .join('\n'),
  pushEditOperations: vi.fn(),
  getValue: () => activePanel.value.content,
  updateOptions: vi.fn(),
};
const editor = {
  getModel: () => model,
  setPosition: vi.fn(),
  revealLine: vi.fn(),
  getPosition: vi.fn(() => ({ lineNumber: 5, column: 3 })),
  createDecorationsCollection: () => ({ set: vi.fn() }),
  onDidChangeModelContent: vi.fn(),
  onMouseDown: vi.fn(),
  onContextMenu: vi.fn(),
  addCommand: vi.fn(),
  addAction: vi.fn(),
  dispose: vi.fn(),
};
let app: App;
const command = (code: number) =>
  editor.addCommand.mock.calls.find(([key]) => key === (monaco.KeyMod.CtrlCmd | code))![1];
const touch = () => vi.mocked(bindTouchEditor).mock.calls[0][1]!;
beforeEach(async () => {
  vi.clearAllMocks();
  panels.length = 0;
  activePanel.value = { id: 1, content: query };
  activeConnection.value = { id: 'one', name: 'First', type: 'ELASTICSEARCH' };
  searchQDSL.mockResolvedValue({ hits: [] });
  app = createApp(QueryEditor);
  app.mount(document.body.appendChild(document.createElement('div')));
  await nextTick();
});
afterEach(async () => {
  app.unmount();
  await nextTick();
  document.body.replaceChildren();
});

it('resolves the request under the cursor and shares its command with desktop', async () => {
  const shortcut = command(monaco.KeyCode.Enter);
  expect(touch().runCurrent).toBe(shortcut);
  touch().runCurrent();
  await nextTick();
  expect(searchQDSL).toHaveBeenCalledWith(
    activeConnection.value,
    expect.objectContaining({
      method: 'GET',
      index: 'logs',
      path: '_search',
      queryParams: 'format=json',
    }),
  );
  expect(JSON.parse(searchQDSL.mock.calls[0][1].qdsl)).toEqual({ size: 2 });
  expect(saveQueryResult).toHaveBeenCalledWith({
    value: { hits: [] },
    format: 'json',
    index: 'logs',
    position: { column: 1, lineNumber: 4 },
  });
  editor.getPosition.mockReturnValueOnce({ lineNumber: 3, column: 1 });
  touch().runCurrent();
  expect(searchQDSL).toHaveBeenCalledTimes(1);
});

it('runs the tapped marker once and does not overwrite another tab when its response arrives', async () => {
  let finish!: (_value: unknown) => void;
  searchQDSL.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  touch().runLine(2);
  expect(searchQDSL).not.toHaveBeenCalled();
  const pending = touch().runLine(1);
  touch().runCurrent();
  expect(searchQDSL).toHaveBeenCalledTimes(1);
  expect(searchQDSL).toHaveBeenCalledWith(
    activeConnection.value,
    expect.objectContaining({ index: 'orders' }),
  );
  activePanel.value = { id: 2, content: '' };
  activeConnection.value = { id: 'two', name: 'Second', type: 'ELASTICSEARCH' };
  finish({ hits: ['old'] });
  await pending;
  expect(saveQueryResult).not.toHaveBeenCalled();
  expect(addEntry).toHaveBeenCalledWith(
    expect.objectContaining({ connectionId: 'one', index: 'orders' }),
  );
});

it('refreshes the request map after edits and allows retry after a failed query', async () => {
  activePanel.value.content = 'GET inventory/_search\n{"size":4}';
  editor.onDidChangeModelContent.mock.calls[0][0]({ changes: [] });
  touch().runLine(4);
  expect(searchQDSL).not.toHaveBeenCalled();
  searchQDSL.mockRejectedValueOnce(new Error('Offline'));
  await touch().runLine(1);
  await nextTick();
  expect(document.querySelector('[data-error]')?.getAttribute('data-error')).toBe('Offline');
  expect(saveQueryResult).not.toHaveBeenCalled();
  await touch().runLine(1);
  expect(saveQueryResult).toHaveBeenCalledWith(expect.objectContaining({ index: 'inventory' }));
});

it('formats only the marked request from the gutter menu and runs it only on explicit execution', async () => {
  const target = {
    type: 4,
    position: { lineNumber: 1, column: 1 },
    element: document.createElement('div'),
  };
  const event = {
    leftButton: false,
    posx: 12,
    posy: 24,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
  const open = editor.onContextMenu.mock.calls[0][0];
  open({ event, target });
  await nextTick();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  target.element.classList.add(touch().gutterClass);
  editor.onMouseDown.mock.calls[0][0]({ event, target });
  open({ event, target });
  await nextTick();
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
  await nextTick();
  const indent = menu.querySelectorAll<HTMLElement>('[role="menuitem"]')[1];
  expect(document.activeElement).toBe(indent);
  indent.click();
  await nextTick();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(model.pushEditOperations).toHaveBeenCalledTimes(1);
  const [edit] = model.pushEditOperations.mock.calls[0][1];
  expect(edit.range).toEqual({
    startLineNumber: 2,
    endLineNumber: 2,
    startColumn: 1,
    endColumn: 11,
  });
  expect(edit.text).toMatch(/\n\s+["']?size["']?: 1/);
  expect(searchQDSL).not.toHaveBeenCalled();
  open({ event, target });
  await nextTick();
  document.querySelector<HTMLElement>('[role="menuitem"]')!.click();
  await nextTick();
  expect(searchQDSL).toHaveBeenCalledTimes(1);
  expect(searchQDSL).toHaveBeenCalledWith(
    activeConnection.value,
    expect.objectContaining({ index: 'orders' }),
  );
});

it('navigates between requests without executing them or losing the cursor column', () => {
  const previous = command(monaco.KeyCode.UpArrow);
  const next = command(monaco.KeyCode.DownArrow);
  editor.getPosition.mockReturnValueOnce({ lineNumber: 4, column: 3 });
  previous();
  editor.getPosition.mockReturnValueOnce({ lineNumber: 1, column: 3 });
  previous();
  editor.getPosition.mockReturnValueOnce({ lineNumber: 1, column: 3 });
  next();
  next();
  expect(editor.revealLine.mock.calls).toEqual([[1], [4]]);
  expect(editor.setPosition.mock.calls).toEqual([
    [{ lineNumber: 1, column: 3 }],
    [{ lineNumber: 4, column: 3 }],
  ]);
  expect(searchQDSL).not.toHaveBeenCalled();
});

it('returns delayed results only to the still-open panel that issued the query', async () => {
  const origin = activePanel.value;
  Object.assign(origin, { connection: activeConnection.value });
  panels.push(origin);
  let finish!: (_value: unknown) => void;
  searchQDSL.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  const pending = touch().runLine(1);
  activePanel.value = { id: 2, content: '' };
  finish({ hits: ['original'] });
  await pending;
  expect(origin).toMatchObject({ running: false, queryResult: { value: { hits: ['original'] } } });
  expect(activePanel.value).not.toHaveProperty('queryResult');
  expect(saveQueryResult).not.toHaveBeenCalled();
});
it('drops a late response if the tab was replaced with an instance of the same id', async () => {
  let finish!: (_value: unknown) => void;
  searchQDSL.mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  const origin = activePanel.value;
  const pending = touch().runLine(1);
  activePanel.value = { id: origin.id, content: 'replacement' };
  panels.push(activePanel.value);
  finish({ hits: ['detached'] });
  await pending;
  expect(activePanel.value).not.toHaveProperty('queryResult');
  expect(saveQueryResult).not.toHaveBeenCalled();
});

it('clears errors and pending result context when the active index changes', async () => {
  Object.assign(activeConnection.value, { activeIndex: { index: 'before' } });
  Object.assign(activePanel.value, { connection: activeConnection.value });
  await nextTick();
  searchQDSL.mockRejectedValueOnce(new Error('before failed'));
  await touch().runLine(1);
  await nextTick();
  expect(document.querySelector('[data-error]')?.getAttribute('data-error')).toBe('before failed');
  Object.assign(activeConnection.value, { activeIndex: { index: 'after' } });
  await nextTick();
  expect(activePanel.value).not.toMatchObject({ queryError: 'before failed' });
  expect(document.querySelector('[data-error]')).toBeNull();
});

it('keeps the effective index for history and row actions without applying it to a global path', async () => {
  Object.assign(activeConnection.value, { activeIndex: { index: 'session' } });
  Object.assign(activePanel.value, {
    connection: activeConnection.value,
    content: 'GET _search\n\nGET _cluster/health',
  });
  editor.onDidChangeModelContent.mock.calls[0][0]({ changes: [] });
  await touch().runLine(1);
  expect(addEntry).toHaveBeenLastCalledWith(expect.objectContaining({ index: 'session' }));
  expect(saveQueryResult).toHaveBeenLastCalledWith(expect.objectContaining({ index: 'session' }));
  await touch().runLine(3);
  expect(addEntry).toHaveBeenLastCalledWith(expect.objectContaining({ index: undefined }));
  expect(saveQueryResult).toHaveBeenLastCalledWith(expect.objectContaining({ index: undefined }));
});

it('lets a replacement target run and ignores an old completion even after switching back', async () => {
  const connection = activeConnection.value;
  Object.assign(connection, { activeIndex: { index: 'before' } });
  Object.assign(activePanel.value, { connection });
  let finish!: (_value: unknown) => void;
  let finishNext!: (_value: unknown) => void;
  searchQDSL
    .mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise(resolve => {
        finishNext = resolve;
      }),
    );
  const pending = touch().runLine(1);
  Object.assign(connection, { activeIndex: { index: 'after' } });
  Object.assign(connection, { activeIndex: { index: 'before' } });
  const next = touch().runLine(1);
  expect(searchQDSL).toHaveBeenCalledTimes(2);
  finish({ hits: ['old'] });
  await pending;
  expect(saveQueryResult).not.toHaveBeenCalled();
  expect(activePanel.value).toMatchObject({ running: true });
  finishNext({ hits: ['new'] });
  await next;
  expect(saveQueryResult).toHaveBeenCalledWith(
    expect.objectContaining({ value: { hits: ['new'] } }),
  );
  expect(activePanel.value).toMatchObject({ running: false });
});
