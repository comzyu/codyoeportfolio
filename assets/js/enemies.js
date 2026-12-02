// Enemies for the range: masked gunmen who drop in, take cover by kneeling, run to new spots and shoot
// back. Model: "enemy" by DJMaesen (CC BY 4.0). Its one animation track holds every move back to back,
// so moves are cut out of it by time and cross-faded with two actions on the same clip.
// There is no death clip: a kill throws them back off their feet along the line of the shot,
// and once they are down they burn away into embers.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as skClone} from 'three/addons/utils/SkeletonUtils.js';

const enemyP = new GLTFLoader().loadAsync(new URL('../models/enemy.glb', import.meta.url).href);
enemyP.catch(() => {});

// [start, end] seconds in the track; looped moves wrap inside their range
const SEG = {idle: [.2, 2], aim: [3, 4.4], run: [6.55, 7.5], walk: [7.6, 10.4], drop: [10.5, 10.95], kneel: [10.95, 12.1], stand: [12.4, 13.8]};
const LOOP = {idle: 1, aim: 1, run: 1, walk: 1, kneel: 1, stand: 1};
const HEIGHT = 3.3;                  // world units, about 38% of the screen at the middle depth
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const v1 = new THREE.Vector3(), v2 = new THREE.Vector3();

let src = null, clipA = null, clipB = null, shadowTex = null;
export async function load(){
  if (src) return;
  const g = await enemyP;
  src = g.scene; clipA = g.animations[0]; clipB = clipA.clone();
  src.traverse(o => { if (o.isMesh) { o.frustumCulled = false; if (o.material) o.material.envMapIntensity = 1.2; } });
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(0,0,0,.65)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
  shadowTex = new THREE.CanvasTexture(c);
}

// ctx: {scene, camera, project(vec3, out), groundY(), screenX(sx, z), fx: {...}, sound: {...}}
export function createSquad(ctx){
  const list = [];

  function spawn(){
    const root = new THREE.Group(), model = skClone(src);
    model.scale.setScalar(HEIGHT / 184);
    root.add(model);
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.5, .7), new THREE.MeshBasicMaterial({map: shadowTex, transparent: true, depthWrite: false}));
    shadow.rotation.x = -Math.PI / 2; shadow.renderOrder = -1;
    ctx.scene.add(root, shadow);
    const bone = n => model.getObjectByName(n);
    const mixer = new THREE.AnimationMixer(model);
    const acts = [mixer.clipAction(clipA), mixer.clipAction(clipB)];
    acts.forEach(a => { a.play(); a.setEffectiveWeight(0); });
    // a spot not on top of anyone already there
    let z = 0, sx = 0;
    for (let k = 0; k < 12; k++) {
      z = rand(-14, -4); sx = rand(.08, .58);
      if (list.every(o => !o.alive || Math.abs(ctx.screenX(sx, z) - o.x) > 1.6)) break;
    }
    const bones = []; model.traverse(o => o.isBone && bones.push(o));
    const e = {
      root, model, shadow, bones, kv: new THREE.Vector3(), spin: 0, burn: 0, burning: false, shove: 0, shoveV: 0, mixer, acts, ci: 0, cur: {s: 'stand', t: 0}, prev: {s: 'stand', t: 0}, blend: 1, fadeDur: .2,
      head: bone('head_062'), neck: bone('neck_061'), hips: bone('hips_00'), lA: bone('L_ankle_03'), rA: bone('R_ankle_08'), gun: bone('slide'),
      x: ctx.screenX(sx, z), z, y: 0, vy: 0, yaw: 0, yawT: 0, state: 'fall', timer: 0, hp: 2, alive: true, tip: 0, tipV: 0, fade: 1,
      flinch: 0, flinchV: 0, goal: 0, shots: 0, mats: null
    };
    e.y = ctx.groundY() + ctx.viewH(z) * 1.2;     // starts above the top of the screen
    play(e, 'drop', 0); e.cur.t = 0; e.blend = 1;
    list.push(e);
    return e;
  }

  function play(e, s, fade = .22, t = 0){
    if (e.cur.s === s && fade) return;
    e.prev = e.cur; e.cur = {s, t}; e.ci ^= 1; e.blend = fade ? 0 : 1; e.fadeDur = fade || .001;
  }
  const segTime = (p) => {
    const [a, b] = SEG[p.s];
    return LOOP[p.s] ? a + ((p.t % (b - a)) + (b - a)) % (b - a) : Math.min(a + p.t, b - .001);
  };

  function decide(e){
    const r = Math.random();
    if (r < .45) {                   // stand and shoot
      e.state = 'aim'; e.timer = rand(.4, .9); e.shots = 2 + (Math.random() < .5); play(e, 'stand');
    } else if (r < .72) {            // sprint to another spot
      const nx = ctx.screenX(rand(.06, .6), e.z);
      e.goal = nx; e.state = 'run'; e.yawT = Math.sign(nx - e.x) * Math.PI / 2; play(e, 'run', .18);
    } else {                         // drop to a knee and shoot from there
      e.state = 'kneelDown'; e.timer = .4; play(e, 'drop', .15);
    }
  }

  function fire(e){
    e.gun.getWorldPosition(v1);
    const p = ctx.project(v1, {});
    ctx.fx.enemyShot(p.x, p.y, e);
  }

  function update(dt){
    const gy = ctx.groundY();
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      e.cur.t += dt; e.prev.t += dt; e.blend = Math.min(1, e.blend + dt / e.fadeDur);
      // face the player (the camera) unless running
      if (e.state !== 'run' && e.alive) e.yawT = Math.atan2(-e.x, 10 - e.z) * .8;
      if (e.alive) e.yaw += (e.yawT - e.yaw) * (1 - Math.exp(-dt * 10));

      if (e.state === 'fall') {
        e.vy -= 34 * dt; e.y += e.vy * dt;
        if (e.y <= gy) {
          e.y = gy; e.vy = 0; e.state = 'landed'; e.timer = .55; play(e, 'drop', 0); e.cur.t = .12;
          const p = ctx.project(v1.set(e.x, gy, e.z), {}); ctx.fx.land(p.x, p.y, e);
        }
      } else if (e.state === 'landed') {
        if ((e.timer -= dt) <= 0) { play(e, 'kneel', .2); e.state = 'kneel'; e.timer = rand(.3, .6); e.shots = 2; }
      } else if (e.state === 'aim') {
        if ((e.timer -= dt) <= 0) {
          if (e.shots-- > 0) { fire(e); e.timer = rand(.18, .38); } else decide(e);
        }
      } else if (e.state === 'run') {
        const d = e.goal - e.x, step = 4.2 * dt * Math.sign(d);
        if (Math.abs(d) <= Math.abs(step)) { e.x = e.goal; e.state = 'aim'; e.timer = rand(.3, .7); e.shots = 2; play(e, 'stand', .25); }
        else e.x += step;
      } else if (e.state === 'kneelDown') {
        if ((e.timer -= dt) <= 0) { e.state = 'kneel'; e.timer = rand(.3, .7); e.shots = 2 + (Math.random() < .5); play(e, 'kneel', .15); }
      } else if (e.state === 'kneel') {
        if ((e.timer -= dt) <= 0) {
          if (e.shots-- > 0) { fire(e); e.timer = rand(.2, .42); } else { e.state = 'aim'; e.timer = rand(.3, .6); e.shots = 2; play(e, 'stand', .35); }
        }
      } else if (e.state === 'dead') {
        // thrown back along the shot: up, away and spinning, then skidding to a stop on the floor
        e.vy -= 30 * dt; e.y += e.vy * dt;
        if (e.y <= gy) {
          if (e.vy < -4) ctx.fx.bodyFall(e, clamp(-e.vy / 9, .4, 1.2));
          e.y = gy; e.vy = e.vy < -4 ? -e.vy * .22 : 0;
          const fr = Math.exp(-6 * dt); e.kv.x *= fr; e.kv.z *= fr; e.spin *= fr;
        }
        e.x += e.kv.x * dt; e.z += e.kv.z * dt; e.yaw += e.spin * dt;
        e.tipV += (e.tip > -1.35 ? 16 : 0) * dt; e.tip -= e.tipV * dt;
        if (e.tip <= -1.5) { e.tip = -1.5; e.tipV = 0; }
        if ((e.timer -= dt) <= 0) {
          if (!e.burning) {          // burn this one only: give it its own glowing, see-through copies
            e.burning = true; e.mats = [];
            e.model.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); o.material.transparent = true; e.mats.push(o.material); } });
            ctx.fx.burn(e);
          }
          e.burn = Math.min(1, e.burn + dt / .6);
          const glow = Math.sin(Math.PI * Math.min(1, e.burn * 1.6));
          e.mats.forEach(m => { m.opacity = 1 - Math.pow(e.burn, 1.4); if (m.emissive) { m.emissive.setRGB(1, .36, .1); m.emissiveIntensity = glow * 3.5; } });
          e.shadow.material.opacity = 1 - e.burn;
          if (e.burn >= 1) { ctx.scene.remove(e.root, e.shadow); e.mats.forEach(m => m.dispose()); e.shadow.geometry.dispose(); e.shadow.material.dispose(); list.splice(i, 1); continue; }
        }
      }

      // a hit knocks them back for a moment
      e.flinchV += (-120 * e.flinch - 16 * e.flinchV) * dt; e.flinch += e.flinchV * dt;
      e.shoveV += (-60 * e.shove - 12 * e.shoveV) * dt; e.shove += e.shoveV * dt;

      e.root.position.set(e.x + e.shove, e.y, e.z);
      e.root.rotation.set(e.tip - e.flinch * .35, e.yaw, 0, 'YXZ');
      e.shadow.position.set(e.x, gy + .01, e.z);
      const air = clamp((e.y - gy) / 3, 0, 1); e.shadow.scale.setScalar(1 - air * .6);
      if (!e.burning) e.shadow.material.opacity = 1 - air * .8;

      const A = e.acts[e.ci], B = e.acts[e.ci ^ 1];
      A.time = segTime(e.cur); B.time = segTime(e.prev);
      A.setEffectiveWeight(e.blend); B.setEffectiveWeight(1 - e.blend);
      e.mixer.update(0);
    }
  }

  // where a screen-space ray (from x0,y0 along dx,dy) meets an enemy: nearest first
  function hitTest(x0, y0, dx, dy, maxT){
    let best = null;
    const P = o => { o.getWorldPosition(v1); return ctx.project(v1, {}); };
    for (const e of list) {
      if (!e.alive || e.state === 'fall' && e.y > ctx.groundY() + 2) continue;
      e.root.updateMatrixWorld(true);
      const head = P(e.head), neck = P(e.neck), hips = P(e.hips), la = P(e.lA), ra = P(e.rA);
      const feet = {x: (la.x + ra.x) / 2, y: (la.y + ra.y) / 2};
      const hpx = Math.max(40, Math.hypot(head.x - feet.x, head.y - feet.y));
      const parts = [
        ['head', [head], hpx * .1],
        ['body', [neck, hips], hpx * .13],
        ['body', [hips, la], hpx * .065], ['body', [hips, ra], hpx * .065]
      ];
      for (const [part, pts, r] of parts) {
        const n = pts.length === 1 ? 1 : 8;
        for (let k = 0; k < n; k++) {
          const s = n === 1 ? 0 : k / (n - 1);
          const px = pts.length === 1 ? pts[0].x : pts[0].x + (pts[1].x - pts[0].x) * s;
          const py = pts.length === 1 ? pts[0].y : pts[0].y + (pts[1].y - pts[0].y) * s;
          const t = (px - x0) * dx + (py - y0) * dy;
          if (t < 0 || t > maxT) continue;
          const d = Math.abs((px - x0) * dy - (py - y0) * dx);
          if (d > r) continue;
          const tt = t - Math.sqrt(r * r - d * d);
          if (!best || tt < best.t || (part === 'head' && best.e === e && best.part !== 'head')) best = {e, part, t: tt};
        }
      }
    }
    return best;
  }

  // dir: the bullet's direction on screen, so the body goes the way the round pushed it
  function hit(e, part, dir = {x: 0, y: 0}){
    if (!e.alive) return false;
    const head = part === 'head';
    e.hp -= head ? 3 : 1;
    e.flinchV += head ? 9 : 6; e.shoveV += dir.x * 4;
    if (e.hp > 0) {
      if (e.state === 'aim' || e.state === 'kneel') e.timer += .35;   // it puts them off their shot
      return false;
    }
    const f = head ? 1.35 : 1;
    e.alive = false; e.state = 'dead'; e.timer = 1.05;
    e.kv.set(dir.x * rand(6, 9) * f, 0, -rand(5, 8) * f); e.vy = rand(5, 7) * f; e.y += .02;
    e.spin = rand(-5, 5) * f; e.tipV = head ? 10 : 7;
    play(e, 'drop', .06); e.cur.t = .05;
    return true;
  }

  function clear(){
    for (const e of list) { ctx.scene.remove(e.root, e.shadow); e.shadow.geometry.dispose(); e.shadow.material.dispose(); if (e.mats) e.mats.forEach(m => m.dispose()); }
    list.length = 0;
  }
  const alive = () => list.filter(e => e.alive).length;
  return {spawn, update, hitTest, hit, clear, alive, list};
}
