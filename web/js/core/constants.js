// 全局常量：存储键、管理键、API 基址与同步周期
export const STORAGE_KEYS = {
  TOKEN: 'h5_token',
  USER: 'h5_user',
  LAST_USER: 'h5_last_user',
  PREV_USER: 'h5_prev_user',
  LAST_SYNC: 'h5_last_sync',
  PLAYED_HISTORY: 'played_history',
  CHAT_USERNAME: 'chat_username',
};

export const SESSION_KEYS = {
  DECISION_PENDING: 'h5_decision_pending',
};

// 日志键（lc100g:log:*）走独立上传流程，不混入云端游戏存档；音量键（lc100g:audio:*）随存档同步
const EXACT_MANAGE_KEYS = new Set([
  ...Object.values(STORAGE_KEYS),
  ...Object.values(SESSION_KEYS),
]);
const MANAGE_KEY_PREFIXES = ['lc100g:log:'];

export const MANAGE_KEYS = {
  has(key) {
    if (EXACT_MANAGE_KEYS.has(key)) return true;
    return MANAGE_KEY_PREFIXES.some(p => String(key).startsWith(p));
  },
};

export const API_BASE = '/api';
export const SYNC_INTERVAL = 4000; // 保留常量，存档改为仅退出游戏时自动上传
export const CHAT_POLL_INTERVAL = 3000;
export const MAX_BACKUPS = 5;
