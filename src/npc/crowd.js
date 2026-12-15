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
const WALKER_SPECS = [
  { rel: C('indian_man_in_dhoti.glb'), loop: 'plaza' },
  { rel: C('indian_old_village_man.glb'), loop: 'plaza' },
  { rel: C('indian_village_character_3d_model_green.glb'), loop: 'avenueE' },
  { rel: C('indian_village_man_character_3d_model.glb'), loop: 'avenueW' },
  { rel: C('indian_village_man_character_3d_model (1).glb'), loop: 'market' },
  { rel: C('indian_village_man_character_3d_model (3).glb'), loop: 'plaza' },
  { rel: C('indian_village_man_character_3d_model (4).glb'), loop: 'avenueE' },
  { rel: C('indian_male_character.glb'), loop: 'market' },
  { rel: C('semi_cartoon_-_indian_human_3d_character.glb'), loop: 'avenueW' },
  { rel: C('indian_man_rich.glb'), loop: 'plaza' },
  { rel: C('chibi_indian_child.glb'), loop: 'market', size: 1.15 }, // kid: scaled down
  { rel: C('rudra_cartoon_indian_character..glb'), loop: 'plaza' },
  { rel: C('indian_character_named_sanjay_t_pose_with_rigged.glb'), loop: 'avenueE' },
  { rel: C('free_fire_character_in_indian_look.glb'), loop: 'market' },
];
const VENDOR_SPECS = [
  { rel: C('indian_farmer.glb'), x: 9, z: -14, rotYDeg: -90 }, // facing west (street)
  { rel: C('indian_male_metaverse_avatar_in_formal_dress.glb'), x: 13, z: -4, rotYDeg: -90 },
  { rel: C('indian_man_in_dhoti.glb'), x: -3, z: 20, rotYDeg: 80 }, // tapri side, faces east/plaza
  { rel: C('indian_village_character_3d_model_green.glb'), x: 24, z: -18, rotYDeg: -90 },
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
];
const GOON_OFFSETS = [
  { x: -2, z: -2 },
  { x: 0, z: 2 },
  { x: 2, z: -1 },
];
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
    return Math.max(0, Math.min(1, 1 - this._gabbarCd / RAM_COOLDOWN));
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

  // ---- lifecycle ------------------------------------------------------------
  async init() {
    if (this._initStarted) return this;
    this._initStarted = true;
    if (Array.isArray(this.ctx?.colliders)) this.colliders = this.ctx.colliders;
    if (Array.isArray(this.ctx?.targets)) this.targets = this.ctx.targets;
    else this.ctx.targets = this.targets;
    this.pois = this.ctx?.pois || this.pois || {};

    // Walkers — 14 varied characters on 3 loops, random start point/speed/phase.
    const loops = {
      plaza: { points: plazaLoop(), mode: 'loop' },
      avenueE: { points: avenueLoop(1), mode: 'pingpong' },
      avenueW: { points: avenueLoop(-1), mode: 'pingpong' },
      market: { points: marketLoop(), mode: 'pingpong' },
    };
    for (const spec of WALKER_SPECS) {
      const loop = loops[spec.loop];
      const start = startOnPath(loop.points, loop.mode);
      const group = await this._place(spec.rel, {
        x: start.x,
        z: start.z,
        rotYDeg: deg(start.heading),
        size: spec.size,
      });
      if (!group) continue;
      group.rotation.y = start.heading;
      this.walkers.push({
        group,
        pos: group.position,
        rel: spec.rel,
        loop: spec.loop,
        waypoints: loop.points,
        mode: loop.mode,
        wp: start.wp,
        dir: start.dir,
        speed: rand(1.2, 1.9),
        phase: rand(0, TAU),
      });
    }

    // Vendors — static at stall fronts, gentle sway in update().
    for (const spec of VENDOR_SPECS) {
      const group = await this._place(spec.rel, {
        x: spec.x,
        z: spec.z,
        rotYDeg: spec.rotYDeg,
      });
      if (!group) continue;
      this.vendors.push({
        group,
        pos: group.position,
        rel: spec.rel,
        baseRotY: finite(group.rotation?.y),
        phase: rand(0, TAU),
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
        wanderTarget: null,
        phase: rand(0, TAU),
        _arrived: false,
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

  spawnGoons() {
    for (const g of this.goons) this._resetEnemy(g, true);
    emit('goons-spawned', this.goons);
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
    this._gabbarCd = RAM_COOLDOWN;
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
      pos.y = d.hop ? Math.sin(p * Math.PI) * 0.45 : Math.abs(Math.sin(d.t * 16)) * 0.1;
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
    this._gabbarPhase += dt * (speedNow > 0.35 ? 5 + speedNow * 1.6 : 2.2);
    pos.y =
      speedNow > 0.35
        ? Math.abs(Math.sin(this._gabbarPhase)) *
          (0.03 + Math.min(0.09, speedNow * 0.012))
        : Math.abs(Math.sin(this._gabbarPhase)) * 0.015;
    group.rotation.z = Math.sin(this._gabbarPhase) * (speedNow > 0.35 ? 0.055 : 0.02);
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
      let target = w.waypoints[w.wp];
      let dx = target.x - w.pos.x;
      let dz = target.z - w.pos.z;
      let dist = Math.hypot(dx, dz);
      if (dist < 0.35) {
        this._advanceWalker(w);
        target = w.waypoints[w.wp];
        dx = target.x - w.pos.x;
        dz = target.z - w.pos.z;
        dist = Math.hypot(dx, dz);
      }
      if (dist > 1e-4) {
        const step = Math.min(w.speed * dt, dist);
        w.pos.x += (dx / dist) * step;
        w.pos.z += (dz / dist) * step;
        w.group.rotation.y = turnToward(
          w.group.rotation.y,
          Math.atan2(dx, dz),
          dt,
          8,
        );
      }
      resolveCircle(w.pos, 0.4, colliders);
      w.phase += dt * (w.speed * 4.5);
      w.pos.y = Math.abs(Math.sin(w.phase)) * 0.055;
      w.group.rotation.z = Math.sin(w.phase) * 0.045;
      w.group.rotation.x = 0;
    }
  }

  _updateVendors() {
    const t = this._time;
    for (const v of this.vendors) {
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
      // Idle sway only: boss idles visibly at the arena; hidden goons are
      // invisible. Chase/punch AI is skipped in menu mode.
      enemy.pos.y = Math.abs(Math.sin(enemy._bobPhase)) * 0.012;
      group.rotation.z = Math.sin(enemy._bobPhase * 0.8) * 0.018;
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
    enemy.pos.y = moving
      ? Math.abs(Math.sin(enemy._bobPhase)) * 0.05
      : Math.abs(Math.sin(enemy._bobPhase)) * 0.012;
    group.rotation.z = Math.sin(enemy._bobPhase) * (moving ? 0.05 : 0.018);
  }

  update(dt) {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    if (step <= 0) return;
    this._time += step;
    if (Array.isArray(this.ctx?.colliders)) this.colliders = this.ctx.colliders;
    if (!this._ready) return;
    this._updateWalkers(step);
    this._updateVendors();
    this._updateCows(step);
    this._updateGabbar(step);
    const all = this.boss ? [...this.goons, this.boss] : this.goons;
    for (const e of all) this._updateEnemy(e, step);
  }
}
