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

export function mergeSaves(cloud, local) {
  return Object.assign({}, cloud || {}, local || {});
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

    if (localCount > 0 && cloudCount === 0) {
      $('#dm-title').textContent = '发现本机存档';
      $('#dm-desc').textContent = '云端还是空的，检测到本机有游戏进度。建议上传，之后换任何设备登录本账号都能继续玩。';
      addOpt('⬆ 上传本机存档', '把当前进度保存到账号（推荐）', 'upload', true);
      addOpt('⏭ 暂不上传', '保留本机进度，不写入账号', 'none', false);
    } else if (localCount === 0 && cloudCount > 0) {
      $('#dm-title').textContent = '恢复云端存档';
      $('#dm-desc').textContent = '本机没有存档，将直接使用账号里的进度。';
      addOpt('⬇ 使用云端存档', '把账号进度恢复到本机（推荐）', 'cloud', true);
    } else {
      $('#dm-title').textContent = '本机和云端都有存档';
      $('#dm-desc').textContent = '登录账号以云端存档为准。选择云端覆盖会先清空本机存档，再写入账号里的进度；本机进度不会合并上传。';
      addOpt('⬇ 用云端覆盖本机', '清空本机进度，以账号里的存档为准（推荐）', 'cloud', true);
      addOpt('⬆ 用本机覆盖云端', '丢弃账号里的进度，以本机为准', 'local', false);
      addOpt('⏭ 暂不同步', '两边都不改动，稍后可在账号中心手动选择', 'none', false);
    }
    mask.classList.add('show');
  });
}

export async function pushSave(silent = false) {
  if (!isLogged() || state.syncPaused) return;
  try {
    const r = await api('POST', '/api/save', { data: collectSave() });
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

// 「⬇ 从云端恢复」严格为覆盖语义：applySave 先清空所有非管理键，再写入云端存档，绝不合并
export async function pullSave(silent = false) {
  if (!isLogged()) return;
  try {
    const r = await api('GET', '/api/save');
    if (r.ok) {
      applySave(r.data);
      store.setLocal(STORAGE_KEYS.LAST_SYNC, String(Date.now()));
      renderSaveList();
      emit('save:restored');
      if (!silent) toast('已清空本地存档并用云端覆盖 ✓', 'success');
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
  let decision = 'both-empty';
  if (localCount > 0 && cloudCount > 0) decision = await askSaveDecision(localCount, cloudCount);
  else if (localCount > 0 && cloudCount === 0) decision = await askSaveDecision(localCount, cloudCount);
  else if (localCount === 0 && cloudCount > 0) decision = 'cloud';
  return decision;
}

async function resolveDecision(decision, localData, cloudData, username) {
  store.removeSession(SESSION_KEYS.DECISION_PENDING);
  setSyncPaused(false);
  if (decision === 'none') {
    renderSaveList();
    toast(`已登录：${username}（未同步，可在账号中心手动上传）`);
    return;
  }
  if (decision === 'upload' || decision === 'local') applySave(localData);
  else if (decision === 'merge') applySave(mergeSaves(cloudData, localData));
  else if (decision === 'cloud') applySave(cloudData);
  // 云端覆盖本机后不再回传，避免把刚恢复的本地数据重新写回云端
  if (decision !== 'cloud') await pushSave(true);
  // startSync(); // 定时自动上传已停用
  renderSaveList();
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
  on('game:exit', () => { pushSave(true); });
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
