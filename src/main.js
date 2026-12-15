// SHERU BHAI: BHAUKAAL NAGAR — director integration layer.
// Wires every module (see CONTRACT.md). Workers own their modules; main owns boot, loop, dispatch, save.
import * as THREE from 'three';
import { S, on, emit, addBhaukaal, healPlayer } from './core/state.js';
import { Input, initInput, clearFrameEdges } from './core/input.js';
import { initLoader, placeModel, loadModel } from './core/loader.js';
import { initEnvironment, applyQuality, updateEnvironment } from './world/environment.js';
import { buildCity } from './world/city.js';
import { PlayerController } from './player/controller.js';
import { VehicleManager } from './vehicles/vehicles.js';
import { Crowd } from './npc/crowd.js';
import { MissionRunner } from './missions/missions.js';
import { DialogueRunner } from './ui/dialogue.js';
import { Hud } from './ui/hud.js';
import { audio } from './audio/audio.js';
import { Fx } from './fx/fx.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
if (['low', 'medium', 'high'].includes(params.get('quality'))) S.quality = params.get('quality');
const SAVE_KEY = 'sheru-bhai-v1';
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ money: S.money, missionIdx: S.missionIdx, samosas: S.samosas, flags: S.flags })); } catch {}
  }, 250);
}
function loadSave() {
  try {
    const d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    if (!d) return;
    S.money = d.money ?? S.money; S.missionIdx = d.missionIdx ?? 0; S.samosas = d.samosas ?? 0; S.flags = d.flags ?? {};
  } catch {}
}

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
} catch (e) {
  const t = document.getElementById('loading-text');
  if (t) t.textContent = 'WebGL nahi chala: ' + e.message + ' — Chrome me Hardware Acceleration ON karke hard-refresh (Ctrl+F5) karo.';
  throw e;
}
renderer.domElement.addEventListener('webglcontextlost', (ev) => {
  ev.preventDefault();
  const t = document.getElementById('loading-text');
  if (t) t.textContent = 'Graphics band ho gaya (GPU memory). Page reload karo — agar baar-baar ho to Quality: Low select karo.';
  const b = document.getElementById('btn-play'); if (b) b.disabled = true;
});
renderer.setSize(innerWidth, innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
$('app').appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.1, 2000);
camera.position.set(0, 22, 55);
initLoader();
initInput(renderer.domElement);
initEnvironment({ scene, renderer });
// Auto-perf: integrated/shared GPUs (Intel UHD/HD, Iris, Apple, SwiftShader) get Low by default
// (no shadows, 1x pixels) — High/Medium reliably OOM-crashes integrated GPUs on this scene.
// URL ?quality=... or the menu buttons still override.
if (!params.has('quality')) {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.VERSION) || '');
    if (/intel|uhd|hd graphics|iris|apple|swiftshader|llvmpipe|basic render/i.test(gpu)) S.quality = 'low';
  } catch {}
}
applyQuality({ scene, renderer }, S.quality);

const targets = [];
const ctx = {
  scene, camera, renderer, placeModel, loadModel,
  colliders: [], pois: {}, targets,
  fx: null, audio, hud: null, crowd: null, vehicles: null, player: null, missions: null, dialogue: null,
  getPlayerPos: () => focusPos(),
};
function focusObj() {
  if (S.mode === 'driving' && ctx.vehicles?.driving) return ctx.vehicles.driving.group || ctx.vehicles.driving;
  return ctx.player?.group;
}
function focusPos() {
  const o = focusObj();
  return o ? o.position : new THREE.Vector3(0, 0, 28);
}

async function bootGallery() {
  $('menu-overlay').classList.add('hidden');
  const { buildGallery, galleryCamForRow } = await import('./debug/gallery.js');
  const res = await buildGallery(ctx);
  console.log('[gallery]', res);
  const row = parseInt(params.get('row') || '0', 10);
  const cam = galleryCamForRow(row);
  if (params.has('cam')) {
    const [x, y, z, tx, ty, tz] = params.get('cam').split(',').map(Number);
    camera.position.set(x, y, z); camera.lookAt(tx, ty, tz);
  } else {
    camera.position.set(...cam.pos); camera.lookAt(...cam.look);
  }
  const t0 = performance.now();
  (function loop() {
    requestAnimationFrame(loop);
    try { updateEnvironment(0.016, (performance.now() - t0) / 1000); } catch {}
    renderer.render(scene, camera);
  })();
  window.__gameReady = true;
}

async function boot() {
  loadSave();
  const bar = $('loading-bar'), txt = $('loading-text');
  const step = (p, t) => { if (bar) bar.style.width = `${Math.round(p * 100)}%`; if (txt) txt.textContent = t; };

  ctx.fx = new Fx(scene); ctx.fxRef = ctx.fx;
  step(0.05, 'Chai bana raha hai…');
  const city = await buildCity(ctx);
  ctx.colliders = city.colliders; ctx.pois = city.pois; ctx.city = city;
  step(0.35, 'Bhaukaal Nagar saj raha hai…');

  ctx.crowd = new Crowd(ctx);
  if (ctx.crowd.init) await ctx.crowd.init();
  step(0.5, 'Log, gai aur bakra aa gaye…');

  ctx.vehicles = new VehicleManager(ctx);
  if (ctx.vehicles.init) await ctx.vehicles.init();
  if (ctx.vehicles.spawnAll) await ctx.vehicles.spawnAll();
  if (ctx.vehicles.initTraffic) await ctx.vehicles.initTraffic();
  step(0.65, 'Basanti ready hai…');

  ctx.player = new PlayerController(ctx);
  if (ctx.player.ready) await ctx.player.ready;
  if (ctx.player.group && city.spawn) {
    ctx.player.group.position.set(city.spawn.x, 0, city.spawn.z);
    if (city.spawn.rotYDeg) ctx.player.group.rotation.y = THREE.MathUtils.degToRad(city.spawn.rotYDeg);
    if (ctx.player.respawn) ctx.player.respawn(city.spawn.x, city.spawn.z);
  }
  step(0.78, 'Sheru aa gaya!');

  ctx.dialogue = new DialogueRunner(ctx);
  ctx.hud = new Hud(ctx);
  ctx.missions = new MissionRunner({
    ...ctx, hud: ctx.hud, dialogue: ctx.dialogue, crowd: ctx.crowd, vehicles: ctx.vehicles,
  });
  step(0.9, 'Scene banne wala hai…');
  try { ctx.fx.setSteam?.(new THREE.Vector3(ctx.pois.tapri.x, 1.3, ctx.pois.tapri.z)); } catch {}
  try { ctx.fx.steamAt?.(new THREE.Vector3(ctx.pois.tapri.x, 1.3, ctx.pois.tapri.z)); } catch {}

  wireEvents();
  step(1, 'Ready!');
  const btn = $('btn-play');
  if (btn) btn.disabled = false;
  window.__gameReady = true;
  window.__game = ctx; window.__S = S; // QA hook (director screenshots/tests)
  if (params.has('play')) setTimeout(() => { if (S.mode === 'menu') startGame(); }, 60);
  loop();
}

let modelCount = 0;
on('model-load-start', () => {
  if (S.mode !== 'menu') return;
  modelCount++;
  // 111 unique models load during city build: map them onto 5%..88% so the bar honestly tracks progress.
  const p = 0.05 + Math.min(1, modelCount / 111) * 0.83;
  const bar = $('loading-bar'), txt = $('loading-text');
  if (bar) bar.style.width = `${Math.round(p * 100)}%`;
  if (txt && modelCount % 4 < 1) txt.textContent = `Shehar saj raha hai… (${Math.min(modelCount, 111)}/111 models)`;
});

function wireEvents() {
  on('save', persist);
  on('quality', (q) => applyQuality({ scene, renderer }, q));
  on('toggle-mute', () => { audio.toggleMute(); });
  on('vehicle-speed', (v01) => { if (S.mode === 'driving') audio.setEngine(v01, true); });
  on('bhaukaal-full', () => {
    if (S.mode === 'menu' || S.bhaukaalMode) return;
    S.bhaukaalMode = true; S._bhaukaalT = 8;
    ctx.hud?.caption('BHAUKAAL MODE! 🦁');
    audio.setBhaukaalMode(true);
    const p = focusPos(); ctx.fx?.confetti?.(p);
    emit('bhaukaal-mode', true);
  });
  on('player-dead', () => {
    audio.fail?.();
    if (ctx.vehicles?.driving) { try { ctx.vehicles.exit(); } catch {} ctx.player?.setDriving?.(false); }
    S.mode = 'playing';
    ctx.hud?.showFail();
  });
  on('respawn', () => {
    healPlayer(100);
    const s = ctx.city?.spawn || { x: -2, z: 28 };
    ctx.player?.respawn?.(s.x, s.z);
    if (ctx.player?.group) ctx.player.group.position.set(s.x, 0, s.z);
    ctx.missions?.retryObjective?.();
    S.mode = 'playing';
    ctx.hud?.hideFail?.();
    ctx.hud?.toast('Uth gaya Sheru!', 'Scene abhi baaki hai');
  });
  on('chapter-complete', () => {
    $('chapter-end')?.classList.remove('hidden');
    const p = focusPos(); ctx.fx?.confetti?.(p);
  });
  on('take-shot', () => {
    renderer.render(scene, camera);
    renderer.domElement.toBlob((b) => {
      if (!b) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b); a.download = 'sheru-bhai-meme.png'; a.click();
      ctx.hud?.toast('📸 Meme saved!', 'Share karo, viral karo');
    });
  });
  on('take-clip', () => recordClip());
  $('btn-freeroam')?.addEventListener('click', () => { $('chapter-end')?.classList.add('hidden'); S.mode = 'playing'; });
  $('btn-play')?.addEventListener('click', startGame);
  document.querySelectorAll('#menu-quality-row button').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('#menu-quality-row button').forEach((x) => x.classList.remove('qsel'));
      b.classList.add('qsel');
      S.quality = b.dataset.q; emit('quality', S.quality);
    });
  });
}

let recording = null;
function recordClip() {
  if (recording) { recording.stop(); return; }
  try {
    const stream = renderer.domElement.captureStream(30);
    const mime = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = () => {
      const url = URL.createObjectURL(new Blob(chunks, { type: mime }));
      const a = document.createElement('a'); a.href = url; a.download = 'sheru-bhai-clip.webm'; a.click();
      recording = null; ctx.hud?.toast('🎬 Clip saved!', 'Bhaukaal spread karo');
    };
    rec.start(); recording = rec;
    ctx.hud?.toast('🎬 Recording… 10s', 'Honk karo, drama karo!');
    setTimeout(() => { if (recording === rec) rec.stop(); }, 10000);
  } catch (e) { console.warn('clip failed', e); ctx.hud?.toast('Clip fail', 'Screenshot lo 📸'); }
}

function startGame() {
  audio.unlock(); audio.startMusic();
  $('menu-overlay')?.classList.add('hidden');
  $('hud')?.classList.remove('hidden');
  S.mode = 'playing';
  ctx.hud?.toast('🦁 Sheru Bhai: Bhaukaal Nagar', 'Mission tracker dekho — scene banega!');
  ctx.missions?.start?.(S.missionIdx || 0);
}

const clock = new THREE.Clock();
let elapsed = 0;
function loop() {
  requestAnimationFrame(loop);
  const rawDt = Math.min(clock.getDelta(), 0.05);
  elapsed += rawDt;

  // Bhaukaal slow-mo timer (real-time)
  if (S.bhaukaalMode) {
    S._bhaukaalT -= rawDt;
    S.bhaukaal = Math.max(0, S.bhaukaal - rawDt * 12.5);
    $('bhaukaal-vignette')?.classList.toggle('hidden', false);
    if (S._bhaukaalT <= 0 || S.bhaukaal <= 0) {
      S.bhaukaalMode = false; S.bhaukaal = 0;
      audio.setBhaukaalMode(false);
      $('bhaukaal-vignette')?.classList.add('hidden');
      emit('bhaukaal-mode', false);
    }
  }
  const dtWorld = S.bhaukaalMode ? rawDt * 0.35 : rawDt;
  const inGame = S.mode === 'playing' || S.mode === 'driving' || S.mode === 'dialogue';

  if (S.mode === 'menu') {
    if (!params.has('still')) {
      const a = elapsed * 0.06;
      camera.position.set(Math.sin(a) * 52, 20 + Math.sin(elapsed * 0.4) * 3, 14 + Math.cos(a) * 52);
      camera.lookAt(0, 2, 12);
    }
    ctx.crowd?.update?.(dtWorld * 0.6);
    ctx.fx?.update?.(dtWorld);
  } else if (inGame) {
    ctx.dialogue?.update?.(rawDt);
    ctx.missions?.update?.(dtWorld);

    if (S.mode === 'dialogue') {
      ctx.crowd?.update?.(dtWorld * 0.3);
    } else if (S.mode === 'driving') {
      ctx.vehicles?.update?.(dtWorld);
      ctx.missions?.holdChaseVehicle?.();
      const veh = ctx.vehicles?.driving;
      if (veh) {
        ctx.player?.setFollow?.(veh.group?.position || veh.pos);
        if (ctx.player?.group) ctx.player.group.position.copy(veh.group?.position || veh.pos);
        audio.setEngine(Math.min(1, Math.abs(veh.speed || 0) / 15), true);
      }
      ctx.player?.update?.(dtWorld); // driving: player.update handles follow-camera
      ctx.crowd?.update?.(dtWorld);
      if (Input.pressedInteract) {
        ctx.vehicles?.exit?.();
        ctx.player?.setDriving?.(false);
        ctx.player?.setFollow?.(null);
        const p = focusPos();
        if (ctx.player?.group) ctx.player.group.position.set(p.x + 1.6, 0, p.z);
        S.mode = 'playing'; audio.setEngine(0, false);
      }
    } else {
      // interact: talk first, else enter vehicle
      if (Input.pressedInteract && !ctx.missions?.handleInteract?.()) {
        const veh = ctx.vehicles?.nearest?.(focusPos(), 3.4);
        if (veh) {
          ctx.vehicles.enter(veh);
          ctx.player?.setDriving?.(true);
          ctx.player?.setFollow?.(veh.group?.position || veh.pos);
          S.mode = 'driving';
        }
      }
      ctx.player?.update?.(rawDt);
      ctx.vehicles?.update?.(dtWorld);
      ctx.missions?.holdChaseVehicle?.();
      ctx.crowd?.update?.(dtWorld);
    }
    if (S.bhaukaalMode) ctx.fx?.updateAround?.(focusPos(), rawDt);
    ctx.fx?.update?.(dtWorld);

    // interact prompt
    const prompt = $('interact-prompt');
    if (prompt) {
      let show = false, label = 'Press E';
      if (S.mode === 'playing') {
        const veh = ctx.vehicles?.nearest?.(focusPos(), 3.4);
        if (veh) { show = true; label = 'E — Vehicle chalao 🚗'; }
      } else if (S.mode === 'driving') { show = true; label = 'E — Utro'; }
      prompt.classList.toggle('hidden', !show);
      if (show) prompt.textContent = label;
    }
  }

  try { updateEnvironment(dtWorld, elapsed); } catch {}
  ctx.hud?.update?.(rawDt);
  if (inGame && ctx.hud?.drawMaps) {
    let target = null;
    try { target = ctx.missions?.getTargetPos?.() || null; } catch {}
    const markers = [];
    if (target) markers.push({ x: target.x, z: target.z, color: '#ffd23f', star: true });
    try { ctx.hud.drawMaps({ playerPos: focusPos(), heading: ctx.player?.heading ?? camera.rotation.y, markers }); } catch {}
  }
  renderer.render(scene, camera);
  clearFrameEdges();
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// Screenshot camera override for QA (?cam=x,y,z,tx,ty,tz&still=1 freezes menu orbit)
if (params.has('cam') && !params.has('gallery')) {
  const [x, y, z, tx, ty, tz] = params.get('cam').split(',').map(Number);
  camera.position.set(x, y, z); camera.lookAt(tx, ty, tz);
  // boot as usual; menu camera in loop will override unless we neutralize elapsed orbit:
  // cheapest: freeze elapsed advance effect by jumping: handled because loop only orbits in menu mode;
  // QA should pass &play=1 to enter game, or screenshot gallery. Documented in QA_REPORT.
}

if (params.has('gallery')) bootGallery().catch((e) => console.error(e));
else boot().catch((e) => { console.error(e); const t = $('loading-text'); if (t) t.textContent = 'Error: ' + e.message; });
