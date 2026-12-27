/*! 连闯100关 · 本地日志采集与设置面板。
    必须在 wx-runtime.js / game.js 之前加载：那时 console、localStorage、document 均为浏览器原生实现。
    默认关闭；勾选「记录日志」后采集全等级（DEBUG/INFO/WARN/ERROR）日志与错误上下文，
    仅保存在本机浏览器，可在设置面板点击下载；取消勾选立即删除；每次进入游戏清理更早的日志。
    内部存储路径：localStorage["lc100g:log:session:<sessionId>"]，开关：localStorage["lc100g:log:enabled"]。 */
(function () {
  'use strict';
  var WIN = window, DOC = document;
  var N = WIN.__LCN__ || {};
  // 引擎启动后会替换 window.localStorage / console 方法，这里只使用启动时保存的原生引用
  var store = N.store || WIN.localStorage;
  var storeProto = N.storeProto || (store && Object.getPrototypeOf(store));
  var getItem = function (k) { try { return storeProto ? storeProto.getItem.call(store, k) : store.getItem(k); } catch (e) { return null; } };
  var setItem = function (k, v) { try { if (storeProto) storeProto.setItem.call(store, k, v); else store.setItem(k, v); } catch (e) {} };
  var removeItem = function (k) { try { if (storeProto) storeProto.removeItem.call(store, k); else store.removeItem(k); } catch (e) {} };

  var KEY_ENABLED = 'lc100g:log:enabled';
  var KEY_PREFIX = 'lc100g:log:session:';
  var MAX_LINES = 2500;
  var MAX_BYTES = 900 * 1024;
  var LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
  var sessionId = '';
  var enabled = getItem(KEY_ENABLED) === '1';
  var lines = [];
  var bytes = 0;
  var pendingFlush = false;
  var opened = false;

  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function stamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' +
      (d.getMilliseconds() < 100 ? '0' : '') + pad(d.getMilliseconds() % 100);
  }
  function fileStamp() {
    var d = new Date();
    return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
      pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }
  function newSessionId() {
    var r = Math.random().toString(36).slice(2, 8);
    return fileStamp() + '-' + r;
  }
  function sessionKey() { return KEY_PREFIX + sessionId; }

  // 进入游戏时删除更早的日志，只保留本次会话（保留用户的开关偏好）
  function resetSession() {
    try {
      var keys = [];
      for (var i = 0; i < store.length; i++) {
        var k = storeProto ? storeProto.key.call(store, i) : store.key(i);
        if (k && k.indexOf(KEY_PREFIX) === 0) keys.push(k);
      }
      keys.forEach(removeItem);
    } catch (e) {}
    sessionId = newSessionId();
    lines = [];
    bytes = 0;
    pendingFlush = false;
    WIN.__LC_LOG_SESSION__ = sessionId;
    WIN.__LC_LOG_PATH__ = sessionKey();
  }
  resetSession();

  function context() {
    try {
      var cc = WIN.cc || (WIN.GameGlobal && WIN.GameGlobal.cc);
      var sc = cc && cc.director && cc.director.getScene && cc.director.getScene();
      var U = WIN.rd && WIN.rd.UI;
      var ld = U && U.getDialogByName ? U.getDialogByName('loading:prefabs/loadingUI') : null;
      var loading = !!(ld && ld.parent && ld.activeInHierarchy);
      var dialogs = U && U._dialogDict ? Array.from(U._dialogDict.keys()) : [];
      var home = false, gameUI = false;
      function walk(n, d) {
        if (!n || d > 10) return;
        if (n.name === 'homeUI' && n.activeInHierarchy) home = true;
        if (n.name === 'gameUI' && n.activeInHierarchy) gameUI = true;
        var ch = n.children;
        if (ch) for (var j = 0; j < ch.length; j++) walk(ch[j], d + 1);
      }
      if (sc) walk(sc, 0);
      var lv = '?';
      try { if (WIN.gg && WIN.gg.Value) lv = WIN.gg.Value.getCount(54); } catch (e) {}
      return { scene: sc ? sc.name : '-', homeUI: home, gameUI: gameUI, loadingUI: loading,
        dialogs: dialogs, lv: lv };
    } catch (e) { return {}; }
  }

  function flush() {
    pendingFlush = false;
    if (!enabled) return;
    setItem(sessionKey(), lines.join('\n'));
  }
  function scheduleFlush(immediate) {
    if (!enabled) return;
    if (immediate) { flush(); return; }
    if (pendingFlush) return;
    pendingFlush = true;
    setTimeout(flush, 250);
  }
  function normalizeLevel(lv) {
    var s = String(lv || 'INFO').toUpperCase();
    return LEVELS.indexOf(s) >= 0 ? s : 'INFO';
  }
  function stringify(v, depth) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (v instanceof Error) return (v.name || 'Error') + ': ' + (v.message || '') + (v.stack ? '\n' + v.stack : '');
    if (depth > 2) return '[Object]';
    try {
      if (Array.isArray(v)) return '[' + v.slice(0, 12).map(function (x) { return stringify(x, depth + 1); }).join(', ') + ']';
      var keys = Object.keys(v).slice(0, 12), out = [];
      for (var i = 0; i < keys.length; i++) out.push(keys[i] + '=' + stringify(v[keys[i]], depth + 1));
      return '{' + out.join(', ') + '}';
    } catch (e) { return '[Unserializable]'; }
  }
  function append(level, tag, detail, ctx) {
    if (!enabled) return;
    var text = stamp() + ' [' + level + '] [' + tag + '] ' + detail;
    if (ctx) text += '\n    CTX ' + JSON.stringify(ctx);
    var size = text.length + 1;
    if (bytes + size > MAX_BYTES || lines.length >= MAX_LINES) {
      var cut = Math.max(1, Math.floor(lines.length / 4));
      lines.splice(0, cut);
      bytes = lines.reduce(function (a, s) { return a + s.length + 1; }, 0);
      lines.unshift(stamp() + ' [WARN] [logger] 日志过长，已裁剪最早 ' + cut + ' 行');
    }
    lines.push(text);
    bytes += size;
    scheduleFlush(level === 'ERROR' || level === 'WARN');
  }

  // 记录全部等级日志（console.debug/info/log/warn/error）
  var nativeConsole = {};
  ['debug', 'info', 'log', 'warn', 'error'].forEach(function (m) {
    var orig = WIN.console && WIN.console[m];
    nativeConsole[m] = orig;
    if (typeof orig !== 'function') return;
    WIN.console[m] = function () {
      var args = Array.prototype.slice.call(arguments);
      var level = m === 'log' || m === 'debug' ? 'DEBUG' : (m === 'info' ? 'INFO' : (m === 'warn' ? 'WARN' : 'ERROR'));
      try {
        if (enabled) append(level, 'console.' + m, args.map(function (a) { return stringify(a, 0); }).join(' '),
          level === 'ERROR' ? context() : null);
      } catch (e) {}
      return orig.apply(WIN.console, args);
    };
  });

  function onError(e) {
    if (!enabled) return;
    var msg = (e && (e.message || (e.error && e.error.message))) || '未知错误';
    var file = (e && e.filename) || '';
    var line = (e && e.lineno) || 0;
    var col = (e && e.colno) || 0;
    var target = e && e.target;
    var src = target && (target.src || target.href || target.currentSrc);
    var stack = (e && e.error && e.error.stack) || '';
    append('ERROR', 'window.onerror',
      'msg=' + msg + (file ? ' file=' + file + ':' + line + ':' + col : '') +
      (src ? ' resource=' + src : '') + (stack ? '\n' + stack : ''), context());
    scheduleFlush(true);
  }
  function onReject(e) {
    if (!enabled) return;
    var r = e && e.reason;
    append('ERROR', 'unhandledrejection', stringify(r, 0), context());
    scheduleFlush(true);
  }
  WIN.addEventListener('error', onError, true);
  WIN.addEventListener('unhandledrejection', onReject, true);

  // 供运行时补丁与业务链路调用：__LC_LOG__(level, tag, detail, withContext)
  WIN.__LC_LOG__ = function (level, tag, detail, withContext) {
    append(normalizeLevel(level), String(tag || 'app'), stringify(detail, 1), withContext ? context() : null);
  };
  WIN.__LC_LOG_ENABLED__ = function () { return enabled; };
  WIN.__LC_LOG_SESSION_ID__ = function () { return sessionId; };
  WIN.__LC_LOG_PATH__ = sessionKey();
  WIN.__LC_LOG_TEXT__ = function () {
    var head = 'lc100g 日志 | 会话=' + sessionId + ' | 路径=' + sessionKey() +
      ' | 等级=全部(DEBUG/INFO/WARN/ERROR) | 行数=' + lines.length + '\n' + '='.repeat(60) + '\n';
    return head + lines.join('\n') + '\n';
  };
  WIN.__LC_LOG_CLEAR__ = function () {
    lines = []; bytes = 0; pendingFlush = false;
    try {
      var keys = [];
      for (var i = 0; i < store.length; i++) {
        var k = storeProto ? storeProto.key.call(store, i) : store.key(i);
        if (k && k.indexOf(KEY_PREFIX) === 0) keys.push(k);
      }
      keys.forEach(removeItem);
    } catch (e) {}
  };

  function setEnabled(next) {
    enabled = !!next;
    setItem(KEY_ENABLED, enabled ? '1' : '0');
    if (!enabled) {
      // 去掉勾选：立即删除全部日志，仅保留开关偏好
      WIN.__LC_LOG_CLEAR__();
    } else {
      append('INFO', 'logger', '日志采集已开启，等级=全部，内部路径=' + sessionKey(), context());
      scheduleFlush(true);
    }
    syncUI();
  }

  // 原生 DOM 设置面板：游戏内主页左上角齿轮 setBtn 会打开它
  function el(id) { return (N.getById ? N.getById(id) : DOC.getElementById(id)); }
  function on(node, ev, fn) { (N.on ? N.on.call(node, ev, fn) : node.addEventListener(ev, fn)); }
  function syncUI() {
    var cb = el('lc-log-toggle'), btn = el('lc-log-download'), hint = el('lc-log-hint');
    if (cb) cb.checked = enabled;
    if (btn) btn.disabled = !enabled || !lines.length;
    if (hint) hint.textContent = enabled
      ? '正在记录全部等级日志 · 本次 ' + lines.length + ' 行 · 路径 ' + sessionKey()
      : '日志未开启 · 勾选后开始记录，取消勾选自动删除';
  }
  function download() {
    if (!enabled || !lines.length) return;
    try {
      var text = WIN.__LC_LOG_TEXT__();
      var BlobCtor = N.Blob || WIN.Blob;
      var createUrl = N.createObjectURL || WIN.URL.createObjectURL.bind(WIN.URL);
      var revokeUrl = N.revokeObjectURL || WIN.URL.revokeObjectURL.bind(WIN.URL);
      var blob = new BlobCtor([text], { type: 'text/plain;charset=utf-8' });
      var url = createUrl(blob);
      var a = N.create('a');
      a.href = url;
      a.download = 'lc100g-log-' + sessionId + '.txt';
      a.style.display = 'none';
      (N.appendToDe ? N.appendToDe(a) : DOC.documentElement.appendChild(a));
      a.click();
      setTimeout(function () { try { revokeUrl(url); } catch (e) {} try { a.remove(); } catch (e) {} }, 1000);
      append('INFO', 'logger', '已下载日志：' + a.download + '（' + lines.length + ' 行）');
      scheduleFlush(true);
    } catch (e) {
      append('ERROR', 'logger.download', stringify(e, 0));
      scheduleFlush(true);
    }
  }
  function openSettings() {
    var panel = el('lc-settings-panel');
    if (!panel) return;
    panel.style.display = 'flex';
    opened = true;
    syncUI();
  }
  function closeSettings() {
    var panel = el('lc-settings-panel');
    if (panel) panel.style.display = 'none';
    opened = false;
  }
  WIN.__LC_OPEN_SETTINGS__ = openSettings;
  WIN.__LC_CLOSE_SETTINGS__ = closeSettings;

  function bind() {
    var cb = el('lc-log-toggle'), btn = el('lc-log-download'), close = el('lc-settings-close'), panel = el('lc-settings-panel');
    if (!cb || !btn || !panel) return false;
    on(cb, 'change', function () { setEnabled(cb.checked); });
    on(btn, 'click', download);
    on(close, 'click', closeSettings);
    on(panel, 'click', function (e) { if (e && e.target === panel) closeSettings(); });
    syncUI();
    return true;
  }
  setInterval(function () {
    if (opened) syncUI();
    if (!bind()) return;
  }, 300);
  bind();
  append('INFO', 'logger', '会话启动，内部路径=' + sessionKey() + '，开关=' + (enabled ? '开' : '关'));
})();
