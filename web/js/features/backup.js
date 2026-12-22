// 存档备份与回滚
import { api } from '../core/api.js';
import { isLogged } from '../core/state.js';
import { $, el } from '../core/dom.js';
import { on, emit } from '../core/events.js';
import { toast } from '../ui/toast.js';

export async function listBackups() {
  const r = await api('GET', '/api/backups');
  return r.ok ? (r.backups || []) : [];
}

export async function createBackup() {
  return api('POST', '/api/backup', {});
}

export async function restoreBackup(id) {
  const r = await api('POST', '/api/restore', { id });
  if (r.ok) {
    emit('save:restore');
    toast('已恢复备份 ✓', 'success');
  } else {
    toast('恢复失败：' + (r.error || '未知错误'), 'error');
  }
  return r;
}

export async function renderBackups() {
  const box = $('#bk-list');
  if (!box) return;
  if (!isLogged()) {
    box.innerHTML = '<div class="mod-empty">请先登录</div>';
    return;
  }
  const backups = await listBackups();
  box.innerHTML = '';
  if (!backups.length) {
    box.appendChild(el('div', { class: 'mod-empty', text: '暂无备份。点击上方按钮可随时留底。' }));
    return;
  }
  backups.forEach(b => {
    const t = el('div', { class: 'bk-time', text: `💾 ${new Date(b.ts * 1000).toLocaleString('zh-CN')}  共${backups.length}/5份` });
    const btn = el('button', { type: 'button', text: '恢复' });
    btn.addEventListener('click', async () => {
      if (window.confirm && !window.confirm('确定恢复到此备份？当前存档将被覆盖。')) return;
      await restoreBackup(b.id);
      await renderBackups();
    });
    box.appendChild(el('div', { class: 'bk-row' }, [t, btn]));
  });
}

export function initBackup() {
  $('#bk-now').addEventListener('click', async () => {
    if (!isLogged()) { toast('请先登录', 'error'); return; }
    const r = await createBackup();
    toast(r.ok ? '备份成功 ✓' : '备份失败', r.ok ? 'success' : 'error');
    renderBackups();
  });
  on('center:open', renderBackups);
  on('center:section', ({ sec }) => { if (sec === 'backup') renderBackups(); });
}
