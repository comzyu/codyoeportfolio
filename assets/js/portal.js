// The way in. Plays the instant the secret button is clicked, while three.js and the models load:
// a dark tear opens from the button and the site drops into the dark range; a weapon case crashes
// down; you hold it to break the lock. The lock only gives once everything has loaded, so this is the
// loading screen. The lid blows off, light pours out and the gun rises from the case (range.js).
// Canvas 2D + WebAudio, no dependencies.
const DARK = '#0c0b0a', LIGHT = '#F5F2EC', HOLD = 1.05;
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

let cv, ctx, raf = 0, W = 0, H = 0, dpr = 1, t0 = 0, last = 0, mode = '', ox = 0, oy = 0, R = 0, now = 0;
let A = null, out = null, drone = null, puff = null;
let box, sparks = [], dust = [], motes = [], flash = 0, shake = 0, ready = false, rattleAt = 0;
let onCovered, onOpened, failOpened, onLeft;
export let covered = Promise.resolve(), opened = Promise.resolve();

function canvas(){
  if (cv) return;
  cv = document.createElement('canvas');
  cv.setAttribute('aria-hidden', 'true');
  cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:80;pointer-events:none;touch-action:none';
  document.body.append(cv); ctx = cv.getContext('2d');
  W = innerWidth; H = innerHeight; dpr = Math.min(devicePixelRatio || 1, W * H > 2e6 ? 1.25 : 2);
  cv.width = W * dpr; cv.height = H * dpr;
  if (!puff) {
    puff = document.createElement('canvas'); puff.width = puff.height = 64;
    const g = puff.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(200,188,170,1)'); gr.addColorStop(.5, 'rgba(180,168,150,.4)'); gr.addColorStop(1, 'rgba(160,150,135,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  }
}
function done(){
  cancelAnimationFrame(raf); if (cv) cv.remove(); cv = null; mode = '';
  removeEventListener('keydown', onKey, true);
  if (drone) { try { drone.g.gain.setTargetAtTime(0, A.currentTime, .05); drone.osc.forEach(o => o.stop(A.currentTime + .3)); } catch (e) {} drone = null; }
}

// ------------------------------------------------------------ sound
function bus(){
  if (out) return out;
  const comp = A.createDynamicsCompressor(); comp.threshold.value = -10; comp.ratio.value = 4; comp.connect(A.destination);
  const sh = A.createWaveShaper(), c = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(x * 2.4) / Math.tanh(2.4); }
  sh.curve = c; sh.connect(comp);
  out = A.createGain(); out.gain.value = .7; out.connect(sh);
  return out;
}
function noise(dur){
  const b = A.createBuffer(1, Math.ceil(A.sampleRate * dur), A.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = A.createBufferSource(); s.buffer = b; return s;
}
function nz({t = 0, type = 'lowpass', f = 1000, f2, q = 1, gain = .5, a = .002, d = .2}){
  if (!A) return;
  const T = A.currentTime + t, s = noise(a + d + .05), fl = A.createBiquadFilter(), g = A.createGain();
  fl.type = type; fl.Q.value = q; fl.frequency.setValueAtTime(f, T); if (f2) fl.frequency.exponentialRampToValueAtTime(f2, T + a + d);
  g.gain.setValueAtTime(0, T); g.gain.linearRampToValueAtTime(gain, T + a); g.gain.exponentialRampToValueAtTime(.0001, T + a + d);
  s.connect(fl); fl.connect(g); g.connect(bus()); s.start(T); s.stop(T + a + d + .05);
}
function tone({t = 0, type = 'sine', f = 200, f2, gain = .5, a = .002, d = .2}){
  if (!A) return;
  const T = A.currentTime + t, o = A.createOscillator(), g = A.createGain();
  o.type = type; o.frequency.setValueAtTime(f, T); if (f2) o.frequency.exponentialRampToValueAtTime(f2, T + a + d);
  g.gain.setValueAtTime(0, T); g.gain.linearRampToValueAtTime(gain, T + a); g.gain.exponentialRampToValueAtTime(.0001, T + a + d);
  o.connect(g); g.connect(bus()); o.start(T); o.stop(T + a + d + .05);
}
function steel(t, f, gain, d){ [1, 2.76, 5.4, 8.93].forEach((r, i) => tone({t, f: f * r, gain: gain * Math.pow(.5, i), d: d * Math.pow(.7, i)})); nz({t, type: 'bandpass', f: f * 2.2, q: 5, gain: gain * .6, d: d * .4}); }
function startDrone(){
  if (!A) return;
  const T = A.currentTime, g = A.createGain(), lp = A.createBiquadFilter();
  lp.type = 'lowpass'; lp.Q.value = 7; lp.frequency.value = 160;
  g.gain.setValueAtTime(0, T); g.gain.linearRampToValueAtTime(.09, T + .6);
  lp.connect(g); g.connect(bus());
  const osc = [41.2, 41.7, 61.7].map(f => { const o = A.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.connect(lp); o.start(T); return o; });
  drone = {g, lp, osc};
  nz({type: 'bandpass', f: 250, f2: 3800, q: 1.3, gain: .3, a: .4, d: .5});      // the tear
}
const S = {
  land(){ tone({f: 64, f2: 30, gain: 1.2, d: .55}); nz({f: 600, f2: 90, gain: 1, d: .35}); steel(.004, 210, .35, .25); nz({t: .01, type: 'bandpass', f: 1400, q: 1.5, gain: .25, d: .08}); },
  rattle(p){ nz({type: 'bandpass', f: rand(700, 1300), q: 4, gain: .12 + p * .25, d: .03}); tone({f: rand(110, 150), f2: 70, gain: .15 + p * .3, d: .05}); steel(0, rand(500, 700), .05 + p * .1, .05); },
  burst(){
    nz({type: 'highpass', f: 800, gain: 1.4, a: .0005, d: .03});
    tone({f: 95, f2: 28, gain: 1.4, d: .7}); nz({f: 3000, f2: 120, gain: .9, d: .8});
    steel(.005, 640, .45, .3); steel(.03, 1150, .2, .4);
    [523.3, 659.3, 784, 1046.5, 1568].forEach((f, i) => tone({t: .06 + i * .035, type: 'triangle', f, gain: .07, a: .03, d: 1.8}));   // the reveal chord
    nz({t: .05, type: 'bandpass', f: 600, f2: 5000, q: .8, gain: .25, a: .25, d: .4});
  },
  whoosh(){ nz({type: 'bandpass', f: 3500, f2: 180, q: 1.2, gain: .3, a: .12, d: .55}); }
};

// ------------------------------------------------------------ enter
export function enter(btn, ac){
  A = ac || null; out = null;
  done(); canvas();
  const b = btn.getBoundingClientRect();
  ox = b.left + b.width / 2; oy = b.top + b.height / 2;
  R = Math.hypot(Math.max(ox, W - ox), Math.max(oy, H - oy)) + 40;
  const w = clamp(W * .24, 260, 440);
  box = {cx: W * .7, fy: H * .84, w, h: w * .42, d: w * .15, y: -(H * .84 + w * .3), vy: 0, land: -1, squash: 0,
    p: 0, hold: false, hover: false, done: false, open: -1, lid: null, lock: null, beams: 0, leave: -1};
  sparks = []; dust = []; motes = []; flash = 0; shake = 0; ready = false;
  covered = new Promise(r => onCovered = r);
  opened = new Promise((r, j) => { onOpened = r; failOpened = j; }); opened.catch(() => {});
  mode = 'enter';
  cv.style.pointerEvents = 'auto';
  cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move);
  addEventListener('pointerup', up); addEventListener('keydown', onKey, true);
  try { startDrone(); } catch (e) {}
  t0 = last = performance.now() / 1000;
  raf = requestAnimationFrame(frame);
}
export function setReady(){ ready = true; }
// screen position of the open top of the case, where the gun rises from
export const boxTop = () => ({x: box.cx, y: box.fy - box.h - box.d * .5});
// the gun has been taken: the case sinks away and the overlay goes
export function finish(){ if (box && box.leave < 0) { box.leave = 0; } }
export function abort(){ done(); document.documentElement.classList.remove('in-range'); if (failOpened) failOpened(new Error('closed')); }

function onKey(e){ if (e.key === 'Escape' && mode === 'enter' && box.open < 0) { e.stopPropagation(); abort(); leave(); } }
const overBox = (x, y) => box && box.land >= 0 && x > box.cx - box.w * .6 && x < box.cx + box.w * .6 && y > box.fy - box.h - box.d - 40 && y < box.fy + 20;
function down(e){ if (box.open < 0 && overBox(e.clientX, e.clientY)) { box.hold = true; cv.style.cursor = 'grabbing'; } }
function up(){ if (box) box.hold = false; if (cv && box.open < 0) cv.style.cursor = box.hover ? 'grab' : ''; }
function move(e){ if (!box || box.open >= 0) return; box.hover = overBox(e.clientX, e.clientY); if (!box.hold) cv.style.cursor = box.hover ? 'grab' : ''; }

// ------------------------------------------------------------ drawing
function rr(x, y, w, h, r){ ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
function drawCase(cx, fy, w, h, d, lidOn, heat){
  const L = cx - w / 2, top = fy - h, lip = h * .2;
  // body
  let g = ctx.createLinearGradient(0, top, 0, fy);
  g.addColorStop(0, '#34322b'); g.addColorStop(1, '#1b1a16');
  ctx.fillStyle = g; rr(L, top, w, h, 6); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.lineWidth = 1; ctx.stroke();
  // ribs
  ctx.strokeStyle = 'rgba(255,240,210,.06)'; ctx.lineWidth = 2;
  for (let i = 1; i < 4; i++) { const y = top + lip + (h - lip) * i / 4; ctx.beginPath(); ctx.moveTo(L + 18, y); ctx.lineTo(L + w - 18, y); ctx.stroke(); }
  // stripe and stencil
  ctx.fillStyle = '#a8402a'; ctx.fillRect(L + w * .08, fy - h * .34, w * .84, h * .1);
  ctx.fillStyle = 'rgba(240,230,212,.75)'; ctx.font = `600 ${Math.round(h * .1)}px Geist, system-ui, sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText('9 MM · HANDLE WITH CARE', L + w * .1, fy - h * .14);
  // corner guards with rivets
  ctx.fillStyle = '#6c6a60';
  for (const [x, y] of [[L - 2, top - 2], [L + w - 20, top - 2], [L - 2, fy - 18], [L + w - 20, fy - 18]]) {
    rr(x, y, 22, 20, 4); ctx.fill();
  }
  ctx.fillStyle = '#b5b0a0';
  for (const [x, y] of [[L + 6, top + 6], [L + w - 8, top + 6], [L + 6, fy - 8], [L + w - 8, fy - 8]]) { ctx.beginPath(); ctx.arc(x, y, 1.8, 0, 7); ctx.fill(); }
  // top: the lid, or the open mouth of the case
  const BL = cx - w * .45, BR = cx + w * .45;
  ctx.beginPath(); ctx.moveTo(L, top); ctx.lineTo(L + w, top); ctx.lineTo(BR, top - d); ctx.lineTo(BL, top - d); ctx.closePath();
  if (lidOn) {
    g = ctx.createLinearGradient(0, top - d, 0, top); g.addColorStop(0, '#2b2924'); g.addColorStop(1, '#46433a');
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(255,240,210,.12)'; ctx.stroke();
    // lid lip and the seam
    ctx.fillStyle = '#3c3a32'; ctx.fillRect(L, top, w, lip);
    ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(L + 4, top + lip, w - 8, 2);
    if (heat > 0) {                       // light leaking through the seam as it gives
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = `rgba(255,200,120,${heat * .25})`; ctx.fillRect(L + 6, top + lip - 3, w - 12, 8);
      ctx.fillStyle = `rgba(255,238,200,${heat * .9})`; ctx.fillRect(L + 8, top + lip, w - 16, 1.5);
      ctx.globalCompositeOperation = 'source-over';
    }
  } else {
    ctx.fillStyle = '#080706'; ctx.fill();
    ctx.fillStyle = '#2a2822'; ctx.fillRect(L, top, w, 4);
  }
}
function drawLock(x, y, heat, ang = 0){
  ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
  ctx.strokeStyle = '#b9b4a4'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, -10, 8, Math.PI, 0); ctx.lineTo(8, -2); ctx.moveTo(-8, -10); ctx.lineTo(-8, -2); ctx.stroke();
  const g = ctx.createLinearGradient(0, -4, 0, 16); g.addColorStop(0, '#e0bc62'); g.addColorStop(1, '#8a6726');
  ctx.fillStyle = g; rr(-13, -4, 26, 21, 4); ctx.fill();
  ctx.fillStyle = '#2a1d0a'; ctx.beginPath(); ctx.arc(0, 4, 3, 0, 7); ctx.fill(); ctx.fillRect(-1.2, 4, 2.4, 6);
  if (heat > 0) {
    ctx.globalCompositeOperation = 'lighter';
    const hg = ctx.createRadialGradient(0, 4, 0, 0, 4, 34);
    hg.addColorStop(0, `rgba(255,170,80,${heat * .55})`); hg.addColorStop(1, 'rgba(255,90,20,0)');
    ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(0, 4, 34, 0, 7); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();
}
function pill(x, y, n, text){
  ctx.font = '500 14px Geist, system-ui, sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  const tw = ctx.measureText(text).width, w = tw + 58, L = x - w / 2;
  ctx.fillStyle = 'rgba(22,20,18,.9)'; rr(L, y - 20, w, 40, 20); ctx.fill();
  ctx.strokeStyle = 'rgba(255,246,232,.16)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = '#d8402c'; ctx.beginPath(); ctx.arc(L + 22, y, 11, 0, 7); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = '600 12px Geist, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(n, L + 22, y + .5);
  ctx.fillStyle = '#f3e9d8'; ctx.font = '500 14px Geist, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(text, L + 42, y + .5);
}

function frame(ms){
  raf = requestAnimationFrame(frame);
  now = ms / 1000;
  const dt = Math.max(0, Math.min(now - last, 1 / 20)), t = Math.max(0, now - t0); last = Math.max(last, now);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);

  if (mode === 'leave') {
    const e = ease(Math.min(t / .5, 1));
    if (t < .5) { ctx.fillStyle = LIGHT; ctx.beginPath(); ctx.arc(W / 2, H * .46, e * Math.hypot(W, H) * .6, 0, 7); ctx.fill(); }
    else {
      document.documentElement.classList.remove('in-range');
      const f = Math.min((t - .5) / .35, 1);
      ctx.globalAlpha = 1 - f; ctx.fillStyle = LIGHT; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
      if (f >= 1) { done(); onLeft && onLeft(); }
    }
    return;
  }

  // 1. the tear: dark spreads from the button until it covers everything, then the site underneath
  //    has turned dark too and the cover simply dissolves into it
  const open = ease(Math.min(t / .6, 1)), r = open * R;
  if (t >= .6 && onCovered) { document.documentElement.classList.add('in-range'); onCovered(); onCovered = null; }
  const cover = t < .6 ? 1 : Math.max(0, 1 - (t - .6) / .7);
  if (cover > 0) {
    ctx.globalAlpha = cover; ctx.fillStyle = DARK; ctx.beginPath(); ctx.arc(ox, oy, Math.max(r, .1), 0, 7); ctx.fill(); ctx.globalAlpha = 1;
  }
  if (open < 1) {
    ctx.strokeStyle = 'rgba(255,170,80,.25)'; ctx.lineWidth = 14; ctx.beginPath(); ctx.arc(ox, oy, r, 0, 7); ctx.stroke();
    ctx.strokeStyle = '#ffe7c2'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(ox, oy, r, 0, 7); ctx.stroke();
    for (let i = 0; i < 5; i++) { const a = rand(0, 7), v = rand(200, 700); sparks.push({x: ox + Math.cos(a) * r, y: oy + Math.sin(a) * r, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rand(.2, .5)}); }
  }

  // 2. the case drops in
  const B = box;
  if (t > .7 && B.land < 0) {
    B.vy += 5200 * dt; B.y += B.vy * dt;
    if (B.y >= 0) {
      B.y = 0; B.land = now; B.squash = 1; shake = 1;
      try { S.land(); } catch (e) {}
      for (let i = 0; i < 26; i++) {
        const s = Math.random() < .5 ? -1 : 1;
        dust.push({x: B.cx + s * B.w * rand(.3, .55), y: B.fy - rand(0, 10), vx: s * rand(80, 420), vy: rand(-120, -10), r: rand(8, 18), g: rand(30, 70), life: 0, max: rand(.8, 1.6)});
      }
    }
  }
  B.squash = Math.max(0, B.squash - dt * 7);

  // 3. hold to break the lock (it only gives once everything has loaded)
  const landed = B.land >= 0, canHold = landed && now - B.land > .3 && B.open < 0;
  if (canHold) {
    if (B.hold || B.done) B.p = Math.min(1, B.p + dt / HOLD); else B.p = Math.max(0, B.p - dt * 1.6);
    if (B.p >= 1) B.done = true;
    if ((B.hold || B.done) && now > rattleAt) { rattleAt = now + rand(.05, .11) * (1.3 - B.p * .6); try { S.rattle(B.p); } catch (e) {} shake = Math.max(shake, .15 + B.p * .25); }
    if (B.hold && Math.random() < B.p * .9) { const lx = B.cx, ly = B.fy - B.h + B.h * .2; sparks.push({x: lx + rand(-10, 10), y: ly + rand(-4, 8), vx: rand(-260, 260), vy: rand(-380, -60), life: 0, max: rand(.2, .5)}); }
    if (drone) { drone.lp.frequency.setTargetAtTime(160 + B.p * 1800, A.currentTime, .05); drone.g.gain.setTargetAtTime(.09 + B.p * .12, A.currentTime, .05); }
    if (B.done && ready) {                                         // it gives
      B.open = now; B.beams = 1; flash = .9; shake = 1.2;
      const ly = B.fy - B.h + B.h * .2;
      B.lid = {x: B.cx, y: B.fy - B.h, vx: rand(-160, 160), vy: -1300, a: 0, va: rand(-5, 5)};
      B.lock = {x: B.cx, y: ly, vx: rand(-420, 420), vy: -700, a: 0, va: rand(-14, 14)};
      for (let i = 0; i < 60; i++) { const a = -Math.PI / 2 + rand(-1.2, 1.2), v = rand(300, 1300); sparks.push({x: B.cx + rand(-B.w * .4, B.w * .4), y: B.fy - B.h, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rand(.3, .8)}); }
      if (drone) { drone.g.gain.setTargetAtTime(0, A.currentTime, .04); drone.osc.forEach(o => o.stop(A.currentTime + .3)); drone = null; }
      try { S.burst(); } catch (e) {}
      cv.style.pointerEvents = 'none'; cv.style.cursor = '';
      setTimeout(() => onOpened && onOpened(), 60);
    }
  }

  // case leaves once the gun has been taken
  let fall = 0;
  if (B.leave >= 0) { B.leave += dt; fall = Math.pow(B.leave, 2) * 1400; B.beams = Math.max(0, B.beams - dt * 2); if (B.leave > .9) { done(); return; } }
  else if (B.open >= 0) B.beams = Math.max(.45, B.beams - dt * .6);

  shake = Math.max(0, shake - dt * 3);
  const sx = (Math.random() - .5) * shake * shake * 14 + (B.hold ? (Math.random() - .5) * 2 * (1 + B.p * 4) : 0);
  const sy = (Math.random() - .5) * shake * shake * 10;
  ctx.save(); ctx.translate(sx, sy);

  const cy = B.fy + B.y + fall, top = cy - B.h;
  // light pouring out of the open case
  if (B.beams > 0) {
    ctx.globalCompositeOperation = 'lighter';
    const mx = B.cx, my = top - B.d * .5;
    for (let i = 0; i < 9; i++) {
      const a = -Math.PI / 2 + (i - 4) * .17 + Math.sin(now * .7 + i) * .05, len = H * (.55 + (i % 3) * .12), wd = .05 + (i % 2) * .03;
      const g = ctx.createLinearGradient(mx, my, mx + Math.cos(a) * len, my + Math.sin(a) * len);
      g.addColorStop(0, `rgba(255,214,150,${.22 * B.beams})`); g.addColorStop(1, 'rgba(255,180,100,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(mx - B.w * .2, my);
      ctx.lineTo(mx + Math.cos(a - wd) * len, my + Math.sin(a - wd) * len); ctx.lineTo(mx + Math.cos(a + wd) * len, my + Math.sin(a + wd) * len); ctx.lineTo(mx + B.w * .2, my); ctx.fill();
    }
    const gg = ctx.createRadialGradient(mx, my, 0, mx, my, B.w * .7);
    gg.addColorStop(0, `rgba(255,236,200,${.5 * B.beams})`); gg.addColorStop(1, 'rgba(255,170,80,0)');
    ctx.fillStyle = gg; ctx.beginPath(); ctx.arc(mx, my, B.w * .7, 0, 7); ctx.fill();
    if (Math.random() < B.beams) motes.push({x: mx + rand(-B.w * .35, B.w * .35), y: my, vx: rand(-40, 40), vy: rand(-260, -80), life: 0, max: rand(.8, 1.8)});
    ctx.globalCompositeOperation = 'source-over';
  }
  // floor shadow
  if (B.land >= 0 || B.y > -B.w) {
    const k = clamp(1 + B.y / (H * .8), .2, 1);
    ctx.fillStyle = `rgba(0,0,0,${.55 * k})`; ctx.beginPath(); ctx.ellipse(B.cx, B.fy + 4 + fall, B.w * .6 * k, 12 * k, 0, 0, 7); ctx.fill();
  }
  if (t > .7) {
    ctx.save();
    const sq = B.squash * .08; ctx.translate(B.cx, cy); ctx.scale(1 + sq, 1 - sq); ctx.translate(-B.cx, -cy);
    drawCase(B.cx, cy, B.w, B.h, B.d, B.open < 0, B.p);
    if (B.open < 0) {
      const lx = B.cx + (B.hold ? rand(-1, 1) * B.p * 3 : 0), ly = cy - B.h + B.h * .2;
      drawLock(lx, ly, B.p);
      if (canHold) {                    // the hold ring
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,246,232,.14)'; ctx.beginPath(); ctx.arc(lx, ly + 4, 30, 0, 7); ctx.stroke();
        ctx.strokeStyle = '#ffcf87'; ctx.lineCap = 'round'; ctx.beginPath();
        if (B.done && !ready) { const a = now * 7; ctx.arc(lx, ly + 4, 30, a, a + 1.4); }
        else ctx.arc(lx, ly + 4, 30, -Math.PI / 2, -Math.PI / 2 + B.p * Math.PI * 2);
        ctx.stroke(); ctx.lineCap = 'butt';
      }
    }
    ctx.restore();
  }
  // flying lid and lock
  for (const o of [B.lid, B.lock]) {
    if (!o) continue;
    o.vy += 2600 * dt; o.x += o.vx * dt; o.y += o.vy * dt; o.a += o.va * dt;
  }
  if (B.lid && B.lid.y < H + 200) {
    ctx.save(); ctx.translate(B.lid.x, B.lid.y); ctx.rotate(B.lid.a);
    ctx.fillStyle = '#3c3a32'; rr(-B.w / 2, -B.h * .1, B.w, B.h * .22, 5); ctx.fill();
    ctx.fillStyle = '#4b483e'; ctx.fillRect(-B.w / 2 + 4, -B.h * .1, B.w - 8, 4);
    ctx.restore();
  }
  if (B.lock && B.lock.y < H + 100) drawLock(B.lock.x, B.lock.y, 0, B.lock.a);

  // dust, sparks, rising motes
  for (let i = dust.length - 1; i >= 0; i--) {
    const p = dust[i]; p.life += dt; if (p.life > p.max) { dust.splice(i, 1); continue; }
    const dr = Math.exp(-3 * dt); p.vx *= dr; p.vy = p.vy * dr - 20 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.g * dt;
    ctx.globalAlpha = .35 * (1 - p.life / p.max); ctx.drawImage(puff, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
  for (let i = sparks.length - 1; i >= 0; i--) {
    const p = sparks[i]; p.life += dt; if (p.life > p.max) { sparks.splice(i, 1); continue; }
    p.vy += 1500 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    const k = 1 - p.life / p.max;
    ctx.strokeStyle = k > .6 ? '#fff4dc' : k > .3 ? '#ffb347' : '#e0602a'; ctx.globalAlpha = k; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * .018, p.y - p.vy * .018); ctx.stroke();
  }
  ctx.fillStyle = '#ffd98a';
  for (let i = motes.length - 1; i >= 0; i--) {
    const p = motes[i]; p.life += dt; if (p.life > p.max) { motes.splice(i, 1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt; ctx.globalAlpha = 1 - p.life / p.max; ctx.fillRect(p.x, p.y, 2, 2);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.restore();

  // instructions
  if (canHold) {
    const a = Math.min(1, (now - B.land - .3) * 4);
    ctx.globalAlpha = a;
    pill(B.cx, B.fy + 50, '1', B.done && !ready ? 'Almost there…' : B.p > 0 ? 'Keep holding' : 'Press and hold the case to break the lock');
    ctx.globalAlpha = 1;
  }
  if (flash > 0) { ctx.fillStyle = `rgba(255,236,200,${flash * .55})`; ctx.fillRect(0, 0, W, H); flash = Math.max(0, flash - dt * 2.6); }
}

// ------------------------------------------------------------ leave
export function leave(){
  done(); canvas();
  mode = 'leave'; t0 = last = performance.now() / 1000;
  try { if (A) S.whoosh(); } catch (e) {}
  raf = requestAnimationFrame(frame);
  return new Promise(r => onLeft = r);
}
