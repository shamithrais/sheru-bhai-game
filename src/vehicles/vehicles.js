// Vehicles (W3) — drivable GLB vehicles + looping traffic. CONTRACT §3.
// No primitive geometry: every vehicle is a real GLB via placeModel (loader.js).
// Dynamic vehicles get NO static collider; they resolveCircle against ctx.colliders.
// Heading convention: heading θ (rad), forward = (sin θ, 0, cos θ) (+z at θ=0, north/-z at θ=π).
// group.rotation.y = θ + FRONT_OFFSETS[kind|rel] (default 0; tweak per-model if a GLB faces -z).
import { Input } from '../core/input.js';
import { resolveCircle } from '../core/physics.js';
import { S, emit, addBhaukaal } from '../core/state.js';
import { HERO, ASSET_SPECS } from '../core/registry.js';
import { placeModel as loaderPlaceModel } from '../core/loader.js';

export const FRONT_OFFSETS = {};

export const VEHICLE_SPECS = {
  bike: { maxSpeed: 16, accel: 10 },
  auto: { maxSpeed: 11, accel: 7 },
  car: { maxSpeed: 15, accel: 9 },
  bus: { maxSpeed: 9, accel: 5 },
  truck: { maxSpeed: 9, accel: 5 },
  rickshaw: { maxSpeed: 6, accel: 4 },
  jcb: { maxSpeed: 7, accel: 4 },
  forklift: { maxSpeed: 6, accel: 5 },
  excavator: { maxSpeed: 7, accel: 4 },
};

// Per-model overrides (same kind, different trim): Alto faster than Buzz.
const REL_SPECS = {
  '01-vehicles/2020_maruti_suzuki_alto_800.glb': { maxSpeed: 15, accel: 9 },
  '01-vehicles/2023_volkswagen_id_buzz_gtx.glb': { maxSpeed: 14, accel: 8 },
};

export const VEHICLE_RELS = {
  bike: HERO.basanti, // '01-vehicles/1948_indian_chief_black_hawk.glb'
  auto: HERO.auto, // '01-vehicles/autorikshaw_-_indian_tuk_tuk.glb'
  alto: '01-vehicles/2020_maruti_suzuki_alto_800.glb',
  buzz: '01-vehicles/2023_volkswagen_id_buzz_gtx.glb',
  bus: '01-vehicles/indian__bus.glb',
  tata: '01-vehicles/tata_2515.glb',
  indianTruck: '01-vehicles/indian_truck.glb',
  rickshaw: '01-vehicles/indian_ricksha.glb',
  jcb: '01-vehicles/jcb_backhoe_loader.glb',
  forklift: '01-vehicles/forklift_low_poly.glb',
  excavator: '01-vehicles/excavator.glb',
  trunks: '01-vehicles/indian_trunks.glb',
};

const SEAT_OFFSETS = {
  bike: { x: 0, y: 0.55, z: -0.1 },
  auto: { x: 0, y: 1.1, z: 0 },
  car: { x: 0, y: 1.1, z: 0 },
  bus: { x: 0, y: 1.4, z: 0 },
  truck: { x: 0, y: 1.4, z: 0 },
  rickshaw: { x: 0, y: 0.9, z: 0 },
  jcb: { x: 0, y: 1.2, z: 0 },
  forklift: { x: 0, y: 1.2, z: 0 },
  excavator: { x: 0, y: 1.4, z: 0 },
};

const WHEEL_RE = /wheel|tyre|tire/i;
const DEG = Math.PI / 180;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Roads: avenues, ring road bands, plaza circle, station forecourt (v2 off-road feel). */
function isOnRoad(x, z) {
  if (Math.abs(x) < 6.5 || Math.abs(z) < 6.5) return true;
  const ax = Math.abs(x), az = Math.abs(z);
  if (((ax >= 57 && ax <= 67) && az < 67) || ((az >= 57 && az <= 67) && ax < 67)) return true;
  const dx = x - 0, dz = z - 14;
  if (dx * dx + dz * dz < 17 * 17) return true;
  if (x >= -26 && x <= 26 && z >= -90 && z <= -79) return true;
  return false;
}

function inferKind(rel = '') {
  if (/1948|indian_chief|black_hawk/i.test(rel)) return 'bike';
  if (/autorikshaw|tuk_tuk/i.test(rel)) return 'auto';
  if (/alto|buzz/i.test(rel)) return 'car';
  if (/ricksha/i.test(rel)) return 'rickshaw';
  if (/jcb/i.test(rel)) return 'jcb';
  if (/forklift/i.test(rel)) return 'forklift';
  if (/excavator/i.test(rel)) return 'excavator';
  if (/tata|indian_truck/i.test(rel)) return 'truck';
  if (/bus/i.test(rel)) return 'bus';
  return 'car';
}

function specFor(rel, kind, opts) {
  const relSpec = REL_SPECS[rel] || {};
  const kindSpec = VEHICLE_SPECS[kind] || VEHICLE_SPECS.car;
  return {
    maxSpeed: opts.maxSpeed ?? relSpec.maxSpeed ?? kindSpec.maxSpeed,
    accel: opts.accel ?? relSpec.accel ?? kindSpec.accel,
  };
}

export class VehicleManager {
  constructor(ctx = {}) {
    this.ctx = ctx || {};
    this.scene = this.ctx.scene || null;
    this.colliders = this.ctx.colliders || [];
    if (this.ctx && !this.ctx.colliders) {
      try { this.ctx.colliders = this.colliders; } catch { /* frozen ctx: keep own list */ }
    }
    this.fx = this.ctx.fx || null;
    this.audio = this.ctx.audio || null;
    this.vehicles = [];
    this.loopVehicles = [];
    this.driving = null;
    this.thiefAuto = null;
    this.trafficCar = null;
    this.excavator = null;
    this.excavatorGroup = null;
    this._spawnPromise = null;
  }

  async _place(rel, opts) {
    const fn = this.ctx.placeModel || loaderPlaceModel;
    return fn(rel, opts);
  }

  /** Radians to add to heading for this kind/model (0 unless FRONT_OFFSETS is tweaked). */
  frontOffset(kind, rel) {
    return FRONT_OFFSETS[kind] ?? FRONT_OFFSETS[rel] ?? 0;
  }

  /**
   * Place a vehicle and register it (no static collider — dynamic).
   * @param {string} rel registry rel path
   * @param {{x,z,rotYDeg,kind,size,drivable,maxSpeed,accel}} [opts]
   *   rotYDeg is the spawn heading in degrees (180 = facing north/-z).
   * @returns {Promise<object>} vehicle {group,pos,kind,rel,heading,speed,len,radius,drivable,seatOffset,maxSpeed,accel,frontOffset}
   *   `pos` IS group.position (same Vector3 reference), so missions reading v.pos stay live.
   */
  async addDrivable(rel, opts = {}) {
    const { x = 0, z = 0, rotYDeg = 0, size, drivable = true } = opts;
    const kind = opts.kind || inferKind(rel);
    const spec = specFor(rel, kind, opts);
    const heading = rotYDeg * DEG;
    const offset = this.frontOffset(kind, rel);
    const group = await this._place(rel, {
      parent: this.scene || undefined,
      x, z, rotYDeg,
      ...(size ? { size } : {}),
    });
    if (!group.rotation) group.rotation = { x: 0, y: 0, z: 0 };
    if (!group.position) group.position = { x, y: 0, z };
    if ('order' in group.rotation) group.rotation.order = 'YXZ'; // body roll/pitch feel (v2)
    group.rotation.y = heading + offset;

    const fp = group.userData?.footprint;
    const len = fp
      ? Math.max(fp.w ?? 0, fp.d ?? 0, (fp.hx || 0) * 2, (fp.hz || 0) * 2)
      : (size ?? ASSET_SPECS[rel]?.size ?? 3);
    const radius = Math.max(0.45, len * 0.42);

    const vehicle = {
      group,
      pos: group.position,
      kind,
      rel,
      heading,
      speed: 0,
      len,
      radius,
      drivable: !!drivable,
      seatOffset: { ...(SEAT_OFFSETS[kind] || { x: 0, y: 1, z: 0 }) },
      maxSpeed: spec.maxSpeed,
      accel: spec.accel,
      frontOffset: offset,
      wheels: null,
      _wheels: null,
      rider: null,
      riderLoading: false,
      riderPromise: null,
      active: true,
      pauseT: 0,
      steer: 0, _steer: 0, _roll: 0, _pitch: 0, _hitCd: 0, offroad: false,
    };
    this.vehicles.push(vehicle);
    return vehicle;
  }

  /** Generic rectangle-loop traffic vehicle. Returns the vehicle (also has .update(dt)). */
  async _addLoopVehicle(rel, { x, z, rotYDeg, kind, waypoints, speed = 6, pauseDuration = 1.2 } = {}) {
    const v = await this.addDrivable(rel, { x, z, rotYDeg, kind, drivable: false });
    v.waypoints = (waypoints || []).map((p) => ({ x: p.x, z: p.z }));
    v.wpIndex = 0;
    v.loopSpeed = speed;
    v.cruiseSpeed = speed;
    v.pauseDuration = pauseDuration;
    v.pauseT = 0;
    v.active = true;
    v.speed = speed;
    const self = this;
    v.update = (dt) => { self._updateLoopVehicle(v, dt); };
    this.loopVehicles.push(v);
    return v;
  }

  /** Mission chase target: separate auto instance looping the ring road (±62), speed 4.6 (sprint-catchable), 1.6s corner pauses. */
  async addTrafficAuto() {
    if (this.thiefAuto) return this.thiefAuto;
    const v = await this._addLoopVehicle(HERO.auto, {
      x: 62, z: 0, rotYDeg: 180, kind: 'auto', speed: 4.6, pauseDuration: 1.6,
      waypoints: [
        { x: 62, z: -62 },
        { x: -62, z: -62 },
        { x: -62, z: 62 },
        { x: 62, z: 62 },
      ],
    });
    this.thiefAuto = v;
    return v;
  }

  /** v2 traffic: second auto on the ring, inner lane (±59), CCW, speed 6.5. */
  async addTrafficAuto2() {
    if (this.auto2) return this.auto2;
    const v = await this._addLoopVehicle(HERO.auto, {
      x: -59, z: 0, rotYDeg: 0, kind: 'auto', speed: 6.5, pauseDuration: 1.2,
      waypoints: [
        { x: -59, z: 59 },
        { x: 59, z: 59 },
        { x: 59, z: -59 },
        { x: -59, z: -59 },
      ],
    });
    this.auto2 = v;
    return v;
  }

  /** v2 traffic: bus on the ring road (±62) CW, speed 6, long corner pauses. */
  async addTrafficBus() {
    if (this.busLoop) return this.busLoop;
    const v = await this._addLoopVehicle(VEHICLE_RELS.bus, {
      x: -62, z: 0, rotYDeg: 180, kind: 'bus', speed: 6, pauseDuration: 2,
      waypoints: [
        { x: -62, z: -62 },
        { x: 62, z: -62 },
        { x: 62, z: 62 },
        { x: -62, z: 62 },
      ],
    });
    this.busLoop = v;
    return v;
  }

  /** v2 traffic: cycle rickshaw up/down the N-S avenue lane x=2.5, pauses to turn at ends. */
  async addTrafficRickshaw() {
    if (this.rickshawLoop) return this.rickshawLoop;
    const v = await this._addLoopVehicle(VEHICLE_RELS.rickshaw, {
      x: 2.5, z: -48, rotYDeg: 0, kind: 'rickshaw', speed: 5, pauseDuration: 1.5,
      waypoints: [
        { x: 2.5, z: -48 },
        { x: 2.5, z: 48 },
      ],
    });
    this.rickshawLoop = v;
    return v;
  }

  /** Second traffic vehicle: Alto clone looping the inner rectangle (±40) opposite direction, speed 8. */
  async addTrafficCar() {
    if (this.trafficCar) return this.trafficCar;
    const v = await this._addLoopVehicle(VEHICLE_RELS.alto, {
      x: 40, z: 0, rotYDeg: 0, kind: 'car', speed: 8, pauseDuration: 1.2,
      waypoints: [
        { x: 40, z: 40 },
        { x: -40, z: 40 },
        { x: -40, z: -40 },
        { x: 40, z: -40 },
      ],
    });
    this.trafficCar = v;
    return v;
  }

  /** Excavator is a static set-piece beside the hero warehouse (not drivable): capped AABB collider. */
  async _placeExcavatorStatic() {
    const EX_X = 51.5, EX_Z = 53;
    const group = await this._place(VEHICLE_RELS.excavator, {
      parent: this.scene || undefined, x: EX_X, z: EX_Z, rotYDeg: 180,
    });
    // measured GLB footprint is too wide for the yard lane: cap the solid footprint
    this.colliders.push({ x: EX_X, z: EX_Z, hx: 2.2, hz: 2.2 });
    this.excavator = group;
    this.excavatorGroup = group;
    return group;
  }

  /**
   * Spawn every drivable at its contract spot + static excavator + both traffic loops.
   * Idempotent; main should `await vehicles.init()` once (aliases: spawnAll/build/setup).
   */
  async init() {
    if (this._spawnPromise) return this._spawnPromise;
    this._spawnPromise = (async () => {
      // Facing the open chowk (+z): parked with her nose clear of the bhelpuri stall behind.
      this.basanti = await this.addDrivable(VEHICLE_RELS.bike, { x: -3, z: 20, rotYDeg: 0, kind: 'bike' });
      this.heroAuto = await this.addDrivable(VEHICLE_RELS.auto, { x: 5, z: 10, rotYDeg: 180, kind: 'auto' });
      this.altoCar = await this.addDrivable(VEHICLE_RELS.alto, { x: -20, z: -16, rotYDeg: 90, kind: 'car' });
      this.buzzCar = await this.addDrivable(VEHICLE_RELS.buzz, { x: -30, z: -34, rotYDeg: 90, kind: 'car' });
      this.bus = await this.addDrivable(VEHICLE_RELS.bus, { x: 12, z: -84, rotYDeg: 90, kind: 'bus' });
      this.tataTruck = await this.addDrivable(VEHICLE_RELS.tata, { x: 28, z: 27, rotYDeg: 90, kind: 'truck' });
      this.indianTruck = await this.addDrivable(VEHICLE_RELS.indianTruck, { x: 36, z: 16, rotYDeg: 180, kind: 'truck' });
      this.rickshaw = await this.addDrivable(VEHICLE_RELS.rickshaw, { x: 12, z: 4, rotYDeg: 180, kind: 'rickshaw' });
      this.jcb = await this.addDrivable(VEHICLE_RELS.jcb, { x: 36.8, z: 50.5, rotYDeg: 90, kind: 'jcb' });
      this.forklift = await this.addDrivable(VEHICLE_RELS.forklift, { x: 37.6, z: 28.6, rotYDeg: 0, kind: 'forklift' });
      this.trunksTruck = await this.addDrivable(VEHICLE_RELS.trunks, { x: 30, z: 20, rotYDeg: 90, kind: 'truck' });
      await this._placeExcavatorStatic();
      this.thiefAuto = await this.addTrafficAuto();
      this.trafficCar = await this.addTrafficCar();
      this.auto2 = await this.addTrafficAuto2();
      this.busLoop = await this.addTrafficBus();
      this.rickshawLoop = await this.addTrafficRickshaw();
      return this;
    })();
    try {
      await this._spawnPromise;
      return this;
    } catch (e) {
      this._spawnPromise = null; // allow a retry after a failed load
      throw e;
    }
  }

  async spawnAll() { return this.init(); }
  async spawn() { return this.init(); }
  async build() { return this.init(); }
  async setup() { return this.init(); }

  /** Closest drivable (enterable) vehicle within maxDist of pos {x,z}, or null. Excludes the one being driven. */
  nearest(pos, maxDist = 3.2) {
    if (!pos) return null;
    let best = null;
    let bestD2 = maxDist * maxDist;
    for (const v of this.vehicles) {
      if (!v.drivable || v === this.driving) continue;
      const dx = v.pos.x - pos.x;
      const dz = v.pos.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= bestD2) { best = v; bestD2 = d2; }
    }
    return best;
  }

  /**
   * Enter a vehicle. Synchronous state change (S.mode + 'driving-start'); main reacts to the
   * event (player.setDriving(true), follow v.group.position). Bike rider loads lazily.
   * Safe to `await` (returns the vehicle, not a promise).
   */
  enter(v) {
    if (!v) return null;
    if (this.driving && this.driving !== v) this.exit();
    this.driving = v;
    S.mode = 'driving';
    emit('driving-start', v);
    if (v.kind === 'bike') this._ensureRider(v);
    return v;
  }

  /** Exit current vehicle: stops it, hides bike rider, restores S.mode, emits 'driving-end' (v). */
  exit() {
    const v = this.driving;
    if (!v) {
      if (S.mode === 'driving') S.mode = 'playing';
      return null;
    }
    this.driving = null;
    v.speed = 0;
    v._steer = 0; v.steer = 0; v._roll = 0; v._pitch = 0;
    if (v.group?.rotation) { v.group.rotation.x = 0; v.group.rotation.z = 0; }
    if (v.rider) v.rider.visible = false;
    S.mode = 'playing';
    emit('vehicle-speed', 0);
    try { this.audio?.setEngine?.(0, false); } catch { /* audio optional */ }
    emit('driving-end', v);
    return v;
  }

  /** Lazily attach the rider GLB (person-on-bike model) to a bike, once. Visible only while driving it. */
  _ensureRider(v) {
    if (v.rider) { v.rider.visible = (this.driving === v); return v.rider; }
    if (v.riderLoading) return v.riderPromise;
    v.riderLoading = true;
    v.riderPromise = (async () => {
      try {
        const rider = await this._place(HERO.rider, {
          parent: v.group, x: 0, y: 0.55, z: -0.1, rotYDeg: 0,
        });
        v.rider = rider;
        v.riderLoading = false;
        rider.visible = (this.driving === v);
        return rider;
      } catch (e) {
        v.riderLoading = false;
        console.warn('[vehicles] bike rider failed to load', e);
        return null;
      }
    })();
    return v.riderPromise;
  }

  /** Spin wheel/tyre nodes once-collected (guarded); front wheels also yaw with steering (v2). */
  _spinWheels(v, dt) {
    if (v._wheels === null || v._wheels === undefined) {
      v._wheels = [];
      v.group?.traverse?.((o) => {
        if (WHEEL_RE.test(o.name || '')) v._wheels.push({ o, front: /front/i.test(o.name || '') });
      });
      v.wheels = v._wheels;
    }
    const d = v.speed * dt / Math.max(0.25, (v.radius || 1) * 0.55);
    const steerYaw = (v._steer || 0) * 0.45;
    for (const w of v._wheels) {
      if (!w.o.rotation) continue;
      w.o.rotation.x += d;
      if (w.front) w.o.rotation.y = steerYaw;
    }
  }

  _faceTarget(v, target, dt) {
    const desired = Math.atan2(target.x - v.pos.x, target.z - v.pos.z);
    const maxTurn = 2.4 * dt;
    v.heading += clamp(wrapAngle(desired - v.heading), -maxTurn, maxTurn);
    v.group.rotation.y = v.heading + v.frontOffset;
  }

  _updateLoopVehicle(v, dt) {
    if (!v || !(dt > 0) || !v.waypoints?.length) return;
    if (this.driving === v) return;
    if (v.active === false) { v.speed = 0; return; }

    if (v.pauseT > 0) {
      v.pauseT = Math.max(0, v.pauseT - dt);
      v.speed = 0;
      this._faceTarget(v, v.waypoints[v.wpIndex], dt); // turn toward next leg during the pause
      return;
    }

    const target = v.waypoints[v.wpIndex];
    const dx = target.x - v.pos.x;
    const dz = target.z - v.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= Math.max(1.5, v.loopSpeed * dt)) {
      v.pos.x = target.x;
      v.pos.z = target.z;
      v.wpIndex = (v.wpIndex + 1) % v.waypoints.length;
      v.pauseT = v.pauseDuration || 1.2;
      v.speed = 0;
      this._faceTarget(v, v.waypoints[v.wpIndex], dt);
      return;
    }

    this._faceTarget(v, target, dt);
    v.speed = v.loopSpeed;
    v.pos.x += Math.sin(v.heading) * v.speed * dt;
    v.pos.z += Math.cos(v.heading) * v.speed * dt;
    v.pos.x = clamp(v.pos.x, -116, 116);
    v.pos.z = clamp(v.pos.z, -108, 116);
    v.group.rotation.y = v.heading + v.frontOffset;
    this._spinWheels(v, dt);
  }

  _updateDriving(dt) {
    const v = this.driving;
    if (!v) return;
    const throttle = clamp(Input.axisZ || 0, -1, 1); // W/S
    const steerIn = clamp(Input.axisX || 0, -1, 1); // A/D
    // Smoothed steering (v2): kills twitch, ramps like a real steering rack.
    v._steer = (v._steer || 0) + (steerIn - (v._steer || 0)) * Math.min(1, dt * 7);
    v.steer = v._steer;
    const steer = v._steer;
    const handbrake = !!(Input.down && Input.down.has('Space'));

    const onRoad = isOnRoad(v.pos.x, v.pos.z);
    if (onRoad === v.offroad) { /* unchanged */ }
    else { v.offroad = !onRoad; emit('offroad', v, v.offroad); }
    const vmax = v.maxSpeed * (onRoad ? 1 : 0.45);

    if (throttle > 0) {
      // Torque curve: strong off the line, tapering near top speed.
      const a = v.accel * (1 - Math.max(0, v.speed) / Math.max(0.1, vmax) * 0.55);
      v.speed += throttle * a * dt;
    } else if (throttle < 0) {
      if (v.speed > 0.3) v.speed -= 14 * dt; // foot brake
      else v.speed += throttle * v.accel * 0.7 * dt; // reverse
    } else {
      v.speed -= v.speed * Math.min(1, (onRoad ? 1.1 : 2.0) * dt); // engine braking / dirt drag
      if (Math.abs(v.speed) < 0.05) v.speed = 0;
    }
    if (handbrake) {
      const dec = Math.sign(v.speed) * Math.min(Math.abs(v.speed), 10 * dt);
      v.speed -= dec;
      emit('handbrake', v);
    }
    v.speed = clamp(v.speed, -vmax * 0.35, vmax);

    // Bicycle steering: rate falls with speed, zero at standstill, inverts in reverse.
    let rate = steer * (1.6 / (1 + Math.abs(v.speed) * 0.06)) * Math.tanh(v.speed / 2.5);
    if (v.kind === 'bike') rate *= 1.35;
    if (handbrake && Math.abs(v.speed) > 1) rate *= 1.5;
    v.heading += rate * dt;

    const px = v.pos.x, pz = v.pos.z;
    v.pos.x += Math.sin(v.heading) * v.speed * dt;
    v.pos.z += Math.cos(v.heading) * v.speed * dt;
    resolveCircle(v.pos, v.radius, this.colliders);
    v._hitCd = Math.max(0, (v._hitCd || 0) - dt);
    const corrected = Math.hypot(v.pos.x - px - Math.sin(v.heading) * v.speed * dt,
                                 v.pos.z - pz - Math.cos(v.heading) * v.speed * dt);
    if (corrected > 0.3 && v._hitCd <= 0) {
      v.speed *= 0.35;
      v._hitCd = 0.3;
      emit('vehicle-hit', v, corrected);
    }

    // Body feel: roll into corners, pitch under accel/brake (smoothed, YXZ order).
    const speedNorm = clamp(Math.abs(v.speed) / Math.max(1, v.maxSpeed), 0, 1);
    const rollT = -steer * speedNorm * 0.06;
    const pitchT = throttle > 0 ? -0.02 : (throttle < 0 && v.speed > 0.3 ? 0.025 : 0);
    const bk = Math.min(1, dt * 8);
    v._roll = (v._roll || 0) + (rollT - (v._roll || 0)) * bk;
    v._pitch = (v._pitch || 0) + (pitchT - (v._pitch || 0)) * bk;
    v.group.rotation.y = v.heading + v.frontOffset;
    v.group.rotation.z = v._roll;
    v.group.rotation.x = v._pitch;
    this._spinWheels(v, dt);
    const speed01 = clamp(Math.abs(v.speed) / v.maxSpeed, 0, 1);
    emit('vehicle-speed', speed01);
    try { this.audio?.setEngine?.(speed01, true); } catch { /* audio optional */ }
  }

  update(dt) {
    dt = Number(dt) || 0;
    // Traffic always runs (city life + mission chase target).
    for (const lv of this.loopVehicles) this._updateLoopVehicle(lv, dt);

    if (Input.pressedHonk) {
      if (this.driving) {
        try { this.audio?.honk?.(); } catch { /* audio optional */ }
        emit('honk', this.driving);
        addBhaukaal(2);
      } else {
        emit('honk', null); // on-foot honk (missions/cow-jam listen)
      }
    }

    if (this.driving && dt > 0) this._updateDriving(dt);
  }
}

export default VehicleManager;
