// 视图路由：navigate、hash 同步、底栏高亮与 iframe 卸载
import { state } from './state.js';
import { $, $$ } from './dom.js';
import { emit } from './events.js';

const VIEWS = new Set(['home', 'history', 'game']); // 'chat' 已停用

export function unloadGame() {
  const frame = $('#game-frame');
  if (frame) frame.src = '';
  document.body.classList.remove('game-active');
  if (screen.orientation && screen.orientation.unlock) {
    const p = screen.orientation.unlock();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } else if (screen.unlockOrientation) {
    screen.unlockOrientation();
  }
  updateNavLabels();
}

export function updateNavLabels() {
  const navHome = $('.nav-item[data-view="home"]');
  if (!navHome) return;
  if (state.view === 'game') navHome.textContent = '退出游戏';
  else if (document.body.classList.contains('game-active')) navHome.textContent = '返回游戏';
  else navHome.textContent = '首页';
}

export function navigate(view, opts = {}) {
  if (!VIEWS.has(view)) view = 'home';
  const prev = state.view;
  state.view = view;

  $$('.view').forEach(section => section.classList.toggle('active', section.id === `${view}-view`));
  $$('.bottom-nav .nav-item[data-view]').forEach(item => {
    item.classList.toggle('active', item.dataset.view === view);
  });

  $$('.bottom-nav .nav-item[data-view]').forEach(item => {
    if (item.dataset.view === 'history') {
      item.style.display = view === 'game' ? 'none' : '';
    }
  });

  if (view !== 'game' && prev === 'game' && opts.unloadIframe !== false) {
    unloadGame();
  }
  if (opts.unloadIframe === true) unloadGame();

  if (!opts.skipHash && location.hash !== `#${view}`) {
    history.replaceState(null, '', `#${view}`);
  }
  updateNavLabels();
  emit('route:change', { view, prev });
}

export function initRouter() {
  window.addEventListener('hashchange', () => {
    const target = location.hash.replace(/^#/, '');
    if (!VIEWS.has(target)) {
      navigate('home', { skipHash: true });
      history.replaceState(null, '', '#home');
    } else if (target !== state.view) {
      navigate(target, { skipHash: true });
    }
  });
  const initial = location.hash.replace(/^#/, '');
  const view = VIEWS.has(initial) ? initial : 'home';
  navigate(view, { skipHash: true });
  if (initial !== view) history.replaceState(null, '', `#${view}`);
}
