// 登录 / 注册 / 退出、会话校验与账号中心入口
import { api } from '../core/api.js';
import { state, setAuth, clearAuth, isLogged } from '../core/state.js';
import { STORAGE_KEYS } from '../core/constants.js';
import * as store from '../core/store.js';
import { $, $$ } from '../core/dom.js';
import { emit, on } from '../core/events.js';
import { openModal, closeModal, closeAllModals } from '../ui/modal.js';
import { toast } from '../ui/toast.js';

let mode = 'login';

// 登录状态绿点挂在右上角圆形人像账号按钮上
function updateAccountBadge() {
  const fab = $('#acct-fab');
  if (!fab) return;
  let badge = fab.querySelector('.badge-logged');
  if (isLogged() && !badge) {
    badge = document.createElement('span');
    badge.className = 'badge-logged';
    fab.appendChild(badge);
  } else if (!isLogged() && badge) {
    badge.remove();
  }
}
/* 原底部账号按钮绿点逻辑保留注释
function updateAccountBadgeOld() {
  const nav = $('#nav-account');
  if (!nav) return;
  let badge = nav.querySelector('.badge-logged');
  if (isLogged() && !badge) {
    badge = document.createElement('span');
    badge.className = 'badge-logged';
    nav.appendChild(badge);
  } else if (!isLogged() && badge) {
    badge.remove();
  }
}
*/

// 非管理员隐藏「分类管理」标签与区块，连点击入口都不暴露
export function applyAdminUI() {
  const tab = $('#center-tabs .acct-tab[data-sec="categories"]');
  const sec = $('#sec-categories');
  const admin = !!state.isAdmin;
  if (tab) tab.style.display = admin ? '' : 'none';
  if (sec && !admin) sec.classList.remove('active');
  emit('admin:changed', { isAdmin: admin });
}

function setMode(m) {
  mode = m;
  $('#tab-login').classList.toggle('active', m === 'login');
  $('#tab-register').classList.toggle('active', m === 'register');
  $('#acct-submit').textContent = m === 'login' ? '登录' : '注册';
  $('#acct-msg').textContent = '';
}

export function openLogin() {
  closeAllModals();
  $('#acct-msg').textContent = '';
  setMode('login');
  openModal('login-mask');
}

export function openAccountCenter() {
  if (!isLogged()) { openLogin(); return; }
  $('#center-username').textContent = state.user || store.getLocal(STORAGE_KEYS.USER) || '--';
  openModal('center-mask');
  emit('center:open');
}

async function submitAuth() {
  const u = ($('#acct-user').value || '').trim();
  const p = $('#acct-pass').value || '';
  const msg = $('#acct-msg');
  if (!u || !p) { msg.textContent = '请填写用户名和密码'; return; }
  const btn = $('#acct-submit');
  btn.disabled = true;
  msg.textContent = '处理中…';
  try {
    const r = await api('POST', mode === 'login' ? '/api/login' : '/api/register',
      { username: u, password: p }, { noAuth: true });
    if (r.ok && r.token) {
      $('#acct-pass').value = '';
      // 账号切换隔离：上次登录账号与本次不同时，先清空本机游戏存档，
      // 避免旧账号进度参与登录决策「合并」并被回传污染新账号云端存档。
      // 退出后未登录期间产生的本地进度仅在与上次账号相同（或从未登录过）时保留。
      const lastUser = store.getLocal(STORAGE_KEYS.LAST_USER) || '';
      if (lastUser && lastUser !== r.username) {
        store.clearLocalExcept();
        toast('已切换账号，本机旧存档已清空', 'success');
      }
      store.setLocal(STORAGE_KEYS.LAST_USER, r.username);
      setAuth(r.username, r.token);
      state.isAdmin = !!r.isAdmin;
      applyAdminUI();
      updateAccountBadge();
      closeModal('login-mask');
      emit('auth:success', { username: r.username, token: r.token, justRegistered: mode === 'register' });
      $('#center-username').textContent = r.username;
      openModal('center-mask');
      emit('center:open');
    } else {
      msg.textContent = r.error || '操作失败';
    }
  } catch (err) {
    msg.textContent = '网络错误，请重试';
  }
  btn.disabled = false;
}

export async function doLogout() {
  // 退出前把当前存档上传一次，避免最后几秒的进度丢失
  if (isLogged()) {
    // 记录本次登录账号，供下次登录时判断是否发生账号切换（兼容升级前的旧数据卷）
    if (state.user) store.setLocal(STORAGE_KEYS.LAST_USER, state.user);
    try { await api('POST', '/api/save', { data: store.allLocalEntries() }); } catch (err) {}
    try { await api('POST', '/api/logout', {}); } catch (err) {}
  }
  emit('auth:logout');
  clearAuth();
  applyAdminUI();
  updateAccountBadge();
  closeAllModals();
  toast('已退出登录');
}

export function initAuth() {
  $('#tab-login').addEventListener('click', () => setMode('login'));
  $('#tab-register').addEventListener('click', () => setMode('register'));
  $('#acct-submit').addEventListener('click', submitAuth);
  $('#acct-close').addEventListener('click', () => closeModal('login-mask'));
  $('#acct-pass').addEventListener('keydown', e => { if (e.key === 'Enter') submitAuth(); });
  $('#acct-user').addEventListener('keydown', e => { if (e.key === 'Enter') submitAuth(); });
  // $('#nav-account').addEventListener('click', openAccountCenter); // 原底部账号入口已注释
  $('#acct-fab').addEventListener('click', openAccountCenter);
  $('#center-logout').addEventListener('click', doLogout);
  $('#center-close').addEventListener('click', () => closeModal('center-mask'));

  on('auth:expired', () => {
    applyAdminUI();
    updateAccountBadge();
    closeAllModals();
    toast('登录已失效，请重新登录', 'error');
  });

  applyAdminUI();
  updateAccountBadge();
  if (isLogged()) {
    api('GET', '/api/me').then(r => {
      if (!r.ok) { clearAuth(); applyAdminUI(); updateAccountBadge(); }
      else {
        state.user = r.username;
        state.isAdmin = !!r.isAdmin; // 页面刷新时按账号属性复核一次
        applyAdminUI();
        $('#center-username').textContent = r.username;
      }
    });
  }
}
