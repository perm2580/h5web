/*! 连闯100关 · 本地日志采集 + 服务器用户目录实时落盘 + 设置面板。
    必须在 wx-runtime.js / game.js 之前加载：那时 console、localStorage、document、fetch 均为浏览器原生实现。
    默认关闭；勾选「记录日志」后采集全等级（DEBUG/INFO/WARN/ERROR）日志与错误上下文，
    已登录时增量写入服务器用户目录 log/<game>-<session>.log（卡住时可从门户账号中心「日志」下载），
    同时保留本机浏览器副本与下载按钮兜底；取消勾选立即删除本地与服务器本会话日志。
    过期清理：每日 12:00（UTC+8，可由服务端 LOG_TZ_OFFSET 覆盖）之后，仅在本游戏加载时检测一次，
    删除该用户 log/ 下修改时间早于昨天 12:00 的本游戏日志；无符合条件文件则跳过。
    内部存储路径：localStorage["lc100g:log:session:<sessionId>"]，开关：localStorage["lc100g:log:enabled"]。 */
(function () {
  'use strict';
  var WIN = window, DOC = document;
  var N = WIN.__LCN__ || {};
  // 引擎启动后会替换 window.localStorage / console / fetch，这里只使用启动时保存的原生引用
  var store = N.store || WIN.localStorage;
  var storeProto = N.storeProto || (store && Object.getPrototypeOf(store));
  var nativeFetch = WIN.fetch && WIN.fetch.bind(WIN);
  var getItem = function (k) { try { return storeProto ? storeProto.getItem.call(store, k) : store.getItem(k); } catch (e) { return null; } };
  var setItem = function (k, v) { try { if (storeProto) storeProto.setItem.call(store, k, v); else store.setItem(k, v); } catch (e) {} };
  var removeItem = function (k) { try { if (storeProto) storeProto.removeItem.call(store, k); else store.removeItem(k); } catch (e) {} };

  var GAME = 'lc100g';
  var KEY_ENABLED = 'lc100g:log:enabled';
  var KEY_PREFIX = 'lc100g:log:session:';
  var MAX_LINES = 2500;
  var MAX_BYTES = 900 * 1024;
  var UPLOAD_CHUNK = 16 * 1024;
  var UPLOAD_INTERVAL = 1000;
  var LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
  var sessionId = '';
  var enabled = getItem(KEY_ENABLED) === '1';
  var lines = [];
  var bytes = 0;
  var pendingFlush = false;
  var opened = false;
  var pendingText = '';
  var serverReady = false;
  var serverPath = '';
  var cleanupDone = false;
  var initPending = false;
  var uploadTimer = null;
  var uploadFail = 0;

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
    // 服务器文件名固定为「程序名+日期+时间」：lc100g-YYYYMMDD-HHMMSS.log，不加随机后缀
    return fileStamp();
  }
  function sessionKey() { return KEY_PREFIX + sessionId; }
  function serverFileName() { return GAME + '-' + sessionId + '.log'; }

  // 同源门户登录令牌：iframe 与门户共享 localStorage，未登录时仅本地保存
  function token() {
    try {
      var p = N.parentWin;
      if (p && p !== WIN && p.document && p.document.defaultView) {
        var t = p.localStorage && p.localStorage.getItem('h5_token');
        if (t) return t;
      }
    } catch (e) {}
    try { return getItem('h5_token') || ''; } catch (e) { return ''; }
  }
  // 服务器请求全部静默失败，绝不写 console（避免与日志采集递归）
  function postLog(body, cb) {
    var tk = token();
    if (!nativeFetch || !tk) return;
    try {
      nativeFetch('/api/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: tk, game: GAME, session: body.session || sessionId,
          action: body.action, text: body.text
        }),
        credentials: 'same-origin',
        keepalive: true
      }).then(function (r) { return r && r.ok ? r.json() : null; }).then(function (r) {
        if (cb) cb(r);
      }).catch(function () {});
    } catch (e) {}
  }

  // 进入游戏时清理本地更早的日志，只保留本次会话（保留用户的开关偏好）
  // 服务器侧历史日志由 12:00 基准规则清理，不在每次进入游戏时删除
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
    pendingText = '';
    serverReady = false;
    serverPath = '';
    cleanupDone = false;
    initPending = false;
    uploadFail = 0;
    WIN.__LC_LOG_SESSION__ = sessionId;
    WIN.__LC_LOG_PATH__ = sessionKey();
    // 过期清理与日志开关独立：只要已登录，本游戏加载时都会检测一次
    if (enabled && token()) initServerSession();
    cleanupExpiredOnce();
  }

  function initServerSession() {
    if (initPending || serverReady) return;
    initPending = true;
    postLog({ action: 'init' }, function (r) {
      initPending = false;
      if (!r || !r.ok) return;
      serverReady = true;
      serverPath = r.path || ('log/' + serverFileName());
      if (r.status === 'TRUNCATED') {
        appendLocal('WARN', 'logger', '服务器日志文件已达到 1MB 上限，停止追加');
      }
      syncUI();
      flushUpload(true);
    });
  }

  // 仅本游戏加载时检测一次服务器过期日志；无符合条件文件由后端跳过
  function cleanupExpiredOnce() {
    if (cleanupDone || !token()) return;
    cleanupDone = true;
    postLog({ action: 'cleanup' }, function (r) {
      if (!r || !r.ok) return;
      if (r.checked) {
        appendLocal('INFO', 'logger.cleanup',
          '服务器过期日志检测完成，删除 ' + (r.removed ? r.removed.length : 0) + ' 个文件，cutoff=' + r.cutoff);
      } else {
        appendLocal('INFO', 'logger.cleanup', '当前时间未到 12:00，跳过服务器过期日志清理');
      }
    });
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

  // 仅写本地缓冲，不触发服务器上报（用于服务器清理结果等元信息，避免递归循环）
  function appendLocal(level, tag, detail, ctx) {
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
    return text;
  }
  function flushUpload(immediate) {
    if (!enabled || !serverReady || !token()) return;
    if (!pendingText) return;
    if (!immediate && pendingText.length < UPLOAD_CHUNK) {
      if (!uploadTimer) uploadTimer = setTimeout(function () { uploadTimer = null; flushUpload(true); }, UPLOAD_INTERVAL);
      return;
    }
    if (uploadTimer) { clearTimeout(uploadTimer); uploadTimer = null; }
    var chunk = pendingText;
    pendingText = '';
    postLog({ action: 'append', text: chunk }, function (r) {
      if (!r || !r.ok) {
        pendingText = chunk + pendingText;
        if (pendingText.length > MAX_BYTES) pendingText = pendingText.slice(-MAX_BYTES);
        if (uploadFail < 3) {
          uploadFail++;
          setTimeout(function () { flushUpload(true); }, 3000);
        }
      } else {
        uploadFail = 0;
      }
    });
  }
  function append(level, tag, detail, ctx) {
    var text = appendLocal(level, tag, detail, ctx);
    if (!text) return;
    pendingText += text + '\n';
    if (!serverReady && enabled && token()) initServerSession();
    flushUpload(level === 'ERROR' || level === 'WARN');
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
    flushUpload(true);
  }
  function onReject(e) {
    if (!enabled) return;
    var r = e && e.reason;
    append('ERROR', 'unhandledrejection', stringify(r, 0), context());
    flushUpload(true);
  }
  WIN.addEventListener('error', onError, true);
  WIN.addEventListener('unhandledrejection', onReject, true);
  // 退出游戏 / 回到目录页 / 关页 / 崩溃时立即补传最后一段日志缓冲
  WIN.addEventListener('pagehide', function () { flushUpload(true); }, true);
  WIN.addEventListener('beforeunload', function () { flushUpload(true); }, true);
  WIN.addEventListener('message', function (e) {
    var origin = WIN.location && WIN.location.origin;
    if (e && (!origin || e.origin === origin) && e.data && e.data.type === 'portal:flush-log') {
      flushUpload(true);
    }
  }, true);
  WIN.__LC_FLUSH_LOG__ = function () { flushUpload(true); };

  // 供运行时补丁与业务链路调用：__LC_LOG__(level, tag, detail, withContext)
  WIN.__LC_LOG__ = function (level, tag, detail, withContext) {
    append(normalizeLevel(level), String(tag || 'app'), stringify(detail, 1), withContext ? context() : null);
  };
  WIN.__LC_LOG_ENABLED__ = function () { return enabled; };
  WIN.__LC_LOG_SESSION_ID__ = function () { return sessionId; };
  WIN.__LC_LOG_PATH__ = serverPath || sessionKey();
  WIN.__LC_LOG_TEXT__ = function () {
    var head = 'lc100g 日志 | 会话=' + sessionId + ' | 服务器路径=' + (serverPath || ('log/' + serverFileName())) +
      ' | 等级=全部(DEBUG/INFO/WARN/ERROR) | 行数=' + lines.length + '\n' + '='.repeat(60) + '\n';
    return head + lines.join('\n') + '\n';
  };
  WIN.__LC_LOG_CLEAR__ = function () {
    lines = []; bytes = 0; pendingFlush = false; pendingText = '';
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
      // 去掉勾选：立即删除本地与服务器本会话日志，仅保留开关偏好
      var sid = sessionId;
      WIN.__LC_LOG_CLEAR__();
      serverReady = false;
      serverPath = '';
      if (uploadTimer) { clearTimeout(uploadTimer); uploadTimer = null; }
      postLog({ action: 'delete', session: sid });
    } else {
      append('INFO', 'logger', '日志采集已开启，等级=全部，服务器路径=' + (serverPath || ('log/' + serverFileName())), context());
      if (token()) cleanupExpiredOnce();
      flushUpload(true);
    }
    syncUI();
  }

  // 原生 DOM 设置面板：游戏内主页左上角齿轮 setBtn 会打开它
  function el(id) { return (N.getById ? N.getById(id) : DOC.getElementById(id)); }
  function on(node, ev, fn) { (N.on ? N.on.call(node, ev, fn) : node.addEventListener(ev, fn)); }
  function syncUI() {
    var cb = el('lc-log-toggle'), btn = el('lc-log-download'), hint = el('lc-log-hint');
    var panel = el('lc-settings-panel'), note = panel && panel.querySelector && panel.querySelector('.lc-note');
    if (note) note.textContent = '已登录时实时写入服务器用户目录 log/，游戏卡住也可从账号中心「日志」下载；未登录仅本机保存。取消勾选自动删除；每天 12:00 后首次进入本游戏清理昨天 12:00 前的过期日志。';
    if (cb) cb.checked = enabled;
    if (btn) btn.disabled = !enabled || !lines.length;
    if (hint) hint.textContent = enabled
      ? '正在记录全部等级日志 · 本次 ' + lines.length + ' 行 · ' +
        (token() ? '服务器 ' + (serverPath || ('log/' + serverFileName())) : '未登录，仅本机保存')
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
      flushUpload(true);
    } catch (e) {
      append('ERROR', 'logger.download', stringify(e, 0));
      flushUpload(true);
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

  var bound = false;
  function bind() {
    if (bound) return true;
    var cb = el('lc-log-toggle'), btn = el('lc-log-download'), close = el('lc-settings-close'), panel = el('lc-settings-panel');
    if (!cb || !btn || !panel) return false;
    on(cb, 'change', function () { setEnabled(cb.checked); });
    on(btn, 'click', download);
    on(close, 'click', closeSettings);
    on(panel, 'click', function (e) { if (e && e.target === panel) closeSettings(); });
    bound = true;
    syncUI();
    return true;
  }
  // 面板为静态 DOM，只绑定一次；原先每 300ms 重复绑定会累积 change 监听器，
  // 勾一次开关就触发数十次 setEnabled（日志里出现成片「日志采集已开启」并重复上报）。
  setInterval(function () {
    if (opened) syncUI();
    if (!bound) bind();
  }, 300);
  bind();
  append('INFO', 'logger', '会话启动，服务器路径=' + serverFileName() + '，开关=' + (enabled ? '开' : '关'));
})();
