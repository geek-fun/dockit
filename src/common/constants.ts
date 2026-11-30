// Minimum loading time for async operations (in milliseconds)
export const MIN_LOADING_TIME = 1500;

// Auto-close delay for success messages (in milliseconds)
export const SUCCESS_MESSAGE_DELAY = 1000;

// Query history cap bounds and default
export const HISTORY_CAP_MIN = 1;
export const HISTORY_CAP_MAX = 1000;
export const HISTORY_CAP_DEFAULT = 100;

export const CONNECTION_SCHEMA_VERSION = 7;
export const LLM_SETTINGS_SCHEMA_VERSION = 2;

export const ARCHIVE_RETENTION_DEFAULT_DAYS = 30;
export const ARCHIVE_RETENTION_PRESETS = [7, 14, 30, 60, 90, 0] as const;

// Chat runtime defaults
export const CHAT_RUNTIME_DEFAULTS = {
  autoCompact: true,
  maxIterations: 200,
  wallClockBudgetMin: 30,
  tokenBudget: 20_000_000,
  systemPrompt: '',
  archiveRetentionDays: ARCHIVE_RETENTION_DEFAULT_DAYS,
} as const;
