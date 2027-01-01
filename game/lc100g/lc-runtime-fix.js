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
  //    按 __LC_AUDIO_POLICY__ 分级：英雄技能 / 开场 / 结束 / BGM 不排队直接播放，
  //    小兵音频限流且低权重优先丢弃，其余音效中等权重；不设等待队列、不全局顶替；
  //    切换画面时 __LC_END_AUDIO_ON_SCENE_CHANGE__ 立即结束所有音源（含关键音），
  //    退出到目录页或启动另一个游戏时 __LC_RELEASE_ALL_AUDIO__ 清空缓存并关闭 AudioContext；
  //    解码失败时回退 <audio> 元素。
  var audioContexts = [];
  var policy = WIN.__LC_AUDIO_POLICY__ || { high: [], low: [], limits: {} };
  var LIMITS = policy.limits || {};
  if (LIMITS.high == null) LIMITS.high = 6;
  if (LIMITS.normal == null) LIMITS.normal = 4;
  if (LIMITS.low == null) LIMITS.low = 3;
  if (LIMITS.total == null) LIMITS.total = 8;
  if (LIMITS.sceneSuppressLowMs == null) LIMITS.sceneSuppressLowMs = 600;
  var highSet = Object.create(null), lowSet = Object.create(null);
  (function () {
    function abs(u) {
      var s = String(u || '');
      if (!s) return '';
      if (s.charAt(0) !== '/' && !/^(https?:|data:|blob:|wxfile:)/i.test(s)) {
        return /^[^/]+\/(native|import)\//.test(s) ? BASE + 'assets/' + s : BASE + s;
      }
      return s;
    }
    (policy.high || []).forEach(function (u) { highSet[u] = 1; highSet[abs(u)] = 1; });
    (policy.low || []).forEach(function (u) { lowSet[u] = 1; lowSet[abs(u)] = 1; });
  })();
  function audioClass(url) {
    var s = String(url || '').split('?')[0];
    if (highSet[s] || /\/gameSkill\/native\//.test(s) || /battleStart|gameSucc|gameFail|bgm/i.test(s)) return 'high';
    if (lowSet[s] || /\/gameSoldier\/native\//.test(s)) return 'low';
    return 'normal';
  }
  // 活跃音源登记表：只记录当前正在发声的 AudioBufferSourceNode，不排队等待
  var activeVoices = [];
  var sceneGen = 0;
  var suppressLowUntil = 0;
  var policyStats = {
    started: 0, blocked: 0, evicted: 0, sceneStops: 0,
    active: 0, byClass: { high: 0, normal: 0, low: 0 }
  };
  try {
    Object.defineProperty(WIN, '__LC_AUDIO_POLICY_STATUS__', {
      get: function () {
        var c = { high: 0, normal: 0, low: 0 };
        for (var i = 0; i < activeVoices.length; i++) {
          if (activeVoices[i].alive) c[activeVoices[i].cls]++;
        }
        policyStats.active = c.high + c.normal + c.low;
        policyStats.byClass = c;
        return policyStats;
      }, configurable: true
    });
  } catch (e) { WIN.__LC_AUDIO_POLICY_STATUS__ = policyStats; }
  function unregisterVoice(ctx) {
    for (var i = 0; i < activeVoices.length; i++) {
      if (activeVoices[i].ctx === ctx) activeVoices[i].alive = false;
    }
  }
  function evictOldest(cls) {
    for (var i = 0; i < activeVoices.length; i++) {
      var v = activeVoices[i];
      if (v.alive && v.cls === cls) {
        v.alive = false;
        try { v.stop(); } catch (e) {}
        policyStats.evicted++;
        return true;
      }
    }
    return false;
  }
  function voiceCounts() {
    var c = { high: 0, normal: 0, low: 0 };
    for (var i = 0; i < activeVoices.length; i++) {
      if (activeVoices[i].alive) c[activeVoices[i].cls]++;
    }
    return c;
  }
  // 准入判定：high 直接起播且绝不淘汰 high；low/normal 达上限直接丢弃（不排队），
  // 仅在总活跃触顶时按 low → normal 顺序淘汰最旧的一条，避免新音频完全顶掉旧音频。
  function canStart(cls) {
    if (cls === 'low' && Date.now() < suppressLowUntil) { policyStats.blocked++; return false; }
    var c = voiceCounts(), total = c.high + c.normal + c.low;
    if (cls === 'high') {
      while (total >= LIMITS.total) {
        if (evictOldest('low')) { c = voiceCounts(); total = c.high + c.normal + c.low; continue; }
        if (evictOldest('normal')) { c = voiceCounts(); total = c.high + c.normal + c.low; continue; }
        break;
      }
      return true;
    }
    if (cls === 'normal' && c.normal >= LIMITS.normal) { policyStats.blocked++; return false; }
    if (cls === 'low' && c.low >= LIMITS.low) { policyStats.blocked++; return false; }
    if (total >= LIMITS.total) {
      if (!evictOldest('low') && !(cls === 'normal' && evictOldest('normal'))) {
        policyStats.blocked++;
        return false;
      }
    }
    return true;
  }
  function registerVoice(ctx, cls, url, stop) {
    activeVoices.push({ ctx: ctx, cls: cls, url: url, stop: stop, startedAt: Date.now(), alive: true });
    policyStats.started++;
  }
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
    for (var i = 0; i < activeVoices.length; i++) activeVoices[i].alive = false;
    activeVoices.length = 0;
    for (var k = 0; k < audioContexts.length; k++) {
      try { audioContexts[k].stop(); } catch (e) {}
    }
    try {
      // 仅暂停原生 <audio>，不清空 src，避免破坏已加载资源
      var els = nativeGetElementsByTagName.call(DOC, 'audio');
      for (var j = 0; j < els.length; j++) {
        try { els[j].pause(); } catch (e) {}
      }
    } catch (e) {}
  }
  // 切换画面（主页↔战斗↔暂停↔结算）时立即结束所有音源与待播回调，
  // 不清解码缓存，新画面自行触发的音频（含开场/结束/BGM）仍可立即播放。
  function endAudioOnSceneChange() {
    sceneGen++;
    suppressLowUntil = Date.now() + LIMITS.sceneSuppressLowMs;
    stopAllAudio();
    policyStats.sceneStops++;
  }
  WIN.__LC_END_AUDIO_ON_SCENE_CHANGE__ = endAudioOnSceneChange;
  // 轻量画面切换巡检：只比对场景引用与画面级 UI 容器的 active 状态，不做全场景Sprite扫描，
  // 避免战斗结束瞬间停音滞后（原 1s 巡检会漏掉首秒残留音效）。
  (function () {
    var WATCH = ['homeUI', 'gamePauseUI', 'gameResultUI', 'battleUI', 'gameUI'];
    var lastScene = null, lastKey = '', inited = false;
    function signal() {
      var cc = WIN.cc || (WIN.GameGlobal && WIN.GameGlobal.cc);
      if (!cc || !cc.director || !cc.director.getScene) return null;
      var sc = cc.director.getScene();
      if (!sc) return null;
      var found = {};
      function walk(n, d) {
        if (!n || d > 8) return;
        if (WATCH.indexOf(n.name) >= 0) found[n.name] = !!n.activeInHierarchy;
        var ch = n.children;
        if (ch) for (var i = 0; i < ch.length; i++) walk(ch[i], d + 1);
      }
      walk(sc, 0);
      var keys = Object.keys(found).sort(), arr = [];
      for (var j = 0; j < keys.length; j++) arr.push(keys[j] + ':' + (found[keys[j]] ? 1 : 0));
      return { scene: sc, key: arr.join(',') };
    }
    setInterval(function () {
      var s = signal();
      if (!s) return;
      if (!inited) { inited = true; lastScene = s.scene; lastKey = s.key; return; }
      if (s.scene !== lastScene || s.key !== lastKey) {
        lastScene = s.scene;
        lastKey = s.key;
        endAudioOnSceneChange();
      }
    }, 200);
  })();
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
    var bornScene = sceneGen;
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
      unregisterVoice(ctx);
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
    function startBuffer(buf, t, url) {
      var c = audioCtx();
      if (!c || !buf) return false;
      var cls = audioClass(url || state.url);
      if (!canStart(cls)) { stopSource(); state.playing = false; state.paused = true; return false; }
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
        state.url = url || state.url || '';
        state.duration = buf.duration || 0;
        state.offset = pos;
        state.startedAt = c.currentTime;
        state.playing = true;
        state.paused = false;
        registerVoice(ctx, cls, state.url, function () {
          stopSource();
          state.playing = false;
          state.paused = true;
        });
        srcNode.onended = function () {
          if (state.source !== srcNode || state.loop) return;
          unregisterVoice(ctx);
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

    // 回退 <audio>：保留 src，避免重复 load；同样受限流策略约束
    function fallbackPlay(url) {
      if (!canStart(audioClass(url))) return;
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

    // Cocos AudioPlayer.loadNative 的契约是「先 onCanplay，再设置 src，等 canplay 后才算加载完成」，
    // 否则每次播放都要等 8s 保护超时（结算音频因此滞后到战斗退出后才响）。
    // 这里在 src 赋值且缓存命中时同步 fire('canplay')，让 loadNative/loadOneShotAudio 立即 resolve。
    var srcUrl = '';
    var ctx = {
      src: '', autoplay: false, loop: false, paused: true,
      play: function () {
        // 场景切换前创建的短音效上下文，其异步回调若在切画面后才兑现，一律不再起播
        if (bornScene !== sceneGen && !state.loop) {
          state.playing = false;
          state.paused = true;
          return;
        }
        var url = resolveAudioSrc(ctx.src);
        state.gen++;
        var gen = state.gen, sg = sceneGen;
        if (!url) return;
        var t = state.offset || 0;
        // 预解码缓存命中时同步起播，零延迟（连 Promise 微任务都不经过）
        var hit = readyBuffers[url];
        if (hit) {
          if (!startBuffer(hit, t, url)) { state.playing = false; state.paused = true; }
        } else if (bufferCache[url]) {
          bufferCache[url].then(function (buf) {
            if (gen !== state.gen || sg !== sceneGen || !buf) return;
            if (!startBuffer(buf, t, url)) { state.playing = false; state.paused = true; }
          });
        } else if (audioCtx()) {
          getBuffer(url).then(function (buf) {
            if (gen !== state.gen || sg !== sceneGen) return;
            if (buf) startBuffer(buf, t, url);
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
    Object.defineProperty(ctx, 'duration', {
      get: function () { return state.duration || (fallback && fallback.duration) || 0; },
      configurable: true
    });
    Object.defineProperty(ctx, 'loop', {
      get: function () { return state.loop; },
      set: function (v) {
        state.loop = !!v;
        if (fallback) fallback.loop = state.loop;
        if (state.source) state.source.loop = state.loop;
      },
      configurable: true
    });
    // 音量开关/滑条设置后，rd.GameDataModel 会把系数乘到 ctx.volume；
    // 这里同步到 gainNode 与回退 <audio>，保证正在播放的音频也立即生效
    Object.defineProperty(ctx, 'volume', {
      get: function () { return state.volume; },
      set: function (v) {
        var n = Number(v);
        state.volume = isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
        if (state.gain) {
          try { state.gain.gain.value = state.volume; } catch (e) {}
        }
        if (fallback) {
          try { fallback.volume = state.volume; } catch (e) {}
        }
      },
      configurable: true
    });
    Object.defineProperty(ctx, 'src', {
      get: function () { return srcUrl; },
      set: function (v) {
        srcUrl = String(v || '');
        var url = resolveAudioSrc(srcUrl);
        if (!url) return;
        var hit = readyBuffers[url];
        if (hit) {
          state.duration = hit.duration || 0;
          fire('canplay');
          return;
        }
        var p = bufferCache[url] || getBuffer(url);
        p.then(function (buf) {
          if (srcUrl !== String(v || '') || !buf) return;
          state.duration = buf.duration || 0;
          fire('canplay');
        });
      },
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
    var changed = !WIN.__LC_PERF_INIT__ || WIN.__LC_LAST_VW__ !== vw || WIN.__LC_LAST_VH__ !== vh;
    if (cv && vp) {
      var k = Math.min(WIN.devicePixelRatio || 1, 2);
      var w = Math.round(vw * k), h = Math.round(vh * k);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    }
    if (changed) {
      WIN.__LC_PERF_INIT__ = true;
      WIN.__LC_LAST_VW__ = vw;
      WIN.__LC_LAST_VH__ = vh;
      // 引擎 screen.windowSize 每次实时读 wx.getSystemInfoSync()，触发 onWindowResize
      // 即可让 Cocos view 按新视口重新计算设计分辨率、visibleRect 与渲染管线尺寸，
      // 适配不同手机分辨率及运行期视口变化（非全屏、地址栏伸缩、旋屏），不锁定画面大小。
      try { WIN.__LC_EMIT_WINDOW_RESIZE__ && WIN.__LC_EMIT_WINDOW_RESIZE__(); } catch (e) {}
      try {
        var cc = WIN.cc || (WIN.GameGlobal && WIN.GameGlobal.cc);
        if (cc && cc.view && cc.view._updateAdaptResult && !WIN.__LC_EMIT_WINDOW_RESIZE__) {
          cc.view._updateAdaptResult(vw, vh);
        }
      } catch (e) {}
    }
    restoreRect();
  };

  // 4) 「载入中」转圈残留修复 + 主页离线无用模块隐藏：
  //    原游戏 showDialog(LOADING) 与 loadPrefab 并发未配对，且 _handleDialog 命中已有节点时
  //    用节点名而非完整弹窗名写入 _dialogDict，导致 hideDialog(LOADING) 找不到节点；
  //    过关反复 unloadAssets / 回主页并发弹窗放大竞态，表现为「一直载入中」。
  //    这里在 rd.UI 就绪后一次性收敛：剔除排名/广播类弹窗（保留幸运商店）、补齐字典键、加 5s 兜底清理，
  //    并隐藏主页离线无用的排名/微信入口。
  (function () {
    var LOADING = 'loading:prefabs/loadingUI';
    var SETTING = 'homeActivity:prefab/setUI';
    var RESTORE_ENERGY = 'homeActivity:prefab/restoreEnergyUI';
    var MAX_LOADING_MS = 5000;
    var patched = false, shownAt = 0;
    var HIDE_HOME = ['rankRoot', 'arenaRankingBtn', 'rankingBtn', 'gameClubBtn', 'inviteBtn', 'linkageBtn'];
    function log(level, tag, detail, ctx) {
      try { if (WIN.__LC_LOG__) WIN.__LC_LOG__(level, tag, detail, !!ctx); } catch (e) {}
    }
    function findChild(n, name, depth) {
      if (!n || depth > 12) return null;
      if (n.name === name) return n;
      var ch = n.children;
      if (ch) for (var i = 0; i < ch.length; i++) {
        var r = findChild(ch[i], name, depth + 1);
        if (r) return r;
      }
      return null;
    }
    function forceClean(U) {
      var d = U._dialogDict;
      if (!d) return;
      var node = d.get(LOADING) || d.get('loadingUI');
      if (node && node.parent) {
        try {
          var s = U._getDialogScript && U._getDialogScript(node);
          if (s && s.hide) s.hide();
        } catch (e) {}
        try { node.removeFromParent(); } catch (e) {}
      }
      d.delete(LOADING);
      d.delete('loadingUI');
      try { U._checkDialogSet && U._checkDialogSet.delete(LOADING); } catch (e) {}
      try {
        var k = U.showList && U.showList.indexOf(LOADING);
        if (k >= 0) U.showList.splice(k, 1);
      } catch (e) {}
      shownAt = 0;
      log('WARN', 'loadingUI', '超时强制清理载入中转圈');
    }
    // 主页齿轮「设置」按钮：原 setUI 位于缺失的 homeActivity 分包，点击后无任何反应，
    // 这里接管其 clickEvents 并直接打开原生设置面板（含日志开关与下载）。
    // 体力奖励：restoreEnergyUI 所在分包缺失，弹窗内「看广告」按钮的 success 回调随之丢失，
    // 之前只弹模拟广告却发空回调（广告能出但体力不涨）。这里按游戏自身数值体系补发体力：
    // gg.Value 值类型 104=energy、58=replyMaxEnergy，update(..., null, true) 为设置绝对值。
    var ENERGY_TYPE = 104, ENERGY_MAX_TYPE = 58;
    function grantRestoreEnergy() {
      try {
        var V = WIN.gg && WIN.gg.Value, R = WIN.rd;
        if (!V || typeof V.getCount !== 'function' || typeof V.update !== 'function') return false;
        var cur = Number(V.getCount(ENERGY_TYPE)) || 0;
        var max = Number(V.getCount(ENERGY_MAX_TYPE)) || 0;
        var add = max > 0 ? Math.min(Math.max(0, max - cur), 10) : 5;
        if (add <= 0) {
          try { R.UI && R.UI.showTipMessage && R.UI.showTipMessage('体力已满'); } catch (e) {}
          log('INFO', 'restoreEnergy', '体力已满，无需发放');
          return false;
        }
        V.update([{ valueType: ENERGY_TYPE, count: cur + add }], null, true);
        try { R.Event && R.Event.emit && R.Event.emit('FORCE_UPDATE_PROP', ENERGY_TYPE); } catch (e) {}
        try { R.UI && R.UI.showTipMessage && R.UI.showTipMessage('体力 +' + add); } catch (e) {}
        log('INFO', 'restoreEnergy', '发放体力 +' + add + '（' + cur + '→' +
          Number(V.getCount(ENERGY_TYPE)) + '，上限=' + max + '）');
        return true;
      } catch (e) { log('ERROR', 'restoreEnergy', String(e)); return false; }
    }
    function hookSetBtn(home) {
      var btn = findChild(home, 'setBtn', 0);
      if (!btn || btn.__lcSettingsHooked) return;
      btn.__lcSettingsHooked = true;
      try {
        var comp = btn.getComponent('cc.Button');
        if (comp) comp.clickEvents = [];
      } catch (e) {}
      try {
        btn.on('touch-end', function () {
          try { WIN.__LC_OPEN_SETTINGS__ && WIN.__LC_OPEN_SETTINGS__(); } catch (e) {}
        }, btn);
      } catch (e) {}
      log('INFO', 'settings', '已接管主页设置按钮');
    }
    function install() {
      var rd = WIN.rd;
      if (patched || !rd || !rd.UI || !rd.UI._dialogDict) return;
      var U = rd.UI;
      patched = true;
      var oHandle = U._handleDialog;
      if (typeof oHandle === 'function') {
        U._handleDialog = function (node, fullName) {
          var r = oHandle.apply(this, arguments);
          try {
            if (fullName && node && node.name && fullName !== node.name) {
              if (node.name === 'loadingUI') node.__lcMountedAt = Date.now();
              this._dialogDict.set(fullName, node);
            }
          } catch (e) {}
          return r;
        };
      }
      var oShow = U.showDialog;
      if (typeof oShow === 'function') {
        U.showDialog = function (name) {
          // 兜底：任何路径请求缺失的 setUI 都改为打开本地设置面板，避免点设置卡「载入中」
          if (name === SETTING) {
            log('INFO', 'settings', '拦截缺失的 setUI 弹窗，打开本地设置面板');
            try { WIN.__LC_OPEN_SETTINGS__ && WIN.__LC_OPEN_SETTINGS__(); } catch (e) {}
            return Promise.resolve(null);
          }
          if (name === RESTORE_ENERGY) {
            // 恢复体力弹窗同样位于缺失的 homeActivity 分包：不让它卡「载入中」，
            // 改走本地模拟激励广告；看完由 success 真正写入体力数值（原来传的是空回调）。
            log('INFO', 'restoreEnergy', '拦截缺失的 restoreEnergyUI 弹窗，改走本地模拟激励广告');
            try {
              var V = WIN.gg && WIN.gg.Value;
              var cur = V && typeof V.getCount === 'function' ? Number(V.getCount(ENERGY_TYPE)) || 0 : 0;
              var max = V && typeof V.getCount === 'function' ? Number(V.getCount(ENERGY_MAX_TYPE)) || 0 : 0;
              if (max > 0 && cur >= max) {
                try { WIN.rd.UI && WIN.rd.UI.showTipMessage && WIN.rd.UI.showTipMessage('体力已满'); } catch (e) {}
                log('INFO', 'restoreEnergy', '体力已满，跳过广告');
                return Promise.resolve(null);
              }
              if (WIN.rd && WIN.rd.Ads && WIN.rd.Ads.showRewardAd) {
                WIN.rd.Ads.showRewardAd({
                  success: function () { grantRestoreEnergy(); },
                  fail: function () { log('INFO', 'restoreEnergy', '放弃激励，不发放体力'); }
                }, 'restoreEnergy');
              }
            } catch (e) { log('ERROR', 'restoreEnergy', String(e)); }
            return Promise.resolve(null);
          }
          if (name === LOADING) { shownAt = Date.now(); log('INFO', 'loadingUI', 'showDialog(LOADING)'); }
          else log('DEBUG', 'UI.show', String(name));
          return oShow.apply(this, arguments);
        };
      }
      var oHide = U.hideDialog;
      if (typeof oHide === 'function') {
        U.hideDialog = function (name) {
          if (name === LOADING) { shownAt = 0; log('INFO', 'loadingUI', 'hideDialog(LOADING)'); }
          else log('DEBUG', 'UI.hide', String(name));
          return oHide.apply(this, arguments);
        };
      }
      var oClear = U.clearDialog;
      if (typeof oClear === 'function') {
        U.clearDialog = function () {
          shownAt = 0;
          log('DEBUG', 'UI.clear', 'clearDialog');
          return oClear.apply(this, arguments);
        };
      }
      // 低频链路追踪：仅日志开启时写入，关闭时 __LC_LOG__ 直接返回
      function trace(obj, key, tag) {
        if (!obj || typeof obj[key] !== 'function') return;
        var o = obj[key];
        obj[key] = function () {
          var a0 = arguments[0];
          var label = String(a0 == null ? '' : a0);
          log('DEBUG', tag, label);
          var r;
          try { r = o.apply(this, arguments); }
          catch (e) { log('ERROR', tag + '.THROW', label + ' ' + String(e)); throw e; }
          if (r && typeof r.then === 'function') {
            return r.then(function (v) { log('DEBUG', tag + '.OK', label); return v; },
                          function (e) { log('ERROR', tag + '.ERR', label + ' ' + String(e)); throw e; });
          }
          return r;
        };
      }
      // 高频热路径（Asset.loadPrefab / Bundle.loadBundle）内网离线定制：
      // 日志关闭时直接调用原函数，不挂任何 then 回调；开启时只做 5 秒汇总，不逐条打 DEBUG。
      // 错误由 logger 的全局 console.error / onerror 捕获，热路径不额外挂 rejection 链。
      var hot = { prefab: 0, hit: 0, bundle: 0 };
      setInterval(function () {
        if (!hot.prefab && !hot.bundle) return;
        if (WIN.__LC_LOG_ENABLED__ && WIN.__LC_LOG_ENABLED__()) {
          log('INFO', 'hotpath', '5s 汇总: loadPrefab=' + hot.prefab + '(同步命中=' + hot.hit +
            '), loadBundle=' + hot.bundle);
        }
        hot.prefab = hot.hit = hot.bundle = 0;
      }, 5000);
      if (rd.Asset && typeof rd.Asset.loadPrefab === 'function' && typeof rd.Asset.getAsset === 'function') {
        var oLoadPrefab = rd.Asset.loadPrefab;
        rd.Asset.loadPrefab = function (path) {
          // 同步缓存短路：_assetCacheMap 的键是去掉 bundle: 前缀后的路径，命中直接返回，
          // 跳过 getBundleByType + _loadAsset 异步链，减少战斗事件里的微任务排队。
          var key = String(path == null ? '' : path);
          var ci = key.indexOf(':');
          if (ci >= 0) key = key.slice(ci + 1);
          var cached = null;
          try { cached = rd.Asset.getAsset(key); } catch (e) {}
          if (cached && cached.isValid !== false) {
            if (WIN.__LC_LOG_ENABLED__ && WIN.__LC_LOG_ENABLED__()) { hot.prefab++; hot.hit++; }
            return Promise.resolve(cached);
          }
          if (WIN.__LC_LOG_ENABLED__ && WIN.__LC_LOG_ENABLED__()) hot.prefab++;
          return oLoadPrefab.apply(this, arguments);
        };
      }
      if (rd.Bundle && typeof rd.Bundle.loadBundle === 'function') {
        var oLoadBundle = rd.Bundle.loadBundle;
        rd.Bundle.loadBundle = function () {
          if (WIN.__LC_LOG_ENABLED__ && WIN.__LC_LOG_ENABLED__()) hot.bundle++;
          return oLoadBundle.apply(this, arguments);
        };
      }
      if (rd.Bundle) trace(rd.Bundle, 'removeBundle', 'Bundle.remove');
      if (WIN.gg && WIN.gg.Game) {
        trace(WIN.gg.Game, 'createScene', 'Game.createScene');
        trace(WIN.gg.Game, 'unloadAssets', 'Game.unloadAssets');
      }
      if (WIN.gg && WIN.gg.App && WIN.gg.App.GameMatchMgr) {
        trace(WIN.gg.App.GameMatchMgr, 'fadeIn', 'Match.fadeIn');
        trace(WIN.gg.App.GameMatchMgr, 'fadeOut', 'Match.fadeOut');
        trace(WIN.gg.App.GameMatchMgr, '_createFadeMask', 'Match._createFadeMask');
      }
      setInterval(function () {
        try {
          // popDialogUIMgr 在 initLocalData 阶段才实例化，需持续检测：
          // 仅剔除离线无意义的排名/广播类弹窗，保留幸运商店（本地商品数据、可关闭）
          var P = U.popDialogUIMgr;
          if (P && !P.__lcFiltered) {
            P.__lcFiltered = true;
            try {
              if (P.uiPopList) {
                Object.keys(P.uiPopList).forEach(function (k) {
                  P.uiPopList[k] = (P.uiPopList[k] || []).filter(function (n) {
                    return !/rank|unlock/i.test(String(n));
                  });
                });
              }
              if (P.uiPopCount && P.uiPopList) {
                Object.keys(P.uiPopCount).forEach(function (k) {
                  P.uiPopCount[k] = P.uiPopList[k] ? P.uiPopList[k].length : 0;
                });
              }
              log('INFO', 'dialogQueue', '已剔除离线排名/广播弹窗队列，保留幸运商店');
            } catch (e) {}
          }
          var d = U._dialogDict;
          var node = d && (d.get(LOADING) || d.get('loadingUI'));
          if (node && node.parent) {
            var t = node.__lcMountedAt || shownAt || Date.now();
            if (Date.now() - t > MAX_LOADING_MS) forceClean(U);
          } else {
            if (d && d.has('loadingUI')) d.delete('loadingUI');
            shownAt = 0;
          }
          var sc = WIN.cc && WIN.cc.director && WIN.cc.director.getScene();
          if (!sc) return;
          var stack = [sc], depth = 0;
          while (stack.length && depth++ < 400) {
            var n = stack.pop();
            if (!n) continue;
            if (n.name === 'homeUI' && n.activeInHierarchy) {
              hookSetBtn(n);
              for (var i = 0; i < HIDE_HOME.length; i++) {
                var target = findChild(n, HIDE_HOME[i], 0);
                if (target && target.active) target.active = false;
              }
              break;
            }
            var ch = n.children;
            if (ch) for (var j = 0; j < ch.length; j++) stack.push(ch[j]);
          }
        } catch (e) {}
      }, 250);
    }
    setInterval(install, 200);
  })();

  // 5) 游戏设置面板补齐「音乐 / 音效」音量开关与滑条。
  //    原 setUI 位于缺失的 homeActivity 分包；这里接管原生 DOM 设置面板，
  //    通过 rd.GameDataModel.musicVolume / soundVolume 与 rd.Audio 实时生效。
  (function () {
    'use strict';
    var WIN = window, N = WIN.__LCN__ || {};
    var store = N.store || WIN.localStorage;
    var proto = N.storeProto || (store && Object.getPrototypeOf(store));
    var KEY_M = 'lc100g:audio:music', KEY_S = 'lc100g:audio:sound';
    var lastMusic = 1, lastSound = 1, lastNonZeroMusic = 1, lastNonZeroSound = 1, bound = false;

    function getPref(k, d) {
      try {
        var v = proto ? proto.getItem.call(store, k) : store.getItem(k);
        if (v == null) return d;
        var n = Number(v);
        return isFinite(n) ? Math.max(0, Math.min(1, n)) : d;
      } catch (e) { return d; }
    }
    function setPref(k, v) {
      try { if (proto) proto.setItem.call(store, k, String(v)); else store.setItem(k, String(v)); } catch (e) {}
    }
    function el(id) { return N.getById ? N.getById(id) : document.getElementById(id); }
    function mk(tag) { return N.create ? N.create(tag) : document.createElement(tag); }
    function on(node, ev, fn) { (N.on ? N.on.call(node, ev, fn) : node.addEventListener(ev, fn)); }
    // 兼容旧版 index.html：运行时动态插入「音乐 / 音效」两行，无需改页面骨架
    function ensureDom() {
      if (el('lc-music-toggle')) return true;
      var panel = el('lc-settings-panel');
      var card = panel && panel.querySelector && panel.querySelector('.lc-card');
      var anchor = el('lc-log-toggle');
      if (!card || !anchor || !anchor.parentNode) return false;
      var row = anchor.parentNode;
      function build(prefix, labelText) {
        var l = mk('label'); l.className = 'lc-row';
        var cb = mk('input'); cb.type = 'checkbox'; cb.id = prefix + '-toggle';
        cb.style.width = '18px'; cb.style.height = '18px'; cb.style.accentColor = '#00c8ff'; cb.style.flex = 'none';
        var txt = mk('span'); txt.textContent = labelText;
        var rg = mk('input'); rg.type = 'range'; rg.min = '0'; rg.max = '100'; rg.value = '100';
        rg.id = prefix + '-range'; rg.className = 'lc-vol';
        rg.style.flex = '1'; rg.style.width = 'auto'; rg.style.accentColor = '#00c8ff'; rg.style.cursor = 'pointer';
        l.appendChild(cb); l.appendChild(txt); l.appendChild(rg);
        card.insertBefore(l, row);
      }
      build('lc-music', '音乐');
      build('lc-sound', '音效');
      return true;
    }
    function clamp(v) { var n = Number(v); return isFinite(n) ? Math.max(0, Math.min(1, n)) : 1; }
    function modelValue(obj, key) {
      try {
        var v = obj && obj[key];
        if (v == null) return -1;
        var n = Number(v);
        return isFinite(n) ? Math.max(0, Math.min(1, n)) : -1;
      } catch (e) { return -1; }
    }
    function apply() {
      var mv = clamp(lastMusic), sv = clamp(lastSound);
      try {
        var rd = WIN.rd;
        if (rd && rd.GameDataModel) {
          rd.GameDataModel.musicVolume = mv;
          rd.GameDataModel.soundVolume = sv;
        }
        if (rd && rd.Audio) {
          if (typeof rd.Audio.setMusicVolume === 'function') rd.Audio.setMusicVolume(1);
          if (typeof rd.Audio.stopSound === 'function') rd.Audio.stopSound();
        }
      } catch (e) {}
      setPref(KEY_M, mv);
      setPref(KEY_S, sv);
    }
    function syncUI() {
      if (!ensureDom()) return false;
      var mChk = el('lc-music-toggle'), sChk = el('lc-sound-toggle');
      var mRange = el('lc-music-range'), sRange = el('lc-sound-range');
      if (!mChk || !sChk || !mRange || !sRange) return false;
      if (!bound) {
        bound = true;
        var dm = WIN.rd && WIN.rd.GameDataModel;
        var dmM = modelValue(dm, 'musicVolume'), dmS = modelValue(dm, 'soundVolume');
        lastMusic = dmM >= 0 ? dmM : getPref(KEY_M, 1);
        lastSound = dmS >= 0 ? dmS : getPref(KEY_S, 1);
        lastNonZeroMusic = lastMusic > 0 ? lastMusic : 1;
        lastNonZeroSound = lastSound > 0 ? lastSound : 1;
        on(mChk, 'change', function () {
          if (!mChk.checked) { if (lastMusic > 0) lastNonZeroMusic = lastMusic; lastMusic = 0; }
          else lastMusic = lastNonZeroMusic;
          apply(); syncUI();
        });
        on(sChk, 'change', function () {
          if (!sChk.checked) { if (lastSound > 0) lastNonZeroSound = lastSound; lastSound = 0; }
          else lastSound = lastNonZeroSound;
          apply(); syncUI();
        });
        on(mRange, 'input', function () {
          lastMusic = clamp(Number(mRange.value) / 100);
          if (lastMusic > 0) lastNonZeroMusic = lastMusic;
          apply(); syncUI();
        });
        on(sRange, 'input', function () {
          lastSound = clamp(Number(sRange.value) / 100);
          if (lastSound > 0) lastNonZeroSound = lastSound;
          apply(); syncUI();
        });
      }
      try {
        var dm2 = WIN.rd && WIN.rd.GameDataModel;
        if (dm2) {
          var curM = modelValue(dm2, 'musicVolume'), curS = modelValue(dm2, 'soundVolume');
          if (curM >= 0) lastMusic = curM;
          if (curS >= 0) lastSound = curS;
        }
      } catch (e) {}
      mChk.checked = lastMusic > 0;
      sChk.checked = lastSound > 0;
      mRange.value = String(Math.round(lastMusic * 100));
      sRange.value = String(Math.round(lastSound * 100));
      return true;
    }
    setInterval(syncUI, 300);
    syncUI();
  })();

  // 6) 战斗高频预制体预热池扩容（内网内存预算内，以内存换帧稳定）。
  //    沿用游戏自带 rd.Pool，只调整预实例化数量与补预热类型，不改对象池与业务链路。
  //    soldierHit 5→24、weaponPiece 5→12；进关预加载后补 6 类伤害跳字各 8 个。
  (function () {
    'use strict';
    var WIN = window, done = false;
    var WARM = {
      'prefab/common/soldierHit': 24,
      'prefab/item/weaponPiece': 12
    };
    var LABELS = [
      'damageLabel', 'damageLabel2', 'effectLabel',
      'damageCritLabel', 'damageCritLabel2', 'damagePlayerLabel'
    ];
    var LABEL_COUNT = 8;
    function install() {
      var G = WIN.gg && WIN.gg.Game;
      var P = G && G.prototype;
      if (done || !P || typeof P.loadAndPoolPrefab !== 'function') return;
      done = true;
      var oPool = P.loadAndPoolPrefab;
      P.loadAndPoolPrefab = function (path, count, bundle) {
        var want = WARM[path];
        if (want && want > count) count = want;
        return oPool.call(this, path, count, bundle);
      };
      if (typeof P._preloadAllModules === 'function') {
        var oAll = P._preloadAllModules;
        P._preloadAllModules = function () {
          var self = this, r = oAll.apply(this, arguments);
          return Promise.resolve(r).then(function (res) {
            try {
              return Promise.all(LABELS.map(function (n) {
                return oPool.call(self, 'prefab/label/' + n, LABEL_COUNT);
              })).then(function () { return res; }, function () { return res; });
            } catch (e) { return res; }
          });
        };
      }
      if (WIN.__LC_LOG__) WIN.__LC_LOG__('INFO', 'warmup', '预热池扩容: soldierHit=24 weaponPiece=12 跳字6类×8');
    }
    setInterval(install, 200);
    install();
  })();

  // 7) 激励广告统一兜底：离线环境 videoPC / homeActivity 等分包缺失时，
  //    rd.Platform.sendData(CMD_SHOW_REWARD_VIDEO_AD) 的 success 回调可能永不触发，
  //    表现为主页顶部体力按钮等激励点位点击无反应、卡「载入中」。
  //    接管 rd.Ads.showRewardAd，复用 wx-runtime.js 的本地 2 秒模拟广告：
  //    看完调用业务 success(1) 发放奖励，跳过则 fail()，并主动清掉 LOADING 弹窗。
  (function () {
    'use strict';
    var WIN = window, done = false, playing = false;
    function log(level, tag, detail) {
      try { if (WIN.__LC_LOG__) WIN.__LC_LOG__(level, tag, detail); } catch (e) {}
    }
    function install() {
      if (done) return;
      var A = WIN.rd && WIN.rd.Ads;
      if (!A || typeof A.showRewardAd !== 'function' || !WIN.__LC_PLAY_MOCK_AD__) return;
      done = true;
      WIN.__LC_ORIG_SHOW_REWARD_AD__ = A.showRewardAd;
      A.showRewardAd = function (o, mode, extra) {
        var cb = o || {};
        if (playing) { log('WARN', 'rewardAd', '模拟广告播放中，忽略重复激励请求'); return; }
        playing = true;
        log('INFO', 'rewardAd', '接管激励广告点位 mode=' + String(mode) + '（本地 2 秒模拟）');
        var finish = function (isEnded) {
          playing = false;
          try {
            var U = WIN.rd && WIN.rd.UI;
            if (U && U.hideDialog) U.hideDialog('loading:prefabs/loadingUI');
          } catch (e) {}
          if (isEnded) {
            log('INFO', 'rewardAd', '模拟广告播放完成，发放激励奖励');
            try { if (typeof cb.success === 'function') cb.success(1); }
            catch (e) { log('ERROR', 'rewardAd.success', String(e)); }
          } else {
            log('INFO', 'rewardAd', '模拟广告被跳过，不发奖励');
            try { if (typeof cb.fail === 'function') cb.fail(); } catch (e) {}
          }
        };
        try { WIN.__LC_PLAY_MOCK_AD__(finish); }
        catch (e) {
          log('ERROR', 'rewardAd', '模拟广告启动失败：' + String(e));
          finish(false);
        }
      };
      log('INFO', 'rewardAd', '激励广告兜底已安装');
    }
    setInterval(install, 200);
    install();
  })();
})();
