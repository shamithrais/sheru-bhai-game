// Environment / lighting (W11) — golden-hour sky, sun, fog, ambient dust, quality scaling.
// Contract: CONTRACT.md §1. Units = metres, ground y=0, world 240x240.
import * as THREE from 'three';
import { S, emit } from '../core/state.js';

const SKY_STOPS = [
  [0.0, '#2e6f9e'],   // zenith teal-blue
  [0.38, '#f7b267'],  // mid sky, warm orange
  [0.5, '#ffd9a3'],   // horizon (equator of the sphere)
  [1.0, '#caa06a'],   // below horizon: sandy (visible only past the ground edge)
];

const DUST_COUNT = 350;
const DUST_HALF = 120;   // x/z in [-120, 120]  (240 box)
const DUST_HEIGHT = 25;  // y in [0, 25]

let _scene = null;
let _sun = null;
let _sky = null;
let _dust = null;
let _dustPos = null;   // Float32Array backing the position attribute
let _dustVel = null;   // Float32Array of per-point drift velocities
let _envTime = 0;
let _applyingQuality = false; // re-entrancy guard (see applyQuality)

/** Vertical-gradient sky texture: canvas in the browser, DataTexture fallback elsewhere. */
function createSkyTexture() {
  const W = 1024;
  const H = 512;
  try {
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const g = canvas.getContext('2d');
      if (g) {
        const grad = g.createLinearGradient(0, 0, 0, H);
        for (const [stop, color] of SKY_STOPS) grad.addColorStop(stop, color);
        g.fillStyle = grad;
        g.fillRect(0, 0, W, H);
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        return tex;
      }
    }
  } catch (e) {
    // fall through to the DataTexture fallback
  }
  // Fallback (no DOM canvas): build the same vertical gradient as raw pixels.
  const rows = 256;
  const data = new Uint8Array(2 * rows * 4);
  const rgb = SKY_STOPS.map(([stop, hex]) => [
    stop,
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ]);
  for (let y = 0; y < rows; y++) {
    const t = y / (rows - 1); // canvas-row 0 (top) -> v=1 after flipY
    let a = rgb[0];
    let b = rgb[rgb.length - 1];
    for (let i = 0; i < rgb.length - 1; i++) {
      if (t >= rgb[i][0] && t <= rgb[i + 1][0]) { a = rgb[i]; b = rgb[i + 1]; break; }
    }
    const f = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
    const r = Math.round(a[1] + (b[1] - a[1]) * f);
    const gg = Math.round(a[2] + (b[2] - a[2]) * f);
    const bl = Math.round(a[3] + (b[3] - a[3]) * f);
    for (let x = 0; x < 2; x++) {
      const o = (y * 2 + x) * 4;
      data[o] = r; data[o + 1] = gg; data[o + 2] = bl; data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, 2, rows);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function setShadowMapSize(sun, size) {
  sun.shadow.mapSize.set(size, size);
  if (sun.shadow.map) {
    sun.shadow.map.dispose();
    sun.shadow.map = null; // forces reallocation at the new size on next render
  }
}

/**
 * Slow ambient dust drift + wrap-around. Safe no-op before initEnvironment.
 * @param {number} dt seconds since last frame
 * @param {number} [t] elapsed seconds (for the gentle sway); falls back to an internal clock
 */
const SUN_DIR = new THREE.Vector3(-70, 95, -45).normalize();

export function updateEnvironment(dt = 0, t, focusPos) {
  if (!_dust || !_dustPos || !_dustVel) return;
  const step = Math.min(Math.max(dt, 0), 0.05); // clamp tab-switch spikes
  _envTime += step;
  const time = typeof t === 'number' ? t : _envTime;
  const pos = _dustPos;
  const vel = _dustVel;
  for (let i = 0; i < DUST_COUNT; i++) {
    const i3 = i * 3;
    let x = pos[i3] + vel[i3] * step + Math.sin(time * 0.4 + i * 1.7) * 0.15 * step;
    let y = pos[i3 + 1] + vel[i3 + 1] * step + Math.cos(time * 0.3 + i * 0.9) * 0.05 * step;
    let z = pos[i3 + 2] + vel[i3 + 2] * step;
    if (x > DUST_HALF) x -= DUST_HALF * 2; else if (x < -DUST_HALF) x += DUST_HALF * 2;
    if (z > DUST_HALF) z -= DUST_HALF * 2; else if (z < -DUST_HALF) z += DUST_HALF * 2;
    if (y > DUST_HEIGHT) y -= DUST_HEIGHT; else if (y < 0) y += DUST_HEIGHT;
    pos[i3] = x; pos[i3 + 1] = y; pos[i3 + 2] = z;
  }
  _dust.geometry.attributes.position.needsUpdate = true;

  // v2: shadow camera follows the player (snapped to a 4m grid to avoid shimmer).
  if (_sun && focusPos && Number.isFinite(focusPos.x) && Number.isFinite(focusPos.z)) {
    const gx = Math.round(focusPos.x / 4) * 4;
    const gz = Math.round(focusPos.z / 4) * 4;
    _sun.position.set(gx + SUN_DIR.x * 140, SUN_DIR.y * 140, gz + SUN_DIR.z * 140);
    _sun.target.position.set(gx, 0, gz);
    _sun.target.updateMatrixWorld();
  }
}

/**
 * Build sky dome, fog, golden-hour sun (+hemisphere/ambient fill) and ambient dust.
 * @param {{scene: THREE.Scene, renderer: THREE.WebGLRenderer}} ctx
 * @returns {{sun: THREE.DirectionalLight, sky: THREE.Mesh, updateEnvironment: Function}}
 */
export function initEnvironment(ctx) {
  const { scene, renderer } = ctx;
  _scene = scene;

  // --- Renderer output ---
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // --- Sky dome ---
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(700, 32, 15),
    new THREE.MeshBasicMaterial({
      map: createSkyTexture(),
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    }),
  );
  sky.name = 'skyDome';
  sky.renderOrder = -1; // drawn first, behind everything
  sky.frustumCulled = false;
  scene.add(sky);
  _sky = sky;
  ctx.sky = sky;

  // --- Fog ---
  scene.fog = new THREE.Fog(0xf0c48d, 90, 340);

  // --- Sun (golden hour, low from NW) ---
  const sun = new THREE.DirectionalLight(0xffd9a8, 2.8);
  sun.name = 'sun';
  sun.position.set(-70, 95, -45);
  sun.castShadow = true;
  sun.shadow.camera.left = -70;
  sun.shadow.camera.right = 70;
  sun.shadow.camera.top = 70;
  sun.shadow.camera.bottom = -70;
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 320;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.6; // metre-scale scene: offset along normals to kill acne/peter-panning tradeoff
  sun.shadow.camera.updateProjectionMatrix();
  sun.target.position.set(0, 0, 0);
  scene.add(sun);
  scene.add(sun.target); // target must be in the scene graph to track the origin
  _sun = sun;
  ctx.sun = sun;

  // --- Fill light ---
  const hemi = new THREE.HemisphereLight(0xbfe3f0, 0x9a7a52, 0.85);
  scene.add(hemi);
  scene.add(new THREE.AmbientLight(0xffe0b8, 0.15));

  // --- Ambient dust motes ---
  _dustPos = new Float32Array(DUST_COUNT * 3);
  _dustVel = new Float32Array(DUST_COUNT * 3);
  for (let i = 0; i < DUST_COUNT; i++) {
    const i3 = i * 3;
    _dustPos[i3] = (Math.random() * 2 - 1) * DUST_HALF;
    _dustPos[i3 + 1] = 0.2 + Math.random() * (DUST_HEIGHT - 0.2);
    _dustPos[i3 + 2] = (Math.random() * 2 - 1) * DUST_HALF;
    _dustVel[i3] = (Math.random() * 2 - 1) * 0.45;        // slow horizontal drift (m/s)
    _dustVel[i3 + 1] = (Math.random() * 2 - 1) * 0.1;
    _dustVel[i3 + 2] = (Math.random() * 2 - 1) * 0.3;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(_dustPos, 3));
  _dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    size: 0.35,
    transparent: true,
    opacity: 0.35,
    color: 0xffe6bb,
    depthWrite: false,
  }));
  _dust.name = 'ambientDust';
  _dust.frustumCulled = false; // positions mutate every frame; bounding sphere would go stale
  scene.add(_dust);
  ctx.dust = _dust;

  return { sun, sky, updateEnvironment };
}

/**
 * Apply a quality tier: pixel ratio, shadow casting/map size, fog far.
 * Updates S.quality and emits 'quality'. The re-entrancy guard prevents an
 * event-loop if a 'quality' listener itself calls applyQuality.
 * @param {{scene: THREE.Scene, renderer: THREE.WebGLRenderer, sun?: THREE.DirectionalLight}} ctx
 * @param {'low'|'medium'|'high'} q
 */
export function applyQuality(ctx, q) {
  if (_applyingQuality) return;
  const quality = (q === 'low' || q === 'medium' || q === 'high') ? q : 'high';
  const renderer = ctx?.renderer;
  const sun = ctx?.sun || _sun;
  const fog = ctx?.scene?.fog || _scene?.fog;
  const dpr = globalThis.devicePixelRatio || 1;

  _applyingQuality = true;
  try {
    if (quality === 'low') {
      renderer?.setPixelRatio(1);
      if (sun) sun.castShadow = false;
      if (fog) fog.far = 190;
    } else if (quality === 'medium') {
      renderer?.setPixelRatio(Math.min(dpr, 1.25));
      if (sun) {
        sun.castShadow = true;
        setShadowMapSize(sun, 1024);
      }
      if (fog) fog.far = 280;
    } else { // high
      renderer?.setPixelRatio(Math.min(dpr, 2));
      if (sun) {
        sun.castShadow = true;
        setShadowMapSize(sun, 2048);
      }
      if (fog) fog.far = 340;
    }
    S.quality = quality;
    emit('quality', quality);
  } finally {
    _applyingQuality = false;
  }
}
