// 存档同步：采集 / 覆盖 / 上传 / 拉取 / 合并 / 登录决策 / 导出导入
import { MANAGE_KEYS, STORAGE_KEYS, SESSION_KEYS } from '../core/constants.js';
import { state, isLogged } from '../core/state.js';
import * as store from '../core/store.js';
import { api } from '../core/api.js';
import { $, el, escapeHtml } from '../core/dom.js';
import { on, emit } from '../core/events.js';
import { toast } from '../ui/toast.js';

export function collectSave() {
  return store.allLocalEntries(MANAGE_KEYS);
}

export function applySave(data) {
  if (!data || typeof data !== 'object') return;
  store.clearLocalExcept(MANAGE_KEYS);
  Object.keys(data).forEach(k => {
    if (MANAGE_KEYS.has(k)) return;
    store.setLocal(k, data[k]);
  });
}

// 键级互补合并：两边独有的项都保留，同名项按 prefer 指定的一方优先
export function mergeSaves(cloud, local, prefer = 'local') {
  const c = cloud || {}, l = local || {};
  return prefer === 'cloud' ? Object.assign({}, l, c) : Object.assign({}, c, l);
}

export function askSaveDecision(localCount, cloudCount) {
  return new Promise(resolve => {
    const mask = $('#decision-mask');
    $('#dm-local-n').textContent = localCount;
    $('#dm-cloud-n').textContent = cloudCount;
    const opts = $('#dm-options');
    opts.innerHTML = '';

    const addOpt = (label, sub, value, rec) => {
      const b = el('button', { type: 'button', class: rec ? 'rec' : '' });
      b.innerHTML = `${label}<small>${sub}</small>`;
      b.addEventListener('click', () => { mask.classList.remove('show'); resolve(value); });
      opts.appendChild(b);
    };

    const prev = store.getLocal(STORAGE_KEYS.PREV_USER) || '';
    const switchTip = prev ? `检测到账号切换（原 ${prev}）。` : '';
    if (cloudCount === 0) {
      $('#dm-title').textContent = '发现本机存档';
      $('#dm-desc').textContent = switchTip + '云端还是空的，检测到本机有游戏进度。';
      addOpt('⬆ 上传本机存档', '本地已有的覆盖云端，云端没有的项保留（推荐）', 'upload', true);
      addOpt('⏭ 暂不同步', '保留本机进度，不写入账号', 'none', false);
    } else {
      $('#dm-title').textContent = '存档处理';
      $('#dm-desc').textContent = switchTip +
        '三个选项都是「有的没的互相补充」，区别只在同名项以谁为准、以及是否写入云端；不会自动合并。';
      addOpt('⬇ 下载云端存档', '以云端为准覆盖同名项，本地独有项保留；不改云端（推荐）', 'cloud', true);
      addOpt('🔀 合并两边存档', '双方独有项互相补充，同名项以本机为准；只在本机合并，不上传云端', 'merge', false);
      addOpt('⬆ 上传本机存档', '以本机为准覆盖云端同名项，云端独有项保留；本机不变', 'upload', false);
      addOpt('⏭ 暂不同步', '两边都不改动，稍后可在账号中心手动选择', 'none', false);
    }
    mask.classList.add('show');
  });
}

export async function pushSave(silent = false, data) {
  if (!isLogged() || state.syncPaused) return;
  try {
    const payload = data === undefined ? collectSave() : data;
    const r = await api('POST', '/api/save', { data: payload });
    if (r.ok) {
      store.setLocal(STORAGE_KEYS.LAST_SYNC, String(Date.now()));
      if (!silent) toast('进度已上传 ✓', 'success');
    } else if (!silent) {
      toast('上传失败：' + (r.error || '未知错误'), 'error');
    }
  } catch (err) {
    if (!silent) toast('上传失败：网络错误', 'error');
  }
}

// 上传 = 本地已有的覆盖云端同名项，云端独有项保留（键级互补，不做整体替换）
export async function uploadComplement(silent = false) {
  if (!isLogged() || state.syncPaused) return;
  try {
    const r = await api('GET', '/api/save');
    const cloud = r.ok && r.data && typeof r.data === 'object' ? r.data : {};
    await pushSave(silent, mergeSaves(cloud, collectSave(), 'local'));
  } catch (err) {
    if (!silent) toast('上传失败：网络错误', 'error');
  }
}

// 「⬇ 下载云端存档」：清空本机非管理键后写入并集（云端同名优先，本机独有项保留），不回传云端
export async function pullSave(silent = false) {
  if (!isLogged()) return;
  try {
    const r = await api('GET', '/api/save');
    if (r.ok) {
      const cloud = r.data && typeof r.data === 'object' ? r.data : {};
      applySave(mergeSaves(cloud, collectSave(), 'cloud'));
      store.setLocal(STORAGE_KEYS.LAST_SYNC, String(Date.now()));
      renderSaveList();
      emit('save:restored');
      if (!silent) toast('已下载云端存档，本地独有项已保留 ✓', 'success');
    } else if (!silent) {
      toast('恢复失败：' + (r.error || '未知错误'), 'error');
    }
  } catch (err) {
    if (!silent) toast('恢复失败：网络错误', 'error');
  }
}

// 原 4 秒定时上传已停用（存档改为仅退出游戏时自动上传，其余手动）
// 保留函数体注释，便于回退
export function startSync() {
  // stopSync();
  // state.syncTimer = setInterval(() => pushSave(true), SYNC_INTERVAL);
}

export function stopSync() {
  if (state.syncTimer) {
    clearInterval(state.syncTimer);
    state.syncTimer = null;
  }
}

export function setSyncPaused(v) {
  state.syncPaused = !!v;
}

async function decideAndApply(localData, cloudData) {
  const localCount = Object.keys(localData).length;
  const cloudCount = Object.keys(cloudData).length;
  if (!localCount && !cloudCount) return 'both-empty';
  // 任一边有存档都提示一次，由用户选择，绝不自动合并
  return await askSaveDecision(localCount, cloudCount);
}

async function resolveDecision(decision, localData, cloudData, username) {
  store.removeSession(SESSION_KEYS.DECISION_PENDING);
  setSyncPaused(false);
  if (decision === 'none' || decision === 'both-empty') {
    renderSaveList();
    toast(`已登录：${username}（未同步，可在账号中心手动操作）`);
    return;
  }
  if (decision === 'cloud') {
    // 下载：云端同名优先 + 本机独有保留，只写本机
    applySave(mergeSaves(cloudData, localData, 'cloud'));
    renderSaveList();
    emit('save:restored');
  } else if (decision === 'merge') {
    // 合并：本机同名优先 + 云端独有保留，只写本机，不上传云端
    applySave(mergeSaves(cloudData, localData, 'local'));
    renderSaveList();
  } else if (decision === 'upload' || decision === 'local') {
    // 上传：本机同名优先 + 云端独有保留，只写云端，本机不变
    await pushSave(true, mergeSaves(cloudData, localData, 'local'));
  }
  // startSync(); // 定时自动上传已停用
  emit('save:changed');
  toast(`已登录：${username}`);
}

async function afterAuth({ username, token }) {
  stopSync();
  setSyncPaused(true);
  store.setSession(SESSION_KEYS.DECISION_PENDING, '1');

  const localData = collectSave();
  let cloudData = {};
  const r = await api('GET', '/api/save');
  if (r.ok && r.data && typeof r.data === 'object') cloudData = r.data;

  const decision = await decideAndApply(localData, cloudData);
  await resolveDecision(decision, localData, cloudData, username);
}

function looksEncrypted(v) {
  if (typeof v !== 'string') return false;
  if (v.length > 200 && !/^[\x20-\x7e\u4e00-\u9fa5]+$/.test(v)) return true;
  return /^[A-Za-z0-9+/=]{120,}$/.test(v);
}

function renderSaveList() {
  const box = $('#save-list');
  if (!box) return;
  const data = collectSave();
  const keys = Object.keys(data).sort();
  box.innerHTML = '';
  if (!keys.length) {
    box.appendChild(el('div', { class: 'acct-hint', text: '当前没有可同步的存档数据。进入游戏玩一会儿再回来看看。' }));
    return;
  }
  keys.forEach(k => {
    const v = data[k] || '';
    const enc = looksEncrypted(v);
    const row = el('div', { class: 'save-row' + (enc ? ' encrypted' : '') });
    const label = el('div', { class: 'k' });
    label.innerHTML = `<span>${escapeHtml(k)}</span><span class="lock">${enc ? '🔒 加密/压缩' : '✏️ 可编辑'}</span>`;
    row.appendChild(label);
    row.appendChild(el('div', {
      class: 'save-ro' + (enc ? ' encrypted' : ''),
      text: enc ? `🔒 加密/压缩存档（${v.length} 字符，仅可导出备份）` : v,
    }));
    box.appendChild(row);
  });
}

function exportSave() {
  const payload = { _export: 'h5game-save', version: 1, exported_at: Date.now(), data: collectSave() };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `游戏存档_${state.user || 'user'}_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('存档已导出');
}

function importSave(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const obj = JSON.parse(reader.result);
      const data = obj.data && typeof obj.data === 'object' ? obj.data : obj;
      applySave(data);
      renderSaveList();
      pushSave(true);
      emit('save:changed');
      toast('存档已导入');
    } catch (err) {
      toast('导入失败：文件格式错误', 'error');
    }
  };
  reader.readAsText(file);
}

async function initPendingDecision() {
  stopSync();
  setSyncPaused(true);
  const localData = collectSave();
  let cloudData = {};
  const r = await api('GET', '/api/save');
  if (r.ok && r.data && typeof r.data === 'object') cloudData = r.data;
  const decision = await decideAndApply(localData, cloudData);
  await resolveDecision(decision, localData, cloudData, state.user);
}

export function initSave() {
  $('#save-pull').addEventListener('click', () => pullSave(false));
  $('#save-push').addEventListener('click', () => pushSave(false));
  $('#save-export').addEventListener('click', exportSave);
  $('#save-import').addEventListener('click', () => $('#save-file').click());
  $('#save-file').addEventListener('change', e => {
    if (e.target.files[0]) importSave(e.target.files[0]);
    e.target.value = '';
  });

  on('auth:success', afterAuth);
  on('auth:logout', () => { stopSync(); setSyncPaused(false); });
  // 存档仅退出游戏时自动上传，其余由账号中心「立即上传」手动触发
  // on('save:changed', () => { pushSave(true); }); // 原自动上传已注释
  on('game:exit', () => { uploadComplement(true); });
  on('save:restore', () => { pullSave(false).then(() => emit('save:changed')); });
  on('center:open', renderSaveList);

  // 原切后台 / 关页自动上传已注释（日志的 flush 由 lc-logger.js 独立处理）
  // document.addEventListener('visibilitychange', () => {
  //   if (document.visibilityState === 'hidden') pushSave(true);
  // });
  // window.addEventListener('beforeunload', () => { if (isLogged()) pushSave(true); });

  if (isLogged()) {
    if (store.getSession(SESSION_KEYS.DECISION_PENDING) === '1') {
      initPendingDecision();
    } else {
      pullSave(true);
    }
  }
}
