// 全局常量：存储键、管理键、API 基址与同步周期
export const STORAGE_KEYS = {
  TOKEN: 'h5_token',
  USER: 'h5_user',
  LAST_SYNC: 'h5_last_sync',
  PLAYED_HISTORY: 'played_history',
  CHAT_USERNAME: 'chat_username',
};

export const SESSION_KEYS = {
  DECISION_PENDING: 'h5_decision_pending',
};

export const MANAGE_KEYS = new Set([
  ...Object.values(STORAGE_KEYS),
  ...Object.values(SESSION_KEYS),
]);

export const API_BASE = '/api';
export const SYNC_INTERVAL = 4000;
export const CHAT_POLL_INTERVAL = 3000;
export const MAX_BACKUPS = 5;
