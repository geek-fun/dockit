import { ask } from '@tauri-apps/plugin-dialog';
import { lang } from '@/lang';
import { useUserStore } from '@/store/userStore';

type Destination = { provider: string; baseUrl?: string; configId?: string };
const approved = new Set<string>();
let revision: number | undefined;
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

// Keep only feature and destination identities for the current login, never credentials.
export const requestAiConsent = async (scope: string, destination: Destination) => {
  const user = useUserStore();
  const session = user.sessionRevision;
  if (revision !== session) {
    approved.clear();
    revision = session;
  }
  const target = recipient(destination);
  const { t } = lang.global;
  if (!target) throw new Error(t('aiSharing.invalidEndpoint'));
  const key = (value: Destination) =>
    JSON.stringify([scope, value.configId, value.provider, recipient(value)]);
  const expected = key(destination);
  const matches = (actual: Destination) =>
    user.sessionRevision === session && key(actual) === expected;
  if (!approved.has(expected)) {
    if (prompting) return;
    prompting = true;
    try {
      const allowed = await ask(t('aiSharing.message', { target }), {
        title: t('aiSharing.title'),
        okLabel: t('aiSharing.allow'),
        cancelLabel: t('mobileAccount.cancel'),
      });
      if (!allowed || !matches(destination)) return;
      approved.add(expected);
    } catch {
      return;
    } finally {
      prompting = false;
    }
  }
  return (actual: Destination) => approved.has(expected) && matches(actual);
};
