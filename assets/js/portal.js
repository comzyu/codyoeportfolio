// The trip into the range. Plays the instant the secret button is clicked, while three.js and the
// model load: a dark portal tears open from the button, the page falls away into a warp of light,
// then a flash drops you into the range (the site in its dark theme). Canvas 2D + WebAudio, no deps.
const MIN = 1.2;                      // seconds of travel, even when everything is already cached
const DARK = '#0c0b0a', LIGHT = '#F5F2EC';
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const rand = (a, b) => a + Math.random() * (b - a);

let cv, ctx, raf = 0, W = 0, H = 0, dpr = 1, t0 = 0, last = 0, mode = '', ox = 0, oy = 0, R = 0;
let stars = [], sparks = [], warp = 1, revealT = -1, onCovered, onRevealed, A = null, drone = null;
export let covered = Promise.resolve();

function canvas(){
  if (cv) return;
  cv = document.createElement('canvas');
  cv.setAttribute('aria-hidden', 'true');
  cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:80;pointer-events:none';
  document.body.append(cv); ctx = cv.getContext('2d');
  W = innerWidth; H = innerHeight; dpr = Math.min(devicePixelRatio || 1, W * H > 2e6 ? 1 : 1.5);
  cv.width = W * dpr; cv.height = H * dpr;
}
function done(){ cancelAnimationFrame(raf); cv && cv.remove(); cv = null; mode = ''; }

// ------------------------------------------------------------ sound
function out(){ const g = A.createGain(); g.connect(A.destination); return g; }
function noise(dur){
  const b = A.createBuffer(1, A.sampleRate * dur, A.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = A.createBufferSource(); s.buffer = b; return s;
}
function startDrone(){
  if (!A) return;
  const T = A.currentTime, g = out(), lp = A.createBiquadFilter();
  lp.type = 'lowpass'; lp.Q.value = 6; lp.frequency.setValueAtTime(120, T); lp.frequency.exponentialRampToValueAtTime(1400, T + 3);
  g.gain.setValueAtTime(0, T); g.gain.linearRampToValueAtTime(.16, T + .5);
  lp.connect(g);
  const osc = [55, 55.6, 82.4].map(f => { const o = A.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f, T); o.frequency.exponentialRampToValueAtTime(f * 2, T + 3); o.connect(lp); o.start(T); return o; });
  // the tear: a noise sweep rising as the portal opens
  const n = noise(1.2), bp = A.createBiquadFilter(), ng = out();
  bp.type = 'bandpass'; bp.Q.value = 1.4; bp.frequency.setValueAtTime(250, T); bp.frequency.exponentialRampToValueAtTime(4200, T + .65);
  ng.gain.setValueAtTime(0, T); ng.gain.linearRampToValueAtTime(.32, T + .45); ng.gain.exponentialRampToValueAtTime(.001, T + 1.1);
  n.connect(bp); bp.connect(ng); n.start(T); n.stop(T + 1.2);
  drone = {g, osc};
}
function boom(){
  if (!A) return;
  const T = A.currentTime;
  if (drone) { drone.g.gain.cancelScheduledValues(T); drone.g.gain.setTargetAtTime(0, T, .03); drone.osc.forEach(o => o.stop(T + .3)); drone = null; }
  const o = A.createOscillator(), g = out();
  o.frequency.setValueAtTime(95, T); o.frequency.exponentialRampToValueAtTime(28, T + .7);
  g.gain.setValueAtTime(.9, T); g.gain.exponentialRampToValueAtTime(.001, T + .8); o.connect(g); o.start(T); o.stop(T + .85);
  const n = noise(1), lp = A.createBiquadFilter(), ng = out();
  lp.type = 'lowpass'; lp.frequency.setValueAtTime(5000, T); lp.frequency.exponentialRampToValueAtTime(150, T + .8);
  ng.gain.setValueAtTime(.55, T); ng.gain.exponentialRampToValueAtTime(.001, T + .9); n.connect(lp); lp.connect(ng); n.start(T); n.stop(T + 1);
}
function whooshDown(){
  if (!A) return;
  const T = A.currentTime, n = noise(.8), bp = A.createBiquadFilter(), g = out();
  bp.type = 'bandpass'; bp.Q.value = 1.2; bp.frequency.setValueAtTime(3500, T); bp.frequency.exponentialRampToValueAtTime(180, T + .55);
  g.gain.setValueAtTime(0, T); g.gain.linearRampToValueAtTime(.25, T + .12); g.gain.exponentialRampToValueAtTime(.001, T + .7);
  n.connect(bp); bp.connect(g); n.start(T); n.stop(T + .8);
}

// ------------------------------------------------------------ enter
export function enter(btn, ac){
  A = ac || null;
  done(); canvas();
  const b = btn.getBoundingClientRect();
  ox = b.left + b.width / 2; oy = b.top + b.height / 2;
  R = Math.hypot(Math.max(ox, W - ox), Math.max(oy, H - oy)) + 40;
  stars = Array.from({length: 240}, () => ({x: rand(-1, 1), y: rand(-1, 1), z: rand(.05, 1)}));
  sparks = []; warp = 1; revealT = -1; mode = 'enter';
  covered = new Promise(r => onCovered = r);
  try { startDrone(); } catch (e) {}
  t0 = last = performance.now() / 1000;
  raf = requestAnimationFrame(frame);
}
// resolves at the flash, when the page has switched to the range
export function reveal(){
  return new Promise(r => { onRevealed = r; if (mode !== 'enter') r(); else revealT = 0; });
}
export function abort(){ done(); document.documentElement.classList.remove('in-range'); if (drone) boom(); }

function frame(ms){
  raf = requestAnimationFrame(frame);
  const now = ms / 1000, dt = Math.max(0, Math.min(now - last, 1 / 20)), t = Math.max(0, now - t0); last = Math.max(last, now);
  const cx = W / 2, cy = H * .46;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);

  if (mode === 'leave') {
    const e = ease(Math.min(t / .5, 1));
    if (t < .5) {
      ctx.fillStyle = LIGHT; ctx.beginPath(); ctx.arc(cx, cy, e * Math.hypot(W, H) * .6, 0, 7); ctx.fill();
    } else {
      if (document.documentElement.classList.contains('in-range')) document.documentElement.classList.remove('in-range');
      const f = Math.min((t - .5) / .35, 1);
      ctx.globalAlpha = 1 - f; ctx.fillStyle = LIGHT; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
      if (f >= 1) { done(); onCovered && onCovered(); }
    }
    return;
  }

  // the portal tears open from the button
  const open = ease(Math.min(t / .62, 1)), r = open * R;
  if (t >= .62 && onCovered) { onCovered(); onCovered = null; }
  ctx.fillStyle = DARK; ctx.beginPath(); ctx.arc(ox, oy, Math.max(r, .1), 0, 7); ctx.fill();

  // warp: stars stream past toward you, faster and longer the further in you are
  if (revealT >= 0 && t >= MIN) revealT += dt;
  const rv = revealT > 0 ? revealT : 0;
  warp += ((rv > 0 ? 9 : 1 + Math.min(t, 3) * .9) - warp) * Math.min(1, dt * 4);
  ctx.save(); ctx.beginPath(); ctx.arc(ox, oy, Math.max(r - 2, .1), 0, 7); ctx.clip();
  ctx.lineCap = 'round';
  const K = Math.min(W, H) * .5, sp = .32 * warp;
  for (const s of stars) {
    const pz = s.z; s.z -= sp * dt;
    if (s.z <= .02) { s.x = rand(-1, 1); s.y = rand(-1, 1); s.z = 1; continue; }
    const x1 = cx + s.x / s.z * K, y1 = cy + s.y / s.z * K, tz = Math.min(pz + sp * .05 * (1 + warp * .4), 1);
    const x0 = cx + s.x / tz * K, y0 = cy + s.y / tz * K, k = 1 - s.z;
    ctx.globalAlpha = Math.min(1, k * 1.4) * Math.min(1, t * 2);
    ctx.strokeStyle = k > .7 ? '#fff6e6' : k > .4 ? '#ffd08a' : '#c98a4a';
    ctx.lineWidth = .4 + k * 2.4;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // the core: a warm glow at the vanishing point that breathes while you travel
  const pulse = .5 + .5 * Math.sin(t * 5), gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, K * (.35 + rv * 3));
  gr.addColorStop(0, `rgba(255,236,200,${.18 + pulse * .08 + rv * 2})`); gr.addColorStop(1, 'rgba(255,170,80,0)');
  ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
  if (t > .7 && rv === 0) {
    ctx.globalAlpha = Math.min(1, (t - .7) * 2) * (.55 + pulse * .25);
    ctx.font = '500 13px Geist, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#f3e6d2';
    ctx.fillText('Entering the range', cx, H - 48); ctx.globalAlpha = 1;
  }
  ctx.restore();

  // the rim of the tear: a hot edge that throws sparks while it grows
  if (open < 1) {
    ctx.strokeStyle = 'rgba(255,170,80,.25)'; ctx.lineWidth = 14; ctx.beginPath(); ctx.arc(ox, oy, r, 0, 7); ctx.stroke();
    ctx.strokeStyle = '#ffe7c2'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(ox, oy, r, 0, 7); ctx.stroke();
    for (let i = 0; i < 6; i++) {
      const a = rand(0, Math.PI * 2), v = rand(200, 700);
      sparks.push({x: ox + Math.cos(a) * r, y: oy + Math.sin(a) * r, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: rand(.2, .5)});
    }
  }
  ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
  for (let i = sparks.length - 1; i >= 0; i--) {
    const p = sparks[i]; p.life += dt;
    if (p.life > p.max) { sparks.splice(i, 1); continue; }
    p.vy += 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    const k = 1 - p.life / p.max;
    ctx.strokeStyle = k > .6 ? '#fff4dc' : k > .3 ? '#ffb347' : '#e0602a'; ctx.globalAlpha = k; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * .02, p.y - p.vy * .02); ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;

  // arrival: everything rushes in, a white-out, and you are there
  if (rv > 0) {
    const f = rv < .22 ? Math.pow(rv / .22, 2) : Math.max(0, 1 - (rv - .22) / .45);
    if (rv >= .22 && onRevealed) {
      document.documentElement.classList.add('in-range');
      try { boom(); } catch (e) {}
      onRevealed(); onRevealed = null;
    }
    if (rv >= .22) { ctx.globalAlpha = Math.max(0, 1 - (rv - .22) / .3); ctx.fillStyle = DARK; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
    ctx.globalAlpha = f; ctx.fillStyle = '#fff4e2'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
    if (rv > .7) done();
  }
}

// ------------------------------------------------------------ leave
export function leave(){
  done(); canvas();
  mode = 'leave'; t0 = last = performance.now() / 1000;
  try { whooshDown(); } catch (e) {}
  raf = requestAnimationFrame(frame);
  return new Promise(r => onCovered = r);
}
