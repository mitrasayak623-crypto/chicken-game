"use strict";
/* Scream for It - Chicken Run (single-file build) */

/* ===== mic ===== */
const { Mic } = (() => {
// Microphone analysis: RMS -> dBFS, instant-attack envelope, calibrated
// noise gate and a linear-in-decibels mapping to a 0..1 "jump power".
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

class Mic {
  constructor() {
    this.analyser = null;
    this.buf = null;
    this.stream = null;
    this.status = 'off'; // off | pending | on | denied | nodevice | unsupported | error
    this.db = -120; // raw dBFS of the current frame
    this.env = -120; // envelope: instant attack, fast release
    this.floor = -70; // calibrated background-noise level
    this.sensitivity = 6; // 1..10
    this.level = 0; // 0..1 jump power
    this.valley = -120; // lowest level since last onset (for re-triggering)
    this.lastOnset = -1;
    this.calSamples = null;
    this.onOnset = null;
  }

  // Sound must rise this far above the background noise before it counts.
  get gate() {
    return Math.max(this.floor + 12 - this.sensitivity * 0.7, -64);
  }

  // Level that produces a 100% jump. Higher sensitivity = less effort needed.
  get top() {
    return Math.max(-5 - (this.sensitivity - 1) * 2.6, this.gate + 14);
  }

  async start(audioCtx) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.status = 'unsupported';
      throw new Error('unsupported');
    }
    this.status = 'pending';
    try {
      // autoGainControl OFF is essential: AGC flattens loud vs quiet sounds,
      // which is exactly what made jumps feel the same regardless of volume.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
    } catch (e) {
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) this.status = 'denied';
      else if (e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError')) this.status = 'nodevice';
      else this.status = 'error';
      throw e;
    }
    const src = audioCtx.createMediaStreamSource(this.stream);
    // Cut low-frequency rumble (fans, traffic, desk bumps) so it can't trigger jumps.
    const highpass = audioCtx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 140;
    this.analyser = audioCtx.createAnalyser();
    this.analyser.fftSize = 1024; // ~21 ms window: fast but stable
    this.analyser.smoothingTimeConstant = 0;
    src.connect(highpass);
    highpass.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
    this.status = 'on';
  }

  beginCalibration() {
    this.calSamples = [];
  }

  endCalibration() {
    const s = this.calSamples;
    this.calSamples = null;
    if (s && s.length > 5) {
      s.sort((a, b) => a - b);
      this.floor = clamp(s[Math.floor(s.length * 0.9)], -95, -30);
    }
    this.valley = -120;
    return this.floor;
  }

  update(now, dt) {
    if (!this.analyser) {
      this.level = 0;
      return;
    }
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const rms = Math.sqrt(sum / this.buf.length);
    const db = Math.max(-120, 20 * Math.log10(rms + 1e-9));
    this.db = db;

    // Instant attack, 90 dB/s release.
    this.env = db > this.env ? db : Math.max(db, this.env - 90 * dt);

    if (this.calSamples) {
      this.calSamples.push(db);
      this.level = 0;
      return;
    }

    const gate = this.gate;
    const norm = clamp((this.env - gate) / (this.top - gate), 0, 1);
    this.level = norm;

    // Onset: above the gate AND a sharp rise from the recent valley.
    // Valley tracking lets rapid back-to-back screams each register.
    this.valley = Math.min(this.valley, db);
    if (db > gate && db - this.valley >= 7 && now - this.lastOnset > 0.1) {
      this.lastOnset = now;
      this.valley = db;
      if (this.onOnset) this.onOnset(norm);
    }
  }

  // 0..1 position of a dB value on the meter (floor..top)
  meterPos(db) {
    return clamp((db - (this.floor - 4)) / (this.top - (this.floor - 4)), 0, 1);
  }
}

return { Mic };
})();

/* ===== sound ===== */
const { Sound } = (() => {
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

const MELODY = [72, 0, 76, 79, 76, 0, 72, 74, 76, 0, 74, 72, 69, 0, 72, 0, 72, 0, 76, 79, 81, 79, 76, 0, 74, 76, 74, 72, 69, 72, 0, 0];
const BASS = [48, 45, 41, 43];
const STEP = 60 / 150 / 2;

class Sound {
  constructor() {
    this.ctx = null;
    this.musicOn = true;
    this.timer = null;
    this.step = 0;
    this.nextNote = 0;
  }

  init() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.8;
    this.master.connect(this.ctx.destination);
    this.sfx = this.ctx.createGain();
    this.sfx.gain.value = 0.55;
    this.sfx.connect(this.master);
    this.music = this.ctx.createGain();
    this.music.gain.value = 0.09;
    this.music.connect(this.master);
    this.noiseBuf = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return this.ctx;
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  tone(freq, dur, { type = 'square', vol = 0.25, slideTo = null, delay = 0, out = null } = {}) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    osc.connect(g);
    g.connect(out || this.sfx);
    osc.start(t);
    osc.stop(t + dur + 0.03);
  }

  noise(dur, vol, freq, delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.sfx);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  jump(p) {
    this.tone(260 + p * 260, 0.18, { slideTo: 520 + p * 900, vol: 0.14 });
  }
  land() {
    this.noise(0.09, 0.35, 380);
  }
  perfect() {
    this.tone(988, 0.08, { type: 'square', vol: 0.12 });
    this.tone(1319, 0.16, { type: 'square', vol: 0.12, delay: 0.07 });
  }
  good() {
    this.tone(784, 0.1, { type: 'triangle', vol: 0.22 });
  }
  meh() {
    this.tone(392, 0.12, { type: 'triangle', vol: 0.16, slideTo: 330 });
  }
  milestone() {
    [784, 988, 1175, 1568].forEach((f, i) => this.tone(f, 0.12, { vol: 0.1, delay: i * 0.07 }));
  }
  beep(high) {
    this.tone(high ? 1047 : 523, high ? 0.4 : 0.16, { vol: 0.16 });
  }
  die() {
    this.tone(620, 0.55, { type: 'sawtooth', slideTo: 70, vol: 0.2 });
    this.tone(900, 0.12, { type: 'square', slideTo: 500, vol: 0.12, delay: 0.02 });
    this.noise(0.35, 0.4, 1400);
  }

  startMusic() {
    if (!this.ctx || this.timer || !this.musicOn) return;
    this.nextNote = this.ctx.currentTime + 0.06;
    this.timer = setInterval(() => this.schedule(), 25);
  }
  stopMusic() {
    clearInterval(this.timer);
    this.timer = null;
  }
  schedule() {
    while (this.nextNote < this.ctx.currentTime + 0.12) {
      const i = this.step;
      const t = this.nextNote - this.ctx.currentTime;
      const m = MELODY[i];
      if (m) this.tone(mtof(m), STEP * 0.9, { type: 'square', vol: 0.32, delay: t, out: this.music });
      if (i % 2 === 0) {
        const root = BASS[Math.floor(i / 8) % 4];
        this.tone(mtof(i % 4 === 0 ? root : root + 12), STEP * 1.6, { type: 'triangle', vol: 0.7, delay: t, out: this.music });
      }
      this.nextNote += STEP;
      this.step = (this.step + 1) % MELODY.length;
    }
  }
}

return { Sound };
})();

/* ===== chicken ===== */
const { drawChicken } = (() => {
const INK = '#2b1d14';
const FEATHER = '#fffaf0';
const SHADE = '#efe2c8';
const RED = '#e5432f';
const ORANGE = '#f39a2b';

function legs(ctx, c, t) {
  ctx.strokeStyle = ORANGE;
  ctx.lineWidth = 4;
  for (let i = 0; i < 2; i++) {
    const hx = i === 0 ? -6 : 6;
    const hy = -15;
    let fx, fy;
    if (c.dead) {
      fx = hx + 6;
      fy = hy + 12;
    } else if (!c.grounded) {
      if (c.vy < 0) {
        fx = hx - 8;
        fy = hy + 9;
      } else {
        fx = hx + 4 - i * 3;
        fy = hy + 15;
      }
    } else {
      const ph = c.runPhase + i * Math.PI;
      const a = Math.sin(ph) * 0.75;
      fx = hx + Math.sin(a) * 14;
      fy = hy + Math.cos(a) * 15 - Math.max(0, -Math.cos(ph)) * 6;
    }
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(fx, fy);
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(fx - 3, fy);
    ctx.lineTo(fx + 6, fy + 1);
    ctx.moveTo(fx, fy);
    ctx.lineTo(fx + 4, fy + 4);
    ctx.stroke();
    ctx.lineWidth = 4;
  }
}

function bodyPath(ctx) {
  ctx.beginPath();
  ctx.ellipse(0, -32, 24, 20, 0, 0, Math.PI * 2);
  ctx.moveTo(28, -50);
  ctx.arc(15, -50, 13, 0, Math.PI * 2);
  // tail feathers
  ctx.moveTo(-18, -42);
  ctx.quadraticCurveTo(-30, -58, -36, -52);
  ctx.quadraticCurveTo(-30, -44, -38, -40);
  ctx.quadraticCurveTo(-30, -34, -20, -28);
}

function drawChicken(ctx, c, t) {
  ctx.save();
  ctx.translate(c.x, c.y);
  if (c.dead) {
    ctx.translate(0, -30);
    ctx.rotate(c.rot);
    ctx.translate(0, 30);
  }
  let sx = 1;
  let sy = 1;
  if (!c.grounded && !c.dead) {
    const s = Math.min(Math.abs(c.vy) / 1300, 0.16);
    sx = 1 - s * 0.6;
    sy = 1 + s;
  }
  if (c.squash > 0) {
    sx += c.squash * 0.3;
    sy -= c.squash * 0.25;
  }
  const bob = c.grounded && !c.dead ? Math.abs(Math.sin(c.runPhase)) * -2.5 : 0;
  ctx.scale(sx, sy);
  ctx.translate(0, bob);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  legs(ctx, c, t);

  // comb (drawn under the head so it looks attached)
  ctx.lineWidth = 3;
  ctx.strokeStyle = INK;
  ctx.fillStyle = RED;
  for (const [x, y, r] of [
    [8, -62, 5],
    [14, -66, 6],
    [21, -63, 5],
  ]) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // outlined silhouette: stroke all shapes, then fill so seams disappear
  ctx.lineWidth = 6;
  bodyPath(ctx);
  ctx.stroke();
  ctx.fillStyle = FEATHER;
  bodyPath(ctx);
  ctx.fill();

  // belly shade
  ctx.fillStyle = SHADE;
  ctx.beginPath();
  ctx.ellipse(2, -20, 17, 7, 0, 0, Math.PI * 2);
  ctx.fill();

  // beak
  ctx.lineWidth = 2.5;
  ctx.fillStyle = ORANGE;
  ctx.beginPath();
  ctx.moveTo(26, -54);
  ctx.lineTo(37, -50);
  ctx.lineTo(26, -45);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  if (c.dead || (!c.grounded && c.vy < 0)) {
    // open beak while screaming upward
    ctx.beginPath();
    ctx.moveTo(26, -48);
    ctx.lineTo(34, -46);
    ctx.stroke();
  }

  // wattle
  ctx.fillStyle = RED;
  ctx.beginPath();
  ctx.ellipse(25, -40, 3.5, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // cheek
  ctx.fillStyle = '#f6a29b';
  ctx.beginPath();
  ctx.ellipse(13, -45, 4, 2.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // eye
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  if (c.dead) {
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(15, -57);
    ctx.lineTo(22, -50);
    ctx.moveTo(22, -57);
    ctx.lineTo(15, -50);
    ctx.stroke();
  } else if (t % 3.3 < 0.12) {
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(15, -53);
    ctx.lineTo(22, -53);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(19, -53, 3.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = FEATHER;
    ctx.beginPath();
    ctx.arc(20.2, -54.3, 1.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // wing
  let wa;
  if (c.dead) wa = -1.5 + Math.sin(t * 30) * 0.3;
  else if (!c.grounded && c.vy < 0) wa = -0.9 + Math.sin(t * 42) * 0.55;
  else if (!c.grounded) wa = -1.2 + Math.sin(t * 26) * 0.3;
  else wa = Math.sin(c.runPhase * 2) * 0.12;
  ctx.save();
  ctx.translate(4, -36);
  ctx.rotate(wa);
  ctx.lineWidth = 3;
  ctx.strokeStyle = INK;
  ctx.fillStyle = SHADE;
  ctx.beginPath();
  ctx.ellipse(-9, 5, 14, 9, 0.25, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-16, 6);
  ctx.lineTo(-8, 7);
  ctx.stroke();
  ctx.restore();

  // Santa hat
  ctx.fillStyle = '#d92f3d';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(2, -64);
  ctx.quadraticCurveTo(1, -85, 18, -82);
  ctx.quadraticCurveTo(28, -81, 29, -70);
  ctx.quadraticCurveTo(20, -76, 21, -64);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fffaf0';
  ctx.fillRect(1, -66, 23, 6);
  ctx.beginPath();
  ctx.arc(29, -70, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

return { drawChicken };
})();

/* ===== world ===== */
const { World, drawObstacle, Particles, OBSTACLE_TYPES } = (() => {
const INK = '#2b1d14';
const rand = (a, b) => a + Math.random() * (b - a);

// Each obstacle needs a different jump height, so voice control must be balanced:
// a whisper clears a rock, only a real scream clears the log tower.
const OBSTACLE_TYPES = {
  rock: { w: 46, h: 32, minD: 0, weight: 3 },
  spikes: { w: 56, h: 36, minD: 0, weight: 2 },
  crate: { w: 48, h: 50, minD: 0, weight: 3 },
  barrier: { w: 42, h: 78, minD: 0.1, weight: 3 },
  stack: { w: 50, h: 108, minD: 0.25, weight: 2.5 },
  tower: { w: 42, h: 170, minD: 0.42, weight: 2 },
};

class World {
  constructor(W, H, ground) {
    this.W = W;
    this.H = H;
    this.G = ground;
    this.far = 0;
    this.mid = 0;
    this.near = 0;
    this.clouds = Array.from({ length: 6 }, (_, i) => ({ x: i * 180 + rand(0, 90), y: rand(30, 170), s: rand(0.6, 1.25) }));
    this.trees = Array.from({ length: 7 }, (_, i) => ({ x: i * 160 + rand(0, 60), s: rand(0.75, 1.2), k: Math.random() }));
    this.sky = null;
  }

  update(dt, speed) {
    this.far += speed * 0.12 * dt;
    this.mid += speed * 0.3 * dt;
    this.near += speed * dt;
    for (const c of this.clouds) {
      c.x -= (8 + speed * 0.04) * c.s * dt;
      if (c.x < -160) {
        c.x = this.W + rand(20, 160);
        c.y = rand(30, 170);
      }
    }
    for (const tr of this.trees) {
      tr.x -= speed * 0.55 * dt;
      if (tr.x < -90) {
        tr.x = this.W + rand(40, 220);
        tr.s = rand(0.75, 1.2);
        tr.k = Math.random();
      }
    }
  }

  hill(ctx, offset, baseY, amp, freq, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, this.H);
    for (let x = 0; x <= this.W + 16; x += 16) {
      const p = (x + offset) * freq;
      ctx.lineTo(x, baseY - Math.sin(p) * amp - Math.sin(p * 2.3 + 1.3) * amp * 0.45);
    }
    ctx.lineTo(this.W, this.H);
    ctx.closePath();
    ctx.fill();
  }

  cloud(ctx, x, y, s) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, 22 * s, 0, Math.PI * 2);
    ctx.arc(x + 26 * s, y - 12 * s, 28 * s, 0, Math.PI * 2);
    ctx.arc(x + 56 * s, y, 22 * s, 0, Math.PI * 2);
    ctx.rect(x, y - 2 * s, 56 * s, 22 * s);
    ctx.fill();
  }

  tree(ctx, x, s, k) {
    const base = this.G - 6;
    ctx.fillStyle = '#7a4a26';
    ctx.fillRect(x - 5 * s, base - 46 * s, 10 * s, 46 * s);
    ctx.fillStyle = k > 0.5 ? '#3f9b45' : '#4aa84f';
    ctx.beginPath();
    ctx.arc(x, base - 66 * s, 28 * s, 0, Math.PI * 2);
    ctx.arc(x - 22 * s, base - 50 * s, 20 * s, 0, Math.PI * 2);
    ctx.arc(x + 22 * s, base - 50 * s, 20 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.arc(x - 8 * s, base - 76 * s, 12 * s, 0, Math.PI * 2);
    ctx.fill();
  }

  // Switch between day and night every 1,000 points.
  draw(ctx, score = 0) {
    const night = Math.floor(score / 1000) % 2 === 1;
    const sky = ctx.createLinearGradient(0, 0, 0, this.G);
    sky.addColorStop(0, night ? '#101b42' : '#5fb8e6');
    sky.addColorStop(1, night ? '#536b94' : '#c4ecfb');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, this.W, this.H);

    if (night) {
      ctx.fillStyle = '#fff5d5';
      for (let i = 0; i < 45; i++) {
        ctx.beginPath();
        ctx.arc((i * 137 + 31) % this.W, 20 + (i * 53) % 220,
          1 + i % 3 * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.fillStyle = night ? '#fff4d5' : '#ffe28a';
    ctx.beginPath();
    ctx.arc(this.W - 150, 90, 42, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.globalAlpha = night ? 0.22 : 0.75;
    for (const c of this.clouds) this.cloud(ctx, c.x, c.y, c.s);
    ctx.restore();
    this.hill(ctx, this.far, 330, 34, 0.006, night ? '#34496a' : '#9fd59a');
    this.hill(ctx, this.mid, 380, 26, 0.011, night ? '#263e53' : '#7cc46f');
    for (const tr of this.trees) this.tree(ctx, tr.x, tr.s, tr.k);
    this.ground(ctx);

    // Snowfall, drawn with canvas (no external assets).
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < 38; i++) {
      const x = ((i * 83 - this.near * 0.12) % this.W + this.W) % this.W;
      const y = (i * 47 + this.near * 0.18) % this.G;
      ctx.beginPath();
      ctx.arc(x, y, 1.5 + i % 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ground(ctx) {
    const G = this.G;
    const W = this.W;
    ctx.fillStyle = '#a56a3b';
    ctx.fillRect(0, G, W, this.H - G);
    ctx.fillStyle = '#8c5630';
    const span = W + 60;
    for (let i = 0; i < 16; i++) {
      const x = ((((i * 113 - this.near) % span) + span) % span) - 30;
      const y = G + 34 + ((i * 41) % 60);
      ctx.beginPath();
      ctx.ellipse(x, y, 7 + (i % 3) * 3, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#6cbf4b';
    ctx.fillRect(0, G - 2, W, 16);
    ctx.fillStyle = '#4f9e36';
    ctx.fillRect(0, G + 12, W, 4);
    ctx.fillStyle = '#5aae3c';
    for (let i = 0; i < 26; i++) {
      const x = ((((i * 47 - this.near) % span) + span) % span) - 30;
      ctx.beginPath();
      ctx.moveTo(x, G);
      ctx.lineTo(x + 3, G - 9 - (i % 3) * 3);
      ctx.lineTo(x + 6, G);
      ctx.moveTo(x + 5, G);
      ctx.lineTo(x + 9, G - 6);
      ctx.lineTo(x + 11, G);
      ctx.fill();
    }
  }
}

function crate(ctx, x, y, w, h) {
  ctx.save();
  ctx.fillStyle = '#c83242';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.strokeRect(x, y, w, h);
  ctx.fillStyle = '#ffd56a';
  ctx.fillRect(x + w * 0.4, y, w * 0.2, h);
  ctx.fillRect(x, y + h * 0.2, w, h * 0.13);
  ctx.strokeStyle = '#ffd56a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(x + w * 0.38, y + 3, w * 0.13, 4, -0.4, 0, Math.PI * 2);
  ctx.ellipse(x + w * 0.62, y + 3, w * 0.13, 4, 0.4, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawObstacle(ctx, o, G) {
  const x = o.x;
  const top = G - o.h;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = INK;
  switch (o.type) {
    case 'rock': {
      ctx.fillStyle = '#8f939a';
      ctx.beginPath();
      ctx.moveTo(x, G);
      ctx.quadraticCurveTo(x - 2, top + 10, x + 14, top + 2);
      ctx.quadraticCurveTo(x + 26, top - 4, x + 36, top + 8);
      ctx.quadraticCurveTo(x + o.w + 3, top + 18, x + o.w, G);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#b7bbc1';
      ctx.beginPath();
      ctx.ellipse(x + 16, top + 10, 7, 4, -0.4, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'spikes': {
      ctx.fillStyle = '#7a4a26';
      ctx.fillRect(x, G - 10, o.w, 10);
      ctx.strokeRect(x, G - 10, o.w, 10);
      const n = 4;
      const sw = o.w / n;
      ctx.fillStyle = '#cfd5dd';
      for (let i = 0; i < n; i++) {
        ctx.beginPath();
        ctx.moveTo(x + i * sw, G - 10);
        ctx.lineTo(x + i * sw + sw / 2, top);
        ctx.lineTo(x + (i + 1) * sw, G - 10);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      break;
    }
    case 'crate':
      crate(ctx, x, top, o.w, o.h);
      break;
    case 'stack':
      crate(ctx, x, G - o.h / 2, o.w, o.h / 2);
      crate(ctx, x + 4, top, o.w - 8, o.h / 2);
      break;
    case 'barrier': {
      ctx.fillStyle = '#9b6232';
      ctx.fillRect(x + 3, top + 4, 9, o.h - 4);
      ctx.strokeRect(x + 3, top + 4, 9, o.h - 4);
      ctx.fillRect(x + o.w - 12, top + 4, 9, o.h - 4);
      ctx.strokeRect(x + o.w - 12, top + 4, 9, o.h - 4);
      const plank = (py) => {
        ctx.fillStyle = '#f5f0e6';
        ctx.fillRect(x - 3, py, o.w + 6, 14);
        ctx.fillStyle = '#e5432f';
        for (let i = 0; i < 4; i++) ctx.fillRect(x - 3 + i * 14, py, 7, 14);
        ctx.strokeRect(x - 3, py, o.w + 6, 14);
      };
      plank(top);
      plank(top + 32);
      break;
    }
    case 'tower': {
      ctx.fillStyle = '#8a5530';
      ctx.fillRect(x, top + 6, o.w, o.h - 6);
      ctx.strokeRect(x, top + 6, o.w, o.h - 6);
      ctx.strokeStyle = '#6b3f20';
      ctx.lineWidth = 2;
      for (let y = top + 28; y < G - 8; y += 26) {
        ctx.beginPath();
        ctx.moveTo(x + 6, y);
        ctx.lineTo(x + o.w - 8, y + 3);
        ctx.stroke();
      }
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.fillStyle = '#e0b07a';
      ctx.beginPath();
      ctx.ellipse(x + o.w / 2, top + 6, o.w / 2, 7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#b07a46';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(x + o.w / 2, top + 6, o.w / 4, 3, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#5aae3c';
      ctx.beginPath();
      ctx.ellipse(x + 8, top + 60, 6, 10, 0.3, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }
}

class Particles {
  constructor() {
    this.list = [];
  }
  clear() {
    this.list.length = 0;
  }
  emit(kind, x, y, n, opts = {}) {
    for (let i = 0; i < n && this.list.length < 260; i++) {
      const p = { kind, x, y, life: 0, rot: rand(0, 6), vr: rand(-6, 6) };
      if (kind === 'dust') {
        p.vx = rand(-160, 40) * (opts.spread || 1);
        p.vy = rand(-120, -20) * (opts.spread || 1);
        p.max = rand(0.3, 0.55);
        p.size = rand(4, 9);
        p.color = '#e8d3b0';
      } else if (kind === 'feather') {
        p.vx = rand(-260, 260);
        p.vy = rand(-420, -80);
        p.max = rand(1.0, 1.8);
        p.size = rand(5, 9);
        p.color = Math.random() > 0.3 ? '#fffaf0' : '#efe2c8';
      } else {
        p.vx = rand(-200, 200);
        p.vy = rand(-260, -60);
        p.max = rand(0.4, 0.7);
        p.size = rand(3, 5);
        p.color = opts.color || '#ffd23f';
      }
      this.list.push(p);
    }
  }
  update(dt) {
    const l = this.list;
    for (let i = l.length - 1; i >= 0; i--) {
      const p = l[i];
      p.life += dt;
      if (p.life >= p.max) {
        l[i] = l[l.length - 1];
        l.pop();
        continue;
      }
      if (p.kind === 'feather') {
        p.vy += 260 * dt;
        p.vx *= 1 - 1.8 * dt;
        p.vy = Math.min(p.vy, 90);
        p.x += Math.sin(p.life * 6 + p.rot) * 40 * dt;
      } else if (p.kind === 'dust') {
        p.vx *= 1 - 3 * dt;
        p.vy *= 1 - 3 * dt;
      } else {
        p.vy += 700 * dt;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
    }
  }
  draw(ctx) {
    for (const p of this.list) {
      const a = 1 - p.life / p.max;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      if (p.kind === 'feather') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size, p.size * 0.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (p.kind === 'dust' ? 0.6 + a * 0.6 : 1), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
}

return { World, drawObstacle, Particles, OBSTACLE_TYPES };
})();

/* ===== scoreboard ===== */
const { Scoreboard } = (() => {
const KEY = 'scream-chicken-scoreboard-v1';
const MAX = 10;

const valid = (e) =>
  e && typeof e.name === 'string' && Number.isFinite(e.score) && e.score >= 0;

const Scoreboard = {
  load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(raw) ? raw.filter(valid).sort((a, b) => b.score - a.score).slice(0, MAX) : [];
    } catch {
      return [];
    }
  },
  best() {
    const b = this.load();
    return b.length ? b[0].score : 0;
  },
  qualifies(score) {
    const b = this.load();
    return score > 0 && (b.length < MAX || score > b[b.length - 1].score);
  },
  add(entry) {
    const b = this.load();
    const e = {
      name: String(entry.name || 'Chicken').slice(0, 14),
      score: Math.floor(entry.score),
      perfects: entry.perfects | 0,
      dist: entry.dist | 0,
      date: Date.now(),
    };
    b.push(e);
    b.sort((x, y) => y.score - x.score);
    const top = b.slice(0, MAX);
    try {
      localStorage.setItem(KEY, JSON.stringify(top));
    } catch {}
    return top.indexOf(e) + 1;
  },
  clear() {
    try {
      localStorage.removeItem(KEY);
    } catch {}
  },
};

return { Scoreboard };
})();

/* ===== game ===== */
(() => {

// ---- Tunables -------------------------------------------------------------
const W = 960;
const H = 540;
const GROUND = 450;
const GRAVITY = 2600;
const MIN_JUMP = 45; // px apex height at the faintest accepted sound
const MAX_JUMP = 300; // px apex height at a full scream
const BOOST_WINDOW = 0.12; // s after takeoff during which a louder voice raises the jump
const JUMP_BUFFER = 0.15; // s: a shout just before landing still jumps
const PX_PER_M = 40;
const BASE_SPEED = 380;
const MAX_SPEED = 760;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// Linear in decibels (perceptual loudness) -> linear in apex height.
const heightFor = (p) => MIN_JUMP + (MAX_JUMP - MIN_JUMP) * Math.pow(clamp(p, 0, 1), 1.1);
const velocityFor = (h) => Math.sqrt(2 * GRAVITY * h);

// ---- DOM ------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const stage = $('stage');
const canvas = $('game');
const ctx = canvas.getContext('2d');
const ui = {
  score: $('score'),
  best: $('best'),
  meterFill: $('meterFill'),
  meterGate: $('meterGate'),
  meterPeak: $('meterPeak'),
  meterLabel: $('meterLabel'),
  powerText: $('powerText'),
  countBig: $('countBig'),
  countSub: $('countSub'),
  micMsg: $('micMsg'),
  kbRow: $('kbRow'),
  calBtn: $('calBtn'),
  musicBtn: $('musicBtn'),
  pauseBtn: $('pauseBtn'),
};
const screens = ['menu', 'countdown', 'pause', 'over', 'board'].reduce((m, id) => ((m[id] = $(id)), m), {});

function showScreen(id) {
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('active', k === id);
}

// ---- Systems --------------------------------------------------------------
const mic = new Mic();
const sound = new Sound();
const world = new World(W, H, GROUND);
const fx = new Particles();

const SETTINGS_KEY = 'scream-chicken-settings-v1';
const settings = (() => {
  try {
    return { sensitivity: 6, music: true, name: '', ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { sensitivity: 6, music: true, name: '' };
  }
})();
const saveSettings = () => {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
};

mic.sensitivity = settings.sensitivity;
sound.musicOn = settings.music;

// ---- State ----------------------------------------------------------------
let state = 'menu'; // menu | countdown | playing | paused | dying | over | board
let boardReturn = 'menu';
let resumeFreeze = false;
let calibrated = false;
let keyboardOnly = false;
let countToken = 0;
let now = 0;
let scale = 1;

let chicken;
let obstacles = [];
let popups = [];
let dist = 0;
let bonus = 0;
let speed = BASE_SPEED;
let spawnIn = 650;
let perfects = 0;
let cleared = 0;
let lastMilestone = 0;
let lastType = '';
let sameCount = 0;
let shake = 0;
let flash = 0;
let bufferedAt = -1;
let bufferedLevel = 0;
let lastJumpPower = 0;
let meterPeak = 0;
const BEST_KEY = 'scream-chicken-best-v1';
function loadBest() {
  try {
    return Math.max(Scoreboard.best(), Number(localStorage.getItem(BEST_KEY)) || 0);
  } catch { return Scoreboard.best(); }
}
function storeBest(value) {
  try { localStorage.setItem(BEST_KEY, String(value)); } catch {}
}
let best = loadBest();
let shownScore = -1;
let lastRun = null;

let keyHeld = false;
let keyStart = 0;

function newChicken() {
  return {
    x: 190,
    y: GROUND,
    vy: 0,
    grounded: true,
    airT: 0,
    peak: 0,
    runPhase: 0,
    squash: 0,
    dead: false,
    deathT: 0,
    rot: 0,
  };
}

function resetRun() {
  chicken = newChicken();
  obstacles = [];
  popups = [];
  fx.clear();
  dist = 0;
  bonus = 0;
  speed = BASE_SPEED;
  spawnIn = 650;
  perfects = 0;
  cleared = 0;
  lastMilestone = 0;
  lastType = '';
  sameCount = 0;
  bufferedAt = -1;
  shake = 0;
  flash = 0;
}
resetRun();

const currentScore = () => Math.floor(dist) + bonus;

// ---- Input ---------------------------------------------------------------
function keyLevel() {
  return keyHeld ? 0.25 + 0.75 * clamp((now - keyStart) / BOOST_WINDOW, 0, 1) : 0;
}
const inputLevel = () => Math.max(mic.level, keyLevel());

function canControl() {
  return (state === 'playing' || state === 'menu' || (state === 'countdown' && !resumeFreeze)) && !chicken.dead;
}

function onJumpInput(level) {
  if (!canControl()) return;
  if (chicken.grounded) {
    jump(level);
  } else if (chicken.vy > 0 && GROUND - chicken.y < 90) {
    bufferedAt = now;
    bufferedLevel = level;
  }
}
mic.onOnset = onJumpInput;

function jump(p) {
  const c = chicken;
  c.peak = p;
  c.vy = -velocityFor(heightFor(p));
  c.grounded = false;
  c.airT = 0;
  bufferedAt = -1;
  lastJumpPower = p;
  sound.jump(p);
  fx.emit('dust', c.x - 6, GROUND - 2, 4 + Math.round(p * 8), { spread: 0.8 + p });
}

function pressStart() {
  if (keyHeld) return;
  sound.resume();
  keyHeld = true;
  keyStart = now;
  onJumpInput(keyLevel());
}
function pressEnd() {
  keyHeld = false;
}

const JUMP_KEYS = new Set(['Space', 'ArrowUp', 'KeyW']);
window.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLInputElement && e.target.type === 'text';
  if (typing) return;
  if (JUMP_KEYS.has(e.code)) {
    e.preventDefault();
    if (!e.repeat) pressStart();
  } else if (e.code === 'KeyP' || e.code === 'Escape') {
    if (state === 'playing') pauseGame();
    else if (state === 'paused') resumeGame();
  }
});
window.addEventListener('keyup', (e) => {
  if (JUMP_KEYS.has(e.code)) pressEnd();
});
canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  pressStart();
});
stage.addEventListener('contextmenu', (e) => {
  if (e.target === canvas) e.preventDefault();
});
if (window.matchMedia('(pointer: coarse)').matches) {
  $('kbBtn').textContent = 'Play with touch';
}
window.addEventListener('pointerup', pressEnd);
window.addEventListener('pointercancel', pressEnd);
window.addEventListener('blur', pressEnd);

document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'playing') pauseGame();
});

// ---- Flow ----------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setCount(big, sub) {
  ui.countBig.textContent = big;
  ui.countSub.textContent = sub;
  // restart pop animation
  ui.countBig.style.animation = 'none';
  void ui.countBig.offsetWidth;
  ui.countBig.style.animation = '';
}

const MIC_ERRORS = {
  denied: 'Microphone access was blocked. Allow it in your browser’s site settings, or play with the keyboard.',
  nodevice: 'No microphone was found. Plug one in, or play with the keyboard.',
  unsupported: 'This browser can’t use the microphone here. Try opening the game in a new tab.',
  error: 'The microphone couldn’t start. Try opening the game in a new tab, or play with the keyboard.',
};

function micErrorUI() {
  ui.micMsg.textContent = MIC_ERRORS[mic.status] || MIC_ERRORS.error;
  ui.micMsg.classList.add('error');
  ui.kbRow.hidden = false;
}

function updateMicUI() {
  ui.calBtn.hidden = mic.status !== 'on';
  if (mic.status === 'on') {
    ui.micMsg.classList.remove('error');
    ui.micMsg.textContent = calibrated ? `Mic ready · background noise ${Math.round(mic.floor)} dB` : 'Mic ready';
    ui.kbRow.hidden = true;
  }
}

async function ensureMic() {
  if (mic.status === 'on' || keyboardOnly) return true;
  showScreen('countdown');
  setCount('', 'Allow microphone access…');
  try {
    await mic.start(sound.ctx);
    return true;
  } catch {
    showScreen('menu');
    state = 'menu';
    micErrorUI();
    return false;
  }
}

async function calibrate() {
  const token = ++countToken;
  state = 'countdown';
  resumeFreeze = true;
  showScreen('countdown');
  sound.stopMusic();
  setCount('Shh…', 'Measuring background noise – stay quiet');
  mic.beginCalibration();
  await sleep(1100);
  const floor = mic.endCalibration();
  calibrated = true;
  updateMicUI();
  if (token !== countToken) return false;
  setCount('OK', `Background noise ${Math.round(floor)} dB`);
  await sleep(550);
  return token === countToken;
}

async function countdown(freeze) {
  const token = ++countToken;
  state = 'countdown';
  resumeFreeze = freeze;
  showScreen('countdown');
  for (const n of [3, 2, 1]) {
    setCount(String(n), n === 3 ? 'Whisper = hop · SCREAM = leap' : 'Get ready');
    sound.beep(false);
    await sleep(650);
    if (token !== countToken) return;
  }
  setCount('GO!', '');
  sound.beep(true);
  state = 'playing';
  resumeFreeze = false;
  sound.startMusic();
  await sleep(450);
  if (token === countToken && state === 'playing') showScreen(null);
}

async function startGame() {
  sound.init();
  sound.resume();
  if (!(await ensureMic())) return;
  resetRun();
  updateMicUI();
  if (mic.status === 'on' && !calibrated) {
    if (!(await calibrate())) return;
  }
  countdown(false);
}

function pauseGame() {
  if (state !== 'playing') return;
  state = 'paused';
  sound.stopMusic();
  showScreen('pause');
}

function resumeGame() {
  if (state !== 'paused') return;
  countdown(true);
}

function toMenu() {
  countToken++;
  sound.stopMusic();
  resetRun();
  state = 'menu';
  updateMicUI();
  showScreen('menu');
}

function die() {
  const c = chicken;
  c.dead = true;
  c.grounded = false;
  c.vy = -820;
  c.deathT = 0;
  state = 'dying';
  shake = 16;
  flash = 0.5;
  sound.stopMusic();
  sound.die();
  fx.emit('feather', c.x + 4, c.y - 32, 22);
}

function gameOver() {
  state = 'over';
  const score = currentScore();
  const prevBest = best;
  const isBest = score > prevBest;
  best = Math.max(best, score);
  storeBest(best);
  lastRun = { score, perfects, dist: Math.floor(dist), rank: 0 };

  $('finalScore').textContent = score.toLocaleString();
  $('statDist').textContent = `${Math.floor(dist)} m`;
  $('statCleared').textContent = String(cleared);
  $('statPerfect').textContent = String(perfects);
  $('statBest').textContent = best.toLocaleString();
  $('newBest').hidden = !isBest;
  $('savedMsg').hidden = true;
  const form = $('nameForm');
  form.hidden = !Scoreboard.qualifies(score);
  $('nameInput').value = settings.name || '';
  showScreen('over');
  if (!form.hidden) setTimeout(() => $('nameInput').focus(), 300);
  else $('againBtn').focus();
}

function saveScore() {
  if (!lastRun) return;
  const name = $('nameInput').value.trim() || 'Chicken';
  settings.name = name;
  saveSettings();
  lastRun.rank = Scoreboard.add({ name, score: lastRun.score, perfects: lastRun.perfects, dist: lastRun.dist });
  $('nameForm').hidden = true;
  const msg = $('savedMsg');
  msg.hidden = false;
  msg.textContent = `Saved! You’re #${lastRun.rank} on the scoreboard.`;
  best = Math.max(best, Scoreboard.best());
  $('againBtn').focus();
}

function renderBoard() {
  const body = $('boardBody');
  body.replaceChildren();
  const list = Scoreboard.load();
  $('boardEmpty').hidden = list.length > 0;
  list.forEach((e, i) => {
    const tr = document.createElement('tr');
    if (i === 0) tr.className = 'top';
    if (lastRun && lastRun.rank === i + 1) tr.className = 'mine';
    for (const v of [i + 1, e.name, e.score.toLocaleString(), e.perfects ?? 0, `${e.dist ?? 0} m`]) {
      const td = document.createElement('td');
      td.textContent = String(v);
      tr.appendChild(td);
    }
    body.appendChild(tr);
  });
}

function openBoard(from) {
  boardReturn = from;
  if (from === 'menu') state = 'menu';
  renderBoard();
  showScreen('board');
  $('boardBack').focus();
}

// ---- Buttons --------------------------------------------------------------
$('playBtn').addEventListener('click', startGame);
$('kbBtn').addEventListener('click', () => {
  keyboardOnly = true;
  ui.kbRow.hidden = true;
  ui.micMsg.textContent = 'Keyboard mode: hold Space longer for higher jumps.';
  ui.micMsg.classList.remove('error');
  startGame();
});
$('boardBtn').addEventListener('click', () => openBoard('menu'));
$('overBoardBtn').addEventListener('click', () => openBoard('over'));
$('boardBack').addEventListener('click', () => showScreen(boardReturn));
$('boardClear').addEventListener('click', () => {
  if (confirm('Clear all saved scores on this device?')) {
    Scoreboard.clear();
    best = 0;
    storeBest(0);
    renderBoard();
  }
});
$('resumeBtn').addEventListener('click', resumeGame);
$('restartBtn').addEventListener('click', () => {
  resetRun();
  countdown(false);
});
$('recalBtn').addEventListener('click', async () => {
  if (mic.status !== 'on') return;
  if (await calibrate()) countdown(true);
});
$('calBtn').addEventListener('click', async () => {
  if (mic.status !== 'on') return;
  if (await calibrate()) {
    state = 'menu';
    resumeFreeze = false;
    showScreen('menu');
  }
});
$('menuBtn').addEventListener('click', toMenu);
$('overMenuBtn').addEventListener('click', toMenu);
$('againBtn').addEventListener('click', () => {
  resetRun();
  countdown(false);
});
$('nameForm').addEventListener('submit', (e) => {
  e.preventDefault();
  saveScore();
});
$('nameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229)) e.preventDefault();
});
ui.pauseBtn.addEventListener('click', () => (state === 'paused' ? resumeGame() : pauseGame()));
ui.musicBtn.addEventListener('click', () => {
  sound.musicOn = !sound.musicOn;
  settings.music = sound.musicOn;
  saveSettings();
  ui.musicBtn.setAttribute('aria-pressed', String(sound.musicOn));
  if (sound.musicOn && state === 'playing') sound.startMusic();
  else sound.stopMusic();
});
ui.musicBtn.setAttribute('aria-pressed', String(sound.musicOn));

const sliders = [
  [$('sens'), $('sensOut')],
  [$('sens2'), $('sensOut2')],
];
function setSensitivity(v) {
  mic.sensitivity = v;
  settings.sensitivity = v;
  saveSettings();
  for (const [s, o] of sliders) {
    s.value = String(v);
    o.textContent = String(v);
  }
}
for (const [s] of sliders) s.addEventListener('input', () => setSensitivity(Number(s.value)));
setSensitivity(settings.sensitivity);

// ---- Simulation -----------------------------------------------------------
function difficulty() {
  return clamp(dist / 1400, 0, 1);
}

function spawnObstacle() {
  const d = difficulty();
  const pool = Object.entries(OBSTACLE_TYPES).filter(([k, t]) => d >= t.minD && !(k === lastType && sameCount >= 2));
  // later in the run, taller obstacles get more common so big screams matter
  const weights = pool.map(([, t]) => t.weight * (1 + d * (t.h / 100)));
  let r = Math.random() * weights.reduce((a, b) => a + b, 0);
  let i = 0;
  while (r > weights[i]) r -= weights[i++];
  const [type, t] = pool[Math.min(i, pool.length - 1)];
  sameCount = type === lastType ? sameCount + 1 : 1;
  lastType = type;
  obstacles.push({ type, x: W + 30, w: t.w, h: t.h, judged: false, minClear: Infinity });

  const need = Math.min(MAX_JUMP, t.h + 35);
  const airTime = (2 * velocityFor(need)) / GRAVITY;
  spawnIn = t.w + speed * (airTime + 0.42) + Math.random() * speed * (0.95 - 0.45 * d);
}

function judge(o) {
  cleared++;
  let text;
  let color;
  let pts;
  if (o.minClear < 40) {
    text = 'PERFECT';
    color = '#ffc93c';
    pts = 15;
    perfects++;
    sound.perfect();
    fx.emit('spark', chicken.x, chicken.y - 30, 10, { color: '#ffc93c' });
  } else if (o.minClear < 100) {
    text = 'GOOD';
    color = '#8fd16d';
    pts = 5;
    sound.good();
  } else {
    text = 'TOO HIGH';
    color = '#bfe6f7';
    pts = 1;
    sound.meh();
  }
  bonus += pts;
  popups.push({ text: `${text} +${pts}`, x: chicken.x + 10, y: chicken.y - 80, life: 0, max: 0.9, color, size: 26 });
}

function updateChicken(dt, spd) {
  const c = chicken;
  if (c.dead) {
    c.deathT += dt;
    c.vy += GRAVITY * 0.7 * dt;
    c.y += c.vy * dt;
    c.x += 60 * dt;
    c.rot += 7 * dt;
    if (state === 'dying' && c.deathT > 1.15) gameOver();
    return;
  }
  if (state === 'countdown' && resumeFreeze) return;

  c.squash = Math.max(0, c.squash - dt * 6);

  if (c.grounded) {
    c.runPhase += dt * (spd / 26 + 4);
    return;
  }

  c.airT += dt;
  // Boost window: the first frames of a shout are often only partly captured,
  // so if the voice gets louder right after takeoff we raise the apex to match it.
  const L = inputLevel();
  if (c.airT < BOOST_WINDOW && c.vy < 0 && L > c.peak) {
    c.peak = L;
    lastJumpPower = L;
    const remaining = heightFor(L) - (GROUND - c.y);
    if (remaining > 0) {
      const v = -velocityFor(remaining);
      if (v < c.vy) c.vy = v;
    }
  }

  c.y += c.vy * dt + 0.5 * GRAVITY * dt * dt;
  c.vy += GRAVITY * dt;

  if (c.y >= GROUND) {
    const impact = c.vy;
    c.y = GROUND;
    c.vy = 0;
    c.grounded = true;
    c.squash = clamp(impact / 1300, 0.2, 1);
    sound.land();
    fx.emit('dust', c.x, GROUND - 2, 3 + Math.round(c.squash * 7));
    if (bufferedAt > 0 && now - bufferedAt < JUMP_BUFFER) jump(Math.max(bufferedLevel, inputLevel()));
  }
}

function update(dt) {
  if (state === 'paused' || (state === 'countdown' && resumeFreeze)) {
    if (state === 'countdown') {
      fx.update(dt);
    }
    return;
  }

  let spd;
  if (state === 'playing') spd = speed;
  else if (state === 'dying') spd = speed * Math.max(0, 1 - chicken.deathT * 2.5);
  else if (state === 'over') spd = 0;
  else spd = 240;

  world.update(dt, spd);
  fx.update(dt);
  shake = Math.max(0, shake - dt * 40);
  flash = Math.max(0, flash - dt * 2);
  for (let i = popups.length - 1; i >= 0; i--) {
    popups[i].life += dt;
    popups[i].y -= 40 * dt;
    if (popups[i].life > popups[i].max) popups.splice(i, 1);
  }

  if (state === 'playing') {
    const d = difficulty();
    speed = BASE_SPEED + (MAX_SPEED - BASE_SPEED) * Math.pow(d, 0.9);
    dist += (spd * dt) / PX_PER_M;
    spawnIn -= spd * dt;
    if (spawnIn <= 0) spawnObstacle();

    const milestone = Math.floor(currentScore() / 500);
    if (milestone > lastMilestone) {
      lastMilestone = milestone;
      sound.milestone();
      popups.push({ text: `${milestone * 500}!`, x: W / 2, y: 170, life: 0, max: 1.2, color: '#ffffff', size: 54 });
    }
  }

  if (state === 'playing' || state === 'dying') {
    const c = chicken;
    const cl = c.x - 14;
    const cr = c.x + 16;
    for (let i = obstacles.length - 1; i >= 0; i--) {
      const o = obstacles[i];
      o.x -= spd * dt;
      if (o.x + o.w < -40) {
        obstacles.splice(i, 1);
        continue;
      }
      if (state !== 'playing') continue;
      if (!o.judged) {
        if (cr > o.x && cl < o.x + o.w) o.minClear = Math.min(o.minClear, GROUND - o.h - c.y);
        if (o.x + o.w < cl) {
          o.judged = true;
          judge(o);
        }
      }
      const hit = cr > o.x + 5 && cl < o.x + o.w - 5 && c.y - 3 > GROUND - o.h + 5 && c.y - 50 < GROUND;
      if (hit && !c.dead) die();
    }
  }

  updateChicken(dt, spd);
}

// ---- Rendering ------------------------------------------------------------
// The world is 960x540 with the ground anchored to the bottom of the screen.
// Wide screens show the full width; tall (portrait) screens zoom in so the
// chicken stays big, showing at least PORTRAIT_VIEW_W px of look-ahead, and
// the extra height above becomes sky.
const PORTRAIT_VIEW_W = 600;
let offY = 0;
function resize() {
  const r = stage.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(r.width * dpr));
  canvas.height = Math.max(1, Math.round(r.height * dpr));
  const viewW = r.width / r.height >= 1.2 ? W : PORTRAIT_VIEW_W;
  scale = Math.min(canvas.width / viewW, canvas.height / H);
  offY = canvas.height / scale - H;
  world.sky = null;
}
new ResizeObserver(resize).observe(stage);
resize();

function render() {
  const sx = shake ? (Math.random() - 0.5) * shake : 0;
  const sy = shake ? (Math.random() - 0.5) * shake : 0;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = Math.floor(currentScore() / 1000) % 2 ? '#101b42' : '#5fb8e6';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, sx * scale, (offY + sy) * scale);
  world.draw(ctx, currentScore());

  for (const o of obstacles) drawObstacle(ctx, o, GROUND);

  const c = chicken;
  if (!c.dead) {
    const alt = GROUND - c.y;
    const s = Math.max(0.3, 1 - alt / 360);
    ctx.fillStyle = `rgba(43,29,20,${0.08 + 0.14 * s})`;
    ctx.beginPath();
    ctx.ellipse(c.x + 2, GROUND + 3, 24 * s, 5 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  drawChicken(ctx, c, now);
  fx.draw(ctx);

  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  for (const p of popups) {
    const a = 1 - p.life / p.max;
    const pop = Math.min(1, p.life / 0.12);
    ctx.globalAlpha = a;
    ctx.font = `${Math.round(p.size * (0.7 + 0.3 * pop))}px "Lilita One", sans-serif`;
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#2b1d14';
    ctx.strokeText(p.text, p.x, p.y);
    ctx.fillStyle = p.color;
    ctx.fillText(p.text, p.x, p.y);
  }
  ctx.globalAlpha = 1;

  if (flash > 0) {
    ctx.fillStyle = `rgba(255,248,236,${flash})`;
    ctx.fillRect(0, -offY, W, H + offY);
  }
}

function updateHud(dt) {
  const s = currentScore();
  if (s !== shownScore) {
    shownScore = s;
    ui.score.textContent = s.toLocaleString();
  }
  const b = Math.max(best, state === 'playing' ? s : 0);
  const bt = b.toLocaleString();
  if (ui.best.textContent !== bt) ui.best.textContent = bt;

  if (mic.status === 'on') {
    const pos = mic.meterPos(mic.env);
    const gatePos = mic.meterPos(mic.gate);
    meterPeak = Math.max(pos, meterPeak - dt * 0.6);
    ui.meterFill.style.transform = `scaleX(${pos.toFixed(3)})`;
    ui.meterFill.classList.toggle('gated', mic.env < mic.gate);
    const trackW = ui.meterFill.parentElement.clientWidth;
    ui.meterGate.style.transform = `translateX(${(gatePos * trackW).toFixed(1)}px)`;
    ui.meterPeak.style.transform = `translateX(${(meterPeak * trackW - 3).toFixed(1)}px)`;
    const label = mic.calSamples ? 'Calibrating…' : mic.env < mic.gate ? 'Voice · quiet' : 'Voice';
    if (ui.meterLabel.textContent !== label) ui.meterLabel.textContent = label;
  } else {
    const k = keyLevel();
    ui.meterFill.style.transform = `scaleX(${k.toFixed(3)})`;
    const label = keyboardOnly ? 'Keyboard' : 'Mic off';
    if (ui.meterLabel.textContent !== label) ui.meterLabel.textContent = label;
  }
  const pt = `Jump ${Math.round(lastJumpPower * 100)}%`;
  if (ui.powerText.textContent !== pt) ui.powerText.textContent = pt;
  ui.pauseBtn.setAttribute('aria-label', state === 'paused' ? 'Resume' : 'Pause');
}

// ---- Loop -----------------------------------------------------------------
let last = performance.now();
function frame(ts) {
  let dt = (ts - last) / 1000;
  last = ts;
  if (dt > 0.05) dt = 0.05;
  if (dt < 0) dt = 0;
  now = ts / 1000;
  mic.update(now, dt);
  update(dt);
  render();
  updateHud(dt);
  requestAnimationFrame(frame);
}
ui.best.textContent = best.toLocaleString();
requestAnimationFrame(frame);

})();
