// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';
import FloatingMenu from '@/views/connect/components/floating-menu.vue';

vi.mock('@/mobile/platform', () => ({ isMobile: true }));
vi.mock('@/store', () => ({
  DatabaseType: {
    ELASTICSEARCH: 'ELASTICSEARCH',
    OPENSEARCH: 'OPENSEARCH',
    EASYSEARCH: 'EASYSEARCH',
    DYNAMODB: 'DYNAMODB',
    MONGODB: 'MONGODB',
  },
}));
vi.mock('@/assets/svg/elasticsearch.svg', () => ({ default: { template: '<svg/>' } }));
vi.mock('@/assets/svg/db-opensearch.svg', () => ({ default: { template: '<svg/>' } }));
vi.mock('@/assets/svg/easysearch.svg', () => ({ default: { template: '<svg/>' } }));
vi.mock('@/assets/svg/dynamoDB.svg', () => ({ default: { template: '<svg/>' } }));
vi.mock('@/assets/svg/mongodb.svg', () => ({ default: { template: '<svg/>' } }));

it('keeps every connection action available on the first tap, including SSH profiles', async () => {
  const onSelect = vi.fn();
  const app = createApp(FloatingMenu, { onSelect });
  app.config.globalProperties.$t = (key: string) => key;
  const host = document.createElement('div');
  document.body.appendChild(host);
  try {
    app.mount(host);
    const menu = host.querySelector('.floating-menu-container')!;
    const toggle = host.querySelector<HTMLButtonElement>('.floating-button')!;
    menu.dispatchEvent(new MouseEvent('mouseenter'));
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const options = Array.from(host.querySelectorAll<HTMLButtonElement>('button.secondary-button'));
    expect(options.map(button => button.getAttribute('aria-label'))).toEqual([
      'Elasticsearch',
      'OpenSearch',
      'EasySearch',
      'DynamoDB',
      'MongoDB',
      'SSH Profile',
    ]);
    options.at(-1)!.click();
    await nextTick();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('sshProfile');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('button[aria-label="Elasticsearch"]')!.click();
    expect(onSelect).toHaveBeenLastCalledWith('ELASTICSEARCH');
  } finally {
    app.unmount();
    host.remove();
  }
});
