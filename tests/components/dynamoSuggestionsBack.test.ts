// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, type App } from 'vue';
import { compactTouch } from '@/mobile/viewport';
import DynamoDialog from '@/views/connect/components/dynamodb-connect-dialog.vue';

const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('@/assets/svg/dynamoDB.svg', () => ({ default: 'svg' }));
vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@/mobile/account', () => ({ openPlan: vi.fn() }));
vi.mock('@/common', () => ({ inputProps: {} }));
vi.mock('@/lang', () => ({ useLang: () => ({ t: (key: string) => key }) }));
vi.mock('@/store', () => ({
  DatabaseType: { DYNAMODB: 'dynamodb' },
  useConnectionStore: () => ({ saveConnection: save }),
  useEntitlementStore: () => ({}),
  applyTableFilter: (tables: string[]) => tables,
}));
vi.mock('@/datasources', () => ({ isAwsReady: () => true }));
vi.mock('@/datasources/ApiClients', () => ({}));
vi.mock('@/datasources/dynamoApi', () => ({ dynamoApi: { listTables: async () => ['orders'] } }));
vi.mock('@/composables', () => ({
  useFormValidation: () => ({
    getError: vi.fn(),
    handleBlur: vi.fn(),
    resetValidation: vi.fn(),
    markSubmitted: vi.fn(),
  }),
  useDialogResult: () => ({ reset: vi.fn(), isSuccess: ref(false), isError: ref(false) }),
}));
vi.mock('@/components/connection-safety', () => ({ SafetyFields: () => null }));
vi.mock('@/components/ssh', () => ({ SshTunnelSection: () => null }));
vi.mock('@/components/ai-permissions', () => ({
  ConnectionPermissionEditor: { data: () => ({ ready: true }), render: () => null },
}));
vi.mock('@/views/connect/components/ssh-profile-dialog.vue', () => ({ default: () => null }));
vi.mock('@/views/connect/components/connection-prompt-dialog.vue', () => ({ default: () => null }));
vi.mock('@/views/connect/components/aws-identity-fields.vue', () => ({ default: () => null }));

let app: App;
const suggestions = () => document.querySelector('.suggestion-list');
const pressEscape = (isComposing = false) =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing }),
  );
const mount = async (newName?: string) => {
  compactTouch.value = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(DynamoDialog);
  app.config.globalProperties.$t = (key: string) => key;
  const dialog = app.mount(host) as InstanceType<typeof DynamoDialog>;
  dialog.showMedal({
    name: 'Test',
    type: 'dynamodb',
    region: 'test',
    auth: { kind: 'accessKey' },
    tableFilter: { kind: 'exclude', tableNames: [] },
  } as Parameters<typeof dialog.showMedal>[0]);
  const refresh = () =>
    Array.from(document.querySelectorAll('button')).find(
      button => button.textContent?.trim() === 'connection.tableFilter.refresh',
    );
  await vi.waitFor(() => expect(refresh()).toBeTruthy());
  refresh()!.click();
  await nextTick();
  if (newName) {
    const name = document.querySelector<HTMLInputElement>('[placeholder="connection.name"]')!;
    name.focus();
    name.value = newName;
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
  }
  const input = document.querySelector<HTMLInputElement>(
    '[placeholder="connection.tableFilter.searchPlaceholder"]',
  )!;
  input.focus();
  await vi.waitFor(() => expect(suggestions()?.textContent).toContain('orders'));
  return input;
};

afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  compactTouch.value = false;
  vi.clearAllMocks();
});

it('consumes one back for suggestions, then closes a clean form', async () => {
  const input = await mount();
  pressEscape();
  await nextTick();
  expect(suggestions()).toBeNull();
  expect(document.activeElement).toBe(input);
  expect(document.querySelector('[role=alertdialog]')).toBeNull();
  pressEscape();
  await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull());
  expect(save).not.toHaveBeenCalled();
});

it('leaves suggestions open when Escape is handled by the IME', async () => {
  await mount();
  pressEscape(true);
  await nextTick();
  expect(suggestions()).toBeTruthy();
});

it('can still submit a changed connection once after dismissing the suggestion list', async () => {
  const input = await mount('Updated');
  pressEscape();
  await nextTick();
  expect(document.activeElement).toBe(input);
  expect(document.querySelector('[role=alertdialog]')).toBeNull();
  save.mockResolvedValueOnce({ success: true, id: 'saved' });
  document.querySelector<HTMLButtonElement>('.task-action button')!.click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Updated' }));
  await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull());
});
