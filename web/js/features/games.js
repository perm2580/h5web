// 游戏大厅：清单加载、分类筛选、搜索、卡片渲染、iframe 启动与游戏显示管理
import { api } from '../core/api.js';
import { state, isLogged } from '../core/state.js';
import { navigate } from '../core/router.js';
import { $, $$, el } from '../core/dom.js';
import { emit, on } from '../core/events.js';
import { toast } from '../ui/toast.js';

function previewBg(preview) {
  const gradient = 'linear-gradient(135deg, rgba(0,224,255,.12), rgba(255,0,170,.12))';
  return preview && String(preview).trim()
    ? `url('${preview}?v=${Date.now()}'), ${gradient}`
    : gradient;
}

function visibleGames() {
  const hs = new Set(state.hidden.map(String));
  return state.games.filter(g => !hs.has(String(g.id)));
}

function showSkeleton(count = 6) {
  const grid = $('#game-grid');
  if (!grid) return;
  grid.classList.add('skeleton');
  grid.setAttribute('aria-busy', 'true');
  grid.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const card = el('div', { class: 'card' });
    card.appendChild(el('div', { class: 'card-preview' }));
    const info = el('div', { class: 'card-info' });
    const left = el('div', {}, [el('div', { class: 'name', text: ' ' }), el('div', { class: 'hint', text: ' ' })]);
    info.appendChild(left);
    info.appendChild(el('a', { class: 'play-btn', href: '#', text: '加载中' }));
    card.appendChild(info);
    frag.appendChild(card);
  }
  grid.appendChild(frag);
}

export function renderCards(filter) {
  const grid = $('#game-grid');
  if (!grid) return;
  const cat = filter === undefined ? state.category : filter;
  const kw = (state.search || '').trim().toLowerCase();
  grid.classList.remove('skeleton');
  grid.setAttribute('aria-busy', 'true');
  grid.innerHTML = '';

  const list = visibleGames().filter(g => {
    if (cat !== '全部' && g.category !== cat) return false;
    if (kw && !((g.name || '').toLowerCase().includes(kw) || (g.hint || '').toLowerCase().includes(kw))) return false;
    return true;
  });

  if (!list.length) {
    grid.appendChild(el('div', { class: 'empty-hint', text: '暂无符合条件的游戏' }));
    grid.setAttribute('aria-busy', 'false');
    return;
  }

  const frag = document.createDocumentFragment();
  list.forEach(g => {
    const card = el('div', { class: 'card', dataset: { category: g.category || '' } });
    const preview = el('div', { class: 'card-preview' });
    preview.style.backgroundImage = previewBg(g.preview);
    preview.style.backgroundSize = 'cover, cover';
    preview.style.backgroundPosition = 'center, center';
    preview.style.backgroundRepeat = 'no-repeat';
    if (g.sort === 999) preview.appendChild(el('div', { class: 'hot-tag', text: 'hot' }));
    else if (g.sort === 998) preview.appendChild(el('div', { class: 'new-tag', text: 'new' }));

    const info = el('div', { class: 'card-info' });
    const left = el('div', {}, [
      el('div', { class: 'name', text: g.name || '未命名' }),
      el('div', { class: 'hint', text: g.hint || '' }),
    ]);
    const btn = el('a', { class: 'play-btn', href: '#', text: '进入游戏', dataset: {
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

export function buildCategories() {
  const bar = $('#category-bar');
  if (!bar) return;
  const cats = Array.from(new Set(visibleGames().map(g => g.category).filter(Boolean))).sort();
  if (state.category !== '全部' && !cats.includes(state.category)) state.category = '全部';
  bar.innerHTML = '';
  ['全部', ...cats].forEach(cat => {
    const btn = el('button', {
      type: 'button', class: 'cat-btn' + (state.category === cat ? ' active' : ''),
      text: cat, dataset: { cat },
    });
    btn.addEventListener('click', () => {
      state.category = cat;
      $$('.cat-btn', bar).forEach(b => b.classList.toggle('active', b.dataset.cat === cat));
      renderCards();
    });
    bar.appendChild(btn);
  });
}

export async function loadGames() {
  showSkeleton(6);
  try {
    const r = await api('GET', '/api/games');
    state.games = Array.isArray(r.games) ? r.games : [];
    if (isLogged()) {
      const hr = await api('GET', '/api/hidden');
      state.hidden = hr.ok && Array.isArray(hr.hidden) ? hr.hidden.map(String) : [];
    } else {
      state.hidden = [];
    }
    const games = visibleGames().sort((a, b) => {
      const diff = (b.sort || 0) - (a.sort || 0);
      if (diff !== 0) return diff;
      return parseInt(a.id, 10) - parseInt(b.id, 10);
    });
    state.visibleGames = games;
    const subtitle = $('#site-subtitle');
    if (subtitle) subtitle.textContent = `当前共计${games.length}款游戏，点击进入即可开始冒险`;
    buildCategories();
    renderCards();
  } catch (err) {
    console.warn('加载游戏列表失败', err);
    renderCards();
  }
}

function unlockOrientation() {
  if (screen.orientation && screen.orientation.unlock) {
    const p = screen.orientation.unlock();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } else if (screen.unlockOrientation) {
    screen.unlockOrientation();
  }
}

// 目录页点击进入游戏时同步请求一次浏览器全屏（必须在用户手势调用栈内触发）；
// 不支持或被拒绝时静默降级，仍由 body.game-active 保证 iframe 铺满
function enterFullscreenOnce() {
  document.body.classList.add('is-fullscreen');
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    const root = document.documentElement;
    const req = root.requestFullscreen || root.webkitRequestFullscreen;
    if (req) {
      const p = req.call(root);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  } catch (e) {}
}

export function openGame(game) {
  const path = String(game.path || '');
  if (!path.startsWith('/game/') || path.includes('://')) {
    toast('游戏路径无效', 'error');
    return;
  }
  enterFullscreenOnce();
  emit('history:push', {
    name: game.name || '', path, category: game.category || '',
    preview: game.preview || '', hint: game.hint || '', orientation: game.orientation || 0,
  });
  document.body.classList.add('game-active');

  let frame = $('#game-frame');
  if (!frame && $('#game-container')) {
    frame = document.createElement('iframe');
    frame.id = 'game-frame';
    frame.title = '游戏';
    frame.setAttribute('frameborder', '0');
    $('#game-container').appendChild(frame);
  }
  if (frame) {
    // 切换游戏前同步释放旧 iframe 的预解码音频缓存，再替换 src（postMessage 仅兜底）
    try {
      const w = frame.contentWindow;
      if (w && w.__LC_RELEASE_ALL_AUDIO__) w.__LC_RELEASE_ALL_AUDIO__();
      else if (w && frame.src) w.postMessage({ type: 'portal:release-audio' }, location.origin);
    } catch (e) {}
    const landscape = String(game.orientation || '0') === '1';
    // 游戏态由 body.game-active 控制全屏铺满；不再用 420px / 减底栏高度限制 iframe
    frame.style.maxWidth = '100%';
    frame.style.width = '100%';
    frame.style.height = '100dvh';
    if (landscape) {
      if (screen.orientation && screen.orientation.lock) {
        const p = screen.orientation.lock('landscape');
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } else if (screen.lockOrientation) screen.lockOrientation('landscape');
    } else {
      unlockOrientation();
    }
    frame.src = `${path}${path.includes('?') ? '&' : '?'}mobile=1&v=${Date.now()}`;
  }
  navigate('game');
  emit('save:changed');
}

export async function renderGameMgr(filter = '') {
  const list = $('#gm-list');
  if (!list) return;
  if (!state.games.length) await loadGames();
  if (isLogged()) {
    const hr = await api('GET', '/api/hidden');
    if (hr.ok && Array.isArray(hr.hidden)) state.hidden = hr.hidden.map(String);
  } else {
    state.hidden = [];
  }
  const hidden = new Set(state.hidden);
  const kw = (filter || '').trim().toLowerCase();
  list.innerHTML = '';
  state.games.forEach(g => {
    if (kw && !((g.name || '').toLowerCase().includes(kw) || String(g.id).includes(kw))) return;
    const row = el('div', { class: 'game-mgr-row' });
    const nm = el('div', { class: 'gm-name' });
    nm.innerHTML = `<span class="gm-id">${String(g.id || '').replace(/[<>&"]/g, '')}</span>${(g.name || '未命名').replace(/[<>&"]/g, '')}`;
    const sw = el('label', { class: 'gm-switch' });
    const cb = el('input', { type: 'checkbox', dataset: { gid: g.id } });
    cb.checked = !hidden.has(String(g.id));
    sw.appendChild(cb);
    sw.appendChild(el('span', { class: 'gm-slider' }));
    row.appendChild(nm);
    row.appendChild(sw);
    list.appendChild(row);
  });
}

export function initGames() {
  $('#home-search').addEventListener('input', e => {
    state.search = e.target.value || '';
    renderCards();
  });
  $('#game-grid').addEventListener('click', e => {
    const btn = e.target.closest('.play-btn[data-game]');
    if (!btn) return;
    e.preventDefault();
    const d = btn.dataset;
    openGame({
      path: d.game, name: d.name, category: d.category,
      preview: d.preview, hint: d.hint, orientation: d.orientation,
    });
  });
  $('#nav-refresh').addEventListener('click', () => {
    const frame = $('#game-frame');
    if (!frame || !frame.src) return;
    const base = frame.src.split('?')[0];
    frame.src = `${base}?mobile=1&v=${Date.now()}`;
    navigate('game');
  });

  // 账号中心：游戏显示管理
  $('#gm-search').addEventListener('input', e => renderGameMgr(e.target.value));
  $('#gm-all-on').addEventListener('click', () => {
    $$('#gm-list input[type=checkbox]').forEach(c => { c.checked = true; });
  });
  $('#gm-all-off').addEventListener('click', () => {
    $$('#gm-list input[type=checkbox]').forEach(c => { c.checked = false; });
  });
  $('#gm-save').addEventListener('click', async () => {
    if (!isLogged()) { toast('请先登录', 'error'); return; }
    const hidden = $$('#gm-list input[type=checkbox]').filter(c => !c.checked).map(c => c.dataset.gid);
    const r = await api('POST', '/api/hidden', { hidden });
    if (r.ok) {
      state.hidden = hidden;
      toast(`已保存，隐藏 ${hidden.length} 款`, 'success');
      await loadGames();
    } else {
      toast('保存失败', 'error');
    }
  });

  on('game:open', openGame);
  on('games:reload', () => loadGames()); // 管理员修改分类/归属后刷新首页
  on('center:open', () => renderGameMgr());
  on('center:section', ({ sec }) => { if (sec === 'game') renderGameMgr(); });
  on('auth:logout', () => { state.hidden = []; loadGames(); });
  loadGames();
}
