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

const seenTextures = new Set(); // anisotropy applied once per texture (v2)

export function enableShadows(root) {
  root.traverse((o) => {
    if (o.isMesh) {
      // Tiny props (<300 tris) don't need to cast: cheaper depth pass (v2).
      const g2 = o.geometry;
      const tris = g2?.index ? g2.index.count / 3
        : (g2?.attributes?.position ? g2.attributes.position.count / 3 : 9999);
      o.castShadow = tris >= 300;
      o.receiveShadow = true;
    }
  });
  return root;
}

// Normalise a loaded group: scale to target, centre XZ on origin, ground minY=0.
// Returns footprint in metres (after scaling): {hx, hz, h, w, d}.
// PERF (v2): authored extents are cached per (rel, mode, inner rotation) — the
// precise skin-aware scan runs ONCE per model instead of once per target size.
// Outlier-trimmed bbox (v2): some asset packs bundle a huge flat backdrop/ground quad
// (tiny vertex count, far bigger than every other mesh) that blows up the Box3 and
// makes normalize() shrink the real model to nothing. With trim=true we measure the
// union of all meshes EXCEPT tiny-vertex outliers >1.5x the median mesh diagonal.
function trimmedMeasureBox(group) {
  group.updateMatrixWorld(true);
  const entries = [];
  const tmp = new THREE.Vector3();
  group.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    let box;
    if (o.isSkinnedMesh) {
      box = new THREE.Box3().setFromObject(o, true);
    } else {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      if (!o.geometry.boundingBox) return;
      box = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
    }
    if (box.isEmpty()) return;
    const count = o.geometry.attributes?.position?.count || 0;
    const diag = box.getSize(tmp).length();
    entries.push({ box, count, diag });
  });
  if (entries.length < 3) return new THREE.Box3().setFromObject(group, true);
  const diags = entries.map((e) => e.diag).sort((a, b) => a - b);
  const median = diags[Math.floor(diags.length / 2)] || 0;
  const out = new THREE.Box3();
  let kept = 0;
  for (const e of entries) {
    if (e.count <= 96 && median > 0 && e.diag > median * 1.5) continue;
    out.union(e.box); kept++;
  }
  if (!kept || out.isEmpty()) return new THREE.Box3().setFromObject(group, true);
  return out;
}

const authoredBoxCache = new Map();
export function normalize(group, mode, size, trim = false) {
  // precise=true: measure SKINNED (rendered) extents via getVertexPosition, not bind-pose geometry.
  // Several Sketchfab rigs (dhoti, bull, bhelpuri) have bone translations ≠ geometry scale;
  // bind-pose bbox made them render ~4x too tall. Precise bbox fixes their scale.
  // MUST update bone matrixWorlds first or skinning samples identity bones (clone is fresh).
  const inner0 = group.children?.[0];
  const cacheKey = `${group.name || ''}|${mode}|${inner0?.rotation?.x || 0}|${inner0?.rotation?.z || 0}|${trim ? 't' : 'n'}`;
  let cached = authoredBoxCache.get(cacheKey);
  if (!cached) {
    group.updateMatrixWorld(true);
    const b = trim ? trimmedMeasureBox(group) : new THREE.Box3().setFromObject(group, true);
    const s2 = new THREE.Vector3(); b.getSize(s2);
    const c2 = new THREE.Vector3(); b.getCenter(c2);
    cached = { size: s2, centre: c2, minY: b.min.y };
    if (group.name) authoredBoxCache.set(cacheKey, cached);
  }
  const sz = cached.size;
  const centre = cached.centre;
  const boxMinY = cached.minY;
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
  group.position.y += -boxMinY * s;
  // Unscaled authored-space offset for placeModel's bake into the inner (scaled) group:
  // inner.position=off gets multiplied by wrap scale s at render -> world shift = -centre*s. Correct for any s.
  group.userData._off = { x: -centre.x, y: -boxMinY, z: -centre.z };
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
// PERF: normalized templates are cached per (rel,mode,size,rx,rz) — the expensive
// precise skin-aware bbox runs ONCE per unique spec; repeat placements are cheap clones
// (shared geometry/materials). This cut city load time several-fold on weak CPUs.
const templateCache = new Map();

function hasSkinned(root) {
  let f = false;
  root.traverse((o) => { if (o.isSkinnedMesh) f = true; });
  return f;
}

function cloneTemplate(entry) {
  const g = entry.skinned ? SkeletonUtils.clone(entry.wrap) : entry.wrap.clone(true);
  g.userData = { ...entry.wrap.userData, footprint: { ...(entry.wrap.userData.footprint || {}) } };
  // gltf kept OFF template userData (circular parser refs break Object3D.clone's JSON userData copy);
  // attach it only to the placed clone.
  g.userData.gltf = entry.gltf || null;
  return g;
}

export async function placeModel(rel, opts = {}) {
  const spec = ASSET_SPECS[rel] || { mode: 'max', size: 2 };
  const mode = opts.mode || spec.mode;
  const size = opts.size || spec.size;
  const rxDeg = opts.rxDeg ?? spec.rx ?? 0;
  const rzDeg = opts.rzDeg ?? spec.rz ?? 0;
  const rotY = THREE.MathUtils.degToRad(opts.rotYDeg || 0);
  const trim = !!opts.trim;
  const key = `${rel}|${mode}|${size}|${rxDeg}|${rzDeg}|${trim ? 't' : 'n'}`;

  let entry = templateCache.get(key);
  if (!entry) {
    let gltf = null;
    try {
      gltf = await loadModel(rel);
    } catch (e) {
      console.warn(`[loader] giving up on ${rel} after retries: ${e.message} — placing empty placeholder`);
    }
    if (!gltf) {
      const wrap = new THREE.Group();
      wrap.name = rel;
      wrap.userData.footprint = { hx: 0.5, hz: 0.5, h: size, w: 1, d: 1 };
      wrap.userData.rel = rel;
      wrap.userData.failed = true;
      entry = { wrap, skinned: false, failed: true, gltf: null };
    } else {
      const inner = cloneFor(gltf);
      const wrap = new THREE.Group();
      wrap.name = rel;
      if (rxDeg) inner.rotation.x = THREE.MathUtils.degToRad(rxDeg);
      if (rzDeg) inner.rotation.z = THREE.MathUtils.degToRad(rzDeg);
      wrap.add(inner);
      normalize(wrap, mode, size, trim);
      // Bake the (unscaled) centring/grounding offset into inner; wrap scale applies it correctly.
      const off = wrap.userData._off || { x: 0, y: 0, z: 0 };
      inner.position.set(off.x, off.y, off.z); wrap.position.set(0, 0, 0);
      wrap.userData.rel = rel;
      enableShadows(wrap);
      // Cheap sharpness win: anisotropy 4 on colour/normal maps (once per texture).
      wrap.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          for (const key of ['map', 'normalMap']) {
            const tx = m?.[key];
            if (tx && !seenTextures.has(tx)) {
              seenTextures.add(tx);
              try { tx.anisotropy = 4; } catch { /* texture may be immutable */ }
            }
          }
        }
      });
      entry = { wrap, skinned: hasSkinned(wrap), gltf };
    }
    templateCache.set(key, entry);
  }

  const g = cloneTemplate(entry);
  // footprint must reflect placement rotation about Y (swap hx/hz at 90/270)
  let fp = { ...(g.userData.footprint || { hx: 0.5, hz: 0.5, h: size, w: 1, d: 1 }) };
  if (Math.abs(Math.sin(rotY)) > 0.7) { const t = fp.hx; fp.hx = fp.hz; fp.hz = t; }
  g.userData.footprint = fp;
  g.userData.rel = rel;
  if (entry.failed) g.userData.failed = true;
  g.position.set(opts.x || 0, opts.y || 0, opts.z || 0);
  g.rotation.y = rotY;
  if (opts.parent) opts.parent.add(g);
  return g;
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
