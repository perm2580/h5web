// 装配入口：core → ui → features → router → 同步与全局事件
import { $, $$ } from './core/dom.js';
import { on, emit } from './core/events.js';
import { navigate, updateNavLabels, initRouter } from './core/router.js';
import { initModals } from './ui/modal.js';
import { toast } from './ui/toast.js';
import { initAuth } from './features/auth.js';
import { initSave } from './features/save.js';
import { initGames, loadGames } from './features/games.js';
import { initHistory } from './features/history.js';
// import { initChat } from './features/chat.js'; // 聊天室模块已停用
import { initBackup } from './features/backup.js';
import { initLogs } from './features/logs.js';
import { initCategories } from './features/categories.js';

function initAmbient() {
  const root = document.documentElement;
  window.addEventListener('mousemove', e => {
    const x = e.clientX / window.innerWidth;
    const y = e.clientY / window.innerHeight;
    root.style.setProperty('--neon-1', `hsl(${200 + x * 40}, 100%, 60%)`);
    root.style.setProperty('--neon-2', `hsl(${320 - y * 40}, 100%, 60%)`);
  });

  const setVvh = () => {
    root.style.setProperty('--vvh', (window.visualViewport ? window.visualViewport.height : window.innerHeight) + 'px');
  };
  setVvh();
  window.addEventListener('resize', setVvh);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', setVvh);

  const toggleFullscreen = () => {
    try {
      if (!document.fullscreenElement) {
        (root.requestFullscreen || root.webkitRequestFullscreen || function () {}).call(root);
      } else {
        (document.exitFullscreen || document.webkitExitFullscreen || function () {}).call(document);
      }
    } catch (err) {
      toast('当前浏览器不支持全屏', 'error');
    }
  };
  document.addEventListener('fullscreenchange', () => document.body.classList.toggle('is-fullscreen', !!document.fullscreenElement));
  document.addEventListener('webkitfullscreenchange', () => document.body.classList.toggle('is-fullscreen', !!document.fullscreenElement));
  $('#nav-fullscreen').addEventListener('click', toggleFullscreen);

  // 移动端下拉刷新
  if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
    const pr = $('#pull-refresh');
    const label = pr.querySelector('.pr-label');
    const icon = pr.querySelector('.pr-icon');
    let startY = 0, pulling = false, dist = 0, refreshing = false;
    const threshold = 70, maxPull = 120;
    const atTop = () => (document.scrollingElement ? document.scrollingElement.scrollTop : window.scrollY) <= 0;
    const reset = () => {
      dist = 0; pulling = false; pr.style.height = '0px';
      label.textContent = '下拉刷新'; icon.classList.remove('spin');
    };
    const trigger = () => {
      if (refreshing) return;
      refreshing = true;
      label.textContent = '刷新中…'; icon.classList.add('spin');
      Promise.resolve(loadGames()).finally(() => { refreshing = false; reset(); });
    };
    document.addEventListener('touchstart', e => {
      if (stateView() !== 'home' || !atTop() || refreshing) return;
      startY = e.touches[0].clientY; pulling = true; dist = 0; pr.style.height = '0px';
    }, { passive: true });
    document.addEventListener('touchmove', e => {
      if (!pulling) return;
      const d = e.touches[0].clientY - startY;
      if (d <= 0) { reset(); return; }
      dist = Math.min(maxPull, d * 0.6);
      pr.style.height = dist + 'px';
      label.textContent = dist >= threshold ? '松开刷新' : '下拉刷新';
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    const end = () => {
      if (!pulling) return;
      if (dist >= threshold) { pr.style.height = '60px'; trigger(); } else reset();
    };
    document.addEventListener('touchend', end, { passive: true });
    document.addEventListener('touchcancel', end, { passive: true });
  }
}

function stateView() {
  return $('.view.active')?.id || 'home-view';
}

function initGlobalEvents() {
  $$('.bottom-nav .nav-item[data-view]').forEach(item => {
    item.addEventListener('click', () => navigate(item.dataset.view));
  });
  $$('#center-tabs .acct-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('#center-tabs .acct-tab').forEach(t => t.classList.remove('active'));
      $$('.acct-section').forEach(s => s.classList.remove('active'));
      tab.classList.add('active');
      const sec = $(`#sec-${tab.dataset.sec}`);
      if (sec) sec.classList.add('active');
      emit('center:section', { sec: tab.dataset.sec });
    });
  });
  updateNavLabels();
}

// 账号中心版本号从后端 /api/version 读取，避免一直停留在「--」
async function initVersion() {
  try {
    const resp = await fetch('/api/version', { cache: 'no-store' });
    const d = await resp.json();
    const v = d && d.version;
    if (!v) return;
    const bottom = $('#app-version');
    const header = $('#center-version');
    if (bottom) bottom.textContent = v;
    if (header) header.textContent = `（${v}）`;
  } catch (err) {}
}

function bootstrap() {
  initVersion();
  initModals();
  initGlobalEvents();
  initAuth();
  initSave();
  initGames();
  initHistory();
  // initChat(); // 聊天室模块已停用
  initBackup();
  initLogs();
  initCategories();
  initAmbient();
  initRouter();
}

bootstrap();
