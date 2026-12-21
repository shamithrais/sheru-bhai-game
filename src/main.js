// SHERU BHAI: BHAUKAAL NAGAR — director integration layer.
// Wires every module (see CONTRACT.md). Workers own their modules; main owns boot, loop, dispatch, save.
import * as THREE from 'three';
import { S, on, emit, addBhaukaal, healPlayer, levelForXp } from './core/state.js';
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
const MISSION_TITLES = ['Basanti Gayab Hai', 'Chai Delivery Jugaad', 'Cow Jam Chowk', 'Fatafat Takraav', 'Basanti Express', 'Ghat Ki Gang'];
let saveTimer = null;
function writeSave() {
  clearTimeout(saveTimer); saveTimer = null;
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      v: 2, money: S.money, missionIdx: S.missionIdx, samosas: S.samosas, flags: S.flags,
    }));
  } catch { /* storage unavailable (private mode / quota) */ }
}
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeSave, 200);
}
function loadSave() {
  try {
    const d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    if (!d) return;
    S.money = d.money ?? S.money; S.missionIdx = d.missionIdx ?? 0; S.samosas = d.samosas ?? 0; S.flags = d.flags ?? {};
    S.xp = S.flags.xp || 0;
    S.level = levelForXp(S.xp);
    S.hpCap = 100 + 10 * (S.level - 1);
  } catch { /* corrupt save ignored */ }
}
/** Readable summary of the persisted save for the main menu (null = no save). */
function readSave() {
  try {
    const d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    if (!d) return null;
    const total = MISSION_TITLES.length;
    const flags = d.flags || {};
    if (flags.chapterComplete) {
      return { summary: 'Chapter Complete 🏆', detail: '🏆 Chapter 1 poora! Continue = Free Roam / Replay.' };
    }
    const cp = flags.checkpoint;
    const mi = Math.max(0, Math.min(total - 1, cp?.active ? (cp.missionIdx || 0) : (d.missionIdx || 0)));
    const title = MISSION_TITLES[mi] || `Mission ${mi + 1}`;
    const step = cp?.active ? ` · step ${Math.min(9, (cp.objIdx || 0) + 1)}` : '';
    return {
      summary: `Mission ${mi + 1}/${total} — ${title}${step}`,
      detail: `💾 Saved: Mission ${mi + 1}/${total} — ${title}${step}`,
    };
  } catch { return null; }
}
function refreshMenu() {
  const save = readSave();
  const btnPlay = $('btn-play'), btnContinue = $('btn-continue'), btnNew = $('btn-newgame'), info = $('menu-save-info');
  if (!btnPlay) return;
  if (save) {
    btnPlay.classList.add('hidden');
    btnContinue?.classList.remove('hidden');
    btnNew?.classList.remove('hidden');
    if (btnContinue) btnContinue.textContent = `▶ Continue — ${save.summary}`;
    if (btnNew) btnNew.textContent = '🔄 New Game (naya scene)';
    if (info) info.textContent = save.detail;
  } else {
    btnPlay.classList.remove('hidden');
    btnContinue?.classList.add('hidden');
    btnNew?.classList.add('hidden');
    if (info) info.textContent = '';
  }
}
addEventListener('pagehide', () => { if (S.mode !== 'menu') writeSave(); });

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
  refreshMenu();
  step(1, 'Ready!');
  const btn = $('btn-play');
  if (btn) btn.disabled = false;
  window.__gameReady = true;
  window.__game = ctx; window.__S = S; // QA hook (director screenshots/tests)
  if (params.has('play')) setTimeout(() => { if (S.mode === 'menu') { if (params.has('newgame')) startGame({ fresh: true }); else startGame(); } }, 60);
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

/** Leave any vehicle the player is sitting in (safe no-op on foot). */
function exitDriving() {
  if (ctx.vehicles?.driving) { try { ctx.vehicles.exit(); } catch { /* optional */ } }
  audio.setEngine?.(0, false);
  ctx.player?.setDriving?.(false);
  ctx.player?.setFollow?.(null);
}

/** Teleport to the current mission's respawn spot, heal, retry objective, unfreeze. */
function respawnAtCheckpoint(title, sub) {
  exitDriving();
  healPlayer(100);
  const s = ctx.missions?.getRespawnPos?.() || ctx.city?.spawn || { x: -2, z: 28 };
  ctx.player?.respawn?.(s.x, s.z);
  if (ctx.player?.group) ctx.player.group.position.set(s.x, 0, s.z);
  ctx.missions?.retryObjective?.();
  S.paused = false;
  S.bhaukaalMode = false; S._bhaukaalT = 0;
  $('bhaukaal-vignette')?.classList.add('hidden');
  S.mode = 'playing';
  ctx.hud?.hideFail?.();
  if (title) ctx.hud?.toast?.(title, sub || '');
}

/** Chapter-end card (M6 done): stars summary + Free Roam / Replay / Menu. */
function showChapterEnd() {
  const el = $('chapter-end');
  el?.classList.remove('hidden');
  S.paused = false;
  S.mode = 'complete';
  const total = MISSION_TITLES.length * 3;
  const stars = Object.values(S.flags?.stars || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  const st = $('chapter-stars');
  if (st) st.textContent = `⭐ ${stars}/${total} stars · ₹${S.money} · 🍬 ${S.samosas}/15 samose`;
  try { ctx.fx?.confetti?.(focusPos()); } catch { /* optional */ }
}

function wireEvents() {
  on('save', persist);
  on('checkpoint', persist); // missions already wrote S.flags.checkpoint; debounce-save it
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
    exitDriving();
    S.paused = false;
    S.mode = 'failed'; // freezes the world until the fail screen's Respawn button
    ctx.hud?.showFail(); // rotating funny lines (HUD listener may already have shown it)
  });
  on('respawn', () => {
    const had = !!ctx.missions?.current;
    respawnAtCheckpoint('Uth gaya Sheru!', had ? 'Checkpoint se scene dobara banao' : 'Scene abhi baaki hai');
  });
  on('mission-failed', (reason) => {
    // Objective failed (timer / etc.): freeze on the fail screen; respawn retries in place.
    exitDriving();
    S.paused = false;
    S.mode = 'failed';
    audio.fail?.();
    const msg = reason === 'time'
      ? '⏱ Time khatam! Saans lo — phir se try karo.'
      : 'Scene bigad gaya! Checkpoint se dobara banao.';
    ctx.hud?.showFail(msg);
  });
  on('vehicle-hit', () => { shakeT = 0.4; });
  on('level-up', (lv) => {
    ctx.hud?.caption(`LEVEL ${lv}! ⭐`);
    ctx.hud?.toast(`⭐ Level ${lv}!`, 'HP badha, speed badhi, Gabbar tez!');
    const p = focusPos(); ctx.fx?.confetti?.(p);
    healPlayer(25);
    emit('save');
  });
  on('mission-complete', () => {
    const p = focusPos(); ctx.fx?.confetti?.(p);
  });
  on('mission-complete-card', (data) => {
    S.paused = false;
    S.mode = 'complete'; // freeze the street while the player reads the card / picks Next
    ctx.hud?.showComplete?.(data || {});
  });
  on('complete-next', () => {
    // "Agla Mission" / "Wapas" / "Chapter Complete" on the complete card
    ctx.hud?.hideComplete?.();
    ctx.hud?.closePhone?.();
    exitDriving(); // a race finished on Basanti: step off before the next scene
    S.paused = false;
    S.mode = 'playing';
    ctx.missions?.nextMission?.();
  });
  on('freeroam', () => {
    ctx.hud?.hideComplete?.();
    $('chapter-end')?.classList.add('hidden');
    S.mode = 'playing';
    ctx.hud?.toast?.('🏆 Free Roam!', 'Tab dabao — SheruPhone se missions replay ya kaam lo');
  });
  on('replay-mission', (idx) => {
    if (ctx.dialogue?.isPlaying) return;
    ctx.hud?.hideComplete?.();
    ctx.hud?.closePhone?.();
    $('chapter-end')?.classList.add('hidden');
    exitDriving();
    S.paused = false;
    S.mode = 'playing';
    ctx.missions?.start?.(Number.isFinite(idx) ? idx : (S.missionIdx || 0), { replay: true });
  });
  on('start-job', (type) => {
    if (S.mode === 'playing') ctx.missions?.startJob?.(type);
  });
  on('mission-retry', () => {
    // pause menu "Mission Dobara (checkpoint)"
    respawnAtCheckpoint('Checkpoint se shuru!', 'Scene dobara banao 💪');
  });
  on('quit-to-menu', () => {
    try { ctx.missions?.stop?.(); } catch { /* optional */ }
    try { ctx.dialogue?.skip?.(); } catch { /* optional */ }
    exitDriving();
    ctx.hud?.hideComplete?.(); ctx.hud?.hideFail?.(); ctx.hud?.closePhone?.(); ctx.hud?.hideTutorial?.();
    $('chapter-end')?.classList.add('hidden');
    S.paused = false;
    S.bhaukaalMode = false; S._bhaukaalT = 0;
    $('bhaukaal-vignette')?.classList.add('hidden');
    audio.setBhaukaalMode?.(false);
    S.mode = 'menu';
    audio.setEngine?.(0, false);
    $('hud')?.classList.add('hidden');
    $('menu-overlay')?.classList.remove('hidden');
    refreshMenu();
  });
  on('tutorial-skip', () => {
    S.flags.tut = 99;
    emit('save');
  });
  on('punch', () => { tutPunched = true; });
  on('chapter-complete', () => {
    ctx.hud?.hideComplete?.();
    showChapterEnd();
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
  $('btn-freeroam')?.addEventListener('click', () => {
    $('chapter-end')?.classList.add('hidden');
    exitDriving();
    S.paused = false;
    S.mode = 'playing';
    ctx.missions?.startFreeRoam?.(false); // ensures Free Roam objective + save (silent if already free roam)
  });
  $('btn-chapter-replay')?.addEventListener('click', () => {
    $('chapter-end')?.classList.add('hidden');
    exitDriving();
    S.paused = false;
    S.mode = 'playing';
    ctx.missions?.start?.(MISSION_TITLES.length - 1, { replay: true });
  });
  $('btn-chapter-menu')?.addEventListener('click', () => emit('quit-to-menu'));
  $('btn-play')?.addEventListener('click', () => startGame());
  $('btn-continue')?.addEventListener('click', () => continueGame());
  $('btn-newgame')?.addEventListener('click', () => startGame({ fresh: true }));
  document.querySelectorAll('#menu-quality-row button').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('#menu-quality-row button').forEach((x) => x.classList.remove('qsel'));
      b.classList.add('qsel');
      S.quality = b.dataset.q; emit('quality', S.quality);
    });
  });
}

let recording = null;
let shakeT = 0;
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

function enterGameScreen() {
  audio.unlock(); audio.startMusic();
  $('menu-overlay')?.classList.add('hidden');
  $('hud')?.classList.remove('hidden');
  ctx.hud?.closePhone?.();
  ctx.hud?.hideComplete?.();
  ctx.hud?.hideFail?.();
  $('chapter-end')?.classList.add('hidden');
  S.paused = false;
}

function startTutorialForCurrentState() {
  // first-run tutorial (persisted in S.flags.tut; 99 = done/skipped)
  try {
    const p = focusPos();
    tutSpawn = { x: p.x, z: p.z };
    tutMaxDist = 0;
    tutDriveT = 0;
    const step = S.flags.tut || 0;
    if (step < 99 && TUT[step]) ctx.hud?.showTutorial?.(TUT[step].text);
    else ctx.hud?.hideTutorial?.();
  } catch { /* tutorial optional */ }
}

/** Continue from the saved checkpoint / chapter-complete state (fresh start if no save). */
function continueGame() {
  const cp0 = S.flags?.checkpoint;
  if (!readSave() && !(cp0 && cp0.active) && !S.flags?.chapterComplete && !(S.missionIdx > 0)) {
    startGame({ fresh: true });
    return;
  }
  enterGameScreen();
  if (S.flags?.chapterComplete) {
    // Chapter already finished: land in Free Roam with the chapter-end card up.
    S.mode = 'playing';
    ctx.missions?.startFreeRoam?.(true);
    showChapterEnd();
    return;
  }
  S.mode = 'playing';
  const cp = S.flags?.checkpoint;
  if (cp && cp.active) {
    ctx.missions?.start?.(cp.missionIdx || 0, { resume: true, objIdx: cp.objIdx || 0 });
  } else {
    ctx.missions?.start?.(S.missionIdx || 0);
  }
  // Drop the player at the current mission's respawn spot (never mid-road at city spawn).
  const sp = ctx.missions?.getRespawnPos?.() || ctx.city?.spawn || { x: -2, z: 28 };
  healPlayer(100);
  ctx.player?.respawn?.(sp.x, sp.z);
  if (ctx.player?.group) ctx.player.group.position.set(sp.x, 0, sp.z);
  startTutorialForCurrentState();
}

/**
 * Main menu start. opts.fresh = wipe save + world pickups and begin Mission 1.
 * Without opts: continues an existing save, otherwise starts fresh.
 */
function startGame(opts = {}) {
  const fresh = !!opts.fresh || (!readSave() && !S.flags?.chapterComplete && !S.flags?.checkpoint?.active);
  if (!fresh) { continueGame(); return; }
  enterGameScreen();
  try { localStorage.removeItem(SAVE_KEY); } catch { /* ignore */ }
  // reset persistent player state
  S.money = 20; S.bhaukaal = 0; S.bhaukaalMode = false; S._bhaukaalT = 0;
  S.hp = 100; S.xp = 0; S.level = 1; S.hpCap = 100; S.samosas = 0; S.missionIdx = 0; S.flags = {};
  $('bhaukaal-vignette')?.classList.add('hidden');
  audio.setBhaukaalMode?.(false);
  if (ctx.vehicles?.driving) { try { ctx.vehicles.exit(); } catch { /* optional */ } }
  ctx.hud?.hideTutorial?.();
  ctx.dialogue?.skip?.();
  ctx.missions?.stop?.();
  ctx.missions?.resetForNewGame?.();
  // player to spawn + full HP
  audio.setEngine?.(0, false);
  ctx.player?.setDriving?.(false);
  ctx.player?.setFollow?.(null);
  healPlayer(100);
  const sp = ctx.city?.spawn || { x: -2, z: 28 };
  ctx.player?.respawn?.(sp.x, sp.z);
  if (ctx.player?.group) {
    ctx.player.group.position.set(sp.x, 0, sp.z);
    if (sp.rotYDeg) ctx.player.group.rotation.y = THREE.MathUtils.degToRad(sp.rotYDeg);
  }
  S.mode = 'playing';
  ctx.hud?.toast('🦁 Sheru Bhai: Bhaukaal Nagar', 'Mission tracker dekho — scene banega!');
  ctx.missions?.start?.(0);
  startTutorialForCurrentState();
}

// First-run guided hints (v3 new-player ease). Steps advance on real actions.
let tutPunched = false;
let tutSpawn = null;
let tutMaxDist = 0;
let tutDriveT = 0;
const TUT = [
  { text: '🦁 WASD se chalo • Mouse drag = camera ghumao', done: () => tutMaxDist > 6 },
  { text: 'Chintu ke paas jao — E dabao baat karne ke liye 💬', done: () => S.mode === 'dialogue' },
  { text: 'Basanti (bike) ke paas jao — E dabao chalane ke liye 🏍', done: () => S.mode === 'driving' },
  { text: 'WASD chalao • Shift = tez daudo • H = honk 📣', done: () => tutDriveT > 4 },
  { text: 'Click/F = mukka 👊 • Q = Gabbar 🐐 ram!', done: () => tutPunched },
  { text: 'Tab dabao — SheruPhone 📱 kholo (map, missions, settings)', done: () => !!ctx.hud?.phoneOpen },
];
function updateTutorial(dt) {
  let step = S.flags.tut || 0;
  if (step >= 99 || !TUT[step]) return;
  try {
    if (tutSpawn) {
      const p = focusPos();
      tutMaxDist = Math.max(tutMaxDist, Math.hypot(p.x - tutSpawn.x, p.z - tutSpawn.z));
    }
    if (S.mode === 'driving') tutDriveT += dt;
    let guard = 0;
    while (step < 99 && TUT[step] && guard++ < 6) {
      if (!TUT[step].done()) break;
      step++;
      S.flags.tut = step;
      emit('save');
    }
    if (step >= 99 || !TUT[step]) {
      if (S.flags.tut >= 99) { /* already finished elsewhere */ }
      ctx.hud?.hideTutorial?.();
      if (step >= TUT.length) {
        S.flags.tut = 99;
        emit('save');
        ctx.hud?.toast?.('Ab scene tumhara hai! 🦁', 'Har jagah peela star = agla target');
      }
    } else {
      ctx.hud?.showTutorial?.(TUT[step].text);
    }
  } catch { /* tutorial optional */ }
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
  } else if (inGame && !S.paused) {
    updateTutorial(rawDt);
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
        // v2: step out to the vehicle's LEFT side, facing it.
        const veh0 = ctx.vehicles?.driving;
        const vp = veh0?.group?.position || veh0?.pos || focusPos();
        const hh = veh0?.heading ?? 0;
        const lx = Math.cos(hh), lz = -Math.sin(hh); // left of forward (sin,cos)
        ctx.vehicles?.exit?.();
        ctx.player?.setDriving?.(false);
        ctx.player?.setFollow?.(null);
        if (ctx.player?.group) {
          ctx.player.group.position.set(vp.x + lx * 1.3, 0, vp.z + lz * 1.3);
          ctx.player.group.rotation.y = Math.atan2(-lx, -lz);
          if (ctx.player._vel) { ctx.player._vel.x = 0; ctx.player._vel.z = 0; }
        }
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
        if (ctx.missions?.nearTalkPoi?.()) { show = true; label = ctx.missions?.interactLabel?.() || 'E — interact'; }
        else { const veh = ctx.vehicles?.nearest?.(focusPos(), 3.4); if (veh) { show = true; label = 'E — Vehicle chalao 🚗'; } }
      } else if (S.mode === 'driving') { show = true; label = 'E — Utro'; }
      prompt.classList.toggle('hidden', !show);
      if (show) prompt.textContent = label;
    }
  }

  try { updateEnvironment(S.paused ? 0 : dtWorld, elapsed, focusPos()); } catch {}
  ctx.hud?.update?.(S.paused ? 0 : rawDt);
  if (inGame && ctx.hud?.drawMaps) {
    let target = null;
    try { target = ctx.missions?.getTargetPos?.() || null; } catch {}
    const markers = [];
    if (target) markers.push({ x: target.x, z: target.z, color: '#ffd23f', star: true });
    try { ctx.hud.drawMaps({ playerPos: focusPos(), heading: ctx.player?.heading ?? camera.rotation.y, markers }); } catch {}
  }
  if (shakeT > 0) {
    shakeT = Math.max(0, shakeT - rawDt * 1.2);
    const k = shakeT / 0.4;
    camera.position.x += (Math.random() - 0.5) * 0.5 * k;
    camera.position.y += (Math.random() - 0.5) * 0.3 * k;
    camera.position.z += (Math.random() - 0.5) * 0.5 * k;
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
