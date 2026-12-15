// fx/fx.js — pooled particle FX (W10). Two THREE.Points pools, 1500 particles each:
// additive (sparks / sparkles) and normal-blending (dust / steam / confetti).
// Dead particles are parked at y=-999. Allocation is round-robin per pool.
import * as THREE from 'three';

const CAPACITY = 1500;
const PARK_Y = -999;
const CONFETTI_PALETTE = [0xff9f1c, 0x2ec4b6, 0xff5d8f, 0xffd23f];
const GOLD_SPARKLES = [0xffcc33, 0xffd76a, 0xffe9a8];

function rand(min, max) {
  return min + Math.random() * (max - min);
}

// Uniform random direction on a sphere, returned as [x, y, z].
function randomDir() {
  const u = Math.random() * 2 - 1;
  const theta = Math.random() * Math.PI * 2;
  const s = Math.sqrt(Math.max(0, 1 - u * u));
  return [s * Math.cos(theta), u, s * Math.sin(theta)];
}

// Accepts {x,y,z}, a THREE.Vector3, an [x,y,z] array, or a bare {x,z}
// (targets/POIs are {x,z}-only). y defaults to 0.5 when undefined, so a
// ground-level {x,z} spawn still lifts slightly off the plane; an explicit
// y (including 0) is honoured.
function normPos(pos) {
  if (Array.isArray(pos)) {
    return {
      x: Number.isFinite(pos[0]) ? pos[0] : 0,
      y: Number.isFinite(pos[1]) ? pos[1] : 0.5,
      z: Number.isFinite(pos[2]) ? pos[2] : 0,
    };
  }
  if (!pos || typeof pos !== 'object') return { x: 0, y: 0.5, z: 0 };
  return {
    x: Number.isFinite(pos.x) ? pos.x : 0,
    y: Number.isFinite(pos.y) ? pos.y : 0.5,
    z: Number.isFinite(pos.z) ? pos.z : 0,
  };
}

// Hex number / '#rrggbb' / [r,g,b] / CSS string -> [r,g,b] floats (0..1).
function colorRgb(color) {
  if (typeof color === 'number') {
    return [
      ((color >> 16) & 255) / 255,
      ((color >> 8) & 255) / 255,
      (color & 255) / 255,
    ];
  }
  if (Array.isArray(color) && color.length >= 3) {
    const div = color.some((v) => v > 1) ? 255 : 1;
    return [color[0] / div, color[1] / div, color[2] / div];
  }
  if (typeof color === 'string') {
    const hex = color.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      const n = parseInt(hex, 16);
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
    const c = new THREE.Color(color);
    return [c.r, c.g, c.b];
  }
  return colorRgb(0xffcc33);
}

// Soft round sprite so particles don't render as hard squares (QA fix).
let _softCircleTex = null;
function makeSoftCircleTexture() {
  if (_softCircleTex) return _softCircleTex;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.85)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  _softCircleTex = new THREE.CanvasTexture(c);
  return _softCircleTex;
}

function createPool(name, additive) {
  const positions = new Float32Array(CAPACITY * 3);
  const colors = new Float32Array(CAPACITY * 3);
  const baseColors = new Float32Array(CAPACITY * 3);
  for (let i = 0; i < CAPACITY; i++) positions[i * 3 + 1] = PARK_Y;

  const geometry = new THREE.BufferGeometry();
  const positionAttr = new THREE.BufferAttribute(positions, 3);
  positionAttr.setUsage(THREE.DynamicDrawUsage);
  const colorAttr = new THREE.BufferAttribute(colors, 3);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positionAttr);
  geometry.setAttribute('color', colorAttr);

  const material = new THREE.PointsMaterial({
    size: 0.22,
    vertexColors: true,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    sizeAttenuation: true,
    alphaMap: makeSoftCircleTexture(),
    depthTest: true,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });

  const points = new THREE.Points(geometry, material);
  points.name = additive ? 'fx-add-points' : 'fx-normal-points';
  points.frustumCulled = false;
  points.renderOrder = additive ? 11 : 10;

  const vel = new Float32Array(CAPACITY * 3);

  // Per-particle JS fields. `positions`/`colors` share storage with the
  // geometry attributes; baseColors keeps the unfaded colour for the fade.
  return {
    name,
    additive,
    capacity: CAPACITY,
    cursor: 0,
    points,
    geometry,
    material,
    positionAttr,
    colorAttr,
    positions,
    position: positions,
    colors,
    color: colors,
    baseColors,
    vel,
    velocities: vel,
    life: new Float32Array(CAPACITY),
    maxLife: new Float32Array(CAPACITY),
    gravity: new Float32Array(CAPACITY),
    drag: new Float32Array(CAPACITY),
    flutter: new Uint8Array(CAPACITY),
    sizes: new Float32Array(CAPACITY),
  };
}

export class Fx {
  constructor(scene) {
    // Accept a Scene, or a ctx-like object carrying one.
    const realScene = scene && scene.isScene ? scene : scene?.scene?.isScene ? scene.scene : scene;
    this.scene = realScene ?? null;
    this.capacity = CAPACITY;
    this.time = 0;
    this.bhaukaalMode = false;
    this.bhaukaal = false;
    this._bhaukaalControlled = false;
    this.steamPos = null;
    this._steamAcc = 0;

    const add = createPool('add', true);
    const normal = createPool('normal', false);

    this.pools = { add, normal };
    this.addPool = add;
    this.normalPool = normal;
    this.addPoints = add.points;
    this.normalPoints = normal.points;

    if (this.scene && typeof this.scene.add === 'function') {
      this.scene.add(add.points);
      this.scene.add(normal.points);
    }
  }

  _resolvePool(pool) {
    if (pool && typeof pool === 'object' && pool.points && pool.positions) return pool;
    if (typeof pool === 'string' && pool.toLowerCase().includes('norm')) return this.pools.normal;
    return this.pools.add;
  }

  // Allocate the next round-robin slot in a pool and initialise one particle.
  _spawn(pool, x, y, z, vx, vy, vz, r, g, b, life, gravity, drag = 0, flutter = 0, size = 0.22) {
    const idx = pool.cursor;
    pool.cursor = (pool.cursor + 1) % pool.capacity;
    const i3 = idx * 3;
    pool.positions[i3] = x;
    pool.positions[i3 + 1] = y;
    pool.positions[i3 + 2] = z;
    pool.vel[i3] = vx;
    pool.vel[i3 + 1] = vy;
    pool.vel[i3 + 2] = vz;
    pool.baseColors[i3] = r;
    pool.baseColors[i3 + 1] = g;
    pool.baseColors[i3 + 2] = b;
    pool.colors[i3] = r;
    pool.colors[i3 + 1] = g;
    pool.colors[i3 + 2] = b;
    pool.life[idx] = life;
    pool.maxLife[idx] = life;
    pool.gravity[idx] = gravity;
    pool.drag[idx] = drag;
    pool.flutter[idx] = flutter ? 1 : 0;
    pool.sizes[idx] = size;
    pool.positionAttr.needsUpdate = true;
    pool.colorAttr.needsUpdate = true;
    return idx;
  }

  burst(pos, { color = 0xffcc33, n = 24, speed = 6, life = 0.6, gravity = -5, up = 3, pool = 'add' } = {}) {
    const p = normPos(pos);
    const target = this._resolvePool(pool);
    const [r, g, b] = colorRgb(color);
    const count = Math.max(0, Math.floor(n) || 0);
    const plife = life > 0 ? life : 0.6;
    for (let k = 0; k < count; k++) {
      const d = randomDir();
      const mag = speed * (0.35 + 0.65 * Math.random());
      this._spawn(
        target,
        p.x, p.y, p.z,
        d[0] * mag, d[1] * mag + up, d[2] * mag,
        r, g, b, plife, gravity,
      );
    }
    return count;
  }

  confetti(pos) {
    const p = normPos(pos);
    const pool = this.pools.normal;
    for (let k = 0; k < 70; k++) {
      const [r, g, b] = colorRgb(CONFETTI_PALETTE[Math.floor(Math.random() * CONFETTI_PALETTE.length)]);
      this._spawn(
        pool,
        p.x + rand(-0.15, 0.15), p.y + rand(0, 0.2), p.z + rand(-0.15, 0.15),
        rand(-2.8, 2.8), rand(3.5, 6.5), rand(-2.8, 2.8),
        r, g, b, 1.4, -2.5, 1.4, 1,
      );
    }
    return 70;
  }

  dustPuff(pos) {
    const p = normPos(pos);
    const [r, g, b] = colorRgb(0xd8b98a);
    for (let k = 0; k < 10; k++) {
      this._spawn(
        this.pools.normal,
        p.x + rand(-0.25, 0.25), p.y + rand(0, 0.15), p.z + rand(-0.25, 0.25),
        rand(-1.2, 1.2), rand(0.3, 1.0), rand(-1.2, 1.2),
        r, g, b, 0.8, 0.6, 1.8,
      );
    }
    return 10;
  }

  sparkHit(pos) {
    return this.burst(pos, {
      color: 0xfff3b0,
      n: 14,
      speed: 7,
      life: 0.3,
      gravity: -6,
      up: 2.5,
      pool: 'add',
    });
  }

  // Continuous steam emitter origin (tapri kettle). Pass null to stop.
  setSteam(pos) {
    if (pos === null || pos === undefined) {
      this.steamPos = null;
      this._steamAcc = 0;
    } else {
      this.steamPos = normPos(pos);
    }
    return this.steamPos;
  }

  steamAt(pos) {
    return this.setSteam(pos);
  }

  setBhaukaal(on) {
    this.bhaukaalMode = !!on;
    this.bhaukaal = this.bhaukaalMode;
    this._bhaukaalControlled = true;
    return this.bhaukaalMode;
  }

  setBhaukaalMode(on) {
    return this.setBhaukaal(on);
  }

  // Gold sparkles around the player while bhaukaal mode is on: 3 per call
  // (per frame), spawned in a 1.5 m sphere and rising. Once setBhaukaal()
  // has been called it gates spawning; before that the caller gates by
  // only calling this in bhaukaal mode.
  updateAround(pos, dt) {
    if (!pos || (this._bhaukaalControlled && !this.bhaukaalMode)) return 0;
    void dt;
    const p = normPos(pos);
    const pool = this.pools.add;
    for (let k = 0; k < 3; k++) {
      const d = randomDir();
      const radius = 1.5 * Math.cbrt(Math.random());
      const y = Math.max(0.12, p.y + d[1] * radius);
      const [r, g, b] = colorRgb(GOLD_SPARKLES[Math.floor(Math.random() * GOLD_SPARKLES.length)]);
      this._spawn(
        pool,
        p.x + d[0] * radius, y, p.z + d[2] * radius,
        rand(-0.35, 0.35), rand(0.9, 1.7), rand(-0.35, 0.35),
        r, g, b, 0.9, 0.25, 0.4,
      );
    }
    return 3;
  }

  _emitSteam(dt) {
    this._steamAcc += dt * 6;
    let count = Math.floor(this._steamAcc);
    if (count <= 0) return;
    if (count > 120) {
      count = 120;
      this._steamAcc = 0;
    } else {
      this._steamAcc -= count;
    }
    const o = this.steamPos;
    for (let k = 0; k < count; k++) {
      const grey = rand(0.8, 0.97);
      this._spawn(
        this.pools.normal,
        o.x + rand(-0.1, 0.1), o.y + rand(0, 0.08), o.z + rand(-0.1, 0.1),
        rand(-0.12, 0.12), 0.8, rand(-0.12, 0.12),
        grey, grey, Math.min(1, grey * 1.02), 1.6, 0.15, 0.25, 0, 0.16,
      );
    }
  }

  _integratePool(pool, dt) {
    const { positions, colors, baseColors, vel, life, maxLife, gravity, drag, flutter } = pool;
    const additive = pool.additive;
    for (let i = 0; i < pool.capacity; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      const i3 = i * 3;
      if (life[i] <= 0) {
        life[i] = 0;
        positions[i3] = 0;
        positions[i3 + 1] = PARK_Y;
        positions[i3 + 2] = 0;
        vel[i3] = 0;
        vel[i3 + 1] = 0;
        vel[i3 + 2] = 0;
        colors[i3] = 0;
        colors[i3 + 1] = 0;
        colors[i3 + 2] = 0;
        continue;
      }
      vel[i3 + 1] += gravity[i] * dt;
      if (flutter[i]) {
        vel[i3] += Math.sin(this.time * 10 + i) * dt * 2;
      }
      const d = drag[i];
      if (d > 0) {
        const f = Math.exp(-d * dt);
        vel[i3] *= f;
        vel[i3 + 1] *= f;
        vel[i3 + 2] *= f;
      }
      positions[i3] += vel[i3] * dt;
      positions[i3 + 1] += vel[i3 + 1] * dt;
      positions[i3 + 2] += vel[i3 + 2] * dt;
      if (additive) {
        const ratio = Math.max(0, Math.min(1, life[i] / maxLife[i]));
        colors[i3] = baseColors[i3] * ratio;
        colors[i3 + 1] = baseColors[i3 + 1] * ratio;
        colors[i3 + 2] = baseColors[i3 + 2] * ratio;
      } else {
        colors[i3] = baseColors[i3];
        colors[i3 + 1] = baseColors[i3 + 1];
        colors[i3 + 2] = baseColors[i3 + 2];
      }
    }
    pool.positionAttr.needsUpdate = true;
    pool.colorAttr.needsUpdate = true;
  }

  update(dt) {
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.time += step;
    if (this.steamPos && step > 0) this._emitSteam(step);
    this._integratePool(this.pools.add, step);
    this._integratePool(this.pools.normal, step);
  }
}

export default Fx;
