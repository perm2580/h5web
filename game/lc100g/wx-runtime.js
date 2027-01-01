/*! 连闯100关 · HTML5 本地运行时桥接：模拟微信小游戏宿主，全离线，无联网/广告/账号。 */
(function () {
  'use strict';
  var scriptEl = document.currentScript;
  var BASE = scriptEl && scriptEl.src ? scriptEl.src.slice(0, scriptEl.src.lastIndexOf('/') + 1)
    : location.href.slice(0, location.href.lastIndexOf('/') + 1);
  var PREFIX = 'lc100g:';
  // 微信适配层会替换 document.createElement 为返回自家包装类的实现（其内部又回调 wx.createCanvas），
  // 这里预先留存真实 DOM 与原生方法，避免 createCanvas/createImage/new Audio 递归自调用爆栈。
  var realDocument = document;
  var nativeCreateElement = Document.prototype.createElement;

  // 游戏内置的浏览器垫片会把 window.localStorage 换成调用 wx.setStorageSync 的实现，
  // 若这里再直接读 localStorage 会形成无限递归（实测 V8 Zone OOM 崩溃），故先留存原生 Storage。
  var nativeStorage = window.localStorage;
  var nativeStorageProto = Storage.prototype;

  // 微信小游戏用 WXWebAssembly 提供 wasm；适配层会执行 CCWebAssembly = WebAssembly = WXWebAssembly，
  // 若不补齐这个全局，CCWebAssembly 会变成 undefined 并触发 emscripten "no native wasm support"。
  // 适配层随后会把 globalThis.WebAssembly 覆盖为 WXWebAssembly 本身，这里必须先留存原生实现，
  // 否则 shim 里的 WebAssembly.instantiate 会指向自己造成无限递归（Maximum call stack size exceeded）。
  var NativeWebAssembly = window.WebAssembly;
  if (!window.WXWebAssembly) {
    window.WXWebAssembly = {
      instantiate: function (source, imports) {
        if (typeof source === 'string') {
          return Promise.resolve().then(function () {
            return NativeWebAssembly.instantiate(readSyncAny(source, true), imports);
          });
        }
        return NativeWebAssembly.instantiate(source, imports);
      },
      compile: function (buffer) { return NativeWebAssembly.compile(buffer); },
      validate: function (buffer) { return NativeWebAssembly.validate(buffer); },
      Module: NativeWebAssembly.Module,
      Instance: NativeWebAssembly.Instance,
      Memory: NativeWebAssembly.Memory,
      Table: NativeWebAssembly.Table,
      CompileError: NativeWebAssembly.CompileError,
      LinkError: NativeWebAssembly.LinkError,
      RuntimeError: NativeWebAssembly.RuntimeError
    };
  }

  // 微信适配层按 bundle 名拼出的资源相对路径（如 start-scene/native/xxx.jpg）在浏览器里会被
  // 当成相对页面路径而 404（引擎报 4930），这里对 "<bundle>/native|import/..." 形式补上 assets/ 前缀。
  // 离线模式下远端图片（https://…）一律返回 1x1 透明图，避免 loadRemote 卡住/报错。
  var TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  var TRANSPARENT_PNG = 'data:image/png;base64,' + TINY_PNG_B64;
  // 离线虚拟文件系统：远端图片下载一律落成 1x1 透明 PNG，避免 loadRemote 超时/报错
  var virtualFiles = Object.create(null);
  function b64ToBytes(s) {
    var bin = atob(s), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function bytesToStr(u) {
    if (typeof TextDecoder !== 'undefined') { try { return new TextDecoder('utf-8').decode(u); } catch (e) {} }
    var s = '';
    for (var i = 0; i < u.length; i += 4096) s += String.fromCharCode.apply(null, u.subarray(i, i + 4096));
    return s;
  }
  (function () {
    var desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (!desc || !desc.set) return;
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true,
      enumerable: desc.enumerable,
      get: desc.get,
      set: function (v) {
        v = String(v);
        if (/^https?:\/\//i.test(v) || /^wxfile:/i.test(v)) {
          var img = this;
          desc.set.call(img, TRANSPARENT_PNG);
          setTimeout(function () {
            try { img.dispatchEvent(new Event('load')); } catch (e) {}
          }, 0);
          return;
        }
        if (v.charAt(0) !== '/' && !/^(data:|blob:)/i.test(v) && /^[^/]+\/(native|import)\//.test(v)) {
          v = BASE + 'assets/' + v;
        }
        return desc.set.call(this, v);
      }
    });
  })();

  // 必须在 game.js 之前捕获原生 XHR：微信适配层会用 wx.request 包装并替换 window.XMLHttpRequest，
  // 那层包装无法同步读取本地同源文件，会直接打断引擎插件与资源加载。
  var NativeXHR = window.XMLHttpRequest;
  // 严格断网：仅允许同源 / data: / blob:，任何外部域名请求一律拦截，确保脱离微信与外网可运行。
  // 微信适配层在 game.js 中会替换 window.XMLHttpRequest / WebSocket，因此 index.html 在 game.js
  // 之后会再次调用本函数，锁死最终生效的全局网络入口。
  window.__LC_OFFLINE_GUARD__ = function () {
    var origin = location.protocol + '//' + location.host;
    function isLocalUrl(u) {
      var s = String(u == null ? '' : u);
      if (/^(data:|blob:)/i.test(s)) return true;
      if (/^https?:\/\//i.test(s)) return s === origin || s.indexOf(origin + '/') === 0;
      return true;
    }
    var XHR = window.XMLHttpRequest;
    if (XHR && XHR.prototype && !XHR.prototype.__lcOffline) {
      XHR.prototype.__lcOffline = true;
      var nativeOpen = XHR.prototype.open;
      var nativeSend = XHR.prototype.send;
      XHR.prototype.open = function (method, url) {
        var blocked = !isLocalUrl(url);
        this.__lcOfflineBlocked = blocked;
        return nativeOpen.apply(this, [method, blocked ? 'about:blank' : url].concat(Array.prototype.slice.call(arguments, 2)));
      };
      XHR.prototype.send = function () {
        if (this.__lcOfflineBlocked) {
          // 模拟网络失败而非抛异常，避免未捕获异常打断游戏业务回调链
          var self = this;
          try { Object.defineProperty(self, 'status', { value: 0, configurable: true }); } catch (e) {}
          try { Object.defineProperty(self, 'readyState', { value: 4, configurable: true }); } catch (e) {}
          try { self.onreadystatechange && self.onreadystatechange(); } catch (e) {}
          try { self.onerror && self.onerror(new Error('offline blocked')); } catch (e) {}
          try { self.onloadend && self.onloadend(); } catch (e) {}
          return;
        }
        return nativeSend.apply(this, arguments);
      };
    }
    if (window.fetch && !window.fetch.__lcOffline) {
      var nativeFetch = window.fetch;
      var wrappedFetch = function (input) {
        var u = typeof input === 'string' ? input : (input && input.url);
        if (!isLocalUrl(u)) return Promise.reject(new Error('offline blocked: ' + u));
        return nativeFetch.apply(this, arguments);
      };
      wrappedFetch.__lcOffline = true;
      window.fetch = wrappedFetch;
    }
    if (window.WebSocket && !window.WebSocket.__lcOffline) {
      var stubWS = function () {
        return { readyState: 3, close: function () {}, send: function () {},
          addEventListener: function () {}, removeEventListener: function () {} };
      };
      stubWS.__lcOffline = true;
      window.WebSocket = stubWS;
    }
    if (window.EventSource && !window.EventSource.__lcOffline) {
      var stubES = function () {
        return { close: function () {}, addEventListener: function () {}, removeEventListener: function () {} };
      };
      stubES.__lcOffline = true;
      window.EventSource = stubES;
    }
    if (navigator.sendBeacon) navigator.sendBeacon = function () { return false; };
  };
  window.__LC_OFFLINE_GUARD__();
  var dpr = Math.min(window.devicePixelRatio || 1, 3);
  var _vp0 = window.__LC_VIEWPORT__;
  var viewport = { width: Math.round(_vp0 ? _vp0.vw : (window.innerWidth || 375)), height: Math.round(_vp0 ? _vp0.vh : (window.innerHeight || 667)) };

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
    var xhr = new NativeXHR();
    xhr.open('GET', url, false);
    // 同步 XHR 不允许设置 responseType，改用 x-user-defined 字符集拿到原始字节再转 ArrayBuffer
    if (binary) xhr.overrideMimeType('text/plain; charset=x-user-defined');
    xhr.send(null);
    if (xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300)) {
      if (!binary) return xhr.responseText;
      var text = xhr.responseText;
      var buf = new ArrayBuffer(text.length);
      var u8 = new Uint8Array(buf);
      for (var i = 0; i < text.length; i++) u8[i] = text.charCodeAt(i) & 0xff;
      return buf;
    }
    throw new Error('HTTP ' + xhr.status + ' reading ' + url);
  }
  function headSync(url) {
    try {
      var xhr = new NativeXHR();
      xhr.open('HEAD', url, false);
      xhr.send(null);
      return xhr.status >= 200 && xhr.status < 300;
    } catch (e) { return false; }
  }

  // 微信构建里部分资源路径省略了 assets/ 前缀（如 bundle 配置 internal/config.xxx.json），
  // 这里对读文件/存在性检查做一次同级兜底，先按原路径找，再试 assets/ 前缀。
  function fsCandidates(path) {
    var p = String(path == null ? '' : path).replace(/^\/+/, '');
    var list = [BASE + p];
    if (p.indexOf('cocos-js/') === 0) list.push(BASE + 'cocos/' + p.slice('cocos-js/'.length));
    if (p && p.indexOf('assets/') !== 0 && p.indexOf('subpackages/') !== 0 && p.indexOf('cocos/') !== 0 && p.indexOf('cocos-js/') !== 0) {
      list.push(BASE + 'assets/' + p);
    }
    return list;
  }
  // atomHome 分包只有带版本号的 config.96b5f.json；兜底重定向无版本号的 config.json 请求，
  // 防止 settings.bundleVers 缺失或旧缓存导致 404 与空配置，进而使 homeUI 永久停在载入界面。
  function normalizeConfigPath(path) {
    var p = String(path == null ? '' : path).replace(/^\/+/, '');
    return p === 'subpackages/atomHome/config.json' ? 'subpackages/atomHome/config.96b5f.json' : path;
  }
  function readSyncAny(path, binary) {
    path = normalizeConfigPath(path);
    var vp = String(path == null ? '' : path).replace(/^\/+/, '');
    if (virtualFiles[vp]) {
      var vf = virtualFiles[vp];
      if (!binary) return bytesToStr(vf);
      return vf.buffer.slice(vf.byteOffset, vf.byteOffset + vf.byteLength);
    }
    if (/^(https?:|wxfile:)/i.test(vp)) throw new Error('offline/missing: ' + vp);
    var list = fsCandidates(path), lastErr = null;
    for (var i = 0; i < list.length; i++) {
      try { return readSync(list[i], binary); } catch (e) { lastErr = e; }
    }
    // 仓库里未上传完整的分包（如 gameMap）：其 config.*.json 给一份空的 bundle 配置，避免整条加载链中断
    var stub = stubSubpackageConfig(path);
    if (stub !== null) return stub;
    throw lastErr || new Error('read failed: ' + path);
  }
  function existsSyncAny(path) {
    path = normalizeConfigPath(path);
    var vp = String(path == null ? '' : path).replace(/^\/+/, '');
    if (virtualFiles[vp]) return true;
    if (/^(https?:|wxfile:)/i.test(vp)) return false;
    var list = fsCandidates(path);
    for (var i = 0; i < list.length; i++) { if (headSync(list[i])) return true; }
    return stubSubpackageConfig(path) !== null;
  }
  function stubSubpackageConfig(path) {
    var p = String(path == null ? '' : path).replace(/^\/+/, '').replace(/^\.\//, '');
    var m = /^subpackages\/([^/]+)\/config(\.[0-9a-z]+)?\.json$/i.exec(p);
    if (!m) return null;
    return JSON.stringify({
      importBase: 'import', nativeBase: 'native', name: m[1], deps: [], uuids: [], paths: {}, scenes: {}, packs: {},
      versions: { import: [], native: [] }, redirect: [], debug: false, extensionMap: {}, hasPreloadScript: true,
      dependencyRelationships: {}, types: []
    });
  }

  // 用一次性离屏 canvas 探测 WebGL 支持，不能占用来探测，否则会把引擎后续的 webgl1 回退路径顶掉。
  window.__LC100G_WEBGL_OK__ = function () {
    try {
      var probe = nativeCreateElement.call(realDocument, 'canvas');
      return !!(probe.getContext('webgl2') || probe.getContext('webgl'));
    } catch (e) { return false; }
  };

  // 对内联模块工厂做最小补丁：去埋点、无 WebGL 降级、启动诊断
  function patchFactory(id, factory) {
    var src = factory.toString();
    function rep(from, to) { if (src.indexOf(from) !== -1) src = src.replace(from, to); }
    if (id === 'first-screen.js') {
      rep('        start: function(f, s, c) {\n            var d, P, m, v, U;\n            return e.alpha =',
        '        start: function(f, s, c) {\n            var d, P, m, v, U;\n            if (!window.__LC100G_WEBGL_OK__()) { window.__LC100G_NO_WEBGL__ = true; return Promise.resolve(); }\n            return e.alpha =');
      rep('    function g(e) {\n        return _ = e, new Promise(function(e, r) {',
        '    function g(e) {\n        return _ = e, window.__LC100G_NO_WEBGL__ ? Promise.resolve() : new Promise(function(e, r) {');
      rep('        end: function() {\n            return g(1).then(function() {',
        '        end: function() {\n            if (window.__LC100G_NO_WEBGL__) return Promise.resolve();\n            return g(1).then(function() {');
      return new Function('return (' + src + ')')();
    }
    if (id === 'game.js') {
      // 离线化：摘掉 gravityengine 埋点/广告 SDK，避免其联网初始化；并把首帧启动改为异步，别阻塞首屏。
      rep('var e = require("@swc/runtime/_interop_require_default")._(require("./utils/gravityengine/gravityengine.mg.wx.min"));',
        'var e = null;');
      src = src.replace(/new e\.default\(\{[\s\S]*?\}\), window\.platParam/, 'void 0, window.platParam');
      rep('? GameGlobal.requestAnimationFrame(n) : n()', '? GameGlobal.requestAnimationFrame(n) : GameGlobal.requestAnimationFrame(n)');
      rep('require("src/system.bundle.f45da.js");', 'console.log("[lc] system.bundle"); require("src/system.bundle.f45da.js");');
      rep('return System.import("cc").then(function(e) {', 'console.log("[lc] import-cc"); return System.import("cc").then(function(e) {');
      rep('return n.end().then(function() {\n                    return e.start()\n                })',
        'console.log("[lc] engine ready"); return n.end().then(function() {\n                    return e.start()\n                }).then(function() { window.__LC100G_READY__ = true; console.log("[lc] started"); })');
      src = src.replace('return System.import("./application.0c26f.js")', 'return console.log("[lc] import-app") || System.import("./application.0c26f.js")');
      src = src.replace('return new e.Application', 'return console.log("[lc] app-new") || new e.Application');
      src = src.replace('return require("./engine-adapter"), e.init(n)', 'return console.log("[lc] app-init"), require("./engine-adapter"), e.init(n)');
      src = src.replace('return e.start()', 'return console.log("[lc] app-start"), e.start()');
      rep('}).catch(function(e) {\n            console.error(e)\n        })',
        '}).catch(function(e) { window.__LC100G_ERROR__ = e && (e.stack || e.message) || String(e); console.error("[LC100G] startup failed:", window.__LC100G_ERROR__); })');
      return new Function('return (' + src + ')')();
    }
    return factory;
  }

  var modules = Object.create(null);
  function normalizePath(id, fromId) {
    id = String(id).replace(/\\/g, '/');
    if (/^https?:\/\//i.test(id)) return id;
    // 仅 ./ ../ 才算相对路径；其余（如 subpackages/main/game.js）按包根解析，与微信 require 语义一致
    var relative = id.charAt(0) === '.';
    var prefix = (relative && fromId) ? fromId.slice(0, fromId.lastIndexOf('/') + 1) : '';
    var parts = prefix + id;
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
    // 先登记再执行：分包脚本末尾会 require 自身，先入缓存可避免无限递归
    modules[id] = { factory: null, loaded: true, exports: mod.exports };
    try {
      new Function('require', 'module', 'exports', 'window', 'GameGlobal', 'define', readSync(url, false))(
        function (dep) { return window.require(dep, id); }, mod, mod.exports, window, window, window.define);
    } catch (e) {
      delete modules[id];
      throw e;
    }
    return mod.exports;
  }
  window.define = function (id, factory) {
    console.log('[def]', id, factory && factory.toString().length);
    modules[String(id)] = { factory: patchFactory(String(id), factory), loaded: false, exports: {} };
  };
  window.define.amd = false;
  window.require = function (id, fromId) {
    var key = normalizePath(String(id).replace(/^plugin:/, '').replace(/^\/+/, ''), fromId);
    key = /\.(js|json)$/i.test(key) ? key : key + '.js';
    var m = modules[key];
    if (!m) {
      // 微信构建把部分 bundle 脚本 define 成 assets/<bundle>/index.<hash>.js，
      // 而适配层按 src/bundle-scripts/<bundle>/index.<hash>.js 去 require，这里做双向别名兜底。
      var alt = key.indexOf('src/bundle-scripts/') === 0
        ? key.replace(/^src\/bundle-scripts\/([^/]+)\//, 'assets/$1/')
        : key.replace(/^assets\/([^/]+)\//, 'src/bundle-scripts/$1/');
      if (alt !== key && modules[alt]) { key = alt; m = modules[alt]; }
    }
    if (m) {
      if (!m.loaded) {
        console.log('[req]', key);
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
    try { var raw = nativeStorageProto.getItem.call(nativeStorage, PREFIX + key); return raw === null ? '' : JSON.parse(raw); } catch (e) { return ''; }
  };
  wx.setStorageSync = function (key, value) {
    try { nativeStorageProto.setItem.call(nativeStorage, PREFIX + key, JSON.stringify(value)); } catch (e) {}
  };
  wx.removeStorageSync = function (key) { try { nativeStorageProto.removeItem.call(nativeStorage, PREFIX + key); } catch (e) {} };
  wx.clearStorageSync = function () {
    try {
      var ks = [];
      for (var i = 0; i < nativeStorage.length; i++) ks.push(nativeStorageProto.key.call(nativeStorage, i));
      ks.forEach(function (k) { if (k.indexOf(PREFIX) === 0) nativeStorageProto.removeItem.call(nativeStorage, k); });
    } catch (e) {}
  };
  wx.getStorageInfoSync = function () {
    var keys = [];
    try {
      for (var i = 0; i < nativeStorage.length; i++) {
        var k = nativeStorageProto.key.call(nativeStorage, i);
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
    var vp = window.__LC_VIEWPORT__;
    var w = vp ? vp.vw : (window.innerWidth || viewport.width);
    var h = vp ? vp.vh : (window.innerHeight || viewport.height);
    var sw = vp ? w : (window.screen && window.screen.width || w);
    var sh = vp ? h : (window.screen && window.screen.height || h);
    return {
      platform: 'devtools', system: navigator.userAgent || 'HTML5', model: 'HTML5 Browser', brand: 'HTML5',
      language: navigator.language || 'zh-CN', version: '8.0.0', SDKVersion: '3.8.6',
      windowWidth: w, windowHeight: h,
      screenWidth: sw, screenHeight: sh,
      pixelRatio: dpr, devicePixelRatio: dpr, statusBarHeight: 0,
      safeArea: { top: 0, left: 0, bottom: h, right: w, width: w, height: h },
      screenOrientation: w > h ? 'landscape' : 'portrait',
      benchmarkLevel: 30, memorySize: 4096, fontSizeSetting: 16, theme: 'light', appName: 'wgame'
    };
  }
  wx.getSystemInfoSync = systemInfo;
  // 视口变化（非全屏切换、地址栏伸缩、旋屏）时通知 Cocos screen/view 重新适配
  window.__LC_EMIT_WINDOW_RESIZE__ = function () {
    var s = systemInfo();
    emit('onWindowResize', { windowWidth: s.windowWidth, windowHeight: s.windowHeight,
      screenWidth: s.screenWidth, screenHeight: s.screenHeight });
  };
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
  // 微信小游戏里首次 wx.createCanvas() 返回的是屏幕画布，后续才是离屏画布。
  // 若首次也新建离屏画布，引擎会一直渲染到未挂载 DOM 的画布上，页面只能看到黑屏。
  var screenCanvasTaken = false;
  wx.createCanvas = function () {
    if (!screenCanvasTaken) { screenCanvasTaken = true; return canvas; }
    var c = nativeCreateElement.call(realDocument, 'canvas');
    c.width = canvas.width; c.height = canvas.height;
    return c;
  };
  wx.createImage = function () { return nativeCreateElement.call(realDocument, 'img'); };
  wx.getSharedCanvas = function () { return canvas; };
  wx.createInnerAudioContext = function () {
    var audio = nativeCreateElement.call(realDocument, 'audio');
    audio.preload = 'auto';
    var ctx = { src: '', autoplay: false, loop: false, volume: 1, duration: 0, currentTime: 0, paused: true,
      play: function () {
        try {
          if (ctx.src) {
            var src = String(ctx.src);
            if (src.charAt(0) !== '/' && !/^(https?:|data:|blob:|wxfile:)/i.test(src)) {
              src = /^[^/]+\/(native|import)\//.test(src) ? BASE + 'assets/' + src : BASE + src;
            }
            audio.src = src;
          }
          audio.volume = ctx.volume; audio.loop = ctx.loop;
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
      offError: function (cb) { audio.removeEventListener('error', cb); },
      onSeeked: function (cb) { audio.addEventListener('seeked', cb); },
      offSeeked: function (cb) { audio.removeEventListener('seeked', cb); },
      onSeeking: function (cb) { audio.addEventListener('seeking', cb); },
      offSeeking: function (cb) { audio.removeEventListener('seeking', cb); },
      onTimeUpdate: function (cb) { audio.addEventListener('timeupdate', cb); },
      offTimeUpdate: function (cb) { audio.removeEventListener('timeupdate', cb); },
      onWaiting: function (cb) { onEvent('audio:waiting', cb); },
      onLoaded: function (cb) { audio.addEventListener('loadedmetadata', cb); },
      offPlay: function (cb) { offEvent('audio:play', cb); },
      offPause: function (cb) { offEvent('audio:pause', cb); },
      offStop: function (cb) { offEvent('audio:stop', cb); }
    };
    audio.addEventListener('loadedmetadata', function () { ctx.duration = audio.duration || 0; });
    audio.addEventListener('timeupdate', function () { ctx.currentTime = audio.currentTime || 0; });
    return ctx;
  };
  wx.createAudioContext = wx.createInnerAudioContext;
  wx.env = wx.env || {};
  // 非空 USER_DATA_PATH 才能让引擎把 http(s) 资源识别为远端下载（空串会被 startsWith 判成本地文件）；
  // 其下的读写全部落到内存虚拟文件系统。
  wx.env.USER_DATA_PATH = 'wxfile://usr';
  function normKey(p) { return String(p == null ? '' : p).replace(/^\/+/, ''); }
  function toBytes(data, encoding) {
    if (data == null) return new Uint8Array(0);
    if (typeof data === 'string') {
      if (encoding === 'base64') { try { return b64ToBytes(data); } catch (e) {} }
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(data);
      var u = new Uint8Array(data.length);
      for (var i = 0; i < data.length; i++) u[i] = data.charCodeAt(i) & 0xff;
      return u;
    }
    if (data instanceof Uint8Array) return data;
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return new Uint8Array(data);
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    return toBytes(String(data));
  }
  var fs = {
    access: function (opt) {
      opt = opt || {};
      if (existsSyncAny(opt.path || '')) opt.success && opt.success();
      else opt.fail && opt.fail({ errMsg: 'access:fail not found' });
      opt.complete && opt.complete();
    },
    readFileSync: function (path, encoding) {
      return encoding === 'utf8' || encoding === 'utf-8' ? readSyncAny(path, false) : readSyncAny(path, true);
    },
    readFile: function (opt) {
      opt = opt || {};
      try { opt.success && opt.success({ data: fs.readFileSync(opt.filePath || opt.path, opt.encoding) }); }
      catch (e) { opt.fail && opt.fail({ errMsg: e.message }); }
      opt.complete && opt.complete();
    },
    readdirSync: function (path) {
      var base = normKey(path).replace(/\/+$/, '') + '/', out = {}, arr = [];
      for (var k in virtualFiles) {
        if (k.indexOf(base) === 0) {
          var rest = k.slice(base.length), seg = rest.split('/')[0];
          if (seg && !out[seg]) { out[seg] = 1; arr.push(seg); }
        }
      }
      return arr;
    },
    statSync: function (path) {
      var v = virtualFiles[normKey(path)];
      return { isFile: function () { return !!v; }, isDirectory: function () { return !v; }, size: v ? v.length : 0 };
    },
    mkdirSync: function () {}, rmdirSync: function (path) {
      var base = normKey(path).replace(/\/+$/, '') + '/';
      for (var k in virtualFiles) if (k.indexOf(base) === 0) delete virtualFiles[k];
    }, unlinkSync: function (path) { delete virtualFiles[normKey(path)]; },
    writeFileSync: function (path, data, encoding) {
      try { virtualFiles[normKey(path)] = toBytes(data, encoding); } catch (e) {}
    },
    writeFile: function (opt) {
      opt = opt || {};
      try {
        fs.writeFileSync(opt.filePath || opt.path, opt.data, opt.encoding);
        opt.success && opt.success();
      } catch (e) { opt.fail && opt.fail({ errMsg: e.message }); }
      opt.complete && opt.complete();
    },
    copyFileSync: function (src, dst) {
      var v = virtualFiles[normKey(src)];
      if (v) virtualFiles[normKey(dst)] = v;
    },
    copyFile: function (opt) { opt = opt || {}; try { fs.copyFileSync(opt.srcPath, opt.destPath); opt.success && opt.success(); } catch (e) { opt.fail && opt.fail({ errMsg: e.message }); } opt.complete && opt.complete(); },
    unlink: function (opt) { opt = opt || {}; fs.unlinkSync(opt.filePath || opt.path); opt.success && opt.success(); opt.complete && opt.complete(); },
    rmdir: function (opt) { opt = opt || {}; fs.rmdirSync(opt.dirPath || opt.path); opt.success && opt.success(); opt.complete && opt.complete(); },
    mkdir: function (opt) { opt = opt || {}; opt.success && opt.success(); opt.complete && opt.complete(); }
  };
  wx.getFileSystemManager = function () { return fs; };
  wx.saveFile = function (opt) { opt = opt || {}; opt.success && opt.success({ savedFilePath: opt.tempFilePath }); opt.complete && opt.complete(); };
  var dlSeq = 0;
  wx.downloadFile = function (opt) {
    opt = opt || {};
    var url = String(opt.url || '');
    if (/^https?:\/\//i.test(url) && /\.(png|jpe?g|webp|gif)(\?|#|$)/i.test(url)) {
      var vp = 'wxfile://lc100g_dl/' + (++dlSeq) + '.png';
      virtualFiles[vp] = b64ToBytes(TINY_PNG_B64);
      opt.success && opt.success({ tempFilePath: vp, statusCode: 200, errMsg: 'downloadFile:ok' });
      opt.complete && opt.complete();
      return { abort: function () {} };
    }
    opt.fail && opt.fail({ errMsg: 'downloadFile:fail offline mode' });
    opt.complete && opt.complete();
    return { abort: function () {} };
  };
  wx.loadSubpackage = function (opt) {
    opt = opt || {};
    var task = {
      onProgressUpdate: function (fn) { try { fn({ progress: 100, totalBytesWritten: 0, totalBytesExpectedToWrite: 0 }); } catch (e) {} },
      abort: function () {}
    };
    var rel = 'subpackages/' + opt.name + '/game.js';
    try {
      if (headSync(BASE + rel)) window.require(rel);
      else {
        console.log('[lc] 分包文件缺失，已为空包降级：' + opt.name);
        if (!modules[rel]) modules[rel] = { factory: null, loaded: true, exports: {} };
        var sys = window.System;
        if (sys && sys.register) {
          var sn = String(opt.name);
          try {
            sys.register('chunks:///_virtual/' + sn, [], function () { return { execute: function () {} }; });
            sys.register('virtual:///prerequisite-imports/' + sn, ['chunks:///_virtual/' + sn], function (e, r) {
              return { setters: [function (r) { var t = {}; for (var u in r) if (u !== 'default' && u !== '__esModule') t[u] = r[u]; e(t); }], execute: function () {} };
            });
          } catch (ee) { console.warn('[lc] 空分包注册失败', sn, ee && ee.message); }
        }
      }
      opt.success && opt.success({ errMsg: 'loadSubpackage:ok' });
    } catch (e) { opt.fail && opt.fail({ errMsg: e.message }); }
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
  // 广告：本环境没有微信广告能力，用本地模拟实现替代（不能返回 null）。
  // 游戏侧链路是 show(cb) -> ad.load() -> onLoad -> ad.show() -> onClose -> cb.success()，
  // 若返回 null 则 load()/show() 抛错、奖励回调永不触发，按钮一直等回调就表现为卡死。
  (function () {
    var LCN = window.__LCN__ || null;
    var doc = (LCN && LCN.doc) || document;
    var de = (LCN && LCN.de) || doc.documentElement;
    var mk = (LCN && LCN.create) || function (tag) { return doc.createElement(tag); };
    // game.js 会把 document.documentElement 换成模拟对象，必须用启动时保存的原生 LCN.de 挂载，
    // 否则广告层不会进入真实 DOM，跳过/放弃按钮也就点不到。
    var append = (LCN && LCN.appendToDe) || function (el) { de.appendChild(el); };
    var bind = (LCN && LCN.on) || EventTarget.prototype.addEventListener;

    var adPlaying = false;
    var activeWrap = null;

    // 全屏模拟广告层：默认 2 秒自动看完并回调 isEnded=true，也可点“跳过/放弃”提前结束（不发奖励）
    function playOverlay(onFinish) {
      // 若上次广告层意外被外部移除导致状态残留，自愈后允许再次播放
      if (adPlaying && (!activeWrap || !activeWrap.parentNode)) { adPlaying = false; activeWrap = null; }
      if (adPlaying) { onFinish(true); return; }
      adPlaying = true;
      var wrap = mk('div');
      wrap.setAttribute('data-lcn-ad', '1');
      wrap.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483002;' +
        'background:rgba(4,8,18,.94);display:flex;flex-direction:column;align-items:center;justify-content:center;' +
        'gap:8px;color:#e8f4ff;touch-action:none;user-select:none;' +
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;text-align:center;';
      var t1 = mk('div');
      t1.textContent = '模拟激励视频播放中';
      t1.style.cssText = 'font-size:16px;font-weight:700;letter-spacing:1px;';
      var cnt = mk('div');
      cnt.textContent = '2';
      cnt.style.cssText = 'font-size:40px;font-weight:800;color:#00c8ff;line-height:1.2;';
      var t2 = mk('div');
      t2.textContent = '播放结束后自动发放奖励';
      t2.style.cssText = 'font-size:12px;color:#9fb3cc;';
      var skip = mk('div');
      skip.textContent = '跳过（放弃奖励）';
      skip.style.cssText = 'margin-top:8px;padding:10px 22px;border:1px solid rgba(255,255,255,.45);' +
        'border-radius:999px;font-size:13px;color:#e8f4ff;cursor:pointer;pointer-events:auto;';
      wrap.appendChild(t1);
      wrap.appendChild(cnt);
      wrap.appendChild(t2);
      wrap.appendChild(skip);
      append(wrap);
      activeWrap = wrap;

      var left = 2;
      var done = false;
      function finish(isEnded) {
        if (done) return;
        done = true;
        try { clearInterval(timer); } catch (e) {}
        adPlaying = false;
        activeWrap = null;
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
        onFinish(isEnded);
      }
      var timer = setInterval(function () {
        left--;
        cnt.textContent = String(left > 0 ? left : 0);
        if (left <= 0) finish(true);
      }, 1000);

      // 触屏上 wrap 的 touchstart preventDefault 会抑制 click 合成，
      // 因此对跳过按钮同时绑定 touchend 与 click，并阻止冒泡到 wrap 的拦截。
      function onSkip(e) {
        if (e && e.preventDefault) e.preventDefault();
        if (e && e.stopPropagation) e.stopPropagation();
        finish(false);
      }
      bind.call(skip, 'touchstart', function (e) {
        if (e && e.stopPropagation) e.stopPropagation();
      });
      bind.call(skip, 'touchend', onSkip);
      bind.call(skip, 'click', onSkip);
      bind.call(wrap, 'touchstart', function (e) {
        if (e && e.target !== skip && e.preventDefault) e.preventDefault();
      });
    }

    function createAdMock(cfg) {
      var loadCbs = [];
      var errorCbs = [];
      var closeCbs = [];
      var loaded = false;
      var showing = false;
      function fire(list, arg) {
        for (var i = 0; i < list.length; i++) {
          try { list[i](arg); } catch (e) { console.warn('[wx-runtime] ad callback error', e); }
        }
      }
      function off(list, cb) {
        var i = list.indexOf(cb);
        if (i >= 0) list.splice(i, 1);
      }
      return {
        adUnitId: (cfg && (cfg.adUnitId || cfg.posId)) || '',
        posId: (cfg && (cfg.posId || cfg.adUnitId)) || '',
        style: { top: 0, left: 0, width: 0, height: 0, realWidth: 0, realHeight: 0 },
        load: function () {
          return new Promise(function (resolve) {
            setTimeout(function () {
              loaded = true;
              fire(loadCbs, {});
              resolve({});
            }, 50);
          });
        },
        show: function () {
          return new Promise(function (resolve) {
            if (showing) { resolve({}); return; }
            showing = true;
            playOverlay(function (isEnded) {
              showing = false;
              resolve({});
              fire(closeCbs, { isEnded: isEnded });
            });
          });
        },
        hide: function () {},
        destroy: function () { loadCbs.length = 0; errorCbs.length = 0; closeCbs.length = 0; },
        onLoad: function (cb) { if (typeof cb === 'function') { loadCbs.push(cb); if (loaded) setTimeout(function () { cb({}); }, 0); } },
        offLoad: function (cb) { off(loadCbs, cb); },
        onError: function (cb) { if (typeof cb === 'function') errorCbs.push(cb); },
        offError: function (cb) { off(errorCbs, cb); },
        onClose: function (cb) { if (typeof cb === 'function') closeCbs.push(cb); },
        offClose: function (cb) { off(closeCbs, cb); }
      };
    }

    // 供运行时补丁统一接管激励广告点位（如主页顶部体力按钮），复用同一套 2 秒模拟广告层
    window.__LC_PLAY_MOCK_AD__ = playOverlay;
    wx.createRewardedVideoAd = function (cfg) { return createAdMock(cfg); };
    wx.createInterstitialAd = function (cfg) {
      var ad = createAdMock(cfg);
      // 插屏广告不打断游戏：直接视为已展示并关闭
      ad.show = function () {
        return new Promise(function (resolve) {
          setTimeout(function () { resolve({}); }, 0);
        });
      };
      return ad;
    };
    wx.createBannerAd = function (cfg) {
      var ad = createAdMock(cfg);
      ad.show = function () { return new Promise(function (resolve) { resolve({}); }); };
      return ad;
    };
    // 游戏侧会读 .isInMask 判断是否处于直投广告遮罩，返回 null 会抛错
    wx.getDirectAdStatusSync = function () { return { isInMask: false, status: 0, code: 0 }; };
  })();
  wx.showModal = function (opt) { opt && opt.success && opt.success({ confirm: true, cancel: false }); };
  wx.getClipboardData = function (opt) { opt && opt.success && opt.success({ data: '' }); };
  wx.getSetting = function (opt) { opt && opt.success && opt.success({ authSetting: {} }); };
  wx.authorize = function (opt) { opt && opt.success && opt.success(); };
  wx.login = function (opt) { opt && opt.success && opt.success({ code: 'local' }); };
  wx.onShow = function (cb) { onEvent('onShow', cb); };
  wx.onHide = function (cb) { onEvent('onHide', cb); };
  wx.onAppShow = wx.onShow;
  wx.onAppHide = wx.onHide;
  wx.offShow = function (cb) { offEvent('onShow', cb); };
  wx.offHide = function (cb) { offEvent('onHide', cb); };
  wx.offAppShow = wx.offShow;
  wx.offAppHide = wx.offHide;
  wx.onError = function (cb) { onEvent('onError', cb); };
  wx.offError = function (cb) { offEvent('onError', cb); };
  wx.onShareAppMessage = function (cb) { onEvent('onShareAppMessage', cb); };
  wx.offShareAppMessage = function (cb) { offEvent('onShareAppMessage', cb); };
  wx.onShareTimeline = function (cb) { onEvent('onShareTimeline', cb); };
  wx.offShareTimeline = function (cb) { offEvent('onShareTimeline', cb); };
  wx.onMemoryWarning = function (cb) { onEvent('onMemoryWarning', cb); };
  wx.onWindowResize = function (cb) { onEvent('onWindowResize', cb); };
  wx.offWindowResize = function (cb) { offEvent('onWindowResize', cb); };
  wx.onUserCaptureScreen = function (cb) { onEvent('onUserCaptureScreen', cb); };
  wx.onAppLovinSdk = undefined;
  wx.canIUse = function () { return true; };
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
