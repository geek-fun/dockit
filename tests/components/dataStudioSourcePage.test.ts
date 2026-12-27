// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { compactTouch } from '@/mobile/viewport';
import ModifySource from '@/views/data-studio/components/modify-source-modal.vue';

const { save, detach } = vi.hoisted(() => ({ save: vi.fn(), detach: vi.fn() }));
vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/common', () => ({
  AI_ACTIONS: ['read', 'create', 'update', 'delete', 'manage'],
  getAiPolicy: async () => ({}),
  aiPreset: () => ({ read: true }),
  resolveAiPermissions: vi.fn(),
}));
vi.mock('@/store/dataStudioStore', () => ({
  useDataStudioStore: () => ({
    activeSession: {
      id: 'active',
      sources: [
        {
          sourceId: 'orders',
          alias: 'Orders',
          permissionsMode: 'inherit',
          permissions: { read: true },
        },
      ],
    },
    attachedSources: [],
    updateSessionSourcePermissions: save,
    detachSourceFromSession: detach,
  }),
}));
const button = (key: string) => {
  const el = Array.from(document.querySelectorAll('button')).find(
    item => item.textContent?.trim() === key,
  );
  if (!el) throw new Error('Missing button ' + key);
  return el;
};
let app: App;
const exit = vi.fn();
beforeEach(async () => {
  vi.clearAllMocks();
  compactTouch.value = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(ModifySource, {
    open: true,
    sessionId: 'active',
    sourceId: 'orders',
    'onUpdate:open': exit,
  });
  app.config.globalProperties.$t = (key: string) => key;
  app.mount(host);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-mobile-surface="page"] .task-action button')).toBeTruthy(),
  );
  button('aiPermissions.custom').click();
  await nextTick();
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  compactTouch.value = false;
});
it('returns from detach to the draft, then guards leaving without changing permissions', async () => {
  button('dataStudio.detachSource.title').click();
  await nextTick();
  expect(button('dialogOps.cancel').hasAttribute('data-task-cancel')).toBe(false);
  document.querySelector<HTMLButtonElement>('.task-back')!.click();
  await nextTick();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(button('aiPermissions.custom').getAttribute('aria-pressed')).toBe('true');
  document.querySelector<HTMLButtonElement>('.task-back')!.click();
  await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeTruthy());
  expect(detach).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(exit).not.toHaveBeenCalled();
});
it('keeps the permissions on failure, blocks duplicate writes and retries on the original source', async () => {
  let reject!: (_e: Error) => void;
  save
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValueOnce(undefined);
  const submit = button('dataStudio.modifySource.saveChanges');
  submit.click();
  submit.click();
  await nextTick();
  expect(save).toHaveBeenCalledTimes(1);
  expect(document.querySelector<HTMLButtonElement>('.task-back')?.disabled).toBe(true);
  reject(new Error('network unavailable'));
  await vi.waitFor(() => expect(document.body.textContent).toContain('network unavailable'));
  expect(exit).not.toHaveBeenCalled();
  expect(button('aiPermissions.custom').getAttribute('aria-pressed')).toBe('true');
  button('aiPermissions.retry').click();
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(false));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith('active', 'orders', {
    read: true,
    create: false,
    update: false,
    delete: false,
    manage: false,
  });
});
