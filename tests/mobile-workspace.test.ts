// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { lang } from '@/lang';
import MobileApp from '@/mobile/MobileApp.vue';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/app', () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
vi.mock('@/assets/svg/db-opensearch.svg', () => ({ default: { template: '<svg/>' } }));
vi.mock('@/assets/svg/elasticsearch.svg', () => ({ default: { template: '<svg/>' } }));

const ipc = vi.mocked(invoke);
let app: App;
const get = (s: string) => document.querySelector<HTMLElement>(s)!;
const click = async (s: string) => {
  const button = get(s);
  button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  button.click();
  await nextTick();
};
const fill = (name: string, value: string) => {
  const el = get(name) as HTMLInputElement;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const back = async () => {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
  await nextTick();
};
const open = async () => {
  await click('.create-connection');
  expect(document.querySelectorAll('dialog[open] .option')).toHaveLength(2);
  await click('.option');
  fill('[name=name]', 'Logs');
  fill('[name=host]', 'logs.example.com');
  fill('[autocomplete=username]', 'demo');
  fill('[name=secret]', 'private-value');
  await nextTick();
};
const response = (data: unknown) => JSON.stringify({ status: 200, data });
const listed = response({ indices: [{ name: 'events' }] });
const hit = {
  _index: 'events',
  _id: '1',
  _version: 1,
  _source: { message: 'Test message', level: 'warn' },
};
const result = response({ hits: { hits: [hit], total: 1 } });
const connected = async () => {
  await open();
  ipc.mockResolvedValueOnce(listed);
  await click('dialog [type=submit]');
  await vi.waitFor(() => expect(get('input[name=index]')).toBeTruthy());
  fill('[name=index]', 'events');
  await nextTick();
};

// jsdom has no text layout. CodeMirror measures ranges after editing.
beforeAll(() => {
  const createRange = document.createRange.bind(document);
  const ranges = vi.spyOn(document, 'createRange').mockImplementation(() =>
    Object.assign(createRange(), {
      getClientRects: () => [],
      getBoundingClientRect: () => new DOMRect(),
    }),
  );
  return () => {
    ranges.mockRestore();
  };
});

beforeEach(() => {
  ipc.mockReset();
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('requestAnimationFrame', (cb: (_timestamp: number) => void) =>
    window.setTimeout(() => cb(0), 0),
  );
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  document.body.innerHTML = '<div id="app"></div>';
  app = createApp(MobileApp, { os: 'ios' });
  app.use(lang);
  app.mount('#app');
});
afterEach(() => {
  app.unmount();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('requires one tap, keeps an edited connection on cancelled dismiss, and never mounts desktop chrome', async () => {
  expect(ipc).not.toHaveBeenCalled();
  expect(get('[data-tauri-drag-region]')).toBeNull();
  await open();
  await back();
  expect(get('dialog h3')).toBeTruthy();
  await back();
  expect((get('input[name=name]') as HTMLInputElement).value).toBe('Logs');
  await back();
  await click('dialog .bg-destructive');
  expect(get('dialog')).toBeNull();
  expect(localStorage.getItem('mobile.profiles.v1')).toBeNull();
});
it('prevents duplicate connect and ignores a cancelled response', async () => {
  await open();
  let resolve!: (_data: string) => void;
  ipc.mockReturnValueOnce(
    new Promise<string>(done => {
      resolve = done;
    }),
  );
  const submit = get('dialog form');
  const send = () => submit.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  send();
  send();
  await nextTick();
  expect(ipc).toHaveBeenCalledTimes(1);
  await click('dialog .actions button');
  resolve(listed);
  await nextTick();
  await nextTick();
  expect(get('dialog')).toBeTruthy();
  expect(get('dialog [role=alert]').textContent).toContain('Stopped waiting');
});
it('can copy an individual field, return to the same row and add a filter', async () => {
  const copy = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  await connected();
  expect(localStorage.getItem('mobile.profiles.v1')).not.toContain('private-value');
  ipc.mockResolvedValueOnce(result).mockResolvedValueOnce(result).mockResolvedValueOnce(result);
  await click('button[type=submit]');
  await vi.waitFor(() => expect(get('.result')).toBeTruthy());
  await click('.result');
  await vi.waitFor(() => expect(get('.tree')).toBeTruthy());
  await click('[aria-label="Copy message"]');
  expect(copy).toHaveBeenCalledWith('Test message');
  await back();
  expect(document.activeElement).toBe(get('.result'));
  await click('.result');
  await vi.waitFor(() => expect(get('.tree')).toBeTruthy());
  await click('[aria-label="Add filter level"]');
  expect(get('[aria-label="Remove filter level"]')).toBeTruthy();
  expect(ipc).toHaveBeenCalledTimes(4);
});
it('does not replay a pending search after switching views', async () => {
  await connected();
  let resolve!: (_data: string) => void;
  ipc.mockReturnValueOnce(
    new Promise<string>(done => {
      resolve = done;
    }),
  );
  await click('button[type=submit]');
  await click('nav button:last-child');
  resolve(result);
  await nextTick();
  await click('nav button:nth-child(2)');
  expect(get('.result')).toBeNull();
  expect(ipc).toHaveBeenCalledTimes(2);
  expect((get('[name=index]') as HTMLInputElement).value).toBe('events');
});

it('never reuses the last scroll ID if a page request was cancelled', async () => {
  await connected();
  ipc
    .mockResolvedValueOnce(response({ _scroll_id: 'first', hits: { hits: [hit], total: 65 } }))
    .mockReturnValueOnce(new Promise(() => {}));
  await click('button[type=submit]');
  await vi.waitFor(() => expect(get('.result')).toBeTruthy());
  await click('[aria-label="Next"]');
  await click('[role=status] + button');
  expect(get('[role=alert]').textContent).toContain('Stopped waiting');
  expect(get('[aria-label="Next"]')).toBeNull();
  expect(get('.result').textContent).toContain('Test message');
  expect(ipc).toHaveBeenCalledTimes(3);
});

it('opens bookmarked documents on demand without persisting a document or credentials', async () => {
  await connected();
  ipc.mockResolvedValue(result);
  await click('button[type=submit]');
  await vi.waitFor(() => expect(get('.result')).toBeTruthy());
  await click('.result');
  await vi.waitFor(() => expect(get('.tree')).toBeTruthy());
  await click('[aria-label="Add to favorites 1"]');
  await click('[data-route=history]');
  await click('main header button[aria-pressed]');
  expect(ipc).toHaveBeenCalledTimes(3);
  await click('main .profile button');
  await vi.waitFor(() => expect(get('dialog .tree')).toBeTruthy());
  expect(ipc).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(localStorage)).not.toMatch(/Test message|private-value/);
  await back();
  expect(get('dialog')).toBeNull();
  await click('[data-route=connect]');
  await click('[role=tab]');
  await click('[aria-label="More actions Logs"]');
  await click('dialog .stack button:nth-child(2)');
  await click('dialog .bg-destructive');
  await click('[data-route=history]');
  expect(get('main .profile')).toBeNull();
});

it('recovers from an offline search and expired credentials without losing filters', async () => {
  await connected();
  await click('.filter-summary button');
  fill('[name=message]', 'preserve');
  ipc
    .mockRejectedValueOnce('DNS_ERROR')
    .mockResolvedValueOnce('{"status":401}')
    .mockResolvedValueOnce(listed)
    .mockResolvedValueOnce(response({ hits: { hits: [], total: 0 } }));
  await click('dialog button[type=submit]');
  await vi.waitFor(() => expect(get('[role=alert]').textContent).toContain('network'));
  await click('button.run');
  await vi.waitFor(() => expect(get('[role=alert]').textContent).toContain('Authentication'));
  expect(get('.filter-summary').textContent).toContain('preserve');
  await click('[role=alert] + button');
  expect((get('dialog [name=secret]') as HTMLInputElement).value).toBe('');
  fill('dialog [name=secret]', 'updated');
  await nextTick();
  await click('dialog [type=submit]');
  await vi.waitFor(() => expect(get('dialog')).toBeNull());
  expect(get('.filter-summary').textContent).toContain('preserve');
  await click('button[type=submit]');
  await vi.waitFor(() => expect(get('.results .hint')?.textContent).toContain('No matches'));
  expect(ipc).toHaveBeenCalledTimes(5);
});

it('keeps the query on resize and shows no duplicate navigation', async () => {
  await connected();
  expect(get('.main-heading')).toBeNull();
  expect(document.querySelectorAll('nav button')).toHaveLength(4);
  vi.stubGlobal('innerWidth', 390);
  window.dispatchEvent(new Event('resize'));
  await vi.waitFor(() => expect(get('.mobile-shell').classList.contains('rail')).toBe(false));
  expect((get('[name=index]') as HTMLInputElement).value).toBe('events');
});

it('does not open a long press menu during scrolling or after pointer cancellation', async () => {
  await connected();
  await click('[data-route=connect]');
  await click('[role=tab]');
  vi.useFakeTimers();
  try {
    const el = get('.profile button');
    const send = (type: string, y = 20) =>
      el.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true }), {
          pointerType: 'touch',
          isPrimary: true,
          clientX: 20,
          clientY: y,
        }),
      );
    send('pointerdown');
    send('pointermove', 48);
    await vi.advanceTimersByTimeAsync(600);
    expect(get('dialog')).toBeNull();
    send('pointerdown');
    send('pointercancel');
    await vi.advanceTimersByTimeAsync(600);
    expect(get('dialog')).toBeNull();
    send('pointerdown');
    await vi.advanceTimersByTimeAsync(600);
    expect(get('dialog h2').textContent).toBe('Logs');
    send('pointerup');
    el.click();
    await nextTick();
    expect(get('dialog')).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it('lets the IME commit a candidate without starting a connection', async () => {
  await open();
  const enter = new KeyboardEvent('keydown', {
    bubbles: true,
    key: 'Enter',
    isComposing: true,
    cancelable: true,
  });
  get('[name=name]').dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(false);
  get('dialog form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  expect(ipc).not.toHaveBeenCalled();
  get('[name=name]').dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }));
  ipc.mockResolvedValueOnce(listed);
  await click('dialog [type=submit]');
  await vi.waitFor(() => expect(get('dialog')).toBeNull());
  expect(ipc).toHaveBeenCalledTimes(1);
});

it('uses a labeled icon for the permanent Connections tab and keeps query names visible', async () => {
  await connected();
  const home = get('[role=tab][aria-label="Connections"]');
  expect(home.textContent?.trim()).toBe('');
  expect(home.querySelector('svg[aria-hidden=true]')).toBeTruthy();
  expect(home.getAttribute('title')).toBe('Connections');
  expect(home.parentElement?.querySelector('.tab-close-btn')).toBeNull();
  await click('[role=tab][aria-label="Connections"]');
  expect(home.getAttribute('aria-selected')).toBe('true');
  expect(get('.connection-card')).toBeTruthy();
  expect(get('.tab-trigger-label').textContent).toBe('Logs.search');
});

it('renders an independent editor per panel and keeps the connection when closing a draft', async () => {
  await connected();
  expect(document.querySelectorAll('.create-connection')).toHaveLength(1);
  expect(get('.cm-content[contenteditable=true]')).toBeTruthy();
  expect(get('textarea')).toBeNull();
  expect(get('[role=tab] .tab-trigger-icon')).toBeTruthy();
  await click('[role=tab]');
  await click('.connection-card button');
  expect(
    Array.from(document.querySelectorAll('.tab-trigger-label'), el => el.textContent?.trim()),
  ).toEqual(['Logs.search', 'Logs-1.search']);
  expect(document.querySelectorAll('.cm-content')).toHaveLength(2);
  const fields = Array.from(document.querySelectorAll<HTMLInputElement>('[name=index]'));
  expect(fields.map(el => el.value)).toEqual(['events', '']);
  expect(ipc).toHaveBeenCalledTimes(1);
  await click('[aria-label="Close Logs.search"]');
  await click('dialog .stack button');
  expect(get('[aria-selected=true]').textContent).toContain('Logs-1.search');
  await click('[aria-label="Close Logs-1.search"]');
  expect(document.querySelectorAll('[role=tab]')).toHaveLength(1);
  expect(get('.connection-card .positive')).toBeTruthy();
  await click('[data-route=history]');
  await click('main header button[aria-pressed]');
  await click('main .profile button');
  expect((get('[name=index]') as HTMLInputElement).value).toBe('events');
  expect(ipc).toHaveBeenCalledTimes(1);
});

it('keeps categories distinct and opens the chosen alias in browse mode', async () => {
  await open();
  ipc
    .mockResolvedValueOnce(
      response({
        indices: [{ name: 'logs' }],
        aliases: [{ name: 'current' }],
        data_streams: [{ name: 'changes' }],
      }),
    )
    .mockResolvedValue(result);
  await click('dialog [type=submit]');
  await vi.waitFor(() => expect(get('.cm-content')).toBeTruthy());
  await click('[data-route=manage]');
  expect(document.querySelectorAll('.group-row')).toHaveLength(3);
  expect(document.querySelectorAll('.index-row svg')).toHaveLength(3);
  await click('main .catalog section:nth-child(2) .index-row');
  await vi.waitFor(() => expect(get('.result')).toBeTruthy());
  expect(ipc.mock.calls.at(-1)?.[1]).toMatchObject({
    url: 'https://logs.example.com:9200/current/_search?scroll=2m',
  });
  await click('[data-route=history]');
  await click('main .profile button');
  expect(get('[aria-selected=true]').textContent).toContain('Logs-2.search');
  expect(ipc).toHaveBeenCalledTimes(2);
  await click('[data-route=history]');
  await click('[aria-label="Clear All"]');
  await back();
  expect(get('main .profile')).toBeTruthy();
  await click('[aria-label="Clear All"]');
  await click('dialog .bg-destructive');
  expect(get('main .profile')).toBeNull();
});

it('protects pending work and discards a late response after switching tabs', async () => {
  await connected();
  let finish!: (_value: string) => void;
  ipc.mockReturnValueOnce(
    new Promise<string>(resolve => {
      finish = resolve;
    }),
  );
  await click('.run');
  expect(get('.tab-close-btn').hasAttribute('disabled')).toBe(true);
  await click('[role=tab]');
  expect(get('[role=tab][aria-selected=true]').getAttribute('aria-label')).toBe('Connections');
  finish(result);
  await nextTick();
  await nextTick();
  expect(get('.result')).toBeNull();
  expect(get('.tab-close-btn').hasAttribute('disabled')).toBe(false);
});

it('keeps the focused query open when the software keyboard collapses a split layout', async () => {
  await connected();
  ipc.mockResolvedValueOnce(result);
  await click('.run');
  await vi.waitFor(() => expect(get('.result')).toBeTruthy());
  const form = get('.search-form');
  const index = get('input[name=index]');
  index.focus();
  vi.stubGlobal('innerHeight', 365);
  window.dispatchEvent(new Event('resize'));
  await vi.waitFor(() => expect(get('.mobile-shell.short')).toBeTruthy());
  expect(form.style.display).not.toBe('none');
  expect(document.activeElement).toBe(index);
  vi.stubGlobal('innerHeight', 820);
  window.dispatchEvent(new Event('resize'));
  await vi.waitFor(() => expect(get('.results.split')).toBeTruthy());
  expect(get('.results').style.display).not.toBe('none');
  expect(ipc).toHaveBeenCalledTimes(2);
});

it('distinguishes a highlighted find result from an explicit DSL selection', async () => {
  await connected();
  const view = EditorView.findFromDOM(get('.cm-content'))!;
  const clause = '{"term":{"level":"info"}}';
  view.dispatch({ changes: { from: 0, insert: clause } });
  await click('.editor-tools button:nth-child(3)');
  fill('.editor-tools input', 'info');
  await nextTick();
  await click('.editor-tools button:nth-of-type(2)');
  expect(get('.cm-searchMatch')?.textContent).toBe('info');
  ipc.mockResolvedValue(result);
  await click('.run');
  await vi.waitFor(() => expect(get('.result')).toBeTruthy());
  expect(ipc).toHaveBeenCalledTimes(2);
  await click('.editor-tools button:last-child');
  expect(get('.cm-searchMatch')).toBeNull();
  const prefix = 'draft\n';
  view.dispatch({
    changes: { from: 0, insert: prefix },
    selection: { anchor: prefix.length, head: prefix.length + clause.length },
  });
  await nextTick();
  await click('.run');
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledTimes(3));
  for (const [, args] of ipc.mock.calls.slice(1)) {
    expect(
      JSON.parse((args as { options: { body: string } }).options.body).query.bool.filter,
    ).toContainEqual(JSON.parse(clause));
  }
});
