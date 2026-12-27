import type { Connection } from '@/store';

type Panel = { id: number; name: string };

export const nextPanelId = (panels: Panel[]): number =>
  panels.reduce((max, panel) => Math.max(max, panel.id), 1) + 1;

export const panelFileName = (panels: Panel[], name: string, extension: string): string => {
  const names = new Set(panels.map(panel => panel.name.split(/[\\/]/).pop()));
  const available = (suffix: number): string => name + (suffix ? '-' + suffix : '') + extension;
  return available(
    Array.from({ length: names.size + 1 }, (_, i) => i).find(i => !names.has(available(i))) ?? 0,
  );
};

// Prefer the next tab, then its left neighbor. Closing a background tab never steals focus.
export const panelAfterClose = <T extends Panel>(panels: T[], active: T, closed: number): T => {
  if (active.id !== closed) return active;
  const at = panels.findIndex(panel => panel.id === closed);
  return panels[at + 1] ?? panels[at - 1] ?? panels[0];
};

type Sortable = { id?: string | number; name: string; type: string };
export const connectionLabel = (connection: Connection, profiles: Connection[]) => {
  const duplicate = profiles.some(
    other => other.id !== connection.id && other.name === connection.name,
  );
  if (!duplicate) return connection.name;
  return [
    connection.name,
    'region' in connection && connection.region,
    connection.environmentLabel,
    'auth' in connection &&
      connection.auth &&
      'accountId' in connection.auth &&
      connection.auth.accountId,
    connection.id,
  ]
    .filter(value => value || value === 0)
    .join(' · ');
};

export const connectionSort = {
  name: (a: Sortable, b: Sortable) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  type: (a: Sortable, b: Sortable) =>
    a.type.localeCompare(b.type) ||
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  dateCreated: (a: Sortable, b: Sortable) => String(a.id ?? '').localeCompare(String(b.id ?? '')),
};

export const matchesHistory = (
  entry: {
    path: string;
    method: string;
    index?: string;
    connectionName: string;
    qdsl?: string;
    mongoOperation?: string;
    mongoCollection?: string;
    mongoDatabase?: string;
  },
  query: string,
): boolean =>
  [
    entry.path,
    entry.index,
    entry.method,
    entry.connectionName,
    entry.qdsl,
    entry.mongoOperation,
    entry.mongoCollection,
    entry.mongoDatabase,
  ].some(value => value?.toLowerCase().includes(query));

export const mainRoutes = [
  {
    id: 'manage',
    path: '/manage',
    name: 'manage',
    iconClass: 'i-carbon-equalizer',
    isLink: false,
  },
  {
    id: 'connect',
    path: '/connect',
    name: 'connect',
    iconClass: 'i-carbon-data-base',
    isLink: false,
  },
  {
    id: 'data-studio',
    path: '/data-studio',
    name: 'dataStudio',
    iconClass: 'i-carbon-ibm-watsonx-assistant',
    isLink: false,
  },
  {
    id: 'file',
    path: '/file',
    name: 'file',
    iconClass: 'i-carbon-folders',
    isLink: false,
  },
  {
    id: 'history',
    path: '/history',
    name: 'history',
    iconClass: 'i-carbon-expand-all',
    isLink: false,
  },
  {
    id: 'import-export',
    path: '/import-export',
    name: 'importExport',
    iconClass: 'i-carbon-import-export',
    isLink: false,
  },
  {
    id: 'github',
    path: '',
    name: 'github',
    iconClass: 'i-carbon-logo-github',
    isLink: true,
  },
] as const;

export const utilityRoutes = [
  {
    path: '/setting',
    id: 'setting',
    iconClass: 'i-carbon-settings',
    name: 'setting',
    isLink: false,
  },
] as const;

export const editorDefaults = {
  fontSize: 14,
  fontWeight: 'normal',
  showLineNumbers: true,
  showMinimap: false,
  tabSize: 2,
  insertSpaces: true,
};
