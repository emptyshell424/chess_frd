(function () {
  "use strict";

  var KEY = "yiyou_sound_enabled";
  var enabled = true;
  try { enabled = localStorage.getItem(KEY) !== "0"; } catch (e) {}

  var ctx = null;
  var noiseBuffer = null;

  function getContext() {
    if (!enabled) return null;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) {
      try { ctx = new AC(); } catch (e) { return null; }
    }
    return ctx;
  }

  function unlock() {
    var c = getContext();
    if (c && c.state === "suspended" && c.resume) c.resume().catch(function () {});
  }

  function getNoise(c) {
    if (noiseBuffer && noiseBuffer.sampleRate === c.sampleRate) return noiseBuffer;
    var len = Math.floor(c.sampleRate * 0.05);
    noiseBuffer = c.createBuffer(1, len, c.sampleRate);
    var data = noiseBuffer.getChannelData(0);
    for (var i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
    }
    return noiseBuffer;
  }

  function knock(c, when, pitch, volume) {
    var osc = c.createOscillator();
    var gain = c.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(pitch, when);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.28, when + 0.07);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(volume, when + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.11);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(when);
    osc.stop(when + 0.12);

    var src = c.createBufferSource();
    src.buffer = getNoise(c);
    var filter = c.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = pitch * 3;
    filter.Q.value = 0.9;
    var ng = c.createGain();
    ng.gain.setValueAtTime(volume * 0.35, when);
    ng.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
    src.connect(filter);
    filter.connect(ng);
    ng.connect(c.destination);
    src.start(when);
    src.stop(when + 0.05);
  }

  function tone(c, when, freq, duration, volume, type) {
    var osc = c.createOscillator();
    var gain = c.createGain();
    osc.type = type || "sine";
    osc.frequency.setValueAtTime(freq, when);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(volume, when + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(when);
    osc.stop(when + duration + 0.02);
  }

  function emit(kind) {
    var c = ctx;
    if (!c || c.state !== "running") return;
    var t = c.currentTime + 0.005;
    if (kind === "move") {
      knock(c, t, 520, 0.16);
    } else if (kind === "capture") {
      knock(c, t, 430, 0.20);
      knock(c, t + 0.055, 360, 0.14);
    } else if (kind === "check") {
      knock(c, t, 560, 0.14);
      tone(c, t + 0.06, 880, 0.12, 0.08, "sine");
    } else if (kind === "start") {
      tone(c, t, 523.25, 0.12, 0.07, "sine");
      tone(c, t + 0.09, 659.25, 0.14, 0.07, "sine");
      tone(c, t + 0.18, 783.99, 0.18, 0.07, "sine");
    } else if (kind === "finish") {
      tone(c, t, 659.25, 0.16, 0.08, "sine");
      tone(c, t + 0.12, 523.25, 0.18, 0.08, "sine");
      tone(c, t + 0.24, 392, 0.28, 0.08, "sine");
    }
  }

  function play(kind) {
    if (!enabled) return;
    var c = getContext();
    if (!c) return;
    if (c.state === "suspended" && c.resume) {
      c.resume().then(function () {
        if (c.state === "running") emit(kind);
      }).catch(function () {});
    } else {
      emit(kind);
    }
  }

  function toggle() {
    enabled = !enabled;
    try { localStorage.setItem(KEY, enabled ? "1" : "0"); } catch (e) {}
    if (enabled) { unlock(); play("start"); }
    return enabled;
  }

  window.ChessSound = {
    play: play,
    unlock: unlock,
    toggle: toggle,
    isEnabled: function () { return enabled; }
  };

  document.addEventListener("pointerdown", unlock, { passive: true });
  document.addEventListener("keydown", unlock);
})();
