// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest';
import { bindTouchEditor } from '../src/common/monaco/touchEditor';
type Editor = Parameters<typeof bindTouchEditor>[0];
const mount = (mobile = true, executable = true) => {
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
  let render = () => {};
  let changeModel = () => {};
  let editContent = () => {};
  const model = {
    getVersionId: () => version,
    getWordAtPosition: (): { startColumn: number; endColumn: number } | null => ({
      startColumn: 3,
      endColumn: 8,
    }),
  };
  const editor = {
    getDomNode: () => root,
    getSelection: () => ({
      isEmpty: () => false,
      getStartPosition: () => ({ lineNumber: 2, column: 3 }),
      getEndPosition: () => ({ lineNumber: 2, column: 8 }),
    }),
    getScrolledVisiblePosition: (_point: {
      column: number;
    }): { top: number; left: number; height: number } | null => ({ top: 10, left: 10, height: 20 }),
    hasTextFocus: () => false,
    getLayoutInfo: () => ({ contentLeft: 20, contentWidth: 80, height: 100 }),
    getModel: () => model,
    getLineDecorations: (line: number) =>
      line === 2
        ? [{ options: { linesDecorationsClassName: 'run' }, range: { startLineNumber: 2 } }]
        : [],
    getTargetAtClientPoint: (
      x: number,
      y: number,
    ): { type: number; position: { lineNumber: number; column: number } } | null => ({
      type: x < 10 ? 4 : 6,
      position: { lineNumber: y, column: x },
    }),
    setSelection,
    trigger,
    focus: vi.fn(),
    updateOptions: vi.fn(),
    onDidChangeCursorSelection: listen,
    onDidScrollChange: (fn: () => void) => {
      render = fn;
      return listen();
    },
    onDidLayoutChange: listen,
    onDidFocusEditorText: listen,
    onDidBlurEditorText: listen,
    onDidChangeModel: (fn: () => void) => {
      changeModel = fn;
      return listen();
    },
    onDidChangeModelContent: (fn: () => void) => {
      editContent = fn;
      return listen();
    },
    onDidDispose: (fn: () => void) => {
      dispose = fn;
    },
  };
  root.getClientRects = () => [{ width: 100, height: 100 }] as unknown as DOMRectList;
  bindTouchEditor(
    editor as unknown as Editor,
    executable ? { gutterClass: 'run', runLine, runCurrent } : undefined,
  );
  return {
    editor,
    render,
    changeModel,
    editContent,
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

const touch = (target: Element, type: string, x: number, y: number, identifier = 1) => {
  const point = { clientX: x, clientY: y, identifier };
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

it('positions grips inside the text viewport and hides clipped or unfocused endpoints', () => {
  const { root, editor, render } = mount();
  const [start, end] = Array.from(root.querySelectorAll<HTMLElement>('.editor-selection-grip'));
  editor.hasTextFocus = () => true;
  editor.getScrolledVisiblePosition = ({ column }) =>
    column === 3 ? { left: 24, top: 0, height: 20 } : { left: 98, top: 90, height: 20 };
  render();
  expect([start.hidden, end.hidden]).toEqual([false, false]);
  expect([start.style.left, start.style.top, end.style.left, end.style.top]).toEqual([
    '24px',
    '12px',
    '98px',
    '88px',
  ]);
  editor.getScrolledVisiblePosition = ({ column }) => ({
    left: column === 3 ? 19 : 55,
    top: 10,
    height: 20,
  });
  render();
  expect([start.hidden, end.hidden]).toEqual([true, false]);
  editor.getScrolledVisiblePosition = ({ column }) => ({
    left: column === 3 ? 101 : 55,
    top: column === 3 ? 10 : 100,
    height: 20,
  });
  render();
  expect([start.hidden, end.hidden]).toEqual([true, true]);
  editor.getScrolledVisiblePosition = () => ({ top: 2, left: 60, height: 20 });
  editor.hasTextFocus = () => false;
  render();
  expect([start.hidden, end.hidden]).toEqual([true, true]);
});

it('abandons pending holds and gutter taps on a tab or content change, even at the same version', () => {
  vi.useFakeTimers();
  const { lines, margin, changeModel, editContent, runLine, setSelection, root, dispose } = mount();
  for (const reset of [changeModel, editContent]) {
    touch(margin, 'touchstart', 5, 2);
    reset();
    touch(margin, 'touchend', 5, 2);
    touch(lines, 'touchstart', 16, 2);
    reset();
    vi.advanceTimersByTime(500);
  }
  touch(lines, 'touchstart', 16, 2);
  vi.advanceTimersByTime(500);
  changeModel();
  expect(root.classList.contains('dragging-selection')).toBe(false);
  touch(lines, 'touchmove', 30, 3);
  touch(lines, 'touchstart', 16, 2);
  dispose();
  vi.advanceTimersByTime(500);
  expect(setSelection).toHaveBeenCalledTimes(1);
  expect(runLine).not.toHaveBeenCalled();
});

it('rejects a long gutter press, another finger, an unmarked line or a hidden editor', () => {
  vi.useFakeTimers();
  const { margin, runLine, root } = mount();
  expect(touch(margin, 'touchstart', 5, 4).defaultPrevented).toBe(false);
  expect(touch(margin, 'touchstart', 12, 2).defaultPrevented).toBe(false);
  touch(margin, 'touchstart', 5, 2);
  vi.advanceTimersByTime(450);
  touch(margin, 'touchend', 5, 2);
  touch(margin, 'touchstart', 5, 2);
  touch(margin, 'touchend', 5, 2, 2);
  touch(margin, 'touchstart', 5, 2);
  touch(margin, 'touchmove', 5, 2, 2);
  touch(margin, 'touchend', 5, 2);
  touch(margin, 'touchstart', 5, 2);
  root.getClientRects = () => [] as unknown as DOMRectList;
  touch(margin, 'touchend', 5, 2);
  expect(runLine).not.toHaveBeenCalled();
});

it('keeps the original word within its bounds and extends to the final release position', () => {
  vi.useFakeTimers();
  const { lines, root, setSelection } = mount();
  touch(lines, 'touchstart', 5, 2);
  vi.advanceTimersByTime(450);
  touch(lines, 'touchmove', 7, 2);
  expect(setSelection).toHaveBeenLastCalledWith({
    startLineNumber: 2,
    endLineNumber: 2,
    startColumn: 3,
    endColumn: 8,
  });
  touch(lines, 'touchmove', 1, 2);
  expect(setSelection).toHaveBeenLastCalledWith({
    selectionStartLineNumber: 2,
    selectionStartColumn: 8,
    positionLineNumber: 2,
    positionColumn: 1,
  });
  expect(touch(lines, 'touchend', 20, 2).defaultPrevented).toBe(true);
  expect(setSelection).toHaveBeenLastCalledWith({
    selectionStartLineNumber: 2,
    selectionStartColumn: 3,
    positionLineNumber: 2,
    positionColumn: 20,
  });
  expect(root.dispatchEvent(new Event('-monaco-gesturetap', { cancelable: true }))).toBe(false);
  vi.runOnlyPendingTimers();
  expect(root.dispatchEvent(new Event('-monaco-gesturetap', { cancelable: true }))).toBe(true);
});

it('does not invent a word on whitespace or start a drag outside the text', () => {
  vi.useFakeTimers();
  const { root, lines, editor, setSelection } = mount();
  touch(lines, 'touchstart', 11, 2);
  touch(lines, 'touchend', 11, 2);
  vi.advanceTimersByTime(500);
  touch(root, 'touchstart', 10, 2);
  vi.advanceTimersByTime(500);
  editor.getTargetAtClientPoint = () => null;
  touch(lines, 'touchstart', 10, 2);
  vi.advanceTimersByTime(500);
  expect(setSelection).not.toHaveBeenCalled();
  editor.getTargetAtClientPoint = () => ({ type: 6, position: { lineNumber: 4, column: 11 } });
  editor.getModel().getWordAtPosition = () => null;
  touch(lines, 'touchstart', 11, 4);
  vi.advanceTimersByTime(500);
  expect(setSelection).toHaveBeenCalledWith({
    startLineNumber: 4,
    endLineNumber: 4,
    startColumn: 11,
    endColumn: 11,
  });
  editor.getTargetAtClientPoint = () => null;
  touch(lines, 'touchmove', 18, 5);
  expect(setSelection).toHaveBeenCalledTimes(1);
  touch(lines, 'touchcancel', 18, 5);
  editor.getScrolledVisiblePosition = () => null;
  touch(root.querySelector('.editor-selection-grip')!, 'touchstart', 11, 4);
  expect(root.classList.contains('dragging-selection')).toBe(false);
});

it('handles non-cancelable history once on input and leaves other shortcuts to Monaco', () => {
  const { input, trigger, runCurrent } = mount();
  input.className = 'ime-text-area';
  const history = { bubbles: true, inputType: 'historyUndo' };
  input.dispatchEvent(new InputEvent('beforeinput', history));
  input.dispatchEvent(new InputEvent('input', { ...history, isComposing: true }));
  expect(trigger).not.toHaveBeenCalled();
  input.dispatchEvent(new InputEvent('input', history));
  expect(trigger.mock.calls).toEqual([['keyboard', 'undo', null]]);
  for (const extra of [{ altKey: true }, { shiftKey: true }, { key: 's' }]) {
    expect(
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          cancelable: true,
          bubbles: true,
          ...extra,
        }),
      ),
    ).toBe(true);
  }
  expect(runCurrent).not.toHaveBeenCalled();
});

it('keeps editing history available without installing query commands in other editors', () => {
  const { input, margin, editor, trigger, runCurrent, runLine } = mount(true, false);
  expect(editor.updateOptions).not.toHaveBeenCalled();
  expect(touch(margin, 'touchstart', 5, 2).defaultPrevented).toBe(false);
  touch(margin, 'touchend', 5, 2);
  expect(
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        metaKey: true,
        cancelable: true,
        bubbles: true,
      }),
    ),
  ).toBe(true);
  expect(runLine).not.toHaveBeenCalled();
  expect(runCurrent).not.toHaveBeenCalled();
  input.dispatchEvent(
    new InputEvent('beforeinput', { inputType: 'historyRedo', cancelable: true, bubbles: true }),
  );
  expect(trigger).toHaveBeenCalledWith('keyboard', 'redo', null);
});

it('does not start a hold for two fingers or select in an editor hidden during the hold', () => {
  vi.useFakeTimers();
  const { lines, root, setSelection, editor } = mount();
  const first = { identifier: 1, clientX: 14, clientY: 2 };
  const second = { ...first, identifier: 2, clientX: 18 };
  lines.dispatchEvent(
    Object.assign(new Event('touchstart', { bubbles: true }), { touches: [first, second] }),
  );
  vi.advanceTimersByTime(500);
  expect(setSelection).not.toHaveBeenCalled();
  touch(lines, 'touchstart', 14, 2);
  root.getClientRects = () => [] as unknown as DOMRectList;
  vi.advanceTimersByTime(500);
  expect(setSelection).not.toHaveBeenCalled();
  expect(editor.focus).not.toHaveBeenCalled();
});
