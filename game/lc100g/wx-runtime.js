/*! 连闯100关 · HTML5 本地运行时桥接：模拟微信小游戏宿主，全离线，无联网/广告/账号。 */
(function () {
  'use strict';
  var scriptEl = document.currentScript;
  var BASE = scriptEl && scriptEl.src ? scriptEl.src.slice(0, scriptEl.src.lastIndexOf('/') + 1)
    : location.href.slice(0, location.href.lastIndexOf('/') + 1);
  var PREFIX = 'lc100g:';
  var dpr = Math.min(window.devicePixelRatio || 1, 3);
  var viewport = { width: Math.max(320, window.innerWidth || 375), height: Math.max(480, window.innerHeight || 667) };

  window.GameGlobal = window;
  var canvas = document.getElementById('game-canvas') || document.createElement('canvas');
  if (!canvas.parentNode) document.body.appendChild(canvas);
  canvas.id = 'game-canvas';
  canvas.width = Math.round(viewport.width * dpr);
  canvas.height = Math.round(viewport.height * dpr);
  canvas.style.cssText = 'display:block;position:fixed;left:0;top:0;touch-action:none;width:' + viewport.width + 'px;height:' + viewport.height + 'px';
  window.canvas = canvas;
  window.gameCanvas = canvas;

  function readSync(url, binary) {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, false);
    if (binary) xhr.responseType = 'arraybuffer';
    xhr.send(null);
    if (xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300)) return binary ? xhr.response : xhr.responseText;
    throw new Error('HTTP ' + xhr.status + ' reading ' + url);
  }
  function headSync(url) {
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('HEAD', url, false);
      xhr.send(null);
      return xhr.status >= 200 && xhr.status < 300;
    } catch (e) { return false; }
  }

  // 对内联模块工厂做最小补丁：去埋点、无 WebGL 降级、启动诊断
  function patchFactory(id, factory) {
    var src = factory.toString();
    function rep(from, to) { if (src.indexOf(from) !== -1) src = src.replace(from, to); }
    if (id === 'first-screen.js') {
      rep('        start: function(f, s, c) {\n            var d, P, m, v, U;\n            return e.alpha =',
        '        start: function(f, s, c) {\n            var d, P, m, v, U;\n            if (!window.canvas.getContext("webgl2", e) && !window.canvas.getContext("webgl", e)) { window.__LC100G_NO_WEBGL__ = true; return Promise.resolve(); }\n            return e.alpha =');
      rep('    function g(e) {\n        return _ = e, new Promise(function(e, r) {',
        '    function g(e) {\n        return _ = e, window.__LC100G_NO_WEBGL__ ? Promise.resolve() : new Promise(function(e, r) {');
      rep('        end: function() {\n            return g(1).then(function() {',
        '        end: function() {\n            if (window.__LC100G_NO_WEBGL__) return Promise.resolve();\n            return g(1).then(function() {');
      return new Function('return (' + src + ')')();
    }
    if (id === 'game.js') {
      var a = src.indexOf('new e.default({');
      var b = a === -1 ? -1 : src.indexOf('}), window.platParam', a);
      if (a !== -1 && b !== -1) src = src.slice(0, a) + 'void 0' + src.slice(b + 2);
      rep('require("src/system.bundle.f45da.js");', 'require("src/system.bundle.f45da.js"); window.__LC100G_STAGE__ = "system";');
      rep('System.warmup({', 'window.__LC100G_STAGE__ = "warmup"; System.warmup({');
      rep('n.start("default", "default", "false")', 'window.__LC100G_STAGE__ = "start-scene"; n.start("default", "default", "false")');
      rep('return System.import("cc").then(function(e) {', 'window.__LC100G_STAGE__ = "import-cc"; return System.import("cc").then(function(e) {');
      rep('return n.end().then(function() {\n                    return e.start()\n                })',
        'window.__LC100G_STAGE__ = "engine-inited"; return n.end().then(function() {\n                    return e.start()\n                }).then(function() { window.__LC100G_STAGE__ = "running"; window.__LC100G_READY__ = true; })');
      rep('}).catch(function(e) {\n            console.error(e)\n        })',
        '}).catch(function(e) { window.__LC100G_STAGE__ = "failed"; window.__LC100G_READY__ = false;\n            window.__LC100G_ERROR__ = e && (e.stack || e.message) || String(e);\n            console.error("[LC100G] startup failed:", window.__LC100G_ERROR__)\n        })');
      return new Function('return (' + src + ')')();
    }
    return factory;
  }

  var modules = Object.create(null);
  function normalizePath(id, fromId) {
    id = String(id).replace(/\\/g, '/');
    if (/^https?:\/\//i.test(id)) return id;
    var parts = ((id.charAt(0) === '/' || !fromId) ? '' : fromId.slice(0, fromId.lastIndexOf('/') + 1)) + id;
    var out = [];
    parts.split('/').forEach(function (seg) {
      if (!seg || seg === '.') return;
      if (seg === '..') { if (out.length) out.pop(); return; }
      out.push(seg);
    });
    return out.join('/');
  }
  function loadFileModule(id) {
    var url = BASE + id;
    if (!headSync(url)) return null;
    var mod = { exports: {} };
    new Function('require', 'module', 'exports', 'window', 'GameGlobal', 'define', readSync(url, false))(
      function (dep) { return window.require(dep, id); }, mod, mod.exports, window, window, window.define);
    modules[id] = { factory: null, loaded: true, exports: mod.exports };
    return mod.exports;
  }
  window.define = function (id, factory) {
    modules[String(id)] = { factory: patchFactory(String(id), factory), loaded: false, exports: {} };
  };
  window.define.amd = false;
  window.require = function (id, fromId) {
    var key = normalizePath(String(id).replace(/^plugin:/, '').replace(/^\/+/, ''), fromId);
    key = /\.(js|json)$/i.test(key) ? key : key + '.js';
    var m = modules[key];
    if (m) {
      if (!m.loaded) {
        m.loaded = true;
        if (m.factory) m.factory(function (dep) { return window.require(dep, key); }, m, m.exports);
      }
      return m.exports;
    }
    var loaded = loadFileModule(key);
    if (loaded !== null) return loaded;
    throw new Error('MODULE_NOT_FOUND: ' + id + ' (resolved: ' + key + ')');
  };
  window.__wxRequire = window.require;
  window.__pluginMap = { cocos: 'wx0446ba2621dda60a' };
  window.requirePlugin = function (path) {
    var p = String(path).replace(/^plugin:/, '').replace(/^\/+/, '');
    var i = p.indexOf('/');
    var alias = i === -1 ? p : p.slice(0, i);
    if (!window.__pluginMap[alias]) throw new Error('Plugin ' + alias + ' is not defined.');
    return window.require(i === -1 ? alias + '/index.js' : alias + '/' + p.slice(i + 1));
  };

  var listeners = Object.create(null);
  function onEvent(name, cb) { if (typeof cb === 'function') (listeners[name] = listeners[name] || []).push(cb); }
  function offEvent(name, cb) {
    if (!listeners[name]) return;
    if (!cb) { delete listeners[name]; return; }
    listeners[name] = listeners[name].filter(function (f) { return f !== cb; });
  }
  function emit(name, arg) { (listeners[name] || []).forEach(function (cb) { cb(arg); }); }

  var wx = window.wx || {};
  window.wx = wx;
  wx.getStorageSync = function (key) {
    try { var raw = localStorage.getItem(PREFIX + key); return raw === null ? '' : JSON.parse(raw); } catch (e) { return ''; }
  };
  wx.setStorageSync = function (key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (e) {}
  };
  wx.removeStorageSync = function (key) { try { localStorage.removeItem(PREFIX + key); } catch (e) {} };
  wx.clearStorageSync = function () {
    try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf(PREFIX) === 0) localStorage.removeItem(k); }); } catch (e) {}
  };
  wx.getStorageInfoSync = function () {
    var keys = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k.indexOf(PREFIX) === 0) keys.push(k.slice(PREFIX.length));
      }
    } catch (e) {}
    return { keys: keys, currentSize: keys.length, limitSize: 10240 };
  };
  ['getStorage', 'setStorage', 'removeStorage', 'clearStorage', 'getStorageInfo'].forEach(function (name) {
    wx[name] = function (opt) {
      opt = opt || {};
      try { var res = wx[name + 'Sync'].apply(wx, arguments); opt.success && opt.success(res); }
      catch (e) { opt.fail && opt.fail({ errMsg: e.message }); }
      opt.complete && opt.complete();
    };
  });

  function systemInfo() {
    return {
      platform: 'devtools', system: navigator.userAgent || 'HTML5', model: 'HTML5 Browser', brand: 'HTML5',
      language: navigator.language || 'zh-CN', version: '8.0.0', SDKVersion: '3.8.6',
      windowWidth: window.innerWidth || viewport.width, windowHeight: window.innerHeight || viewport.height,
      screenWidth: window.screen && window.screen.width || viewport.width,
      screenHeight: window.screen && window.screen.height || viewport.height,
      pixelRatio: dpr, devicePixelRatio: dpr, statusBarHeight: 0,
      safeArea: { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth, width: window.innerWidth, height: window.innerHeight },
      screenOrientation: window.innerWidth > window.innerHeight ? 'landscape' : 'portrait',
      benchmarkLevel: 30, memorySize: 4096, fontSizeSetting: 16, theme: 'light', appName: 'wgame'
    };
  }
  wx.getSystemInfoSync = systemInfo;
  wx.getSystemInfo = function (opt) {
    opt = opt || {};
    var info = systemInfo();
    opt.success && opt.success(info);
    opt.complete && opt.complete(info);
    return info;
  };
  wx.getWindowInfo = function () {
    var i = systemInfo();
    return { pixelRatio: i.pixelRatio, screenWidth: i.screenWidth, screenHeight: i.screenHeight,
      windowWidth: i.windowWidth, windowHeight: i.windowHeight, statusBarHeight: 0,
      safeArea: i.safeArea, screenOrientation: i.screenOrientation };
  };
  wx.getDeviceInfo = function () {
    var i = systemInfo();
    return { abi: 'html5', benchmarkLevel: i.benchmarkLevel, brand: i.brand, model: i.model,
      platform: i.platform, system: i.system, memorySize: i.memorySize };
  };
  wx.getAppBaseInfo = function () {
    var i = systemInfo();
    return { SDKVersion: i.SDKVersion, enableDebug: false, language: i.language, version: i.version, theme: i.theme, appName: i.appName };
  };
  wx.getBatteryInfoSync = function () { return { level: 100, isCharging: false }; };
  wx.getNetworkType = function (opt) {
    opt = opt || {};
    var res = { networkType: 'none' };
    opt.success && opt.success(res);
    opt.complete && opt.complete(res);
    return res;
  };
  wx.createCanvas = function () {
    var c = document.createElement('canvas');
    c.width = canvas.width; c.height = canvas.height;
    return c;
  };
  wx.createImage = function () { return new Image(); };
  wx.getSharedCanvas = function () { return canvas; };
  wx.createInnerAudioContext = function () {
    var audio = new Audio();
    audio.preload = 'auto';
    var ctx = { src: '', autoplay: false, loop: false, volume: 1, duration: 0, currentTime: 0, paused: true,
      play: function () {
        try { if (ctx.src) audio.src = ctx.src; audio.volume = ctx.volume; audio.loop = ctx.loop;
          var p = audio.play(); if (p && p.catch) p.catch(function () {}); ctx.paused = false; } catch (e) {}
      },
      pause: function () { try { audio.pause(); } catch (e) {} ctx.paused = true; },
      stop: function () { try { audio.pause(); audio.currentTime = 0; } catch (e) {} ctx.paused = true; },
      seek: function (t) { try { audio.currentTime = t; } catch (e) {} },
      destroy: function () { ctx.stop(); audio.src = ''; },
      onPlay: function (cb) { onEvent('audio:play', cb); },
      onPause: function (cb) { onEvent('audio:pause', cb); },
      onStop: function (cb) { onEvent('audio:stop', cb); },
      onEnded: function (cb) { audio.addEventListener('ended', cb); },
      onError: function (cb) { audio.addEventListener('error', cb); },
      onCanplay: function (cb) { audio.addEventListener('canplay', cb); },
      offCanplay: function (cb) { audio.removeEventListener('canplay', cb); },
      offEnded: function (cb) { audio.removeEventListener('ended', cb); },
      offError: function (cb) { audio.removeEventListener('error', cb); }
    };
    audio.addEventListener('loadedmetadata', function () { ctx.duration = audio.duration || 0; });
    audio.addEventListener('timeupdate', function () { ctx.currentTime = audio.currentTime || 0; });
    return ctx;
  };
  wx.createAudioContext = wx.createInnerAudioContext;
  wx.env = wx.env || {};
  wx.env.USER_DATA_PATH = '';
  var fs = {
    access: function (opt) {
      opt = opt || {};
      if (headSync(BASE + String(opt.path || '').replace(/^\/+/, ''))) opt.success && opt.success();
      else opt.fail && opt.fail({ errMsg: 'access:fail not found' });
      opt.complete && opt.complete();
    },
    readFileSync: function (path, encoding) {
      var url = BASE + String(path).replace(/^\/+/, '');
      return encoding === 'utf8' || encoding === 'utf-8' ? readSync(url, false) : readSync(url, true);
    },
    readFile: function (opt) {
      opt = opt || {};
      try { opt.success && opt.success({ data: fs.readFileSync(opt.filePath || opt.path, opt.encoding) }); }
      catch (e) { opt.fail && opt.fail({ errMsg: e.message }); }
      opt.complete && opt.complete();
    },
    readdirSync: function () { return []; },
    statSync: function () { return { isFile: function () { return true; }, isDirectory: function () { return false; }, size: 0 }; },
    mkdirSync: function () {}, rmdirSync: function () {}, unlinkSync: function () {},
    writeFileSync: function (path, data) {
      try { localStorage.setItem(PREFIX + 'fs:' + path, typeof data === 'string' ? data : String(data)); } catch (e) {}
    }
  };
  wx.getFileSystemManager = function () { return fs; };
  wx.saveFile = function (opt) { opt = opt || {}; opt.success && opt.success({ savedFilePath: opt.tempFilePath }); opt.complete && opt.complete(); };
  wx.downloadFile = function (opt) {
    opt = opt || {};
    opt.fail && opt.fail({ errMsg: 'downloadFile:fail offline mode' });
    opt.complete && opt.complete();
    return { abort: function () {} };
  };
  wx.loadSubpackage = function (opt) {
    opt = opt || {};
    var task = { onProgressUpdate: function () {}, abort: function () {} };
    try { window.require('subpackages/' + opt.name + '/game.js'); opt.success && opt.success({ errMsg: 'loadSubpackage:ok' }); }
    catch (e) { opt.fail && opt.fail({ errMsg: e.message }); }
    opt.complete && opt.complete();
    return task;
  };

  function toTouch(p, id) {
    var rect = canvas.getBoundingClientRect();
    var sx = canvas.width / (rect.width || viewport.width);
    var sy = canvas.height / (rect.height || viewport.height);
    return { identifier: id, clientX: p.clientX, clientY: p.clientY, pageX: p.pageX, pageY: p.pageY,
      x: (p.clientX - rect.left) * sx, y: (p.clientY - rect.top) * sy };
  }
  ['touchstart:onTouchStart', 'touchmove:onTouchMove', 'touchend:onTouchEnd', 'touchcancel:onTouchCancel'].forEach(function (pair) {
    var dom = pair.split(':')[0], wxName = pair.split(':')[1];
    canvas.addEventListener(dom, function (e) {
      e.preventDefault();
      var list = [], changed = [];
      for (var i = 0; i < e.changedTouches.length; i++) {
        var t = toTouch(e.changedTouches[i], e.changedTouches[i].identifier);
        list.push(t); changed.push(t);
      }
      emit(wxName, { touches: list, changedTouches: changed, timeStamp: e.timeStamp || Date.now() });
    }, { passive: false });
    wx[wxName] = function (cb) { onEvent(wxName, cb); };
    wx['off' + wxName.slice(2)] = function (cb) { offEvent(wxName, cb); };
  });
  var mouseDown = false;
  canvas.addEventListener('mousedown', function (e) {
    mouseDown = true;
    var t = toTouch(e, 0);
    emit('onTouchStart', { touches: [t], changedTouches: [t], timeStamp: Date.now() });
  });
  canvas.addEventListener('mousemove', function (e) {
    if (!mouseDown) return;
    var t = toTouch(e, 0);
    emit('onTouchMove', { touches: [t], changedTouches: [t], timeStamp: Date.now() });
  });
  window.addEventListener('mouseup', function (e) {
    if (!mouseDown) return;
    mouseDown = false;
    var t = toTouch(e, 0);
    emit('onTouchEnd', { touches: [t], changedTouches: [t], timeStamp: Date.now() });
  });

  // 离线：所有网络、广告、账号、开放接口不产生任何外部请求
  wx.request = function (opt) {
    opt = opt || {};
    opt.fail && opt.fail({ errMsg: 'request:fail offline mode' });
    opt.complete && opt.complete();
    return { abort: function () {} };
  };
  wx.uploadFile = function (opt) { opt && opt.fail && opt.fail({ errMsg: 'offline mode' }); return {}; };
  wx.connectSocket = function () { return { onOpen: function () {}, onMessage: function () {}, onClose: function () {}, onError: function () {}, send: function () {}, close: function () {} }; };
  wx.getLaunchOptionsSync = function () { return { scene: 1001, query: {}, path: '', shareTicket: '' }; };
  wx.getEnterOptionsSync = wx.getLaunchOptionsSync;
  wx.getAccountInfoSync = function () { return { miniProgram: { appId: 'local', envVersion: 'release', version: '1.0.0' }, plugin: {} }; };
  wx.getExtConfigSync = function () { return {}; };
  wx.getOpenDataContext = function () { return null; };
  wx.createVideo = function () { return { play: function () {}, stop: function () {}, destroy: function () {}, onPlay: function () {}, onError: function () {}, onEnded: function () {} }; };
  wx.createVideoContext = wx.createVideo;
  ['createRewardedVideoAd', 'createInterstitialAd', 'createBannerAd', 'getDirectAdStatusSync'].forEach(function (k) { wx[k] = function () { return null; }; });
  wx.showModal = function (opt) { opt && opt.success && opt.success({ confirm: true, cancel: false }); };
  wx.getClipboardData = function (opt) { opt && opt.success && opt.success({ data: '' }); };
  wx.getSetting = function (opt) { opt && opt.success && opt.success({ authSetting: {} }); };
  wx.authorize = function (opt) { opt && opt.success && opt.success(); };
  wx.login = function (opt) { opt && opt.success && opt.success({ code: 'local' }); };
  wx.onShow = function (cb) { onEvent('onShow', cb); };
  wx.onHide = function (cb) { onEvent('onHide', cb); };
  wx.onAppShow = wx.onShow;
  wx.onAppHide = wx.onHide;
  wx.onError = function (cb) { onEvent('onError', cb); };
  wx.offError = function (cb) { offEvent('onError', cb); };
  wx.onAccelerometerChange = function (cb) { onEvent('onAccelerometerChange', cb); };
  wx.startAccelerometer = function () { emit('onAccelerometerChange', { x: 0, y: 0, z: 9.8 }); };
  wx.min = Math.min;
  [
    'onNetworkStatusChange', 'onDirectAdStatusChange', 'setPreferredFramesPerSecond', 'showToast', 'hideToast',
    'showLoading', 'hideLoading', 'showShareMenu', 'hideShareMenu', 'shareAppMessage', 'vibrateShort', 'vibrateLong',
    'setClipboardData', 'setNavigationBarTitle', 'stopAccelerometer', 'onDeviceOrientationChange', 'onCompassChange',
    'startCompass', 'stopCompass', 'makePhoneCall', 'navigateToMiniProgram', 'getUserInfo', 'getUserProfile',
    'requestSubscribeMessage', 'reportAnalytics', 'reportEvent', 'onAudioInterruptionBegin', 'onAudioInterruptionEnd',
    'onKeyboardInput', 'onKeyboardConfirm', 'onKeyboardComplete', 'offKeyboardInput', 'offKeyboardConfirm',
    'offKeyboardComplete', 'showKeyboard', 'hideKeyboard', 'updateKeyboard', 'setInnerAudioOption', 'triggerGC'
  ].forEach(function (k) { wx[k] = function () {}; });

  setTimeout(function () { emit('onShow', { scene: 1001, query: {}, path: '' }); }, 0);
  window.__LC100G_OFFLINE__ = true;
})();
