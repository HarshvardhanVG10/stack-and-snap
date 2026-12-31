// Stack & Snap homepage: animated background, best-score chip, PWA install + service worker.
// (Extracted from index.html so the page needs no inline scripts -> strict CSP.)
(function () {
  'use strict';

  // Anti-framing guard. A <meta> CSP cannot carry frame-ancestors, so do it in script:
  // break out of any frame, and if the browser refuses (sandbox / cross-origin) blank the page.
  if (window.top !== window.self) {
    try { window.top.location.href = window.self.location.href; } catch (e) { /* blocked */ }
    document.documentElement.style.display = 'none';
    return;
  }

  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const canvas = document.getElementById('fx');
  const ctx = canvas.getContext('2d');
  let W, H, dpr;
  const bgImg = new Image(); bgImg.src = 'img/bg.png';
  const kidImg = new Image(); kidImg.src = 'img/kid_calm.png';

  const SKINS = [
    ['#ff8a80', '#ff5252'], ['#ffd166', '#ffb020'], ['#82e9de', '#26c6a2'],
    ['#8ecdf7', '#3f9ff0'], ['#b39dff', '#8c6bf0'], ['#ffb0d8', '#ff70b8']
  ];
  const TYPES = ['box', 'circle', 'triangle'];

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  }
  window.addEventListener('resize', () => { resize(); seedFallers(); });
  resize();

  function makeFaller(fresh) {
    return {
      x: Math.random() * W,
      y: fresh ? -40 - Math.random() * 80 : Math.random() * H,
      vy: 0.35 + Math.random() * 0.7,
      sway: Math.random() * Math.PI * 2,
      swaySp: 0.4 + Math.random() * 0.8,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.012,
      size: 20 + Math.random() * 26,
      skin: SKINS[Math.floor(Math.random() * SKINS.length)],
      type: TYPES[Math.floor(Math.random() * TYPES.length)],
      blinkAt: performance.now() + Math.random() * 4000, blinkUntil: 0
    };
  }
  const fallers = [];
  function seedFallers() {
    fallers.length = 0;
    const n = Math.max(14, Math.min(40, Math.round(W * H / 55000)));
    for (let i = 0; i < n; i++) fallers.push(makeFaller(false));
  }
  seedFallers();

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawSnap(s, now, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(s.x, s.y);
    ctx.rotate(s.rot);
    const grad = ctx.createLinearGradient(0, -s.size, 0, s.size);
    grad.addColorStop(0, s.skin[0]);
    grad.addColorStop(1, s.skin[1]);
    ctx.fillStyle = grad;
    ctx.strokeStyle = 'rgba(30,10,50,0.5)';
    ctx.lineWidth = 2.2;
    if (s.type === 'circle') {
      ctx.beginPath(); ctx.arc(0, 0, s.size / 1.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (s.type === 'triangle') {
      const r = s.size / 1.3;
      ctx.beginPath();
      for (let i = 0; i < 3; i++) {
        const a = -Math.PI / 2 + i * (Math.PI * 2 / 3);
        i === 0 ? ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r) : ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath(); ctx.fill(); ctx.stroke();
    } else {
      const half = s.size * 0.62;
      roundRect(-half, -half, half * 2, half * 2, 7);
      ctx.fill(); ctx.stroke();
    }
    // face
    if (now > s.blinkAt) { s.blinkUntil = now + 140; s.blinkAt = now + 1800 + Math.random() * 3600; }
    const blink = now < s.blinkUntil;
    const es = s.size / 36;
    ctx.fillStyle = '#241335';
    for (const dir of [-1, 1]) {
      if (blink) {
        ctx.strokeStyle = '#241335'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(dir * 7 * es - 3 * es, -2 * es); ctx.lineTo(dir * 7 * es + 3 * es, -2 * es); ctx.stroke();
      } else {
        ctx.beginPath(); ctx.ellipse(dir * 7 * es, -2 * es, 3 * es, 4.2 * es, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.strokeStyle = '#241335';
    ctx.lineWidth = 2 * es; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(0, 5 * es, 4.5 * es, 0.25 * Math.PI, 0.75 * Math.PI); ctx.stroke();
    ctx.fillStyle = 'rgba(255,80,110,0.32)';
    for (const dir of [-1, 1]) {
      ctx.beginPath(); ctx.ellipse(dir * 12 * es, 3.5 * es, 2.8 * es, 1.6 * es, 0, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // Snaplings resting on Milo's plank in the hero scene
  const riders = [
    { lx: -58, type: 'box', skin: SKINS[4], size: 26, blinkAt: 0, blinkUntil: 0, rot: 0, sway: 0, swaySp: 0, x: 0, y: 0, vy: 0, vr: 0 },
    { lx: 2, type: 'circle', skin: SKINS[2], size: 30, blinkAt: 800, blinkUntil: 0, rot: 0, sway: 0, swaySp: 0, x: 0, y: 0, vy: 0, vr: 0 },
    { lx: 55, type: 'triangle', skin: SKINS[0], size: 24, blinkAt: 1600, blinkUntil: 0, rot: 0, sway: 0, swaySp: 0, x: 0, y: 0, vy: 0, vr: 0 }
  ];

  function drawHero(now) {
    if (!kidImg.complete || !kidImg.naturalWidth) return;
    const pivotX = W / 2, pivotY = H * 0.86;
    const angle = reduceMotion ? 0 : Math.sin(now * 0.0009) * 0.055;
    const kw = Math.min(190, W * 0.44);
    const kh = kw * kidImg.naturalHeight / kidImg.naturalWidth;
    // kid
    ctx.save();
    ctx.translate(pivotX - angle * 60, pivotY + 9);
    ctx.rotate(angle * 0.1);
    ctx.drawImage(kidImg, -kw / 2, 0, kw, kh);
    ctx.restore();
    // plank
    const w = Math.min(W * 0.62, 400);
    ctx.save();
    ctx.translate(pivotX, pivotY);
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    roundRect(-w / 2 + 4, -9, w, 26, 12);
    ctx.fill();
    const grad = ctx.createLinearGradient(0, -13, 0, 13);
    grad.addColorStop(0, '#ffbe76'); grad.addColorStop(0.5, '#f0932b'); grad.addColorStop(1, '#c96f14');
    ctx.fillStyle = grad;
    roundRect(-w / 2, -13, w, 26, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(60,25,0,0.55)'; ctx.lineWidth = 2.5; ctx.stroke();
    // grip hands
    const handX = Math.min(kw * 0.34, w / 2 - 14);
    for (const dir of [-1, 1]) {
      ctx.fillStyle = '#f6c290';
      ctx.strokeStyle = 'rgba(120,60,20,0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(dir * handX, 7, 11, 8.5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
    // riders sit on the plank, following its tilt
    for (const r of riders) {
      const lx = r.lx, ly = -13 - r.size * 0.55;
      r.x = pivotX + Math.cos(angle) * lx - Math.sin(angle) * ly;
      r.y = pivotY + Math.sin(angle) * lx + Math.cos(angle) * ly;
      r.rot = angle;
      drawSnap(r, now, 1);
    }
  }

  function loop() {
    requestAnimationFrame(loop);
    const now = performance.now();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // background art, cover-fit + warm dark overlay for text legibility
    if (bgImg.complete && bgImg.naturalWidth) {
      const s = Math.max(W / bgImg.naturalWidth, H / bgImg.naturalHeight);
      const dw = bgImg.naturalWidth * s, dh = bgImg.naturalHeight * s;
      ctx.drawImage(bgImg, (W - dw) / 2, (H - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = '#2a1508'; ctx.fillRect(0, 0, W, H);
    }
    const ov = ctx.createLinearGradient(0, 0, 0, H);
    ov.addColorStop(0, 'rgba(25,8,40,0.62)');
    ov.addColorStop(0.55, 'rgba(25,8,40,0.38)');
    ov.addColorStop(1, 'rgba(25,8,40,0.30)');
    ctx.fillStyle = ov;
    ctx.fillRect(0, 0, W, H);

    for (let i = 0; i < fallers.length; i++) {
      const f = fallers[i];
      if (!reduceMotion) f.y += f.vy;
      if (!reduceMotion) f.x += Math.sin(now * 0.001 * f.swaySp + f.sway) * 0.4;
      if (!reduceMotion) f.rot += f.vr;
      if (f.y > H + 50) fallers[i] = makeFaller(true);
      drawSnap(f, now, 0.7);
    }
    drawHero(now);
  }
  loop();


  /* ---------- best-score chip ---------- */
  const chip = document.getElementById('bestChip');
  function readBest() {
    try {
      const n = parseInt(localStorage.getItem('stackSnapBest') || '0', 10);
      return Number.isFinite(n) && n > 0 ? Math.min(n, 99999) : 0;
    } catch (e) { return 0; }   // storage blocked (private mode etc.)
  }
  function showBest() {
    const best = readBest();
    if (best > 0) {
      chip.style.display = 'block';
      chip.textContent = '\u2B50 Your best: ' + best;
    } else {
      chip.style.display = 'none';
    }
  }
  showBest();
  // coming back from the game via the back button restores the page from the bfcache
  window.addEventListener('pageshow', (e) => { if (e.persisted) showBest(); });

  /* ---------- PWA: service worker + "Install app" button ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline-only feature; ignore */ });
    });
  }

  let deferredInstall = null;
  const installBtn = document.getElementById('installBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    installBtn.style.display = 'inline-flex';
  });
  installBtn.addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    try { await deferredInstall.userChoice; } catch (e) { /* ignore */ }
    deferredInstall = null;
    installBtn.style.display = 'none';
  });
  window.addEventListener('appinstalled', () => { installBtn.style.display = 'none'; });
})();
