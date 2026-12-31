(function () {
  'use strict';
  const { Engine, World, Bodies, Body, Composite, Events } = Matter;

  /* =====================================================================
   *  Stack & Snap — v2.7
   *  - fixed 60 Hz physics step + render interpolation (identical feel on 60/90/120 Hz screens)
   *  - spring-driven squash/stretch, trauma-based camera shake, hit-stop & slow-mo
   *  - telegraphed wind gusts, landing guide, Heart / Puff Snaplings, perfect + stacked bonuses
   * ===================================================================== */

  const STEP = 1000 / 60;                       // physics step (ms) — never varies
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const easeOutBack = (t) => { const u = t - 1; return 1 + 2.70158 * u * u * u + 1.70158 * u * u; };
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shade(hex, amt) {                    // amt -1 (black) .. +1 (white)
    const n = parseInt(hex.slice(1), 16);
    const t = amt < 0 ? 0 : 255, p = Math.abs(amt);
    const r = Math.round(((n >> 16) & 255) * (1 - p) + t * p);
    const g = Math.round(((n >> 8) & 255) * (1 - p) + t * p);
    const b = Math.round((n & 255) * (1 - p) + t * p);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  function stepSpring(s, k, c, dt) {            // semi-implicit Euler, sub-stepped for stability
    const n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
    for (let i = 0; i < n; i++) { s.v += (-k * s.x - c * s.v) * h; s.x += s.v * h; }
  }
  function roundRectPath(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  /* ---------- tunables (balance lives here; the test harness overrides them) ---------- */
  const TUNE = {
    fallBoost: 0.55,          // extra gravity on a dropped piece until it lands: snappier, same stacking physics
    spawnDelayMs: 380,        // gap between a drop and the next piece appearing
    flightMs: 300,           // next-piece flies from the NEXT slot to the drop point
    bufferMs: 320,            // taps made slightly early still count (input buffering)
    comboWindowMs: 2000, comboCap: 6,      // bonus = min(combo, cap) * 3 — rhythm pays, but spamming can't out-score careful play
    springK: 2.2e-6, springD: 6e-5, softAngle: 0.19, maxAngle: 0.26,   // lively seesaw: ~2.5 rad/s natural frequency, damping ratio ~0.6
    trayDensity: 0.007,
    slideTilt: 0.16, graceMs: 6000, graceMinMs: 4200, slideRampMs: 4000, slideStep: 0.12,
    gustBaseMs: 6200, gustMinMs: 2600, gustStepMs: 800, telegraphMs: 850,
    gustKick: 0.0025, gustKickPerLevel: 0.0009,
    levelEvery: 200,
    perfectBonus: 3, stackBonus: 3, puffBonus: 3,
    heartMinGap: 6, heartChance: 0.16,
    trayFrac: 0.76, trayMax: 440,   // plank width as a fraction of the screen (capped)
    trayAir: 0,            // Matter frictionAir on the plank (also damps its rotation!)
    trayInertiaMul: 0.25,        // plank rotational inertia (lower = livelier seesaw); spring K/D are defined against the ORIGINAL inertia
    trayMassMul: 20,          // plank translational mass multiplier (inertia is kept) — stops pile-ups pushing it down
    substeps: 3,              // physics sub-steps per 60 Hz tick (stiffer contacts, no tunnelling, calmer piles)
    posIter: 10, velIter: 8,  // Matter solver iterations
    slop: 0.05,               // Matter contact slop
    rollRes: 1,               // rolling-resistance hack on/off
    chamfer: 1,               // round the hulls (0 = sharp, original shapes)
    wChonk: 0.10, wChonkPerLevel: 0.008, wBoing: 0.10, wPip: 0.10, wStar: 0.05, wPuff: 0.06,
    wBeam: 0.09, wDome: 0.07, beamFrom: 8, domeFrom: 16,   // new shapes join as the round goes on (by pieces dealt)
    bagSize: 20,              // shuffle-bag size: guarantees variety, caps heavy-piece streaks
    director: 1,              // gentle, bounded difficulty director (0 = pure bag)
    directorStress: 0.55,     // stress above this -> the next heavy piece is swapped for a gentler one
    predK: 0.000238           // plank tilt (rad) per unit of (mass x lever arm), measured on the real physics: drives the tilt preview
  };
  const BASE_TUNE = Object.assign({}, TUNE);

  /* difficulty presets: overlays on the base tuning (Classic = base) */
  const MODES = {
    chill: { label: 'Chill', trayFrac: 0.80, trayMax: 460, gustBaseMs: 7800, gustMinMs: 3600, gustKick: 0.0020, gustKickPerLevel: 0.0007,
             graceMs: 7500, graceMinMs: 5400, heartChance: 0.22, heartMinGap: 5, wChonk: 0.08, wChonkPerLevel: 0.006, directorStress: 0.45 },
    classic: { label: 'Classic' },
    tricky: { label: 'Tricky', trayFrac: 0.68, gustBaseMs: 5200, gustMinMs: 2200, gustKick: 0.0031, gustKickPerLevel: 0.0011,
              graceMs: 4800, graceMinMs: 3200, heartChance: 0.1, heartMinGap: 9, wChonk: 0.13, wChonkPerLevel: 0.012, director: 0 }
  };
  function applyMode(m) { Object.assign(TUNE, BASE_TUNE, MODES[m] || {}); delete TUNE.label; }

  const Q = new URLSearchParams(location.search);
  const OS_REDUCE = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  let REDUCE = OS_REDUCE;

  /* ---------- settings: tiny, validated, persisted ---------- */
  const SET_KEY = 'stackSnapSettings';
  const S = { haptics: true, guide: true, preview: true, calm: false, lefty: false, mode: 'classic' };
  try {
    const o = JSON.parse(localStorage.getItem(SET_KEY) || '{}');
    for (const k of ['haptics', 'guide', 'preview', 'calm', 'lefty']) if (typeof o[k] === 'boolean') S[k] = o[k];
    if (o.mode === 'chill' || o.mode === 'classic' || o.mode === 'tricky') S.mode = o.mode;
  } catch (e) { /* corrupt storage: keep defaults */ }
  const saveSettings = () => { try { localStorage.setItem(SET_KEY, JSON.stringify(S)); } catch (e) {} };
  REDUCE = OS_REDUCE || S.calm;
  // lifetime stats + first-run hints (all local, never sent anywhere)
  const STAT_KEY = 'stackSnapStats', SEEN_KEY = 'stackSnapSeen', DAILY_KEY = 'stackSnapDaily';
  const readJSON = (k, d) => { try { const o = JSON.parse(localStorage.getItem(k) || 'null'); return o && typeof o === 'object' ? o : d; } catch (e) { return d; } };
  const writeJSON = (k, o) => { try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) {} };
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const stats = (() => { const o = readJSON(STAT_KEY, {}); return { games: num(o.games, 0), pieces: num(o.pieces, 0), combo: num(o.combo, 0), level: num(o.level, 0), perfects: num(o.perfects, 0) }; })();
  const seen = readJSON(SEEN_KEY, {});

  /* ---------- DOM ---------- */
  const $ = (id) => document.getElementById(id);
  const canvas = $('gameCanvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const scoreEl = $('score'), bestEl = $('best'), livesEl = $('lives');
  const comboEl = $('combo'), comboText = $('comboText'), comboFill = $('comboFill');
  const lvlText = $('lvlText'), lvlFill = $('lvlFill');
  const overlay = $('overlay'), overlayText = $('overlayText');
  const playBtn = $('playBtn'), restartBtn = $('restartBtn'), muteBtn = $('muteBtn'), pauseBtn = $('pauseBtn');
  const tipEl = $('tip'), nextLabel = $('nextLabel');

  const BEST_KEY = 'stackSnapBest', MUTE_KEY = 'stackSnapMute';
  let best = parseInt(localStorage.getItem(BEST_KEY) || '0', 10);
  bestEl.textContent = 'Best: ' + best;

  /* =====================================================================
   *  AUDIO — all synthesized. Master compressor keeps layered hits from clipping.
   * ===================================================================== */
  let audioCtx = null, master = null, noiseBuf = null;
  let muted = localStorage.getItem(MUTE_KEY) === '1';
  let uiReady = false;                       // panel DOM helpers exist (set once the menu code has run)
  function setMuted(v) {
    muted = !!v;
    try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) {}
    muteBtn.textContent = muted ? '🔇' : '🔊';
    muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    if (uiReady) renderPanel();
  }
  setMuted(muted);
  muteBtn.addEventListener('click', () => { setMuted(!muted); muteBtn.blur(); });

  function ensureAudio() {
    if (!audioCtx) {
      try {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const comp = audioCtx.createDynamicsCompressor();
        comp.threshold.value = -14; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.15;
        master = audioCtx.createGain(); master.gain.value = 0.9;
        master.connect(comp); comp.connect(audioCtx.destination);
        const n = audioCtx.sampleRate * 0.6;
        noiseBuf = audioCtx.createBuffer(1, n, audioCtx.sampleRate);
        const d = noiseBuf.getChannelData(0);
        for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
      } catch (e) { audioCtx = null; }
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }
  function tone(freq, dur, type, gain, delay, slideTo) {
    if (muted || !audioCtx) return;
    const t0 = audioCtx.currentTime + (delay || 0);
    const osc = audioCtx.createOscillator(), g = audioCtx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain || 0.1, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(master);
    osc.start(t0); osc.stop(t0 + dur + 0.05);
  }
  function noiseHit(dur, gain, freq, delay, type, q) {
    if (muted || !audioCtx) return;
    const t0 = audioCtx.currentTime + (delay || 0);
    const src = audioCtx.createBufferSource(); src.buffer = noiseBuf;
    const f = audioCtx.createBiquadFilter(); f.type = type || 'lowpass'; f.frequency.value = freq; f.Q.value = q || 0.8;
    const g = audioCtx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(master);
    src.start(t0, Math.random() * 0.3); src.stop(t0 + dur + 0.02);
  }
  const NOTES = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51, 1567.98];   // C-major pentatonic
  const sfx = {
    drop() { tone(520, 0.14, 'sine', 0.05, 0, 260); noiseHit(0.1, 0.025, 2600, 0, 'bandpass', 1.2); },
    land(p, kind) {
      tone(150 - 30 * p + Math.random() * 18, 0.17, 'sine', 0.12 + 0.14 * p, 0, 55);
      noiseHit(0.07 + 0.05 * p, 0.05 + 0.1 * p, 800, 0, 'lowpass');
      tone(380 + Math.random() * 90, 0.05, 'triangle', 0.05 + 0.04 * p);
      if (kind === 'boing') tone(220, 0.22, 'sine', 0.1, 0.02, 680);
      if (kind === 'chonk') tone(72, 0.3, 'sine', 0.2, 0, 38);
      if (kind === 'puff') tone(900, 0.12, 'sine', 0.03, 0, 600);
    },
    combo(n) {
      const f = NOTES[Math.min(n - 2, NOTES.length - 1)];
      tone(f, 0.2, 'triangle', 0.09); tone(f * 2, 0.14, 'sine', 0.045, 0.03);
    },
    perfect() { tone(1318, 0.12, 'sine', 0.07); tone(1760, 0.2, 'sine', 0.06, 0.07); },
    stack() { tone(660, 0.1, 'triangle', 0.06); tone(990, 0.14, 'triangle', 0.05, 0.06); },
    star() { [660, 880, 1100, 1320, 1760].forEach((f, i) => tone(f, 0.18, 'sine', 0.07, i * 0.065)); },
    heart() { tone(523, 0.16, 'triangle', 0.1); tone(659, 0.16, 'triangle', 0.1, 0.1); tone(784, 0.3, 'triangle', 0.11, 0.2); tone(1046, 0.34, 'sine', 0.06, 0.2); },
    levelUp() { [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, 0.22, 'triangle', 0.09, i * 0.08)); },
    windWarn() { noiseHit(0.85, 0.07, 500, 0, 'bandpass', 2); },
    gust() { noiseHit(0.5, 0.12, 1400, 0, 'bandpass', 1.4); tone(90, 0.3, 'sawtooth', 0.04, 0, 60); },
    creak() { tone(96 + Math.random() * 14, 0.35, 'sawtooth', 0.03, 0, 78); },
    lose() { tone(300, 0.2, 'triangle', 0.12, 0, 160); tone(180, 0.35, 'triangle', 0.12, 0.12, 90); },
    over() { [400, 300, 200, 130].forEach((f, i) => tone(f, 0.32, 'triangle', 0.1, i * 0.17)); },
    pause() { tone(440, 0.08, 'sine', 0.05); }
  };
  function buzz(p) { if (!REDUCE && S.haptics && navigator.vibrate) { try { navigator.vibrate(p); } catch (e) {} } }

  /* =====================================================================
   *  SNAPLINGS — specs, bodies, cached sprites
   * ===================================================================== */
  const SKINS = [
    ['#ff8a80', '#ff5252'], ['#ffd166', '#ffb020'], ['#82e9de', '#26c6a2'],
    ['#8ecdf7', '#3f9ff0'], ['#b39dff', '#8c6bf0'], ['#ffb0d8', '#ff70b8']
  ];
  const SHAPES = ['box', 'circle', 'triangle'];
  let rng = mulberry32(Date.now() >>> 0);            // environment RNG (wind) — seedable for the harness and the daily run
  const rnd = () => rng();
  let sinceHeart = 0, forceKind = null;
  let runSeed = 1, pieceIdx = 0, bag = [], bagNo = 0, lastKind = '', swapStreak = 0, dailyRun = false;
  let stress = 0, lostLifeAt = -1e9;              // director input: 0 calm .. 1 in trouble

  /* How gentle a kind is for the plank (higher = harsher). The director only ever swaps within the next 3 bagged pieces. */
  const HARSH = { puff: 0, heart: 0, pip: 1, normal: 2, dome: 2, star: 2, beam: 3, boing: 4, chonk: 5 };
  const pieceRng = (idx) => mulberry32((runSeed ^ Math.imul(idx + 1, 0x9E3779B1)) >>> 0);

  // Shuffle-bag (the Tetris-guideline idea): every ~20 pieces you get a fixed mix, so droughts and streaks are impossible.
  function refillBag() {
    const br = mulberry32((runSeed ^ Math.imul(bagNo + 7, 0x85EBCA6B)) >>> 0); bagNo++;
    const lvl = 1 + pieceIdx / 12;                 // difficulty ramps with pieces dealt (deterministic for the daily run)
    const N = TUNE.bagSize;
    const w = {
      star: TUNE.wStar, chonk: TUNE.wChonk + Math.min(lvl - 1, 6) * TUNE.wChonkPerLevel, boing: TUNE.wBoing, puff: TUNE.wPuff, pip: TUNE.wPip,
      beam: pieceIdx >= TUNE.beamFrom ? TUNE.wBeam : 0, dome: pieceIdx >= TUNE.domeFrom ? TUNE.wDome : 0
    };
    const items = [];
    for (const k in w) { const c = Math.floor(w[k] * N + br()); for (let i = 0; i < c; i++) items.push(k); }
    while (items.length < N) items.push('normal');
    for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(br() * (i + 1)); const t = items[i]; items[i] = items[j]; items[j] = t; }
    // never the same special twice in a row (also across the bag boundary: the bag is dealt from the END)
    let prev = lastKind;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i] !== 'normal' && items[i] === prev) {
        let j = i - 1; while (j >= 0 && (items[j] === prev)) j--;
        if (j >= 0) { const t = items[i]; items[i] = items[j]; items[j] = t; }
      }
      prev = items[i];
    }
    bag = items;
  }

  function dealKind(pr) {
    if (!bag.length) refillBag();
    // a heart is offered when you're hurt (pity timer); the displaced bag piece is NOT consumed
    const hurt = lives < 3 && sinceHeart >= TUNE.heartMinGap;
    if (hurt && pr() < TUNE.heartChance + (TUNE.director && !dailyRun ? 0.14 * stress : 0)) return 'heart';
    let top = bag.length - 1;
    if (TUNE.director && !dailyRun && stress > TUNE.directorStress && swapStreak < 2) {
      let bi = top;
      for (let j = 1; j <= 2 && top - j >= 0; j++) if (HARSH[bag[top - j]] < HARSH[bag[bi]]) bi = top - j;
      if (HARSH[bag[top]] >= 4 && bi !== top) { const t = bag[top]; bag[top] = bag[bi]; bag[bi] = t; swapStreak++; }
      else swapStreak = 0;
    } else swapStreak = 0;
    const k = bag.pop();
    lastKind = k;
    return k;
  }

  function makeSpec() {
    const idx = pieceIdx++;
    const pr = pieceRng(idx);                        // each piece rolls its own dice: the sequence never depends on what the player did
    let kind;
    if (forceKind) { kind = forceKind; forceKind = null; } else kind = dealKind(pr);
    sinceHeart = kind === 'heart' ? 0 : sinceHeart + 1;
    const skin = () => SKINS[Math.floor(pr() * SKINS.length)];
    let spec;
    switch (kind) {
      case 'star':  spec = { kind, type: 'circle', skin: ['#ffe082', '#ffb300'], size: 30 }; break;
      case 'heart': spec = { kind, type: 'circle', skin: ['#ff9ec0', '#ff4f8b'], size: 32 }; break;
      case 'puff':  spec = { kind, type: 'circle', skin: ['#ffffff', '#cfe6ff'], size: 34 }; break;
      case 'chonk': spec = { kind, type: 'box', skin: ['#7986cb', '#3949ab'], size: 46 + pr() * 8 }; break;
      case 'boing': spec = { kind, type: 'circle', skin: ['#8effa9', '#2ecc71'], size: 28 + pr() * 8 }; break;
      case 'beam':  spec = { kind, type: 'poly', shape: 'beam', skin: ['#ffcc80', '#fb8c00'], size: 24 + pr() * 6, rotatable: true }; break;
      case 'dome':  spec = { kind, type: 'poly', shape: 'dome', skin: ['#80deea', '#00acc1'], size: 28 + pr() * 8, rotatable: true }; break;
      case 'pip':   spec = { kind, type: SHAPES[Math.floor(pr() * 2)], skin: skin(), size: 17 + pr() * 6 }; break;
      default:      spec = { kind, type: SHAPES[Math.floor(pr() * 3)], skin: skin(), size: 26 + pr() * 20 };
    }
    spec.phase = pr() * TAU;                         // puff drift phase: part of the physics, so it must be deterministic
    buildBody(spec);
    return spec;
  }

  function buildBody(spec) {
    const o = {
      restitution: spec.kind === 'boing' ? 0.55 : 0.01,
      slop: TUNE.slop,
      friction: 2.2,                    // Matter uses min(friction) of a pair — keep both high
      frictionStatic: 8,
      density: spec.kind === 'chonk' ? 0.005 : spec.kind === 'puff' ? 0.0007 : 0.002
    };
    if (spec.kind === 'puff') o.frictionAir = 0.07;
    let body, rot0 = 0;
    if (spec.type === 'circle') {
      spec.r = spec.size / 1.7;
      body = Bodies.circle(0, 0, spec.r, o);
    } else if (spec.type === 'triangle') {
      if (TUNE.chamfer) o.chamfer = { radius: 5 };
      body = Bodies.polygon(0, 0, 3, spec.size / 1.4, o);
      rot0 = Math.PI / 2;               // Matter's triangle points left; rotate so it points up
      Body.setAngle(body, rot0);
    } else if (spec.shape === 'beam') {
      if (TUNE.chamfer) o.chamfer = { radius: 6 };
      o.density = 0.0016;
      body = Bodies.rectangle(0, 0, spec.size * 3.6, spec.size * 1.0, o);
    } else if (spec.shape === 'dome') {
      const R = spec.size * 1.05, pts = [];                         // half-disc, flat side down (convex: no poly-decomp needed)
      for (let k = 0; k <= 12; k++) { const a = Math.PI + (k / 12) * Math.PI; pts.push({ x: R * Math.cos(a), y: R * Math.sin(a) }); }
      body = Bodies.fromVertices(0, 0, [pts], o);
    } else {
      if (TUNE.chamfer) o.chamfer = { radius: 7 };
      body = Bodies.rectangle(0, 0, spec.size * 1.3, spec.size * 1.3, o);
    }
    // sprite outline = the *physics* hull, so what you see is exactly what collides
    spec.rot0 = rot0;
    if (spec.type !== 'circle') {
      spec.verts = body.vertices.map((v) => ({ x: v.x - body.position.x, y: v.y - body.position.y }));
    }
    spec.halfH = (body.bounds.max.y - body.bounds.min.y) / 2;
    spec.halfW = (body.bounds.max.x - body.bounds.min.x) / 2;
    // distance from the centre of mass down to the lowest point: where squash anchors and shadows land
    spec.foot = spec.type === 'circle' ? spec.r : Math.max.apply(null, spec.verts.map((v) => v.y));
    let rad = spec.type === 'circle' ? spec.r : Math.max.apply(null, spec.verts.map((v) => Math.hypot(v.x, v.y)));
    if (spec.kind === 'puff' || spec.kind === 'heart') rad = spec.r * 1.4;
    spec.ext = Math.ceil(rad) + 8;
    body.label = 'piece';
    body.snap = {
      spec, skin: spec.skin, type: spec.type, size: spec.size, kind: spec.kind, rot0,
      blinkAt: performance.now() + 1200 + Math.random() * 3200, blinkUntil: 0,
      landed: false, sq: { x: 0, v: 0 }, happyUntil: 0, phase: spec.phase || 0, lean: { x: 0, v: 0 },
      halfH: spec.foot, mass: body.mass
    };
    spec.body = body;
  }

  // ----- sprite cache: body art is drawn once, faces/expressions are dynamic -----
  function getSprite(spec) {
    let sp = spec.sprite;
    if (sp && sp.dpr === dpr) return sp;
    const ext = spec.ext;
    const c = document.createElement('canvas');
    c.width = c.height = Math.ceil(ext * 2 * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr); g.translate(ext, ext);
    paintBody(g, spec);
    sp = spec.sprite = { c, ext, dpr };
    return sp;
  }
  function bodyPath(g, spec) {
    g.beginPath();
    if (spec.type === 'circle') { g.arc(0, 0, spec.r, 0, TAU); return; }
    const v = spec.verts;
    g.moveTo(v[0].x, v[0].y);
    for (let i = 1; i < v.length; i++) g.lineTo(v[i].x, v[i].y);
    g.closePath();
  }
  function paintBody(g, spec) {
    const sz = spec.size, hh = spec.halfH;
    g.lineJoin = 'round'; g.lineCap = 'round';
    if (spec.kind === 'puff') { paintPuff(g, spec); return; }
    if (spec.kind === 'heart') { paintHeart(g, spec); return; }
    const grad = g.createLinearGradient(0, -hh, 0, hh);
    grad.addColorStop(0, shade(spec.skin[0], 0.12));
    grad.addColorStop(0.55, spec.skin[0]);
    grad.addColorStop(1, spec.skin[1]);
    bodyPath(g, spec);
    g.fillStyle = grad; g.fill();
    // inner shading, clipped to the hull: dark crescent on the bottom, soft rim light on the top
    g.save(); bodyPath(g, spec); g.clip();
    g.fillStyle = 'rgba(40,10,70,0.14)';
    g.beginPath(); g.ellipse(0, hh * 1.05, spec.halfW * 1.2, hh * 0.55, 0, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 3;
    g.beginPath(); g.ellipse(0, hh * 0.1, spec.halfW * 0.86, hh * 0.9, 0, Math.PI * 1.12, Math.PI * 1.88); g.stroke();
    g.restore();
    bodyPath(g, spec);
    g.strokeStyle = 'rgba(30,10,50,0.55)'; g.lineWidth = 2.5; g.stroke();
    // gloss
    g.fillStyle = 'rgba(255,255,255,0.38)';
    if (spec.type === 'circle') {
      g.beginPath(); g.ellipse(-spec.r * 0.35, -spec.r * 0.5, spec.r * 0.28, spec.r * 0.15, -0.5, 0, TAU); g.fill();
    } else if (spec.type === 'box' || spec.shape === 'beam') {
      roundRectPath(g, -spec.halfW + 6, -hh + 5, spec.halfW * 2 - 12, 7, 3.5); g.fill();
    } else {
      g.beginPath(); g.ellipse(-sz * 0.12, -hh * 0.35, sz * 0.1, sz * 0.055, -0.9, 0, TAU); g.fill();
    }
    if (spec.kind === 'chonk') {                       // weighty: rivets in the corners + darker rim
      g.fillStyle = 'rgba(25,30,80,0.55)';
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        g.beginPath(); g.arc(sx * (spec.halfW - 7), sy * (hh - 7), 2.3, 0, TAU); g.fill();
      }
      bodyPath(g, spec); g.strokeStyle = 'rgba(20,20,70,0.55)'; g.lineWidth = 4; g.stroke();
    }
    if (spec.kind === 'boing') {                       // spring stripe
      g.strokeStyle = 'rgba(255,255,255,0.4)'; g.lineWidth = 2;
      g.beginPath(); g.arc(0, spec.r * 0.12, spec.r * 0.78, Math.PI * 0.2, Math.PI * 0.8); g.stroke();
    }
    if (spec.kind === 'star') {                        // golden ring
      g.strokeStyle = 'rgba(255,248,200,0.8)'; g.lineWidth = 2;
      g.beginPath(); g.arc(0, 0, spec.r - 4, 0, TAU); g.stroke();
    }
  }
  function paintPuff(g, spec) {
    const r = spec.r;
    const puffs = [[0, 0, 1], [-0.62, 0.18, 0.62], [0.62, 0.18, 0.62], [-0.3, -0.5, 0.58], [0.34, -0.48, 0.55]];
    for (const pass of [0, 1]) {
      for (const p of puffs) {
        g.beginPath(); g.arc(p[0] * r, p[1] * r, p[2] * r, 0, TAU);
        if (pass === 0) { g.fillStyle = 'rgba(30,10,50,0.5)'; g.save(); g.lineWidth = 5; g.strokeStyle = 'rgba(30,10,50,0.5)'; g.stroke(); g.restore(); }
        else {
          const gr = g.createRadialGradient(p[0] * r - 3, p[1] * r - 4, 1, p[0] * r, p[1] * r, p[2] * r);
          gr.addColorStop(0, '#ffffff'); gr.addColorStop(1, '#d7ebff');
          g.fillStyle = gr; g.fill();
        }
      }
    }
  }
  function heartPath(g, s) {
    g.beginPath();
    g.moveTo(0, s * 0.9);
    g.bezierCurveTo(-s * 1.5, -s * 0.1, -s * 0.85, -s * 1.15, 0, -s * 0.45);
    g.bezierCurveTo(s * 0.85, -s * 1.15, s * 1.5, -s * 0.1, 0, s * 0.9);
    g.closePath();
  }
  function paintHeart(g, spec) {
    const s = spec.r * 0.95;
    heartPath(g, s);
    const gr = g.createLinearGradient(0, -s, 0, s);
    gr.addColorStop(0, spec.skin[0]); gr.addColorStop(1, spec.skin[1]);
    g.fillStyle = gr; g.fill();
    g.strokeStyle = 'rgba(80,10,40,0.6)'; g.lineWidth = 2.6; g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.5)';
    g.beginPath(); g.ellipse(-s * 0.52, -s * 0.5, s * 0.2, s * 0.11, -0.7, 0, TAU); g.fill();
  }

  /* =====================================================================
   *  STATE
   * ===================================================================== */
  let width = 0, height = 0, dpr = 1;
  let engine, world;
  let tray, wallL, wallR, pivotX = 0, pivotY = 0, trayWidth = 0, trayI0 = 1;
  let currentBody = null, nextSpec = null;
  let state = 'idle';                           // idle | playing | dying | over | paused
  let simTime = 0, vtime = 0;                   // sim clock (ms, advances per fixed step) and visual clock
  let score = 0, bonusScore = 0, dispScore = 0;
  let combo = 0, maxCombo = 0, lastLandTime = -1e9, piecesLanded = 0, perfects = 0;
  let lives = 3, level = 1, stage = 0;
  let spawnTimer = 0, spawnT = 1, bufferedAt = -1e9;
  let targetX = 0, heldX = 0, heldVX = 0, swing = { x: 0, v: 0 };
  let gust = null, lastGustTime = 0, wind = 0;
  let tiltHoldMs = 0, slideRamp = 0, slideWarned = false, creakAt = 0;
  let gameOverTriggered = false, dyingMs = 0;
  let particles = [], popups = [];
  let trauma = 0, flash = { r: 255, g: 60, b: 60, a: 0 };
  let timeScale = 1, timeScaleTarget = 1, hitstop = 0;
  let acc = 0, lastFrame = 0, alpha = 0;
  let momText = '', momStart = 0, momUntil = 0, nextAmbient = 0;
  let fxOn = true;                              // false in the headless balance harness
  let ambient = { r: 255, g: 255, b: 255, a: 0 };
  let zoom = { x: 0, v: 0 }, dip = { x: 0, v: 0 }, momHop = { x: 0, v: 0 }, needle = { x: 0, v: 0 };
  let nextPop = 0;
  let dangerVis = 0;
  let nextSlot = { x: 0, y: 0 };
  let plank = null, vignette = null, dangerGlow = null;
  const lossLog = [], tiltStat = { n: 0, sum: 0, hi: 0, max: 0 };
  let touchAiming = false, usedTouch = false, dropsMade = 0;
  let rot = { x: 0, v: 0 }, rotTarget = 0;            // held-piece rotation (animated angle + 90° target)
  let playMode = 'classic', dailyKey = '';

  /* ---------- Mom's lines (shuffle-bag so she never repeats back to back) ---------- */
  const MOM_LINES = {
    calm: ["You've got this, Milo!", "Steady now...", "Looking good!", "My careful boy!", "Nice and easy, sweetie.", "Eyes on the plank!", "Such a steady hand!", "Breathe, Milo, breathe."],
    worry: ["Careful, sweetie!", "Watch that side!", "Hmm... easy now!", "Oh dear...", "Lean the other way!", "Not so fast, dear!", "Add a counterweight!"],
    panic: ["IT'S TIPPING!!", "AAAH! MILO!", "Watch out!!", "HOLD ON!!", "SWEETIE NO!!"],
    life: ["Oh no!!", "My goodness!", "Milo!!", "Mind the floor!"],
    star: ["Ooh, a golden one!", "So shiny!", "Lucky star!"],
    level: ["That's my boy!", "Level up! Amazing!", "You're a natural!", "Look at you go!"],
    combo: ["Such rhythm!", "Keep it going!", "Wow, so quick!", "Like a pro!"],
    perfect: ["Right on the money!", "Perfect, dear!", "Dead center!"],
    stack: ["Clever stacking!", "Ooh, a tower!", "Smart boy!"],
    heart: ["Aww, thank you!", "Mama's heart!", "A little love!"],
    gust: ["Brr, a draft!", "Window's open!", "Hold steady!", "Here comes the wind!"],
    puff: ["Light as a feather!", "So fluffy!"]
  };
  const bags = {};
  function pickLine(kind) {
    let bag = bags[kind];
    if (!bag || !bag.length) {
      bag = MOM_LINES[kind].slice();
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = bag[i]; bag[i] = bag[j]; bag[j] = t; }
      if (bags[kind + '_last'] === bag[bag.length - 1] && bag.length > 1) bag.unshift(bag.pop());
      bags[kind] = bag;
    }
    const line = bag.pop();
    bags[kind + '_last'] = line;
    return line;
  }
  function momSay(kind, dur) {
    if (!fxOn) return;
    momText = pickLine(kind);
    momStart = vtime;
    momUntil = vtime + (dur || 2400);
  }

  /* =====================================================================
   *  LAYOUT
   * ===================================================================== */
  const KID_RATIO = 475 / 460;
  const kidW = () => Math.min(220, width * 0.52, (height * 0.29 - 14) / KID_RATIO);
  const floorY = () => height * 0.70 + 6 + kidW() * KID_RATIO;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth; height = window.innerHeight;
    canvas.width = Math.floor(width * dpr); canvas.height = Math.floor(height * dpr);
    canvas.style.width = width + 'px'; canvas.style.height = height + 'px';
    if (tray) {
      pivotX = width / 2; pivotY = height * 0.70;
      Body.setPosition(wallL, { x: -20, y: height / 2 });
      Body.setPosition(wallR, { x: width + 20, y: height / 2 });
    }
    // NEXT slot sits under the HUD buttons — measure instead of guessing, so it never drifts off the art
    const mr = muteBtn.getBoundingClientRect(), nl = nextLabel.getBoundingClientRect();
    nextSlot.x = mr.left + mr.width / 2;
    nextSlot.y = (nl.bottom || 84) + 30;
    buildPlank(); buildVignette();
  }
  window.addEventListener('resize', resize);

  function buildVignette() {
    const mk = (inner, col) => {
      const c = document.createElement('canvas');
      c.width = Math.max(2, Math.floor(width / 4)); c.height = Math.max(2, Math.floor(height / 4));
      const g = c.getContext('2d');
      const r = Math.hypot(c.width, c.height) / 2;
      const gr = g.createRadialGradient(c.width / 2, c.height / 2, r * inner, c.width / 2, c.height / 2, r);
      gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, col);
      g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
      return c;
    };
    vignette = mk(0.55, 'rgba(20,6,40,0.5)');
    dangerGlow = mk(0.4, 'rgba(255,40,40,0.75)');
  }

  function buildPlank() {
    const w = trayWidth || Math.min(width * TUNE.trayFrac, TUNE.trayMax), h = 26, pad = 10;
    const c = document.createElement('canvas');
    c.width = Math.ceil((w + pad * 2) * dpr); c.height = Math.ceil((h + pad * 2) * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr); g.translate(w / 2 + pad, h / 2 + pad);
    const R = mulberry32(7);
    const grad = g.createLinearGradient(0, -13, 0, 13);
    grad.addColorStop(0, '#ffc98a'); grad.addColorStop(0.45, '#f0932b'); grad.addColorStop(1, '#b8620f');
    roundRectPath(g, -w / 2, -13, w, 26, 12);
    g.fillStyle = grad; g.fill();
    g.save(); roundRectPath(g, -w / 2, -13, w, 26, 12); g.clip();
    g.lineCap = 'round';
    for (let i = 0; i < 9; i++) {                                // wood grain
      const y = -10 + R() * 20, x0 = -w / 2 + R() * w * 0.5, len = 50 + R() * 130;
      g.strokeStyle = 'rgba(120,60,10,' + (0.16 + R() * 0.16).toFixed(2) + ')'; g.lineWidth = 1 + R() * 1.1;
      g.beginPath(); g.moveTo(x0, y);
      g.bezierCurveTo(x0 + len * 0.3, y + (R() - 0.5) * 4, x0 + len * 0.7, y + (R() - 0.5) * 4, x0 + len, y + (R() - 0.5) * 3);
      g.stroke();
    }
    for (const kx of [-w * 0.22, w * 0.19]) {                    // knots
      g.strokeStyle = 'rgba(110,50,8,0.4)'; g.lineWidth = 1.3;
      for (let k = 1; k <= 3; k++) { g.beginPath(); g.ellipse(kx, 1, 2.4 * k, 1.5 * k, 0, 0, TAU); g.stroke(); }
    }
    g.fillStyle = 'rgba(70,25,0,0.22)';                           // underside shade
    g.fillRect(-w / 2, 6, w, 8);
    g.restore();
    g.strokeStyle = 'rgba(255,244,210,0.75)'; g.lineWidth = 2.6;  // top bevel highlight
    g.beginPath(); g.moveTo(-w / 2 + 14, -9.5); g.lineTo(w / 2 - 14, -9.5); g.stroke();
    g.strokeStyle = 'rgba(110,55,8,0.4)'; g.lineWidth = 1.6;      // end-grain rings
    for (const sx of [-1, 1]) for (let k = 1; k <= 3; k++) { g.beginPath(); g.arc(sx * (w / 2 - 9), 0, 2.6 * k, sx < 0 ? Math.PI * 0.5 : -Math.PI * 0.5, sx < 0 ? Math.PI * 1.5 : Math.PI * 0.5); g.stroke(); }
    roundRectPath(g, -w / 2, -13, w, 26, 12);
    g.strokeStyle = 'rgba(60,25,0,0.62)'; g.lineWidth = 2.5; g.stroke();
    plank = { c, w: w + pad * 2, h: h + pad * 2, ox: w / 2 + pad, oy: h / 2 + pad };
  }

  /* =====================================================================
   *  PHYSICS SETUP
   * ===================================================================== */
  function setup() {
    engine = Engine.create();
    world = engine.world;
    engine.gravity.y = 1;
    engine.positionIterations = TUNE.posIter;   // better contact/friction resolution for tall stacks
    engine.velocityIterations = TUNE.velIter;

    trayWidth = Math.min(width * TUNE.trayFrac, TUNE.trayMax);
    pivotX = width / 2; pivotY = height * 0.70;
    // The tray is a real dynamic body hard-pinned at its centre every step (rotation only),
    // so impacts can never knock it loose — critical on slow mobile frames.
    tray = Bodies.rectangle(pivotX, pivotY, trayWidth, 26, {
      chamfer: { radius: 6 }, label: 'tray',
      density: TUNE.trayDensity, friction: 2.2, frictionStatic: 8, frictionAir: TUNE.trayAir, restitution: 0
    });
    wallL = Bodies.rectangle(-20, height / 2, 40, height * 4, { isStatic: true, label: 'wall' });
    wallR = Bodies.rectangle(width + 20, height / 2, 40, height * 4, { isStatic: true, label: 'wall' });
    trayI0 = tray.inertia;
    if (TUNE.trayMassMul !== 1) Body.setMass(tray, tray.mass * TUNE.trayMassMul);
    Body.setInertia(tray, trayI0 * TUNE.trayInertiaMul);
    World.add(world, [tray, wallL, wallR]);
    buildPlank();

    Events.on(engine, 'beforeUpdate', onBeforeUpdate);
    Events.on(engine, 'afterUpdate', onAfterUpdate);
    Events.on(engine, 'collisionStart', onCollision);
  }

  function onBeforeUpdate() {
    Body.setPosition(tray, { x: pivotX, y: pivotY });
    Body.setVelocity(tray, { x: 0, y: 0 });
    const K = trayI0 * TUNE.springK;            // spring: how far a given weight leans the plank
    const D = trayI0 * TUNE.springD;            // damping: how quickly the swing settles
    const SOFT = TUNE.softAngle, MAX = TUNE.maxAngle;
    tray.torque += -K * tray.angle - D * Body.getAngularVelocity(tray);   // normalized rad/step: identical for any sub-step count
    const gScale = engine.gravity.y * engine.gravity.scale;
    for (const p of Composite.allBodies(world)) {
      if (!p.snap) continue;
      if (p.label === 'piece-falling' && !p.snap.landed) {
        p.force.y += p.mass * gScale * TUNE.fallBoost;                         // snappy fall
        if (p.snap.kind === 'puff') p.force.x += Math.sin(simTime * 0.004 + p.snap.phase) * p.mass * 0.00015;   // drifts
      } else if (TUNE.rollRes && p.label === 'piece-settled' && Body.getSpeed(p) <= 2) {
        // rolling resistance: slow, settled pieces stop rolling downhill so a counterweight stays put
        const v = Body.getVelocity(p);
        Body.setAngularVelocity(p, Body.getAngularVelocity(p) * subPow(0.8));
        Body.setVelocity(p, { x: v.x * subPow(0.88), y: v.y });
      }
    }
    const over = Math.abs(tray.angle) - SOFT;
    if (over > 0) tray.torque += -Math.sign(tray.angle) * K * over * 14;
    if (tray.angle > MAX) { Body.setAngle(tray, MAX); if (Body.getAngularVelocity(tray) > 0) Body.setAngularVelocity(tray, 0); }
    if (tray.angle < -MAX) { Body.setAngle(tray, -MAX); if (Body.getAngularVelocity(tray) < 0) Body.setAngularVelocity(tray, 0); }
  }

  let subIdx = 0, subN = 1, subCap = 3;                // subCap: quality governor — drops on slow devices, never rises mid-session
  const subPow = (f) => Math.pow(f, 1 / subN);          // per-tick damping factor -> per-sub-step factor
  function stepOnce() {
    for (const b of Composite.allBodies(world)) { b.px = b.position.x; b.py = b.position.y; b.pa = b.angle; }
    subN = Math.max(1, Math.min(TUNE.substeps | 0, subCap));
    for (subIdx = 0; subIdx < subN; subIdx++) Engine.update(engine, STEP / subN, 1);
    simTime += STEP;
  }

  /* =====================================================================
   *  SPAWN / DROP / INPUT
   * ===================================================================== */
  const SPAWN_Y = 82;
  function spawnNext() {
    const spec = nextSpec || makeSpec();
    nextSpec = makeSpec();
    const b = spec.body;
    Body.setPosition(b, { x: heldX, y: SPAWN_Y });
    Body.setStatic(b, true);
    World.add(world, b);
    currentBody = b;
    spawnT = fxOn ? 0 : 1;
    swing.x = 0; swing.v = 0;
    rot.x = 0; rot.v = 0; rotTarget = 0;
    if (spec.rotatable) hint('rotate', 'Tap ↻ (or R) to rotate this piece');
    syncRotBtn();
    nextPop = 1;
  }

  function heldPos() {
    // position of the held piece: flies in from the NEXT slot, then hovers
    const t = clamp(spawnT, 0, 1), e = easeOutCubic(t);
    const hover = t >= 1 ? Math.sin(vtime * 0.004) * 2.2 : 0;
    return {
      x: lerp(nextSlot.x, heldX, e),
      y: lerp(nextSlot.y, SPAWN_Y, e) - Math.sin(t * Math.PI) * 46 + hover,
      scale: lerp(0.5, 1, easeOutBack(t))
    };
  }

  function canDrop() { return state === 'playing' && currentBody && spawnT >= 0.55; }

  function dropNow() {
    if (!canDrop()) return false;
    const b = currentBody;
    Body.setPosition(b, { x: spawnT < 1 && fxOn ? b.position.x : clamp(targetX, 30, width - 30), y: b.position.y });
    Body.setAngle(b, b.snap.rot0 + rotTarget + (fxOn ? rot.x + swing.x : 0));
    Body.setStatic(b, false);
    b.label = 'piece-falling';
    Body.setVelocity(b, { x: 0, y: 2.5 });
    Body.setAngularVelocity(b, clamp(swing.v * 0.004, -0.06, 0.06));
    currentBody = null;
    syncRotBtn();
    spawnTimer = TUNE.spawnDelayMs;
    dropsMade++;
    if (fxOn) {
      ensureAudio(); sfx.drop();
      if (dropsMade >= 3) tipEl.classList.add('gone');
    }
    return true;
  }

  function requestDrop() {
    if (!dropNow() && state === 'playing') bufferedAt = simTime;       // too early: remember the tap
  }

  function setAim(clientX, snap) {
    targetX = clamp(clientX, 30, width - 30);
    if (snap) heldX = targetX;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (state !== 'playing') return;
    ensureAudio();
    usedTouch = e.pointerType !== 'mouse';
    setAim(e.clientX, usedTouch);
    if (!usedTouch) { requestDrop(); return; }
    touchAiming = true;                         // touch: drag to aim, release to drop (a quick tap still works)
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  });
  canvas.addEventListener('pointermove', (e) => { if (state === 'playing') setAim(e.clientX, false); });
  canvas.addEventListener('pointerup', (e) => {
    if (!touchAiming) return;
    touchAiming = false;
    setAim(e.clientX, false);
    requestDrop();
  });
  canvas.addEventListener('pointercancel', () => { touchAiming = false; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') { e.preventDefault(); if (state === 'playing') { ensureAudio(); requestDrop(); } }
    else if (e.code === 'ArrowLeft') setAim(targetX - 36, false);
    else if (e.code === 'ArrowRight') setAim(targetX + 36, false);
    else if (e.code === 'KeyR' || e.code === 'ArrowUp') { e.preventDefault(); rotateHeld(1); }
    else if (e.code === 'KeyQ' || e.code === 'ArrowDown') { e.preventDefault(); rotateHeld(-1); }
    else if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
  });

  /* rotation: only beams and domes care (everything else is already symmetrical enough) */
  const rotBtn = $('rotBtn'), srEl = $('sr');
  function rotateHeld(dir) {
    if (state !== 'playing' || !currentBody || !currentBody.snap.spec.rotatable) return;
    const d = dir < 0 ? -1 : 1;
    rotTarget += d * Math.PI / 2;
    if (fxOn) { rot.x -= d * Math.PI / 2; ensureAudio(); sfx.pause(); buzz(8); } else rot.x = 0;
    seen.rotatedOnce = 1;
  }
  function syncRotBtn() { rotBtn.hidden = !(state === 'playing' && currentBody && currentBody.snap.spec.rotatable); }
  rotBtn.addEventListener('click', () => { rotateHeld(1); rotBtn.blur(); });
  const announce = (t) => { srEl.textContent = ''; setTimeout(() => { srEl.textContent = t; }, 40); };

  /* contextual hints: each shows once, ever (local only) */
  let hintT = 0;
  function hint(key, text) {
    if (!fxOn || seen[key] || state !== 'playing') return;
    seen[key] = 1; writeJSON(SEEN_KEY, seen);
    tipEl.textContent = text; tipEl.classList.remove('gone');
    clearTimeout(hintT); hintT = setTimeout(() => tipEl.classList.add('gone'), 3800);
  }

  /* =====================================================================
   *  COLLISIONS / SCORING
   * ===================================================================== */
  function onCollision(evt) {
    for (const pair of evt.pairs) {
      const A = pair.bodyA, B = pair.bodyB;
      if (A.label === 'piece-falling' && A.snap && !A.snap.landed) landed(A, B);
      if (B.label === 'piece-falling' && B.snap && !B.snap.landed) landed(B, A);
    }
  }

  function landed(b, other) {
    const s = b.snap;
    b.label = 'piece-settled';
    s.landed = true;
    const bv = Body.getVelocity(b);
    const impact = clamp(Math.abs(bv.y) / 14, 0, 1);       // 0..1, measured BEFORE the sticky-landing damping
    // sticky landing: kill sideways skid and spin so pieces plant where they touch —
    // makes stacking piece-on-piece (pyramids!) possible. Boings keep their bounce.
    if (s.kind === 'boing') {
      Body.setVelocity(b, { x: bv.x * 0.5, y: bv.y * 0.92 });
      Body.setAngularVelocity(b, Body.getAngularVelocity(b) * 0.5);
    } else {
      Body.setVelocity(b, { x: bv.x * 0.12, y: bv.y * 0.5 });
      Body.setAngularVelocity(b, Body.getAngularVelocity(b) * 0.15);
    }
    piecesLanded++;

    const onPlank = other.label === 'tray', stacked = other.label === 'piece-settled';
    const cos = Math.cos(tray.angle), sin = Math.sin(tray.angle);
    const lx = (b.position.x - tray.position.x) * cos + (b.position.y - tray.position.y) * sin;
    const perfect = onPlank && Math.abs(lx) < trayWidth * 0.09 && s.kind !== 'puff';

    // combo chain
    if (simTime - lastLandTime < TUNE.comboWindowMs) combo++; else combo = 1;
    lastLandTime = simTime;
    if (combo > maxCombo) maxCombo = combo;

    let gain = 5, tags = [], color = '#ffe9a8';
    if (combo > 1) { const cb = Math.min(combo, TUNE.comboCap) * 3; bonusScore += cb; gain += cb; tags.push('COMBO x' + combo); }
    if (perfect) { bonusScore += TUNE.perfectBonus; gain += TUNE.perfectBonus; tags.push('PERFECT'); perfects++; }
    if (stacked && s.kind !== 'puff') { bonusScore += TUNE.stackBonus; gain += TUNE.stackBonus; tags.push('STACKED'); }
    if (s.kind === 'star') { bonusScore += 25; gain += 25; tags.unshift('STAR'); color = '#ffe082'; }
    else if (s.kind === 'chonk') { bonusScore += 10; gain += 10; color = '#aab6fe'; }
    else if (s.kind === 'puff') { bonusScore += TUNE.puffBonus; gain += TUNE.puffBonus; color = '#d7ebff'; }
    else if (s.kind === 'heart') {
      if (lives < 3) { lives++; livesChanged(+1); tags.unshift('+1 LIFE'); color = '#ff9ec0'; }
      else { bonusScore += 15; gain += 15; tags.unshift('BONUS'); }
    }

    if (!fxOn) return;

    // ---- juice: stack several small cues inside ~100 ms ----
    s.sq.v = 3 + impact * 6.5 * (s.kind === 'boing' ? 1.6 : s.kind === 'puff' ? 0.3 : 1);
    s.happyUntil = vtime + (combo > 1 || perfect ? 900 : 450);
    const mass = clamp(s.mass / 8, 0.25, 2.2);
    dip.v += (45 + impact * 150) * mass;                                // Milo's knees take the hit
    trauma = Math.min(1, trauma + (0.06 + impact * 0.22) * mass);
    zoom.v += impact * mass * 0.9;
    if (s.kind === 'chonk' && !REDUCE) hitstop = Math.max(hitstop, 55);
    const footY = b.bounds.max.y;
    burst(b.position.x, footY - 2, s.skin[1], 5 + Math.round(impact * 6));
    dust(b.position.x, footY, 3 + Math.round(impact * 4), impact);
    if (impact > 0.55 || s.kind === 'chonk') ring(b.position.x, footY, 26 + impact * 22, 'rgba(255,240,210,0.75)');
    sfx.land(impact, s.kind);
    buzz(s.kind === 'chonk' ? 28 : 12);
    if (combo > 1) { sfx.combo(combo); comboChanged(); if (combo === 3 || combo === 5 || combo === 8) momSay('combo'); }
    if (perfect) { sfx.perfect(); ring(b.position.x, footY, 40, 'rgba(255,224,130,0.9)'); sparkle(b.position.x, b.position.y, 8); if (Math.random() < 0.5) momSay('perfect'); }
    else if (stacked && s.kind !== 'puff') { sfx.stack(); if (Math.random() < 0.25) momSay('stack'); }
    if (s.kind === 'star') {
      confetti(b.position.x, b.position.y, 26); sparkle(b.position.x, b.position.y, 16);
      flash = { r: 255, g: 226, b: 130, a: 0.22 }; sfx.star(); momSay('star'); momHop.v -= 260;
      if (!REDUCE) hitstop = Math.max(hitstop, 70);
    } else if (s.kind === 'heart') {
      for (let i = 0; i < 9; i++) particles.push({ k: 'heart', x: b.position.x + (Math.random() - 0.5) * 30, y: b.position.y, vx: (Math.random() - 0.5) * 1.6, vy: -1.4 - Math.random() * 1.6, g: -0.01, r: 7 + Math.random() * 5, life: 1, decay: 0.012, rot: 0, vr: 0 });
      sfx.heart(); momSay('heart'); momHop.v -= 200;
    } else if (s.kind === 'puff') { momSay('puff'); }
    addPopup({ x: clamp(b.position.x, 50, width - 50), y: b.position.y - s.halfH - 18, text: '+' + gain, label: tags.join(' · '), color, age: 0, life: 1.25, big: false });
    scoreBump = 1;
  }
  let scoreBump = 0;

  function handleFallen() {
    const fy = floorY();
    for (const p of Composite.allBodies(world).slice()) {
      if (p.label !== 'piece-settled' && p.label !== 'piece-falling') continue;
      if (!(p.position.y > fy + 10 || p.position.x < -80 || p.position.x > width + 80)) continue;
      World.remove(world, p);
      if (!fxOn) lossLog.push({ t: +(simTime / 1000).toFixed(1), x: Math.round(p.position.x), vy: +p.velocity.y.toFixed(1), kind: p.snap.kind, lbl: p.label, ang: +tray.angle.toFixed(3), n: Composite.allBodies(world).filter((q) => q.label === 'piece-settled').length, hold: Math.round(tiltHoldMs), slide: +slideRamp.toFixed(2) });
      const free = p.snap.kind === 'heart';                    // a gift that slips away costs nothing
      if (!free) { lives--; livesChanged(-1); combo = 0; lostLifeAt = simTime; }
      if (fxOn) {
        const x = clamp(p.position.x, 24, width - 24);
        if (!free) {
          burst(x, fy - 6, '#ff6b6b', 12); dust(x, fy, 6, 0.8);
          addPopup({ x: clamp(x, 50, width - 50), y: fy - 40, text: '-1 ❤', label: '', color: '#ff7b7b', age: 0, life: 1.3, big: false });
          trauma = Math.min(1, trauma + 0.55); flash = { r: 255, g: 50, b: 50, a: 0.3 };
          sfx.lose(); buzz([30, 40, 30]); momSay('life'); momHop.v -= 160;
          comboChanged();
        } else {
          burst(x, fy - 6, '#ff9ec0', 8);
        }
      }
      if (lives <= 0 && !gameOverTriggered) { gameOverTriggered = true; beginDying(); return; }
    }
  }

  /* =====================================================================
   *  GAME LOOP (runs once per fixed step)
   * ===================================================================== */
  function levelOf(sc) { return Math.floor(sc / TUNE.levelEvery) + 1; }
  function computeScore() {
    let maxH = 0, n = 0;
    for (const b of Composite.allBodies(world)) {
      if (b.label !== 'piece-settled') continue;
      n++;
      const h = tray.position.y - b.position.y;
      if (h > maxH) maxH = h;
    }
    if (n === 0) return bonusScore;
    return Math.max(0, Math.round(maxH / 3) + n * 5) + bonusScore;
  }

  function updateGust() {
    const interval = Math.max(TUNE.gustMinMs, TUNE.gustBaseMs - (level - 1) * TUNE.gustStepMs);
    if (!gust) {
      if (simTime - lastGustTime >= interval - TUNE.telegraphMs) {
        const dd = TUNE.director && !dailyRun;
        if (dd && stress > 0.8 && simTime - lastGustTime < interval * 1.6) return;   // never pile a gust onto a crisis
        const dir = rnd() < 0.5 ? -1 : 1, pw = 0.4 + rnd() * 0.6;
        gust = { dir, power: pw * (dd ? 1 - 0.3 * stress : 1), fireAt: simTime + TUNE.telegraphMs };
        if (fxOn) { sfx.windWarn(); if (level > 1 || Math.random() < 0.5) momSay('gust', 1800); hint('wind', 'Wind! Lean the load the other way'); }
      }
    } else if (simTime >= gust.fireAt) {
      const kick = gust.dir * gust.power * (TUNE.gustKick + Math.min(level, 10) * TUNE.gustKickPerLevel);   // growth plateaus at level 10
      Body.setAngularVelocity(tray, Body.getAngularVelocity(tray) + kick);
      lastGustTime = simTime;
      if (fxOn) { trauma = Math.min(1, trauma + 0.3); sfx.gust(); }
      gust = null;
    }
  }

  function onAfterUpdate() {
    if (subIdx < subN - 1) return;                 // game logic runs once per 60 Hz tick, after the last sub-step
    if (state === 'dying') {
      dyingMs -= STEP;
      if (dyingMs <= 0) finishGame();
      return;
    }
    if (state !== 'playing') return;
    const dt = STEP;

    updateGust();
    const absA = Math.abs(tray.angle);
    { const tg = clamp((absA - 0.06) / 0.16, 0, 1); stress += (tg - stress) * (tg > stress ? 0.05 : 0.01); if (simTime - lostLifeAt < 7000) stress = Math.max(stress, 0.7); }
    tiltStat.n++; tiltStat.sum += absA; if (absA > 0.16) tiltStat.hi++; if (absA > tiltStat.max) tiltStat.max = absA;

    // sustained lean starts the slide countdown; counterbalancing unwinds it
    const a = tray.angle;
    const grace = Math.max(TUNE.graceMinMs, TUNE.graceMs - (level - 1) * 300);
    if (Math.abs(a) > TUNE.slideTilt) tiltHoldMs += dt; else tiltHoldMs = Math.max(0, tiltHoldMs - dt * 2);
    slideRamp = clamp((tiltHoldMs - grace) / TUNE.slideRampMs, 0, 1);
    if (slideRamp > 0 && !slideWarned) {
      slideWarned = true;
      if (fxOn) {
        addPopup({ x: width / 2, y: height * 0.42, text: 'SLIPPING!', label: '', color: '#ff6b6b', age: 0, life: 1.5, big: true });
        sfx.creak(); momSay('panic'); buzz([20, 30, 20]);
      }
    }
    if (slideRamp === 0) slideWarned = false;
    if (slideRamp > 0) {
      // slow creep downhill, accelerating the longer the imbalance lasts
      const dir = Math.sign(a), tx = Math.cos(a) * dir, ty = Math.sin(a) * dir, step = TUNE.slideStep * slideRamp;
      for (const p of Composite.allBodies(world)) {
        if (p.label !== 'piece-settled' || Body.getSpeed(p) > 1.5) continue;
        Body.translate(p, { x: tx * step, y: ty * step });
      }
    }
    if (fxOn && Math.abs(a) > 0.17 && simTime > creakAt) { sfx.creak(); creakAt = simTime + 900 + Math.random() * 700; }

    // timers
    if (spawnTimer > 0) { spawnTimer -= dt; if (spawnTimer <= 0) { spawnTimer = 0; spawnNext(); } }
    if (currentBody && spawnT < 1) spawnT = Math.min(1, spawnT + dt / TUNE.flightMs);
    if (currentBody && spawnT >= 0.55 && simTime - bufferedAt < TUNE.bufferMs) { bufferedAt = -1e9; dropNow(); }

    if (combo > 1 && simTime - lastLandTime >= TUNE.comboWindowMs) { combo = 0; comboChanged(); }

    score = computeScore();
    const lv = levelOf(score);
    if (lv > level) {
      level = lv;
      if (fxOn) {
        levelFx();
      }
    }
    handleFallen();
  }

  function levelFx() {
    addPopup({ x: width / 2, y: height * 0.32, text: 'LEVEL ' + level, label: '', color: '#ffd98a', age: 0, life: 1.9, big: true });
    confetti(width * 0.12, height * 0.78, 26, -Math.PI / 2 + 0.55);
    confetti(width * 0.88, height * 0.78, 26, -Math.PI / 2 - 0.55);
    sfx.levelUp(); momSay('level'); momHop.v -= 320;
    zoom.v += 0.9; trauma = Math.min(1, trauma + 0.25);
    if (!REDUCE) { timeScale = 0.35; timeScaleTarget = 1; }
    buzz([15, 40, 15, 40, 30]);
  }

  function beginDying() {
    state = 'dying';
    dyingMs = 380;                              // sim ms — at 0.3x slow-mo that is ~1.2 s on screen
    if (currentBody) { World.remove(world, currentBody); currentBody = null; }
    if (!fxOn) { dyingMs = 0; return; }
    sfx.over();
    trauma = 1; zoom.v += 1.6; momSay('panic', 2000);
    if (!REDUCE) { timeScale = 0.3; timeScaleTarget = 0.3; hitstop = 90; }
    buzz([60, 40, 120]);
  }

  /* =====================================================================
   *  FX helpers
   * ===================================================================== */
  const MAXP = 360;
  function addP(p) { if (!fxOn) return; if (particles.length >= MAXP) particles.shift(); particles.push(p); }
  function burst(x, y, color, n) {
    if (REDUCE) n = Math.ceil(n / 2);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, sp = 1 + Math.random() * 3.5;
      addP({ k: 'dot', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 1.6, g: 0.12, r: 2 + Math.random() * 3, life: 1, decay: 0.026, color });
    }
  }
  function dust(x, y, n, impact) {
    for (let i = 0; i < n; i++) {
      const dir = i % 2 ? 1 : -1;
      addP({ k: 'puff', x: x + dir * (4 + Math.random() * 10), y: y - 2, vx: dir * (0.5 + Math.random() * 1.4 * (0.5 + impact)), vy: -0.2 - Math.random() * 0.5, g: -0.004, r: 3 + Math.random() * 3, grow: 0.12, life: 0.7, decay: 0.022, drag: 0.94, color: 'rgba(255,245,225,' });
    }
  }
  function ring(x, y, r, color) { addP({ k: 'ring', x, y, r: 6, rMax: r, life: 1, decay: 0.05, color }); }
  function sparkle(x, y, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, sp = 0.6 + Math.random() * 2.4;
      addP({ k: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 0.8, g: 0.03, r: 3 + Math.random() * 4, life: 1, decay: 0.02 + Math.random() * 0.012, rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 0.2 });
    }
  }
  function confetti(x, y, n, dir) {
    if (REDUCE) n = Math.ceil(n / 3);
    const colors = ['#ff5252', '#ffb020', '#26c6a2', '#3f9ff0', '#8c6bf0', '#ff70b8', '#ffe082'];
    const base = dir === undefined ? -Math.PI / 2 : dir;
    for (let i = 0; i < n; i++) {
      const a = base + (Math.random() - 0.5) * 1.6, sp = 3.5 + Math.random() * 6.5;
      addP({ k: 'rect', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 0.14, r: 3 + Math.random() * 3, life: 1.5, decay: 0.014, drag: 0.985, color: colors[(Math.random() * colors.length) | 0], rot: Math.random() * TAU, vr: 0.1 + Math.random() * 0.2 });
    }
  }
  function windStreaks(dir, strength) {
    const n = Math.random() < strength ? 1 : 0;
    for (let i = 0; i < n + 1; i++) {
      const y = height * (0.12 + Math.random() * 0.62);
      addP({ k: 'streak', x: dir > 0 ? -60 : width + 60, y, vx: dir * (14 + Math.random() * 12), vy: (Math.random() - 0.5) * 0.6, len: 60 + Math.random() * 90, life: 1, decay: 0.014, g: 0 });
    }
  }

  /* HUD (DOM) */
  function updateLives() {
    livesEl.textContent = '';
    for (let i = 0; i < 3; i++) {
      const h = document.createElement('span');
      h.className = 'heart' + (i < lives ? '' : ' empty'); h.textContent = '❤️';
      livesEl.appendChild(h);
    }
    livesEl.setAttribute('aria-label', lives + ' lives left'); livesEl.setAttribute('role', 'img');
  }
  function livesChanged(delta) {
    updateLives();
    if (!fxOn) return;
    const idx = delta < 0 ? lives : lives - 1;
    const el = livesEl.children[idx];
    if (el) { el.classList.add(delta < 0 ? 'break' : 'pop'); }
  }
  function comboChanged() {
    if (combo > 1) {
      comboText.textContent = 'COMBO x' + combo;
      comboEl.classList.add('show');
      comboEl.classList.remove('hit'); void comboEl.offsetWidth; comboEl.classList.add('hit');
    } else comboEl.classList.remove('show');
  }

  /* =====================================================================
   *  RENDER
   * ===================================================================== */
  const IMG = {};
  let imgCount = 0, imgLoaded = 0;
  ['bg', 'kid_calm', 'kid_worried', 'kid_panic', 'mom'].forEach((name) => {
    imgCount++;
    const im = new Image();
    im.onload = () => imgLoaded++;
    im.src = 'img/' + name + '.png';
    IMG[name] = im;
  });
  const imgReady = () => imgLoaded === imgCount;

  let momUpper = null;
  function getMomUpper() {
    const im = IMG.mom;
    if (momUpper || !im.complete || !im.naturalWidth) return momUpper;
    const c = document.createElement('canvas');
    c.width = im.naturalWidth; c.height = Math.round(im.naturalHeight * 0.52);
    const g = c.getContext('2d');
    g.drawImage(im, 0, 0);
    g.globalCompositeOperation = 'destination-out';
    const grad = g.createLinearGradient(0, c.height * 0.78, 0, c.height);
    grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(0,0,0,1)');
    g.fillStyle = grad; g.fillRect(0, c.height * 0.78, c.width, c.height * 0.22);
    momUpper = c;
    return momUpper;
  }

  // light motes drifting through the window light
  const motes = [];
  for (let i = 0; i < 26; i++) motes.push({ x: Math.random(), y: Math.random(), r: 0.8 + Math.random() * 1.6, sp: 0.004 + Math.random() * 0.01, ph: Math.random() * TAU });

  const AMBIENT = [   // slow "time of day" as levels rise: afternoon -> golden hour -> sunset -> dusk -> night
    { r: 255, g: 255, b: 255, a: 0 }, { r: 255, g: 238, b: 205, a: 0.35 }, { r: 255, g: 200, b: 140, a: 0.5 },
    { r: 235, g: 150, b: 150, a: 0.55 }, { r: 150, g: 130, b: 205, a: 0.6 }, { r: 95, g: 105, b: 175, a: 0.66 }
  ];

  function render(now, rdt, sdt) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    vtime += sdt * 1000;

    // ---------- visual springs (advance with sim time so slow-mo / hit-stop freeze them) ----------
    stepSpring(dip, 170, 11, sdt); dip.x = clamp(dip.x, -12, 12);
    stepSpring(zoom, 120, 10, sdt);
    stepSpring(momHop, 150, 9, sdt);
    {
      const prevX = heldX;
      heldX += (targetX - heldX) * (1 - Math.exp(-rdt / 38));
      heldVX = (heldX - prevX) / Math.max(rdt, 1) * 1000;       // px/s
      if (currentBody) {                                        // hangs from its string: swings opposite to the motion
        const want = clamp(-heldVX * 0.00022, -0.35, 0.35);
        swing.v += ((want - swing.x) * 140 - swing.v * 8) * sdt;
        swing.x = clamp(swing.x + swing.v * sdt, -0.5, 0.5);
      }
    }
    scoreBump = Math.max(0, scoreBump - rdt / 160);
    nextPop = Math.max(0, nextPop - rdt / 320);
    trauma = Math.max(0, trauma - rdt / 1000 * 1.7);
    flash.a = Math.max(0, flash.a - rdt / 1000 * 1.8);
    if (hitstop === 0) timeScale += (timeScaleTarget - timeScale) * Math.min(1, rdt / 1000 * 3.2);
    if (state === 'dying') timeScaleTarget = 0.3;

    // ambient "time of day"
    stage = clamp(level - 1, 0, AMBIENT.length - 1);
    const T = AMBIENT[stage], k = Math.min(1, rdt / 1000 * 0.9);
    ambient.r += (T.r - ambient.r) * k; ambient.g += (T.g - ambient.g) * k; ambient.b += (T.b - ambient.b) * k; ambient.a += (T.a - ambient.a) * k;

    // tilt-driven values
    const tilt = tray ? tray.angle : 0, at = Math.abs(tilt);
    const dangerTarget = Math.max(clamp((at - 0.12) / 0.14, 0, 1), slideRamp);
    dangerVis += (dangerTarget - dangerVis) * Math.min(1, rdt / 1000 * 6);
    needle.v += ((tilt - needle.x) * 260 - needle.v * 22) * sdt; needle.x += needle.v * sdt;

    // wind streaks while a gust is telegraphed
    if (gust && state === 'playing') {
      const frac = 1 - (gust.fireAt - simTime) / TUNE.telegraphMs;
      wind += (gust.dir * clamp(frac, 0, 1) - wind) * Math.min(1, rdt / 1000 * 8);
      if (Math.random() < 0.55) windStreaks(gust.dir, gust.power);
    } else wind *= Math.max(0, 1 - rdt / 1000 * 5);

    // ---------- background ----------
    drawBackground(now, rdt);
    if (!world) { return; }

    ctx.save();
    // camera: trauma-based shake (trauma^2, smooth noise) + zoom punch toward the action
    const sh = REDUCE ? 0.25 : 1, tr = trauma * trauma * sh;
    const t = now * 0.001;
    const ox = (Math.sin(t * 61 + 1.3) + Math.sin(t * 37 + 0.4) * 0.6) * 9 * tr;
    const oy = (Math.sin(t * 53 + 2.1) + Math.sin(t * 29 + 3.7) * 0.6) * 9 * tr;
    const rotS = (Math.sin(t * 47 + 0.9)) * 0.012 * tr;
    const zm = 1 + clamp(zoom.x, -0.03, 0.09) * 0.4 + (state === 'dying' ? 0.05 : 0);
    ctx.translate(width / 2 + ox, pivotY + oy);
    ctx.rotate(rotS); ctx.scale(zm, zm);
    ctx.translate(-width / 2, -pivotY);

    drawParticles(sdt, true);                       // wind streaks live behind the characters
    drawMom(now);
    drawKid(now);
    tintScene();
    drawPlankLayer(now);
    drawParticles(sdt, false);
    ctx.restore();

    drawPopups(sdt);
    drawPostFx(now);
    drawNextPreview(now);
    drawBalanceMeter(now);
    updateHudDom(rdt);
  }

  function drawBackground(now, rdt) {
    if (IMG.bg && IMG.bg.complete && IMG.bg.naturalWidth) {
      const iw = IMG.bg.naturalWidth, ih = IMG.bg.naturalHeight;
      const s = Math.max(width / iw, height / ih);
      const dw = iw * s, dh = ih * s;
      ctx.drawImage(IMG.bg, (width - dw) / 2, (height - dh) / 2, dw, dh);
    } else {
      const bg = ctx.createLinearGradient(0, 0, 0, height);
      bg.addColorStop(0, '#170a33'); bg.addColorStop(1, '#5e2a66');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
    }
    // soft window light shaft + dust motes (additive)
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const breathe = 0.8 + Math.sin(now * 0.0007) * 0.2, night = clamp((stage - 3) / 2, 0, 1);
    const shaftA = 0.085 * breathe * (1 - night * 0.7);
    const sg = ctx.createLinearGradient(0, 0, width * 0.8, height * 0.75);
    sg.addColorStop(0, 'rgba(255,236,180,' + shaftA + ')'); sg.addColorStop(1, 'rgba(255,236,180,0)');
    ctx.fillStyle = sg;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(width * 0.42, 0); ctx.lineTo(width * 1.05, height * 0.8); ctx.lineTo(width * 0.2, height * 0.8); ctx.closePath(); ctx.fill();
    for (const m of motes) {
      m.y -= m.sp * rdt / 16; m.x += Math.sin(now * 0.0004 + m.ph) * 0.0004;
      if (m.y < -0.02) { m.y = 1.02; m.x = Math.random(); }
      const tw = 0.35 + 0.65 * (Math.sin(now * 0.0016 + m.ph) * 0.5 + 0.5);
      ctx.fillStyle = 'rgba(255,240,200,' + (0.35 * tw * (1 - night * 0.5)).toFixed(3) + ')';
      ctx.beginPath(); ctx.arc(m.x * width, m.y * height, m.r, 0, TAU); ctx.fill();
    }
    ctx.restore();
    // readability gradient behind the HUD
    const top = ctx.createLinearGradient(0, 0, 0, 150);
    top.addColorStop(0, 'rgba(20,9,43,0.5)'); top.addColorStop(1, 'rgba(20,9,43,0)');
    ctx.fillStyle = top; ctx.fillRect(0, 0, width, 150);
  }

  function tintScene() {            // grades bg + Milo + Mom together; the pieces stay vivid on top
    if (ambient.a > 0.01) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = ambient.a;
      ctx.fillStyle = 'rgb(' + (ambient.r | 0) + ',' + (ambient.g | 0) + ',' + (ambient.b | 0) + ')';
      ctx.fillRect(-width, -height, width * 3, height * 3);
      ctx.restore();
      if (stage >= 3) {              // warm lamp light pooling around the action
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createRadialGradient(pivotX, pivotY, 10, pivotX, pivotY, height * 0.4);
        g.addColorStop(0, 'rgba(255,190,110,' + (0.1 + (stage - 3) * 0.05) + ')'); g.addColorStop(1, 'rgba(255,190,110,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }
    }
  }

  function drawKid(now) {
    if (!tray || !imgReady()) return;
    const t = tray.angle, at = Math.abs(t);
    const im = at > 0.2 ? IMG.kid_panic : (at > 0.09 ? IMG.kid_worried : IMG.kid_calm);
    const px = width / 2, py = pivotY;
    const dw = kidW(), dh = dw * im.naturalHeight / im.naturalWidth;
    const lean = -t * 18;
    const strain = clamp((at - 0.08) / 0.16, 0, 1);                       // effort tremble grows with the lean
    const wob = Math.sin(now * 0.05) * 2.2 * strain + (at > 0.2 ? Math.sin(now * 0.03) * 1.5 : 0);
    const breathe = Math.sin(now * 0.0025) * 0.004;
    const kd = dip.x / dh;                                                // knees bend / stretch, pivoting at the feet
    const feetY = py + 9 + dh;
    ctx.save();
    ctx.translate(px + lean * 0.3 + wob, feetY);
    ctx.scale(1 + kd * 0.55 - breathe, 1 - kd + breathe);
    ctx.translate(0, -dh);
    ctx.rotate(t * 0.05);
    ctx.drawImage(im, -dw / 2, 0, dw, dh);
    ctx.restore();
  }

  function drawMom(now) {
    if (!tray || !imgReady()) return;
    const mu = getMomUpper();
    if (!mu) return;
    const at = Math.abs(tray.angle);
    const panic = at > 0.2, worry = at > 0.09;
    const dw = Math.min(250, width * 0.56), dh = dw * mu.height / mu.width;
    const lean = clamp((at - 0.05) / 0.2, 0, 1);                           // leans toward Milo as it gets scary
    const bob = Math.sin(now * 0.0028) * 3 + (panic ? Math.sin(now * 0.02) * 2 : 0) + momHop.x;
    const hx = width - dw * 0.28 - lean * 14;
    const hy = height * 0.45 + bob;
    const slant = -0.24 - lean * 0.05 + (panic ? Math.sin(now * 0.02) * 0.03 : 0);
    ctx.save();
    ctx.translate(hx, hy); ctx.rotate(slant);
    ctx.drawImage(mu, -dw / 2, -dh * 0.22, dw, dh);
    ctx.restore();

    const headTop = hy - dh * 0.16, mx = hx - dw * 0.16;
    if (vtime < momUntil && momText) {                                      // speech bubble, pops in and fades out
      const age = vtime - momStart, left = momUntil - vtime;
      const sc = easeOutBack(clamp(age / 220, 0, 1)) * clamp(left / 220, 0, 1);
      ctx.save();
      ctx.font = '800 14px "Baloo 2", -apple-system, "Segoe UI", sans-serif';
      const tw = ctx.measureText(momText).width;
      const bw = tw + 24, bh = 30;
      let bx = mx - bw / 2 + 30;
      bx = clamp(bx, 8, width - bw - 8);
      const by = headTop - bh - 14;
      ctx.translate(mx + 8, by + bh + 10); ctx.scale(sc, sc); ctx.translate(-(mx + 8), -(by + bh + 10));
      ctx.fillStyle = 'rgba(255,255,255,0.97)'; ctx.strokeStyle = 'rgba(30,10,50,0.3)'; ctx.lineWidth = 2;
      roundRectPath(ctx, bx, by, bw, bh, 13); ctx.fill(); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.97)';
      ctx.beginPath(); ctx.moveTo(mx + 8, by + bh - 2); ctx.lineTo(mx + 2, by + bh + 10); ctx.lineTo(mx + 18, by + bh - 2); ctx.closePath(); ctx.fill();
      const scary = momText === momText.toUpperCase() && /[A-Z]/.test(momText);
      ctx.fillStyle = scary ? '#e53935' : '#3b1a55';
      ctx.textAlign = 'center';
      const jit = scary ? Math.sin(now * 0.06) * 1 : 0;
      ctx.fillText(momText, bx + bw / 2 + jit, by + 20);
      ctx.restore();
    } else if (panic) {
      const pulse = 1 + Math.sin(now * 0.015) * 0.1;
      ctx.save();
      ctx.translate(hx - dw * 0.42, headTop - 6); ctx.scale(pulse, pulse);
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, 0, 11, 0, TAU); ctx.fill();
      ctx.fillStyle = '#e53935'; ctx.font = '800 17px "Baloo 2", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('!', 0, 1);
      ctx.restore(); ctx.textBaseline = 'alphabetic';
    } else if (worry) {
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      for (let i = 0; i < 3; i++) {
        const ph = Math.sin(now * 0.005 + i * 0.9) * 0.5 + 0.5;
        ctx.globalAlpha = 0.3 + ph * 0.6;
        ctx.beginPath(); ctx.arc(hx - dw * 0.40 - i * 8, headTop - 4 - i * 3, 2.4, 0, TAU); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }

  // half-width and foot distance (centre of mass -> lowest point) of a piece rotated by ang from its base pose
  function orientExt(spec, ang) {
    if (spec.type === 'circle') return { hw: spec.r, foot: spec.r };
    if (!ang) return { hw: spec.halfW, foot: spec.foot };
    const c = Math.cos(ang), sn = Math.sin(ang); let hw = 0, ft = -1e9;
    for (const v of spec.verts) { const x = v.x * c - v.y * sn, y = v.x * sn + v.y * c; if (Math.abs(x) > hw) hw = Math.abs(x); if (y > ft) ft = y; }
    return { hw, foot: ft };
  }

  // ---- landing guide: where the held piece will touch down ----
  function landingSpot(b, ang) {
    const ext = orientExt(b.snap.spec, ang || 0);
    const x = b.position.x, hw = ext.hw, hh = ext.foot;
    const cos = Math.cos(tray.angle), tanA = Math.tan(tray.angle);
    const overPlank = Math.abs(x - pivotX) < trayWidth / 2 + hw * 0.3;
    let top = overPlank ? pivotY + tanA * (x - pivotX) - 13 / cos : floorY(), onPlank = overPlank, miss = !overPlank;
    for (const p of Composite.allBodies(world)) {
      if (p.label !== 'piece-settled') continue;
      if (p.bounds.min.x - hw * 0.8 < x && p.bounds.max.x + hw * 0.8 > x && p.bounds.min.y < top) { top = p.bounds.min.y; onPlank = false; miss = false; }
    }
    return { x, y: top - hh, onPlank, miss };
  }

  function drawHeld(now) {
    const b = currentBody;
    if (!b || (state !== 'playing' && state !== 'paused')) return;
    const s = b.snap, hp = heldPos();
    if (state === 'playing') {
      stepSpring(rot, 190, 17, Math.max(0.0001, lastSdt || 0.016));
      Body.setPosition(b, { x: hp.x, y: hp.y }); Body.setAngle(b, s.rot0 + rotTarget + rot.x + swing.x);
    }
    const ready = spawnT >= 0.55;
    // string it hangs from + landing ghost
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(hp.x - swing.x * 40, -10); ctx.lineTo(hp.x, hp.y - s.spec.halfH * hp.scale * 0.8); ctx.stroke();
    if (ready && s.kind !== 'puff' && S.guide) {
      const tx = clamp(targetX, 30, width - 30);
      const gAng = rotTarget;                                   // the ghost shows where it will land AND how it is turned
      const spot = landingSpot({ position: { x: tx, y: hp.y }, snap: s }, gAng);
      const pulse = 0.5 + Math.sin(now * 0.008) * 0.5;
      const gcol = spot.miss ? '255,110,110' : '255,255,255';
      ctx.setLineDash([3, 9]); ctx.strokeStyle = 'rgba(' + gcol + ',' + (spot.miss ? 0.45 : 0.3) + ')'; ctx.lineWidth = 2; ctx.lineDashOffset = -now * 0.03;
      ctx.beginPath(); ctx.moveTo(tx, hp.y + s.spec.halfH + 4); ctx.lineTo(tx, spot.y - s.spec.halfH * 0.9); ctx.stroke();
      const gExt = orientExt(s.spec, gAng);
      ctx.setLineDash([]);
      // soft contact glow + ghost silhouette
      ctx.save(); ctx.translate(tx, spot.y + gExt.foot);
      if (spot.onPlank) ctx.rotate(tray.angle);
      ctx.fillStyle = spot.miss ? 'rgba(255,80,80,' + (0.2 + pulse * 0.12).toFixed(3) + ')' : 'rgba(255,245,200,' + (0.16 + pulse * 0.1).toFixed(3) + ')';
      ctx.beginPath(); ctx.ellipse(0, 0, gExt.hw * 1.1, 6, 0, 0, TAU); ctx.fill();
      ctx.restore();
      ctx.save(); ctx.translate(tx, spot.y); if (spot.onPlank) ctx.rotate(tray.angle);
      ctx.rotate(gAng);
      ctx.globalAlpha = 0.34 + pulse * 0.16;
      bodyPath(ctx, s.spec); ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fill();
      ctx.setLineDash([5, 5]); ctx.strokeStyle = spot.miss ? 'rgba(255,120,120,0.9)' : 'rgba(255,255,255,0.8)'; ctx.lineWidth = 2; ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
    drawPiece(b, now, true, hp.scale);
  }

  function drawPlankLayer(now) {
    drawHeld(now);                                  // held piece lives above the plank layer (no knee-dip)
    ctx.save();
    ctx.translate(0, dip.x);                        // plank, hands, and every piece ride Milo's knee bend together
    drawTray(now);
    const bodies = Composite.allBodies(world);
    for (const b of bodies) if (b.snap && b !== currentBody) drawShadowOnPlank(b);
    const tilted = Math.abs(tray.angle) > 0.12;
    for (const b of bodies) if (b.snap && b !== currentBody) drawPiece(b, now, false, 1, tilted);
    ctx.restore();
  }

  function drawTray(now) {
    const a = lerp(tray.pa === undefined ? tray.angle : tray.pa, tray.angle, alpha);
    const w = trayWidth;
    ctx.save();
    ctx.translate(pivotX, pivotY);
    ctx.rotate(a);
    ctx.fillStyle = 'rgba(0,0,0,0.26)';
    roundRectPath(ctx, -w / 2 + 4, -8, w, 26, 12); ctx.fill();
    if (plank) ctx.drawImage(plank.c, -plank.ox, -plank.oy, plank.w, plank.h);
    if (Math.abs(a) > 0.12) {                       // danger glow on the plank
      const pulse = 0.25 + 0.2 * Math.sin(now * 0.012);
      ctx.strokeStyle = 'rgba(255,80,80,' + pulse.toFixed(2) + ')'; ctx.lineWidth = 5;
      roundRectPath(ctx, -w / 2 - 4, -17, w + 8, 34, 15); ctx.stroke();
    }
    // Milo's hands gripping the plank (drawn in plank space so they follow the tilt)
    const handX = Math.min(kidW() * 0.34, w / 2 - 14);
    const strain = clamp((Math.abs(a) - 0.08) / 0.16, 0, 1);
    for (const dir of [-1, 1]) {
      ctx.fillStyle = '#f6c290'; ctx.strokeStyle = 'rgba(120,60,20,0.45)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(dir * handX, 7, 11 - strain, 8.5, 0, 0, TAU); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = 'rgba(120,60,20,0.35)'; ctx.lineWidth = 1.5;
      for (let f = -1; f <= 1; f++) {
        ctx.beginPath(); ctx.moveTo(dir * handX + f * 4.5, 0);
        ctx.quadraticCurveTo(dir * handX + f * 4.5 - 1, 6, dir * handX + f * 4.5, 11); ctx.stroke();
      }
    }
    ctx.restore();
  }

  function renderPos(b) {
    return {
      x: b.px === undefined ? b.position.x : lerp(b.px, b.position.x, alpha),
      y: b.py === undefined ? b.position.y : lerp(b.py, b.position.y, alpha),
      a: b.pa === undefined ? b.angle : lerp(b.pa, b.angle, alpha)
    };
  }

  // soft shadow cast onto the plank: grows and darkens as a piece approaches — a strong depth cue
  function drawShadowOnPlank(b) {
    const s = b.snap;
    if (b.label === 'piece') return;
    const p = renderPos(b);
    const a = lerp(tray.pa === undefined ? tray.angle : tray.pa, tray.angle, alpha);
    const cos = Math.cos(a), sin = Math.sin(a);
    const dx = p.x - pivotX, dy = p.y - pivotY;
    const lx = dx * cos + dy * sin, ly = -dx * sin + dy * cos;
    if (Math.abs(lx) > trayWidth / 2 + 6) return;
    const gap = -13 - (ly + s.halfH);                      // >0: piece is above the plank surface (halfH == foot distance)
    if (gap < -3 || gap > 90) return;
    const k = clamp(1 - gap / 90, 0, 1);
    ctx.save();
    ctx.translate(pivotX, pivotY); ctx.rotate(a);
    ctx.fillStyle = 'rgba(40,15,0,' + (0.1 + 0.26 * k).toFixed(3) + ')';
    ctx.beginPath(); ctx.ellipse(lx, -12.5, s.spec.halfW * (0.55 + 0.45 * k), 3 + 2.2 * k, 0, 0, TAU); ctx.fill();
    ctx.restore();
  }

  function nearTrayEdge(b) {
    if (b.label !== 'piece-settled') return false;
    const dx = b.position.x - tray.position.x, dy = b.position.y - tray.position.y;
    const proj = dx * Math.cos(tray.angle) + dy * Math.sin(tray.angle);
    return Math.abs(proj) > trayWidth / 2 - 22;
  }

  function drawPiece(b, now, held, spawnScale, trayTilted) {
    const s = b.snap, sp = getSprite(s.spec);
    const falling = b.label === 'piece-falling';
    const p = held ? { x: b.position.x, y: b.position.y, a: b.angle } : renderPos(b);
    stepSpring(s.sq, 260, 14, Math.max(0.0001, lastSdt));
    const vy = held ? 0 : Body.getVelocity(b).y;
    const stretch = falling ? clamp(vy * 0.018, 0, 0.2) : 0;
    const sqv = clamp(s.sq.x, -0.32, 0.34);
    const sx = (1 + sqv * 0.9 - stretch * 0.55) * spawnScale;
    const sy = (1 - sqv * 0.9 + stretch) * spawnScale;
    const hh = s.spec.rotatable || s.spec.type === 'poly' ? orientExt(s.spec, p.a - s.rot0).foot : s.halfH;

    ctx.save();
    ctx.translate(p.x, p.y);
    if (s.kind === 'star') {                                   // halo + slow rays behind the star
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      const gl = ctx.createRadialGradient(0, 0, 2, 0, 0, s.spec.r * 2.4);
      gl.addColorStop(0, 'rgba(255,225,120,0.55)'); gl.addColorStop(1, 'rgba(255,200,60,0)');
      ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(0, 0, s.spec.r * 2.4, 0, TAU); ctx.fill();
      ctx.rotate(now * 0.0012); ctx.fillStyle = 'rgba(255,240,170,0.16)';
      for (let i = 0; i < 6; i++) { ctx.rotate(TAU / 6); ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-5, -s.spec.r * 2.1); ctx.lineTo(5, -s.spec.r * 2.1); ctx.fill(); }
      ctx.restore();
    }
    if (falling && vy > 6) {                                   // speed trail
      ctx.save(); ctx.globalAlpha = 0.18;
      for (let i = 1; i <= 2; i++) ctx.drawImage(sp.c, -sp.ext, -sp.ext - vy * i * 1.7, sp.ext * 2, sp.ext * 2);
      ctx.restore();
    }
    ctx.translate(0, hh); ctx.scale(sx, sy); ctx.translate(0, -hh);   // squash/stretch in WORLD axes, anchored at the feet
    ctx.rotate(p.a - s.rot0);
    ctx.drawImage(sp.c, -sp.ext, -sp.ext, sp.ext * 2, sp.ext * 2);
    drawFace(b, now, falling, held, !!trayTilted, nearTrayEdge(b));
    ctx.restore();
  }

  function drawFace(b, now, falling, held, trayTilted, onEdge) {
    const s = b.snap;
    const sc = s.size / 36;
    const yOff = s.type === 'triangle' ? s.size * 0.1 : 0;
    const eyeY = -2 * sc + yOff, eyeDX = 7 * sc;
    const settled = b.label === 'piece-settled';
    const worried = (trayTilted || onEdge) && settled;
    const happy = vtime < s.happyUntil && settled;
    if (now > s.blinkAt) { s.blinkUntil = now + 140; s.blinkAt = now + 1600 + Math.random() * 3400; }
    const blinking = now < s.blinkUntil;
    const lookX = held ? clamp((targetX - heldX) * 0.05, -2.5, 2.5) : clamp(Body.getVelocity(b).x * 1.2, -2.5, 2.5);
    const lookY = falling ? 1.5 : 0;
    const DARK = '#241335';
    ctx.lineCap = 'round';

    if (s.kind === 'chonk') {                                    // heavy brows — they soften when it's happy
      ctx.strokeStyle = DARK; ctx.lineWidth = 2.6 * sc;
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(dir * (eyeDX - 4 * sc), eyeY - 7 * sc - (happy ? 2 * sc : 0));
        ctx.lineTo(dir * (eyeDX + 4 * sc), eyeY - (happy ? 7 : 8.5) * sc);
        ctx.stroke();
      }
    } else if (worried || falling) {                             // worried brows: slanted up in the middle
      ctx.strokeStyle = DARK; ctx.lineWidth = 2 * sc;
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(dir * (eyeDX + 4 * sc), eyeY - 7.5 * sc);
        ctx.lineTo(dir * (eyeDX - 3.5 * sc), eyeY - 10 * sc);
        ctx.stroke();
      }
    }

    for (const dir of [-1, 1]) {
      const ex = dir * eyeDX;
      if (blinking && !falling) {
        ctx.strokeStyle = DARK; ctx.lineWidth = 2.2;
        ctx.beginPath(); ctx.moveTo(ex - 4 * sc, eyeY); ctx.lineTo(ex + 4 * sc, eyeY); ctx.stroke();
      } else if (happy) {                                        // ^ ^ eyes
        ctx.strokeStyle = DARK; ctx.lineWidth = 2.4 * sc;
        ctx.beginPath(); ctx.arc(ex, eyeY + 2 * sc, 3.6 * sc, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
      } else if (falling) {                                      // wide, panicked eyes
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ex, eyeY, 5.6 * sc, 0, TAU); ctx.fill();
        ctx.fillStyle = DARK; ctx.beginPath(); ctx.arc(ex + lookX, eyeY + lookY, 2.8 * sc, 0, TAU); ctx.fill();
      } else if (s.kind === 'star') {                            // sparkle eyes
        ctx.fillStyle = DARK;
        ctx.beginPath(); ctx.ellipse(ex, eyeY, 3.4 * sc, 4.6 * sc, 0, 0, TAU); ctx.fill();
        drawSparkle(ex - 0.8 * sc, eyeY - 1.4 * sc, 2.6 * sc, '#fff');
      } else {
        ctx.fillStyle = DARK;
        ctx.beginPath(); ctx.ellipse(ex + lookX * 0.6, eyeY, 3.2 * sc, 4.4 * sc, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.beginPath(); ctx.arc(ex + lookX * 0.6 - 1.1 * sc, eyeY - 1.4 * sc, 1.1 * sc, 0, TAU); ctx.fill();
      }
    }

    ctx.fillStyle = 'rgba(255,80,110,' + (happy ? 0.5 : 0.35) + ')';
    for (const dir of [-1, 1]) {
      ctx.beginPath(); ctx.ellipse(dir * (eyeDX + 5.5 * sc), eyeY + 5.5 * sc, 3 * sc, 1.8 * sc, 0, 0, TAU); ctx.fill();
    }

    const mouthY = eyeY + 8.5 * sc;
    ctx.strokeStyle = DARK; ctx.fillStyle = DARK; ctx.lineWidth = 2.2 * sc;
    ctx.beginPath();
    if (falling) {
      ctx.ellipse(0, mouthY, 3 * sc, 3.8 * sc, 0, 0, TAU); ctx.fill();
    } else if (happy) {                                          // open grin with a tongue
      ctx.arc(0, mouthY - 2.4 * sc, 5.2 * sc, 0, Math.PI); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ff7b9c'; ctx.beginPath(); ctx.ellipse(0, mouthY + 1.9 * sc, 2.6 * sc, 1.5 * sc, 0, 0, TAU); ctx.fill();
    } else if (worried) {
      const w = 5 * sc;
      ctx.moveTo(-w, mouthY + Math.sin(now * 0.02) * 1.2);
      ctx.quadraticCurveTo(0, mouthY + 3 * sc, w, mouthY + Math.sin(now * 0.02 + 2) * 1.2);
      ctx.stroke();
    } else if (s.kind === 'puff') {
      ctx.arc(0, mouthY - 3 * sc, 2.6 * sc, 0.1 * Math.PI, 0.9 * Math.PI); ctx.stroke();
    } else {
      ctx.arc(0, mouthY - 1.5 * sc, 4.5 * sc, 0.25 * Math.PI, 0.75 * Math.PI); ctx.stroke();
    }

    if (onEdge && !falling) {                                    // sweat drop, wobbling
      const wob = Math.sin(now * 0.008) * 1.5;
      ctx.fillStyle = 'rgba(120,200,255,0.9)';
      const sx = eyeDX + 8 * sc, sy = eyeY - 8 * sc + wob;
      ctx.beginPath();
      ctx.moveTo(sx, sy - 4 * sc);
      ctx.quadraticCurveTo(sx + 4 * sc, sy + 2 * sc, sx, sy + 4 * sc);
      ctx.quadraticCurveTo(sx - 4 * sc, sy + 2 * sc, sx, sy - 4 * sc);
      ctx.fill();
    }
  }

  function drawSparkle(x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.quadraticCurveTo(x, y, x, y + r);
    ctx.quadraticCurveTo(x, y, x - r, y);
    ctx.quadraticCurveTo(x, y, x, y - r);
    ctx.fill();
  }

  /* ---------- particles & popups (advance with sim time -> slow-mo aware) ---------- */
  function drawParticles(sdt, behind) {
    const fdt = sdt * 60;
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      if ((p.k === 'streak') !== behind) continue;
      if (fdt > 0) {
        p.x += (p.vx || 0) * fdt; p.y += (p.vy || 0) * fdt;
        if (p.g) p.vy += p.g * fdt;
        if (p.drag) { const d = Math.pow(p.drag, fdt); p.vx *= d; p.vy *= d; }
        if (p.rot !== undefined) p.rot += (p.vr || 0) * fdt;
        if (p.grow) p.r += p.grow * fdt;
        if (p.k === 'ring') p.r += (p.rMax - p.r) * Math.min(1, 0.22 * fdt);
        p.life -= p.decay * fdt;
      }
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      const a = clamp(p.life, 0, 1);
      switch (p.k) {
        case 'dot':
          ctx.globalAlpha = a; ctx.fillStyle = p.color;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r * Math.min(1, p.life + 0.2), 0, TAU); ctx.fill();
          break;
        case 'puff':
          ctx.fillStyle = p.color + (a * 0.55).toFixed(3) + ')';
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
          break;
        case 'ring':
          ctx.globalAlpha = a * 0.9; ctx.strokeStyle = p.color; ctx.lineWidth = 3 * a + 0.5;
          ctx.beginPath(); ctx.ellipse(p.x, p.y, p.r, p.r * 0.32, 0, 0, TAU); ctx.stroke();
          break;
        case 'spark':
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = a;
          ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          drawSparkle(0, 0, p.r * (0.5 + 0.5 * a), '#ffe9a0');
          ctx.restore();
          break;
        case 'rect':
          ctx.save(); ctx.globalAlpha = Math.min(1, p.life * 1.2); ctx.fillStyle = p.color;
          ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          ctx.scale(1, Math.cos(p.rot * 2.1));                // flutter
          ctx.fillRect(-p.r, -p.r * 0.6, p.r * 2, p.r * 1.2);
          ctx.restore();
          break;
        case 'heart':
          ctx.save(); ctx.globalAlpha = a; ctx.translate(p.x, p.y); ctx.fillStyle = '#ff5c93';
          heartPath(ctx, p.r * 0.6); ctx.fill(); ctx.restore();
          break;
        case 'streak':
          ctx.globalAlpha = a * 0.35; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - Math.sign(p.vx) * p.len, p.y); ctx.stroke();
          break;
      }
      ctx.globalAlpha = 1;
    }
  }

  // nudge a new popup upward if it would sit on top of a recent one
  function addPopup(p) {
    const gapY = p.big ? 58 : 36, gapX = p.big ? 170 : 96;
    for (let tries = 0; tries < 4; tries++) {
      let clash = false;
      for (const q of popups) {
        if (q.age < 1.1 && Math.abs(q.y - p.y) < (q.big || p.big ? 58 : 36) && Math.abs(q.x - p.x) < (q.big || p.big ? 170 : 96)) { clash = true; break; }
      }
      if (!clash) break;
      p.y -= gapY;
    }
    popups.push(p);
  }
  function outlineText(text, x, y, fill, lw) {
    ctx.lineJoin = 'round'; ctx.lineWidth = lw; ctx.strokeStyle = 'rgba(48,18,8,0.9)';
    ctx.strokeText(text, x, y); ctx.fillStyle = fill; ctx.fillText(text, x, y);
  }
  function drawPopups(sdt) {
    ctx.textAlign = 'center';
    for (let i = popups.length - 1; i >= 0; i--) {
      const p = popups[i];
      p.age += sdt;
      if (p.age >= p.life) { popups.splice(i, 1); continue; }
      const t = p.age / p.life;
      const sc = easeOutBack(clamp(p.age / 0.22, 0, 1));
      const rise = (1 - Math.pow(1 - clamp(t * 1.4, 0, 1), 2)) * (p.big ? 22 : 40);
      const al = t > 0.7 ? 1 - (t - 0.7) / 0.3 : 1;
      ctx.save();
      ctx.globalAlpha = al;
      ctx.translate(p.x, p.y - rise); ctx.scale(sc, sc);
      ctx.font = (p.big ? '800 46px' : '800 24px') + ' "Baloo 2", -apple-system, "Segoe UI", sans-serif';
      outlineText(p.text, 0, 0, p.color, p.big ? 8 : 5);
      if (p.label) {
        ctx.font = '800 12px "Baloo 2", -apple-system, "Segoe UI", sans-serif';
        outlineText(p.label, 0, 17, '#fff6dc', 4);
      }
      ctx.restore();
    }
  }

  function drawPostFx(now) {
    if (vignette) { ctx.globalAlpha = 0.7; ctx.drawImage(vignette, 0, 0, width, height); ctx.globalAlpha = 1; }
    if (dangerVis > 0.02 && dangerGlow) {                      // red edges pulse when the plank is about to go
      ctx.globalAlpha = dangerVis * (0.35 + 0.25 * Math.sin(now * 0.012));
      ctx.drawImage(dangerGlow, 0, 0, width, height); ctx.globalAlpha = 1;
    }
    if (flash.a > 0.005) {
      ctx.fillStyle = 'rgba(' + flash.r + ',' + flash.g + ',' + flash.b + ',' + flash.a.toFixed(3) + ')';
      ctx.fillRect(0, 0, width, height);
    }
    if (Math.abs(wind) > 0.05) {                               // wind chevrons from the side it blows from
      ctx.save(); ctx.globalAlpha = Math.min(0.8, Math.abs(wind)) * (0.6 + 0.4 * Math.sin(now * 0.02));
      ctx.fillStyle = '#fff'; ctx.font = '800 26px "Baloo 2", sans-serif'; ctx.textAlign = wind > 0 ? 'left' : 'right';
      outlineText(wind > 0 ? 'WIND ›››' : '‹‹‹ WIND', wind > 0 ? 14 : width - 14, height * 0.26, '#fff', 6);
      ctx.restore();
    }
  }

  // Predicted resting tilt if the held piece were dropped at x: weight x lever arm of everything on (or about to land on) the plank.
  function predictAngle(extraMass, x) {
    let T = extraMass * (x - pivotX);
    for (const b of Composite.allBodies(world)) if (b.snap && (b.label === 'piece-settled' || b.label === 'piece-falling')) T += b.mass * (b.position.x - pivotX);
    // linear up to ~0.17 rad, then the plank's soft stop compresses it toward ~0.215 (measured)
    const raw = T * TUNE.predK, ax = Math.abs(raw);
    return Math.sign(raw) * (ax < 0.17 ? ax : 0.17 + 0.045 * (1 - Math.exp(-(ax - 0.17) / 0.045)));
  }
  let predVis = { a: 0, on: 0 };

  function drawBalanceMeter(now) {
    if (state !== 'playing' && state !== 'dying') return;
    const MAX = TUNE.maxAngle;
    const t = clamp(needle.x, -MAX, MAX);
    const mh = Math.min(170, height * 0.24), mx = 14, my = height * 0.42 - mh / 2;
    ctx.save();
    ctx.fillStyle = 'rgba(30,12,50,0.55)';                      // dark pill so it reads over the busy art
    roundRectPath(ctx, mx - 8, my - 22, 52, mh + 32, 16); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 2;
    roundRectPath(ctx, mx, my, 12, mh, 6); ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fill(); ctx.stroke();
    const g = ctx.createLinearGradient(0, my, 0, my + mh);
    g.addColorStop(0, '#ff5252'); g.addColorStop(0.28, '#ffb020'); g.addColorStop(0.5, '#4cd97b'); g.addColorStop(0.72, '#ffb020'); g.addColorStop(1, '#ff5252');
    ctx.fillStyle = g; roundRectPath(ctx, mx + 2.5, my + 2.5, 7, mh - 5, 4); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 1.5;
    for (let i = 0; i <= 4; i++) { const ty = my + 8 + (mh - 16) * i / 4; ctx.beginPath(); ctx.moveTo(mx + 14, ty); ctx.lineTo(mx + (i === 2 ? 22 : 19), ty); ctx.stroke(); }
    const ny = my + mh / 2 + (t / MAX) * (mh / 2 - 8);
    // preview: hollow marker where the plank will lean if you drop now
    const showPred = S.preview && state === 'playing' && currentBody && spawnT >= 0.55 && currentBody.snap.kind !== 'puff';
    predVis.on += ((showPred ? 1 : 0) - predVis.on) * 0.25;
    if (showPred) predVis.a += (predictAngle(currentBody.snap.mass, clamp(targetX, 30, width - 30)) - predVis.a) * 0.3;
    if (predVis.on > 0.03) {
      const py = my + mh / 2 + (clamp(predVis.a, -MAX, MAX) / MAX) * (mh / 2 - 8), pd = Math.abs(predVis.a) > 0.2;
      ctx.globalAlpha = predVis.on * 0.95; ctx.strokeStyle = pd ? '#ff7b7b' : '#bff5d4'; ctx.lineWidth = 2.2; ctx.fillStyle = 'rgba(30,12,50,0.55)';
      ctx.beginPath(); ctx.moveTo(mx + 16, py); ctx.lineTo(mx + 27, py - 7); ctx.lineTo(mx + 27, py + 7); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    const danger = Math.abs(t) > 0.2;
    const pulse = danger ? 1 + Math.sin(now * 0.02) * 0.2 : 1;
    if (danger) { ctx.fillStyle = 'rgba(255,60,60,0.35)'; ctx.beginPath(); ctx.arc(mx + 6, ny, 14 * pulse, 0, TAU); ctx.fill(); }
    ctx.fillStyle = danger ? '#ff5252' : '#fff';
    ctx.beginPath(); ctx.moveTo(mx + 16, ny); ctx.lineTo(mx + 16 + 10 * pulse, ny - 6.5 * pulse); ctx.lineTo(mx + 16 + 10 * pulse, ny + 6.5 * pulse); ctx.closePath(); ctx.fill();
    // slip countdown: fills while the plank stays near its limit
    const grace = Math.max(TUNE.graceMinMs, TUNE.graceMs - (level - 1) * 300);
    const hold = clamp(tiltHoldMs / (grace + TUNE.slideRampMs * 0.25), 0, 1);
    if (hold > 0.02) {
      ctx.fillStyle = 'rgba(255,255,255,0.15)'; roundRectPath(ctx, mx + 31, my, 5, mh, 2.5); ctx.fill();
      ctx.fillStyle = hold > 0.8 ? '#ff4d4d' : '#ffb020';
      roundRectPath(ctx, mx + 31, my + mh * (1 - hold), 5, mh * hold, 2.5); ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = '800 10px "Baloo 2", sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('BALANCE', mx + 18, my - 8);
    ctx.restore();
  }

  function drawNextPreview(now) {
    if ((state !== 'playing' && state !== 'dying') || !nextSpec) return;
    const px = nextSlot.x, py = nextSlot.y;
    const pop = nextPop > 0 ? 1 + Math.sin((1 - nextPop) * Math.PI) * 0.12 : 1;
    ctx.save();
    ctx.translate(px, py); ctx.scale(pop, pop);
    ctx.fillStyle = 'rgba(30,12,50,0.6)'; ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 2;
    roundRectPath(ctx, -22, -22, 44, 44, 13); ctx.fill(); ctx.stroke();
    const sp = getSprite(nextSpec), sc = 24 / nextSpec.size;
    const bob = Math.sin(now * 0.004) * 1.2;
    ctx.translate(0, bob);
    ctx.drawImage(sp.c, -sp.ext * sc, -sp.ext * sc, sp.ext * 2 * sc, sp.ext * 2 * sc);
    ctx.restore();
  }

  let lastScoreStr = '', lastLvlStr = '';
  function updateHudDom(rdt) {
    dispScore += (score - dispScore) * Math.min(1, rdt / 1000 * 9);
    if (Math.abs(score - dispScore) < 0.5) dispScore = score;
    const s = String(Math.round(dispScore));
    if (s !== lastScoreStr) { scoreEl.textContent = s; lastScoreStr = s; }
    const sc = 1 + easeOutCubic(clamp(scoreBump, 0, 1)) * 0.22;
    scoreEl.style.transform = scoreBump > 0 || sc !== 1 ? 'scale(' + sc.toFixed(3) + ')' : '';
    const lv = 'LV ' + level;
    if (lv !== lastLvlStr) { lvlText.textContent = lv; lastLvlStr = lv; }
    const prog = (score % TUNE.levelEvery) / TUNE.levelEvery;
    lvlFill.style.width = (prog * 100).toFixed(1) + '%';
    if (combo > 1 && state === 'playing') {
      comboFill.style.transform = 'scaleX(' + clamp(1 - (simTime - lastLandTime) / TUNE.comboWindowMs, 0, 1).toFixed(3) + ')';
    }
  }

  /* =====================================================================
   *  FRAME LOOP — fixed-step accumulator with render interpolation
   * ===================================================================== */
  let lastSdt = 0.016, manual = false, govEma = 0, govFrames = 0;
  // Quality governor: if physics alone keeps eating more than ~6.5 ms of a frame, use fewer sub-steps (3 -> 2 -> 1).
  function govern(cost, ticks) {
    govEma += (cost / ticks - govEma) * 0.06; govFrames++;
    if (govFrames > 150 && govEma * Math.min(ticks, 2) > 6.5 && subCap > 1) { subCap--; govEma = 0; govFrames = 0; }
  }
  function frame(t) {
    requestAnimationFrame(frame);
    const rdt = lastFrame ? Math.min(t - lastFrame, 100) : STEP;
    lastFrame = t;
    let sdt = 0;
    if (world && state !== 'paused' && !manual) {
      if (hitstop > 0) { hitstop = Math.max(0, hitstop - rdt); }
      else {
        const scaled = rdt * timeScale;
        sdt = scaled / 1000;
        acc += scaled;
        let n = 0;
        const g0 = performance.now();
        while (acc >= STEP && n < 5) { stepOnce(); acc -= STEP; n++; }
        if (n === 5) acc = 0;                       // drop the backlog instead of spiralling
        if (n) govern(performance.now() - g0, n);
      }
      alpha = acc / STEP;
    }
    lastSdt = sdt;
    render(t, rdt, sdt);
  }

  /* =====================================================================
   *  GAME FLOW
   * ===================================================================== */
  /* ---- panels, modes, daily ---- */
  const modeRow = $('modeRow'), modeNote = $('modeNote'), panel = $('panel'), shareBtn = $('shareBtn');
  const settingsBtn = $('settingsBtn'), howBtn = $('howBtn'), goStats = $('goStats');
  const todayKey = () => new Date().toISOString().slice(0, 10);                       // UTC: same sequence for everyone, everywhere
  const hashStr = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const bestKey = (m) => (m === 'classic' ? BEST_KEY : m === 'daily' ? 'stackSnapBest_daily_' + todayKey() : 'stackSnapBest_' + m);
  const readBest = (m) => { const v = parseInt(localStorage.getItem(bestKey(m)) || '0', 10); return isFinite(v) && v > 0 ? v : 0; };
  const MODE_LABEL = { chill: 'Chill', classic: 'Classic', tricky: 'Tricky', daily: 'Daily' };
  const MODE_NOTE = {
    chill: 'Wider plank, gentler wind, extra hearts and more help. Scores stay on this device.',
    classic: 'The standard game. Your best score goes on the online leaderboard.',
    tricky: 'Narrow plank, stronger wind, no safety net. For people who want it hard.',
    daily: 'Everyone gets the same pieces today. One shared challenge, new every day.'
  };
  const qm = Q.get('mode');
  let chosen = qm === 'daily' || qm === 'chill' || qm === 'classic' || qm === 'tricky' ? qm : S.mode;
  const canShare = !!(navigator.share || (navigator.clipboard && navigator.clipboard.writeText));

  function renderModes() {
    modeRow.textContent = '';
    for (const m of ['chill', 'classic', 'tricky', 'daily']) {
      const b = document.createElement('button');
      b.className = 'seg'; b.type = 'button'; b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', m === chosen ? 'true' : 'false');
      b.textContent = (m === 'daily' ? '📅 ' : '') + MODE_LABEL[m];
      b.addEventListener('click', () => {
        chosen = m;
        if (m !== 'daily') { S.mode = m; saveSettings(); }
        renderModes();
      });
      modeRow.appendChild(b);
    }
    let note = MODE_NOTE[chosen];
    if (chosen === 'daily') {
      const d = readJSON(DAILY_KEY, {}), b = readBest('daily');
      note += (b ? ' Best today: ' + b + '.' : '') + (num(d.streak, 0) > 1 ? ' ' + d.streak + '-day streak!' : '');
    } else { const b = readBest(chosen); if (b) note += ' Best: ' + b + '.'; }
    modeNote.textContent = note;
  }

  const TOGGLES = [
    ['sound', 'Sound', () => !muted, (v) => setMuted(!v)],
    ['haptics', 'Vibration', () => S.haptics, (v) => { S.haptics = v; }],
    ['guide', 'Landing guide', () => S.guide, (v) => { S.guide = v; }],
    ['preview', 'Tilt preview', () => S.preview, (v) => { S.preview = v; }],
    ['calm', 'Calm visuals', () => S.calm || OS_REDUCE, (v) => { S.calm = v; REDUCE = OS_REDUCE || S.calm; }],
    ['lefty', 'Left-handed', () => S.lefty, (v) => { S.lefty = v; document.body.classList.toggle('lefty', v); }]
  ];
  let panelKind = '';
  function renderPanel() {
    panel.textContent = '';
    if (panelKind === 'settings') {
      const list = document.createElement('div'); list.id = 'settingsList';
      for (const [id, label, get, set] of TOGGLES) {
        const b = document.createElement('button');
        b.className = 'toggle'; b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', get() ? 'true' : 'false');
        const t = document.createElement('span'); t.textContent = label; const k = document.createElement('i');
        b.append(t, k);
        b.addEventListener('click', () => { set(!get()); saveSettings(); renderPanel(); });
        list.appendChild(b);
      }
      panel.appendChild(list);
      const lt = document.createElement('div'); lt.id = 'lifetime';
      lt.textContent = 'Lifetime: ' + stats.games + ' games · ' + stats.pieces + ' stacked · best combo x' + Math.max(stats.combo, 1) + ' · best level ' + Math.max(stats.level, 1);
      panel.appendChild(lt);
    } else if (panelKind === 'how') {
      const ul = document.createElement('ul'); ul.id = 'howList';
      const items = [
        ['Aim & drop', 'drag (or move the mouse, or use ← →), then release / click / Space to drop.'],
        ['Balance', 'the plank leans toward the heavy side. Drop on the light side to level it. The hollow arrow on the BALANCE meter shows where it will lean.'],
        ['Rotate', 'Beams and Domes can be turned first: tap ↻ (or R / ↑ / Q). Beams are great bridges; Domes sit flat-side down.'],
        ['Score', 'chain quick landings for COMBOS, land dead-centre for PERFECT, stack on other pieces for STACKED.'],
        ['Wind', 'every gust is announced first. Lean the load against it.'],
        ['Help', 'when things get scary the game quietly sends gentler pieces and Hearts. Tricky mode turns that off.']
      ];
      for (const [h, t] of items) { const li = document.createElement('li'); const b = document.createElement('b'); b.textContent = h + ': '; li.append(b, document.createTextNode(t)); ul.appendChild(li); }
      panel.appendChild(ul);
    }
    panel.hidden = !panelKind;
    settingsBtn.setAttribute('aria-expanded', panelKind === 'settings' ? 'true' : 'false');
    howBtn.setAttribute('aria-expanded', panelKind === 'how' ? 'true' : 'false');
  }
  const closePanels = () => { panelKind = ''; renderPanel(); };
  settingsBtn.addEventListener('click', () => { panelKind = panelKind === 'settings' ? '' : 'settings'; renderPanel(); });
  howBtn.addEventListener('click', () => { panelKind = panelKind === 'how' ? '' : 'how'; renderPanel(); });
  document.body.classList.toggle('lefty', S.lefty);
  uiReady = true;

  function renderGoStats(st) {
    goStats.textContent = '';
    if (!st) { goStats.hidden = true; return; }
    goStats.hidden = false;
    if (st.newBest) { const n = document.createElement('span'); n.className = 'newBest'; n.textContent = '⭐ NEW BEST! ⭐'; goStats.appendChild(n); }
    const sl = document.createElement('span'); sl.className = 'scoreLine'; sl.textContent = 'Score: ' + st.score; goStats.appendChild(sl);
    const row = document.createElement('span'); row.id = 'stats';
    for (const [v, l] of st.items) {
      const c = document.createElement('span'); c.className = 'stat';
      const b = document.createElement('b'); b.textContent = v; const sp = document.createElement('span'); sp.textContent = l;
      c.append(b, sp); row.appendChild(c);
    }
    goStats.appendChild(row);
  }

  function showOverlay(o) {
    $('ovTitle').textContent = o.title;
    overlayText.textContent = o.text || ''; overlayText.style.display = o.text ? '' : 'none';
    renderGoStats(o.stats);
    $('legend').style.display = o.legend ? '' : 'none';
    modeRow.style.display = modeNote.style.display = o.modes ? '' : 'none';
    if (o.modes) renderModes();
    playBtn.textContent = o.primary;
    restartBtn.style.display = o.restart ? 'inline-block' : 'none';
    shareBtn.style.display = o.share && canShare ? 'inline-block' : 'none';
    closePanels(); syncRotBtn();
    overlay.classList.remove('hidden');
    overlay.style.animation = 'none'; void overlay.offsetWidth; overlay.style.animation = '';     // replay the entrance
    overlay.scrollTop = 0;
    try { playBtn.focus({ preventScroll: true }); } catch (e) {}
    announce(o.title + (o.stats ? '. Score ' + o.stats.score : ''));
  }
  const hideOverlay = () => { overlay.classList.add('hidden'); syncRotBtn(); };

  function finishGame() {
    state = 'over';
    timeScaleTarget = 1; timeScale = 1;
    if (!fxOn) return;
    if (playMode === 'classic' && window.__submitScore) window.__submitScore(score);   // only the standard ruleset feeds the shared leaderboard
    comboEl.classList.remove('show');
    const isNewBest = score > best;
    if (isNewBest) {
      best = score;
      try { localStorage.setItem(bestKey(playMode), String(best)); } catch (e) {}
      confetti(width / 2, height * 0.3, 60); confetti(width * 0.25, height * 0.4, 30); confetti(width * 0.75, height * 0.4, 30);
    }
    bestEl.textContent = bestLabel();
    stats.games++; stats.pieces += piecesLanded; stats.combo = Math.max(stats.combo, maxCombo); stats.level = Math.max(stats.level, level); stats.perfects += perfects;
    writeJSON(STAT_KEY, stats);
    lastResult = { score, pieces: piecesLanded, level, mode: playMode, day: dailyKey };
    showOverlay({
      title: 'Toppled!', primary: 'Play Again', modes: true, share: true,
      stats: { newBest: isNewBest, score, items: [[piecesLanded, 'stacked'], ['x' + Math.max(maxCombo, 1), 'max combo'], [level, 'level']] }
    });
  }
  let lastResult = null;
  shareBtn.addEventListener('click', async () => {
    if (!lastResult) return;
    const r = lastResult, url = new URL('./', location.href).href;
    const text = 'I stacked ' + r.pieces + ' Snaplings to level ' + r.level + ' (score ' + r.score + ')' + (r.mode === 'daily' ? ' on the ' + r.day + ' Daily' : r.mode === 'classic' ? '' : ' in ' + MODE_LABEL[r.mode] + ' mode') + ' in Stack & Snap! Can you beat it?';
    try {
      if (navigator.share) await navigator.share({ text, url });
      else { await navigator.clipboard.writeText(text + ' ' + url); shareBtn.textContent = 'Copied!'; setTimeout(() => { shareBtn.textContent = 'Share'; }, 1800); }
    } catch (e) { /* cancelled */ }
  });

  function togglePause(force) {
    if (state === 'playing' && force !== false) {
      state = 'paused';
      showOverlay({ title: 'Paused', text: 'Take a breather — Mom is holding her breath.', primary: 'Resume', restart: true });
      if (fxOn) sfx.pause();
    } else if (state === 'paused' && force !== true) {
      state = 'playing';
      hideOverlay();
      lastFrame = 0;
    }
  }
  pauseBtn.addEventListener('click', () => { pauseBtn.blur(); togglePause(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) togglePause(true); });

  const bestLabel = () => (dailyRun ? 'Today: ' : 'Best: ') + best + (playMode === 'classic' || dailyRun ? '' : ' · ' + MODE_LABEL[playMode]);

  function startGame(seed, opts) {
    opts = opts || {};
    ensureAudio();
    hideOverlay();
    if (engine) { Events.off(engine); Engine.clear(engine); }
    // mode: the harness keeps whatever TUNE overrides it set unless it asks for a mode explicitly
    const mode = opts.mode !== undefined ? opts.mode : (Q.has('harness') ? null : chosen);
    if (mode) { dailyRun = mode === 'daily'; playMode = mode; applyMode(dailyRun ? 'classic' : mode); }
    else { dailyRun = false; playMode = 'classic'; }
    if (opts.tune) Object.assign(TUNE, opts.tune);          // harness: overrides applied on top of the mode
    let sd;
    if (seed !== undefined) sd = seed;
    else if (dailyRun) {
      dailyKey = todayKey(); sd = hashStr('stack&snap:' + dailyKey);
      const d = readJSON(DAILY_KEY, {});
      if (d.last !== dailyKey) {
        const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
        writeJSON(DAILY_KEY, { last: dailyKey, streak: d.last === y ? num(d.streak, 0) + 1 : 1 });
      }
    } else sd = Q.has('seed') ? parseInt(Q.get('seed'), 10) : (Date.now() >>> 0);
    runSeed = (sd >>> 0) || 1;
    rng = mulberry32(runSeed ^ 0x5bd1e995);            // environment (wind) stream; pieces use their own per-piece streams
    pieceIdx = 0; bag = []; bagNo = 0; lastKind = ''; swapStreak = 0; stress = 0; lostLifeAt = -1e9;
    sinceHeart = 0;
    score = 0; bonusScore = 0; dispScore = 0;
    combo = 0; maxCombo = 0; piecesLanded = 0; perfects = 0; lastLandTime = -1e9;
    tiltHoldMs = 0; slideRamp = 0; slideWarned = false;
    lives = 3; level = 1;
    gust = null; wind = 0; simTime = 0; lastGustTime = 0; creakAt = 0;
    spawnTimer = 0; spawnT = 1; bufferedAt = -1e9; acc = 0; alpha = 0;
    timeScale = 1; timeScaleTarget = 1; hitstop = 0;
    trauma = 0; flash.a = 0; zoom = { x: 0, v: 0 }; dip = { x: 0, v: 0 }; momHop = { x: 0, v: 0 }; needle = { x: 0, v: 0 }; dangerVis = 0;
    particles = []; popups = [];
    momText = ''; momUntil = 0; nextAmbient = vtime + 4000;
    gameOverTriggered = false; dyingMs = 0;
    currentBody = null; nextSpec = null; predVis = { a: 0, on: 0 }; rot = { x: 0, v: 0 }; rotTarget = 0;
    best = readBest(playMode);
    bestEl.textContent = bestLabel();
    updateLives();
    comboEl.classList.remove('show');
    scoreEl.textContent = '0'; lastScoreStr = '0';
    resize();
    heldX = targetX = width / 2;
    setup();
    state = 'playing';
    spawnNext();
    tipEl.classList.remove('gone');
    tipEl.textContent = usedTouch ? 'Drag to aim · release to drop' : 'Move to aim · tap to drop';
    if (fxOn) announce(MODE_LABEL[playMode] + ' game started');
  }

  // wire up the overlay buttons
  playBtn.addEventListener('click', () => { if (state === 'paused') togglePause(false); else startGame(); });
  restartBtn.addEventListener('click', () => { startGame(); });

  /* Mom chatter + tip text depend on real time, so they live outside the fixed step */
  setInterval(() => {
    if (state !== 'playing' || !tray) return;
    if (vtime > nextAmbient && vtime > momUntil) {
      const at = Math.abs(tray.angle);
      momSay(at > 0.2 ? 'panic' : at > 0.09 ? 'worry' : 'calm');
      nextAmbient = vtime + 7000 + Math.random() * 5000;
    }
  }, 400);
  if (matchMedia && matchMedia('(pointer: coarse)').matches) { usedTouch = true; tipEl.textContent = 'Drag to aim · release to drop'; }

  /* =====================================================================
   *  TEST / BALANCE HARNESS  (headless, deterministic — used to tune difficulty)
   * ===================================================================== */
  const exposeHarness = Q.has('harness') || Q.has('debug');
  if (exposeHarness) window.__game = {
    TUNE, lossLog,
    get subCap() { return subCap; },
    set manual(v) { manual = !!v; if (v) { acc = 0; alpha = 1; } },
    render(on) { fxOn = !!on; },
    forceNext(kind) { forceKind = kind; nextSpec = makeSpec(); },
    start(seed, withFx, mode, tune) { lossLog.length = 0; tiltStat.n = tiltStat.sum = tiltStat.hi = tiltStat.max = 0; fxOn = !!withFx; startGame(seed, { mode: mode === undefined ? undefined : mode, tune }); },
    rotate(k) { rotTarget = (k || 0) * Math.PI / 2; rot.x = 0; },
    predict(x) { return currentBody ? predictAngle(currentBody.snap.mass, x) : 0; },
    director() { return { stress, bag: bag.slice(-4), pieceIdx }; },
    step(n) { for (let i = 0; i < (n || 1); i++) { if (state === 'idle' || state === 'over') return; stepOnce(); } },
    drop(x) { targetX = x; heldX = x; spawnT = 1; return dropNow(); },
    canDrop,
    raw: () => ({ bodies: Composite.allBodies(world), tray, engine }),
    poke(av) { Body.setAngularVelocity(tray, av); },
    bodies() { return Composite.allBodies(world).filter((b) => b.snap).map((b) => ({ id: b.id, lbl: b.label, kind: b.snap.kind, type: b.snap.type, x: +b.position.x.toFixed(1), y: +b.position.y.toFixed(1), vy: +b.velocity.y.toFixed(1), vx: +b.velocity.x.toFixed(1), landed: b.snap.landed, w: b.bounds.max.x - b.bounds.min.x, h: b.bounds.max.y - b.bounds.min.y })); },
    get running() { return state === 'playing' || state === 'dying'; },
    stats() {
      return { state, score, level, lives, combo, maxCombo, piecesLanded, perfects, simSec: simTime / 1000, angle: tray ? tray.angle : 0, hold: tiltHoldMs, slide: slideRamp, gust: gust ? { dir: gust.dir, inMs: Math.round(gust.fireAt - simTime) } : null, avgTilt: tiltStat.n ? tiltStat.sum / tiltStat.n : 0, hiTilt: tiltStat.n ? tiltStat.hi / tiltStat.n : 0, maxTilt: tiltStat.max };
    },
    view() {
      return {
        width, trayWidth, pivotX, pivotY, angle: tray.angle, av: tray.angularVelocity, held: currentBody ? { kind: currentBody.snap.kind, type: currentBody.snap.type, size: currentBody.snap.size, mass: currentBody.snap.mass, hw: currentBody.snap.spec.halfW } : null,
        pieces: Composite.allBodies(world).filter((b) => b.label === 'piece-settled').map((b) => ({ x: b.position.x, y: b.position.y, m: b.mass, kind: b.snap.kind, top: b.bounds.min.y, x0: b.bounds.min.x, x1: b.bounds.max.x })),
        falling: Composite.allBodies(world).filter((b) => b.label === 'piece-falling').length
      };
    }
  };
  window.__tiltDebug = () => (tray ? tray.angle : null);

  /* ---------- boot ---------- */
  if (document.fonts && document.fonts.load) { document.fonts.load('800 20px "Baloo 2"').catch(() => {}); }
  // the HUD label's size depends on the web font, and the NEXT slot is measured from it — re-measure once fonts settle
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (width) resize(); });
  resize();
  requestAnimationFrame(frame);
  syncRotBtn();
  if (!Q.has('harness')) startGame();            // the homepage is the menu — start playing immediately
})();

/* PWA: offline play + fast loads */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
