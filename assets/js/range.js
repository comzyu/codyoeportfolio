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
import * as EN from './enemies.js?v=4';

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
let laser = null, reveal = null, squad = null, kills = 0, hurt = 0, killsEl, steps = {fired: false, wave: 0};
const wave = {on: false, next: 0};
let grab = null, hover = null, loose = null, spawnTimer = 0;
const mouse = {x: 0, y: 0, in: false};
// Overdrive: shoot or click the seal next to "Hi I'm Cody" and the gun runs hot for 30 s:
// full auto, endless ammo, glowing. trigHeld keeps it firing while the button is down.
const OD_TIME = 30;
const od = {on: false, end: 0, heat: 0, mats: null, light: null};
let trigHeld = false, slow = 0, embers = [], rings = [], ebullets = [], odEl = null;
const streak = {n: 0, t: 0, banner: null};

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
// Everything goes through a saturating stage (tanh) before the compressor, so hits clip and grind
// like a raw recording instead of ringing like clean synth tones. Mechanical sounds sit low-mid
// (300 Hz to 2 kHz, where steel parts actually thunk), not up in the keyboard-click range.
const S = {
  ac: null, out: null, verb: null, echo: null, noise: null, fric: null, hard: null,
  init(ac){
    if (this.ac || !ac) return;
    const A = this.ac = ac;
    const comp = A.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 6; comp.ratio.value = 6; comp.attack.value = .001; comp.release.value = .12; comp.connect(A.destination);
    const curve = k => { const c = new Float32Array(2048); for (let i = 0; i < 2048; i++) { const x = i / 1023.5 - 1; c[i] = Math.tanh(x * k) / Math.tanh(k); } return c; };
    const sat = A.createWaveShaper(); sat.curve = curve(2.2); sat.oversample = '2x'; sat.connect(comp);
    this.hard = curve(6);
    this.out = A.createGain(); this.out.gain.value = .62; this.out.connect(sat);
    // a dark 2.4 s room: noise with a falling low-pass, so the tail rumbles instead of hissing
    const len = A.sampleRate * 2.4 | 0, ir = A.createBuffer(2, len, A.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c); let y = 0;
      for (let i = 0; i < len; i++) { const k = i / len, a = .9 - .82 * k; y += a * ((Math.random() * 2 - 1) - y); d[i] = y * Math.pow(1 - k, 2.4); }
    }
    const conv = A.createConvolver(); conv.buffer = ir;
    this.verb = A.createGain(); this.verb.gain.value = .42; this.verb.connect(conv); conv.connect(this.out);
    // slapback off the walls
    const dl = A.createDelay(1), fb = A.createGain(), lp = A.createBiquadFilter();
    dl.delayTime.value = .105; fb.gain.value = .28; lp.type = 'lowpass'; lp.frequency.value = 1400;
    this.echo = A.createGain(); this.echo.gain.value = .5;
    this.echo.connect(dl); dl.connect(lp); lp.connect(fb); fb.connect(dl); lp.connect(this.out);
    const nb = A.createBuffer(1, A.sampleRate * 2, A.sampleRate), nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noise = nb;
    // friction voice: always running, its level follows how fast metal is sliding on metal
    const src = A.createBufferSource(), fl = A.createBiquadFilter(), g = A.createGain(), fl2 = A.createBiquadFilter();
    src.buffer = nb; src.loop = true; fl.type = 'bandpass'; fl.frequency.value = 1100; fl.Q.value = 2.2;
    fl2.type = 'highpass'; fl2.frequency.value = 300; g.gain.value = 0;
    src.connect(fl); fl.connect(fl2); fl2.connect(g); g.connect(this.out); src.start();
    this.fric = {fl, g};
  },
  env(g, t, peak, a, d){
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(.0001, t + a + d);
  },
  n({t = 0, type = 'bandpass', f = 1000, f2, q = 1, gain = .5, a = .001, d = .1, wet = 0, echo = 0, dest}){
    if (!this.ac || gain <= 0) return;
    const A = this.ac, T = A.currentTime + t, src = A.createBufferSource(), fl = A.createBiquadFilter(), g = A.createGain();
    src.buffer = this.noise; fl.type = type; fl.frequency.setValueAtTime(f, T); fl.Q.value = q;
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, T + a + d);
    this.env(g, T, gain, a, d);
    src.connect(fl); fl.connect(g); g.connect(dest || this.out);
    if (wet) { const w = A.createGain(); w.gain.value = wet; g.connect(w); w.connect(this.verb); }
    if (echo) { const w = A.createGain(); w.gain.value = echo; g.connect(w); w.connect(this.echo); }
    src.start(T, Math.random() * 1.5); src.stop(T + a + d + .05);
  },
  o({t = 0, type = 'sine', f = 200, f2, gain = .5, a = .001, d = .1, wet = 0, dest}){
    if (!this.ac || gain <= 0) return;
    const A = this.ac, T = A.currentTime + t, os = A.createOscillator(), g = A.createGain();
    os.type = type; os.frequency.setValueAtTime(f, T);
    if (f2) os.frequency.exponentialRampToValueAtTime(f2, T + a + d);
    this.env(g, T, gain, a, d);
    os.connect(g); g.connect(dest || this.out);
    if (wet) { const w = A.createGain(); w.gain.value = wet; g.connect(w); w.connect(this.verb); }
    os.start(T); os.stop(T + a + d + .05);
  },
  // a hard-clipped bus for one loud event; it disconnects itself afterwards
  dirty(life = 2){
    const A = this.ac, b = A.createGain(), sh = A.createWaveShaper();
    sh.curve = this.hard; sh.oversample = '2x'; b.connect(sh); sh.connect(this.out);
    setTimeout(() => { b.disconnect(); sh.disconnect(); }, life * 1000);
    return b;
  },
  // struck steel: low inharmonic modes that die fast, a gritty band of noise and a dull body thunk
  metal(t, f, gain, d, wet = .15){
    f *= .55;
    [1, 2.76, 5.4, 8.93].forEach((r, i) => this.o({t, f: f * r * rand(.99, 1.01), gain: gain * Math.pow(.5, i), d: d * Math.pow(.7, i), wet}));
    this.n({t, type: 'bandpass', f: f * 2.3, q: 5, gain: gain * .7, d: d * .45});
    this.n({t, type: 'lowpass', f: 2200, gain: gain * .9, d: .008});
  },
  // a mechanical clack: chunky mid noise and a short low thunk, not a tick
  click(t = 0, f = 3000, gain = .35){
    this.n({t, type: 'bandpass', f: f * .45, q: 2.6, gain: gain * 1.3, d: .028});
    this.n({t, type: 'lowpass', f: 900, gain: gain * .9, d: .02});
    this.o({t, f: 210, f2: 95, gain: gain * .45, d: .03});
  },
  friction(level, f){
    if (!this.fric) return;
    const T = this.ac.currentTime;
    this.fric.g.gain.setTargetAtTime(level, T, .025);
    if (f) this.fric.fl.frequency.setTargetAtTime(f * .7, T, .04);
  },
  tick(g = .08){ this.n({type: 'bandpass', f: rand(1300, 2000), q: 3.5, gain: g * 1.6, d: .018}); this.n({type: 'lowpass', f: 600, gain: g, d: .012}); },
  shot(auto){
    if (!this.ac) return;
    const b = this.dirty(auto ? 1.2 : 2.5);
    this.n({type: 'highpass', f: 700, gain: 2.4, a: .0004, d: .014, dest: b, echo: .5});           // the crack
    this.n({type: 'lowpass', f: 3600, f2: 240, q: .7, gain: 2.2, a: .001, d: .22, dest: b, wet: .9, echo: .8}); // the blast
    this.o({f: 128, f2: 36, gain: 2.4, d: .3, dest: b});                                            // the thump in your chest
    this.o({type: 'triangle', f: 56, f2: 25, gain: 1.4, d: .6, dest: b});                           // sub
    if (auto) { this.metal(.01, 900, .25, .05); return; }                                            // full auto: no time for the room to ring out
    this.n({t: .008, type: 'bandpass', f: 520, f2: 140, q: .6, gain: .8, a: .01, d: 1.3, wet: 1.4}); // the room rumbling after
    this.metal(.012, 900, .4, .08); this.click(.016, 2600, .45);                                     // the slide slamming back and forward
  },
  enemyShot(pan = 0, dist = 1){
    if (!this.ac) return;
    const A = this.ac, b = this.dirty(2), p = A.createStereoPanner(); p.pan.value = clamp(pan, -1, 1);
    const g = A.createGain(); g.gain.value = .55 / dist; b.disconnect(); b.connect(g); g.connect(p);
    const sh = A.createWaveShaper(); sh.curve = this.hard; p.connect(sh); sh.connect(this.out);
    setTimeout(() => { p.disconnect(); sh.disconnect(); g.disconnect(); }, 2000);
    this.n({type: 'lowpass', f: 1800, f2: 200, gain: 2, a: .001, d: .25, dest: b, wet: 1.3, echo: .9});
    this.o({f: 90, f2: 34, gain: 1.6, d: .3, dest: b});
    // the round going past your head
    this.n({t: .04, type: 'bandpass', f: 5200, f2: 700, q: 3, gain: .35, a: .02, d: .16});
  },
  hitBody(){ this.n({type: 'lowpass', f: 700, gain: 1.1, d: .07}); this.o({f: 105, f2: 50, gain: 1, d: .11}); this.n({type: 'bandpass', f: 1500, q: 1.2, gain: .35, d: .035}); },
  hitHead(){ this.hitBody(); this.metal(0, 3200, .38, .16, .3); this.n({type: 'highpass', f: 2500, gain: .3, d: .02}); },
  kill(head){
    const b = this.dirty(1.5);                                     // a body blow you feel, then the confirm chime
    this.o({f: 78, f2: 28, gain: head ? 2.4 : 1.9, d: .45, dest: b});
    this.n({type: 'lowpass', f: 2200, f2: 160, gain: head ? 1.8 : 1.4, d: .3, dest: b, wet: .7});
    this.n({t: .01, type: 'bandpass', f: 1400, q: 1.4, gain: .5, d: .06});
    this.o({t: .02, type: 'triangle', f: 880, gain: .16, d: .18}); this.o({t: .09, type: 'triangle', f: 1318, gain: .14, d: .3});
  },
  streak(n){                                                       // each kill in a streak stabs a step higher
    const f = 330 * Math.pow(2, Math.min(n - 2, 6) / 6), b = this.dirty(1.5);
    this.o({type: 'sawtooth', f, gain: .22, d: .35, wet: .5}); this.o({type: 'sawtooth', f: f * 1.5, gain: .16, d: .4, wet: .5});
    this.o({f: 60, f2: 30, gain: 1.6, d: .5, dest: b}); this.n({type: 'lowpass', f: 1200, f2: 100, gain: 1, d: .5, dest: b, wet: 1});
  },
  burn(){
    this.n({type: 'bandpass', f: 500, f2: 2600, q: .8, gain: .55, a: .06, d: .5, wet: .5});
    for (let i = 0; i < 7; i++) this.n({t: rand(0, .55), type: 'highpass', f: rand(2500, 5000), gain: rand(.06, .18), d: .012});
  },
  near(){ this.n({type: 'bandpass', f: rand(2600, 4200), f2: 800, q: 6, gain: .22, d: .12}); this.n({type: 'lowpass', f: 900, gain: .25, d: .03}); },
  odOn(){
    const b = this.dirty(3);
    this.n({type: 'bandpass', f: 180, f2: 5200, q: 2, gain: .7, a: .38, d: .1});           // charging up
    this.o({type: 'sawtooth', f: 70, f2: 700, gain: .28, a: .4, d: .08});
    this.o({t: .42, f: 92, f2: 26, gain: 2.8, d: 1, dest: b});                               // and it goes
    this.n({t: .42, type: 'lowpass', f: 3000, f2: 120, gain: 2.4, d: .8, dest: b, wet: 1.4, echo: .8});
    this.metal(.43, 1800, .6, .6, .7);
  },
  odOff(){ this.o({type: 'sawtooth', f: 520, f2: 50, gain: .22, a: .01, d: .7}); this.n({type: 'bandpass', f: 3200, f2: 180, q: 2, gain: .4, d: .6}); this.click(.55, 2000, .4); },
  thud(i = 1){ this.o({f: 72, f2: 34, gain: 1.1 * i, d: .3}); this.n({type: 'lowpass', f: 500, f2: 120, gain: .9 * i, d: .16}); this.n({t: .01, type: 'bandpass', f: 900, q: 1, gain: .2 * i, d: .05}); },
  take(){ this.n({type: 'bandpass', f: 300, f2: 2600, q: 1, gain: .3, a: .15, d: .25}); this.metal(.32, 700, .4, .1); this.click(.33, 2600, .4); },
  stopBack(i){ this.metal(0, 760, .4 * i, .08); this.o({f: 160, f2: 80, gain: .45 * i, d: .05}); },
  slam(i){
    const b = this.dirty(1);
    this.metal(0, 560, .7 * i, .16, .3); this.metal(.003, 1300, .3 * i, .08);
    this.o({f: 118, f2: 52, gain: 1.1 * i, d: .1, dest: b}); this.n({type: 'lowpass', f: 1600, gain: .9 * i, d: .035, dest: b});
    this.click(.002, 2900, .35 * i);
  },
  hammerCock(){ this.click(0, 3000, .45); this.metal(0, 2300, .16, .035); },
  strip(){ this.n({type: 'bandpass', f: 1500, q: 2.4, gain: .3, a: .004, d: .06}); this.metal(.01, 1500, .12, .05); },
  lockBack(){ this.metal(0, 880, .55, .12, .25); this.click(0, 2300, .45); this.o({f: 140, f2: 70, gain: .5, d: .07}); },
  magSeat(){
    const b = this.dirty(1);
    this.o({f: 140, f2: 62, gain: 1.3, d: .1, dest: b}); this.n({type: 'lowpass', f: 1100, gain: 1, d: .05, dest: b});
    this.metal(.012, 2100, .5, .06); this.metal(.012, 900, .35, .12, .25); this.click(.013, 3000, .5);
  },
  magRelease(){ this.click(0, 2000, .5); this.metal(0, 1500, .22, .06); this.n({t: .01, type: 'bandpass', f: 900, q: 2, gain: .2, a: .01, d: .09}); },
  magHit(i){ this.metal(0, 480, .6 * i, .2, .25); this.n({type: 'lowpass', f: 650, gain: .7 * i, d: .07}); this.o({f: 90, f2: 50, gain: .5 * i, d: .08}); },
  grabSlide(){ this.n({type: 'bandpass', f: 700, q: 2, gain: .22, d: .035}); },
  grabMag(){ this.metal(0, 1200, .16, .05); },
  dry(){ this.click(0, 3200, .5); this.metal(0, 2600, .18, .035); },
  ping(t, g, lo = 1){ const f = rand(3600, 5200) * lo; this.o({t, f, gain: g, d: .2}); this.o({t, f: f * 2.76, gain: g * .3, d: .08}); this.n({t, type: 'bandpass', f: f * .5, q: 3, gain: g * .6, d: .02}); },
  casing(i = 1, lo = 1){ this.ping(0, .13 * i, lo); this.ping(rand(.09, .14), .06 * i, lo); this.ping(rand(.2, .26), .03 * i, lo); },
  shatter(big){
    this.n({type: 'bandpass', f: big ? 700 : 1200, q: .8, gain: big ? .9 : .6, d: big ? .24 : .13, wet: .4});
    this.o({f: big ? 90 : 130, f2: 50, gain: big ? .7 : .4, d: .1});
    for (let i = 0; i < (big ? 9 : 4); i++) this.n({t: rand(0, big ? .28 : .14), type: 'bandpass', f: rand(1800, 4500), q: 2, gain: rand(.06, .16), d: .015});
  },
  paper(){ this.n({type: 'lowpass', f: 1100, gain: .5, d: .06}); this.o({f: 120, f2: 60, gain: .4, d: .06}); }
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
// a man down range: a body hit staggers him, two put him down, one in the head does it at once.
// A kill throws him back, freezes the frame for a beat, rings out a shockwave and counts toward a streak.
const STREAK = ['', '', 'Double kill', 'Triple kill', 'Multi kill', 'Rampage', 'Rampage', 'Annihilation'];
function hitEnemy(b, h){
  const px = b.x0 + b.dx * b.t, py = b.y0 + b.dy * b.t, head = h.part === 'head', ang = Math.atan2(b.dy, b.dx);
  b.power = 0;
  const killed = squad.hit(h.e, h.part, {x: b.dx, y: b.dy});
  head ? S.hitHead() : S.hitBody();
  for (let i = 0; i < (killed ? 26 : 14); i++) {
    const a = ang + rand(-.9, .9), sp = rand(60, killed ? 620 : 420);
    puffs.push({x: px, y: py, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, r: rand(.8, 2.6), grow: 0, life: 0, max: rand(.25, .7), col: '#5b5048', drag: 3, g: 700});
  }
  smokeAt(px, py, b.dx * 60, -20, 6, 40, .7, .25);
  spark(px, py, head ? 14 : 6, ang, .8, 150, head ? 800 : 500, .6);
  glow(px, py, killed ? 110 : 50, .1);
  marks.push({x: px, y: py, life: 0, kill: killed, head});
  shake = Math.max(shake, killed ? (head ? 1 : .8) : .35);
  if (!killed) return;
  kills++; killsEl.textContent = kills;
  S.kill(head);
  freeze = Math.max(freeze, head ? .09 : .06); punch = Math.max(punch, .5);
  rings.push({x: px, y: py, life: 0, max: .45, r: head ? 170 : 130});
  for (let i = 0; i < 10; i++) smokeAt(px, py, Math.cos(ang) * rand(80, 320) + rand(-80, 80), rand(-120, 40), rand(6, 12), rand(60, 120), rand(.7, 1.3), .2);
  popups.push({x: px, y: py - 18, life: 0, text: head ? 'Headshot' : 'Down'});
  streak.n = now - streak.t < 2.2 ? streak.n + 1 : 1; streak.t = now;
  if (streak.n >= 2) {
    streak.banner = {t: now, text: STREAK[Math.min(streak.n, STREAK.length - 1)], sub: '×' + streak.n};
    S.streak(streak.n);
    if (streak.n >= 3) slow = Math.max(slow, .45);   // big streaks drop into slow motion for a moment
  }
}
// an enemy round coming at you: a tracer that tears into the page somewhere near the gun
function stepEnemyBullets(dt){
  for (let i = ebullets.length - 1; i >= 0; i--) {
    const b = ebullets[i]; b.t += dt * 4200;
    if (b.t < b.len) continue;
    ebullets.splice(i, 1);
    const x = b.x0 + b.dx * b.len, y = b.y0 + b.dy * b.len;
    if (x > 4 && x < W - 4 && y > 4 && y < H - 4) {
      spark(x, y, 9, Math.atan2(-b.dy, -b.dx), 1, 120, 600, .7); glow(x, y, 40, .06);
      if (Math.random() < .5) hole(x, y, b.dx, b.dy);
      knock(x, y, false); S.near();
    }
  }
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

// gun smoke: soft sprites that billow out, slow down, rise and curl. Each shot also heats the barrel,
// and a hot barrel trails a thin wisp from the muzzle that follows the gun for a few seconds.
let smoke = [], smokeHeat = 0, puffImg = null, marks = [], popups = [];
function puffSprite(){
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(236,230,220,1)'); gr.addColorStop(.45, 'rgba(222,214,202,.42)'); gr.addColorStop(1, 'rgba(210,200,188,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return c;
}
function smokeAt(x, y, vx, vy, r, grow, max, a){
  smoke.push({x, y, vx, vy, r, grow, life: 0, max, a, ph: rand(0, 7)});
  if (smoke.length > 420) smoke.splice(0, smoke.length - 420);
}
function stepSmoke(dt){
  for (let i = smoke.length - 1; i >= 0; i--) {
    const p = smoke[i]; p.life += dt;
    if (p.life > p.max) { smoke.splice(i, 1); continue; }
    const dr = Math.exp(-2.2 * dt); p.vx *= dr; p.vy = p.vy * dr - 38 * dt;
    p.vx += Math.sin(p.y * .018 + now * 1.3 + p.ph) * 34 * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.grow * dt; p.grow *= Math.exp(-.9 * dt);
  }
  if (smokeHeat > .04 && muzzle && !reveal) {        // the hot barrel
    smokeHeat = Math.max(0, smokeHeat - dt * .5);
    if (Math.random() < Math.min(1, smokeHeat * 30 * dt * 3)) {
      const m = project(muzzle, {});
      smokeAt(m.x + rand(-2, 2), m.y - 2, rand(-8, 8), rand(-55, -30), rand(2, 4), rand(12, 22), rand(1.4, 2.6), .07 * Math.min(1, smokeHeat));
    }
  }
  for (let i = marks.length - 1; i >= 0; i--) if ((marks[i].life += dt) > .32) marks.splice(i, 1);
  for (let i = popups.length - 1; i >= 0; i--) if ((popups[i].life += dt) > 1.1) popups.splice(i, 1);
  hurt = Math.max(0, hurt - dt * 2.5);
}
function drawSmoke(){
  for (const p of smoke) {
    const k = p.life / p.max;
    ctx.globalAlpha = p.a * Math.pow(1 - k, 1.5) * Math.min(1, p.life * 14);
    ctx.drawImage(puffImg, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
  }
  ctx.globalAlpha = 1;
}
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
// embers: what is left of a body as it burns away. They rise, drift and cool from white to red.
function burnAt(x, y, n, spreadX){
  for (let i = 0; i < n; i++) embers.push({x: x + rand(-spreadX, spreadX), y: y + rand(-6, 6), vx: rand(-60, 60), vy: rand(-220, -40), life: 0, max: rand(.6, 1.5), r: rand(.8, 2.2), ph: rand(0, 7)});
  if (embers.length > 1400) embers.splice(0, embers.length - 1400);
}
function stepEmbers(dt){
  const dr = Math.exp(-1.6 * dt);
  for (let i = embers.length - 1; i >= 0; i--) {
    const p = embers[i]; p.life += dt;
    if (p.life > p.max) { embers.splice(i, 1); continue; }
    p.vx = p.vx * dr + Math.sin(now * 3 + p.ph) * 90 * dt; p.vy = p.vy * dr - 140 * dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
  }
  for (let i = rings.length - 1; i >= 0; i--) if ((rings[i].life += dt) > rings[i].max) rings.splice(i, 1);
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
      if (h.e) hitEnemy(b, h);
      else if (h.c.alive) hitLetter(b, h.c);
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

  drawSmoke();
  // sparks and hot glows
  ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
  for (const g of glows) {
    const k = 1 - g.life / g.max, gr = ctx.createRadialGradient(g.x, g.y, 0, g.x, g.y, g.r);
    gr.addColorStop(0, `rgba(255,240,210,${.9 * k})`); gr.addColorStop(.25, `rgba(255,170,70,${.45 * k})`); gr.addColorStop(1, 'rgba(255,90,20,0)');
    ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(g.x, g.y, g.r, 0, 7); ctx.fill();
  }
  for (const p of embers) {
    const k = 1 - p.life / p.max;
    ctx.fillStyle = k > .7 ? '#fff1d0' : k > .4 ? '#ffb347' : '#ff4a1c';
    ctx.globalAlpha = Math.min(1, k * 1.8);
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (.6 + k * .6), 0, 7); ctx.fill();
  }
  for (const g of rings) {                            // kill shockwave
    const k = g.life / g.max, e = 1 - Math.pow(1 - k, 3);
    ctx.globalAlpha = (1 - k) * .8; ctx.strokeStyle = '#ffb36a'; ctx.lineWidth = 3 * (1 - k) + .5;
    ctx.beginPath(); ctx.arc(g.x, g.y, 12 + g.r * e, 0, 7); ctx.stroke();
  }
  for (const b of ebullets) {                         // incoming tracers
    const t = Math.min(b.t, b.len), hx = b.x0 + b.dx * t, hy = b.y0 + b.dy * t, tail = Math.min(t, 140);
    ctx.globalAlpha = .95; ctx.strokeStyle = '#ff6a3a'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(hx - b.dx * tail, hy - b.dy * tail); ctx.lineTo(hx, hy); ctx.stroke();
  }
  if (od.on) {                                        // the gun running hot
    const c = project(rig, {}), left = od.end - now, flick = left < 3 && Math.sin(now * 40) < 0 ? .35 : 1;
    const r = clamp(W * .14, 160, 300), a = (.22 + od.heat * .25 + Math.sin(now * 9) * .05) * flick;
    const gr = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, r);
    gr.addColorStop(0, `rgba(255,120,50,${a})`); gr.addColorStop(.5, `rgba(255,60,20,${a * .4})`); gr.addColorStop(1, 'rgba(255,40,10,0)');
    ctx.globalAlpha = 1; ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  for (const p of sparks) {
    const k = 1 - p.life / p.max;
    ctx.strokeStyle = k > .65 ? '#fff6e0' : k > .35 ? '#ffc35a' : '#ff6a22';
    ctx.globalAlpha = Math.min(1, k * 1.6); ctx.lineWidth = p.w;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * .016, p.y - p.vy * .016); ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  if (glare > 0) { ctx.fillStyle = `rgba(255,214,160,${glare * .16})`; ctx.fillRect(0, 0, W, H); }
  if (hurt > 0) {                                     // being shot at: the edges flash red
    const gr = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .35, W / 2, H / 2, Math.max(W, H) * .75);
    gr.addColorStop(0, 'rgba(200,20,10,0)'); gr.addColorStop(1, `rgba(200,20,10,${hurt * .4})`);
    ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
  }
  ctx.lineCap = 'round';
  for (const m of marks) {                            // hit markers: white for a hit, red for a kill
    const k = m.life / .32, s = (m.kill ? 13 : 9) * (1 + (1 - k) * .4), g = 5;
    ctx.globalAlpha = 1 - k * k; ctx.strokeStyle = m.kill ? '#ff3b2a' : '#fff'; ctx.lineWidth = m.kill ? 2.6 : 2;
    ctx.beginPath();
    for (const [ax, ay] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { ctx.moveTo(m.x + ax * g, m.y + ay * g); ctx.lineTo(m.x + ax * s, m.y + ay * s); }
    ctx.stroke();
  }
  ctx.textAlign = 'center'; ctx.font = '600 15px Geist, system-ui, sans-serif';
  for (const p of popups) {
    const k = p.life / 1.1;
    ctx.globalAlpha = k < .7 ? 1 : 1 - (k - .7) / .3; ctx.fillStyle = p.text === 'Headshot' ? '#ff5a3c' : '#f3e9d8';
    ctx.fillText(p.text, p.x, p.y - k * 40);
  }
  ctx.textAlign = 'left'; ctx.globalAlpha = 1;
  if (od.on) {                                        // warm edges while it lasts
    const gr = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .4, W / 2, H / 2, Math.max(W, H) * .8);
    gr.addColorStop(0, 'rgba(255,80,20,0)'); gr.addColorStop(1, `rgba(255,80,20,${.16 + Math.sin(now * 6) * .04})`);
    ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
  }
  if (streak.banner) {
    const B = streak.banner, k = (now - B.t) / 1.5;
    if (k >= 1) streak.banner = null;
    else {
      const sc = k < .1 ? lerp(1.7, 1, easeOut(k / .1)) : 1;
      ctx.save(); ctx.translate(W / 2, H * .2); ctx.scale(sc, sc); ctx.textAlign = 'center';
      ctx.globalAlpha = k < .75 ? 1 : 1 - (k - .75) / .25;
      ctx.font = '700 48px Geist, system-ui, sans-serif'; ctx.shadowColor = 'rgba(255,70,30,.85)'; ctx.shadowBlur = 28;
      ctx.fillStyle = '#ff5a3c'; ctx.fillText(B.text.toUpperCase(), 0, 0);
      ctx.shadowBlur = 0; ctx.font = '600 16px Geist, system-ui, sans-serif'; ctx.fillStyle = '#f3e9d8'; ctx.fillText(B.sub, 0, 30);
      ctx.restore(); ctx.globalAlpha = 1; ctx.textAlign = 'left';
    }
  }

  if (!mouse.in) return;
  const mx = mouse.x, my = mouse.y, ink = 'rgba(255,246,232,';
  if (grab || hover) {     // hand cursor: open ring over something you can grab, filled while holding
    ctx.strokeStyle = ink + '.85)'; ctx.lineWidth = 1.5;
    ctx.fillStyle = grab ? ink + '.16)' : ink + '.05)';
    ctx.beginPath(); ctx.arc(mx, my, grab ? 11 : 15, 0, 7); ctx.fill(); ctx.stroke();
    const label = grab ? '' : hover === 'slide' ? 'Pull back' : hover === 'gun' ? 'Take it' : 'Grab';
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
  for (let i = 0; bodies.length > 40 && i < bodies.length; i++) if (bodies[i].kind !== 'mag') { scene.remove(bodies[i].m); bodies.splice(i, 1); }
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
      if (!od.on || Math.random() < .3) S.casing(i2, b.kind === 'round' ? .7 : 1);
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
      const cb = od.on ? CYC_B * .7 : CYC_B, cf = od.on ? CYC_F * .7 : CYC_F;
      gun.x = gun.ct < cb ? easeOut(gun.ct / cb) : 1 - easeIn(clamp((gun.ct - cb) / cf, 0, 1));
      if (gun.ct >= cb && !gun.peak) { gun.peak = true; gun.feedReady = true; if (gun.spent) { gun.spent = false; eject(false); } gun.hammer = 1; }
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
      if (!held && !od.on && px >= .92 && gun.x < .92 && gun.feedReady && gun.magIn && gun.magAmmo === 0) {
        gun.locked = true; gun.x = .92; gun.v = 0; gun.feedReady = false; gun.cycling = false; gun.queued = -1;
        S.lockBack(); rec.vx += 1.2; shake = Math.max(shake, .35); updateHud();
        const r = project(slideB, {}); spark(r.x, r.y, 10, -Math.PI / 2, 1.2, 120, 450);
        continue;
      }
      if (px >= .55 && gun.x < .55 && gun.feedReady && gun.magIn && gun.magAmmo > 0 && !od.on) {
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
  rig.scale.setScalar(len / gunLen); rig.userData.scale = len / gunLen;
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
      <p class="rg-hint off" aria-live="polite"></p>
      <div class="rg-kills"><b>0</b><span>down</span></div>
      <div class="rg-od"><span>Overdrive</span><i><b></b></i><em>30</em></div>
      <div class="rg-ammo"><b>0</b><span class="rg-ch"></span><i class="rg-pips"></i></div>
      <p class="rg-credit">9 mm by Slava Zemlyanik · Enemy by DJMaesen, CC BY 4.0</p>
    </div>`;
  document.body.append(root);
  [pileCv, cv3, cv2] = root.querySelectorAll('canvas');
  ctx = cv2.getContext('2d'); pctx = pileCv.getContext('2d');
  ammoEl = root.querySelector('.rg-ammo b'); chamberEl = root.querySelector('.rg-ch'); pipsEl = root.querySelector('.rg-pips'); hintEl = root.querySelector('.rg-hint'); killsEl = root.querySelector('.rg-kills b'); odEl = root.querySelector('.rg-od');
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
  od.light = new THREE.PointLight(0xff4a18, 0, 0, 2); scene.add(od.light);

  const [gltf] = await Promise.all([gltfP, EN.load()]);
  puffImg = puffSprite();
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
  squad = EN.createSquad({
    scene, camera, project: projectV,
    groundY: () => -camera.position.z * tanHalf,
    viewH: z => 2 * (camera.position.z - z) * tanHalf,
    screenX: (sx, z) => (sx * 2 - 1) * (camera.position.z - z) * tanHalf * camera.aspect,
    fx: {
      enemyShot(x, y, e){
        const ang = Math.atan2(H * .5 - y, W * .8 - x);
        flashes.push({x, y, ang, t: now, s: rand(.4, .6), spikes: [[0, rand(50, 70), 7], [-1.1, 14, 4], [1.1, 14, 4]]});
        spark(x, y, 6, ang, .5, 200, 700, .5); glow(x, y, 60, .07);
        smokeAt(x, y, Math.cos(ang) * 120, -20, 4, 50, 1.2, .2);
        S.enemyShot(x / W * 2 - 1, 1 + (-e.z - 4) / 12);
        hurt = Math.min(1, hurt + .7); shake = Math.max(shake, .35);
        const tx = rand(W * .45, W * 1.02), ty = rand(H * .12, H * .95), L = Math.hypot(tx - x, ty - y) || 1;
        ebullets.push({x0: x, y0: y, dx: (tx - x) / L, dy: (ty - y) / L, len: L, t: 0});
      },
      land(x, y, e){
        S.thud(.9); shake = Math.max(shake, .3);
        for (let i = 0; i < 10; i++) { const s = i % 2 ? 1 : -1; smokeAt(x + s * rand(10, 40), y - rand(0, 8), s * rand(60, 260), rand(-60, -10), rand(6, 12), rand(40, 80), rand(.6, 1.2), .22); }
      },
      bodyFall(e, k = 1){
        S.thud(.7 * k); shake = Math.max(shake, .3 * k);
        const p = projectV(e.hips.getWorldPosition(new THREE.Vector3()), {});
        for (let i = 0; i < 10; i++) smokeAt(p.x + rand(-50, 50), p.y + rand(0, 20), rand(-160, 160), rand(-60, -10), rand(6, 12), rand(40, 80), rand(.7, 1.4), .2);
      },
      burn(e){                    // the body burns away: embers off every bone, a puff of ash, a crackle
        S.burn();
        const v = new THREE.Vector3(), p = {};
        e.root.updateMatrixWorld(true);
        e.bones.forEach((b, i) => { if (i % 2) return; projectV(b.getWorldPosition(v), p); burnAt(p.x, p.y, 4, 6); });
        projectV(e.hips.getWorldPosition(v), p);
        glow(p.x, p.y, 120, .25);
        for (let i = 0; i < 8; i++) smokeAt(p.x + rand(-40, 40), p.y + rand(-30, 10), rand(-40, 40), rand(-90, -30), rand(8, 14), rand(30, 60), rand(1, 1.8), .16);
      }
    }
  });
  // warm up the shaders for everything that appears later, so nothing stalls mid-fight
  const ghost = squad.spawn(); ghost.root.position.set(0, -50, 0);
  const warmup = [makeMag(0), new THREE.Mesh(casingGeo, casingMat), new THREE.Mesh(tipGeo, tipMat)];
  warmup.slice(1).forEach(m => scene.add(m));
  try { await renderer.compileAsync(scene, camera); } catch (e) { renderer.compile(scene, camera); }
  renderer.render(scene, camera);
  warmup.forEach(m => scene.remove(m));
  squad.clear();
  if (/rgdebug/.test(location.search)) window.__rg = {P, magG, gun, rig, pick: () => pickAt(), mouse, squad: () => squad, proj: v => projectV(v, {}), at: {mag: () => loose && project(loose.g, {}), mouth: () => project(magG, {}), slide: () => project(slideA, {})}};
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
function sealBox(){
  const s = document.querySelector('#hero .seal'); if (!s) return null;
  const r = s.getBoundingClientRect(); return r.width ? {x: r.left - 14, y: r.top - 14, w: r.width + 28, h: r.height + 28} : null;
}
function overdrive(){
  if (od.on || !active || leaving) return;
  od.on = true; od.end = now + OD_TIME; od.heat = 0;
  gun.locked = false;
  if (!od.mats) { od.mats = []; rig.traverse(o => { if (o.isMesh && o.material.emissive && !od.mats.some(m => m[0] === o.material)) od.mats.push([o.material, o.material.emissive.clone(), o.material.emissiveIntensity]); }); }
  root.classList.add('od'); document.documentElement.classList.add('rg-od-on');
  S.odOn(); freeze = .1; shake = 1; punch = .8; glare = 1.6;
  const b = sealBox(), c = project(rig, {});
  if (b) { const x = b.x + b.w / 2, y = b.y + b.h / 2; rings.push({x, y, life: 0, max: .7, r: 260}); spark(x, y, 40, 0, Math.PI, 200, 1000); glow(x, y, 180, .3); burnAt(x, y, 40, 20); }
  rings.push({x: c.x, y: c.y, life: 0, max: .6, r: 220});
  streak.banner = {t: now, text: 'Overdrive', sub: 'Full auto · unlimited ammo · 30 s'};
  updateHud();
}
function overdriveEnd(quiet){
  if (!od.on) return;
  od.on = false; trigHeld = false;
  if (od.mats) od.mats.forEach(([m, e, i]) => { m.emissive.copy(e); m.emissiveIntensity = i; });
  od.light.intensity = 0;
  root.classList.remove('od'); document.documentElement.classList.remove('rg-od-on');
  if (quiet) return;
  S.odOff();
  if (gun.magIn && gun.magAmmo > 0 && !gun.chambered) { gun.magAmmo--; gun.chambered = true; }   // it hands you back a loaded gun
  updateHud();
}
function stepOverdrive(dt){
  if (!od.on) return;
  const left = od.end - now;
  if (left <= 0) return overdriveEnd();
  od.heat = Math.max(0, od.heat - dt * .6);
  const flick = left < 3 && Math.sin(now * 40) < 0 ? .3 : 1, pulse = (.7 + Math.sin(now * 9) * .3) * flick;
  od.mats.forEach(([m]) => { m.emissive.setRGB(1, .3, .08); m.emissiveIntensity = (.35 + od.heat * .9) * pulse; });
  muzzle.getWorldPosition(od.light.position); od.light.position.z += 1.2; od.light.intensity = (14 + od.heat * 30) * pulse;
  if (Math.random() < dt * (20 + od.heat * 40)) {     // heat shimmering off the gun
    const a = project(muzzle, {}), b = project(breech, {}), k = Math.random();
    burnAt(lerp(a.x, b.x, k), lerp(a.y, b.y, k) - 6, 1, 4);
  }
  odEl.querySelector('b').style.transform = `scaleX(${(left / OD_TIME).toFixed(3)})`;
  odEl.querySelector('em').textContent = Math.ceil(left);
  if (trigHeld && !grab && !reveal) fire();           // full auto: keep pulling while the button is down
}
function press(){
  if (!active || leaving || gun.enter > .02) return;
  if (reveal) { if (reveal.phase === 'wait' && nearGun()) takeGun(); return; }
  const sb = sealBox();
  if (!od.on && sb && mouse.x > sb.x && mouse.x < sb.x + sb.w && mouse.y > sb.y && mouse.y < sb.y + sb.h) { overdrive(); return; }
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
  } else { trigHeld = true; fire(); }
}
function release(){
  trigHeld = false;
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
  if (od.on) { gun.locked = false; if (gun.x <= .02) gun.chambered = true; }   // overdrive: there is always another round
  if (gun.x > .02 || gun.locked) return;                   // out of battery: the trigger is disconnected
  const da = gun.hammer < 1;                               // hammer down: a longer, heavier double-action pull
  gun.trig = 1; tween(da ? .2 : .12, e => gun.trig = 1 - e, easeOut, .04);
  if (!gun.chambered) { gun.hammer = 0; S.dry(); return; }
  gun.chambered = false; gun.spent = true; gun.hammer = 0; gun.cycling = true; gun.peak = false; gun.ct = 0; gun.queued = -1;
  rig.updateMatrixWorld(true);
  const r = barrelRay({});                                 // the bullet goes where the barrel points, not to the mouse
  if (od.on) {                                             // full auto sprays a little and kicks less per round
    const j = rand(-.03, .03), c = Math.cos(j), sn = Math.sin(j), dx = r.dx * c - r.dy * sn; r.dy = r.dx * sn + r.dy * c; r.dx = dx;
    rec.vr -= 8 + rand(0, 3); rec.vx += 3; od.heat = Math.min(1, od.heat + .06);
    shake = Math.max(shake, .55); spread = 1; punch = .35; glare = .6;
  } else {
    rec.vr -= 17 + rand(0, 4); rec.vx += 6;
    shake = Math.max(shake, .8); spread = 1; punch = .55; glare = 1;
  }
  S.shot(od.on); updateHud();
  const len = edgeT(r.x0, r.y0, r.dx, r.dy);
  // the men stand between you and the page, so anyone on the line takes the round before the letters do
  const eh = squad && squad.hitTest(r.x0, r.y0, r.dx, r.dy, len), hits = eh ? [eh] : rayHits(r.x0, r.y0, r.dx, r.dy, len);
  if (!od.on) {                                            // shooting the seal works too
    const sb = sealBox(), first = hits.length ? hits[0].t : len;
    if (sb) {
      let t0 = 0, t1 = first;
      for (const [o, d, lo, w] of [[r.x0, r.dx, sb.x, sb.w], [r.y0, r.dy, sb.y, sb.h]]) {
        if (Math.abs(d) < 1e-6) { if (o < lo || o > lo + w) t0 = t1 + 1; continue; }
        let a = (lo - o) / d, b = (lo + w - o) / d; if (a > b) [a, b] = [b, a];
        t0 = Math.max(t0, a); t1 = Math.min(t1, b);
      }
      if (t0 <= t1) setTimeout(overdrive, t0 / 9);
    }
  }
  bullets.push({x0: r.x0, y0: r.y0, dx: r.dx, dy: r.dy, len, t: 0, speed: 9000, power: 4, hits});
  if (!steps.fired) { steps.fired = true; wave.on = true; wave.next = now + 1.8; steps.wave = now + 1.8; }
  const ang = Math.atan2(r.dy, r.dx);
  flashes.push({x: r.x0, y: r.y0, ang, t: now, s: rand(1.05, 1.35),
    spikes: [[0, rand(80, 120), 11], [rand(-.25, -.12), rand(40, 60), 6], [rand(.12, .25), rand(40, 60), 6], [-1.1, rand(20, 32), 6], [1.1, rand(20, 32), 6]]});
  spark(r.x0, r.y0, 18, ang, .35, 400, 1300, .7);
  glow(r.x0, r.y0, 150, .09);
  muzzle.getWorldPosition(flashLight.position); flashLight.position.z += .4; flashLight.intensity = 60;
  // the blast cloud rolls out of the muzzle, a little puffs out of the ejection port, the barrel heats up
  for (let i = 0; i < 11; i++) {
    const d = rand(0, 1), sp = lerp(520, 60, d) * rand(.7, 1.2), a = ang + rand(-.35, .35) * (1 - d * .5);
    smokeAt(r.x0 + r.dx * d * 30, r.y0 + r.dy * d * 30, Math.cos(a) * sp, Math.sin(a) * sp - 20, rand(6, 12), rand(60, 130), rand(1.1, 2.2), rand(.2, .32));
  }
  const pp = project(port, {});
  for (let i = 0; i < 3; i++) smokeAt(pp.x + rand(-4, 4), pp.y, rand(-30, 30), rand(-90, -40), rand(3, 6), rand(30, 50), rand(.9, 1.6), .16);
  smokeHeat = Math.min(5, smokeHeat + 1);
}

// ---------------------------------------------------------------- HUD
function updateHud(){
  if (od.on) {
    ammoEl.textContent = '∞'; chamberEl.textContent = 'overdrive';
    [...pipsEl.children].forEach(p => p.classList.add('on')); root.classList.remove('empty'); return;
  }
  ammoEl.textContent = gun.magAmmo + (gun.chambered ? 1 : 0);
  chamberEl.textContent = gun.magIn ? (gun.chambered ? 'in mag + 1 chambered' : 'in mag, chamber empty') : 'no magazine';
  [...pipsEl.children].forEach((p, i) => p.classList.toggle('on', gun.magIn && i < gun.magAmmo));
  root.classList.toggle('empty', !gun.chambered && gun.magAmmo === 0);
}
let lastHint = '';
// the instruction card: [badge, text]; the badge is the step number while you are learning the gun
function stateHint(){
  if (reveal) return reveal.phase === 'wait' ? ['2', 'Click the gun to take it'] : null;
  if (gun.enter > .02) return null;
  if (od.on) return ['∞', 'Overdrive. Hold the trigger down'];
  if (grab && grab.type === 'mag') return ['3', loose && loose.state === 'guided' ? 'Push it up until it clicks' : 'Bring it to the bottom of the grip'];
  if (grab && grab.type === 'slide') return ['4', gun.x > .93 ? 'Now let go' : 'Pull it all the way back'];
  if (!gun.magIn) return loose ? ['3', 'Drag the magazine up into the grip'] : null;
  if (gun.locked) return gun.magAmmo > 0 ? ['4', 'Pull the slide back and let it go'] : ['R', 'Empty. Press R to drop the magazine'];
  if (!gun.chambered && !gun.cycling) return gun.magAmmo > 0 ? ['4', 'Grab the slide, pull it all the way back, let go'] : ['R', 'Empty. Press R to drop the magazine'];
  if (!steps.fired) return ['5', 'Aim with your mouse. Click to shoot'];
  if (steps.wave && now - steps.wave < 4.5) return ['!', 'Enemies incoming. A headshot drops them in one'];
  return ['', 'R drops the magazine · Esc to leave'];
}

// ---------------------------------------------------------------- the reveal: the gun rises out of the case
const rvPos = new THREE.Vector3(), homePos = new THREE.Vector3();
function nearGun(){ const c = project(rig, {}); return Math.hypot(c.x - mouse.x, c.y - mouse.y) < Math.max(140, rig.scale.x * gunLen / kpx * .55); }
function takeGun(){
  reveal.phase = 'take'; reveal.k = 0; S.take(); hover = null;
}
function stepReveal(rdt){
  const R = reveal; R.t += rdt;
  const bt = portal.boxTop(), base = screenToWorld(bt.x, bt.y, rvPos, 0);
  const e = easeOut(clamp(R.t / 1.1, 0, 1));
  if (R.phase === 'rise' && R.t > 1.1) R.phase = 'wait';
  // out of the case: grows from inside it, rises, turns once and then hovers, turning gently
  const pos = base.clone().add(new THREE.Vector3(0, (-.04 + e * .26) * H * kpx + Math.sin(R.t * 2) * .012 * H * kpx * e, 0));
  const yaw = -.32 + (1 - e) * Math.PI * 2 + Math.sin(R.t * 1.1) * .4 * e;
  const sc = lerp(.25, 1.15, e);
  let k = 0;
  if (R.phase === 'take') {
    R.k += rdt / .55; k = R.k < .5 ? 4 * R.k ** 3 : 1 - Math.pow(-2 * Math.min(R.k, 1) + 2, 3) / 2;
  }
  homePos.copy(rig.position);
  rig.position.lerpVectors(pos, homePos, k);
  rig.rotation.set(lerp(.18, .1, k), lerp(yaw, -.32, k), 0);
  const s0 = rig.userData.scale; rig.scale.setScalar(s0 * lerp(sc, 1, k));
  aim.rotation.z = lerp(0, aim.rotation.z, k);
  if (R.phase === 'take' && R.k >= 1) {               // it's in your hand
    reveal = null; rig.scale.setScalar(s0); rig.rotation.set(.1, -.32, 0);
    root.classList.remove('intro'); portal.finish();
    S.slam(.7); shake = .5; punch = .4;
    clearTimeout(spawnTimer); spawnTimer = setTimeout(spawnMag, 350);
  }
}

// ---------------------------------------------------------------- loop
function frame(ms){
  raf = requestAnimationFrame(frame);
  now = ms / 1000; const rdt = Math.min(now - last || 0, 1 / 30); last = now;
  let dt = rdt;
  if (freeze > 0) { freeze -= rdt; dt = 0; }      // hit-stop: a few frames of stillness sell the impact
  else if (slow > 0) { slow -= rdt; dt *= .3; }    // a big streak drops into slow motion
  runTweens();
  const k = 240, d = 23;
  rec.vr += (-k * rec.r - d * rec.vr) * dt; rec.r += rec.vr * dt;
  rec.vx += (-k * rec.x - d * rec.vx) * dt; rec.x += rec.vx * dt;
  spread = Math.max(0, spread - dt * 5);

  // posture: aim at the cursor when ready to fire, otherwise hold the gun up for the hands to work
  const needsHands = !!reveal || !!grab || loose && loose.state === 'slap' || !od.on && (!gun.magIn || gun.locked || (!gun.chambered && !gun.cycling));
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
  rig.rotation.set(.1, -.32, gun.enter * .5);
  if (reveal) stepReveal(rdt);

  stepSlide(dt);
  stepLoose(dt);
  slideG.position.z = rear * gun.x * travel;
  hammerP.rotation.x = rear * .7 * Math.max(gun.hammer, clamp(gun.x / .35, 0, 1));
  triggerP.rotation.x = -rear * .32 * gun.trig;
  stopMesh.position.y = gun.locked ? .03 : 0;
  magMesh.visible = gun.magIn;
  flashLight.intensity *= Math.exp(-rdt * 45);
  glare = Math.max(0, glare - rdt * 9);

  // enemies drop in once you have fired your first shot, a few at a time, more as you drop them
  if (wave.on && squad && now > wave.next) {      // overdrive brings more of them, faster
    const target = Math.min(3 + Math.floor(kills / 3), 6) + (od.on ? 2 : 0);
    if (squad.alive() < target && squad.list.length < 10) { squad.spawn(); root.classList.add('fighting'); }
    wave.next = now + (od.on ? rand(.35, .8) : rand(.8, 1.7));
  }
  if (squad) squad.update(dt);

  shake = Math.max(0, shake - rdt * 4); punch = Math.max(0, punch - rdt * 5);
  const sh = RM ? 0 : shake * shake;
  camera.position.set((Math.random() - .5) * .05 * sh, (Math.random() - .5) * .05 * sh, 10 - punch * .12);
  root.style.transform = sh > .01 ? `translate(${((Math.random() - .5) * 8 * sh).toFixed(1)}px,${((Math.random() - .5) * 8 * sh).toFixed(1)}px)` : '';

  stepOverdrive(rdt);
  stepBullets(dt); stepEnemyBullets(dt); stepEmbers(dt); stepShards(dt); stepPuffs(dt); stepLetters(dt); stepBodies(dt); stepSparks(dt); stepSmoke(dt);
  if (reveal) hover = reveal.phase === 'wait' && nearGun() ? 'gun' : null;
  else if (!grab && !(gun.enter > .02)) hover = pickAt();
  renderer.render(scene, camera);
  if (pose < .5 && gun.enter < .02 && !reveal) {    // laser: from the muzzle down the barrel to whatever it touches
    const r = barrelRay(laser || {}), end = edgeT(r.x0, r.y0, r.dx, r.dy);
    const eh = squad && squad.hitTest(r.x0, r.y0, r.dx, r.dy, end);
    const t = eh ? eh.t : rayHits(r.x0, r.y0, r.dx, r.dy, end, true);
    r.x1 = r.x0 + r.dx * t; r.y1 = r.y0 + r.dy * t; laser = r;
  } else laser = null;
  draw2D();
  const h = stateHint(), hk = h ? h.join('|') : '';
  if (hk !== lastHint) {
    lastHint = hk;
    hintEl.classList.toggle('off', !h);
    if (h) { hintEl.innerHTML = (h[0] ? `<b>${h[0]}</b>` : '') + `<span>${h[1]}</span>`; hintEl.classList.toggle('alert', h[0] === '!' || h[0] === 'R'); hintEl.classList.remove('pop'); void hintEl.offsetWidth; hintEl.classList.add('pop'); }
  }
}

// ---------------------------------------------------------------- open / close
let lockedScroll = '';
export const isOpen = () => active || opening;
function unlockPage(){ document.documentElement.style.overflow = lockedScroll; }
// The intro (portal.js) is already playing when this is called: it covers the page, drops the case and
// waits for us. We load, tell it we are ready, and when the case bursts open the gun rises out of it.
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
    if (portal) { portal.setReady(); await portal.opened; }
  } catch (e) {
    opening = false; unlockPage();
    if (e && e.message === 'closed') return;        // left during the intro
    throw e;
  }
  opening = false;
  root.hidden = false; layout();
  root.style.opacity = '0'; requestAnimationFrame(() => requestAnimationFrame(() => root.style.opacity = ''));
  active = true; leaving = false; window.__rangeOpen = true;
  root.classList.remove('loading', 'leaving', 'fighting');
  root.classList.toggle('intro', !!portal);
  pctx.setTransform(1, 0, 0, 1, 0, 0); pctx.clearRect(0, 0, pileCv.width, pileCv.height);
  shards = []; puffs = []; bullets = []; flashes = []; sparks = []; glows = []; smoke = []; marks = []; popups = []; smokeHeat = 0; hurt = 0;
  embers = []; rings = []; ebullets = []; slow = 0; trigHeld = false; streak.n = 0; streak.banner = null; overdriveEnd(true);
  kills = 0; killsEl.textContent = '0'; steps.fired = false; steps.wave = 0; wave.on = false; squad.clear();
  splitText();
  Object.assign(gun, {x: 0, v: 0, hammer: 0, trig: 0, magIn: false, magAmmo: 0, chambered: false, spent: false, locked: false, feedReady: false, feeding: false, cycling: false, peak: false, ct: 0, queued: -1, enter: portal ? 0 : 1});
  rec.r = rec.vr = rec.x = rec.vx = 0; aimZ = -.1; aimV = 0; pose = 1; grab = null; hover = null; laser = null;
  rig.userData.scale = rig.scale.x;
  updateHud(); lastHint = ''; hintEl.textContent = '';
  last = performance.now() / 1000; cancelAnimationFrame(raf);
  if (portal) { reveal = {t: 0, phase: 'rise', k: 0}; raf = requestAnimationFrame(frame); return; }
  raf = requestAnimationFrame(frame);
  S.slam(.5);
  await tween(.6, e => gun.enter = 1 - e, easeOut);
  shake = .4; S.magHit(.4);
  spawnMag();
}
export async function close(){
  if (!active || leaving) return;
  leaving = true; grab = null; S.friction(0); clearTimeout(spawnTimer); wave.on = false; overdriveEnd(true);
  if (reveal) { reveal = null; rig.scale.setScalar(rig.userData.scale); portal && portal.finish(); }
  root.classList.add('leaving');
  await tween(.45, e => gun.enter = e, easeIn);
  active = false; window.__rangeOpen = false;
  if (portal) portal.leave();
  await new Promise(r => setTimeout(r, portal ? 520 : 0));   // the light comes back over the page first
  restoreText();
  for (const b of bodies) scene.remove(b.m); bodies.length = 0;
  if (loose) { scene.remove(loose.g); loose = null; }
  squad.clear();
  cancelAnimationFrame(raf); root.hidden = true; root.style.transform = '';
  unlockPage();
}
export function toggle(ac, gate){ return active ? close() : open(ac, gate); }
