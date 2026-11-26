// The range: a secret 9 mm that spawns on the right of the landing page and shoots the hero text apart.
// Desktop only. Loaded on demand (three.js + a 1 MB model), so it costs nothing until it is opened.
//
// Everything is operated by hand, like the real thing:
//   1. grab the magazine off the floor and push it up into the grip until it latches
//   2. grab the slide, pull it all the way back and let go: it slams forward and chambers a round
//   3. click to shoot; the gun points where the mouse is and the bullet flies down the barrel's line,
//      punching through letters; the slide cycles itself, ejects the case and locks back on the last round
//   4. R drops the magazine; a fresh one lands on the floor
// The slide is a spring-mass simulation (hand force, recoil spring, hard stops), the magazine follows
// the hand on a spring and is guided onto the magazine well's axis when it gets close, clipped at the
// well's mouth so it disappears into the grip. Metal on metal throws sparks. Letters shatter into
// shards with gravity and bounce. All sound is synthesised (modal metal resonances, friction noise).
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

// start fetching the model the moment this module is imported (the button is hovered)
const gltfP = new GLTFLoader().loadAsync(new URL('../models/9mm.glb', import.meta.url).href);
gltfP.catch(() => {});

const MAG = 15;
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = t => 1 - Math.pow(1 - t, 3);
const easeIn = t => t * t * t;
const lin = t => t;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

let built = false, active = false, leaving = false, raf = 0, now = 0, last = 0, freeze = 0;
let root, ammoEl, pipsEl, chamberEl, hintEl, cv3, cv2, ctx, pileCv, pctx, dpr = 1, W = 0, H = 0;
let renderer, scene, camera, halfH = 1, tanHalf = 1, kpx = 1;
let rig, aim, kick, inner, slideG, hammerP, triggerP, stopMesh, magG, magInner, magMesh, muzzle, breech, port, aimTip, slideA, slideB, flashLight, P;
let travel = .3, rear = 1, gunLen = 2, magLen = 1, magHC = .5, lyingQ, wellPlane, portal = null, opening = false;
let casingGeo, casingMat, tipGeo, tipMat;
const FAR = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6);   // a clipping plane that clips nothing
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
const v3 = new THREE.Vector3(), m4 = new THREE.Matrix4(), m4b = new THREE.Matrix4(), box = new THREE.Box3(), q1 = new THREE.Quaternion();
const Z = new THREE.Vector3(0, 0, 1);

// The gun's mechanical state. x is slide position (0 closed, 1 fully back), v its velocity in travels/s.
const gun = {x: 0, v: 0, hammer: 0, trig: 0, magIn: false, magAmmo: 0, chambered: false, spent: false,
  locked: false, feedReady: false, feeding: false, cycling: false, peak: false, ct: 0, queued: -1, enter: 1};
const rec = {r: 0, vr: 0, x: 0, vx: 0};
let pose = 1, aimZ = -.1, aimV = 0, shake = 0, punch = 0, spread = 0, tickAcc = 0, glare = 0, sparkAcc = 0;
let laser = null;
let grab = null, hover = null, loose = null, spawnTimer = 0;
const mouse = {x: 0, y: 0, in: false};

// ---------------------------------------------------------------- tweens
const tweens = [];
const tween = (dur, fn, ease = easeOut, delay = 0) =>
  new Promise(res => tweens.push({t0: now + delay, dur, fn, ease, res}));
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
  ac: null, out: null, verb: null, noise: null, fric: null,
  init(ac){
    if (this.ac || !ac) return;
    const A = this.ac = ac;
    const comp = A.createDynamicsCompressor();
    comp.threshold.value = -12; comp.ratio.value = 5; comp.attack.value = .002; comp.connect(A.destination);
    this.out = A.createGain(); this.out.gain.value = .6; this.out.connect(comp);
    const len = A.sampleRate * 1.2, ir = A.createBuffer(2, len, A.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.5); }
    const conv = A.createConvolver(); conv.buffer = ir;
    this.verb = A.createGain(); this.verb.gain.value = .3; this.verb.connect(conv); conv.connect(this.out);
    const nb = A.createBuffer(1, A.sampleRate * 2, A.sampleRate), nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noise = nb;
    // friction voice: always running, its level follows how fast metal is sliding on metal
    const src = A.createBufferSource(), fl = A.createBiquadFilter(), g = A.createGain(), fl2 = A.createBiquadFilter();
    src.buffer = nb; src.loop = true; fl.type = 'bandpass'; fl.frequency.value = 1800; fl.Q.value = 1.6;
    fl2.type = 'highpass'; fl2.frequency.value = 500; g.gain.value = 0;
    src.connect(fl); fl.connect(fl2); fl2.connect(g); g.connect(this.out); src.start();
    this.fric = {fl, g};
  },
  env(g, t, peak, a, d){
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(.0001, t + a + d);
  },
  n({t = 0, type = 'bandpass', f = 1000, f2, q = 1, gain = .5, a = .001, d = .1, wet = 0}){
    if (!this.ac || gain <= 0) return;
    const A = this.ac, T = A.currentTime + t, src = A.createBufferSource(), fl = A.createBiquadFilter(), g = A.createGain();
    src.buffer = this.noise; fl.type = type; fl.frequency.setValueAtTime(f, T); fl.Q.value = q;
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, T + a + d);
    this.env(g, T, gain, a, d);
    src.connect(fl); fl.connect(g); g.connect(this.out);
    if (wet) { const w = A.createGain(); w.gain.value = wet; g.connect(w); w.connect(this.verb); }
    src.start(T, Math.random() * 1.5); src.stop(T + a + d + .05);
  },
  o({t = 0, type = 'sine', f = 200, f2, gain = .5, a = .001, d = .1, wet = 0}){
    if (!this.ac || gain <= 0) return;
    const A = this.ac, T = A.currentTime + t, os = A.createOscillator(), g = A.createGain();
    os.type = type; os.frequency.setValueAtTime(f, T);
    if (f2) os.frequency.exponentialRampToValueAtTime(f2, T + a + d);
    this.env(g, T, gain, a, d);
    os.connect(g); g.connect(this.out);
    if (wet) { const w = A.createGain(); w.gain.value = wet; g.connect(w); w.connect(this.verb); }
    os.start(T); os.stop(T + a + d + .05);
  },
  // a struck steel part: inharmonic partials (free-bar modes) that ring and die fast, plus a hard transient
  metal(t, f, gain, d, wet = .12){
    const R = [1, 2.76, 5.4, 8.93, 13.3];
    R.forEach((r, i) => this.o({t, f: f * r * rand(.992, 1.008), gain: gain * Math.pow(.55, i), d: d * Math.pow(.72, i), wet}));
    this.n({t, type: 'highpass', f: 3500, gain: gain * .7, d: .006});
  },
  click(t = 0, f = 3000, gain = .35){
    this.n({t, type: 'highpass', f: 2500, gain: gain * .8, d: .01});
    this.n({t, type: 'bandpass', f, q: 24, gain: gain * 1.5, d: .045});
  },
  friction(level, f){
    if (!this.fric) return;
    const T = this.ac.currentTime;
    this.fric.g.gain.setTargetAtTime(level, T, .025);
    if (f) this.fric.fl.frequency.setTargetAtTime(f, T, .04);
  },
  tick(g = .08){ this.click(0, rand(3800, 5200), g); },
  shot(){
    this.n({type: 'highpass', f: 5000, gain: .6, d: .025});                  // supersonic crack
    this.n({type: 'bandpass', f: 1700, q: .7, gain: 1.2, d: .11, wet: .8});  // blast
    this.n({type: 'lowpass', f: 4200, f2: 200, q: .8, gain: 1, d: .5, wet: 1.1}); // room tail
    this.o({f: 150, f2: 36, gain: 1.1, d: .24});                              // chest thump
    this.o({t: .004, type: 'triangle', f: 62, f2: 30, gain: .7, d: .35});      // sub
    this.metal(.012, 1150, .18, .05);                                          // the slide slapping back
  },
  stopBack(i){ this.metal(0, 760, .32 * i, .07); this.o({f: 180, f2: 100, gain: .25 * i, d: .04}); },
  slam(i){
    this.metal(0, 540, .62 * i, .15, .25); this.metal(.003, 1330, .3 * i, .08);
    this.o({f: 125, f2: 58, gain: .65 * i, d: .09}); this.n({type: 'lowpass', f: 1800, gain: .4 * i, d: .03});
    this.click(.002, 2900, .22 * i);
  },
  hammerCock(){ this.click(0, 3600, .32); this.metal(0, 2600, .12, .03); },
  strip(){ this.n({type: 'bandpass', f: 2400, q: 3, gain: .16, a: .004, d: .05}); this.metal(.01, 1750, .08, .04); },
  lockBack(){ this.metal(0, 880, .45, .1, .2); this.click(0, 2300, .3); },
  magSeat(){
    this.o({f: 150, f2: 72, gain: .75, d: .09}); this.n({type: 'lowpass', f: 1000, gain: .65, d: .05});
    this.metal(.012, 2300, .42, .05); this.metal(.012, 900, .25, .1, .2); this.click(.013, 3100, .32);
  },
  magRelease(){ this.click(0, 2000, .38); this.metal(0, 1500, .16, .05); this.n({t: .01, type: 'bandpass', f: 1300, q: 2.5, gain: .14, a: .01, d: .08}); },
  magHit(i){ this.metal(0, 420, .5 * i, .17, .2); this.n({type: 'lowpass', f: 650, gain: .45 * i, d: .06}); },
  grabSlide(){ this.n({type: 'bandpass', f: 900, q: 2, gain: .12, d: .03}); },
  grabMag(){ this.metal(0, 1250, .1, .04); },
  dry(){ this.click(0, 3600, .38); this.metal(0, 2800, .16, .03); },
  ping(t, g, lo = 1){ const f = rand(4800, 7200) * lo; this.o({t, f, gain: g, d: .22}); this.o({t, f: f * 2.76, gain: g * .35, d: .09}); },
  casing(i = 1, lo = 1){ this.ping(0, .11 * i, lo); this.ping(rand(.09, .14), .05 * i, lo); this.ping(rand(.2, .26), .025 * i, lo); },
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
    c.base = (c.h - (asc + desc)) / 2 + asc;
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
  c.alive = false; c.color = getComputedStyle(c.el).color; c.el.style.visibility = 'hidden';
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
      a: 0, va: rand(-14, 14) * f, rest: 0});
  };
  const cut = (x0, y0, w, h, depth) => {
    if ((w <= size * 1.5 && h <= size * 1.5) || depth > 9) return add(x0, y0, w, h);
    if (w > h) { const k = w * rand(.3, .7); cut(x0, y0, k, h, depth + 1); cut(x0 + k, y0, w - k, h, depth + 1); }
    else { const k = h * rand(.3, .7); cut(x0, y0, w, k, depth + 1); cut(x0, y0 + k, w, h - k, depth + 1); }
  };
  cut(0, 0, cw, ch, 0);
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
  g.globalAlpha = .35; g.fillStyle = '#c0703a'; g.beginPath(); g.arc(px, py, 6, 0, 7); g.fill();
  g.globalAlpha = 1; g.fillStyle = '#000'; g.beginPath(); g.arc(px, py, 3.4, 0, 7); g.fill();
  g.restore();
  for (let i = 0; i < 12; i++) {
    const a = Math.atan2(-dy, -dx) + rand(-1.2, 1.2), sp = rand(60, 380);
    puffs.push({x: px, y: py, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: rand(.8, 2.2), grow: 0, life: 0, max: rand(.3, .7), col: '#cfc8bb', drag: 3, g: 600});
  }
  puffs.push({x: px, y: py, vx: 0, vy: -10, r: 6, grow: 40, life: 0, max: .6, col: 'rgba(160,150,140,.35)', drag: 2, g: 0, soft: true});
}
// letters the ray from (x0, y0) along (dx, dy) passes through within maxT px, nearest first
function rayHits(x0, y0, dx, dy, maxT, first){
  const hits = [];
  let best = maxT;
  for (const c of chars) {
    if (!c.alive) continue;
    const m = c.script ? -Math.min(c.w, c.h) * .14 : 1;    // script glyph boxes are loose: tighten them
    const bx = c.x + c.ox - m, by = c.y + c.oy - m, bw = c.w + 2 * m, bh = c.h + 2 * m;
    let t0 = 0, t1 = first ? best : maxT;
    for (let k = 0; k < 2; k++) {
      const o = k ? y0 : x0, d = k ? dy : dx, lo = k ? by : bx, hi = lo + (k ? bh : bw);
      if (Math.abs(d) < 1e-6) { if (o < lo || o > hi) t0 = t1 + 1; continue; }
      let a = (lo - o) / d, b = (hi - o) / d; if (a > b) { const s = a; a = b; b = s; }
      if (a > t0) t0 = a; if (b < t1) t1 = b;
    }
    if (t0 <= t1) { hits.push({c, t: t0}); if (t0 < best) best = t0; }
  }
  return first ? best : hits.sort((a, b) => a.t - b.t);
}
// distance along the ray to the edge of the screen
function edgeT(x0, y0, dx, dy){
  let t = 1e5;
  if (dx > 1e-6) t = Math.min(t, (W - 2 - x0) / dx); else if (dx < -1e-6) t = Math.min(t, (2 - x0) / dx);
  if (dy > 1e-6) t = Math.min(t, (H - 2 - y0) / dy); else if (dy < -1e-6) t = Math.min(t, (2 - y0) / dy);
  return Math.max(0, t);
}
// the bullet reaches a letter: it bursts, and the bullet carries on through with less energy
function hitLetter(b, c){
  const px = b.x0 + b.dx * b.t, py = b.y0 + b.dy * b.t;
  shatter(c, px, py, b.dx, b.dy);
  knock(px, py, c.script); S.shatter(c.script);
  spark(px, py, c.script ? 14 : 7, Math.atan2(b.dy, b.dx), .9, 200, 900);
  glow(px, py, c.script ? 70 : 40, .12);
  shake = Math.max(shake, c.script ? .8 : .45);
  b.power -= c.script ? 2 : 1;
}
// nothing stopped it: it hits the wall at the edge of the room
function hitWall(b){
  const px = b.x0 + b.dx * b.len, py = b.y0 + b.dy * b.len;
  hole(px, py, b.dx, b.dy); knock(px, py, false); S.paper(); S.metal(0, rand(2400, 3400), .08, .05);
  spark(px, py, 16, Math.atan2(-b.dy, -b.dx), 1.2, 150, 800);
  glow(px, py, 60, .1);
}

// sparks: hot metal flakes with gravity, drawn additively so they burn on the dark room
let sparks = [], glows = [], motes = [];
function spark(x, y, n, ang, spreadA, vmin, vmax, life = 1){
  for (let i = 0; i < n; i++) {
    const a = ang + rand(-spreadA, spreadA), v = rand(vmin, vmax);
    sparks.push({x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rand(.12, .45) * life, w: rand(.7, 1.8)});
  }
  if (sparks.length > 700) sparks.splice(0, sparks.length - 700);
}
function glow(x, y, r, max){ glows.push({x, y, r, life: 0, max}); }
function stepSparks(dt){
  const dr = Math.exp(-2.2 * dt);
  for (let i = sparks.length - 1; i >= 0; i--) {
    const p = sparks[i]; p.life += dt;
    if (p.life > p.max) { sparks.splice(i, 1); continue; }
    p.vx *= dr; p.vy = p.vy * dr + 1700 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.y > H - 2 && p.vy > 0) { p.y = H - 2; p.vy *= -.35; p.vx *= .6; }
  }
  for (let i = glows.length - 1; i >= 0; i--) if ((glows[i].life += dt) > glows[i].max) glows.splice(i, 1);
  for (const m of motes) {
    m.x += (m.vx + Math.sin(now * .4 + m.ph) * 5) * dt; m.y += m.vy * dt;
    if (m.y < -4) { m.y = H + 4; m.x = rand(0, W); } if (m.x < -4) m.x = W + 4; if (m.x > W + 4) m.x = -4;
  }
}
function initMotes(){
  motes = RM ? [] : Array.from({length: 46}, () => ({x: rand(0, W), y: rand(0, H), vx: rand(-5, 5), vy: rand(-9, -2), r: rand(.6, 1.7), ph: rand(0, 7)}));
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
    p.vy += g * dt; const drag = Math.exp(-.35 * dt); p.vx *= drag; p.vy *= drag;
    p.x += p.vx * dt; p.y += p.vy * dt; p.a += p.va * dt;
    if (p.x < r) { p.x = r; p.vx = Math.abs(p.vx) * .4; }
    if (p.x > W - r) { p.x = W - r; p.vx = -Math.abs(p.vx) * .4; }
    if (p.y > floor - r) {
      p.y = floor - r;
      if (p.vy > 90) { p.vy *= -.32; p.vx *= .72; p.va *= .55; }
      else { p.vy = 0; p.vx *= Math.exp(-9 * dt); p.va *= Math.exp(-10 * dt); p.rest += dt; }
      if (p.rest > .25) { drawShard(pctx, p); shards.splice(i, 1); }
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
    while (b.hits.length && b.hits[0].t <= b.t && b.power > 0) {
      const h = b.hits.shift(), t = b.t; b.t = h.t;
      if (h.c.alive) hitLetter(b, h.c);
      if (b.power <= 0) { b.len = b.t; b.dead = true; }
      b.t = Math.max(t, b.t);
    }
    if (b.t >= b.len) { bullets.splice(i, 1); if (!b.dead) hitWall(b); }
  }
}
function draw2D(){
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv2.width, cv2.height);
  for (const p of shards) drawShard(ctx, p);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#ffe2b8';                          // dust hanging in the light
  for (const m of motes) { ctx.globalAlpha = .1 + .09 * Math.sin(now * 1.3 + m.ph); ctx.fillRect(m.x, m.y, m.r, m.r); }
  ctx.globalAlpha = 1;
  for (const p of puffs) {
    ctx.globalAlpha = 1 - p.life / p.max;
    if (p.soft) { const gr = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r); gr.addColorStop(0, p.col); gr.addColorStop(1, 'rgba(160,150,140,0)'); ctx.fillStyle = gr; }
    else ctx.fillStyle = p.col;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  for (const b of bullets) {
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

  // laser sight: shows exactly where the barrel points, so you aim the gun, not a cursor
  if (laser && pose < .5) {
    const a = (.5 - pose) * 2, {x0, y0, x1, y1} = laser;
    const gr = ctx.createLinearGradient(x0, y0, x1, y1);
    gr.addColorStop(0, `rgba(255,60,40,${.5 * a})`); gr.addColorStop(1, `rgba(255,60,40,${.12 * a})`);
    ctx.strokeStyle = gr; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    ctx.globalCompositeOperation = 'lighter';
    const dg = ctx.createRadialGradient(x1, y1, 0, x1, y1, 9);
    dg.addColorStop(0, `rgba(255,120,90,${.95 * a})`); dg.addColorStop(.3, `rgba(255,40,30,${.5 * a})`); dg.addColorStop(1, 'rgba(255,0,0,0)');
    ctx.fillStyle = dg; ctx.beginPath(); ctx.arc(x1, y1, 9, 0, 7); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }

  // sparks and hot glows
  ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
  for (const g of glows) {
    const k = 1 - g.life / g.max, gr = ctx.createRadialGradient(g.x, g.y, 0, g.x, g.y, g.r);
    gr.addColorStop(0, `rgba(255,240,210,${.9 * k})`); gr.addColorStop(.25, `rgba(255,170,70,${.45 * k})`); gr.addColorStop(1, 'rgba(255,90,20,0)');
    ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(g.x, g.y, g.r, 0, 7); ctx.fill();
  }
  for (const p of sparks) {
    const k = 1 - p.life / p.max;
    ctx.strokeStyle = k > .65 ? '#fff6e0' : k > .35 ? '#ffc35a' : '#ff6a22';
    ctx.globalAlpha = Math.min(1, k * 1.6); ctx.lineWidth = p.w;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * .016, p.y - p.vy * .016); ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  if (glare > 0) { ctx.fillStyle = `rgba(255,214,160,${glare * .16})`; ctx.fillRect(0, 0, W, H); }

  if (!mouse.in) return;
  const mx = mouse.x, my = mouse.y, ink = 'rgba(255,246,232,';
  if (grab || hover) {     // hand cursor: open ring over something you can grab, filled while holding
    ctx.strokeStyle = ink + '.85)'; ctx.lineWidth = 1.5;
    ctx.fillStyle = grab ? ink + '.16)' : ink + '.05)';
    ctx.beginPath(); ctx.arc(mx, my, grab ? 11 : 15, 0, 7); ctx.fill(); ctx.stroke();
    const label = grab ? '' : hover === 'slide' ? 'Pull back' : 'Grab';
    if (label) { ctx.font = '500 12px Geist, system-ui, sans-serif'; ctx.fillStyle = ink + '.8)'; ctx.fillText(label, mx + 20, my + 4); }
  } else {                 // just a small mark for the hand; the laser does the aiming
    ctx.strokeStyle = ink + '.45)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(mx, my, 4, 0, 7); ctx.stroke();
  }
}
// where the barrel points right now, as a ray on screen
function barrelRay(out){
  const m = project(muzzle, {}), b = project(breech, {});
  let dx = m.x - b.x, dy = m.y - b.y; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
  out.x0 = m.x; out.y0 = m.y; out.dx = dx; out.dy = dy; return out;
}

// ---------------------------------------------------------------- 3D helpers
function screenToWorld(x, y, out, z = 0){
  const hh = (camera.position.z - z) * tanHalf, hw = hh * camera.aspect;
  return out.set(camera.position.x + (x / W * 2 - 1) * hw, camera.position.y + (1 - y / H * 2) * hh, z);
}
function projectV(v, out){ v3.copy(v).project(camera); out.x = (v3.x + 1) / 2 * W; out.y = (1 - v3.y) / 2 * H; return out; }
function project(obj, out){ return projectV(obj.getWorldPosition(new THREE.Vector3()), out); }
const floorAt = z => -(camera.position.z - z) * tanHalf + .004;

// free bodies: spent cases, live rounds, dropped magazines
const bodies = [];
function eject(live){
  const m = new THREE.Group();
  m.add(new THREE.Mesh(casingGeo, casingMat));
  if (live) { const tip = new THREE.Mesh(tipGeo, tipMat); tip.position.y = .13; m.add(tip); }
  port.getWorldPosition(m.position); m.position.z += .05;
  m.scale.setScalar(rig.scale.x);
  m.rotation.set(rand(0, 3), rand(0, 3), rand(0, 3));
  scene.add(m);
  const k = live ? .55 : 1;
  bodies.push({m, v: new THREE.Vector3(rand(240, 440) * k, rand(500, 760) * k, rand(60, 260)).multiplyScalar(kpx),
    w: new THREE.Vector3(rand(-30, 30), rand(-30, 30), rand(-30, 30)).multiplyScalar(k), bounces: 0, kind: live ? 'round' : 'case', r: .1 * rig.scale.x});
}
function stepBodies(dt){
  const g = 2600 * kpx;
  for (let i = bodies.length - 1; i >= 0; i--) {
    const b = bodies[i];
    if (b.kind === 'mag' && (b.age += dt) > .4) b.m.userData.plane.copy(FAR);   // clear of the well
    b.v.y -= g * dt; b.m.position.addScaledVector(b.v, dt);
    b.m.rotation.x += b.w.x * dt; b.m.rotation.y += b.w.y * dt; b.m.rotation.z += b.w.z * dt;
    const floor = floorAt(b.m.position.z) + b.r;
    if (b.kind !== 'mag' && b.bounces < 3 && b.m.position.y < floor && b.v.y < 0) {
      const i2 = clamp(-b.v.y / (900 * kpx), .15, 1);
      b.m.position.y = floor; b.v.y *= -.36; b.v.x *= .6; b.w.multiplyScalar(.6); b.bounces++;
      S.casing(i2, b.kind === 'round' ? .7 : 1);
    }
    if (b.m.position.y < floor - 4) { scene.remove(b.m); bodies.splice(i, 1); }
  }
}

// ---------------------------------------------------------------- magazines
// every magazine gets its own clipping plane: inside the well it is cut off at the mouth, so the part
// that has gone into the grip is hidden like it is in your hand. Outside, the plane clips nothing.
function makeMag(ammo){
  const plane = FAR.clone(), mat = P.clip.material.clone(); mat.clippingPlanes = [plane];
  const g = new THREE.Group(), m = new THREE.Mesh(P.clip.geometry, mat);
  const cb = P.clip.geometry.boundingBox, c = cb.getCenter(new THREE.Vector3());
  m.position.set(-c.x, -c.y, -c.z); g.add(m);
  g.scale.setScalar(rig.scale.x); g.userData.ammo = ammo; g.userData.mesh = m; g.userData.plane = plane;
  scene.add(g); return g;
}
function updateWellPlane(){
  rig.updateMatrixWorld(true);
  const n = new THREE.Vector3(0, -1, 0).transformDirection(magG.matrixWorld);
  const p = magG.localToWorld(new THREE.Vector3(0, -.03, 0));
  wellPlane.setFromNormalAndCoplanarPoint(n, p);
}
// pose of a magazine whose top sits s units up the magazine well (s = magLen is fully seated)
function wellPose(s, g){
  rig.updateMatrixWorld(true);
  m4.copy(magG.matrixWorld).multiply(m4b.makeTranslation(0, magHC - (magLen - s), 0));
  m4.decompose(g.position, g.quaternion, g.scale);
}
function spawnMag(){
  if (loose || !active) return;
  const g = makeMag(MAG);
  screenToWorld(W * .64, H * .55, g.position, .9);
  g.quaternion.copy(lyingQ).multiply(q1.setFromAxisAngle(Z, rand(-.5, .5)));
  loose = {g, v: new THREE.Vector3(rand(-80, 80) * kpx, 0, 0), wz: rand(-2, 2), state: 'fall', s: 0, sv: 0, blend: 0};
}
function dropMag(){
  if (!gun.magIn || grab || leaving) return;
  gun.magIn = false; S.magRelease();
  const g = makeMag(gun.magAmmo); gun.magAmmo = 0; updateHud();
  wellPose(magLen, g); magMesh.visible = false;
  updateWellPlane(); g.userData.plane.copy(wellPlane);
  const axis = new THREE.Vector3(0, 1, 0).transformDirection(magG.matrixWorld);
  bodies.push({m: g, v: axis.multiplyScalar(-420 * kpx), w: new THREE.Vector3(0, 0, rand(-1.5, 1.5)), bounces: 9, kind: 'mag', r: 0, age: 0});
  const mo = project(magG, {}); spark(mo.x, mo.y, 10, Math.PI / 2, .9, 150, 500);
  clearTimeout(spawnTimer); spawnTimer = setTimeout(spawnMag, 650);
}
function seatMag(){
  const L = loose; loose = null; scene.remove(L.g);
  if (grab && grab.type === 'mag') grab = null;
  gun.magIn = true; gun.magAmmo = L.g.userData.ammo; magMesh.visible = true;
  S.magSeat(); S.friction(0);
  rec.vr -= 9; rec.vx += .8; shake = Math.max(shake, .65); freeze = .05; punch = .8; glare = .5;
  const mo = project(magG, {});
  spark(mo.x, mo.y, 26, Math.PI / 2, 1.5, 200, 900); glow(mo.x, mo.y, 80, .14);
  updateHud();
}
function stepLoose(dt){
  if (dt <= 0) return;
  const L = loose; if (!L) return;
  const g = L.g, p = g.position;
  if (L.state === 'guided' || L.state === 'slap') { updateWellPlane(); g.userData.plane.copy(wellPlane); }
  else g.userData.plane.copy(FAR);
  if (L.state === 'slap') return;
  if (L.state === 'held') {
    const t = screenToWorld(mouse.x, mouse.y, v3, .9).add(grab.off);
    const k = 520, c = 2 * Math.sqrt(k) * .75;
    L.v.x += (k * (t.x - p.x) - c * L.v.x) * dt; L.v.y += (k * (t.y - p.y) - c * L.v.y) * dt; L.v.z += (k * (.9 - p.z) - c * L.v.z) * dt;
    p.addScaledVector(L.v, dt);
    // hang upright like the well, swinging with the hand's motion
    magG.getWorldQuaternion(q1);
    const swing = clamp(-L.v.x / kpx * .0007, -.6, .6);
    q1.premultiply(new THREE.Quaternion().setFromAxisAngle(Z, swing));
    g.quaternion.slerp(q1, 1 - Math.exp(-dt * 16));
    // close enough to the mouth of the well? hand it over to the guide
    const top = g.localToWorld(new THREE.Vector3(0, magLen - magHC, 0)), mouth = magG.getWorldPosition(new THREE.Vector3());
    const a = projectV(top, {}), b = projectV(mouth, {});
    if (Math.hypot(a.x - b.x, a.y - b.y) < 60 * Math.max(1, rig.scale.x * gunLen / (420 * kpx))) {
      const lc = magG.worldToLocal(screenToWorld(mouse.x, mouse.y, new THREE.Vector3(), 0));
      const lt = magG.worldToLocal(top.clone());
      L.state = 'guided'; L.s = L.sVis = clamp(lt.y, -magLen * .3, magLen * .2); L.sv = 0;
      grab.c0 = lc.y; grab.z0 = lc.z; grab.s0 = L.s; L.blend = 0; L.from = {p: p.clone(), q: g.quaternion.clone()};
      S.metal(0, 1900, .12, .03);
    }
  } else if (L.state === 'guided') {
    if (grab) {
      const lc = magG.worldToLocal(screenToWorld(mouse.x, mouse.y, new THREE.Vector3(), 0));
      L.s = grab.s0 + (lc.y - grab.c0);
      if (L.s < -magLen * .45 || Math.abs(lc.z - grab.z0) > magLen * .9) {   // pulled away: back in the hand
        L.state = 'held'; L.v.set(0, 0, 0); S.friction(0); return;
      }
    }
    // the last stretch fights back (the follower spring and the catch), then it latches
    const knee = magLen * .8, eff = L.s < knee ? L.s : knee + (L.s - knee) * .55;
    const k = 900, c = 2 * Math.sqrt(k) * .8, before = L.sVis;
    L.sv += (k * (Math.min(eff, magLen) - L.sVis) - c * L.sv) * dt; L.sVis += L.sv * dt;
    tickAcc += Math.abs(L.sVis - before);
    if (tickAcc > magLen * .09) { tickAcc = 0; S.tick(.06); }
    S.friction(clamp(Math.abs(L.sv) * .26, 0, .26), 2300 + clamp(L.sVis / magLen, 0, 1) * 900);
    // steel scraping steel at the mouth of the well: sparks in proportion to how hard you shove it
    const speed = Math.abs(L.sVis - before) / dt / magLen;
    sparkAcc += speed * dt * 40;
    if (sparkAcc > 1 && L.sVis > 0) {
      const mo = project(magG, {}), n = Math.min(8, sparkAcc | 0); sparkAcc -= n;
      spark(mo.x + rand(-6, 6), mo.y, n, Math.PI / 2 + (Math.random() < .5 ? -1 : 1) * 1.1, .7, 120, 260 + speed * 260, .8);
      if (speed > 2) glow(mo.x, mo.y, 26 + speed * 6, .06);
    }
    wellPose(L.sVis, g);
    if (L.blend < 1) {   // ease from where the hand had it onto the rails
      L.blend = Math.min(1, L.blend + dt / .1); const e = easeOut(L.blend);
      p.lerpVectors(L.from.p, p, e); const qb = g.quaternion.clone(); g.quaternion.copy(L.from.q).slerp(qb, e);
    }
    if (L.s >= magLen * 1.02 || L.sVis >= magLen * .97) seatMag();
  } else {                                     // falling or lying on the floor
    L.v.y -= 2600 * kpx * dt; p.addScaledVector(L.v, dt);
    g.quaternion.premultiply(q1.setFromAxisAngle(Z, L.wz * dt));
    g.updateMatrixWorld(true); box.setFromObject(g);
    const floor = floorAt(p.z), hw = (camera.position.z - p.z) * tanHalf * camera.aspect;
    if (box.min.x < -hw) { p.x += -hw - box.min.x; L.v.x = Math.abs(L.v.x) * .3; }
    if (box.max.x > hw) { p.x -= box.max.x - hw; L.v.x = -Math.abs(L.v.x) * .3; }
    if (box.min.y < floor) {
      p.y += floor - box.min.y;
      if (L.v.y < -250 * kpx) { S.magHit(clamp(-L.v.y / (1400 * kpx), .2, 1)); L.v.y *= -.3; L.v.x *= .6; L.wz = L.wz * .4 + rand(-1.5, 1.5); }
      else { L.v.y = 0; L.v.x *= Math.exp(-7 * dt); L.wz *= Math.exp(-9 * dt); g.quaternion.slerp(lyingQ, 1 - Math.exp(-dt * 6)); }
    }
  }
}

// ---------------------------------------------------------------- slide simulation
// A shot cycles the slide on a fixed, fast curve (a real one is a blur: about 30 ms back, 55 ms home).
// By hand, the slide is a spring-mass: hand force, recoil spring, hard stops.
const CYC_B = .03, CYC_F = .055;
function stepSlide(dt){
  if (dt <= 0) return;
  const n = 4, h = dt / n, held = grab && grab.type === 'slide';
  if (held) {
    const a = project(slideA, {}), b = project(slideB, {});
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    grab.target = grab.x0 + ((mouse.x - grab.mx) * dx + (mouse.y - grab.my) * dy) / (len * len);
  }
  let fireNow = false;
  for (let i = 0; i < n; i++) {
    const px = gun.x;
    if (gun.cycling) {
      gun.ct += h;
      gun.x = gun.ct < CYC_B ? easeOut(gun.ct / CYC_B) : 1 - easeIn(clamp((gun.ct - CYC_B) / CYC_F, 0, 1));
      if (gun.ct >= CYC_B && !gun.peak) { gun.peak = true; gun.feedReady = true; if (gun.spent) { gun.spent = false; eject(false); } gun.hammer = 1; }
      gun.v = (gun.x - px) / h;
    } else {
      if (held) {
        if (gun.locked && grab.target > .97) { gun.locked = false; S.click(0, 2600, .2); }
        const tgt = clamp(grab.target, gun.locked ? .92 : -.02, 1.06);
        gun.v += (1100 * (tgt - gun.x) - 60 * gun.v - 35) * h;
      } else if (gun.locked) { gun.v = 0; gun.x += (.92 - gun.x) * Math.min(1, h * 40); continue; }
      else gun.v += (-430 * (gun.x + .3) - 4 * gun.v) * h;
      gun.x += gun.v * h;
      if (gun.x >= 1) {
        if (gun.v > 2) {
          const i2 = clamp(gun.v / 14, .2, 1), r = project(slideB, {});
          S.stopBack(i2); rec.vx += .8 * i2; shake = Math.max(shake, .2 * i2);
          spark(r.x, r.y, 6 + 10 * i2 | 0, -Math.PI / 2, 1.3, 100, 500 * i2);
        }
        gun.x = 1; gun.v = held ? 0 : -gun.v * .15;
      }
    }
    // what the action does as it passes each point
    if (gun.x > px) {
      if (px < .35 && gun.x >= .35 && gun.hammer < 1) { gun.hammer = 1; S.hammerCock(); }
      if (px < .78 && gun.x >= .78) {
        if (gun.chambered) { gun.chambered = false; eject(true); updateHud(); }
        else if (gun.spent) { gun.spent = false; eject(false); }
      }
      if (gun.x >= .95) gun.feedReady = true;
    } else if (gun.x < px) {
      if (!held && px >= .92 && gun.x < .92 && gun.feedReady && gun.magIn && gun.magAmmo === 0) {
        gun.locked = true; gun.x = .92; gun.v = 0; gun.feedReady = false; gun.cycling = false; gun.queued = -1;
        S.lockBack(); rec.vx += 1.2; shake = Math.max(shake, .35); updateHud();
        const r = project(slideB, {}); spark(r.x, r.y, 10, -Math.PI / 2, 1.2, 120, 450);
        continue;
      }
      if (px >= .55 && gun.x < .55 && gun.feedReady && gun.magIn && gun.magAmmo > 0) {
        gun.magAmmo--; gun.feeding = true; gun.feedReady = false; S.strip(); updateHud();
      }
    }
    if (gun.x <= 0) {
      if (px > 0) {
        if (gun.feeding) { gun.chambered = true; gun.feeding = false; updateHud(); }
        gun.feedReady = false;
        const i2 = gun.cycling ? .55 : clamp(-gun.v / 22, 0, 1);
        if (i2 > .08) {
          S.slam(i2);
          if (!gun.cycling) {           // you let it fly home: the whole gun jolts
            rec.vx -= 3.5 * i2; rec.vr += 3.5 * i2; shake = Math.max(shake, .55 * i2); punch = .6 * i2; freeze = Math.max(freeze, .04 * i2);
            const r = project(slideA, {}); spark(r.x, r.y, 8 + 14 * i2 | 0, -Math.PI / 2, 1.4, 150, 650 * i2); glow(r.x, r.y, 50, .08);
          }
        }
        if (gun.cycling && gun.queued >= 0 && now - gun.queued < .3) fireNow = true;
        gun.cycling = false; gun.queued = -1;
      }
      gun.x = 0; if (gun.v < 0) gun.v = gun.v < -3 ? -gun.v * .06 : 0;
    }
  }
  if (held) {
    S.friction(clamp(Math.abs(gun.v) * .035, 0, .24), 1300 + gun.x * 600);
    tickAcc += Math.abs(gun.v) * dt;
    if (tickAcc > .12) { tickAcc = 0; S.tick(.05); }
    // rails grinding: a few sparks off the back of the slide when it is yanked hard
    if (Math.abs(gun.v) > 4 && Math.random() < Math.abs(gun.v) * dt * 6) {
      const r = project(slideB, {}); spark(r.x, r.y, 2, -Math.PI / 2 + rand(-1, 1), .5, 80, 300, .7);
    }
  }
  if (fireNow) fire();
}

// ---------------------------------------------------------------- build
function layout(){
  W = innerWidth; H = innerHeight;
  // keep the pixel count sane on big retina screens (a 5K iMac would otherwise push 15M px a frame)
  const dev = devicePixelRatio || 1, area = W * H;
  dpr = clamp(Math.min(dev, Math.sqrt(5e6 / area)), 1, 2);
  for (const c of [cv2, pileCv]) { c.width = W * dpr; c.height = H * dpr; c.style.width = W + 'px'; c.style.height = H + 'px'; }
  renderer.setPixelRatio(clamp(Math.min(dev, 1.5, Math.sqrt(3e6 / area)), 1, 1.5)); renderer.setSize(W, H, false);
  initMotes();
  camera.aspect = W / H; camera.updateProjectionMatrix();
  tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)); halfH = camera.position.z * tanHalf; kpx = halfH * 2 / H;
  const len = clamp(W * .24, 300, 540) * kpx;
  rig.scale.setScalar(len / gunLen);
  rig.userData.home = screenToWorld(W * .8, H * .56, new THREE.Vector3());
  if (loose) loose.g.scale.setScalar(rig.scale.x);
  if (chars.length) measure();
}

async function build(){
  root = document.createElement('div'); root.className = 'range'; root.hidden = true;
  root.innerHTML = `
    <canvas class="rg-pile"></canvas><canvas class="rg-3d"></canvas><canvas class="rg-2d"></canvas>
    <div class="rg-hud">
      <button class="rg-close" type="button">Put away <kbd>Esc</kbd></button>
      <p class="rg-hint">Loading the range…</p>
      <div class="rg-ammo"><b>0</b><span class="rg-ch"></span><i class="rg-pips"></i></div>
      <p class="rg-credit">9 mm model by Slava Zemlyanik</p>
    </div>`;
  document.body.append(root);
  [pileCv, cv3, cv2] = root.querySelectorAll('canvas');
  ctx = cv2.getContext('2d'); pctx = pileCv.getContext('2d');
  ammoEl = root.querySelector('.rg-ammo b'); chamberEl = root.querySelector('.rg-ch'); pipsEl = root.querySelector('.rg-pips'); hintEl = root.querySelector('.rg-hint');
  pipsEl.innerHTML = '<i></i>'.repeat(MAG);
  root.querySelector('.rg-close').addEventListener('click', e => { e.stopPropagation(); close(); });
  root.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button')) return;
    mouse.x = e.clientX; mouse.y = e.clientY; mouse.in = true;
    root.setPointerCapture(e.pointerId);
    press();
  });
  root.addEventListener('pointermove', e => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.in = true; });
  root.addEventListener('pointerup', release);
  root.addEventListener('pointercancel', release);
  root.addEventListener('pointerleave', () => { if (!grab) mouse.in = false; });
  root.addEventListener('contextmenu', e => e.preventDefault());
  renderer = new THREE.WebGLRenderer({canvas: cv3, antialias: true, alpha: true, powerPreference: 'high-performance'});
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
  renderer.localClippingEnabled = true;
  scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), .04).texture; pm.dispose();
  camera = new THREE.PerspectiveCamera(30, 1, .1, 100); camera.position.set(0, 0, 10);
  const key = new THREE.DirectionalLight(0xfff0dc, 1.8); key.position.set(-4, 6, 7); scene.add(key);
  const fill = new THREE.DirectionalLight(0xdfe6ff, .5); fill.position.set(5, -2, 4); scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffd2a0, 2.2); rim.position.set(3, 4, -6); scene.add(rim);   // edge light so the black gun reads on the dark room
  flashLight = new THREE.PointLight(0xffa040, 0, 0, 2); scene.add(flashLight);

  const gltf = await gltfP;
  const src = gltf.scene; src.updateMatrixWorld(true);
  const meshes = []; src.traverse(o => o.isMesh && meshes.push(o));
  const pick = p => meshes.find(m => m.name.startsWith(p));
  const frameNode = src.getObjectByName('Frame_low') || pick('Frame').parent.parent;
  const clipMesh = pick('Clip'), clipNode = clipMesh.parent.parent && clipMesh.parent.parent.name.startsWith('Clip') ? clipMesh.parent.parent : clipMesh.parent;
  const inv = frameNode.matrixWorld.clone().invert(), invClip = clipNode.matrixWorld.clone().invert();
  const bake = (m, iv) => { const geo = m.geometry.clone(); geo.applyMatrix4(iv.clone().multiply(m.matrixWorld)); geo.computeBoundingBox(); geo.computeBoundingSphere(); return new THREE.Mesh(geo, m.material); };
  P = {frame: bake(pick('Frame'), inv), slide: bake(pick('Slide_low'), inv), ejector: bake(pick('Ejector'), inv),
    hammer: bake(pick('Hammer'), inv), trigger: bake(pick('Trigger'), inv), stop: bake(pick('Slide_Stop') || pick('Slide Stop'), inv), clip: bake(clipMesh, invClip)};
  for (const m of Object.values(P)) m.material.envMapIntensity = 1.1;
  const bb = m => m.geometry.boundingBox, ctr = m => bb(m).getCenter(new THREE.Vector3());
  const fb = bb(P.frame), sb = bb(P.slide), cb = bb(P.clip);
  rear = ctr(P.hammer).z > ctr(P.frame).z ? 1 : -1;
  gunLen = fb.max.z - fb.min.z; travel = (sb.max.z - sb.min.z) * .24;
  magLen = cb.max.y - cb.min.y; magHC = ctr(P.clip).y - cb.min.y;
  const cx = (fb.min.x + fb.max.x) / 2, barrelY = sb.min.y + (sb.max.y - sb.min.y) * .42;
  const pivot = new THREE.Vector3(cx, barrelY, ctr(P.trigger).z);

  rig = new THREE.Group(); aim = new THREE.Group(); kick = new THREE.Group(); const model = new THREE.Group(); inner = new THREE.Group();
  rig.add(aim); aim.add(kick); kick.add(model); model.add(inner);
  model.rotation.y = rear > 0 ? Math.PI / 2 : -Math.PI / 2;      // muzzle points left (-x)
  inner.position.copy(pivot).negate();
  inner.add(P.frame, P.ejector, P.stop);
  stopMesh = P.stop;
  slideG = new THREE.Group(); slideG.add(P.slide); inner.add(slideG);
  const pivotOf = (m, py, pz) => { const g = new THREE.Group(); g.position.set(cx, py, pz); m.position.set(-cx, -py, -pz); g.add(m); inner.add(g); return g; };
  const hb = bb(P.hammer), tb = bb(P.trigger);
  hammerP = pivotOf(P.hammer, hb.min.y, (hb.min.z + hb.max.z) / 2);
  triggerP = pivotOf(P.trigger, tb.max.y, (tb.min.z + tb.max.z) / 2);

  // Magazine well: found by eye against the grip (frame drawn see-through); the base sits flush with the grip
  let gz = 0, gn = 0; const pos = P.frame.geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) if (pos.getY(i) < fb.min.y + .08) { gz += pos.getZ(i); gn++; }
  const baseZ = gn ? gz / gn : pivot.z;
  magG = new THREE.Group(); magG.position.set(cx, fb.min.y + .03, baseZ + .06 * rear); magG.rotation.x = -.26 * rear;
  magMesh = new THREE.Mesh(P.clip.geometry, P.clip.material);
  magMesh.position.set(-(cb.min.x + cb.max.x) / 2, -cb.min.y, -(cb.min.z + cb.max.z) / 2);
  magInner = new THREE.Group(); magInner.add(magMesh); magG.add(magInner); inner.add(magG);
  wellPlane = new THREE.Plane();

  muzzle = new THREE.Object3D(); muzzle.position.set(cx, barrelY, rear > 0 ? sb.min.z : sb.max.z); inner.add(muzzle);
  breech = new THREE.Object3D(); breech.position.set(cx, barrelY, muzzle.position.z + rear * gunLen * .6); inner.add(breech);
  const eb = bb(P.ejector);
  port = new THREE.Object3D(); port.position.set(cx, sb.max.y, (eb.min.z + eb.max.z) / 2); slideG.add(port);
  slideA = new THREE.Object3D(); slideA.position.set(cx, sb.max.y, ctr(P.slide).z); inner.add(slideA);
  slideB = new THREE.Object3D(); slideB.position.set(cx, sb.max.y, ctr(P.slide).z + rear * travel); inner.add(slideB);
  scene.add(rig);
  rig.updateMatrixWorld(true);
  aimTip = new THREE.Object3D(); aimTip.position.copy(aim.worldToLocal(muzzle.getWorldPosition(new THREE.Vector3()))); aim.add(aimTip);

  casingGeo = new THREE.CylinderGeometry(.048, .048, .19, 16);
  casingMat = new THREE.MeshStandardMaterial({color: 0xc9a14e, metalness: 1, roughness: .26});
  tipGeo = new THREE.CylinderGeometry(.012, .046, .07, 16);
  tipMat = new THREE.MeshStandardMaterial({color: 0xb5653a, metalness: 1, roughness: .3});
  rig.rotation.set(.1, -.32, 0);
  layout();
  // a magazine lying on its side on the floor, profile to camera
  rig.updateMatrixWorld(true);
  lyingQ = magG.getWorldQuaternion(new THREE.Quaternion()).premultiply(new THREE.Quaternion().setFromAxisAngle(Z, -Math.PI / 2));
  const warmup = [makeMag(0), new THREE.Mesh(casingGeo, casingMat), new THREE.Mesh(tipGeo, tipMat)];
  warmup.slice(1).forEach(m => scene.add(m));
  try { await renderer.compileAsync(scene, camera); } catch (e) { renderer.compile(scene, camera); }
  renderer.render(scene, camera);
  warmup.forEach(m => scene.remove(m));
  if (/rgdebug/.test(location.search)) window.__rg = {P, magG, gun, rig, pick: () => pickAt(), mouse, at: {mag: () => loose && project(loose.g, {}), mouth: () => project(magG, {}), slide: () => project(slideA, {})}};
  addEventListener('resize', () => { if (active) layout(); });
  addEventListener('keydown', e => {
    if (!active) return;
    if (e.key === 'Escape') close();
    else if ((e.key === 'r' || e.key === 'R') && !e.repeat) dropMag();
  });
  built = true;
}

// ---------------------------------------------------------------- input
function pickAt(){
  ndc.set(mouse.x / W * 2 - 1, -(mouse.y / H * 2 - 1)); ray.setFromCamera(ndc, camera);
  if (loose) {
    if (ray.intersectObject(loose.g, true).length) return 'mag';
    const c = project(loose.g, {});
    if (Math.hypot(c.x - mouse.x, c.y - mouse.y) < 36) return 'mag';
  }
  if (gun.cycling) return null;
  for (const oy of [0, 8, -6, 16, -12, 24]) {      // the slide is a thin target: be generous around it
    ndc.set(mouse.x / W * 2 - 1, -((mouse.y + oy) / H * 2 - 1)); ray.setFromCamera(ndc, camera);
    if (ray.intersectObject(P.slide, false).length) return 'slide';
  }
  return null;
}
function press(){
  if (!active || leaving || gun.enter > .02) return;
  const h = pickAt();
  if (h === 'mag') {
    grab = {type: 'mag'};
    const cw = screenToWorld(mouse.x, mouse.y, new THREE.Vector3(), .9);
    grab.off = loose.g.position.clone().sub(cw); grab.off.z = 0;
    if (loose.state === 'guided') {
      const lc = magG.worldToLocal(screenToWorld(mouse.x, mouse.y, new THREE.Vector3(), 0));
      grab.c0 = lc.y; grab.z0 = lc.z; grab.s0 = loose.sVis; loose.s = loose.sVis;
    } else { loose.state = 'held'; loose.v.set(0, 0, 0); }
    S.grabMag();
  } else if (h === 'slide') {
    grab = {type: 'slide', mx: mouse.x, my: mouse.y, x0: gun.x, target: gun.x};
    S.grabSlide();
  } else fire();
}
function release(){
  if (!grab) return;
  const g = grab; grab = null; S.friction(0);
  if (g.type === 'mag' && loose) {
    if (loose.state === 'guided' && loose.sVis > magLen * .5) {        // palm slap finishes it
      const L = loose, s0 = L.sVis;
      L.state = 'slap';
      tween(.06, e => { L.sVis = lerp(s0, magLen, e); wellPose(L.sVis, L.g); }, easeIn).then(() => { if (loose === L) seatMag(); });
    } else if (loose.state === 'guided') {
      loose.state = 'fall'; loose.v.set(0, -100 * kpx, 0); loose.wz = rand(-1, 1);
    } else { loose.state = 'fall'; loose.wz = clamp(-loose.v.x * .4, -4, 4); }
  }
}
function fire(){
  if (!active || leaving) return;
  if (gun.cycling) { gun.queued = now; return; }           // pulled during the cycle: it goes as soon as it is back in battery
  if (gun.x > .02 || gun.locked) return;                   // out of battery: the trigger is disconnected
  const da = gun.hammer < 1;                               // hammer down: a longer, heavier double-action pull
  gun.trig = 1; tween(da ? .2 : .12, e => gun.trig = 1 - e, easeOut, .04);
  if (!gun.chambered) { gun.hammer = 0; S.dry(); return; }
  gun.chambered = false; gun.spent = true; gun.hammer = 0; gun.cycling = true; gun.peak = false; gun.ct = 0; gun.queued = -1;
  rig.updateMatrixWorld(true);
  const r = barrelRay({});                                 // the bullet goes where the barrel points, not to the mouse
  rec.vr -= 17 + rand(0, 4); rec.vx += 6;
  shake = Math.max(shake, .8); spread = 1; punch = .55; glare = 1;
  S.shot(); updateHud();
  const len = edgeT(r.x0, r.y0, r.dx, r.dy);
  bullets.push({x0: r.x0, y0: r.y0, dx: r.dx, dy: r.dy, len, t: 0, speed: 9000, power: 4, hits: rayHits(r.x0, r.y0, r.dx, r.dy, len)});
  const ang = Math.atan2(r.dy, r.dx);
  flashes.push({x: r.x0, y: r.y0, ang, t: now, s: rand(1.05, 1.35),
    spikes: [[0, rand(80, 120), 11], [rand(-.25, -.12), rand(40, 60), 6], [rand(.12, .25), rand(40, 60), 6], [-1.1, rand(20, 32), 6], [1.1, rand(20, 32), 6]]});
  spark(r.x0, r.y0, 18, ang, .35, 400, 1300, .7);
  glow(r.x0, r.y0, 150, .09);
  muzzle.getWorldPosition(flashLight.position); flashLight.position.z += .4; flashLight.intensity = 60;
  for (let i = 0; i < 6; i++) puffs.push({x: r.x0 + r.dx * rand(6, 40), y: r.y0 + r.dy * rand(6, 40), vx: r.dx * rand(30, 110), vy: r.dy * rand(30, 110) + rand(-60, -20), r: rand(6, 13), grow: rand(30, 70), life: 0, max: rand(.8, 1.5), col: 'rgba(200,190,175,.2)', drag: 1.5, g: -30, soft: true});
}

// ---------------------------------------------------------------- HUD
function updateHud(){
  ammoEl.textContent = gun.magAmmo + (gun.chambered ? 1 : 0);
  chamberEl.textContent = gun.magIn ? (gun.chambered ? 'in mag + 1 chambered' : 'in mag, chamber empty') : 'no magazine';
  [...pipsEl.children].forEach((p, i) => p.classList.toggle('on', gun.magIn && i < gun.magAmmo));
  root.classList.toggle('empty', !gun.chambered && gun.magAmmo === 0);
}
let lastHint = '';
function stateHint(){
  if (gun.enter > .02) return '';
  if (grab && grab.type === 'mag') return loose && loose.state === 'guided' ? 'Push it up until it clicks' : 'Bring it to the bottom of the grip';
  if (grab && grab.type === 'slide') return gun.x > .93 ? 'Now let go' : 'Pull it all the way back';
  if (!gun.magIn) return loose ? 'Grab the magazine and push it up into the grip' : '';
  if (gun.locked) return gun.magAmmo > 0 ? 'Pull the slide back and let it go' : 'Empty. Press R to drop the magazine';
  if (!gun.chambered && !gun.cycling) return gun.magAmmo > 0 ? 'Grab the slide and pull it back to chamber a round' : 'Empty. Press R to drop the magazine';
  return 'Click to shoot · R drops the magazine · Esc to put away';
}

// ---------------------------------------------------------------- loop
function frame(ms){
  raf = requestAnimationFrame(frame);
  now = ms / 1000; const rdt = Math.min(now - last || 0, 1 / 30); last = now;
  let dt = rdt;
  if (freeze > 0) { freeze -= rdt; dt = 0; }      // hit-stop: a few frames of stillness sell the impact
  runTweens();
  const k = 240, d = 23;
  rec.vr += (-k * rec.r - d * rec.vr) * dt; rec.r += rec.vr * dt;
  rec.vx += (-k * rec.x - d * rec.vx) * dt; rec.x += rec.vx * dt;
  spread = Math.max(0, spread - dt * 5);

  // posture: aim at the cursor when ready to fire, otherwise hold the gun up for the hands to work
  const needsHands = !!grab || !gun.magIn || gun.locked || (!gun.chambered && !gun.cycling) || loose && loose.state === 'slap';
  pose += ((needsHands ? 1 : 0) - pose) * (1 - Math.exp(-dt * 7));
  if (mouse.in && pose < .6 && !grab) {
    rig.updateMatrixWorld(true);
    const p = project(rig, {}), t = project(aimTip, {});
    const err = wrap(Math.atan2(mouse.y - p.y, mouse.x - p.x) - Math.atan2(t.y - p.y, t.x - p.x));
    aimV += (-err * 300 - aimV * 27) * dt;          // the gun has weight: it swings onto the mouse and settles
    aimZ = clamp(aimZ + aimV * dt, -1.15, 1.15);
  } else aimV *= Math.exp(-dt * 10);
  aim.rotation.z = lerp(aimZ, -.2, pose);
  const sway = RM ? 0 : 1, hand = grab && grab.type === 'slide' ? gun.x : 0;
  kick.rotation.set(-.18 * pose + Math.sin(now * 1.3) * .01 * sway, 0, rec.r * .06 + Math.sin(now * .9) * .012 * sway - hand * .03);
  kick.position.set(rec.x * .04 + hand * .05, 0, 0);
  const home = rig.userData.home;
  rig.position.set(home.x - pose * .03 * W * kpx + gun.enter * (halfH * camera.aspect + 2.5), home.y + pose * .05 * H * kpx - gun.enter * .6, 0);
  rig.rotation.z = gun.enter * .5;

  stepSlide(dt);
  stepLoose(dt);
  slideG.position.z = rear * gun.x * travel;
  hammerP.rotation.x = rear * .7 * Math.max(gun.hammer, clamp(gun.x / .35, 0, 1));
  triggerP.rotation.x = -rear * .32 * gun.trig;
  stopMesh.position.y = gun.locked ? .03 : 0;
  magMesh.visible = gun.magIn;
  flashLight.intensity *= Math.exp(-rdt * 45);
  glare = Math.max(0, glare - rdt * 9);

  shake = Math.max(0, shake - rdt * 4); punch = Math.max(0, punch - rdt * 5);
  const sh = RM ? 0 : shake * shake;
  camera.position.set((Math.random() - .5) * .05 * sh, (Math.random() - .5) * .05 * sh, 10 - punch * .12);
  root.style.transform = sh > .01 ? `translate(${((Math.random() - .5) * 8 * sh).toFixed(1)}px,${((Math.random() - .5) * 8 * sh).toFixed(1)}px)` : '';

  stepBullets(dt); stepShards(dt); stepPuffs(dt); stepLetters(dt); stepBodies(dt); stepSparks(dt);
  if (!grab && !(gun.enter > .02)) hover = pickAt();
  renderer.render(scene, camera);
  if (pose < .5 && gun.enter < .02) {               // laser: from the muzzle down the barrel to whatever it touches
    const r = barrelRay(laser || {}), end = edgeT(r.x0, r.y0, r.dx, r.dy), t = rayHits(r.x0, r.y0, r.dx, r.dy, end, true);
    r.x1 = r.x0 + r.dx * t; r.y1 = r.y0 + r.dy * t; laser = r;
  } else laser = null;
  draw2D();
  const h = stateHint();
  if (h !== lastHint) { lastHint = h; hintEl.textContent = h; }
}

// ---------------------------------------------------------------- open / close
let lockedScroll = '';
export const isOpen = () => active || opening;
// the portal (portal.js) is already playing when this is called; it covers the page while we load
export async function open(ac, gate){
  if (active || opening) return;
  opening = true; portal = gate || null;
  try {
    try { S.init(ac); } catch (e) {}
    if (portal) await portal.covered;
    if (scrollY > 0) scrollTo({top: 0, behavior: 'instant'});
    lockedScroll = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    if (!built) await build();
    if (portal) await portal.reveal();              // flash: the site is now the dark range
  } catch (e) { opening = false; document.documentElement.style.overflow = lockedScroll; throw e; }
  opening = false;
  root.hidden = false; layout();
  active = true; leaving = false; window.__rangeOpen = true;
  root.classList.remove('loading', 'leaving');
  pctx.setTransform(1, 0, 0, 1, 0, 0); pctx.clearRect(0, 0, pileCv.width, pileCv.height);
  shards = []; puffs = []; bullets = []; flashes = []; sparks = []; glows = [];
  splitText();
  Object.assign(gun, {x: 0, v: 0, hammer: 0, trig: 0, magIn: false, magAmmo: 0, chambered: false, spent: false, locked: false, feedReady: false, feeding: false, cycling: false, peak: false, ct: 0, queued: -1, enter: 1});
  rec.r = rec.vr = rec.x = rec.vx = 0; aimZ = -.1; aimV = 0; pose = 1; grab = null; hover = null; laser = null;
  updateHud(); lastHint = ''; hintEl.textContent = '';
  last = performance.now() / 1000; cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
  S.slam(.5);
  await tween(.6, e => gun.enter = 1 - e, easeOut);
  shake = .4; S.magHit(.4);
  spawnMag();
}
export async function close(){
  if (!active || leaving) return;
  leaving = true; grab = null; S.friction(0); clearTimeout(spawnTimer);
  root.classList.add('leaving');
  await tween(.45, e => gun.enter = e, easeIn);
  active = false; window.__rangeOpen = false;
  if (portal) portal.leave().then(() => {}); 
  await new Promise(r => setTimeout(r, portal ? 520 : 0));   // the light comes back over the page first
  restoreText();
  for (const b of bodies) scene.remove(b.m); bodies.length = 0;
  if (loose) { scene.remove(loose.g); loose = null; }
  cancelAnimationFrame(raf); root.hidden = true; root.style.transform = '';
  document.documentElement.style.overflow = lockedScroll;
}
export function toggle(ac, gate){ return active ? close() : open(ac, gate); }
