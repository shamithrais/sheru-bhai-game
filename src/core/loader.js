// GLB loading + runtime normalisation.
// Every asset in game-assets-glb has a different authoring scale (metres, cm, mm, or 0..1 normalised)
// and sometimes a different up-axis convention in its raw vertices. We therefore ALWAYS measure the
// loaded object with THREE.Box3 (which accounts for node transforms) and uniformly rescale it so
// its height (or longest dimension) equals the registry target size in metres, then ground it at y=0.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { ASSET_SPECS } from './registry.js';
import { emit } from './state.js';

let loader = null;
let decoderReady = null;
const cache = new Map(); // rel -> gltf

export function initLoader() {
  if (loader) return loader;
  loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  decoderReady = MeshoptDecoder.ready ? MeshoptDecoder.ready.then(() => true).catch(() => false) : Promise.resolve(true);
  return loader;
}

function urlFor(rel) {
  // optimised copies live in public/models/<same relative path>
  return '/models/' + rel.split('/').map(encodeURIComponent).join('/');
}

export async function loadModel(rel, onProgress) {
  initLoader();
  if (cache.has(rel)) return cache.get(rel);
  emit('model-load-start', rel);
  if (decoderReady) await decoderReady;
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const gltf = await new Promise((resolve, reject) => {
        loader.load(urlFor(rel), resolve, (e) => {
          if (onProgress && e.total) onProgress(e.loaded / e.total);
        }, reject);
      });
      cache.set(rel, gltf);
      return gltf;
    } catch (e) {
      lastErr = e;
      console.warn(`[loader] attempt ${attempt + 1} failed for ${rel}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

export function enableShadows(root) {
  root.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
  });
  return root;
}

// Normalise a loaded group: scale to target, centre XZ on origin, ground minY=0.
// Returns footprint in metres (after scaling): {hx, hz, h, w, d}.
export function normalize(group, mode, size) {
  // precise=true: measure SKINNED (rendered) extents via getVertexPosition, not bind-pose geometry.
  // Several Sketchfab rigs (dhoti, bull, bhelpuri) have bone translations ≠ geometry scale;
  // bind-pose bbox made them render ~4x too tall. Precise bbox fixes their scale.
  // MUST update bone matrixWorlds first or skinning samples identity bones (clone is fresh).
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group, true);
  const sz = new THREE.Vector3(); box.getSize(sz);
  const centre = new THREE.Vector3(); box.getCenter(centre);
  if (!isFinite(sz.x + sz.y + sz.z) || (sz.x === 0 && sz.y === 0 && sz.z === 0)) {
    group.userData.footprint = { hx: 0.5, hz: 0.5, h: size, w: 1, d: 1 };
    return group;
  }
  const denom = mode === 'height' ? Math.max(sz.y, 1e-6) : Math.max(sz.x, sz.y, sz.z, 1e-6);
  const s = size / denom;
  group.scale.multiplyScalar(s);
  // shift so centre-xz at origin and minY at 0 (in parent space, group at origin).
  // NOTE: group.position lives in PARENT space, so it is NOT multiplied by the group's own scale.
  group.position.x += -centre.x * s;
  group.position.z += -centre.z * s;
  group.position.y += -box.min.y * s;
  // Unscaled authored-space offset for placeModel's bake into the inner (scaled) group:
  // inner.position=off gets multiplied by wrap scale s at render -> world shift = -centre*s. Correct for any s.
  group.userData._off = { x: -centre.x, y: -box.min.y, z: -centre.z };
  const fp = { hx: (sz.x * s) / 2, hz: (sz.z * s) / 2, h: sz.y * s, w: sz.x * s, d: sz.z * s };
  group.userData.footprint = fp;
  return group;
}

function cloneFor(gltf) {
  const skinned = !!gltf.scene.traverse ? (() => { let f = false; gltf.scene.traverse((o) => { if (o.isSkinnedMesh) f = true; }); return f; })() : false;
  const g = skinned ? SkeletonUtils.clone(gltf.scene) : gltf.scene.clone(true);
  return g;
}

// opts: {parent, x, z, rotYDeg, mode, size, rxDeg, rzDeg}
// Resilient: a model that ultimately fails to load becomes an empty placeholder
// (logged) instead of rejecting — one bad fetch must never brick the whole boot.
export async function placeModel(rel, opts = {}) {
  let gltf;
  try {
    gltf = await loadModel(rel);
  } catch (e) {
    console.warn(`[loader] giving up on ${rel} after retries: ${e.message} — placing empty placeholder`);
    const spec0 = ASSET_SPECS[rel] || { mode: 'max', size: 2 };
    const wrap = new THREE.Group();
    wrap.name = rel;
    wrap.userData.footprint = { hx: 0.5, hz: 0.5, h: spec0.size, w: 1, d: 1 };
    wrap.userData.rel = rel;
    wrap.userData.failed = true;
    wrap.userData.gltf = null;
    wrap.position.set(opts.x || 0, opts.y || 0, opts.z || 0);
    wrap.rotation.y = THREE.MathUtils.degToRad(opts.rotYDeg || 0);
    if (opts.parent) opts.parent.add(wrap);
    return wrap;
  }
  const spec = ASSET_SPECS[rel] || { mode: 'max', size: 2 };
  const mode = opts.mode || spec.mode;
  const size = opts.size || spec.size;
  const inner = cloneFor(gltf);
  const wrap = new THREE.Group();
  wrap.name = rel;
  const rxDeg = opts.rxDeg ?? spec.rx ?? 0;
  const rzDeg = opts.rzDeg ?? spec.rz ?? 0;
  if (rxDeg) inner.rotation.x = THREE.MathUtils.degToRad(rxDeg);
  if (rzDeg) inner.rotation.z = THREE.MathUtils.degToRad(rzDeg);
  wrap.add(inner);
  normalize(wrap, mode, size);
  // Bake the (unscaled) centring/grounding offset into inner; wrap scale then applies it correctly.
  // (Previously copied wrap.position which was already scaled -> double-scaled offset bug for cm/mm models.)
  const off = wrap.userData._off || { x: 0, y: 0, z: 0 };
  inner.position.set(off.x, off.y, off.z); wrap.position.set(0, 0, 0);
  // footprint must reflect rotation about Y (swap hx/hz at 90/270)
  let fp = { ...wrap.userData.footprint };
  const rotY = THREE.MathUtils.degToRad(opts.rotYDeg || 0);
  if (Math.abs(Math.sin(rotY)) > 0.7) { const t = fp.hx; fp.hx = fp.hz; fp.hz = t; fp.w = fp.d === undefined ? fp.w : fp.d; }
  wrap.userData.footprint = fp;
  wrap.userData.rel = rel;
  wrap.userData.gltf = gltf;
  wrap.position.set(opts.x || 0, opts.y || 0, opts.z || 0);
  wrap.rotation.y = rotY;
  enableShadows(wrap);
  if (opts.parent) opts.parent.add(wrap);
  return wrap;
}

// Start an animation clip on a (cloned) skinned group. Returns the mixer (also stored on userData).
export function startAnim(group, clipNameOrIndex, { loop = true } = {}) {
  const gltf = group.userData.gltf;
  const clips = gltf?.animations || [];
  if (!clips.length) return null;
  let clip = null;
  if (typeof clipNameOrIndex === 'number') clip = clips[clipNameOrIndex];
  else clip = clips.find((c) => c.name === clipNameOrIndex) || clips[0];
  const mixer = new THREE.AnimationMixer(group);
  const action = mixer.clipAction(clip);
  action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
  action.enabled = true;
  action.play();
  group.userData.mixer = mixer;
  group.userData.action = action;
  return mixer;
}

export function updateAnim(group, dt) {
  if (group?.userData?.mixer) group.userData.mixer.update(dt);
}
