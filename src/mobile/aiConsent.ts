import { ask } from '@tauri-apps/plugin-dialog';
import { lang } from '@/lang';
import { useUserStore } from '@/store/userStore';

type Destination = { provider: string; baseUrl?: string; configId?: string };
let approved = '';
let prompting = false;

const recipient = (settings: Destination) => {
  if (!settings.baseUrl?.trim()) {
    return /^[a-z0-9-]+$/i.test(settings.provider) && !settings.provider.startsWith('custom-')
      ? settings.provider
      : '';
  }
  try {
    const url = new URL(settings.baseUrl);
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : '';
  } catch {
    return '';
  }
};

// Only the current destination and login revision live in memory. Never retain credentials.
export const requestAiConsent = async (scope: string, destination: Destination) => {
  const target = recipient(destination);
  if (!target || prompting) return;
  const user = useUserStore();
  const key = (value: Destination) =>
    JSON.stringify([user.sessionRevision, scope, value.configId, value.provider, recipient(value)]);
  const expected = key(destination);
  if (approved !== expected) {
    prompting = true;
    approved = '';
    try {
      const { t } = lang.global;
      const allowed = await ask(t('aiSharing.message', { target }), {
        title: t('aiSharing.title'),
        okLabel: t('aiSharing.allow'),
        cancelLabel: t('mobileAccount.cancel'),
      });
      if (!allowed || key(destination) !== expected) return;
      approved = expected;
    } catch {
      return;
    } finally {
      prompting = false;
    }
  }
  return (actual: Destination) => approved === expected && key(actual) === expected;
};
