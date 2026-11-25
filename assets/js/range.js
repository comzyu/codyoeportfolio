// The range: a secret 9 mm that spawns on the right of the landing page and shoots the hero text apart.
// Desktop only. Loaded on demand (three.js + a 1 MB model), so it costs nothing until it is opened.
// Gun parts are animated by hand (the model has no clips). Letters shatter into shards that fall
// with gravity, bounce and settle; nearby letters get knocked on springs. Sound is synthesised.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

const MAG = 15;
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const easeOut = t => 1 - Math.pow(1 - t, 3);
const easeIn = t => t * t * t;
const easeInOut = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const lin = t => t;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

let built = false, active = false, busy = true, raf = 0, now = 0, last = 0;
let root, hud, ammoEl, pipsEl, hintEl, cv3, cv2, ctx, pileCv, pctx, dpr = 1, W = 0, H = 0;
let renderer, scene, camera, halfH = 1, kpx = 1; // kpx: world units per CSS pixel at z = 0
let rig, aim, kick, model, inner, slideG, hammerP, triggerP, stopG, magG, magMesh, muzzle, port, aimTip, flashLight;
let travel = .3, rear = 1, gunLen = 2, magLen = 1, casingGeo, casingMat;
const v3 = new THREE.Vector3(), v3b = new THREE.Vector3();

// Gun state, read every frame by applyParts()
const G = {slide: 0, hammer: 1, trig: 0, mag: 0, locked: false, tilt: 0, enter: 1};
const rec = {r: 0, vr: 0, x: 0, vx: 0};
let ammo = MAG, nextShot = 0, shake = 0, aimZ = 0;
const mouse = {x: 0, y: 0, in: false};
let spread = 0;

// ---------------------------------------------------------------- tweens
const tweens = [];
const tween = (dur, fn, ease = easeOut, delay = 0) =>
  new Promise(res => tweens.push({t0: now + delay, dur, fn, ease, res}));
const wait = s => tween(s, () => {}, lin);
function runTweens(){
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i], e = tw.dur ? (now - tw.t0) / tw.dur : (now >= tw.t0 ? 1 : -1);
    if (e < 0) continue;
    tw.fn(tw.ease(Math.min(e, 1)));
    if (e >= 1) { tweens.splice(i, 1); tw.res(); }
  }
}

// ---------------------------------------------------------------- sound (all synthesised)
const S = {
  ac: null, out: null, verb: null, noise: null,
  init(ac){
    if (this.ac) return;
    const A = this.ac = ac;
    const comp = A.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 6; comp.connect(A.destination);
    this.out = A.createGain(); this.out.gain.value = .55; this.out.connect(comp);
    // short room reverb from a decaying noise impulse
    const len = A.sampleRate * 1.3, ir = A.createBuffer(2, len, A.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2); }
    const conv = A.createConvolver(); conv.buffer = ir;
    this.verb = A.createGain(); this.verb.gain.value = .32; this.verb.connect(conv); conv.connect(this.out);
    const nb = A.createBuffer(1, A.sampleRate, A.sampleRate), nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noise = nb;
  },
  env(g, t, peak, a, d){
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(.0001, t + a + d);
  },
  n({t = 0, type = 'bandpass', f = 1000, f2, q = 1, gain = .5, a = .001, d = .1, wet = 0}){
    if (!this.ac) return;
    const A = this.ac, T = A.currentTime + t, src = A.createBufferSource(), fl = A.createBiquadFilter(), g = A.createGain();
    src.buffer = this.noise; src.loop = true;
    fl.type = type; fl.frequency.setValueAtTime(f, T); fl.Q.value = q;
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, T + a + d);
    this.env(g, T, gain, a, d);
    src.connect(fl); fl.connect(g); g.connect(this.out);
    if (wet) { const w = A.createGain(); w.gain.value = wet; g.connect(w); w.connect(this.verb); }
    src.start(T, Math.random() * .5); src.stop(T + a + d + .05);
  },
  o({t = 0, type = 'sine', f = 200, f2, gain = .5, a = .002, d = .1, wet = 0}){
    if (!this.ac) return;
    const A = this.ac, T = A.currentTime + t, os = A.createOscillator(), g = A.createGain();
    os.type = type; os.frequency.setValueAtTime(f, T);
    if (f2) os.frequency.exponentialRampToValueAtTime(f2, T + a + d);
    this.env(g, T, gain, a, d);
    os.connect(g); g.connect(this.out);
    if (wet) { const w = A.createGain(); w.gain.value = wet; g.connect(w); w.connect(this.verb); }
    os.start(T); os.stop(T + a + d + .05);
  },
  click(t = 0, f = 3000, gain = .35){
    this.n({t, type: 'highpass', f: 2500, gain: gain * .8, d: .012});
    this.n({t, type: 'bandpass', f, q: 22, gain: gain * 1.6, d: .05});
    this.n({t, type: 'bandpass', f: f * 1.53, q: 18, gain: gain * .9, d: .035});
  },
  shot(){
    this.n({type: 'highpass', f: 5000, gain: .5, d: .03});                         // supersonic crack
    this.n({type: 'bandpass', f: 1800, q: .7, gain: 1.1, d: .11, wet: .7});        // blast
    this.n({type: 'lowpass', f: 4200, f2: 260, q: .8, gain: .9, d: .38, wet: 1});  // body and room tail
    this.o({f: 140, f2: 38, gain: 1, d: .2});                                       // chest thump
    this.click(.028, 2600, .22);                                                    // slide cycling
    this.click(.075, 2100, .2);
  },
  rackBack(){ this.click(0, 2400, .3); this.n({type: 'bandpass', f: 1500, q: 2, gain: .12, a: .01, d: .09}); this.click(.1, 3300, .38); },
  rackFwd(){ this.click(0, 2100, .5); this.click(.014, 4200, .3); this.o({f: 320, f2: 140, gain: .25, d: .06}); },
  dry(){ this.click(0, 3900, .28); },
  magOut(){ this.click(0, 1700, .3); this.n({t: .02, type: 'bandpass', f: 1100, q: 3, gain: .12, a: .01, d: .1}); },
  magIn(){ this.n({type: 'lowpass', f: 1400, gain: .5, d: .05}); this.o({f: 190, f2: 90, gain: .5, d: .07}); this.click(.018, 2500, .35); },
  magHit(){ this.n({type: 'lowpass', f: 900, gain: .45, d: .09}); this.click(0, 900, .2); },
  ping(t, g){ const f = rand(4800, 7200); this.o({t, f, gain: g, d: .22}); this.o({t, f: f * 2.76, gain: g * .35, d: .09}); },
  casing(t = 0){ this.ping(t, .1); this.ping(t + rand(.09, .14), .05); this.ping(t + rand(.2, .26), .025); },
  shatter(big){
    this.n({type: 'bandpass', f: big ? 900 : 1600, q: .8, gain: big ? .7 : .45, d: big ? .22 : .12, wet: .4});
    for (let i = 0; i < (big ? 9 : 4); i++) this.n({t: rand(0, big ? .28 : .14), type: 'highpass', f: rand(3000, 7000), gain: rand(.05, .14), d: .012});
  },
  paper(){ this.n({type: 'lowpass', f: 1300, gain: .35, d: .06}); this.n({type: 'highpass', f: 4500, gain: .12, d: .02}); }
};

// ---------------------------------------------------------------- letters
let chars = [], saved = [];
function splitText(){
  chars = []; saved = [];
  for (const el of document.querySelectorAll('#hero .hello, #hero .statement')) {
    saved.push([el, el.innerHTML]);
    const script = el.classList.contains('hello'), text = el.textContent;
    el.textContent = '';
    for (const part of text.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) { el.append(' '); continue; }
      const w = document.createElement('span'); w.className = 'rg-w';
      for (const ch of part) {
        const s = document.createElement('span'); s.className = 'rg-c'; s.textContent = ch; w.append(s);
        chars.push({el: s, ch, script, alive: true, ox: 0, oy: 0, or: 0, vx: 0, vy: 0, vr: 0, moving: false});
      }
      el.append(w);
    }
  }
  measure();
}
function measure(){
  const probe = document.createElement('canvas').getContext('2d');
  for (const c of chars) {
    c.el.style.transform = ''; c.ox = c.oy = c.or = c.vx = c.vy = c.vr = 0; c.moving = false;
    const r = c.el.getBoundingClientRect(), cs = getComputedStyle(c.el);
    c.x = r.left; c.y = r.top; c.w = r.width; c.h = r.height;
    c.fs = parseFloat(cs.fontSize); c.color = cs.color;
    c.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    probe.font = c.font;
    const m = probe.measureText(c.ch), asc = m.fontBoundingBoxAscent ?? c.fs * .8, desc = m.fontBoundingBoxDescent ?? c.fs * .2;
    c.base = (c.h - (asc + desc)) / 2 + asc; // baseline offset inside the inline-block
  }
}
function restoreText(){
  const dead = chars.filter(c => !c.alive);
  dead.forEach((c, i) => {
    c.el.style.transition = 'none'; c.el.style.opacity = '0'; c.el.style.transform = 'translateY(14px)'; c.el.style.visibility = 'visible';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      c.el.style.transition = `opacity .5s ${i * 12}ms, transform .6s cubic-bezier(.22,1,.36,1) ${i * 12}ms`;
      c.el.style.opacity = '1'; c.el.style.transform = '';
    }));
  });
  chars.forEach(c => { if (c.alive) c.el.style.transform = ''; });
  setTimeout(() => { if (!active) for (const [el, html] of saved) el.innerHTML = html; }, 700 + dead.length * 12);
}

// ---------------------------------------------------------------- 2D effects
let shards = [], puffs = [], bullets = [], flashes = [];
function shatter(c, px, py, dx, dy){
  c.alive = false; c.el.style.visibility = 'hidden';
  const pad = Math.ceil(c.fs * (c.script ? .7 : .3));
  const cw = Math.ceil(c.w + pad * 2), ch = Math.ceil(c.h + pad * 2), s = dpr;
  const g = document.createElement('canvas'); g.width = Math.ceil(cw * s); g.height = Math.ceil(ch * s);
  const x = g.getContext('2d', {willReadFrequently: true});
  x.scale(s, s); x.font = c.font; x.fillStyle = c.color; x.textBaseline = 'alphabetic';
  x.fillText(c.ch, pad, pad + c.base);
  const data = x.getImageData(0, 0, g.width, g.height).data, GW = g.width;
  const ox = c.x + c.ox - pad, oy = c.y + c.oy - pad;
  const size = clamp(c.fs / 7, 3, 16);
  const add = (x0, y0, w, h) => {
    let hit = 0, n = 0;
    for (let yy = Math.floor(y0 * s); yy < (y0 + h) * s; yy += 2) for (let xx = Math.floor(x0 * s); xx < (x0 + w) * s; xx += 2) {
      n++; if (data[(yy * GW + xx) * 4 + 3] > 50) hit++;
    }
    if (!n || hit / n < .05) return;
    const cx = ox + x0 + w / 2, cy = oy + y0 + h / 2;
    let nx = cx - px, ny = cy - py; const d = Math.hypot(nx, ny) || 1; nx /= d; ny /= d;
    const reach = c.fs * 1.2, f = clamp(1 - d / reach, .15, 1);
    const sp = (c.script ? 900 : 520) * f * rand(.6, 1.2);
    shards.push({img: g, sx: x0 * s, sy: y0 * s, sw: w * s, sh: h * s, w, h, x: cx, y: cy,
      vx: nx * sp + dx * 380 * f + rand(-60, 60), vy: ny * sp + dy * 380 * f - rand(120, 420) * f,
      a: 0, va: rand(-14, 14) * f, rest: 0, age: 0});
  };
  const cut = (x0, y0, w, h, depth) => {
    if ((w <= size * 1.5 && h <= size * 1.5) || depth > 9) return add(x0, y0, w, h);
    if (w > h) { const k = w * rand(.3, .7); cut(x0, y0, k, h, depth + 1); cut(x0 + k, y0, w - k, h, depth + 1); }
    else { const k = h * rand(.3, .7); cut(x0, y0, w, k, depth + 1); cut(x0, y0 + k, w, h - k, depth + 1); }
  };
  cut(0, 0, cw, ch, 0);
  // ink dust
  for (let i = 0; i < (c.script ? 26 : 10); i++) {
    const a = Math.atan2(-dy, -dx) + rand(-1.3, 1.3), sp = rand(80, 520);
    puffs.push({x: px, y: py, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: rand(1, c.script ? 3.2 : 2), grow: 0, life: 0, max: rand(.4, .9), col: c.color, drag: 3, g: 500});
  }
  if (shards.length > 2600) shards.splice(0, shards.length - 2600);
}
function knock(px, py, big){
  const R = big ? 340 : 200;
  for (const c of chars) {
    if (!c.alive) continue;
    let nx = c.x + c.w / 2 - px, ny = c.y + c.h / 2 - py; const d = Math.hypot(nx, ny);
    if (d > R || d < 1) continue;
    nx /= d; ny /= d;
    const f = Math.pow(1 - d / R, 2) * (big ? 900 : 650);
    c.vx += nx * f; c.vy += ny * f - 140 * (1 - d / R); c.vr += rand(-1, 1) * f * .08; c.moving = true;
  }
}
function hole(px, py, dx, dy){
  const g = pctx; g.save(); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const ink = getComputedStyle(document.body).color;
  g.strokeStyle = ink; g.globalAlpha = .55; g.lineWidth = .8;
  for (let i = 0, n = 6 + (Math.random() * 4 | 0); i < n; i++) {
    let a = rand(0, Math.PI * 2), x = px, y = py; g.beginPath(); g.moveTo(x, y);
    for (let k = 0, L = rand(10, 34); k < 4; k++) { a += rand(-.5, .5); x += Math.cos(a) * L / 4; y += Math.sin(a) * L / 4; g.lineTo(x, y); }
    g.stroke();
  }
  g.globalAlpha = .18; g.fillStyle = ink; g.beginPath(); g.arc(px, py, 7, 0, 7); g.fill();
  g.globalAlpha = .95; g.beginPath(); g.arc(px, py, 3.2, 0, 7); g.fill();
  g.restore();
  for (let i = 0; i < 12; i++) {
    const a = Math.atan2(-dy, -dx) + rand(-1.2, 1.2), sp = rand(60, 380);
    puffs.push({x: px, y: py, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: rand(.8, 2.2), grow: 0, life: 0, max: rand(.3, .7), col: '#cfc8bb', drag: 3, g: 600});
  }
  puffs.push({x: px, y: py, vx: 0, vy: -10, r: 6, grow: 40, life: 0, max: .6, col: 'rgba(160,150,140,.35)', drag: 2, g: 0, soft: true});
}
function impact(b){
  const {x1: px, y1: py, dx, dy} = b;
  let best = null, bd = 1e9;
  for (const c of chars) {
    if (!c.alive) continue;
    const m = c.script ? 2 : 5, x = c.x + c.ox, y = c.y + c.oy;
    if (px < x - m || px > x + c.w + m || py < y - m || py > y + c.h + m) continue;
    const d = Math.hypot(x + c.w / 2 - px, y + c.h / 2 - py);
    if (d < bd) { bd = d; best = c; }
  }
  if (best) {
    shatter(best, px, py, dx, dy);
    if (!best.script) for (const c of chars) {           // small text: the round takes a neighbour or two
      if (!c.alive || c.script) continue;
      if (Math.abs(c.x + c.w / 2 - px) < 9 && Math.abs(c.y + c.h / 2 - py) < c.h * .5) shatter(c, px, py, dx, dy);
    }
    knock(px, py, best.script); S.shatter(best.script);
    shake = Math.max(shake, best.script ? .9 : .5);
  } else { hole(px, py, dx, dy); knock(px, py, false); S.paper(); }
}
function stepLetters(dt){
  for (const c of chars) {
    if (!c.moving) continue;
    const k = 170, d = 13;
    c.vx += (-k * c.ox - d * c.vx) * dt; c.vy += (-k * c.oy - d * c.vy) * dt; c.vr += (-k * c.or - d * c.vr) * dt;
    c.ox += c.vx * dt; c.oy += c.vy * dt; c.or += c.vr * dt;
    if (Math.abs(c.ox) + Math.abs(c.oy) + Math.abs(c.or) < .05 && Math.abs(c.vx) + Math.abs(c.vy) + Math.abs(c.vr) < .5) {
      c.ox = c.oy = c.or = c.vx = c.vy = c.vr = 0; c.moving = false; c.el.style.transform = '';
    } else c.el.style.transform = `translate(${c.ox.toFixed(2)}px,${c.oy.toFixed(2)}px) rotate(${c.or.toFixed(2)}deg)`;
  }
}
function stepShards(dt){
  const floor = H - 2, g = 2600;
  for (let i = shards.length - 1; i >= 0; i--) {
    const p = shards[i], r = (p.w + p.h) / 4;
    p.age += dt;
    p.vy += g * dt; const drag = Math.exp(-.35 * dt); p.vx *= drag; p.vy *= drag;
    p.x += p.vx * dt; p.y += p.vy * dt; p.a += p.va * dt;
    if (p.x < r) { p.x = r; p.vx = Math.abs(p.vx) * .4; }
    if (p.x > W - r) { p.x = W - r; p.vx = -Math.abs(p.vx) * .4; }
    if (p.y > floor - r) {
      p.y = floor - r;
      if (p.vy > 90) { p.vy *= -.32; p.vx *= .72; p.va *= .55; }
      else { p.vy = 0; p.vx *= Math.exp(-9 * dt); p.va *= Math.exp(-10 * dt); p.rest += dt; }
      if (p.rest > .25) { drawShard(pctx, p); shards.splice(i, 1); }   // bake resting debris into the pile
    }
  }
}
function drawShard(g, p){
  const c = Math.cos(p.a) * dpr, s = Math.sin(p.a) * dpr;
  g.setTransform(c, s, -s, c, p.x * dpr, p.y * dpr);
  g.drawImage(p.img, p.sx, p.sy, p.sw, p.sh, -p.w / 2, -p.h / 2, p.w, p.h);
}
function stepPuffs(dt){
  for (let i = puffs.length - 1; i >= 0; i--) {
    const p = puffs[i]; p.life += dt;
    if (p.life > p.max) { puffs.splice(i, 1); continue; }
    const dr = Math.exp(-p.drag * dt); p.vx *= dr; p.vy *= dr; p.vy += p.g * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.grow * dt;
  }
}
function stepBullets(dt){
  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i]; b.t += dt * b.speed;
    if (b.t >= b.len) { bullets.splice(i, 1); impact(b); }
  }
}
function draw2D(){
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv2.width, cv2.height);
  for (const p of shards) drawShard(ctx, p);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const p of puffs) {
    const a = 1 - p.life / p.max;
    if (p.soft) { ctx.globalAlpha = a; const gr = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r); gr.addColorStop(0, p.col); gr.addColorStop(1, 'rgba(160,150,140,0)'); ctx.fillStyle = gr; }
    else { ctx.globalAlpha = a; ctx.fillStyle = p.col; }
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  for (const b of bullets) {   // the round in flight, with a short hot streak behind it
    const t = Math.min(b.t, b.len), hx = b.x0 + b.dx * t, hy = b.y0 + b.dy * t, tail = Math.min(t, 160);
    const gr = ctx.createLinearGradient(hx - b.dx * tail, hy - b.dy * tail, hx, hy);
    gr.addColorStop(0, 'rgba(255,200,120,0)'); gr.addColorStop(1, 'rgba(255,236,190,.95)');
    ctx.strokeStyle = gr; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(hx - b.dx * tail, hy - b.dy * tail); ctx.lineTo(hx, hy); ctx.stroke();
    ctx.fillStyle = '#b08a3e'; ctx.beginPath(); ctx.arc(hx, hy, 1.8, 0, 7); ctx.fill();
  }
  for (let i = flashes.length - 1; i >= 0; i--) {
    const f = flashes[i], e = (now - f.t) / .06;
    if (e >= 1) { flashes.splice(i, 1); continue; }
    ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.ang); ctx.globalAlpha = 1 - e * e;
    const s = f.s * (1 + e * .4);
    const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, 30 * s);
    gr.addColorStop(0, 'rgba(255,255,235,1)'); gr.addColorStop(.25, 'rgba(255,214,110,.95)'); gr.addColorStop(1, 'rgba(255,120,30,0)');
    ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(0, 0, 30 * s, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,190,80,.9)';
    for (const [ang, len, wid] of f.spikes) {
      ctx.save(); ctx.rotate(ang); ctx.beginPath();
      ctx.moveTo(0, -wid * s); ctx.lineTo(len * s, 0); ctx.lineTo(0, wid * s); ctx.closePath(); ctx.fill(); ctx.restore();
    }
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  if (mouse.in) {   // crosshair
    const r = 9 + spread * 10, gap = 4 + spread * 6;
    ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(mouse.x, mouse.y, r, 0, 7); ctx.stroke();
    ctx.beginPath();
    for (const [ax, ay] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(mouse.x + ax * gap, mouse.y + ay * gap); ctx.lineTo(mouse.x + ax * (r + 6), mouse.y + ay * (r + 6)); }
    ctx.stroke();
    ctx.fillStyle = '#d8402c'; ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 1.6, 0, 7); ctx.fill();
  }
}

// ---------------------------------------------------------------- 3D: casings and dropped mags
const bodies = [];
function ejectCasing(){
  const m = new THREE.Mesh(casingGeo, casingMat);
  port.getWorldPosition(m.position);
  m.scale.setScalar(rig.scale.x);
  m.quaternion.setFromEuler(new THREE.Euler(rand(0, 3), rand(0, 3), rand(0, 3)));
  scene.add(m);
  bodies.push({m, v: new THREE.Vector3(rand(260, 460), rand(520, 760), rand(60, 260)).multiplyScalar(kpx),
    w: new THREE.Vector3(rand(-30, 30), rand(-30, 30), rand(-30, 30)), bounces: 0, kind: 'casing', r: .1 * rig.scale.x});
}
function stepBodies(dt){
  const g = 2600 * kpx;
  for (let i = bodies.length - 1; i >= 0; i--) {
    const b = bodies[i];
    b.v.y -= g * dt; b.m.position.addScaledVector(b.v, dt);
    b.m.rotation.x += b.w.x * dt; b.m.rotation.y += b.w.y * dt; b.m.rotation.z += b.w.z * dt;
    const floor = -halfH + b.r;
    if (b.bounces < 2 && b.m.position.y < floor && b.v.y < 0) {
      b.m.position.y = floor; b.v.y *= -.38; b.v.x *= .6; b.w.multiplyScalar(.6); b.bounces++;
      if (b.kind === 'casing') S.casing(); else S.magHit();
    }
    if (b.m.position.y < -halfH - 3) { scene.remove(b.m); bodies.splice(i, 1); }
  }
}

// ---------------------------------------------------------------- build
function screenToWorld(x, y, out){
  const halfW = halfH * camera.aspect;
  return out.set((x / W * 2 - 1) * halfW, (1 - y / H * 2) * halfH, 0);
}
function project(obj, out){
  obj.getWorldPosition(v3).project(camera);
  out.x = (v3.x + 1) / 2 * W; out.y = (1 - v3.y) / 2 * H; return out;
}
function layout(){
  W = innerWidth; H = innerHeight; dpr = Math.min(devicePixelRatio || 1, 2);
  for (const c of [cv2, pileCv]) { c.width = W * dpr; c.height = H * dpr; c.style.width = W + 'px'; c.style.height = H + 'px'; }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5)); renderer.setSize(W, H, false);
  camera.aspect = W / H; camera.updateProjectionMatrix();
  halfH = camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)); kpx = halfH * 2 / H;
  const len = clamp(W * .23, 280, 520) * kpx;                 // gun length on screen, in world units
  rig.scale.setScalar(len / gunLen);
  rig.userData.home = screenToWorld(W * .82, H * .6, new THREE.Vector3());
  if (chars.length) measure();
}

async function build(){
  root = document.createElement('div'); root.className = 'range'; root.hidden = true;
  root.innerHTML = `
    <canvas class="rg-pile"></canvas><canvas class="rg-3d"></canvas><canvas class="rg-2d"></canvas>
    <div class="rg-hud">
      <button class="rg-close" type="button">Put away <kbd>Esc</kbd></button>
      <p class="rg-hint">Loading the range…</p>
      <div class="rg-ammo"><b>15</b><span>/ ${MAG}</span><i class="rg-pips"></i></div>
      <p class="rg-credit">9 mm model by Slava Zemlyanik</p>
    </div>`;
  document.body.append(root);
  [pileCv, cv3, cv2] = root.querySelectorAll('canvas');
  ctx = cv2.getContext('2d'); pctx = pileCv.getContext('2d');
  hud = root.querySelector('.rg-hud'); ammoEl = root.querySelector('.rg-ammo b'); pipsEl = root.querySelector('.rg-pips'); hintEl = root.querySelector('.rg-hint');
  pipsEl.innerHTML = '<i></i>'.repeat(MAG);
  root.querySelector('.rg-close').addEventListener('click', e => { e.stopPropagation(); close(); });
  root.addEventListener('pointerdown', e => { if (e.button === 0 && !e.target.closest('button')) { mouse.x = e.clientX; mouse.y = e.clientY; fire(); } });
  root.addEventListener('pointermove', e => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.in = true; });
  root.addEventListener('pointerleave', () => { mouse.in = false; });
  root.addEventListener('contextmenu', e => e.preventDefault());
  root.hidden = false; root.classList.add('loading');

  renderer = new THREE.WebGLRenderer({canvas: cv3, antialias: true, alpha: true, powerPreference: 'high-performance'});
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), .04).texture; pm.dispose();
  camera = new THREE.PerspectiveCamera(30, 1, .1, 100); camera.position.set(0, 0, 10);
  const key = new THREE.DirectionalLight(0xfff0dc, 1.8); key.position.set(-4, 6, 7); scene.add(key);
  const fill = new THREE.DirectionalLight(0xdfe6ff, .5); fill.position.set(5, -2, 4); scene.add(fill);
  flashLight = new THREE.PointLight(0xffa040, 0, 0, 2); scene.add(flashLight);

  const gltf = await new GLTFLoader().loadAsync(new URL('../models/9mm.glb', import.meta.url).href);
  const src = gltf.scene; src.updateMatrixWorld(true);
  const meshes = []; src.traverse(o => o.isMesh && meshes.push(o));
  const pick = p => meshes.find(m => m.name.startsWith(p));
  const frameNode = src.getObjectByName('Frame_low') || pick('Frame').parent.parent;
  const clipMesh = pick('Clip'), clipNode = clipMesh.parent.parent && clipMesh.parent.parent.name.startsWith('Clip') ? clipMesh.parent.parent : clipMesh.parent;
  const inv = frameNode.matrixWorld.clone().invert(), invClip = clipNode.matrixWorld.clone().invert();
  const bake = (m, iv) => { const geo = m.geometry.clone(); geo.applyMatrix4(iv.clone().multiply(m.matrixWorld)); geo.computeBoundingBox(); const out = new THREE.Mesh(geo, m.material); return out; };
  const P = {frame: bake(pick('Frame'), inv), slide: bake(pick('Slide_low'), inv), ejector: bake(pick('Ejector'), inv),
    hammer: bake(pick('Hammer'), inv), trigger: bake(pick('Trigger'), inv), stop: bake(pick('Slide_Stop') || pick('Slide Stop'), inv), clip: bake(clipMesh, invClip)};
  for (const m of Object.values(P)) { m.material.envMapIntensity = 1.1; }
  const bb = m => m.geometry.boundingBox, ctr = m => bb(m).getCenter(new THREE.Vector3());
  const fb = bb(P.frame), sb = bb(P.slide);
  rear = ctr(P.hammer).z > ctr(P.frame).z ? 1 : -1;
  gunLen = fb.max.z - fb.min.z; travel = (sb.max.z - sb.min.z) * .24;
  const cx = (fb.min.x + fb.max.x) / 2, barrelY = sb.min.y + (sb.max.y - sb.min.y) * .42;
  const pivot = new THREE.Vector3(cx, barrelY, ctr(P.trigger).z);

  rig = new THREE.Group(); aim = new THREE.Group(); kick = new THREE.Group(); model = new THREE.Group(); inner = new THREE.Group();
  rig.add(aim); aim.add(kick); kick.add(model); model.add(inner);
  model.rotation.y = rear > 0 ? Math.PI / 2 : -Math.PI / 2;      // muzzle points left (-x)
  inner.position.copy(pivot).negate();
  inner.add(P.frame, P.ejector, P.stop);
  slideG = new THREE.Group(); slideG.add(P.slide); inner.add(slideG);
  stopG = P.stop;
  const pivotOf = (m, py, pz) => { const g = new THREE.Group(); g.position.set(cx, py, pz); m.position.set(-cx, -py, -pz); g.add(m); inner.add(g); return g; };
  const hb = bb(P.hammer), tb = bb(P.trigger);
  hammerP = pivotOf(P.hammer, hb.min.y, (hb.min.z + hb.max.z) / 2);
  triggerP = pivotOf(P.trigger, tb.max.y, (tb.min.z + tb.max.z) / 2);

  // Magazine: seat its base flush with the bottom of the grip, raked with the grip
  const cb = bb(P.clip); magLen = cb.max.y - cb.min.y;
  const pos = P.frame.geometry.attributes.position; let gz = 0, gn = 0, tz = 0, tn = 0;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i), z = pos.getZ(i);
    if (y < fb.min.y + .08) { gz += z; gn++; }
    else if (y > fb.min.y + .5 && y < fb.min.y + .62 && Math.abs(z - (gn ? gz / gn : z)) < .5) { tz += z; tn++; }
  }
  const baseZ = gn ? gz / gn : pivot.z, topZ = tn ? tz / tn : baseZ;
  const rake = Math.atan2(topZ - baseZ, .56);
  magG = new THREE.Group(); magG.position.set(cx, fb.min.y + .015, baseZ); magG.rotation.x = rake;
  magMesh = P.clip; magMesh.position.set(-(cb.min.x + cb.max.x) / 2, -cb.min.y, -(cb.min.z + cb.max.z) / 2);
  const magInner = new THREE.Group(); magInner.add(magMesh); magG.add(magInner); magG.userData.inner = magInner;
  inner.add(magG);

  muzzle = new THREE.Object3D(); muzzle.position.set(cx, barrelY, rear > 0 ? sb.min.z : sb.max.z); inner.add(muzzle);
  const eb = bb(P.ejector);
  port = new THREE.Object3D(); port.position.set(cx, sb.max.y, (eb.min.z + eb.max.z) / 2); slideG.add(port);
  scene.add(rig);
  rig.updateMatrixWorld(true);
  aimTip = new THREE.Object3D(); aimTip.position.copy(aim.worldToLocal(muzzle.getWorldPosition(new THREE.Vector3()))); aim.add(aimTip);

  casingGeo = new THREE.CylinderGeometry(.048, .048, .19, 14);
  casingMat = new THREE.MeshStandardMaterial({color: 0xc9a14e, metalness: 1, roughness: .28});
  rig.rotation.set(.1, -.32, 0);
  layout();
  addEventListener('resize', () => { if (active) layout(); });
  addEventListener('keydown', e => {
    if (!active) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'r' || e.key === 'R') reload();
  });
  built = true;
}

// ---------------------------------------------------------------- gun actions
function applyParts(){
  slideG.position.z = rear * G.slide;
  hammerP.rotation.x = rear * .7 * G.hammer;
  triggerP.rotation.x = -rear * .32 * G.trig;
  stopG.position.y = G.locked ? .03 : 0;
  magG.userData.inner.position.y = -G.mag;
}
function updateHud(){
  ammoEl.textContent = ammo;
  [...pipsEl.children].forEach((p, i) => p.classList.toggle('on', i < ammo));
  root.classList.toggle('empty', ammo === 0);
}
function fire(){
  if (!active || busy || now < nextShot) return;
  if (ammo <= 0) { S.dry(); G.trig = 1; tween(.12, e => G.trig = 1 - e, easeOut, .05); hint('Out. Reloading…'); reload(); return; }
  ammo--; nextShot = now + .13; updateHud();
  const lastRound = ammo === 0;
  G.trig = 1; G.hammer = 0;
  tween(.034, e => G.slide = travel * e, lin).then(() => {
    G.hammer = 1;
    if (lastRound) { G.locked = true; hint('Empty. Press R or click to reload'); }
    else tween(.07, e => G.slide = travel * (1 - e), easeIn);
  });
  tween(.14, e => G.trig = 1 - e, easeOut, .06);
  rec.vr -= 15 + rand(0, 3); rec.vx += 5.5;
  shake = Math.max(shake, .7); spread = 1;
  S.shot();
  setTimeout(() => { if (active) ejectCasing(); }, 25);
  // round: leaves the muzzle, flies to the crosshair
  rig.updateMatrixWorld(true);
  const m = project(muzzle, {x: 0, y: 0});
  const dx = mouse.x - m.x, dy = mouse.y - m.y, len = Math.hypot(dx, dy) || 1;
  bullets.push({x0: m.x, y0: m.y, x1: mouse.x, y1: mouse.y, dx: dx / len, dy: dy / len, len, t: 0, speed: 5200});
  const ang = Math.atan2(dy, dx);
  flashes.push({x: m.x, y: m.y, ang, t: now, s: rand(.85, 1.15),
    spikes: [[0, rand(60, 90), 9], [rand(-.25, -.12), rand(30, 48), 5], [rand(.12, .25), rand(30, 48), 5], [-1.1, rand(16, 26), 5], [1.1, rand(16, 26), 5]]});
  muzzle.getWorldPosition(flashLight.position); flashLight.position.z += .4; flashLight.intensity = 30;
  for (let i = 0; i < 5; i++) puffs.push({x: m.x + Math.cos(ang) * rand(6, 30), y: m.y + Math.sin(ang) * rand(6, 30), vx: Math.cos(ang) * rand(30, 90), vy: rand(-60, -20), r: rand(6, 12), grow: rand(30, 60), life: 0, max: rand(.8, 1.4), col: 'rgba(150,145,140,.22)', drag: 1.5, g: -30, soft: true});
}
async function reload(){
  if (!active || busy || (ammo === MAG && !G.locked)) return;
  busy = true; hint('Reloading…');
  await tween(.22, e => G.tilt = e, easeInOut);
  S.magOut();
  await tween(.12, e => G.mag = e * magLen * .55, easeIn);
  // the empty mag drops free and falls out of frame
  const drop = magMesh.clone(); magMesh.getWorldPosition(drop.position);
  magMesh.getWorldQuaternion(drop.quaternion); magMesh.getWorldScale(drop.scale);
  scene.add(drop); magMesh.visible = false;
  bodies.push({m: drop, v: new THREE.Vector3(rand(-40, 60), -220, 0).multiplyScalar(kpx), w: new THREE.Vector3(rand(-2, 2), rand(-2, 2), rand(-4, 4)), bounces: 0, kind: 'mag', r: .3 * rig.scale.x});
  G.mag = magLen * 1.25;
  await wait(.28);
  magMesh.visible = true;
  await tween(.2, e => G.mag = magLen * 1.25 * (1 - e), easeOut);
  S.magIn(); rec.vr -= 3; rec.vx -= 1;
  ammo = MAG; updateHud();
  await wait(.12);
  if (G.locked) {
    S.rackFwd(); G.locked = false;
    await tween(.06, e => G.slide = travel * (1 - e), easeIn);
  }
  await tween(.26, e => G.tilt = 1 - e, easeInOut);
  hint(''); busy = false;
}
async function rack(){
  S.rackBack();
  await tween(.13, e => { G.slide = travel * e; G.hammer = Math.max(G.hammer, e); }, easeInOut);
  await wait(.07);
  S.rackFwd();
  await tween(.055, e => G.slide = travel * (1 - e), easeIn);
}
let hintTimer;
function hint(t){ hintEl.textContent = t || 'Click to shoot · R to reload · Esc to put away'; }

// ---------------------------------------------------------------- loop
function frame(ms){
  raf = requestAnimationFrame(frame);
  now = ms / 1000; const dt = Math.min(now - last || 0, 1 / 30); last = now;
  runTweens();
  // recoil spring
  const k = 240, d = 23;
  rec.vr += (-k * rec.r - d * rec.vr) * dt; rec.r += rec.vr * dt;
  rec.vx += (-k * rec.x - d * rec.vx) * dt; rec.x += rec.vx * dt;
  spread = Math.max(0, spread - dt * 5);
  // aim: rotate until the barrel line points at the cursor (screen-space feedback, so it stays exact)
  if (mouse.in && !busy || mouse.in && G.tilt === 0) {
    rig.updateMatrixWorld(true);
    const p = project(rig, {x: 0, y: 0}), t = project(aimTip, {x: 0, y: 0});
    const err = wrap(Math.atan2(mouse.y - p.y, mouse.x - p.x) - Math.atan2(t.y - p.y, t.x - p.x));
    aimZ = clamp(aimZ - err * Math.min(1, dt * 22), -1.15, 1.15);
  }
  aim.rotation.z = aimZ;
  const sway = RM ? 0 : 1;
  kick.rotation.set(G.tilt * .45 + Math.sin(now * 1.3) * .01 * sway, 0, rec.r * .06 - G.tilt * .55 + Math.sin(now * .9) * .012 * sway);
  kick.position.set(rec.x * .04 + G.tilt * .1, G.tilt * .15, 0);
  const home = rig.userData.home;
  rig.position.set(home.x + G.enter * (halfH * camera.aspect + 2.5), home.y - G.enter * .6, 0);
  rig.rotation.z = G.enter * .5;
  applyParts();
  flashLight.intensity *= Math.exp(-dt * 60);
  // camera shake
  shake = Math.max(0, shake - dt * 4);
  const sh = RM ? 0 : shake * shake;
  camera.position.x = (Math.random() - .5) * .05 * sh; camera.position.y = (Math.random() - .5) * .05 * sh;
  root.style.transform = sh > .01 ? `translate(${((Math.random() - .5) * 8 * sh).toFixed(1)}px,${((Math.random() - .5) * 8 * sh).toFixed(1)}px)` : '';

  stepBullets(dt); stepShards(dt); stepPuffs(dt); stepLetters(dt); stepBodies(dt);
  renderer.render(scene, camera);
  draw2D();
}

// ---------------------------------------------------------------- open / close
let lockedScroll = '';
export async function open(ac){
  if (active) return;
  try { S.init(ac); } catch (e) {}
  if (scrollY > 0) scrollTo({top: 0, behavior: 'instant'});
  lockedScroll = document.documentElement.style.overflow;
  document.documentElement.style.overflow = 'hidden';
  if (!built) await build(); else { root.hidden = false; layout(); }
  active = true; busy = true;
  root.classList.remove('loading', 'leaving');
  pctx.setTransform(1, 0, 0, 1, 0, 0); pctx.clearRect(0, 0, pileCv.width, pileCv.height);
  shards = []; puffs = []; bullets = []; flashes = [];
  splitText();
  ammo = MAG; updateHud(); hint();
  Object.assign(G, {slide: 0, hammer: 0, trig: 0, mag: 0, locked: false, tilt: 0, enter: 1});
  rec.r = rec.vr = rec.x = rec.vx = 0; aimZ = -.08;
  last = performance.now() / 1000; cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
  await tween(.75, e => G.enter = 1 - e, easeOut);
  await rack();
  busy = false;
}
export async function close(){
  if (!active || root.classList.contains('leaving')) return;
  busy = true; root.classList.add('leaving');
  await tween(.45, e => G.enter = e, easeIn);
  active = false;
  restoreText();
  for (const b of bodies) scene.remove(b.m); bodies.length = 0;
  setTimeout(() => {
    cancelAnimationFrame(raf); root.hidden = true; root.style.transform = '';
    document.documentElement.style.overflow = lockedScroll;
  }, 350);
}
export function toggle(ac){ return active ? close() : open(ac); }
