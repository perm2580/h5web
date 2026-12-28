// 账号中心：服务器用户目录 log/ 内的游戏日志列表与下载
import { api } from '../core/api.js';
import { state, isLogged } from '../core/state.js';
import { $, el } from '../core/dom.js';
import { on } from '../core/events.js';
import { toast } from '../ui/toast.js';

function fmtSize(n) {
  const v = Number(n) || 0;
  return v >= 1024 * 1024 ? (v / 1024 / 1024).toFixed(1) + ' MB'
    : v >= 1024 ? (v / 1024).toFixed(1) + ' KB' : v + ' B';
}

async function downloadLog(name) {
  try {
    const resp = await fetch('/api/log/download?name=' + encodeURIComponent(name), {
      headers: { 'X-Token': state.token }
    });
    if (!resp.ok) { toast('下载失败：' + resp.status, 'error'); return; }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  } catch (err) {
    toast('下载失败：网络错误', 'error');
  }
}

export async function renderLogs() {
  const box = $('#log-list');
  if (!box) return;
  if (!isLogged()) {
    box.innerHTML = '<div class="mod-empty">请先登录</div>';
    return;
  }
  const r = await api('GET', '/api/logs');
  if (!r.ok) {
    box.innerHTML = '<div class="mod-empty">加载日志列表失败</div>';
    return;
  }
  const logs = Array.isArray(r.logs) ? r.logs : [];
  box.innerHTML = '';
  if (!logs.length) {
    box.appendChild(el('div', { class: 'mod-empty', text: '暂无服务器日志。在游戏设置中开启「记录日志」后自动生成。' }));
    return;
  }
  logs.forEach(item => {
    const name = el('div', {
      class: 'log-name',
      text: `📄 ${item.name}  (${fmtSize(item.size)} · ${new Date(item.mtime * 1000).toLocaleString('zh-CN')})`,
      title: item.name,
    });
    const btn = el('button', { type: 'button', text: '下载' });
    btn.addEventListener('click', () => downloadLog(item.name));
    const del = el('button', { type: 'button', class: 'log-del', text: '删除' });
    del.style.borderColor = 'rgba(255,138,160,.5)';
    del.style.background = 'rgba(255,138,160,.12)';
    del.style.color = '#ffd0da';
    del.addEventListener('click', async () => {
      if (window.confirm && !window.confirm('确定删除日志 ' + item.name + '？')) return;
      const r = await api('POST', '/api/log/delete', { name: item.name });
      if (r.ok) {
        toast('已删除 ' + item.name, 'success');
        await renderLogs();
      } else {
        toast('删除失败：' + (r.error || '未知错误'), 'error');
      }
    });
    box.appendChild(el('div', { class: 'bk-row' }, [name, btn, del]));
  });
}

export function initLogs() {
  const btn = $('#log-refresh');
  if (btn) btn.addEventListener('click', renderLogs);
  on('center:open', () => {
    if ($('#sec-logs') && $('#sec-logs').classList.contains('active')) renderLogs();
  });
  on('center:section', ({ sec }) => { if (sec === 'logs') renderLogs(); });
}
