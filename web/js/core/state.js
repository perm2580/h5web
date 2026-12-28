// 应用状态单例
import { STORAGE_KEYS } from './constants.js';
import * as store from './store.js';

export const state = {
  view: 'home',
  games: [],
  hidden: [],
  categories: [],
  category: '全部',
  search: '',
  user: '',
  token: '',
  isAdmin: false, // 登录时由后端按 users.txt 角色返回一次
  syncPaused: false,
  syncTimer: null,
  lastSync: 0,
};

export function syncFromStorage() {
  state.token = store.getLocal(STORAGE_KEYS.TOKEN) || '';
  state.user = store.getLocal(STORAGE_KEYS.USER) || '';
  state.lastSync = Number(store.getLocal(STORAGE_KEYS.LAST_SYNC) || 0);
  return state;
}

export function setAuth(user, token) {
  state.user = user;
  state.token = token;
  store.setLocal(STORAGE_KEYS.USER, user);
  store.setLocal(STORAGE_KEYS.TOKEN, token);
}

export function clearAuth() {
  state.user = '';
  state.token = '';
  state.isAdmin = false;
  store.removeLocal(STORAGE_KEYS.USER);
  store.removeLocal(STORAGE_KEYS.TOKEN);
}

export function isLogged() {
  return !!state.token;
}

syncFromStorage();
