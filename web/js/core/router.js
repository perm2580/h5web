// 视图路由：navigate、hash 同步、底栏高亮与 iframe 卸载
import { state } from './state.js';
import { $, $$ } from './dom.js';
import { emit } from './events.js';

const VIEWS = new Set(['home', 'history', 'game']); // 'chat' 已停用

export function unloadGame() {
  // 销毁 iframe 节点而非置空 src，避免同源 iframe 导航污染浏览器返回历史
  const frame = $('#game-frame');
  if (frame) {
    // 退出游戏回到目录页前同步释放 iframe 内预解码音频缓存（postMessage 仅兜底）
    try {
      const w = frame.contentWindow;
      if (w && w.__LC_RELEASE_ALL_AUDIO__) w.__LC_RELEASE_ALL_AUDIO__();
      else if (w) w.postMessage({ type: 'portal:release-audio' }, location.origin);
      // 退出游戏/回到目录页时立即补传最后一段日志缓冲（独立上传流程）
      if (w && w.__LC_FLUSH_LOG__) w.__LC_FLUSH_LOG__();
      else if (w) w.postMessage({ type: 'portal:flush-log' }, location.origin);
    } catch (e) {}
    frame.remove();
  }
  document.body.classList.remove('game-active');
  document.body.classList.remove('is-fullscreen');
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      const ex = document.exitFullscreen || document.webkitExitFullscreen;
      if (ex) {
        const p = ex.call(document);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    }
  } catch (e) {}
  if (screen.orientation && screen.orientation.unlock) {
    const p = screen.orientation.unlock();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } else if (screen.unlockOrientation) {
    screen.unlockOrientation();
  }
  updateNavLabels();
  // 通知存档模块：退出游戏/回到目录页时自动上传一次（未登录则仅保留本地）
  emit('game:exit');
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
    // 压入历史，使浏览器/手机返回键从游戏页回到首页
    history.pushState(null, '', `#${view}`);
  }
  updateNavLabels();
  emit('route:change', { view, prev });
}

export function initRouter() {
  const onLocationChange = () => {
    const target = location.hash.replace(/^#/, '');
    if (!VIEWS.has(target)) {
      navigate('home', { skipHash: true });
      history.replaceState(null, '', '#home');
    } else if (target !== state.view) {
      navigate(target, { skipHash: true });
    }
  };
  window.addEventListener('popstate', onLocationChange);
  window.addEventListener('hashchange', onLocationChange);

  // 游戏页内「返回首页」按钮：同源消息通知门户退出游戏并回首页
  window.addEventListener('message', e => {
    if (e.origin !== location.origin) return;
    if (e.data && e.data.type === 'portal:home') navigate('home');
  });

  const initial = location.hash.replace(/^#/, '');
  const view = VIEWS.has(initial) ? initial : 'home';
  navigate(view, { skipHash: true });
  if (initial !== view) history.replaceState(null, '', `#${view}`);
}
