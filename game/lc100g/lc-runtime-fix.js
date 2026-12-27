/*! 连闯100关 · 浏览器运行时补丁：全量预解码音频、触控真实 rect、渲染像素比上限与视口同步。
    加载顺序：wx-runtime.js → audio-manifest.js → 本文件 → game.js → index.html 尾部启动预加载并调用 __LC_APPLY_PERF__。 */
(function () {
  'use strict';
  var WIN = window, DOC = document;
  // 必须在 game.js 覆写 document.createElement 之前留存原生方法，否则创建 <audio> 会递归爆栈
  var nativeCreateElement = Document.prototype.createElement;
  var nativeGetElementsByTagName = Document.prototype.getElementsByTagName;
  var wx = WIN.wx;
  if (!wx) return;
  var nativeRect = WIN.__LCN__ && WIN.__LCN__.nativeRect;
  var scriptEl = DOC.currentScript;
  var BASE = scriptEl && scriptEl.src
    ? scriptEl.src.slice(0, scriptEl.src.lastIndexOf('/') + 1)
    : location.href.slice(0, location.href.lastIndexOf('/') + 1);

  // 1) 触控坐标：wx-runtime.js 的 toTouch 读取 canvas.getBoundingClientRect()，
  //    而 game.js 的微信适配层会把它覆写成忽略 CSS 缩放与 left/top 偏移的假值，
  //    导致安卓 Edge 等浏览器「画面小一圈、触控点偏下」。这里恢复原生真实 rect。
  function restoreRect() {
    var cv = WIN.canvas || DOC.getElementById('game-canvas');
    if (cv && nativeRect) {
      try { cv.getBoundingClientRect = function () { return nativeRect.call(cv); }; } catch (e) {}
    }
  }
  WIN.__LC_RESTORE_RECT__ = restoreRect;
  restoreRect();

  // 2) 音频：进入游戏加载阶段把全部 85 个 mp3 一次性 fetch + 解码为 AudioBuffer 常驻缓存，
  //    play() 命中后同步 AudioBufferSourceNode.start()，消除首次触发时的 fetch/decode 延迟；
  //    stop 只停当前音源、不清缓存，保证退出战斗立即静音且后续音效零延迟；
  //    退出到目录页或启动另一个游戏时 __LC_RELEASE_ALL_AUDIO__ 清空缓存并关闭 AudioContext，
  //    避免 PCM 常驻门户内存；解码失败时回退 <audio> 元素。
  var audioContexts = [];
  var AudioCtor = WIN.AudioContext || WIN.webkitAudioContext;
  var actx = null;
  var gestureUnlocked = false;
  function audioCtx() {
    if (!AudioCtor) return null;
    try {
      if (!actx || actx.state === 'closed') actx = new AudioCtor();
      // 仅在用户手势之后 resume，避免加载阶段反复触发浏览器自动播放警告
      if (gestureUnlocked && actx.state === 'suspended') actx.resume().catch(function () {});
      return actx;
    } catch (e) { return null; }
  }
  // 移动端首次用户手势解锁 AudioContext
  ['touchstart', 'mousedown', 'pointerdown', 'keydown'].forEach(function (ev) {
    WIN.addEventListener(ev, function () { gestureUnlocked = true; audioCtx(); }, { passive: true });
  });

  var bufferCache = Object.create(null);   // url -> Promise<AudioBuffer|null>
  var readyBuffers = Object.create(null);  // url -> AudioBuffer（预解码完成，可同步起播）
  var preloadStatus = { total: 0, done: 0, failed: 0, pcmBytes: 0, started: false, finished: false, elapsedMs: 0 };
  try {
    Object.defineProperty(WIN, '__LC_AUDIO_STATUS__', {
      get: function () { return preloadStatus; }, configurable: true
    });
  } catch (e) { WIN.__LC_AUDIO_STATUS__ = preloadStatus; }
  function resolveAudioSrc(src) {
    var s = String(src || '');
    if (!s) return '';
    if (s.charAt(0) !== '/' && !/^(https?:|data:|blob:|wxfile:)/i.test(s)) {
      return /^[^/]+\/(native|import)\//.test(s) ? BASE + 'assets/' + s : BASE + s;
    }
    return s;
  }
  function getBuffer(url) {
    if (readyBuffers[url]) return Promise.resolve(readyBuffers[url]);
    if (bufferCache[url]) return bufferCache[url];
    var p = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('audio http ' + r.status);
      return r.arrayBuffer();
    }).then(function (ab) {
      var c = audioCtx();
      return c ? c.decodeAudioData(ab) : null;
    }).then(function (buf) {
      if (buf) readyBuffers[url] = buf;
      return buf;
    }).catch(function () { return null; });
    bufferCache[url] = p;
    return p;
  }

  // 全量预加载：6 并发、单文件 8s 超时、每个完成后让出主线程，避免长任务卡住加载界面
  function preloadAllAudio(list, onProgress) {
    if (preloadStatus.started) return Promise.resolve(preloadStatus);
    preloadStatus.started = true;
    var t0 = Date.now();
    var seen = Object.create(null), urls = [];
    (list || []).forEach(function (item) {
      var u = resolveAudioSrc(item);
      if (u && !seen[u]) { seen[u] = 1; urls.push(u); }
    });
    preloadStatus.total = urls.length;
    var idx = 0, done = 0, failed = 0, pcmBytes = 0;
    return new Promise(function (resolve) {
      function finish() {
        preloadStatus.done = done;
        preloadStatus.failed = failed;
        preloadStatus.pcmBytes = pcmBytes;
        preloadStatus.finished = true;
        preloadStatus.elapsedMs = Date.now() - t0;
        WIN.__LC_AUDIO_PRELOAD_DONE__ = true;
        resolve(preloadStatus);
      }
      if (!urls.length || !AudioCtor) { finish(); return; }
      function next() {
        if (idx >= urls.length) {
          if (done + failed >= urls.length) finish();
          return;
        }
        var url = urls[idx++];
        var timer = null;
        var task = fetch(url).then(function (r) {
          if (!r.ok) throw new Error('audio http ' + r.status);
          return r.arrayBuffer();
        }).then(function (ab) {
          var c = audioCtx();
          if (!c) throw new Error('no AudioContext');
          return c.decodeAudioData(ab);
        }).then(function (buf) {
          if (buf && buf.duration > 0) {
            readyBuffers[url] = buf;
            bufferCache[url] = Promise.resolve(buf);
            pcmBytes += Math.round(buf.length * buf.numberOfChannels * 4);
          } else throw new Error('empty audio buffer');
        }).catch(function () { failed++; });
        var guard = new Promise(function (r) { timer = setTimeout(r, 8000); });
        Promise.race([task, guard]).then(function () {
          if (timer) clearTimeout(timer);
          done++;
          preloadStatus.done = done;
          preloadStatus.failed = failed;
          try { onProgress && onProgress(done, urls.length, failed); } catch (e) {}
          setTimeout(next, 0);
        });
      }
      for (var i = 0; i < Math.min(6, urls.length); i++) next();
    });
  }

  function stopAllAudio() {
    for (var i = 0; i < audioContexts.length; i++) {
      try { audioContexts[i].stop(); } catch (e) {}
    }
    try {
      // 仅暂停原生 <audio>，不清空 src，避免破坏已加载资源
      var els = nativeGetElementsByTagName.call(DOC, 'audio');
      for (var j = 0; j < els.length; j++) {
        try { els[j].pause(); } catch (e) {}
      }
    } catch (e) {}
  }
  // 释放全部解码缓存与音频上下文：仅在回到目录页 / 切换游戏 / 页面卸载时调用
  function releaseAllAudio() {
    stopAllAudio();
    readyBuffers = Object.create(null);
    bufferCache = Object.create(null);
    if (actx) {
      try { actx.close(); } catch (e) {}
      actx = null;
    }
    try {
      var els = nativeGetElementsByTagName.call(DOC, 'audio');
      for (var i = 0; i < els.length; i++) {
        try { els[i].removeAttribute('src'); els[i].load(); } catch (e) {}
      }
    } catch (e) {}
    preloadStatus.started = false;
    preloadStatus.finished = false;
    preloadStatus.total = 0;
    preloadStatus.done = 0;
    preloadStatus.failed = 0;
    preloadStatus.pcmBytes = 0;
    preloadStatus.elapsedMs = 0;
    WIN.__LC_AUDIO_PRELOAD_DONE__ = false;
    WIN.__LC_AUDIO_RELEASED__ = (WIN.__LC_AUDIO_RELEASED__ || 0) + 1;
  }
  WIN.__LC_STOP_ALL_AUDIO__ = stopAllAudio;
  WIN.__LC_PRELOAD_ALL_AUDIO__ = preloadAllAudio;
  WIN.__LC_RELEASE_ALL_AUDIO__ = releaseAllAudio;
  WIN.addEventListener('pagehide', releaseAllAudio);
  // 门户卸载 iframe 或切换游戏时主动发消息通知释放
  if (WIN.__LCN__ && WIN.__LCN__.on) {
    try {
      WIN.__LCN__.on.call(WIN, 'message', function (e) {
        if (e && e.data && e.data.type === 'portal:release-audio') releaseAllAudio();
      });
    } catch (e) {}
  }

  function createAudio() {
    var fallback = null; // 仅在 Web Audio 不可用或解码失败时创建 <audio>
    var state = {
      src: '', autoplay: false, loop: false, volume: 1, duration: 0, paused: true,
      buffer: null, source: null, gain: null, startedAt: 0, offset: 0, gen: 0,
      playing: false
    };
    var ctxEvents = { play: [], pause: [], stop: [], canplay: [], ended: [], error: [], loaded: [] };
    function fire(ev) {
      (ctxEvents[ev] || []).slice().forEach(function (cb) { try { cb(); } catch (e) {} });
    }
    function nowTime() {
      var c = audioCtx();
      if (!state.playing || !c) return state.offset;
      var t = state.offset + (c.currentTime - state.startedAt);
      return state.loop && state.duration ? t % state.duration : t;
    }
    function stopSource() {
      if (state.source) {
        try { state.source.onended = null; state.source.stop(0); } catch (e) {}
        try { state.source.disconnect(); } catch (e) {}
        state.source = null;
      }
      if (state.gain) {
        try { state.gain.disconnect(); } catch (e) {}
        state.gain = null;
      }
    }
    function startBuffer(buf, t) {
      var c = audioCtx();
      if (!c || !buf) return false;
      stopSource();
      try {
        var srcNode = c.createBufferSource();
        var gainNode = c.createGain();
        srcNode.buffer = buf;
        srcNode.loop = !!state.loop;
        gainNode.gain.value = state.volume;
        srcNode.connect(gainNode);
        gainNode.connect(c.destination);
        var pos = buf.duration > 0 ? (t % buf.duration) : 0;
        srcNode.start(0, pos);
        state.source = srcNode;
        state.gain = gainNode;
        state.buffer = buf;
        state.duration = buf.duration || 0;
        state.offset = pos;
        state.startedAt = c.currentTime;
        state.playing = true;
        state.paused = false;
        srcNode.onended = function () {
          if (state.source !== srcNode || state.loop) return;
          state.playing = false;
          state.paused = true;
          state.offset = 0;
          state.source = null;
          fire('ended');
        };
        fire('canplay');
        return true;
      } catch (e) { return false; }
    }

    // 回退 <audio>：保留 src，避免重复 load
    function fallbackPlay(url) {
      if (!fallback) {
        fallback = nativeCreateElement.call(DOC, 'audio');
        fallback.preload = 'auto';
      }
      if (url && fallback.getAttribute('src') !== url) {
        fallback.setAttribute('src', url);
        fallback.load();
      }
      try { fallback.currentTime = state.offset; } catch (e) {}
      fallback.volume = state.volume;
      fallback.loop = !!state.loop;
      var p = fallback.play();
      if (p && p.catch) p.catch(function () {});
    }
    function fallbackStop(clearSrc) {
      if (!fallback) return;
      try { fallback.pause(); } catch (e) {}
      try { fallback.currentTime = 0; } catch (e) {}
      if (clearSrc) {
        try { fallback.removeAttribute('src'); fallback.load(); } catch (e) {}
      }
    }

    var ctx = {
      src: '', autoplay: false, loop: false, volume: 1, duration: 0, paused: true,
      play: function () {
        var url = resolveAudioSrc(ctx.src);
        state.gen++;
        var gen = state.gen;
        if (!url) return;
        var t = state.offset || 0;
        // 预解码缓存命中时同步起播，零延迟（连 Promise 微任务都不经过）
        var hit = readyBuffers[url];
        if (hit) {
          if (!startBuffer(hit, t)) { state.playing = false; fallbackPlay(url); }
        } else if (bufferCache[url]) {
          bufferCache[url].then(function (buf) {
            if (gen !== state.gen || !buf) return;
            if (!startBuffer(buf, t)) { state.playing = false; fallbackPlay(url); }
          });
        } else if (audioCtx()) {
          getBuffer(url).then(function (buf) {
            if (gen !== state.gen) return;
            if (buf) startBuffer(buf, t);
            else { state.playing = false; fallbackPlay(url); }
          });
        } else {
          fallbackPlay(url);
          state.playing = false;
        }
        state.paused = false;
        fire('play');
      },
      pause: function () {
        state.gen++;
        state.offset = nowTime();
        state.playing = false;
        state.paused = true;
        stopSource();
        if (fallback) { try { fallback.pause(); } catch (e) {} }
        fire('pause');
      },
      stop: function () {
        state.gen++;
        state.offset = 0;
        state.playing = false;
        state.paused = true;
        stopSource();
        fallbackStop(false);
        fire('stop');
      },
      seek: function (t) {
        state.offset = Math.max(0, Number(t) || 0);
        if (fallback) { try { fallback.currentTime = state.offset; } catch (e) {} }
        if (state.playing && state.buffer) startBuffer(state.buffer, state.offset);
      },
      destroy: function () {
        ctx.stop();
        var idx = audioContexts.indexOf(ctx);
        if (idx >= 0) audioContexts.splice(idx, 1);
      },
      onPlay: function (cb) { if (typeof cb === 'function') ctxEvents.play.push(cb); },
      onPause: function (cb) { if (typeof cb === 'function') ctxEvents.pause.push(cb); },
      onStop: function (cb) { if (typeof cb === 'function') ctxEvents.stop.push(cb); },
      onEnded: function (cb) { if (typeof cb === 'function') ctxEvents.ended.push(cb); },
      onError: function (cb) { if (typeof cb === 'function') ctxEvents.error.push(cb); },
      onCanplay: function (cb) { if (typeof cb === 'function') ctxEvents.canplay.push(cb); },
      onLoaded: function (cb) { if (typeof cb === 'function') ctxEvents.loaded.push(cb); },
      onWaiting: function () {},
      offPlay: function (cb) { ctxEvents.play = ctxEvents.play.filter(function (f) { return f !== cb; }); },
      offPause: function (cb) { ctxEvents.pause = ctxEvents.pause.filter(function (f) { return f !== cb; }); },
      offStop: function (cb) { ctxEvents.stop = ctxEvents.stop.filter(function (f) { return f !== cb; }); },
      offCanplay: function (cb) { ctxEvents.canplay = ctxEvents.canplay.filter(function (f) { return f !== cb; }); },
      offEnded: function (cb) { ctxEvents.ended = ctxEvents.ended.filter(function (f) { return f !== cb; }); },
      offError: function (cb) { ctxEvents.error = ctxEvents.error.filter(function (f) { return f !== cb; }); },
      offLoaded: function (cb) { ctxEvents.loaded = ctxEvents.loaded.filter(function (f) { return f !== cb; }); },
      offSeeked: function () {},
      offSeeking: function () {},
      onSeeked: function () {},
      onSeeking: function () {},
      onTimeUpdate: function () {},
      offTimeUpdate: function () {}
    };
    Object.defineProperty(ctx, 'currentTime', {
      get: function () { return (fallback && !state.playing) ? (fallback.currentTime || 0) : nowTime(); },
      set: function (t) { ctx.seek(t); },
      configurable: true
    });
    audioContexts.push(ctx);
    return ctx;
  }
  wx.createInnerAudioContext = createAudio;
  wx.createAudioContext = createAudio;

  // 3) 渲染像素比：wx-runtime.js 会先乘一次 dpr，game.js 又乘一次 systemInfo.devicePixelRatio，
  //    安卓 dpr=3 时产生 9 倍像素量导致明显卡顿。统一限制为 2x，并在 game.js 之后重置画布分辨率。
  var origInfo = wx.getSystemInfoSync;
  wx.getSystemInfoSync = function () {
    var info = origInfo.apply(this, arguments);
    info.pixelRatio = Math.min(info.pixelRatio || 1, 2);
    info.devicePixelRatio = Math.min(info.devicePixelRatio || 1, 2);
    return info;
  };
  WIN.__LC_APPLY_PERF__ = function () {
    var cv = WIN.canvas || DOC.getElementById('game-canvas');
    var vp = WIN.__LC_VIEWPORT__;
    var vw = vp ? vp.vw : WIN.innerWidth;
    var vh = vp ? vp.vh : WIN.innerHeight;
    if (cv && vp) {
      var k = Math.min(WIN.devicePixelRatio || 1, 2);
      var w = Math.round(vw * k), h = Math.round(vh * k);
      if (!WIN.__LC_PERF_INIT__) {
        WIN.__LC_PERF_INIT__ = true;
        if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
        try {
          var cc = WIN.cc || (WIN.GameGlobal && WIN.GameGlobal.cc);
          if (cc && cc.view && cc.view.setDesignResolutionSize) {
            var d = cc.view.getDesignResolutionSize();
            cc.view.setDesignResolutionSize(d.width, d.height, cc.ResolutionPolicy.FIXED_WIDTH);
          } else if (cc && cc.view && cc.view.resize) {
            cc.view.resize(w, h);
          }
        } catch (e) {}
      }
      // 视口后续变化（安卓 Edge 地址栏收起/展开、旋屏）时保持画布像素与引擎 view 一致，
      // 由 CSS 铺满容器 + wx-runtime.js 的 toTouch 按 canvas.width / rect.width 自适应换算，
      // 避免单独改像素尺寸导致引擎 view 与触控坐标脱节。
    }
    restoreRect();
  };
})();
