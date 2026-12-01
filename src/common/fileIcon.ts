export type FileIconKind = 'folder' | 'search' | 'partiql' | 'mongo' | 'unknown';

export const SUPPORTED_FILE_EXTENSIONS = ['.search', '.partiql', '.mongo'] as const;

const EXTENSION_ICON_MAP: ReadonlyArray<
  readonly [string, Exclude<FileIconKind, 'folder' | 'unknown'>]
> = [
  ['.search', 'search'],
  ['.partiql', 'partiql'],
  ['.mongo', 'mongo'],
];

const getNormalizedBaseName = (nameOrPath: string): string => {
  const normalized = nameOrPath.trim().replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  return (lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized).toLowerCase();
};

export const isSupportedQueryFile = (nameOrPath: string): boolean => {
  const baseName = getNormalizedBaseName(nameOrPath);
  return SUPPORTED_FILE_EXTENSIONS.some(
    ext => baseName.endsWith(ext) && baseName.length > ext.length,
  );
};

export const resolveFileIconKind = (nameOrPath: string, isFolder: boolean): FileIconKind => {
  if (isFolder) return 'folder';
  const baseName = getNormalizedBaseName(nameOrPath);
  const matched = EXTENSION_ICON_MAP.find(
    ([ext]) => baseName.endsWith(ext) && baseName.length > ext.length,
  );
  return matched ? matched[1] : 'unknown';
};
