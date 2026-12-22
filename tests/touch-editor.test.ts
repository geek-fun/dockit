// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest';
import { bindTouchEditor } from '../src/common/monaco/touchEditor';
type Editor = Parameters<typeof bindTouchEditor>[0];
const mount = (mobile = true) => {
  document.body.innerHTML =
    '<div class="monaco-editor"><div class="margin"></div><div class="view-lines"></div><textarea class="inputarea"></textarea></div>';
  document.documentElement.classList.toggle('touch-app', mobile);
  const root = document.querySelector<HTMLElement>('.monaco-editor')!;
  const input = root.querySelector('textarea')!;
  const lines = root.querySelector<HTMLElement>('.view-lines')!;
  const margin = root.querySelector<HTMLElement>('.margin')!;
  const runCurrent = vi.fn();
  const runLine = vi.fn();
  const trigger = vi.fn();
  const setSelection = vi.fn();
  let dispose = () => {};
  let version = 1;
  const listen = () => ({ dispose: vi.fn() });
  const editor = {
    getDomNode: () => root,
    getSelection: () => ({
      isEmpty: () => false,
      getStartPosition: () => ({ lineNumber: 2, column: 3 }),
      getEndPosition: () => ({ lineNumber: 2, column: 8 }),
    }),
    getScrolledVisiblePosition: () => ({ top: 10, left: 10, height: 20 }),
    hasTextFocus: () => false,
    getLayoutInfo: () => ({}),
    getModel: () => ({
      getVersionId: () => version,
      getWordAtPosition: () => ({ startColumn: 3, endColumn: 8 }),
    }),
    getLineDecorations: (line: number) =>
      line === 2
        ? [{ options: { linesDecorationsClassName: 'run' }, range: { startLineNumber: 2 } }]
        : [],
    getTargetAtClientPoint: (x: number, y: number) => ({
      type: x < 10 ? 4 : 6,
      position: { lineNumber: y, column: x },
    }),
    setSelection,
    trigger,
    focus: vi.fn(),
    updateOptions: vi.fn(),
    onDidChangeCursorSelection: listen,
    onDidScrollChange: listen,
    onDidLayoutChange: listen,
    onDidFocusEditorText: listen,
    onDidBlurEditorText: listen,
    onDidChangeModel: listen,
    onDidChangeModelContent: listen,
    onDidDispose: (fn: () => void) => {
      dispose = fn;
    },
  };
  root.getClientRects = () => [{ width: 100, height: 100 }] as unknown as DOMRectList;
  bindTouchEditor(editor as unknown as Editor, { gutterClass: 'run', runLine, runCurrent });
  return {
    root,
    input,
    lines,
    margin,
    trigger,
    runLine,
    runCurrent,
    setSelection,
    edit: () => {
      version += 1;
    },
    dispose,
  };
};

const touch = (target: Element, type: string, x: number, y: number) => {
  const point = { clientX: x, clientY: y, identifier: 1 };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { touches: type === 'touchend' ? [] : [point], changedTouches: [point] });
  target.dispatchEvent(event);
  return event;
};

afterEach(() => {
  document.documentElement.classList.remove('touch-app');
  document.body.replaceChildren();
  vi.useRealTimers();
});

it('only executes on release over the same marked line and model version', () => {
  const { margin, runLine, edit } = mount();
  touch(margin, 'touchstart', 5, 2);
  expect(runLine).not.toHaveBeenCalled();
  touch(margin, 'touchend', 5, 3);
  touch(margin, 'touchstart', 5, 2);
  edit();
  touch(margin, 'touchend', 5, 2);
  touch(margin, 'touchstart', 5, 2);
  touch(margin, 'touchcancel', 5, 2);
  touch(margin, 'touchend', 5, 2);
  touch(margin, 'touchstart', 5, 2);
  touch(margin, 'touchmove', 5, 39);
  touch(margin, 'touchend', 5, 2);
  expect(runLine).not.toHaveBeenCalled();
  touch(margin, 'touchstart', 5, 2);
  touch(margin, 'touchend', 5, 2);
  touch(margin, 'touchstart', 5, 2);
  margin.parentElement?.remove();
  touch(margin, 'touchend', 5, 2);
  expect(runLine.mock.calls).toEqual([[2]]);
});

it('keeps a quick swipe for scrolling and lets a hold select in either direction', () => {
  vi.useFakeTimers();
  const { lines, setSelection } = mount();
  touch(lines, 'touchstart', 14, 2);
  touch(lines, 'touchmove', 14, 80);
  vi.advanceTimersByTime(510);
  expect(setSelection).not.toHaveBeenCalled();
  touch(lines, 'touchstart', 14, 2);
  vi.advanceTimersByTime(510);
  expect(setSelection).toHaveBeenCalledWith({
    startLineNumber: 2,
    endLineNumber: 2,
    startColumn: 3,
    endColumn: 8,
  });
  lines.remove();
  touch(lines, 'touchmove', 25, 4);
  expect(setSelection).toHaveBeenLastCalledWith({
    selectionStartLineNumber: 2,
    selectionStartColumn: 3,
    positionLineNumber: 4,
    positionColumn: 25,
  });
  touch(lines, 'touchmove', 27, 1);
  expect(setSelection).toHaveBeenLastCalledWith({
    selectionStartLineNumber: 2,
    selectionStartColumn: 8,
    positionLineNumber: 1,
    positionColumn: 27,
  });
});

it('moves either grip without releasing the opposite end or opening a menu', () => {
  const { root, setSelection } = mount();
  const [start, end] = Array.from(root.querySelectorAll('.editor-selection-grip'));
  touch(start, 'touchstart', 3, 20);
  touch(start, 'touchmove', 1, 1);
  const menu = new Event('-monaco-gesturecontextmenu', { bubbles: true, cancelable: true });
  expect(root.dispatchEvent(menu)).toBe(false);
  touch(start, 'touchend', 1, 1);
  expect(setSelection).toHaveBeenLastCalledWith({
    selectionStartLineNumber: 2,
    selectionStartColumn: 8,
    positionLineNumber: 1,
    positionColumn: 1,
  });
  touch(end, 'touchstart', 8, 20);
  touch(end, 'touchmove', 22, 3);
  expect(setSelection).toHaveBeenLastCalledWith({
    selectionStartLineNumber: 2,
    selectionStartColumn: 3,
    positionLineNumber: 3,
    positionColumn: 22,
  });
  touch(end, 'touchcancel', 22, 3);
  expect(root.dispatchEvent(new Event('contextmenu', { cancelable: true }))).toBe(true);
});

it('maps native history but leaves composition and widget inputs alone', () => {
  const { root, input, trigger, runCurrent } = mount();
  const widget = root.appendChild(document.createElement('textarea'));
  const send = (target: HTMLElement, inputType: string) =>
    target.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType }),
    );
  expect(send(input, 'historyUndo')).toBe(false);
  expect(send(input, 'historyRedo')).toBe(false);
  expect(send(input, 'insertCompositionText')).toBe(true);
  expect(send(widget, 'historyUndo')).toBe(true);
  expect(trigger.mock.calls.map(call => call[1])).toEqual(['undo', 'redo']);
  const key = (extra: Partial<KeyboardEvent>) =>
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...extra }),
    );
  expect(key({ metaKey: true, isComposing: true })).toBe(true);
  expect(key({})).toBe(true);
  expect(key({ ctrlKey: true, repeat: true })).toBe(false);
  expect(key({ metaKey: true })).toBe(false);
  expect(runCurrent).toHaveBeenCalledTimes(1);
  const context = root.appendChild(document.createElement('div'));
  context.className = 'native-edit-context';
  context.dispatchEvent(
    new KeyboardEvent('keydown', { code: 'NumpadEnter', ctrlKey: true, bubbles: true }),
  );
  expect(runCurrent).toHaveBeenCalledTimes(2);
});

it('stops handling input on disposal and leaves desktop editors unchanged', () => {
  const mobile = mount();
  mobile.dispose();
  expect(mobile.root.querySelector('.editor-selection-grip')).toBeNull();
  const desktop = mount(false);
  for (const { input, trigger } of [mobile, desktop]) {
    input.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'historyUndo', cancelable: true }),
    );
    expect(trigger).not.toHaveBeenCalled();
  }
});
