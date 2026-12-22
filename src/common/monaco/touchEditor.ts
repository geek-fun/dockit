import type { editor, IPosition, IRange } from 'monaco-editor';

const GUTTER_LINE_DECORATIONS = 4;
const HOLD_DELAY = 450;
const MOVE_TOLERANCE = 9;

type Editor = editor.IStandaloneCodeEditor;
type Commands = {
  gutterClass: string;
  runLine: (line: number) => void;
  runCurrent: () => void;
};

const consume = (event: Event) => {
  if (event.cancelable) event.preventDefault();
  event.stopPropagation();
};

const isInput = (event: Event) =>
  event.target instanceof HTMLElement &&
  event.target.matches('textarea.inputarea, .native-edit-context, textarea.ime-text-area');

const bindEditing = (
  instance: Editor,
  root: HTMLElement,
  signal: AbortSignal,
  commands?: Commands,
) => {
  const capture = { capture: true, signal };
  root.addEventListener(
    'keydown',
    event => {
      if (
        !commands ||
        !isInput(event) ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        !(event.key === 'Enter' || event.code === 'NumpadEnter' || event.code === 'Enter')
      )
        return;
      consume(event);
      if (!event.repeat) commands.runCurrent();
    },
    capture,
  );

  // WKWebView's keyboard edits the hidden textarea. Keep Monaco's model as the history owner.
  const history = (event: Event) => {
    if (!(event instanceof InputEvent) || !isInput(event) || event.isComposing) return;
    const { inputType } = event;
    if (inputType !== 'historyUndo' && inputType !== 'historyRedo') return;
    if (event.type === 'beforeinput' && !event.cancelable) return;
    consume(event);
    instance.trigger('keyboard', inputType === 'historyUndo' ? 'undo' : 'redo', null);
  };
  root.addEventListener('beforeinput', history, capture);
  root.addEventListener('input', history, capture);
};

const positionHandles = (instance: Editor, handles: HTMLElement[]) => {
  const range = instance.getSelection();
  const layout = instance.getLayoutInfo();
  handles.forEach((handle, i) => {
    const point =
      range && !range.isEmpty() && instance.hasTextFocus()
        ? instance.getScrolledVisiblePosition(i ? range.getEndPosition() : range.getStartPosition())
        : null;
    handle.hidden =
      !point ||
      point.left < layout.contentLeft ||
      point.left > layout.contentLeft + layout.contentWidth ||
      point.top < 0 ||
      point.top >= layout.height;
    if (!point || handle.hidden) return;
    handle.style.left = point.left + 'px';
    handle.style.top =
      Math.max(12, Math.min(layout.height - 12, point.top + (i ? point.height : 0))) + 'px';
  });
};

type Gesture = {
  id: number;
  x: number;
  y: number;
  started: number;
  token: number;
  line?: number;
  anchor?: IPosition;
  word?: IRange;
  offset?: number;
};

export const bindTouchEditor = (instance: Editor, commands?: Commands) => {
  const root = instance.getDomNode();
  if (!root?.closest('.touch-app')) return;
  const controller = new AbortController();
  const { signal } = controller;
  const capture = { capture: true, passive: false, signal };
  bindEditing(instance, root, signal, commands);
  if (commands) instance.updateOptions({ lineDecorationsWidth: 28 });

  const handles = ['start', 'end'].map(side => {
    const handle = document.createElement('span');
    handle.className = 'editor-selection-grip';
    handle.dataset.side = side;
    handle.hidden = true;
    root.append(handle);
    return handle;
  });
  const render = () => positionHandles(instance, handles);
  let tracking: AbortController | undefined;
  let gesture: Gesture | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    if (gesture?.anchor) root.classList.remove('dragging-selection');
    tracking?.abort();
    tracking = undefined;
    clearTimeout(timer);
    gesture = undefined;
  };
  const positionAt = (x: number, y: number) => instance.getTargetAtClientPoint(x, y)?.position;
  const lineAt = (x: number, y: number) => {
    if (!commands) return;
    const target = instance.getTargetAtClientPoint(x, y);
    const line = target?.position?.lineNumber;
    if (!line || target.type !== GUTTER_LINE_DECORATIONS) return;
    return instance
      .getLineDecorations(line)
      ?.some(
        decoration =>
          decoration.options.linesDecorationsClassName === commands.gutterClass &&
          decoration.range.startLineNumber === line,
      )
      ? line
      : undefined;
  };
  const select = (anchor: IPosition, end: IPosition) => {
    instance.setSelection({
      selectionStartLineNumber: anchor.lineNumber,
      selectionStartColumn: anchor.column,
      positionLineNumber: end.lineNumber,
      positionColumn: end.column,
    });
  };
  const extend = (drag: Gesture, touch: Touch) => {
    if (!drag.anchor) return;
    const point = positionAt(touch.clientX, touch.clientY + (drag.offset ?? 0));
    if (!point) return;
    const word = drag.word;
    if (!word) return select(drag.anchor, point);
    const before =
      point.lineNumber < word.startLineNumber ||
      (point.lineNumber === word.startLineNumber && point.column < word.startColumn);
    if (before) select({ lineNumber: word.endLineNumber, column: word.endColumn }, point);
    else if (point.lineNumber === word.endLineNumber && point.column <= word.endColumn)
      instance.setSelection(word);
    else select(drag.anchor, point);
  };
  const move = (event: TouchEvent) => {
    if (!gesture) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch.identifier !== gesture.id) return reset();
    if (gesture.anchor) {
      consume(event);
      extend(gesture, touch);
    } else if (Math.hypot(touch.clientX - gesture.x, touch.clientY - gesture.y) > MOVE_TOLERANCE)
      reset();
  };

  // Let Monaco finish tracking the touch, but suppress its synthetic tap/menu after a hold.
  const suppressTap = (event: Event) => {
    if (gesture?.anchor) consume(event);
  };
  root.addEventListener('-monaco-gesturetap', suppressTap, capture);
  root.addEventListener('-monaco-gesturecontextmenu', suppressTap, capture);
  root.addEventListener('contextmenu', suppressTap, capture);
  const end = (event: TouchEvent) => {
    const drag = gesture;
    if (!drag) return;
    clearTimeout(timer);
    const touch = event.changedTouches[0];
    if (event.touches.length || touch?.identifier !== drag.id) return reset();
    if (drag.line) {
      consume(event);
      reset();
      if (
        root.isConnected &&
        root.getClientRects().length &&
        Date.now() - drag.started < HOLD_DELAY &&
        Math.hypot(touch.clientX - drag.x, touch.clientY - drag.y) <= MOVE_TOLERANCE &&
        instance.getModel()?.getVersionId() === drag.token &&
        lineAt(touch.clientX, touch.clientY) === drag.line
      )
        commands?.runLine(drag.line);
    } else {
      if (drag.anchor) {
        if (Math.hypot(touch.clientX - drag.x, touch.clientY - drag.y) > 4) extend(drag, touch);
        if (event.cancelable) event.preventDefault();
        instance.focus();
        render();
      }
      timer = setTimeout(reset, 0);
    }
  };
  // Monaco can replace the touched token as soon as its selection changes.
  // WebKit continues sending the remaining touch events to the detached token.
  const track = (target: HTMLElement, start: Gesture) => {
    gesture = start;
    tracking = new AbortController();
    const options = { ...capture, signal: tracking.signal };
    target.addEventListener('touchmove', move, options);
    target.addEventListener('touchend', end, options);
    target.addEventListener('touchcancel', reset, options);
  };
  root.addEventListener(
    'touchstart',
    event => {
      reset();
      const target = event.target;
      const model = instance.getModel();
      if (!model || event.touches.length !== 1 || !(target instanceof HTMLElement)) return;
      const { identifier: id, clientX: x, clientY: y } = event.touches[0];
      const start = { id, x, y, token: model.getVersionId(), started: Date.now() };
      const selection = instance.getSelection();
      if (selection && handles.includes(target)) {
        consume(event);
        const first = target === handles[0];
        const handle = first ? selection.getStartPosition() : selection.getEndPosition();
        const point = instance.getScrolledVisiblePosition(handle);
        if (!point) return;
        root.classList.add('dragging-selection');
        track(target, {
          ...start,
          anchor: first ? selection.getEndPosition() : selection.getStartPosition(),
          offset: root.getBoundingClientRect().top + point.top + point.height / 2 - y,
        });
        return;
      }
      if (target.closest('.margin')) {
        const line = lineAt(x, y);
        if (line) {
          consume(event);
          track(target, { ...start, line });
        }
        return;
      }
      if (!target.closest('.view-lines')) return;
      const point = positionAt(x, y);
      if (!point) return;
      track(target, start);
      timer = setTimeout(() => {
        if (gesture !== start || !root.isConnected || !root.getClientRects().length) return;
        const word = model.getWordAtPosition(point);
        const anchor = { lineNumber: point.lineNumber, column: word?.startColumn ?? point.column };
        const range = {
          startLineNumber: anchor.lineNumber,
          endLineNumber: anchor.lineNumber,
          startColumn: anchor.column,
          endColumn: word?.endColumn ?? point.column,
        };
        root.classList.add('dragging-selection');
        gesture = { ...start, anchor, word: range };
        instance.focus();
        instance.setSelection(range);
      }, HOLD_DELAY);
    },
    capture,
  );
  const subscriptions = [
    instance.onDidChangeCursorSelection(render),
    instance.onDidScrollChange(render),
    instance.onDidLayoutChange(render),
    instance.onDidFocusEditorText(render),
    instance.onDidBlurEditorText(render),
    instance.onDidChangeModel(reset),
    instance.onDidChangeModelContent(reset),
  ];
  instance.onDidDispose(() => {
    reset();
    controller.abort();
    subscriptions.forEach(disposable => disposable.dispose());
    handles.forEach(handle => handle.remove());
  });
};
