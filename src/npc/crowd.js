// Crowd (W5): walkers, vendors, cows, Gabbar the goat, goons + boss Tiger Tandon.
// Contract: CONTRACT.md §5 + director brief for this module. Units = metres, y=0 ground.
//
// Public API used by main / missions / HUD:
//   new Crowd(ctx)            ctx = {scene, camera, placeModel, loadModel, colliders,
//                                   targets:[], fx, audio, getPlayerPos(), pois}
//   await crowd.init()        all placeModel calls happen here (constructor cannot await)
//   crowd.update(dt)          drives walkers/vendors/cows/gabbar/enemies
//   crowd.walkers[]           {group, pos, rel, waypoints, wp, dir, speed, phase}
//   crowd.vendors[]           {group, pos, rel, baseRotY, phase}
//   crowd.cows[]              {group, pos, kind:'bull'|'aurochs', cleared, home:{x,z}, wanderTarget}
//   crowd.clearCow(cow) -> cow|false   (idem by index/group also accepted)
//   crowd.gabbar              {group, pos, vel, ram(), update(dt), ramCooldown01, cooldown}
//   crowd.ram() -> bool       dash Gabbar at nearest enemy/cow (6s cooldown)
//   crowd.ramCooldown01       1 = ram ready, 0 = just used (HUD bar fill)
//   crowd.goons[] / crowd.enemies (= goons) / crowd.boss
//        enemy = {group, pos, hp, maxHp, alive, active, vel:{x,z}, attackCd, home,
//                 hit(dmg, from), update(dt), isBoss, chaseSpeed, punchDmg}
//   crowd.spawnGoons()        show + activate + reset the 3 warehouse goons
//   crowd.activateBoss()      Tiger becomes active, emits 'boss-active'
//   crowd.bullClips           animation clip names found on bull.glb at runtime
// Enemies + boss are pushed into ctx.targets as
//   {pos, get hp(), hit(dmg, from), group, enemy, isBoss} for the player punch system.
import * as THREE from 'three';
import { S, emit, addBhaukaal, hurtPlayer } from '../core/state.js';
import { Input } from '../core/input.js';
import { resolveCircle } from '../core/physics.js';
import { HERO } from '../core/registry.js';
import {
  placeModel as placeModelDefault,
  loadModel as loadModelDefault,
  startAnim,
} from '../core/loader.js';

const TAU = Math.PI * 2;
const RAM_RANGE = 8;
const RAM_COOLDOWN = 6;
// Level perk: Gabbar's ram recharges 5% faster per player level (floor 3s).
const ramCooldownMax = () => Math.max(3, RAM_COOLDOWN * (1 - 0.05 * ((S.level || 1) - 1)));
const RAM_DASH_SPEED = 14;
const RAM_DASH_TIME = 0.45;
const RAM_DAMAGE = 25;
const COW_CLEAR_SPEED = 2.5;
const GOON_HP = 30;
const BOSS_HP = 150;
const GABBAR_MAX_SPEED = 8;

function finite(v, fallback = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function rand(a, b) {
  return a + Math.random() * (b - a);
}
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function angleDelta(from, to) {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
}
function turnToward(current, target, dt, rate = 8) {
  const a = 1 - Math.exp(-rate * Math.max(dt, 0));
  return current + angleDelta(current, target) * a;
}
function deg(rad) {
  return (rad * 180) / Math.PI;
}

// ---- walker loops -----------------------------------------------------------
function plazaLoop() {
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    pts.push({ x: Math.cos(a) * 13, z: 14 + Math.sin(a) * 13 });
  }
  return pts;
}
function avenueLoop(sign) {
  return [
    { x: 7 * sign, z: -55 },
    { x: 7 * sign, z: 55 },
  ];
}
function marketLoop() {
  return [
    { x: 8, z: -12 },
    { x: 34, z: -12 },
  ];
}
function ewLoop(sign) {
  return [
    { x: -55, z: 7 * sign },
    { x: 55, z: 7 * sign },
  ];
}
function mallLoop() {
  return [
    { x: -14, z: -45 },
    { x: -14, z: -10 },
  ];
}
function rectLoop(cx, cz, hw, hd) {
  return [
    { x: cx - hw, z: cz - hd },
    { x: cx + hw, z: cz - hd },
    { x: cx + hw, z: cz + hd },
    { x: cx - hw, z: cz + hd },
  ];
}
function startOnPath(points, mode) {
  const segs = [];
  let total = 0;
  if (mode === 'loop') {
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      segs.push({ a, b, len, next: (i + 1) % points.length });
      total += len;
    }
  } else {
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      segs.push({ a, b, len, next: i + 1 });
      total += len;
    }
  }
  let d = Math.random() * total;
  for (const s of segs) {
    if (d <= s.len || s === segs[segs.length - 1]) {
      const t = s.len > 1e-6 ? Math.min(1, Math.max(0, d / s.len)) : 0;
      return {
        x: s.a.x + (s.b.x - s.a.x) * t,
        z: s.a.z + (s.b.z - s.a.z) * t,
        wp: s.next,
        dir: 1,
        heading: Math.atan2(s.b.x - s.a.x, s.b.z - s.a.z),
      };
    }
    d -= s.len;
  }
  const p = points[0];
  return { x: p.x, z: p.z, wp: 1 % points.length, dir: 1, heading: 0 };
}

// ---- character / placement specs (exact registry rel paths) ------------------
const C = (name) => `02-characters/${name}`;
// v2: walkers are generated from a plan (42 total) cycling these rels with
// scale variation; first 12 get a warm material tint so duplicates read as
// different people. Loops cover every district's sidewalks (see init()).
const WALKER_RELS = [
  { rel: C('indian_man_in_dhoti.glb') },
  { rel: C('indian_old_village_man.glb') },
  { rel: C('indian_village_character_3d_model_green.glb') },
  { rel: C('indian_village_man_character_3d_model.glb') },
  { rel: C('indian_village_man_character_3d_model (1).glb') },
  { rel: C('indian_village_man_character_3d_model (3).glb') },
  { rel: C('indian_village_man_character_3d_model (4).glb') },
  { rel: C('indian_male_character.glb') },
  { rel: C('semi_cartoon_-_indian_human_3d_character.glb') },
  { rel: C('indian_man_rich.glb') },
  { rel: C('chibi_indian_child.glb'), sizeBase: 1.15 }, // kid: scaled down
  { rel: C('rudra_cartoon_indian_character..glb') },
  { rel: C('indian_character_named_sanjay_t_pose_with_rigged.glb') },
  { rel: C('free_fire_character_in_indian_look.glb') },
  { rel: C('indian_farmer.glb') },
  { rel: C('indian_male_metaverse_avatar_in_formal_dress.glb') },
];
const WALKER_PLAN = [
  ['plaza', 8], ['avenueE', 5], ['avenueW', 5], ['avenueN', 4], ['avenueS', 4],
  ['market', 4], ['mall', 3], ['temple', 3], ['industrial', 3], ['ring', 3],
]; // 42 walkers
const VENDOR_SPECS = [
  { rel: C('indian_farmer.glb'), x: 9, z: -14, rotYDeg: -90 }, // facing west (street)
  { rel: C('indian_male_metaverse_avatar_in_formal_dress.glb'), x: 13, z: -4, rotYDeg: -90 },
  { rel: C('indian_man_in_dhoti.glb'), x: -3, z: 20, rotYDeg: 80 }, // tapri side, faces east/plaza
  { rel: C('indian_village_character_3d_model_green.glb'), x: 22.2, z: -13.4, rotYDeg: 20 }, // kirana helper
  { rel: C('semi_cartoon_-_indian_human_3d_character.glb'), x: 18.4, z: -9.9, rotYDeg: -20 }, // salon front (open sidewalk)
  { rel: C('indian_man_rich.glb'), x: 28.4, z: -8.4, rotYDeg: 0 }, // paan front
  { rel: C('indian_village_man_character_3d_model (1).glb'), x: 25.4, z: -13.2, rotYDeg: 15 }, // kirana 2nd
  { rel: C('indian_village_man_character_3d_model (3).glb'), x: 12, z: -4, rotYDeg: -90 }, // bhelpuri delivery
  { rel: C('indian_male_character.glb'), x: -30, z: -24, rotYDeg: 90 }, // mall boutique, faces east
  { rel: C('indian_village_man_character_3d_model (4).glb'), x: 31, z: 27.2, rotYDeg: -90 }, // industrial gate
  { rel: C('free_fire_character_in_indian_look.glb'), x: 25.8, z: 11.2, rotYDeg: 180 }, // garage front, faces north
  { rel: C('indian_old_village_man.glb'), x: -28.8, z: 43.2, rotYDeg: -120 }, // Pappu Pandit by the mandap (pois.pandit)
  { rel: C('indian_police_officer.glb'), x: 6, z: -86, rotYDeg: 0 }, // station
  { rel: C('chibi_indian_child.glb'), x: -4, z: 22, rotYDeg: 0, size: 1.15 }, // Chintu at tapri
  { rel: C('indian_village_man_character_3d_model (1).glb'), x: -6, z: 28, rotYDeg: 180 }, // chai customer
];
const BULL_REL = '03-animals/bull.glb';
const AUROCHS_REL = '03-animals/aurochs.glb';
const COW_WANDER_TARGETS = [
  { x: -30, z: -30 }, // bull -> NW field, off-road
  { x: 30, z: -34 }, // aurochs 1 -> NE field
  { x: -34, z: -18 }, // aurochs 2 -> west field
];
const GOON_RELS = [
  C('indian_male_metaverse_avatar_in_formal_dress.glb'),
  C('indian_village_character_3d_model_green.glb'),
  C('semi_cartoon_-_indian_human_3d_character.glb'),
  C('indian_village_man_character_3d_model.glb'),
];
// Spawn formation offsets (relative to the fight POI) per set-piece, so goons never
// materialise inside walls/props: warehouse yard (M4) and the wedding aisle (M6).
const GOON_OFFSET_SETS = {
  warehouse: [
    { x: -3.2, z: -2.6 },
    { x: 0.2, z: 2.4 },
    { x: 2.8, z: -2.4 },
    { x: 4.2, z: 1.8 },
  ],
  wedding_front: [
    { x: -3.0, z: 2.2 },
    { x: 0, z: 2.5 },
    { x: 3.2, z: 1.6 },
    { x: -1.2, z: -3.2 },
  ],
};
const GOON_OFFSETS = GOON_OFFSET_SETS.warehouse;
const BOSS_REL = C('indian_man_rich.glb');

export class Crowd {
  constructor(ctx = {}) {
    this.ctx = ctx || {};
    this.scene = this.ctx.scene || null;
    this.colliders = Array.isArray(this.ctx.colliders) ? this.ctx.colliders : [];
    this.targets = Array.isArray(this.ctx.targets) ? this.ctx.targets : [];
    if (!Array.isArray(this.ctx.targets)) this.ctx.targets = this.targets;
    this.pois = this.ctx.pois || {};

    this.walkers = [];
    this.vendors = [];
    this.cows = [];
    this.goons = [];
    this.enemies = this.goons; // CONTRACT §5: `enemies` = the goons; boss is separate
    this.boss = null;
    this.bossEnemy = null;
    this.tiger = null;
    this.gabbar = null;
    this.gabbarGroup = null;
    this.bullClips = [];

    this._time = 0;
    this._ready = false;
    this._initStarted = false;
    this._gabbarCd = 0;
    this._gabbarVel = { x: 0, z: 0 };
    this._gabbarPhase = 0;
    this._gabbarDash = null;
  }

  /** 1 = ram ready, 0 = just used. HUD bar fill. */
  get ramCooldown01() {
    return Math.max(0, Math.min(1, 1 - this._gabbarCd / ramCooldownMax()));
  }
  get gabbarCooldown01() {
    return this.ramCooldown01;
  }

  // ---- ctx helpers (re-read every frame: main may swap arrays/objects) -----
  _colliders() {
    const c = this.ctx?.colliders ?? this.colliders;
    return Array.isArray(c) ? c : [];
  }
  _targets() {
    const t = this.ctx?.targets ?? this.targets;
    return Array.isArray(t) ? t : [];
  }
  _poi(key, fallback) {
    const p = this.ctx?.pois?.[key] ?? this.pois?.[key];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) return { x: p.x, z: p.z };
    return { x: fallback.x, z: fallback.z };
  }
  _playerPos() {
    try {
      const p = this.ctx?.getPlayerPos?.();
      if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) return p;
    } catch { /* fall through */ }
    const pl = this.ctx?.player;
    const gp = pl?.group?.position ?? pl?.pos;
    if (gp && Number.isFinite(gp.x) && Number.isFinite(gp.z)) return gp;
    return { x: -2, y: 0, z: 28 };
  }
  _playerHeading() {
    const pl = this.ctx?.player;
    try {
      if (pl) {
        if (typeof pl.faceHeading === 'function') {
          const h = pl.faceHeading();
          if (Number.isFinite(h)) return h;
        } else if (Number.isFinite(pl.faceHeading)) return pl.faceHeading;
        if (Number.isFinite(pl.heading)) return pl.heading;
        const gy = pl.group?.rotation?.y;
        if (Number.isFinite(gy)) return gy;
      }
    } catch { /* fall through */ }
    const cy = this.ctx?.camera?.rotation?.y;
    // Camera looks along -Z; convert to our +Z-forward heading convention.
    if (Number.isFinite(cy)) return cy + Math.PI;
    return Math.PI; // facing north (-Z), the spawn heading
  }
  _fxBurst(pos, opts = {}) {
    try {
      const fx = this.ctx?.fx;
      if (fx?.burst && pos) {
        const y = Number.isFinite(pos.y) ? pos.y + 0.5 : 0.8;
        fx.burst(new THREE.Vector3(finite(pos.x), y, finite(pos.z)), opts);
      }
    } catch { /* fx is optional decoration */ }
  }
  _audioHit() {
    try {
      this.ctx?.audio?.hit?.();
    } catch { /* audio is optional */ }
  }

  async _place(rel, { x = 0, z = 0, rotYDeg = 0, size = undefined } = {}) {
    const place = this.ctx?.placeModel || placeModelDefault;
    const parent = this.ctx?.scene || this.scene || undefined;
    return place(rel, { parent, x, z, rotYDeg, size });
  }
  async _load(rel) {
    const load = this.ctx?.loadModel || loadModelDefault;
    return load(rel);
  }

  // ---- baked-clip animation (v2 rigging) -------------------------------------
  _setupCharAnim(group) {
    try {
      const clips = group?.userData?.gltf?.animations || [];
      if (!clips.length || !clips.some((c) => c.name === 'Walk')) return null;
      const mixer = startAnim(group, 'Walk');
      if (!mixer) return null;
      const walk = group.userData.action || null;
      let idle = null;
      const ic = clips.find((c) => c.name === 'Idle');
      if (ic && walk) {
        idle = mixer.clipAction(ic);
        idle.setLoop(THREE.LoopRepeat, Infinity);
        idle.weight = 0;
        idle.enabled = false;
        idle.play();
      }
      if (walk) { walk.weight = 0; walk.enabled = false; }
      return { mixer, walk, idle, walkW: 0 };
    } catch {
      return null;
    }
  }

  /** Drive walk/idle weights from current speed; returns true if clip-driven. */
  _setAnim(anim, dt, speedNow, stride = 1.45) {
    if (!anim) return false;
    const target = speedNow > 0.3 ? 1 : 0;
    anim.walkW += (target - anim.walkW) * Math.min(1, dt * 7);
    if (anim.walk) {
      anim.walk.enabled = anim.walkW > 0.02;
      anim.walk.weight = anim.walkW;
      anim.walk.timeScale = clamp(speedNow / stride, 0.6, 1.8);
    }
    if (anim.idle) {
      const iw = clamp(1 - anim.walkW, 0, 1);
      anim.idle.enabled = iw > 0.02;
      anim.idle.weight = iw;
    }
    try { anim.mixer.update(dt); } catch { /* noop */ }
    return true;
  }

  _applyTint(group) {
    const k = rand(0.85, 1.1);
    const kr = Math.min(1.15, k * 1.04), kg = k, kb = k * 0.93;
    const tint = (m) => {
      if (!m || typeof m.clone !== 'function') return m;
      const c = m.clone();
      if (c.color) {
        c.color.r = clamp(c.color.r * kr, 0, 1.2);
        c.color.g = clamp(c.color.g * kg, 0, 1.2);
        c.color.b = clamp(c.color.b * kb, 0, 1.2);
      }
      return c;
    };
    group.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      o.material = Array.isArray(o.material) ? o.material.map(tint) : tint(o.material);
    });
  }

  // ---- lifecycle ------------------------------------------------------------
  async init() {
    if (this._initStarted) return this;
    this._initStarted = true;
    if (Array.isArray(this.ctx?.colliders)) this.colliders = this.ctx.colliders;
    if (Array.isArray(this.ctx?.targets)) this.targets = this.ctx.targets;
    else this.ctx.targets = this.targets;
    this.pois = this.ctx?.pois || this.pois || {};

    // Walkers — 42 people (v2) on sidewalk loops around every district.
    const loops = {
      plaza: { points: plazaLoop(), mode: 'loop' },
      avenueE: { points: avenueLoop(1), mode: 'pingpong' },
      avenueW: { points: avenueLoop(-1), mode: 'pingpong' },
      avenueN: { points: ewLoop(-1), mode: 'pingpong' },
      avenueS: { points: ewLoop(1), mode: 'pingpong' },
      market: { points: marketLoop(), mode: 'pingpong' },
      mall: { points: mallLoop(), mode: 'pingpong' },
      // ghat: loops the open chowk south of the guest chairs
      temple: { points: rectLoop(-30, 35, 5, 3), mode: 'loop' },
      // industrial: small rectangle inside the yard, clear of forklift/barrels/goon homes
      industrial: { points: rectLoop(41.4, 33.4, 2, 5.4), mode: 'loop' },
      ring: { points: rectLoop(0, 0, 58, 58), mode: 'loop' },
    };
    let wi = 0;
    for (const [loopName, count] of WALKER_PLAN) {
      const loop = loops[loopName];
      for (let i = 0; i < count; i++, wi++) {
        const relSpec = WALKER_RELS[wi % WALKER_RELS.length];
        const scaleF = rand(0.92, 1.08);
        const size = (relSpec.sizeBase || 1.75) * scaleF;
        const start = startOnPath(loop.points, loop.mode);
        const group = await this._place(relSpec.rel, {
          x: start.x,
          z: start.z,
          rotYDeg: deg(start.heading),
          size,
        });
        if (!group) continue;
        group.rotation.y = start.heading;
        if (wi < 12) this._applyTint(group); // tinted duplicates (first 12)
        this.walkers.push({
          group,
          pos: group.position,
          rel: relSpec.rel,
          loop: loopName,
          waypoints: loop.points,
          mode: loop.mode,
          wp: start.wp,
          dir: start.dir,
          speed: rand(1.15, 2.0),
          phase: rand(0, TAU),
          anim: this._setupCharAnim(group),
          pauseT: 0,
        });
      }
    }

    // Vendors — static at stall fronts; Idle clip where available (v2), else sway.
    for (const spec of VENDOR_SPECS) {
      const group = await this._place(spec.rel, {
        x: spec.x,
        z: spec.z,
        rotYDeg: spec.rotYDeg,
        size: spec.size,
      });
      if (!group) continue;
      this.vendors.push({
        group,
        pos: group.position,
        rel: spec.rel,
        baseRotY: finite(group.rotation?.y),
        phase: rand(0, TAU),
        anim: this._setupCharAnim(group),
      });
    }

    // Cows at cow_jam: animated bull + 2 static aurochs.
    const jam = this._poi('cow_jam', { x: 0, z: -18 });
    const bullGroup = await this._place(BULL_REL, { x: jam.x, z: jam.z, rotYDeg: 75 });
    if (bullGroup) {
      const bull = {
        group: bullGroup,
        pos: bullGroup.position,
        kind: 'bull',
        cleared: false,
        home: { x: jam.x, z: jam.z },
        homeRotY: finite(bullGroup.rotation?.y) ? bullGroup.rotation.y : 0,
        wanderTarget: null,
        phase: rand(0, TAU),
        _arrived: false,
      };
      this.cows.push(bull);
      // Record the real clip names (bull.glb clips are rig-prefixed, e.g.
      // "Bull_game_rig|Bull_game_Idle") and start the idle clip.
      let gltf = bullGroup.userData?.gltf || null;
      if (!gltf) {
        try { gltf = await this._load(BULL_REL); } catch { gltf = null; }
      }
      this.bullClips = (gltf?.animations || []).map((c) => c.name);
      this._playBullClip('idle');
    }
    const aurochsSpots = [
      { x: 3, z: -21, rotYDeg: -50 },
      { x: -3, z: -14, rotYDeg: 40 },
    ];
    for (const spot of aurochsSpots) {
      const group = await this._place(AUROCHS_REL, {
        x: spot.x,
        z: spot.z,
        rotYDeg: spot.rotYDeg,
      });
      if (!group) continue;
      this.cows.push({
        group,
        pos: group.position,
        kind: 'aurochs',
        cleared: false,
        home: { x: spot.x, z: spot.z },
        homeRotY: finite(group.rotation?.y) ? group.rotation.y : 0,
        wanderTarget: null,
        phase: rand(0, TAU),
        _arrived: false,
      });
    }

    // Cows are punch targets too (v2): Sheru's fists and Gabbar both clear them.
    for (const cow of this.cows) {
      this._targets().push({
        pos: cow.pos,
        get hp() { return cow.cleared ? 0 : 1; },
        hit: () => this.clearCow(cow),
        group: cow.group,
        isCow: true,
        kind: 'cow',
      });
    }

    // Gabbar the goat — starts at his follow point beside the (future) player.
    const follow = this._gabbarFollowPoint();
    const gabGroup = await this._place(HERO.gabbar, {
      x: follow.x,
      z: follow.z,
      rotYDeg: deg(this._playerHeading()),
    });
    if (gabGroup) {
      this.gabbarGroup = gabGroup;
      const gabbar = {
        group: gabGroup,
        pos: gabGroup.position,
        vel: this._gabbarVel,
        rel: HERO.gabbar,
        ram: () => this.ram(),
        update: (dt) => this._updateGabbar(dt),
      };
      Object.defineProperty(gabbar, 'ramCooldown01', {
        enumerable: true,
        get: () => this.ramCooldown01,
      });
      Object.defineProperty(gabbar, 'cooldown', {
        enumerable: true,
        get: () => this._gabbarCd,
      });
      gabbar.anim = this._setupCharAnim(gabGroup);
      this.gabbar = gabbar;
    }

    // Goons — hidden at the warehouse yard until spawnGoons().
    const warehouse = this._poi('warehouse', { x: 38, z: 30 });
    for (let i = 0; i < GOON_RELS.length; i++) {
      const off = GOON_OFFSETS[i] || { x: 0, z: 0 };
      await this.makeGoon(GOON_RELS[i], {
        x: warehouse.x + off.x,
        z: warehouse.z + off.z,
      });
    }

    // Boss Tiger Tandon — visible at the arena from the start, inactive.
    const arena = this._poi('boss_arena', { x: 46, z: 40 });
    const bossGroup = await this._place(BOSS_REL, {
      x: arena.x,
      z: arena.z,
      rotYDeg: -120,
      size: 1.95,
    });
    if (bossGroup) {
      const boss = this._buildEnemy(bossGroup, {
        rel: BOSS_REL,
        isBoss: true,
        home: arena,
        maxHp: BOSS_HP,
        chaseSpeed: 4.2,
        punchDmg: 14,
      });
      bossGroup.visible = true;
      boss.active = false;
      this.boss = boss;
      this.bossEnemy = boss;
      this.tiger = boss;
      this._pushTarget(boss);
    }

    this._ready = true;
    return this;
  }

  // ---- bull animation ---------------------------------------------------------
  _findBullClipName(keys) {
    const cow = this.cows.find((c) => c.kind === 'bull');
    const clips = cow?.group?.userData?.gltf?.animations || [];
    this.bullClips = clips.map((c) => c.name);
    for (const key of keys) {
      const exact = clips.find((c) => (c.name || '') === key);
      if (exact) return exact.name;
      // rig-prefixed names ("Bull_game_rig|Bull_game_Trot"): suffix / substring match
      const bySuffix = clips.find((c) => (c.name || '').toLowerCase().endsWith(key.toLowerCase()));
      if (bySuffix) return bySuffix.name;
      const bySub = clips.find((c) => (c.name || '').toLowerCase().includes(key.toLowerCase()));
      if (bySub) return bySub.name;
    }
    return null;
  }
  _playBullClip(which) {
    const cow = this.cows.find((c) => c.kind === 'bull');
    const group = cow?.group;
    if (!group) return false;
    const keys =
      which === 'trot'
        ? ['Bull_game_Trot', 'trot', 'walk', 'run']
        : ['Bull_game_Idle', 'idle'];
    const name = this._findBullClipName(keys);
    if (!name) return false;
    try {
      group.userData?.mixer?.stopAllAction?.();
      group.userData?.action?.stop?.();
    } catch { /* noop */ }
    try {
      startAnim(group, name); // exact full clip name (loader matches by name)
      cow._clip = name;
      return true;
    } catch {
      return false;
    }
  }

  // ---- cows -------------------------------------------------------------------
  clearCow(input) {
    let cow = null;
    if (typeof input === 'number') cow = this.cows[input] || null;
    else if (input) {
      cow =
        this.cows.find(
          (c) =>
            c === input ||
            c.group === input ||
            (input.group && c.group === input.group) ||
            (input.pos && c.pos === input.pos),
        ) ||
        (input.group && input.pos && 'cleared' in input ? input : null);
    }
    if (!cow || cow.cleared) return false;
    const idx = this.cows.indexOf(cow);
    const target = COW_WANDER_TARGETS[idx] || COW_WANDER_TARGETS[0];
    cow.cleared = true;
    cow.wanderTarget = { x: target.x, z: target.z };
    cow._arrived = false;
    if (cow.kind === 'bull') this._playBullClip('trot');
    try {
      this.ctx?.fx?.dustPuff?.(cow.pos);
    } catch { /* optional */ }
    emit('cow-cleared', cow);
    addBhaukaal(8);
    return cow;
  }

  /** Bring every cow back to its home spot, uncleared (mission replay / New Game). */
  resetCows() {
    for (const cow of this.cows) {
      cow.cleared = false;
      cow.wanderTarget = null;
      cow._arrived = false;
      if (cow.home && cow.pos) {
        cow.pos.x = cow.home.x;
        cow.pos.z = cow.home.z;
        cow.pos.y = 0;
      }
      if (cow.group?.rotation) {
        cow.group.rotation.x = 0;
        cow.group.rotation.z = 0;
        if (finite(cow.homeRotY)) cow.group.rotation.y = cow.homeRotY;
      }
      if (cow.kind === 'bull') this._playBullClip('idle');
    }
    return this.cows;
  }

  // ---- enemies ------------------------------------------------------------------
  async makeGoon(rel, pos = { x: 0, z: 0 }, opts = {}) {
    const home = { x: finite(pos?.x), z: finite(pos?.z) };
    const group = await this._place(rel, {
      x: home.x,
      z: home.z,
      rotYDeg: finite(opts.rotYDeg),
      size: opts.size,
    });
    if (!group) return null;
    const goon = this._buildEnemy(group, {
      rel,
      isBoss: false,
      home,
      maxHp: opts.hp ?? GOON_HP,
      chaseSpeed: opts.chaseSpeed ?? 3.4,
      punchDmg: opts.punchDmg ?? 8,
    });
    group.visible = false;
    goon.active = false;
    this._pushTarget(goon);
    if (!this.goons.includes(goon)) this.goons.push(goon);
    return goon;
  }

  _buildEnemy(group, {
    rel = '',
    isBoss = false,
    home = { x: 0, z: 0 },
    maxHp = GOON_HP,
    chaseSpeed = 3.4,
    punchDmg = 8,
  } = {}) {
    const baseScale = Number.isFinite(group?.scale?.x) && group.scale.x !== 0
      ? group.scale.x
      : 1;
    const enemy = {
      group,
      pos: group.position,
      rel,
      kind: isBoss ? 'boss' : 'goon',
      isBoss,
      hp: maxHp,
      maxHp,
      alive: true,
      active: false,
      vel: { x: 0, z: 0 }, // knockback velocity, decays in update
      attackCd: 0,
      aggroR: 15,
      attackR: isBoss ? 2.2 : 1.8,
      chaseSpeed,
      punchDmg,
      home: { x: home.x, z: home.z },
      baseScale,
      fallT: 0,
      popT: 0,
      _bobPhase: rand(0, TAU),
      target: null,
    };
    enemy.hit = (dmg, from) => {
      if (!enemy.alive) return enemy;
      const d = Math.max(0, Number(dmg) || 0);
      if (d <= 0) return enemy;
      enemy.hp = Math.max(0, enemy.hp - d);
      // Knockback: 4 m/s directly away from the hit source.
      const fx = Number.isFinite(from?.x) ? from.x : enemy.pos.x;
      const fz = Number.isFinite(from?.z) ? from.z : enemy.pos.z;
      let dx = enemy.pos.x - fx;
      let dz = enemy.pos.z - fz;
      let len = Math.hypot(dx, dz);
      if (len < 1e-4) {
        const ry = finite(group.rotation?.y);
        dx = Math.sin(ry);
        dz = Math.cos(ry);
        len = 1;
      }
      enemy.vel.x = (dx / len) * 4;
      enemy.vel.z = (dz / len) * 4;
      enemy.popT = 0.18; // scale pop, decayed in update (relative to baseScale)
      if (enemy.isBoss) emit('boss-hit', enemy, d);
      if (enemy.hp <= 0) {
        enemy.alive = false;
        enemy.fallT = 0;
        if (enemy.isBoss) {
          emit('boss-dead', enemy);
          addBhaukaal(30);
        } else {
          emit('enemy-down', enemy);
          addBhaukaal(6);
        }
      }
      return enemy;
    };
    enemy.update = (dt) => this._updateEnemy(enemy, dt);
    enemy._anim = this._setupCharAnim(group);
    return enemy;
  }

  _pushTarget(enemy) {
    const targets = this._targets();
    const entry = {
      pos: enemy.pos,
      get hp() {
        return enemy.hp;
      },
      hit: (d, f) => enemy.hit(d, f),
      group: enemy.group,
      enemy,
      isBoss: enemy.isBoss,
      kind: enemy.kind,
    };
    targets.push(entry);
    enemy.target = entry;
    return entry;
  }

  _resetEnemy(enemy, activate) {
    if (!enemy) return;
    enemy.hp = enemy.maxHp;
    enemy.alive = true;
    enemy.active = !!activate;
    enemy.vel.x = 0;
    enemy.vel.z = 0;
    enemy.attackCd = 0;
    enemy.fallT = 0;
    enemy.popT = 0;
    if (typeof enemy.pos?.set === 'function') enemy.pos.set(enemy.home.x, 0, enemy.home.z);
    else if (enemy.pos) {
      enemy.pos.x = enemy.home.x;
      enemy.pos.y = 0;
      enemy.pos.z = enemy.home.z;
    }
    if (enemy.group?.rotation) {
      enemy.group.rotation.x = 0;
      enemy.group.rotation.z = 0;
    }
    try {
      enemy.group?.scale?.setScalar?.(enemy.baseScale);
    } catch { /* noop */ }
    if (enemy.group) enemy.group.visible = true;
  }

  /**
   * Activate + reset goons for a fight set-piece.
   * Accepts a legacy numeric count or opts: { count, set, offsets, poi }
   *   set: 'warehouse' | 'wedding_front' (GOON_OFFSET_SETS); offsets overrides it;
   *   poi: POI key or {x,z} — base for the offsets (defaults to 'warehouse').
   * Any goon beyond `count` is parked hidden.
   */
  spawnGoons(opts) {
    const o = typeof opts === 'number' ? { count: opts } : (opts || {});
    const count = Number.isFinite(o.count) && o.count > 0 ? Math.min(this.goons.length, o.count) : this.goons.length;
    let base = { x: 38, z: 30 };
    let offsets = null;
    if (Array.isArray(o.offsets)) {
      offsets = o.offsets;
      if (o.poi) base = this._resolveSpawnPoi(o.poi, 'warehouse');
    } else if (typeof o.poi === 'string' || (o.poi && Number.isFinite(o.poi.x))) {
      const key = typeof o.poi === 'string' ? o.poi : '';
      base = this._resolveSpawnPoi(o.poi, 'warehouse');
      offsets = GOON_OFFSET_SETS[key] || GOON_OFFSET_SETS.warehouse;
    } else {
      base = this._resolveSpawnPoi(o.set || 'warehouse', 'warehouse');
      offsets = GOON_OFFSET_SETS[o.set] || GOON_OFFSET_SETS.warehouse;
    }
    for (let i = 0; i < this.goons.length; i++) {
      const g = this.goons[i];
      if (i < count) {
        const off = offsets[i % offsets.length] || { x: 0, z: 0 };
        g.home = { x: base.x + off.x, z: base.z + off.z };
        this._resetEnemy(g, true);
      } else {
        this._resetEnemy(g, false);
        // Parked goons are not part of this fight: hp 0 marks them "down" for
        // objectives/targets (a 3-goon fight must not wait on the hidden 4th).
        g.hp = 0;
        g.alive = false;
        g.active = false;
        if (g.group) g.group.visible = false;
      }
    }
    emit('goons-spawned', this.goons.slice(0, count));
    return this.goons.slice(0, count);
  }

  _resolveSpawnPoi(poi, fallbackKey) {
    if (poi && typeof poi === 'object' && Number.isFinite(poi.x) && Number.isFinite(poi.z)) {
      return { x: poi.x, z: poi.z };
    }
    const key = typeof poi === 'string' && poi ? poi : fallbackKey;
    const p = this.pois?.[key] || this._poi(key, null);
    if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) return { x: p.x, z: p.z };
    return { x: 38, z: 30 };
  }

  /** Deactivate + hide every goon (mission retry/abort: no one left chasing). */
  hideGoons() {
    for (const g of this.goons) {
      this._resetEnemy(g, false);
      if (g.group) g.group.visible = false;
    }
    return this.goons;
  }

  spawnEnemies() {
    return this.spawnGoons();
  }

  activateBoss() {
    const boss = this.boss;
    if (!boss) return null;
    if (!boss.alive) this._resetEnemy(boss, false);
    boss.group.visible = true;
    if (boss.active) return boss;
    boss.active = true;
    emit('boss-active', boss);
    return boss;
  }

  /** Full reset for mission retry (missions.js calls this when present). */
  resetBoss() {
    if (!this.boss) return null;
    this._resetEnemy(this.boss, false);
    return this.boss;
  }

  // ---- Gabbar -------------------------------------------------------------------
  _gabbarFollowPoint() {
    const pp = this._playerPos();
    const h = this._playerHeading();
    const fx = Math.sin(h);
    const fz = Math.cos(h);
    const rx = -fz; // right-hand side when facing (fx, fz): facing north -> east
    const rz = fx;
    // Behind-right, magnitude sqrt(1.25^2 + 1.0^2) ~= 1.6 m.
    return {
      x: pp.x - fx * 1.25 + rx * 1.0,
      z: pp.z - fz * 1.25 + rz * 1.0,
      heading: h,
    };
  }

  ram() {
    if (!this.gabbar || this._gabbarDash || this._gabbarCd > 0) return false;
    if (!(S.mode === 'playing' || S.mode === 'driving')) return false;
    const gp = this.gabbar.pos;
    let best = null;
    let bestKind = null;
    let bestD2 = RAM_RANGE * RAM_RANGE;
    const consider = (obj, kind) => {
      if (!obj?.pos) return;
      const dx = obj.pos.x - gp.x;
      const dz = obj.pos.z - gp.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = obj;
        bestKind = kind;
      }
    };
    for (const g of this.goons) {
      if (g.alive && g.active) consider(g, 'enemy');
    }
    if (this.boss?.alive) consider(this.boss, 'enemy');
    for (const c of this.cows) {
      if (!c.cleared) consider(c, 'cow');
    }

    let dirX;
    let dirZ;
    let dash;
    if (best) {
      const dx = best.pos.x - gp.x;
      const dz = best.pos.z - gp.z;
      const len = Math.hypot(dx, dz);
      if (len > 1e-4) {
        dirX = dx / len;
        dirZ = dz / len;
      } else {
        const h = this._playerHeading();
        dirX = Math.sin(h);
        dirZ = Math.cos(h);
      }
      dash = {
        t: 0,
        dur: RAM_DASH_TIME,
        speed: RAM_DASH_SPEED,
        dirX,
        dirZ,
        target: best,
        targetKind: bestKind,
        hop: false,
        hitDone: false,
      };
    } else {
      // No target in range: comic hop forward (player's facing), 2 m.
      const h = this._playerHeading();
      dirX = Math.sin(h);
      dirZ = Math.cos(h);
      dash = {
        t: 0,
        dur: 0.35,
        speed: 2 / 0.35,
        dirX,
        dirZ,
        target: null,
        targetKind: null,
        hop: true,
        hitDone: false,
      };
    }
    this._gabbarDash = dash;
    this._gabbarCd = ramCooldownMax();
    this.gabbar.vel.x = dirX * dash.speed;
    this.gabbar.vel.z = dirZ * dash.speed;
    if (this.gabbar.group?.rotation) {
      this.gabbar.group.rotation.y = Math.atan2(dirX, dirZ);
    }
    try {
      this.ctx?.fx?.dustPuff?.(gp);
    } catch { /* optional */ }
    emit('gabbar-ram', best, this.gabbar);
    return true;
  }

  _updateGabbar(dt) {
    if (!this.gabbar) return;
    this._gabbarCd = Math.max(0, this._gabbarCd - dt);
    if (Input.pressedSpecial) this.ram();
    const group = this.gabbar.group;
    const pos = this.gabbar.pos;
    const vel = this._gabbarVel;

    if (this._gabbarDash) {
      const d = this._gabbarDash;
      d.t += dt;
      pos.x += d.dirX * d.speed * dt;
      pos.z += d.dirZ * d.speed * dt;
      vel.x = d.dirX * d.speed;
      vel.z = d.dirZ * d.speed;
      const p = d.dur > 0 ? Math.min(1, d.t / d.dur) : 1;
      pos.y = d.hop ? Math.sin(p * Math.PI) * 0.45 : (this.gabbar.anim ? 0 : Math.abs(Math.sin(d.t * 16)) * 0.1);
      this._setAnim(this.gabbar.anim, dt, d.speed, 1.1);
      group.rotation.y = Math.atan2(d.dirX, d.dirZ);
      group.rotation.z = Math.sin(d.t * 16) * 0.06;
      if (d.target && !d.hitDone) {
        const tp = d.target.pos;
        const dist = Math.hypot(tp.x - pos.x, tp.z - pos.z);
        if (dist < 1.2) {
          d.hitDone = true;
          if (d.targetKind === 'enemy') {
            d.target.hit(RAM_DAMAGE, { x: pos.x, z: pos.z });
            this._fxBurst(pos, { color: 0xffd23f, n: 20, speed: 5, life: 0.45 });
            this._audioHit();
            emit('gabbar-hit', d.target);
          } else if (d.targetKind === 'cow') {
            this.clearCow(d.target);
            emit('gabbar-hit', d.target);
          }
          this._gabbarDash = null;
          vel.x = 0;
          vel.z = 0;
        }
      }
      if (this._gabbarDash && d.t >= d.dur) {
        this._gabbarDash = null;
        pos.y = 0;
        group.rotation.z = 0;
        vel.x = 0;
        vel.z = 0;
      }
      if (this._gabbarDash) resolveCircle(pos, 0.35, this._colliders());
      return;
    }

    // Follow: behind-right of the player, catch up at up to 8 m/s.
    const fp = this._gabbarFollowPoint();
    const dx = fp.x - pos.x;
    const dz = fp.z - pos.z;
    const dist = Math.hypot(dx, dz);
    const blend = 1 - Math.exp(-8 * dt);
    if (dist > 0.45) {
      const speed = Math.min(GABBAR_MAX_SPEED, dist * 2.0);
      vel.x += ((dx / dist) * speed - vel.x) * blend;
      vel.z += ((dz / dist) * speed - vel.z) * blend;
    } else {
      vel.x -= vel.x * blend;
      vel.z -= vel.z * blend;
      if (Math.hypot(vel.x, vel.z) < 0.05) {
        vel.x = 0;
        vel.z = 0;
      }
    }
    pos.x += vel.x * dt;
    pos.z += vel.z * dt;
    resolveCircle(pos, 0.35, this._colliders());
    const speedNow = Math.hypot(vel.x, vel.z);
    if (speedNow > 0.35) {
      group.rotation.y = turnToward(group.rotation.y, Math.atan2(vel.x, vel.z), dt, 8);
    } else {
      group.rotation.y = turnToward(group.rotation.y, fp.heading, dt, 5);
    }
    if (this._setAnim(this.gabbar.anim, dt, speedNow, 1.1)) {
      pos.y = 0;
      group.rotation.z *= Math.exp(-8 * dt);
    } else {
      this._gabbarPhase += dt * (speedNow > 0.35 ? 5 + speedNow * 1.6 : 2.2);
      pos.y =
        speedNow > 0.35
          ? Math.abs(Math.sin(this._gabbarPhase)) *
            (0.03 + Math.min(0.09, speedNow * 0.012))
          : Math.abs(Math.sin(this._gabbarPhase)) * 0.015;
      group.rotation.z = Math.sin(this._gabbarPhase) * (speedNow > 0.35 ? 0.055 : 0.02);
    }
    group.rotation.x = 0;
  }

  // ---- per-frame updates ---------------------------------------------------------
  _advanceWalker(w) {
    if (w.mode === 'loop') {
      w.wp = (w.wp + 1) % w.waypoints.length;
      return;
    }
    const last = w.waypoints.length - 1;
    w.wp += w.dir;
    if (w.wp >= last) {
      w.wp = last;
      w.dir = -1;
    } else if (w.wp <= 0) {
      w.wp = 0;
      w.dir = 1;
    }
  }

  _updateWalkers(dt) {
    const colliders = this._colliders();
    for (const w of this.walkers) {
      let speedNow = 0;
      if (w.pauseT > 0) {
        w.pauseT -= dt; // crossing pause at loop endpoints (looks both ways)
      } else {
        let target = w.waypoints[w.wp];
        let dx = target.x - w.pos.x;
        let dz = target.z - w.pos.z;
        let dist = Math.hypot(dx, dz);
        if (dist < 0.35) {
          const atEnd = w.mode === 'pingpong' && (w.wp === 0 || w.wp === w.waypoints.length - 1);
          this._advanceWalker(w);
          if (atEnd && Math.random() < 0.6) w.pauseT = rand(0, 0.8);
          target = w.waypoints[w.wp];
          dx = target.x - w.pos.x;
          dz = target.z - w.pos.z;
          dist = Math.hypot(dx, dz);
        }
        if (w.pauseT <= 0 && dist > 1e-4) {
          const step = Math.min(w.speed * dt, dist);
          w.pos.x += (dx / dist) * step;
          w.pos.z += (dz / dist) * step;
          speedNow = w.speed;
          w.group.rotation.y = turnToward(
            w.group.rotation.y,
            Math.atan2(dx, dz),
            dt,
            8,
          );
        }
      }
      resolveCircle(w.pos, 0.4, colliders);
      w.phase += dt * (w.speed * 4.5);
      const animated = this._setAnim(w.anim, dt, speedNow);
      if (animated) {
        w.pos.y = 0;
        w.group.rotation.z *= Math.exp(-8 * dt);
      } else {
        const m = speedNow > 0 ? 1 : 0;
        w.pos.y = Math.abs(Math.sin(w.phase)) * 0.055 * m;
        w.group.rotation.z = Math.sin(w.phase) * 0.045 * m;
      }
      w.group.rotation.x = 0;
    }
    // Gentle separation so duplicate-model walkers don't overlap on shared loops.
    const ws = this.walkers;
    for (let i = 0; i < ws.length; i++) {
      for (let j = i + 1; j < ws.length; j++) {
        const a = ws[i].pos, b = ws[j].pos;
        const dx = b.x - a.x, dz = b.z - a.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 0.49 && d2 > 1e-6) {
          const d = Math.sqrt(d2);
          const push = ((0.7 - d) / 2) * 0.5;
          const ux = dx / d, uz = dz / d;
          a.x -= ux * push; a.z -= uz * push;
          b.x += ux * push; b.z += uz * push;
        }
      }
    }
  }

  _updateVendors(dt) {
    const t = this._time;
    for (const v of this.vendors) {
      if (this._setAnim(v.anim, dt || 0.016, 0)) {
        v.pos.y = 0;
        continue; // Idle clip breathing replaces sway
      }
      v.group.rotation.z = Math.sin(t * 1.2 + v.phase) * 0.025;
      v.group.rotation.y = v.baseRotY + Math.sin(t * 0.35 + v.phase) * 0.07;
      v.pos.y = Math.abs(Math.sin(t * 0.8 + v.phase)) * 0.015;
    }
  }

  _updateCows(dt) {
    const t = this._time;
    const colliders = this._colliders();
    for (const cow of this.cows) {
      if (cow.kind === 'bull') {
        try {
          cow.group?.userData?.mixer?.update?.(dt);
        } catch { /* noop */ }
      }
      if (cow.cleared && cow.wanderTarget && !cow._arrived) {
        const dx = cow.wanderTarget.x - cow.pos.x;
        const dz = cow.wanderTarget.z - cow.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.7) {
          const step = Math.min(COW_CLEAR_SPEED * dt, dist);
          cow.pos.x += (dx / dist) * step;
          cow.pos.z += (dz / dist) * step;
          cow.group.rotation.y = turnToward(
            cow.group.rotation.y,
            Math.atan2(dx, dz),
            dt,
            6,
          );
          resolveCircle(cow.pos, 0.9, colliders);
          cow.phase += dt * 7;
          if (cow.kind !== 'bull') {
            cow.pos.y = Math.abs(Math.sin(cow.phase)) * 0.05;
          }
          cow.group.rotation.z = Math.sin(cow.phase) * 0.03;
        } else {
          cow._arrived = true;
          cow.pos.y = 0;
          cow.group.rotation.z = 0;
          if (cow.kind === 'bull') this._playBullClip('idle');
        }
      } else if (cow.kind === 'aurochs') {
        // Static head-ish sway (no clips on aurochs.glb).
        cow.group.rotation.x = Math.sin(t * 0.6 + cow.phase) * 0.02;
        cow.group.rotation.z = Math.sin(t * 0.8 + cow.phase) * 0.02;
        cow.pos.y = Math.abs(Math.sin(t * 0.9 + cow.phase)) * 0.015;
      } else {
        cow.pos.y = 0;
        cow.group.rotation.z = 0;
      }
    }
  }

  _updateEnemy(enemy, dt) {
    if (!enemy?.group) return;
    const group = enemy.group;
    // Scale pop decay (relative to the placeModel normalisation scale).
    try {
      if (enemy.popT > 0) {
        enemy.popT = Math.max(0, enemy.popT - dt);
        group.scale?.setScalar?.(enemy.baseScale * (1 + 0.07 * (enemy.popT / 0.18)));
      } else if (group.scale?.x !== enemy.baseScale) {
        group.scale?.setScalar?.(enemy.baseScale);
      }
    } catch { /* noop */ }

    // Knockback slide (applies alive or dead).
    if (enemy.vel.x || enemy.vel.z) {
      enemy.pos.x += enemy.vel.x * dt;
      enemy.pos.z += enemy.vel.z * dt;
      const decay = Math.exp(-4 * dt);
      enemy.vel.x *= decay;
      enemy.vel.z *= decay;
      if (Math.hypot(enemy.vel.x, enemy.vel.z) < 0.02) {
        enemy.vel.x = 0;
        enemy.vel.z = 0;
      }
      resolveCircle(enemy.pos, 0.45, this._colliders());
    }

    if (!enemy.alive) {
      this._setAnim(enemy._anim, dt, 0); // settle into idle while the root falls
      enemy.fallT = Math.min(1, (enemy.fallT || 0) + dt / 0.4);
      const ease = 1 - Math.pow(1 - enemy.fallT, 2);
      group.rotation.x = -(Math.PI / 2) * ease;
      group.rotation.z *= Math.exp(-6 * dt);
      enemy.pos.y = 0;
      return;
    }
    group.rotation.x += (0 - group.rotation.x) * (1 - Math.exp(-10 * dt));

    enemy._bobPhase += dt * 2;
    if (!enemy.active || S.mode === 'menu') {
      // Idle clip (boss breathes at the arena) else idle sway. Chase/punch AI
      // is skipped in menu mode.
      if (this._setAnim(enemy._anim, dt, 0)) {
        enemy.pos.y = 0;
        group.rotation.z *= Math.exp(-8 * dt);
      } else {
        enemy.pos.y = Math.abs(Math.sin(enemy._bobPhase)) * 0.012;
        group.rotation.z = Math.sin(enemy._bobPhase * 0.8) * 0.018;
      }
      return;
    }

    enemy.attackCd = Math.max(0, enemy.attackCd - dt);
    const pp = this._playerPos();
    const dx = pp.x - enemy.pos.x;
    const dz = pp.z - enemy.pos.z;
    const dist = Math.hypot(dx, dz);
    let moving = false;
    if (dist < (enemy.aggroR || 15) && dist > 1e-4) {
      group.rotation.y = turnToward(group.rotation.y, Math.atan2(dx, dz), dt, 8);
      if (dist > 1.25) {
        const sp = enemy.chaseSpeed || 3.4;
        enemy.pos.x += (dx / dist) * sp * dt;
        enemy.pos.z += (dz / dist) * sp * dt;
        moving = true;
      }
      if (
        dist < (enemy.attackR || 1.8) &&
        enemy.attackCd <= 0 &&
        (S.mode === 'playing' || S.mode === 'driving')
      ) {
        enemy.attackCd = 1.1;
        hurtPlayer(enemy.punchDmg || 8);
        emit('enemy-punch', enemy);
        this._fxBurst(pp, { color: 0xff5544, n: 10, speed: 3, life: 0.3 });
      }
    }
    if (moving) resolveCircle(enemy.pos, 0.45, this._colliders());
    enemy._bobPhase += dt * (moving ? 7 : 0);
    if (this._setAnim(enemy._anim, dt, moving ? (enemy.chaseSpeed || 3.4) : 0)) {
      enemy.pos.y = 0;
      group.rotation.z *= Math.exp(-8 * dt);
    } else {
      enemy.pos.y = moving
        ? Math.abs(Math.sin(enemy._bobPhase)) * 0.05
        : Math.abs(Math.sin(enemy._bobPhase)) * 0.012;
      group.rotation.z = Math.sin(enemy._bobPhase) * (moving ? 0.05 : 0.018);
    }
  }

  update(dt) {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    if (step <= 0) return;
    this._time += step;
    if (Array.isArray(this.ctx?.colliders)) this.colliders = this.ctx.colliders;
    if (!this._ready) return;
    this._updateWalkers(step);
    this._updateVendors(step);
    this._updateCows(step);
    this._updateGabbar(step);
    const all = this.boss ? [...this.goons, this.boss] : this.goons;
    for (const e of all) this._updateEnemy(e, step);
  }
}
