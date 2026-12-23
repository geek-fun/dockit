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

it('validates connection fields before testing, hides secrets and never saves a probe', async () => {
  await open();
  const probe = 'dialog .actions button[type=button]';
  await click('dialog button[aria-pressed]');
  expect(get('#secret')).toHaveProperty('type', 'text');
  fill('[name=name]', '  ');
  await nextTick();
  await click(probe);
  expect(document.activeElement).toBe(get('[name=name]'));
  fill('[name=name]', 'Logs');
  for (const [field, value, valid] of [
    ['host', 'name:pass@host', 'db.example.com'],
    ['port', '65536', '9200'],
  ]) {
    fill('[name=' + field + ']', value);
    await nextTick();
    await click(probe);
    await vi.waitFor(() => expect(document.activeElement).toBe(get('[name=' + field + ']')));
    fill('[name=' + field + ']', valid);
  }
  expect(ipc).not.toHaveBeenCalled();
  expect(get('#secret')).toHaveProperty('type', 'password');
  ipc
    .mockResolvedValueOnce('{"status":401}')
    .mockResolvedValueOnce('{"status":403}')
    .mockResolvedValueOnce(listed);
  await nextTick();
  await click(probe);
  await vi.waitFor(() => expect(document.activeElement).toBe(get('#secret')));
  await click(probe);
  await vi.waitFor(() =>
    expect(get('dialog [role=status]').textContent).toContain('Index listing is unavailable'),
  );
  await click(probe);
  await vi.waitFor(() =>
    expect(get('dialog [role=status]').textContent).not.toContain('Index listing is unavailable'),
  );
  expect(ipc).toHaveBeenCalledTimes(3);
  expect(localStorage.getItem('mobile.profiles.v1')).toBeNull();
});

it('clears the previous secret when switching authentication and recovers after dismissing a dirty sheet', async () => {
  await open();
  await click('dialog button[aria-pressed]');
  const auth = get('dialog select') as HTMLSelectElement;
  auth.value = 'apiKey';
  auth.dispatchEvent(new Event('change', { bubbles: true }));
  await nextTick();
  expect(get('#secret')).toHaveProperty('value', '');
  expect(get('#secret')).toHaveProperty('type', 'password');
  expect(get('[autocomplete=username]')).toBeNull();
  const dialog = get('dialog');
  dialog.dispatchEvent(new MouseEvent('click', { clientX: 10 }));
  await nextTick();
  expect(get('dialog h3')).toBeTruthy();
  await back();
  expect(get('dialog h3')).toBeNull();
  expect(get('[name=name]')).toHaveProperty('value', 'Logs');
});

it('filters and expands a large index list without running a query on selection', async () => {
  await open();
  const indices = Array.from({ length: 55 }, (_, i) => ({ name: 'logs-' + i }));
  ipc.mockResolvedValueOnce(response({ indices }));
  await click('dialog [type=submit]');
  await vi.waitFor(() => expect(get('.index-entry button')).toBeTruthy());
  await click('.index-entry button');
  const rows = () => document.querySelectorAll('dialog .index-row');
  expect(rows()).toHaveLength(50);
  await click('dialog .catalog section button:last-child');
  expect(rows()).toHaveLength(55);
  await click('dialog .group-row');
  expect(rows()).toHaveLength(0);
  fill('dialog .catalog input', 'LOGS-54');
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  await click('dialog .index-row');
  expect(get('dialog')).toBeNull();
  expect(get('[name=index]')).toHaveProperty('value', 'logs-54');
  expect(ipc).toHaveBeenCalledTimes(1);
});

it('blocks incomplete filters and sends the corrected filter with the query', async () => {
  await connected();
  await click('.filter-summary button');
  fill('dialog [name=field]', 'log.level');
  await click('dialog [type=submit]');
  expect(get('dialog [role=alert]').textContent).toContain('Check the field');
  expect(ipc).toHaveBeenCalledTimes(1);
  fill('dialog [name=value]', 'warn');
  ipc.mockResolvedValueOnce(result);
  await click('dialog [type=submit]');
  await vi.waitFor(() => expect(get('.result')).toBeTruthy());
  const options = (ipc.mock.calls[1][1] as { options: { body: string } }).options;
  expect(JSON.parse(options.body).query.bool.filter).toContainEqual({
    term: { 'log.level': 'warn' },
  });
  expect(get('dialog')).toBeNull();
  await back();
  await click('[aria-label="Remove filter log.level"]');
  expect(get('[aria-label="Remove filter log.level"]')).toBeNull();
});

it('keeps the last five scroll pages and returns to cached results without reusing a cursor', async () => {
  await connected();
  for (let n = 1; n <= 6; n++) {
    const item = { ...hit, _source: { message: 'Row ' + n } };
    ipc.mockResolvedValueOnce(
      response({ _scroll_id: 'cursor-' + n, hits: { hits: [item], total: 300 } }),
    );
    await click(n === 1 ? '.run' : '[aria-label=Next]');
    await vi.waitFor(() => expect(get('.result').textContent).toContain('Row ' + n));
  }
  expect(get('[aria-label=Next]')).toHaveProperty('disabled', true);
  for (let n = 5; n >= 2; n--) {
    await click('[aria-label=Previous]');
    expect(get('.result').textContent).toContain('Row ' + n);
  }
  expect(get('[aria-label=Previous]')).toHaveProperty('disabled', true);
  await click('[aria-label=Next]');
  expect(get('.result').textContent).toContain('Row 3');
  expect(ipc).toHaveBeenCalledTimes(7);
});

it('expands nested values and builds a filter from a bookmarked array field', async () => {
  await connected();
  const fields = Object.fromEntries(Array.from({ length: 31 }, (_, n) => ['field' + n, n]));
  const item = { ...hit, _source: { message: 'x'.repeat(450), tags: ['warn'], ...fields } };
  ipc.mockResolvedValue(response({ hits: { hits: [item], total: 1 } }));
  await click('.run');
  await vi.waitFor(() => expect(get('.result')).toBeTruthy());
  await click('.result');
  await vi.waitFor(() => expect(get('.tree')).toBeTruthy());
  expect(get('.tree pre').textContent).toHaveLength(385);
  await click('.tree [aria-expanded=false]');
  expect(get('.tree pre').textContent).toHaveLength(450);
  await click('.tree [aria-expanded=true]');
  expect(get('.tree pre').textContent).toHaveLength(385);
  await click('.tree > button');
  expect(get('[aria-label="Copy field30"]')).toBeTruthy();
  await click('[aria-label="Add to favorites 1"]');
  await click('[data-route=history]');
  await click('main header button[aria-pressed]');
  await click('main .profile button');
  await vi.waitFor(() => expect(get('dialog .tree')).toBeTruthy());
  await click('dialog summary');
  await vi.waitFor(() => expect(get('dialog [aria-label="Add filter tags"]')).toBeTruthy());
  await click('dialog [aria-label="Add filter tags"]');
  expect(get('dialog')).toBeNull();
  expect(get('[aria-label="Remove filter tags"]').textContent).toContain('warn');
  expect(ipc).toHaveBeenCalledTimes(4);
});

it('pins a saved profile and requires fresh credentials after disconnecting it', async () => {
  await connected();
  await click('[role=tab]');
  await click('[aria-label="More actions Logs"]');
  await click('dialog .stack button');
  expect(JSON.parse(localStorage.getItem('mobile.profiles.v1')!)[0].pinned).toBe(true);
  await click('[aria-label="More actions Logs"]');
  await click('dialog .stack button:nth-child(2)');
  await click('dialog .bg-destructive');
  await click('.connection-card button');
  expect(get('#secret')).toHaveProperty('value', '');
  expect(get('[autocomplete=username]')).toHaveProperty('value', '');
  await back();
  expect(get('dialog')).toBeNull();
  await click('[aria-label="More actions Logs"]');
  await click('dialog .danger');
  await click('dialog .bg-destructive');
  expect(get('.connection-card')).toBeNull();
  expect(JSON.parse(localStorage.getItem('mobile.profiles.v1')!)).toEqual([]);
});

it('preserves drafts when changing editor preferences and navigating back', async () => {
  await connected();
  const editor = EditorView.findFromDOM(get('.cm-content'))!;
  editor.dispatch({ changes: { from: 0, insert: 'draft' } });
  await click('[data-route=setting]');
  for (const [i, v] of [
    [2, '22'],
    [3, '4'],
  ] as const) {
    const control = document.querySelectorAll<HTMLSelectElement>('main select')[i];
    control.value = v;
    control.dispatchEvent(new Event('change'));
  }
  await click('main [type=checkbox]');
  expect(localStorage.getItem('mobile.fontSize')).toBe('22');
  expect(localStorage.getItem('mobile.indent')).toBe('4');
  expect(localStorage.getItem('mobile.lines')).toBe('false');
  await back();
  expect(editor.state.doc.toString()).toBe('draft');
});
