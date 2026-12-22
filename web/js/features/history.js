// 最近游玩记录：读写 played_history、渲染、跳转与清空
import { STORAGE_KEYS } from '../core/constants.js';
import * as store from '../core/store.js';
import { $, el } from '../core/dom.js';
import { on, emit } from '../core/events.js';

export function get() {
  try {
    const raw = store.getLocal(STORAGE_KEYS.PLAYED_HISTORY);
    return raw ? JSON.parse(raw) : [];
  } catch (err) {
    return [];
  }
}

export function save(list) {
  store.setLocal(STORAGE_KEYS.PLAYED_HISTORY, JSON.stringify(list));
}

export function clear() {
  store.removeLocal(STORAGE_KEYS.PLAYED_HISTORY);
}

export function push(item) {
  const list = get();
  const rec = {
    name: item.name || '', path: item.path || '', category: item.category || '',
    preview: item.preview || '', hint: item.hint || '', orientation: item.orientation || 0,
    time: Date.now(),
  };
  const i = list.findIndex(x => x.path === rec.path);
  if (i >= 0) list[i] = rec;
  else list.unshift(rec);
  save(list.slice(0, 100));
}

export function render() {
  const grid = $('#history-grid');
  if (!grid) return;
  grid.setAttribute('aria-busy', 'true');
  grid.innerHTML = '';
  const list = get().sort((a, b) => (b.time || 0) - (a.time || 0));
  if (!list.length) {
    grid.appendChild(el('div', { class: 'empty-hint', text: '暂无历史记录' }));
    grid.setAttribute('aria-busy', 'false');
    return;
  }
  const frag = document.createDocumentFragment();
  list.forEach(g => {
    const card = el('div', { class: 'card' });
    const preview = el('div', { class: 'card-preview' });
    const gradient = 'linear-gradient(135deg, rgba(0,224,255,.12), rgba(255,0,170,.12))';
    preview.style.backgroundImage = g.preview ? `url('${g.preview}?v=${Date.now()}'), ${gradient}` : gradient;
    preview.style.backgroundSize = 'cover, cover';
    preview.style.backgroundPosition = 'center, center';

    const info = el('div', { class: 'card-info' });
    const left = el('div', {}, [
      el('div', { class: 'name', text: g.name || '未命名' }),
      el('div', { class: 'hint', text: g.hint || '' }),
      el('div', { class: 'tag', text: '最近: ' + new Date(g.time || Date.now()).toLocaleString() }),
    ]);
    const btn = el('a', { class: 'play-btn', href: '#', text: '继续游戏', dataset: {
      game: g.path || '', name: g.name || '', category: g.category || '',
      preview: g.preview || '', hint: g.hint || '', orientation: String(g.orientation || 0),
    } });
    info.appendChild(left);
    info.appendChild(btn);
    card.appendChild(preview);
    card.appendChild(info);
    frag.appendChild(card);
  });
  grid.appendChild(frag);
  grid.setAttribute('aria-busy', 'false');
}

export function initHistory() {
  $('#history-clear-btn').addEventListener('click', () => {
    if (window.confirm && !window.confirm('确定清除历史记录？')) return;
    clear();
    render();
  });
  $('#history-grid').addEventListener('click', e => {
    const btn = e.target.closest('.play-btn[data-game]');
    if (!btn) return;
    e.preventDefault();
    const d = btn.dataset;
    emit('game:open', {
      path: d.game, name: d.name, category: d.category,
      preview: d.preview, hint: d.hint, orientation: d.orientation,
    });
  });
  on('history:push', push);
  on('route:change', ({ view }) => { if (view === 'history') render(); });
}
