// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
  get(s).click();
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
  await click('.main-heading button:last-child');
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
  await click('nav button:nth-child(3)');
  expect(ipc).toHaveBeenCalledTimes(3);
  await click('main .profile button');
  await vi.waitFor(() => expect(get('dialog .tree')).toBeTruthy());
  expect(ipc).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(localStorage)).not.toMatch(/Test message|private-value/);
  await back();
  expect(get('dialog')).toBeNull();
  await click('nav button:first-child');
  await click('[aria-label="More actions Logs"]');
  await click('dialog .stack button:nth-child(2)');
  await click('dialog .bg-destructive');
  await click('nav button:nth-child(3)');
  expect(get('.profile')).toBeNull();
});

it('recovers from an offline search and expired credentials without losing filters', async () => {
  await connected();
  fill('[name=message]', 'preserve');
  ipc
    .mockRejectedValueOnce('DNS_ERROR')
    .mockResolvedValueOnce('{"status":401}')
    .mockResolvedValueOnce(listed)
    .mockResolvedValueOnce(response({ hits: { hits: [], total: 0 } }));
  await click('button[type=submit]');
  await vi.waitFor(() => expect(get('[role=alert]').textContent).toContain('network'));
  await click('[role=alert] + button');
  await vi.waitFor(() => expect(get('[role=alert]').textContent).toContain('Authentication'));
  expect((get('[name=message]') as HTMLInputElement).value).toBe('preserve');
  await click('[role=alert] + button');
  expect((get('dialog [name=secret]') as HTMLInputElement).value).toBe('');
  fill('dialog [name=secret]', 'updated');
  await click('dialog [type=submit]');
  await vi.waitFor(() => expect(get('dialog')).toBeNull());
  expect((get('[name=message]') as HTMLInputElement).value).toBe('preserve');
  await click('button[type=submit]');
  await vi.waitFor(() => expect(get('.results .hint')?.textContent).toContain('No matches'));
  expect(ipc).toHaveBeenCalledTimes(5);
});

it('keeps the query while collapsing the rail and switching layouts', async () => {
  await connected();
  fill('[name=message]', 'visible');
  await click('.main-heading button[aria-expanded]');
  expect(get('nav').style.display).toBe('none');
  const width = window.innerWidth;
  vi.stubGlobal('innerWidth', 390);
  window.dispatchEvent(new Event('resize'));
  await vi.waitFor(() => expect(get('nav').style.display).toBe(''));
  expect((get('[name=message]') as HTMLInputElement).value).toBe('visible');
  vi.stubGlobal('innerWidth', width);
  window.dispatchEvent(new Event('resize'));
  await vi.waitFor(() => expect(get('nav').style.display).toBe('none'));
});

it('does not open a long press menu during scrolling or after pointer cancellation', async () => {
  await connected();
  await click('nav button:first-child');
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
