// localStorage / sessionStorage 读写封装，仅做存储访问，不含业务逻辑
import { MANAGE_KEYS } from './constants.js';

function safe(storage, fn, fallback) {
  try { return fn(storage); } catch (err) { return fallback; }
}

export const getLocal = (key) => safe(localStorage, s => s.getItem(key), null);
export const setLocal = (key, val) => safe(localStorage, s => s.setItem(key, val), false);
export const removeLocal = (key) => safe(localStorage, s => s.removeItem(key), false);

export const getSession = (key) => safe(sessionStorage, s => s.getItem(key), null);
export const setSession = (key, val) => safe(sessionStorage, s => s.setItem(key, val), false);
export const removeSession = (key) => safe(sessionStorage, s => s.removeItem(key), false);

// 采集当前 origin 下所有非管理键（游戏存档）
export function allLocalEntries(exclude = MANAGE_KEYS) {
  const data = {};
  safe(localStorage, s => {
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (!k || exclude.has(k)) continue;
      data[k] = s.getItem(k);
    }
  });
  return data;
}

// 删除所有非管理键
export function clearLocalExcept(exclude = MANAGE_KEYS) {
  const keys = [];
  safe(localStorage, s => {
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && !exclude.has(k)) keys.push(k);
    }
    keys.forEach(k => s.removeItem(k));
  });
}
