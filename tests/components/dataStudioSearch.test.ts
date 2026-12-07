import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPinia, setActivePinia, storeToRefs } from 'pinia';
import { useDataStudioStore } from '@/store/dataStudioStore';

const { mockLoadSessions } = vi.hoisted(() => ({
  mockLoadSessions: vi.fn(),
}));
const { mockLoadMessages } = vi.hoisted(() => ({
  mockLoadMessages: vi.fn(),
}));

vi.mock('@/datasources/agentApi', () => ({
  loadAgentSessions: (...args: unknown[]) => mockLoadSessions(...args),
  loadSessionMessages: (...args: unknown[]) => mockLoadMessages(...args),
}));

const dataStudioSfc = readFileSync(
  join(__dirname, '../../src/views/data-studio/index.vue'),
  'utf8',
);
const dataStudioScript = dataStudioSfc.slice(
  dataStudioSfc.indexOf('<script setup'),
  dataStudioSfc.indexOf('</script>'),
);
const historyPanelSfc = readFileSync(
  join(__dirname, '../../src/views/data-studio/components/session-history-panel.vue'),
  'utf8',
);
const historyPanelScript = historyPanelSfc.slice(
  historyPanelSfc.indexOf('<script setup'),
  historyPanelSfc.indexOf('</script>'),
);

describe('data studio sidebar search persistence', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mockLoadSessions.mockResolvedValue([]);
    mockLoadMessages.mockResolvedValue([]);
  });

  it('starts closed with an empty query and survives component remounts', () => {
    const firstMount = storeToRefs(useDataStudioStore());
    expect(firstMount.sidebarSearchOpen.value).toBe(false);
    expect(firstMount.sidebarSearchQuery.value).toBe('');

    firstMount.sidebarSearchOpen.value = true;
    firstMount.sidebarSearchQuery.value = 'cluster health';

    const remount = storeToRefs(useDataStudioStore());
    expect(remount.sidebarSearchOpen.value).toBe(true);
    expect(remount.sidebarSearchQuery.value).toBe('cluster health');
  });

  it('keeps search state when sessions reload on returning to Data Studio', async () => {
    const store = useDataStudioStore();
    store.setSidebarSearchOpen(true);
    store.sidebarSearchQuery = 'latency';
    mockLoadSessions.mockResolvedValue([
      {
        id: 's1',
        title: 'Order latency',
        title_customized: 1,
        sources: '[]',
        permissions_mode: 'Ask',
        status: 'idle',
        updated_at: 100,
        created_at: 50,
      },
    ]);

    await store.loadSessions();

    expect(store.sidebarSearchOpen).toBe(true);
    expect(store.sidebarSearchQuery).toBe('latency');
    expect(store.sessions.map(s => s.id)).toEqual(['s1']);
  });

  it('clears the query when closing search or collapsing the sidebar', () => {
    const store = useDataStudioStore();
    store.setSidebarSearchOpen(true);
    store.sidebarSearchQuery = 'shards';

    store.setSidebarSearchOpen(false);
    expect(store.sidebarSearchOpen).toBe(false);
    expect(store.sidebarSearchQuery).toBe('');

    store.setSidebarSearchOpen(true);
    store.sidebarSearchQuery = 'shards';
    store.toggleSidebar();
    expect(store.sidebarOpen).toBe(false);
    expect(store.sidebarSearchOpen).toBe(false);
    expect(store.sidebarSearchQuery).toBe('');
  });

  it('binds sidebar search state to dataStudioStore instead of local refs', () => {
    expect(dataStudioScript).toMatch(
      /const \{[^}]*\bsidebarSearchOpen\b[^}]*\} = storeToRefs\(dataStudioStore\)/,
    );
    expect(dataStudioScript).not.toMatch(/const searchOpen = ref\(/);
    expect(historyPanelScript).toMatch(
      /const \{[^}]*\bsidebarSearchQuery\b[^}]*\} = storeToRefs\(dataStudioStore\)/,
    );
    expect(historyPanelScript).not.toMatch(/const searchQuery = ref\(/);
  });
});
