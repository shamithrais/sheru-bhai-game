// PlayerController: Sheru locomotion, procedural walk cycle, orbit camera, punches.
// Per CONTRACT.md §2 + director brief (brief numbers win where they differ:
// pitch clamp 0.08..1.15, sprint 7.5, punch range 2.2m, combo window 1.1s).
import * as THREE from 'three';
import { Input } from '../core/input.js';
import { S, on, emit, addBhaukaal } from '../core/state.js';
import { resolveCircle } from '../core/physics.js';
import { HERO } from '../core/registry.js';
import { placeModel as placeModelDefault, startAnim } from '../core/loader.js';

// Rotation.y is set to atan2(move.x, move.z) + FACE_OFFSET. sheru_bhai.glb is
// authored facing +X (verified by rig detection: toe/foot direction +X), so the
// offset that maps model forward onto the movement direction is -90deg.
export const FACE_OFFSET = -Math.PI / 2;

const SPAWN = { x: -2, z: 28 };
const WALK_SPEED = 4.2;
const SPRINT_SPEED = 7.5;
const BHAUKAAL_SPEED_MULT = 1.35;
const GRAVITY = -14;
const JUMP_VELOCITY = 5.2;
const PITCH_MIN = 0.08;
const PITCH_MAX = 1.15;
const DIST_MIN = 3;
const DIST_MAX = 14;
const LOOK_SENS = 0.005;
const ZOOM_SENS = 0.01;
const CAMERA_UP = 1.4;
const PLAYER_RADIUS = 0.45;
const PUNCH_COOLDOWN = 0.35;
const PUNCH_DURATION = 0.22;
const COMBO_WINDOW = 1.1;
const PUNCH_DAMAGE = [12, 12, 22]; // [jab, cross, finisher]
const PUNCH_RANGE = 2.2;
const PUNCH_DOT = 0.2;
const NORTH_HEADING = () => Math.PI + FACE_OFFSET; // atan2(0,-1): facing -Z

function finiteOr(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
function shortestAngleDelta(from, to) {
  return wrapAngle(to - from);
}
function setVec3(v, x, y, z) {
  if (!v) return;
  if (typeof v.set === 'function') v.set(x, y, z);
  else { v.x = x; v.y = y; v.z = z; }
}

export class PlayerController {
  /**
   * @param ctx {scene, camera, placeModel, colliders, targets, fx, audio}
   * colliders/targets/fx/audio are re-read from ctx every frame/punch, so main
   * may replace or mutate those arrays/objects after construction.
   */
  constructor(ctx = {}) {
    this.ctx = ctx || {};
    this.scene = this.ctx.scene || null;
    this.camera = this.ctx.camera || null;
    this.colliders = this.ctx.colliders || [];
    this.targets = this.ctx.targets || [];
    this.fx = this.ctx.fx || null;
    this.audio = this.ctx.audio || null;

    // Persistent root group (exists synchronously, before the async GLB load
    // resolves). The loaded Sheru group is attached as a child (`model`), so
    // main can safely read `pos`/`group` on the very first frame.
    this.group = new THREE.Group();
    this.group.name = 'SheruPlayer';
    this.group.position.set(SPAWN.x, 0, SPAWN.z);
    this.group.rotation.y = NORTH_HEADING(); // spawn facing north (-Z)
    if (this.scene && typeof this.scene.add === 'function') this.scene.add(this.group);
    this.model = null;
    this.ready = false;

    // Orbit camera rig. yaw=0 -> camera south of player, looking north (-Z).
    // Defaults (pitch/dist) are not fixed by the contract; chosen for gameplay.
    this.yaw = 0;
    this.pitch = 0.42;
    this.dist = 8;
    this._smoothFocus = new THREE.Vector3(SPAWN.x, 0, SPAWN.z);
    this._tmpFocus = new THREE.Vector3();
    this._tmpDesired = new THREE.Vector3();
    this._tmpLook = new THREE.Vector3();
    this._snapCamera = true;

    // Locomotion / vertical
    this.vy = 0;
    this.jumpY = 0;
    this.grounded = true;
    this.speed = 0; // current horizontal speed (m/s), for HUD/debug
    this._vel = { x: 0, z: 0 }; // smoothed horizontal velocity (v2)
    this._mixer = null; this._walkAction = null; this._idleAction = null; this._walkW = 0;
    this._squash = 1; this._modelBaseScaleY = 1;
    this.time = 0;
    this.walkPhase = 0;
    this._moveBlend = 0;

    // Driving / follow-cam (vehicle seat pos supplied by main via setFollow)
    this.driving = false;
    this.followPos = null;

    // Death latch, set by state event; cleared only by respawn() (hp is main's job)
    this.dead = false;
    this._unsubDead = on('player-dead', () => {
      this.dead = true;
      this.speed = 0;
    });

    // Punching. comboIdx = index of the NEXT punch (0,1,2; 2 = finisher).
    this.punchCooldown = 0;
    this.punchActive = 0; // seconds remaining of punch visual (HUD may read > 0)
    this.comboIdx = 0;
    this.comboTimer = 0;
    this._punchTwistDir = 1;

    this._loadSheru();
    this._updateCamera(0); // snap initial camera behind spawn
  }

  _loadSheru() {
    const place = this.ctx.placeModel || placeModelDefault;
    Promise.resolve()
      .then(() => place(HERO.sheru, {
        mode: 'height',
        size: 1.8,
        x: SPAWN.x,
        z: SPAWN.z,
      }))
      .then((model) => {
        if (!model) return;
        this.model = model;
        // placeModel already grounded/centred the model; parent it under the
        // player root at local origin so root position/rotation drive it.
        setVec3(model.position, 0, 0, 0);
        if (model.rotation) model.rotation.set(0, 0, 0);
        this.group.add(model);
        this._modelBaseScaleY = Number.isFinite(model.scale?.y) && model.scale.y !== 0 ? model.scale.y : 1;
        this._setupAnim(model);
        this.ready = true;
      })
      .catch((err) => {
        // Keep the invisible root playable (camera/collision still work).
        console.error('[player] Sheru model load failed:', err);
      });
  }

  /** Wire baked Walk/Idle clips (v2 rigging) if Sheru's GLB has them. */
  _setupAnim(model) {
    try {
      const clips = model?.userData?.gltf?.animations || [];
      if (!clips.length || !clips.some((c) => c.name === 'Walk')) return;
      const mixer = startAnim(model, 'Walk');
      if (!mixer) return;
      this._mixer = mixer;
      this._walkAction = model.userData.action || null;
      const idleClip = clips.find((c) => c.name === 'Idle');
      if (idleClip && this._walkAction) {
        const ia = mixer.clipAction(idleClip);
        ia.setLoop(THREE.LoopRepeat, Infinity);
        ia.weight = 0;
        ia.enabled = false;
        ia.play();
        this._idleAction = ia;
      }
      if (this._walkAction) { this._walkAction.weight = 0; this._walkAction.enabled = false; this._walkW = 0; }
    } catch (e) {
      console.warn('[player] walk anim setup failed, procedural fallback:', e?.message);
      this._mixer = null; this._walkAction = null; this._idleAction = null;
    }
  }

  _updateAnim(dt) {
    if (!this._mixer) return;
    const sp = this.speed;
    const targetW = sp > 0.3 ? (this.grounded ? 1 : 0.55) : 0;
    this._walkW += (targetW - this._walkW) * Math.min(1, dt * 8);
    if (this._walkAction) {
      this._walkAction.enabled = this._walkW > 0.02;
      this._walkAction.weight = this._walkW;
      this._walkAction.timeScale = clamp(sp / 1.45, 0.6, 2.0);
    }
    if (this._idleAction) {
      const iw = clamp(1 - this._walkW, 0, 1);
      this._idleAction.enabled = iw > 0.02;
      this._idleAction.weight = iw;
    }
    this._mixer.update(dt);
  }

  /** Live player position (Vector3). Same object as group.position. */
  get pos() { return this.group.position; }
  /** Alias for pos, for callers expecting .position. */
  get position() { return this.group.position; }
  /** Current heading: group.rotation.y in radians (raw, may exceed ±π after turns). */
  get heading() { return this.group.rotation.y; }
  /** CONTRACT §2 name for the heading getter. */
  faceHeading() { return this.group.rotation.y; }
  get isPunching() { return this.punchActive > 0; }

  _colliders() {
    const c = this.ctx?.colliders ?? this.colliders;
    return Array.isArray(c) ? c : [];
  }
  _targets() {
    const t = this.ctx?.targets ?? this.targets;
    return Array.isArray(t) ? t : [];
  }
  _fx() { return this.ctx?.fx ?? this.fx ?? null; }
  _audio() { return this.ctx?.audio ?? this.audio ?? null; }

  /** Show/hide Sheru while main/vehicles drive. Clears follow-cam on exit. */
  setDriving(on) {
    const v = !!on;
    this.driving = v;
    if (this.group) this.group.visible = !v;
    if (v) this.speed = 0;
    else this.followPos = null;
  }

  /**
   * Set the camera focus while driving (vehicle pos object, read live each
   * frame), or null to fall back to the player root position.
   */
  setFollow(v3) {
    this.followPos = v3 || null;
  }

  /**
   * Reset after death (main owns hp). headingRad is optional, in radians
   * (group.rotation.y units); defaults to facing north.
   */
  respawn(x = SPAWN.x, z = SPAWN.z, headingRad) {
    const px = finiteOr(x, SPAWN.x);
    const pz = finiteOr(z, SPAWN.z);
    this.group.position.set(px, 0, pz);
    this.group.rotation.set(
      0,
      finiteOr(headingRad, NORTH_HEADING()),
      0,
    );
    this.jumpY = 0;
    this.vy = 0;
    this.grounded = true;
    this.speed = 0;
    if (this._vel) { this._vel.x = 0; this._vel.z = 0; }
    this._squash = 1; this._walkW = 0;
    if (this.model) this.model.scale.y = this._modelBaseScaleY;
    this.dead = false;
    this.punchCooldown = 0;
    this.punchActive = 0;
    this.comboIdx = 0;
    this.comboTimer = 0;
    this.walkPhase = 0;
    this._moveBlend = 0;
    this._applyPunchVisual();
    this._smoothFocus.set(px, 0, pz);
    this._snapCamera = true;
    this._updateCamera(0);
    return this.group.position;
  }

  /** Unsubscribe from state events and detach from the scene. */
  destroy() {
    if (this._unsubDead) { this._unsubDead(); this._unsubDead = null; }
    if (this.group && typeof this.group.removeFromParent === 'function') {
      this.group.removeFromParent();
    }
  }

  _processCameraInput() {
    const dx = finiteOr(Input.lookDX, 0);
    const dy = finiteOr(Input.lookDY, 0);
    const dz = finiteOr(Input.zoomDelta, 0);
    if (dx) this.yaw = wrapAngle(this.yaw - dx * LOOK_SENS);
    if (dy) this.pitch = clamp(this.pitch + dy * LOOK_SENS, PITCH_MIN, PITCH_MAX);
    if (dz) this.dist = clamp(this.dist + dz * ZOOM_SENS, DIST_MIN, DIST_MAX);
  }

  _updateCamera(dt) {
    const camera = this.ctx?.camera || this.camera;
    if (!camera || !camera.position) return;

    const src = (this.driving && this.followPos) ? this.followPos : this.group.position;
    const fx = finiteOr(src?.x, this.group.position.x);
    const fy = finiteOr(src?.y, 0);
    const fz = finiteOr(src?.z, this.group.position.z);
    this._tmpFocus.set(fx, fy, fz);

    const cp = Math.cos(this.pitch);
    const ox = Math.sin(this.yaw) * cp * this.dist;
    const oy = Math.sin(this.pitch) * this.dist;
    const oz = Math.cos(this.yaw) * cp * this.dist;
    this._tmpDesired.set(fx + ox, fy + oy + CAMERA_UP, fz + oz);
    this._pullInCamera(fx, fy + CAMERA_UP, fz);

    const alpha = dt > 0 ? 1 - Math.exp(-10 * dt) : 0;
    if (this._snapCamera || alpha <= 0) {
      if (this._snapCamera) this._smoothFocus.copy(this._tmpFocus);
      setVec3(camera.position, this._tmpDesired.x, this._tmpDesired.y, this._tmpDesired.z);
      this._snapCamera = false;
    } else {
      this._smoothFocus.lerp(this._tmpFocus, alpha);
      if (typeof camera.position.lerp === 'function') camera.position.lerp(this._tmpDesired, alpha);
      else {
        camera.position.x += (this._tmpDesired.x - camera.position.x) * alpha;
        camera.position.y += (this._tmpDesired.y - camera.position.y) * alpha;
        camera.position.z += (this._tmpDesired.z - camera.position.z) * alpha;
      }
    }

    this._pushOutOfColliders(camera.position);
    // FOV kick: sprint +6, driving up to +8 (v2 feel)
    if (typeof camera.fov === 'number') {
      let targetFov = 58;
      if (Input.sprint && this.speed > 4.5) targetFov += 6;
      if (this.driving) {
        const drv = this.ctx?.vehicles?.driving;
        if (drv) targetFov += clamp(Math.abs(drv.speed || 0) / Math.max(1, drv.maxSpeed || 15), 0, 1) * 8;
      }
      const nf = camera.fov + (targetFov - camera.fov) * Math.min(1, Math.max(dt, 0.016) * 5);
      if (Math.abs(nf - camera.fov) > 0.05) { camera.fov = nf; camera.updateProjectionMatrix?.(); }
    }
    this._tmpLook.set(this._smoothFocus.x, this._smoothFocus.y + CAMERA_UP, this._smoothFocus.z);
    if (typeof camera.lookAt === 'function') {
      camera.lookAt(this._tmpLook.x, this._tmpLook.y, this._tmpLook.z);
    }
  }

  /** Pull the desired camera position in front of any AABB between focus and it. */
  _pullInCamera(fx0, fy0, fz0) {
    const d = this._tmpDesired;
    if (!Number.isFinite(d.x) || d.y > 6.5) return;
    const dx = d.x - fx0, dy = d.y - fy0, dz = d.z - fz0;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return;
    let tMin = 1;
    const ex = 0.35;
    for (const c of this._colliders()) {
      if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
      const hx = (Number.isFinite(c.hx) ? c.hx : 0.5) + ex;
      const hz = (Number.isFinite(c.hz) ? c.hz : 0.5) + ex;
      if (Math.abs(fx0 - c.x) < hx && Math.abs(fz0 - c.z) < hz) continue; // focus inside: skip
      let t0 = 0, t1 = 1, ok = true;
      if (Math.abs(dx) < 1e-9) { if (Math.abs(fx0 - c.x) > hx) ok = false; }
      else {
        let ta = ((c.x - hx) - fx0) / dx, tb = ((c.x + hx) - fx0) / dx;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); if (t0 > t1) ok = false;
      }
      if (!ok) continue;
      if (Math.abs(dz) < 1e-9) { if (Math.abs(fz0 - c.z) > hz) continue; }
      else {
        let ta = ((c.z - hz) - fz0) / dz, tb = ((c.z + hz) - fz0) / dz;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); if (t0 > t1) continue;
      }
      if (t0 > 0.02 && t0 < tMin) tMin = t0;
    }
    if (tMin < 1) {
      const tt = Math.min(1, Math.max(tMin * 0.92, Math.min(1, 1.4 / len)));
      d.set(fx0 + dx * tt, fy0 + dy * tt, fz0 + dz * tt);
    }
  }

  _pushOutOfColliders(p) {
    if (!p || p.y > 6.5) return;
    for (const c of this._colliders()) {
      if (!c || !Number.isFinite(c.x)) continue;
      const hx = (Number.isFinite(c.hx) ? c.hx : 0.5) + 0.35;
      const hz = (Number.isFinite(c.hz) ? c.hz : 0.5) + 0.35;
      const dx = p.x - c.x, dz = p.z - c.z;
      if (Math.abs(dx) >= hx || Math.abs(dz) >= hz) continue;
      const px = hx - Math.abs(dx), pz = hz - Math.abs(dz);
      if (px < pz) p.x = c.x + (dx >= 0 ? hx : -hx);
      else p.z = c.z + (dz >= 0 ? hz : -hz);
    }
  }

  _decayTimers(dt) {
    if (this.punchCooldown > 0) this.punchCooldown = Math.max(0, this.punchCooldown - dt);
    if (this.punchActive > 0) this.punchActive = Math.max(0, this.punchActive - dt);
    if (this.comboTimer > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) { this.comboTimer = 0; this.comboIdx = 0; }
    }
  }

  _applyPunchVisual() {
    if (!this.model) return;
    const t = this.punchActive > 0
      ? clamp(1 - this.punchActive / PUNCH_DURATION, 0, 1)
      : 0;
    const env = this.punchActive > 0 ? Math.sin(t * Math.PI) : 0;
    if (this.model.rotation) this.model.rotation.y = env * 0.5 * this._punchTwistDir;
    // Lunge along the model's visual forward within the player root:
    // (sin(FACE_OFFSET), cos(FACE_OFFSET)) in root space == +Z when offset is 0.
    const lunge = env * 0.15;
    // Lunge toward the model's authored forward in root space. FACE_OFFSET=-90deg
    // (+X authored) -> (-sin(-90), 0, cos(-90)) = (+1,0,0) ✓; FACE 0 -> +Z ✓.
    setVec3(
      this.model.position,
      -Math.sin(FACE_OFFSET) * lunge,
      0,
      Math.cos(FACE_OFFSET) * lunge,
    );
  }

  _decayWalkPose(dt) {
    const alpha = dt > 0 ? 1 - Math.exp(-10 * dt) : 0;
    this._moveBlend += (0 - this._moveBlend) * alpha;
    this.group.rotation.x += (0 - this.group.rotation.x) * alpha;
    this.group.rotation.z += (0 - this.group.rotation.z) * alpha;
    this.group.position.y = this.jumpY;
    this._applyPunchVisual();
  }

  _tryPunch() {
    if (this.punchCooldown > 0) return;
    if (this.comboTimer <= 0) this.comboIdx = 0;
    const idx = clamp(this.comboIdx | 0, 0, 2);
    const finisher = idx === 2;
    const dmg = PUNCH_DAMAGE[idx];

    this.punchCooldown = PUNCH_COOLDOWN;
    this.punchActive = PUNCH_DURATION;
    this._punchTwistDir = idx % 2 === 0 ? 1 : -1;
    this.comboIdx = finisher ? 0 : idx + 1;
    this.comboTimer = COMBO_WINDOW;

    emit('punch', dmg, finisher);
    this._audio()?.punch?.();

    const target = this._findBestTarget();
    if (!target) return;
    const tp = target.pos ?? target.group?.position;
    if (typeof target.hit === 'function') {
      target.hit(dmg, this.group.position);
    } else if (typeof target.hp === 'number') {
      target.hp -= dmg; // fallback for target entries without hit()
    } else {
      return;
    }

    emit('enemy-hit', target, dmg);
    if (finisher) emit('combo-finisher', target, dmg);
    addBhaukaal(finisher ? 10 : 4);
    // Pass the target's own pos object if it has a Y (fx-safe); plain {x,z}
    // entries get a chest-height Vector3 so fx never sees undefined Y.
    const sparkPos = (tp && Number.isFinite(tp.y))
      ? tp
      : new THREE.Vector3(tp.x, 1.2, tp.z);
    this._fx()?.sparkHit?.(sparkPos);
    this._audio()?.hit?.();
  }

  _findBestTarget() {
    // Facing derived from heading minus FACE_OFFSET, so punch direction
    // matches the movement direction that produced this heading.
    const hx = Math.sin(this.group.rotation.y - FACE_OFFSET);
    const hz = Math.cos(this.group.rotation.y - FACE_OFFSET);
    const px = this.group.position.x;
    const pz = this.group.position.z;
    const range2 = PUNCH_RANGE * PUNCH_RANGE;

    let best = null;
    let bestD2 = Infinity;
    let bestDot = -Infinity;
    for (const t of this._targets()) {
      if (!t) continue;
      if (typeof t.hp === 'number' && t.hp <= 0) continue;
      const tp = t.pos ?? t.group?.position;
      if (!tp || !Number.isFinite(tp.x) || !Number.isFinite(tp.z)) continue;
      const dx = tp.x - px;
      const dz = tp.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 > range2) continue;
      const dist = Math.sqrt(d2);
      const dot = dist > 1e-4 ? (dx / dist) * hx + (dz / dist) * hz : 1;
      if (dot <= PUNCH_DOT) continue;
      // Nearest target in the facing cone wins; dot breaks near-ties.
      if (d2 < bestD2 - 1e-9 || (Math.abs(d2 - bestD2) <= 1e-9 && dot > bestDot)) {
        best = t;
        bestD2 = d2;
        bestDot = dot;
      }
    }
    return best;
  }

  update(dt) {
    // Clamp dt so a post-tab-switch hitch cannot tunnel through colliders.
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 0;
    this.time += step;

    // Camera input is consumed in every mode (driving/dead included): main
    // clears Input edges at end of frame, we only read them here.
    this._processCameraInput();
    if (step > 0) this._decayTimers(step);

    // Driving: player is hidden, camera alone follows the vehicle focus.
    if (this.driving) {
      this.speed = 0;
      if (this._vel) { this._vel.x = 0; this._vel.z = 0; }
      if (step > 0) this._decayWalkPose(step);
      this._updateCamera(step);
      return;
    }

    // Dead: frozen (no move/jump/punch), camera still orbitable. respawn()
    // is the only way back; main owns restoring hp.
    if (this.dead) {
      this.speed = 0;
      this.vy = 0;
      if (step > 0) this._decayWalkPose(step);
      this._updateCamera(step);
      return;
    }

    if (step <= 0) {
      this._updateCamera(0);
      return;
    }

    // --- Camera-relative WASD movement -------------------------------------
    // forward = (-sinYaw, -cosYaw), right = (cosYaw, -sinYaw) in XZ.
    const axisX = clamp(finiteOr(Input.axisX, 0), -1, 1);
    const axisZ = clamp(finiteOr(Input.axisZ, 0), -1, 1);
    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);
    let mx = (-sinYaw) * axisZ + cosYaw * axisX;
    let mz = (-cosYaw) * axisZ + (-sinYaw) * axisX;
    const len = Math.hypot(mx, mz);

    let speedBase = Input.sprint ? SPRINT_SPEED : WALK_SPEED;
    speedBase *= 1 + 0.02 * ((S.level || 1) - 1); // level perk: +2% speed per level
    if (S.bhaukaalMode) speedBase *= BHAUKAAL_SPEED_MULT;

    const moving = len > 1e-4;
    // Analog magnitude preserved for touch (<1); keyboard diagonals (>1)
    // are normalised to full speed.
    const mag = Math.min(len, 1);
    let dirX = 0;
    let dirZ = 0;
    if (moving) { dirX = mx / len; dirZ = mz / len; }
    let targetSpeed = moving ? mag * speedBase : 0;
    if (this.punchActive > 0) targetSpeed *= 0.45; // punching plants your feet (v2)
    // Velocity smoothing (v2): accel 12/s grounded, 4/s airborne.
    if (!this._vel) this._vel = { x: 0, z: 0 };
    const vk = 1 - Math.exp(-(this.grounded ? 12 : 4) * step);
    this._vel.x += (dirX * targetSpeed - this._vel.x) * vk;
    this._vel.z += (dirZ * targetSpeed - this._vel.z) * vk;
    this.group.position.x += this._vel.x * step;
    this.group.position.z += this._vel.z * step;
    this.speed = Math.hypot(this._vel.x, this._vel.z);

    // --- Jump / gravity ------------------------------------------------------
    if (Input.pressedJump && this.grounded) {
      this.vy = JUMP_VELOCITY;
      this.grounded = false;
    }
    if (!this.grounded || this.jumpY > 0 || this.vy !== 0) {
      this.vy += GRAVITY * step;
      this.jumpY += this.vy * step;
      if (this.jumpY <= 0) {
        if (this.vy < -1) this._squash = 0.9; // landing squash (v2)
        this.jumpY = 0;
        this.vy = 0;
        this.grounded = true;
      }
    } else {
      this.grounded = true;
    }

    // --- Collisions (XZ only; resolveCircle also clamps world bounds) -------
    resolveCircle(this.group.position, PLAYER_RADIUS, this._colliders());

    // --- Face movement direction (shortest-angle turn) -----------------------
    if (moving) {
      const targetRotY = Math.atan2(dirX, dirZ) + FACE_OFFSET;
      const delta = shortestAngleDelta(this.group.rotation.y, targetRotY);
      this.group.rotation.y += delta * (1 - Math.exp(-10 * step));
    }

    // --- Procedural walk cycle ----------------------------------------------
    // Phase advances with distance-ish rate (speed * 1.5) instead of raw
    // t*speed so toggling sprint does not make the pose jump.
    const groundedMoving = moving && this.grounded;
    if (groundedMoving) this.walkPhase += step * this.speed * 1.5;
    const blendTarget = groundedMoving ? 1 : 0;
    const poseAlpha = 1 - Math.exp(-10 * step);
    this._moveBlend += (blendTarget - this._moveBlend) * poseAlpha;

    const useClipAnim = !!this._walkAction;
    const bobY = (!useClipAnim && this.grounded)
      ? Math.abs(Math.sin(this.walkPhase)) * 0.07 * this._moveBlend
      : 0;
    const swayTarget = (!useClipAnim && this.grounded)
      ? Math.sin(this.walkPhase) * 0.06 * this._moveBlend
      : 0;
    const leanTarget = (!useClipAnim && moving) ? this.speed * 0.012 : 0;
    this.group.rotation.z += (swayTarget - this.group.rotation.z) * poseAlpha;
    this.group.rotation.x += (leanTarget - this.group.rotation.x) * poseAlpha;
    this.group.position.y = this.jumpY + bobY;
    // Landing squash recovery (model root only; base scale from loader normalize)
    if (this.model && this._squash < 1) {
      this._squash += (1 - this._squash) * (1 - Math.exp(-8 * step));
      if (this._squash > 0.995) { this._squash = 1; this.model.scale.y = this._modelBaseScaleY; }
      else this.model.scale.y = this._modelBaseScaleY * this._squash;
    }
    this._updateAnim(step);

    // --- Punch (edge-triggered; main clears pressedPunch end of frame) -------
    if (Input.pressedPunch) this._tryPunch();
    this._applyPunchVisual();

    this._updateCamera(step);
  }
}
