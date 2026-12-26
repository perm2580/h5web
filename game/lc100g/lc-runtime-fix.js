/*! 连闯100关 · 浏览器运行时补丁：音频生命周期、触控真实 rect、渲染像素比上限。
    加载顺序：wx-runtime.js → 本文件 → game.js → index.html 尾部调用 __LC_APPLY_PERF__。 */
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

  // 2) 音频：按 src 复用已加载元素（避免每次 play 重设 src 造成滞后），
  //    stop/destroy 彻底释放并触发 onStop，提供全局停止入口防止退出后残留音效。
  var audioContexts = [];
  function resolveAudioSrc(src) {
    var s = String(src || '');
    if (!s) return '';
    if (s.charAt(0) !== '/' && !/^(https?:|data:|blob:|wxfile:)/i.test(s)) {
      return /^[^/]+\/(native|import)\//.test(s) ? BASE + 'assets/' + s : BASE + s;
    }
    return s;
  }
  function stopAllAudio() {
    for (var i = 0; i < audioContexts.length; i++) {
      try { audioContexts[i].stop(); } catch (e) {}
    }
    try {
      var els = nativeGetElementsByTagName.call(DOC, 'audio');
      for (var j = 0; j < els.length; j++) {
        try { els[j].pause(); els[j].removeAttribute('src'); els[j].load(); } catch (e) {}
      }
    } catch (e) {}
  }
  WIN.__LC_STOP_ALL_AUDIO__ = stopAllAudio;
  WIN.addEventListener('pagehide', stopAllAudio);

  function createAudio() {
    var audio = nativeCreateElement.call(DOC, 'audio');
    audio.preload = 'auto';
    var ctxEvents = { play: [], pause: [], stop: [] };
    function fire(ev) {
      (ctxEvents[ev] || []).forEach(function (cb) { try { cb(); } catch (e) {} });
    }
    var loadedSrc = '';
    var ctx = { src: '', autoplay: false, loop: false, volume: 1, duration: 0, currentTime: 0, paused: true,
      play: function () {
        try {
          var url = resolveAudioSrc(ctx.src);
          if (url && url !== loadedSrc) { audio.src = url; loadedSrc = url; audio.load(); }
          if (audio.currentTime > 0 && !audio.ended) {
            try { audio.currentTime = 0; } catch (e) {}
          }
          audio.volume = ctx.volume; audio.loop = ctx.loop;
          var p = audio.play(); if (p && p.catch) p.catch(function () {});
          ctx.paused = false; fire('play');
        } catch (e) {}
      },
      pause: function () { try { audio.pause(); } catch (e) {} ctx.paused = true; fire('pause'); },
      stop: function () {
        try { audio.pause(); } catch (e) {}
        try { audio.currentTime = 0; } catch (e) {}
        try { audio.removeAttribute('src'); audio.load(); } catch (e) {}
        loadedSrc = ''; ctx.paused = true; fire('stop');
      },
      seek: function (t) { try { audio.currentTime = t; } catch (e) {} },
      destroy: function () {
        ctx.stop();
        var idx = audioContexts.indexOf(ctx);
        if (idx >= 0) audioContexts.splice(idx, 1);
      },
      onPlay: function (cb) { if (typeof cb === 'function') ctxEvents.play.push(cb); },
      onPause: function (cb) { if (typeof cb === 'function') ctxEvents.pause.push(cb); },
      onStop: function (cb) { if (typeof cb === 'function') ctxEvents.stop.push(cb); },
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
      onWaiting: function () {},
      onLoaded: function (cb) { audio.addEventListener('loadedmetadata', cb); },
      offPlay: function (cb) { ctxEvents.play = ctxEvents.play.filter(function (f) { return f !== cb; }); },
      offPause: function (cb) { ctxEvents.pause = ctxEvents.pause.filter(function (f) { return f !== cb; }); },
      offStop: function (cb) { ctxEvents.stop = ctxEvents.stop.filter(function (f) { return f !== cb; }); }
    };
    audio.addEventListener('loadedmetadata', function () { ctx.duration = audio.duration || 0; });
    audio.addEventListener('timeupdate', function () { ctx.currentTime = audio.currentTime || 0; });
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
    if (cv && vp) {
      var k = Math.min(WIN.devicePixelRatio || 1, 2);
      var w = Math.round(vp.vw * k), h = Math.round(vp.vh * k);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    }
    restoreRect();
  };
})();
