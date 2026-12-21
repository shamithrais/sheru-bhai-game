// Mission runner (W6) — CONTRACT.md §7 + task spec.
// Data: missions.json array [{id,title,district,intro?,objectives[],reward{money,bhaukaal},outro?}]
// Objective types: goto{poi,text,r?} talk{poi,dialogue,text?} chase{vehicle:'thiefAuto',catchR?,text}
//   deliver{pois[],time,text} clearCows{n,text} collect{kind:'laddoo',n,text} fight{count,text} boss{text}
//
// MAIN-LOOP CONTRACT (director — main.js already implements this order):
//   dialogue.update(rawDt) -> missions.update(dtWorld) -> [driving? vehicles.update : player.update]
//   -> vehicles.update -> missions.holdChaseVehicle() -> crowd.update -> ...
// holdChaseVehicle() MUST be called after vehicles.update: the vehicles worker loops the
// thief auto and does not read `caught`/`speedHold`, so this runner freezes it by restoring
// its captured position/heading every frame until the chase objective ends (also sets
// active=false when present, which that worker's loop update does respect).
// Extra APIs main.js relies on: handleInteract() (consume E for talk before vehicle-enter),
// retryObjective() (respawn), getTargetPos() (minimap star, returns plain {x,z} or null).
import * as THREE from 'three';
import missionsData from '../data/missions.json';
import { S, on, emit, addBhaukaal, addMoney } from '../core/state.js';
import { Input } from '../core/input.js';

const LADDOO_MODEL = '10-culture-sports-props/cricket_ball_sports..glb'; // registry.js:519 (sic, double dot)
const LADDOO_SPOTS = [[6, -6], [-14, 6], [20, 18], [-9, 34], [8, -30]]; // [x, z] — all on open road, reachable (walk-probe verified)
const LADDOO_BASE_Y = 0.9;

// Per-mission respawn / Continue-here spots (after fail screen or page reload).
// Falls back to city.spawn when absent or blocked.
const MISSION_SPAWNS = [
  { x: -2, z: 28 },     // M1 — chai tapri / Chintu
  { x: -2, z: 28 },     // M2 — chai delivery start
  { x: -2, z: 28 },     // M3 — chowk
  { x: 34, z: 22 },     // M4 — Fatafat industrial gate
  { x: 2, z: 24 },      // M5 — Basanti Express start
  { x: -28.5, z: 31.5 }, // M6 — ghat chowk
];

// Golden samosa hunt: 15 persistent collectibles on roads/plaza/POI fronts (v3 engagement).
// Taken indices persist in S.flags.samosaTaken; milestones pay out money + bhaukaal.
const SAMOSA_SPOTS = [
  [0, 40], [0, -40], [-30, 0], [30, 0],
  [-62, 0], [62, 0], [0, 62], [0, -62],
  [-44, 62], [-52, 30], [0, -92],
  [34, 22], [44, 36], [-34, 36], [24, -13],
];
const SAMOSA_MILESTONES = { 5: { money: 200, bhaukaal: 10 }, 10: { money: 400, bhaukaal: 15 }, 15: { money: 1000, bhaukaal: 30 } };

// Fallbacks (CONTRACT POI table) used only if city.js has not supplied a poi yet.
const POI_FALLBACK = {
  tapri: { x: -6, z: 24 }, chintu: { x: -4, z: 22 },
  clue_salon: { x: 18, z: -16 }, clue_paan: { x: 30, z: -6 }, clue_police: { x: 8, z: -24 },
  delivery_kirana: { x: 24, z: -20 }, delivery_bhelpuri: { x: 14, z: -2 },
  cow_jam: { x: 0, z: -18 }, mall_road: { x: -34, z: -30 },
  industrial_gate: { x: 34, z: 22 }, warehouse: { x: 42, z: 33 }, boss_arena: { x: 45, z: 37.8 },
  temple: { x: -44, z: 68.8 }, wedding_stage: { x: -34, z: 44.2 }, cricket: { x: -52, z: 30 },
  ghat_chowk: { x: -28.5, z: 33.2 }, wedding_front: { x: -34.5, z: 41.6 }, pandit: { x: -28.8, z: 43.2 },
  station: { x: 0, z: -92 },
};

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

let _glowTex = null;
function makeGlowTexture() {
  if (_glowTex) return _glowTex;
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0, 'rgba(255,220,120,1)');
    grad.addColorStop(0.35, 'rgba(255,190,60,0.55)');
    grad.addColorStop(1, 'rgba(255,180,40,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    _glowTex = new THREE.CanvasTexture(c);
    _glowTex.colorSpace = THREE.SRGBColorSpace;
  } catch { _glowTex = null; }
  return _glowTex;
}

export class MissionRunner {
  /**
   * @param {object} [ctx] {scene, placeModel, pois, crowd, vehicles, dialogue,
   *   hud:{setObjective,toast,caption,setTimer}, fx, audio, getPlayerPos}
   * All collaborators are resolved lazily from ctx (main mutates its shared ctx,
   * e.g. ctx.pois is filled by city.js) and every call into them is optional-chained,
   * so a partially-wired ctx (tests, early boot) degrades instead of throwing.
   */
  constructor(ctx = {}) {
    this.ctx = ctx || {};
    this._mission = null;
    this.idx = finite(S.missionIdx) ? S.missionIdx : 0;
    this.objIdx = 0;

    this._runToken = 0;        // invalidates stale async callbacks (chase timeout / dialogue onDone)
    this._advanceLock = false; // one advance per objective (event + poll may race)
    this._completed = false;

    // per-objective substate
    this.deliverIdx = 0;
    this.deliverTimer = 0;
    this._lastTimerShown = null;
    this.clearedCount = 0;
    this._countedCows = new Set();
    this._fightSpawned = false;
    this._bossActive = false;
    this._chaseCaught = false;
    this._chaseFrozen = null; // {x,y,z,rotY} snapshot while the thief auto is held
    this._chaseTimer = null;

    // laddoos
    this.laddoos = []; // {group|null, pos, baseY, taken, phase}
    this._laddoCount = 0;
    this._collectToken = 0;
    this._laddooTime = 0;

    this._frame = 0;             // missions.update() call counter (frame-based guards, not wall-clock)
    this._talkBlockedFrame = -1; // first update() frame after a dialogue ended: talk trigger held off
    this._beacon = null; this._beaconCyl = null; this._beaconMat = null;
    this._beaconRing = null; this._beaconRingMat = null;

    // Registered once for the runner's lifetime; handlers no-op unless that
    // objective type is current. Cow counting also polls crowd.cows[].cleared
    // each frame, so gabbar/punch clears count even if the event shape differs.
    on('cow-cleared', (cow) => this._onCowClearedEvent(cow));
    on('boss-dead', () => this._onBossDead());

    // v3: mission star tracking + golden samosa hunt + free-roam jobs
    this._missionTime = 0;
    this._dmgTaken = 0;
    this._lastHudHp = 100;
    this._timeLeftFrac = 1;
    this._replay = false;
    this.samosas = [];          // {group|null, pos, baseY, taken, phase}
    this._samosaSpawned = false;
    this.job = null;            // {type:'delivery'|'cows', phase, poi, timer, cow}
    this._pendingNext = null;   // {nextIdx, isLast, replay} while the mission-complete card is open
    this._failed = false;       // true between mission-failed and respawn/retry
    on('player-hurt', (hp) => {
      if (typeof hp === 'number') {
        this._dmgTaken += Math.max(0, this._lastHudHp - hp);
        this._lastHudHp = hp;
      }
    });
  }

  /** Current mission object (CONTRACT §7) or null between missions/outro. */
  get current() { return this._mission; }
  get missionIdx() { return this.idx; }
  get objective() { return this._mission?.objectives?.[this.objIdx] || null; }

  // ---- lazy collaborator resolution -------------------------------------
  _hud() { return this.ctx.hud || null; }
  _dialogue() { return this.ctx.dialogue || null; }
  _crowd() { return this.ctx.crowd || null; }
  _vehicles() { return this.ctx.vehicles || null; }
  _fx() { return this.ctx.fx || null; }
  _audio() { return this.ctx.audio || null; }
  _thief() { return this._vehicles()?.thiefAuto || null; }
  _cows() { const c = this._crowd()?.cows; return Array.isArray(c) ? c : []; }
  _goons() {
    const cr = this._crowd();
    if (Array.isArray(cr?.goons) && cr.goons.length) return cr.goons;
    if (Array.isArray(cr?.enemies)) return cr.enemies;
    return Array.isArray(cr?.goons) ? cr.goons : [];
  }

  // ---- position helpers ---------------------------------------------------
  _poiPos(key) {
    const p = this.ctx.pois?.[key];
    if (p && finite(p.x) && finite(p.z)) return { x: p.x, z: p.z };
    return POI_FALLBACK[key] || null;
  }

  _playerPos() {
    const candidates = [];
    try { if (typeof this.ctx.getPlayerPos === 'function') candidates.push(this.ctx.getPlayerPos()); } catch { /* ignore */ }
    candidates.push(this.ctx.player?.pos, this.ctx.player?.group?.position);
    for (const c of candidates) {
      if (c && finite(c.x) && finite(c.z)) return c;
    }
    return { x: -2, z: 28 }; // spawn
  }

  /** Vector3-like {x,z} from a vehicle/cow/goon/boss-shaped object, or null. */
  _posOf(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const p = obj.group?.position || obj.pos || obj.group || obj;
    return p && finite(p.x) && finite(p.z) ? p : null;
  }

  _dist(a, b) {
    if (!a || !b || !finite(a.x) || !finite(a.z) || !finite(b.x) || !finite(b.z)) return Infinity;
    return Math.hypot(a.x - b.x, a.z - b.z);
  }

  /**
   * A dialogue just ended (its onDone). DialogueRunner already swallows the finishing
   * Input edge, but belt-and-braces: suppress talk triggers for exactly the next
   * missions.update() frame — the update in the same frame the dialogue finished in
   * (main order: dialogue.update -> missions.update -> handleInteract). A genuinely
   * new E press on any later frame works normally.
   */
  _noteDialogueEnd() { this._talkBlockedFrame = this._frame + 1; }

  // ---- lifecycle ------------------------------------------------------------
  /** Record checkpoint state (persisted in S.flags.checkpoint + saved by main on 'checkpoint'). */
  _markCheckpoint(active, idx = S.missionIdx, objIdx = 0, extra = null) {
    const cp = {
      active: !!active,
      missionIdx: finite(idx) ? idx : 0,
      objIdx: finite(objIdx) ? objIdx : 0,
      ...(extra || {}),
    };
    S.flags.checkpoint = cp;
    emit('checkpoint', cp);
    return cp;
  }

  /** Release a caught chase auto so it rejoins ring traffic (after the mission ends). */
  _releaseThief() {
    const thief = this._thief();
    if (!thief) return;
    thief.caught = false;
    thief.speedHold = false;
    if ('active' in thief) thief.active = true;
  }

  /**
   * Start mission `idx` (defaults to S.missionIdx). Intro dialogue plays first if present.
   * opts.replay: replay a completed mission without disturbing story progress (S.missionIdx).
   * opts.resume + opts.objIdx: continue a saved in-progress mission at that objective (no intro).
   */
  start(idx, opts = {}) {
    this._clearChaseTimer();
    this._chaseFrozen = null;
    this._chaseCaught = false;
    this._releaseThief();
    this._despawnLaddoos();
    try { this._hud()?.setTimer?.(null); } catch { /* hud optional */ }
    this._lastTimerShown = null;

    this._runToken++;
    const token = this._runToken;
    const n = finite(idx) ? idx : (finite(S.missionIdx) ? S.missionIdx : 0);
    this.idx = n;
    this._replay = !!opts?.replay;
    if (!this._replay) S.missionIdx = n;
    this.job = null;
    this.objIdx = 0;
    this._completed = false;
    this._failed = false;
    this._pendingNext = null;
    this._advanceLock = false;
    this._missionTime = 0;
    this._dmgTaken = 0;
    this._lastHudHp = S.hp || 100;
    this._timeLeftFrac = 1;

    const list = Array.isArray(missionsData) ? missionsData : [];
    const mission = list[n] || null;
    this._mission = mission;
    if (!mission) {
      this._hud()?.setObjective?.('🎯 Free Roam', 'Shehar ghumo — Tab se phone kholo, missions replay ya kaam lo!');
      return;
    }
    if (!this._replay) {
      S.flags.chapterComplete = false;
      if (opts.resume) {
        const maxOi = Math.max(0, (mission.objectives || []).length - 1);
        const oi = finite(opts.objIdx) ? Math.max(0, Math.min(maxOi, Math.floor(opts.objIdx))) : 0;
        this.objIdx = oi;
        this._hud()?.toast?.('▶ Continue', `${mission.title} — step ${oi + 1}/${mission.objectives.length}`);
        this.beginObjective();
        return;
      }
      // fresh mission start: persist "at mission start" until the first objective begins
      this._markCheckpoint(false, n, 0);
      emit('save');
    }
    const dialogue = this._dialogue();
    if (mission.intro && dialogue?.play && !opts.skipIntro && !this._replay) {
      dialogue.play(mission.intro, () => {
        if (token !== this._runToken || this._mission !== mission) return;
        this._noteDialogueEnd();
        this.beginObjective();
      });
    } else {
      this.beginObjective();
    }
  }

  _objectiveText(obj) {
    if (obj.text) return obj.text;
    const poi = obj.poi ? String(obj.poi).replace(/_/g, ' ') : '';
    switch (obj.type) {
      case 'goto': return `Jao: ${poi}`;
      case 'talk': return `Baat karo: ${poi} (E dabao)`;
      case 'chase': return 'Chor auto ke peeche!';
      case 'deliver': return 'Chai deliver karo';
      case 'clearCows': return `Cow jam hatao (${this.clearedCount}/${obj.n || 3})`;
      case 'collect': return `Laddoo collect karo (${this._laddoCount}/${obj.n || 5})`;
      case 'fight': return 'Goons ko dhool chatao!';
      case 'boss': return 'Tiger Tandon ko harao!';
      case 'race': return `Basanti Express: gate ${(this._raceIdx || 0) + 1}/${(obj.points || []).length} — ${obj.time || 120}s!`;
      default: return obj.type || 'Mission';
    }
  }

  /** Reset per-type substate. Used by beginObjective and by retry/fail (same objIdx). */
  _resetObjectiveState(obj) {
    switch (obj.type) {
      case 'deliver': {
        this.deliverIdx = 0;
        this.deliverTimer = finite(obj.time) && obj.time > 0 ? obj.time : 90;
        this._lastTimerShown = Math.ceil(this.deliverTimer);
        try { this._hud()?.setTimer?.(this._lastTimerShown); } catch { /* hud optional */ }
        break;
      }
      case 'clearCows':
        // Already-cleared cows in the world are re-counted by the update poll,
        // so progress survives a retry; only uncleared cows still need work.
        // If the whole jam was already cleared (replay / new game), bring them back.
        if (this._cows().length && this._cows().every((c) => c?.cleared === true)) {
          try { this._crowd()?.resetCows?.(); } catch { /* crowd optional */ }
        }
        this.clearedCount = 0;
        this._countedCows = new Set();
        break;
      case 'collect':
        this._despawnLaddoos();
        this._laddoCount = 0;
        this._spawnLaddoos(obj.n);
        break;
      case 'fight':
        this._fightSpawned = false; // goons spawn on the trigger radius (update)
        try { this._crowd()?.hideGoons?.(); } catch { /* crowd optional */ }
        break;
      case 'boss':
        this._bossActive = false; // re-approach to the boss POI re-triggers activateBoss()
        this._resetBossForRetry();
        break;
      case 'race':
        this._raceIdx = 0;
        this._raceTimer = finite(obj.time) && obj.time > 0 ? obj.time : 120;
        this._raceHinted = false;
        this._lastTimerShown = Math.ceil(this._raceTimer);
        try { this._hud()?.setTimer?.(this._lastTimerShown); } catch { /* hud optional */ }
        break;
      case 'chase': {
        this._chaseCaught = false;
        this._chaseFrozen = null;
        const thief = this._thief();
        if (thief) {
          thief.caught = false;
          thief.speedHold = false;
          if ('active' in thief) thief.active = true;
          if ('loopSpeed' in thief) thief.loopSpeed = 4.6; // sprint-catchable on foot (Shift)
          if ('cruiseSpeed' in thief) thief.cruiseSpeed = 4.6;
        }
        break;
      }
      default:
        break;
    }
  }

  beginObjective() {
    const mission = this._mission;
    if (!mission) return;
    const obj = mission.objectives?.[this.objIdx];
    if (!obj) { this.completeMission(); return; }

    this._advanceLock = false;
    this._clearChaseTimer();
    if (obj.type !== 'deliver') {
      try { this._hud()?.setTimer?.(null); } catch { /* hud optional */ }
      this._lastTimerShown = null;
    }
    this._resetObjectiveState(obj);
    const title = `Mission ${this.idx + 1}/${missionsData.length}`;
    this._hud()?.setObjective?.(title, this._objectiveText(obj));
    if (!this._replay) this._markCheckpoint(true, this.idx, this.objIdx);

    if (obj.type === 'chase') this._hud()?.caption?.('THIEF! Auto ke peeche — ring road pe!');
  }

  advance() {
    const mission = this._mission;
    if (!mission || this._advanceLock) return;
    const obj = mission.objectives?.[this.objIdx];
    if (!obj) return;
    this._advanceLock = true;
    this._clearChaseTimer();

    if (obj.type === 'deliver') {
      try { this._hud()?.setTimer?.(null); } catch { /* hud optional */ }
      this._lastTimerShown = null;
    }
    if (obj.type === 'collect') this._despawnLaddoos();
    // chase: keep _chaseFrozen so holdChaseVehicle() keeps the caught auto parked
    // through the following talk objective; released in completeMission()/start().

    this.objIdx++;
    const next = mission.objectives?.[this.objIdx];
    if (next) this.beginObjective();
    else this.completeMission();
  }

  completeMission() {
    const mission = this._mission;
    if (!mission || this._completed) return;
    this._completed = true;

    this._clearChaseTimer();
    this._chaseFrozen = null;
    this._chaseCaught = false;
    this._releaseThief();
    this._despawnLaddoos();
    try { this._hud()?.setTimer?.(null); } catch { /* hud optional */ }
    this._lastTimerShown = null;

    const reward = mission.reward || {};
    // level perk: +5% money per player level
    const money = Math.round((reward.money || 0) * (1 + 0.05 * ((S.level || 1) - 1)));
    const bhaukaal = reward.bhaukaal || 0;
    addMoney(money);
    addBhaukaal(bhaukaal);
    try { this._audio()?.missionWin?.(); } catch { /* audio optional */ }
    // stars: 1 complete · 2 clean run (<=40 damage) · 3 flawless-ish (<=15 dmg + time to spare)
    let stars = 1;
    if (this._dmgTaken <= 40) stars++;
    if (this._dmgTaken <= 15 && this._timeLeftFrac >= 0.25) stars++;
    S.flags.stars = S.flags.stars || {};
    if (stars > (S.flags.stars[mission.id] || 0)) S.flags.stars[mission.id] = stars;

    const list = Array.isArray(missionsData) ? missionsData : [];
    const total = list.length;
    const nextIdx = this.idx + 1;
    const isLast = nextIdx >= total;
    const replay = this._replay;
    const nextTitle = isLast ? null : (list[nextIdx]?.title || `Mission ${nextIdx + 1}`);
    const payload = {
      mission, missionIdx: this.idx, idx: this.idx, nextIdx, total, isLast, replay,
      stars, money, bhaukaal, nextTitle,
    };
    const pending = { nextIdx, isLast, replay };
    this._pendingNext = pending;
    this._mission = null; // no current objective during outro / complete card
    const token = this._runToken;

    if (!replay) {
      // Bank chapter progress the moment the mission is won (safe to reload mid-outro/card).
      S.missionIdx = Math.min(total, nextIdx);
      S.flags.chapterComplete = isLast;
      this._markCheckpoint(false, S.missionIdx, 0, isLast ? { freeRoam: true } : null);
      emit('save');
    }
    emit('mission-complete', payload);
    this._hud()?.toast?.('Mission Complete!', `+₹${money} · +${bhaukaal} Bhaukaal`);

    const showCard = () => {
      // stale if a newer start()/stop()/nextMission() superseded this completion
      if (token !== this._runToken || this._pendingNext !== pending) return;
      emit('mission-complete-card', payload);
    };
    const dialogue = this._dialogue();
    if (!replay && mission.outro && dialogue?.play) {
      dialogue.play(mission.outro, () => { this._noteDialogueEnd(); showCard(); });
    } else {
      showCard();
    }
  }

  /**
   * Mission-complete card button ("Agla Mission" / "Wapas" / "Chapter Complete").
   * Advances story progress exactly once; no-op if no completion is pending.
   */
  nextMission() {
    const p = this._pendingNext;
    if (!p) return false;
    this._pendingNext = null;
    this._runToken++;
    this._completed = false;
    const total = Array.isArray(missionsData) ? missionsData.length : 0;
    if (p.replay) {
      this._replay = false;
      if (S.flags.chapterComplete || S.missionIdx >= total) {
        this.startFreeRoam(true);
      } else {
        this.start(S.missionIdx);
      }
      return true;
    }
    if (p.isLast) {
      S.missionIdx = total;
      this.idx = total;
      S.flags.chapterComplete = true;
      this._markCheckpoint(false, total, 0, { freeRoam: true });
      emit('save');
      emit('chapter-complete');
      return true;
    }
    this.start(p.nextIdx);
    return true;
  }

  /** Free-roam mode after the chapter (or after a replay in free-roam): jobs + replays. */
  startFreeRoam(silent = false) {
    this._clearChaseTimer();
    this._releaseThief();
    this._chaseFrozen = null;
    this._chaseCaught = false;
    this._despawnLaddoos();
    this._runToken++;
    this.job = null;
    this._mission = null;
    this._replay = false;
    this._completed = false;
    this._failed = false;
    this._pendingNext = null;
    this._advanceLock = false;
    this.objIdx = 0;
    try { this._hud()?.setTimer?.(null); } catch { /* hud optional */ }
    this._lastTimerShown = null;
    const total = Array.isArray(missionsData) ? missionsData.length : 0;
    S.missionIdx = Math.max(S.missionIdx, total);
    S.flags.chapterComplete = true;
    this.idx = S.missionIdx;
    this._markCheckpoint(false, S.missionIdx, 0, { freeRoam: true });
    emit('save');
    if (!silent) {
      this._hud()?.toast?.('🏆 Free Roam!', 'Shehar ghumo — Tab se phone kholo: missions replay ya kaam lo');
      emit('freeroam');
    }
    this._hud()?.setObjective?.('🎯 Free Roam', 'Tab dabao — SheruPhone se missions replay karo ya naya kaam lo!');
    return true;
  }

  /** New Game reset: respawn collectibles, bring cows back, clear goons/boss. */
  resetForNewGame() {
    this._despawnLaddoos();
    this.job = null;
    for (const s of this.samosas) {
      s.taken = false;
      if (s.group) s.group.visible = true;
    }
    try { this._crowd()?.hideGoons?.(); } catch { /* crowd optional */ }
    try { this._crowd()?.resetCows?.(); } catch { /* crowd optional */ }
    this._resetBossForRetry();
  }

  /** Where to respawn for the current mission (fail screen / continue fallback). */
  getRespawnPos() {
    const s = MISSION_SPAWNS[this.idx];
    return s ? { x: s.x, z: s.z } : null;
  }

  /**
   * Fail the current objective: freeze into 'failed' mode (main shows the fail
   * screen / HUD shows it) and wait for the player to hit Respawn -> retryObjective().
   */
  fail(reason) {
    if (this._failed || !this._mission) return;
    this._failed = true;
    this._clearChaseTimer();
    emit('mission-failed', reason || 'fail');
  }

  /** Reset the current objective (main calls this on respawn after player-dead / fail). */
  retryObjective() {
    this._failed = false;
    this._completed = false;
    this._pendingNext = null;
    const mission = this._mission;
    if (!mission) return;
    const obj = mission.objectives?.[this.objIdx];
    if (!obj) return;
    this._clearChaseTimer();
    this._advanceLock = false;
    if (obj.type === 'boss') this._resetBossForRetry();
    if (obj.type === 'collect') this._despawnLaddoos();
    this.beginObjective(); // resets timer/counts/flags and re-sets objective text
  }

  _resetBossForRetry() {
    const crowd = this._crowd();
    if (typeof crowd?.resetBoss === 'function') {
      try { crowd.resetBoss(); } catch { /* crowd optional */ }
      return;
    }
    const boss = crowd?.boss;
    if (boss) {
      if (typeof boss.hp === 'number') boss.hp = 150;
      if ('alive' in boss) boss.alive = true;
      if ('active' in boss) boss.active = false;
      if (boss.group) boss.group.visible = true;
    }
  }

  // ---- per-frame update ------------------------------------------------------
  update(dt) {
    this._frame++;
    const step = Math.max(0, dt || 0);
    this._updateLaddooAnim(step); // spins/bobs even while a dialogue is playing
    this._updateBeacon();
    this._ensureSamosas();
    this._updateSamosas(step);

    const mission = this._mission;
    if (!mission) { this._updateJob(step); return; }
    if (this._failed) return;
    if (this._dialogue()?.isPlaying) return;
    this._missionTime += step;
    const obj = mission.objectives?.[this.objIdx];
    if (!obj) return;

    const player = this._playerPos();
    const hud = this._hud();

    switch (obj.type) {
      case 'goto': {
        const p = this._poiPos(obj.poi);
        if (p && this._dist(player, p) < (obj.r || 3.5)) {
          hud?.toast?.('✓ Pahunch gaya!', obj.text || '');
          this.advance();
        }
        break;
      }

      case 'talk':
        this._tryStartTalk(obj);
        break;

      case 'chase': {
        const thief = this._thief();
        if (!thief) break;
        if (!this._chaseCaught) {
          const tp = this._posOf(thief);
          if (tp && this._dist(player, tp) < (obj.catchR || 4.6)) {
            this._chaseCaught = true;
            thief.caught = true;
            thief.speedHold = true;
            if ('active' in thief) thief.active = false; // loop worker stops on this
            this._freezeThief(thief, tp);
            hud?.caption?.('PAKDA GAYA!');
            const audio = this._audio();
            if (typeof audio?.hit === 'function') { try { audio.hit(); } catch { /* optional */ } }
            else { try { audio?.missionWin?.(); } catch { /* optional */ } }
            this._scheduleChaseAdvance();
          }
        } else {
          this._restoreThief(thief); // hold again (main also calls holdChaseVehicle after vehicles.update)
        }
        break;
      }

      case 'deliver': {
        this.deliverTimer -= step;
        this._timeLeftFrac = Math.max(0, this.deliverTimer / Math.max(1, finite(obj.time) && obj.time > 0 ? obj.time : 90));
        const remain = Math.max(0, Math.ceil(this.deliverTimer));
        if (remain !== this._lastTimerShown) {
          this._lastTimerShown = remain;
          try { hud?.setTimer?.(remain); } catch { /* hud optional */ }
        }
        if (this.deliverTimer <= 0) { this.fail('time'); break; }

        const keys = Array.isArray(obj.pois) ? obj.pois : [];
        const p = this._poiPos(keys[this.deliverIdx]);
        if (p && this._dist(player, p) < 3) {
          try { this._fx()?.burst?.({ x: p.x, y: 1, z: p.z }, { color: 0xffc933, n: 24, speed: 5, life: 0.7 }); } catch { /* fx optional */ }
          try { this._audio()?.collect?.(); } catch { /* audio optional */ }
          hud?.toast?.('Chai delivered!', `${this.deliverIdx + 1}/${keys.length}`);
          this.deliverIdx++;
          if (this.deliverIdx >= keys.length) {
            try { hud?.setTimer?.(null); } catch { /* hud optional */ }
            this._lastTimerShown = null;
            this.advance();
          } else {
            hud?.setObjective?.(`${this._objectiveText(obj)} (${this.deliverIdx}/${keys.length})`);
          }
        }
        break;
      }

      case 'clearCows': {
        this._pollClearedCows();
        if (this.clearedCount >= (obj.n || 3)) { this.advance(); break; }
        if (Input.pressedHonk) {
          const cow = this._nearestUnclearedCow(player, 8);
          if (cow) {
            const crowd = this._crowd();
            if (typeof crowd?.clearCow === 'function') {
              try { crowd.clearCow(cow); } catch { /* crowd optional */ }
            } else {
              cow.cleared = true;
            }
            hud?.caption?.('Honk! Cow side ho gayi');
            // clearCow may synchronously emit 'cow-cleared' (handler counts it);
            // dedup via _countedCows makes this second count a no-op in that case.
            this._countCowCleared(cow);
            if (this.objective === obj && this.clearedCount >= (obj.n || 3)) this.advance();
          }
        }
        break;
      }

      case 'collect': {
        const need = obj.n || LADDOO_SPOTS.length;
        for (const l of this.laddoos) {
          if (l.taken || !l.group) continue;
          if (this._dist(player, l.pos) < 1.5) {
            l.taken = true;
            l.group.visible = false;
            S.samosas = (S.samosas || 0) + 1;
            addBhaukaal(6);
            try { this._audio()?.collect?.(); } catch { /* audio optional */ }
            try { this._fx()?.confetti?.(l.group.position || l.pos); } catch { /* fx optional */ }
            this._laddoCount++;
            hud?.setObjective?.(`${this._objectiveText(obj)} (${this._laddoCount}/${need})`);
            if (this._laddoCount >= need) {
              this._despawnLaddoos(); // despawn the rest
              this.advance();
              break;
            }
          }
        }
        break;
      }

      case 'fight': {
        const fightPoi = obj.poi || 'warehouse';
        const triggerR = finite(obj.triggerR) && obj.triggerR > 0 ? obj.triggerR : 7;
        if (!this._fightSpawned) {
          const wp = this._poiPos(fightPoi);
          if (wp && this._dist(player, wp) < triggerR) {
            this._fightSpawned = true;
            const crowd = this._crowd();
            let spawned = false;
            if (typeof crowd?.spawnGoons === 'function') {
              try {
                const opts = { count: obj.count, poi: fightPoi };
                if (Array.isArray(obj.offsets)) opts.offsets = obj.offsets;
                if (typeof obj.set === 'string') opts.set = obj.set;
                crowd.spawnGoons(opts);
              } catch { /* crowd optional */ }
              spawned = true;
            }
            if (!spawned || this._goons().length === 0) this._activateGoonsFallback(obj.count);
            hud?.caption?.('BHAUKAAL CHECK!');
            hud?.toast?.('Goons aa gaye!', 'Click / F punch · Q Gabbar — dhool chatao!');
          }
        } else {
          const goons = this._goons();
          if (goons.length && goons.every((g) => this._goonDead(g))) this.advance();
        }
        break;
      }

      case 'boss': {
        if (!this._bossActive) {
          const ap = this._poiPos(obj.poi || 'boss_arena');
          if (ap && this._dist(player, ap) < 10) {
            this._bossActive = true;
            const crowd = this._crowd();
            if (typeof crowd?.activateBoss === 'function') {
              try { crowd.activateBoss(); } catch { /* crowd optional */ }
            } else {
              this._activateBossFallback();
            }
            hud?.caption?.('DUN DUN… TIGER TANDON!');
          }
        } else {
          // Poll fallback in case the 'boss-dead' event was missed. hp-only:
          // boss hp:150 is contractual, while an `alive` flag may predate activation.
          const boss = this._crowd()?.boss;
          if (boss && typeof boss.hp === 'number' && boss.hp <= 0) this.advance();
        }
        break;
      }

      case 'race': {
        // Basanti Express: ride through the gate points before the timer dies.
        const pts = Array.isArray(obj.points) ? obj.points : [];
        if (!pts.length) { this.advance(); break; }
        if (this._raceTimer === undefined) this._raceTimer = finite(obj.time) && obj.time > 0 ? obj.time : 120;
        if (this._raceIdx === undefined) this._raceIdx = 0;
        this._raceTimer -= step;
        this._timeLeftFrac = Math.max(0, this._raceTimer / Math.max(1, finite(obj.time) && obj.time > 0 ? obj.time : 120));
        const remain = Math.max(0, Math.ceil(this._raceTimer));
        if (remain !== this._lastTimerShown) {
          this._lastTimerShown = remain;
          try { hud?.setTimer?.(remain); } catch { /* hud optional */ }
        }
        if (this._raceTimer <= 0) { this.fail('time'); break; }
        if (S.mode !== 'driving' && !this._raceHinted) {
          this._raceHinted = true;
          hud?.toast?.('Bike par baitho!', 'E dabao Basanti ke paas — phir gates paar karo');
        }
        const gate = pts[this._raceIdx];
        // Gates only count while actually riding Basanti (must be driving, not on foot).
        if (gate && S.mode === 'driving' && this._dist(player, { x: gate[0], z: gate[1] }) < (obj.r || 7)) {
          try { this._audio()?.collect?.(); } catch { /* audio optional */ }
          this._raceIdx++;
          if (this._raceIdx >= pts.length) {
            try { hud?.setTimer?.(null); } catch { /* hud optional */ }
            this._lastTimerShown = null;
            this.advance();
          } else {
            hud?.setObjective?.(this._objectiveText(obj));
            hud?.toast?.(`Gate ${this._raceIdx}/${pts.length} ✓`, 'Agla gate peela star hai');
          }
        }
        break;
      }

      default:
        break;
    }
  }

  /**
   * Main calls this AFTER vehicles.update every frame. While a chase catch is
   * being held, restore the thief auto's frozen position/heading (and park its
   * speed) so the traffic-loop update cannot move it between missions.update
   * (which runs before vehicles.update) and render.
   */
  holdChaseVehicle() {
    const thief = this._thief();
    if (!thief) return;
    if (this._chaseFrozen && (this._chaseCaught || thief.caught)) {
      this._restoreThief(thief);
    } else if (thief.caught && !this._chaseFrozen) {
      const tp = this._posOf(thief);
      if (tp) this._freezeThief(thief, tp);
    }
  }

  _freezeThief(thief, tp) {
    this._chaseFrozen = {
      x: tp.x,
      y: finite(tp.y) ? tp.y : 0,
      z: tp.z,
      rotY: thief.group?.rotation?.y ?? thief.rotation?.y ?? thief.heading ?? 0,
    };
    if (typeof thief.speed === 'number') thief.speed = 0;
  }

  _restoreThief(thief) {
    const f = this._chaseFrozen;
    if (!f || !thief) return;
    const gp = thief.group?.position;
    if (gp) {
      if (typeof gp.set === 'function') gp.set(f.x, f.y, f.z);
      else { gp.x = f.x; gp.y = f.y; gp.z = f.z; }
    }
    const pp = thief.pos;
    if (pp && pp !== gp) {
      pp.x = f.x;
      if ('y' in pp) pp.y = f.y;
      pp.z = f.z;
    }
    const gr = thief.group?.rotation;
    if (gr && finite(f.rotY)) gr.y = f.rotY;
    thief.caught = true;
    thief.speedHold = true;
    if (typeof thief.speed === 'number') thief.speed = 0;
  }

  _clearChaseTimer() {
    if (this._chaseTimer) { clearTimeout(this._chaseTimer); this._chaseTimer = null; }
  }

  /** 0.8s after the catch, advance to the following (talk) objective — guarded. */
  _scheduleChaseAdvance() {
    this._clearChaseTimer();
    const mission = this._mission;
    const objIdx = this.objIdx;
    const token = this._runToken;
    this._chaseTimer = setTimeout(() => {
      this._chaseTimer = null;
      if (token !== this._runToken || this._mission !== mission || this.objIdx !== objIdx) return;
      if (this.objective?.type !== 'chase' || !this._chaseCaught) return;
      this.advance();
    }, 800);
  }

  // ---- talk ---------------------------------------------------------------------
  /**
   * Start the objective's dialogue if the player is near its poi and E was pressed.
   * Returns true when the press/dialogue is consumed (main must not then enter a vehicle).
   * Called from update() and from handleInteract().
   */
  _tryStartTalk(obj) {
    if (obj?.type !== 'talk') return false;
    const dialogue = this._dialogue();
    if (!dialogue?.play) return false;
    if (dialogue.isPlaying) return true;
    if (!obj.dialogue) { this.advance(); return true; }
    if (this._frame <= this._talkBlockedFrame) return false; // same-frame press that ended the last dialogue
    if (!Input.pressedInteract) return false;
    const p = this._poiPos(obj.poi);
    if (!p || this._dist(this._playerPos(), p) >= 4.0) return false;

    const mission = this._mission;
    const objIdx = this.objIdx;
    dialogue.play(obj.dialogue, () => {
      if (this._mission !== mission || this.objIdx !== objIdx) return;
      this._noteDialogueEnd();
      this.advance();
    });
    return true;
  }

  /** Main contract: consume E for a talk objective before trying to enter a vehicle. */
  handleInteract() {
    if (this._dialogue()?.isPlaying) return true;
    const obj = this.objective;
    if (!obj || obj.type !== 'talk') return false;
    return this._tryStartTalk(obj);
  }

  // ---- cows -----------------------------------------------------------------------
  // Numeric hp is authoritative when present (CONTRACT guarantees goon hp:30 /
  // boss hp:150): an unspawned goon may legitimately have alive===false, and that
  // must never read as "dead" here. Flag-based checks are only a fallback.
  _goonDead(g) {
    if (typeof g?.hp === 'number') return g.hp <= 0;
    return g?.alive === false || g?.dead === true || g?.isDead === true;
  }

  _countCowCleared(cow) {
    if (!cow || this._countedCows.has(cow)) return false;
    this._countedCows.add(cow);
    this.clearedCount++;
    const obj = this.objective;
    if (obj?.type === 'clearCows') {
      this._hud()?.setObjective?.(`${this._objectiveText(obj)} (${this.clearedCount}/${obj.n || 3})`);
    }
    return true;
  }

  _pollClearedCows() {
    for (const cow of this._cows()) {
      if (cow?.cleared === true) this._countCowCleared(cow);
    }
  }

  _nearestUnclearedCow(player, maxDist) {
    let best = null;
    let bestD = maxDist;
    for (const cow of this._cows()) {
      if (!cow || cow.cleared === true || this._countedCows.has(cow)) continue;
      const d = this._dist(player, this._posOf(cow));
      if (d < bestD) { bestD = d; best = cow; }
    }
    return best;
  }

  _onCowClearedEvent(cowArg) {
    const obj = this.objective;
    if (obj?.type !== 'clearCows') return;
    let counted = false;
    const before = this.clearedCount;
    this._pollClearedCows();
    counted = this.clearedCount > before;

    if (!counted) {
      const cows = this._cows();
      let cow = null;
      if (cowArg && typeof cowArg === 'object' && cows.includes(cowArg)) cow = cowArg;
      else if (cowArg && typeof cowArg === 'object' && ('group' in cowArg || 'pos' in cowArg || 'cleared' in cowArg)) cow = cowArg;
      else cow = this._nearestUnclearedCow(this._playerPos(), 8); // unresolved arg: nearest cow to player
      if (cow) { cow.cleared = true; counted = this._countCowCleared(cow); }
    }
    if (counted && this.objective === obj && this.clearedCount >= (obj.n || 3)) this.advance();
  }

  _onBossDead() {
    if (this.objective?.type === 'boss') this.advance();
  }

  _activateGoonsFallback(count) {
    const goons = this._goons();
    const n = finite(count) && count > 0 ? count : goons.length;
    for (const g of goons.slice(0, n)) {
      if (!g) continue;
      if (typeof g.hp === 'number' && g.hp <= 0) g.hp = 30;
      g.alive = true;
      if ('dead' in g) g.dead = false;
      if (g.group) {
        g.group.visible = true;
        if (g.group.rotation) { g.group.rotation.x = 0; g.group.rotation.z = 0; }
      }
    }
  }

  _activateBossFallback() {
    const boss = this._crowd()?.boss;
    if (!boss) return;
    if (typeof boss.hp === 'number' && boss.hp <= 0) boss.hp = 150;
    if ('alive' in boss) boss.alive = true;
    boss.active = true;
    if (boss.group) boss.group.visible = true;
  }

  // ---- laddoos ----------------------------------------------------------------------
  _spawnLaddoos(n) {
    this._collectToken++;
    const token = this._collectToken;
    const place = typeof this.ctx.placeModel === 'function' ? this.ctx.placeModel : null;
    const scene = this.ctx.scene || null;
    const count = Math.min(LADDOO_SPOTS.length, Math.max(1, finite(n) && n > 0 ? n : LADDOO_SPOTS.length));
    this.laddoos = [];

    for (let i = 0; i < count; i++) {
      const [x, z] = LADDOO_SPOTS[i];
      const entry = { group: null, pos: { x, y: LADDOO_BASE_Y, z }, baseY: LADDOO_BASE_Y, taken: false, phase: i * 0.7 };
      this.laddoos.push(entry);
      if (!place) continue;
      Promise.resolve()
        .then(() => place(LADDOO_MODEL, { parent: scene || undefined, x, z, y: LADDOO_BASE_Y, size: 0.45, mode: 'max' }))
        .then((group) => {
          if (!group) return;
          if (token !== this._collectToken) { // stale spawn (objective moved on): park it out of sight
            try { group.parent?.remove?.(group); } catch { /* ignore */ }
            try { scene?.remove?.(group); } catch { /* ignore */ }
            group.visible = false;
            return;
          }
          entry.group = group;
          if (group.position && finite(group.position.x)) entry.pos = group.position;
          group.traverse?.((o) => {
            if (!o?.isMesh) return;
            try {
              const mats = Array.isArray(o.material)
                ? o.material.map((m) => (typeof m?.clone === 'function' ? m.clone() : m))
                : (typeof o.material?.clone === 'function' ? o.material.clone() : o.material);
              o.material = mats;
              for (const m of (Array.isArray(mats) ? mats : [mats])) {
                m?.color?.set?.(0xffc933);
                m?.emissive?.set?.(0xaa7700);
              }
            } catch { /* tint is cosmetic */ }
          });
          // golden glow sprite so laddoos read from across the chowk (v2)
          try {
            const tex = makeGlowTexture();
            if (tex) {
              const spr = new THREE.Sprite(new THREE.SpriteMaterial({
                map: tex, color: 0xffc933, transparent: true, opacity: 0.85,
                blending: THREE.AdditiveBlending, depthWrite: false,
              }));
              spr.scale.set(1.6, 1.6, 1);
              spr.position.set(0, 0.1, 0);
              group.add(spr);
              entry.sprite = spr;
            }
          } catch { /* glow is cosmetic */ }
          if (entry.taken) group.visible = false;
        })
        .catch(() => { /* a missing GLB must not break the objective */ });
    }
  }

  _despawnLaddoos() {
    this._collectToken++;
    const scene = this.ctx.scene || null;
    for (const l of this.laddoos) {
      const g = l.group;
      if (!g) continue;
      try { g.visible = false; } catch { /* ignore */ }
      try { g.parent?.remove?.(g); } catch { /* ignore */ }
      try { scene?.remove?.(g); } catch { /* ignore */ }
    }
    this.laddoos = [];
    this._laddoCount = 0;
  }

  _updateLaddooAnim(dt) {
    this._laddooTime += Math.max(0, dt || 0);
    this._animatePickups(this.laddoos, dt);
    this._animatePickups(this.samosas, dt);
  }

  _animatePickups(list, dt) {
    if (!list?.length) return;
    for (const l of list) {
      const g = l.group;
      if (!g || l.taken) continue;
      if (g.rotation) g.rotation.y = (g.rotation.y || 0) + dt * 2.2;
      if (g.position) g.position.y = l.baseY + Math.sin(this._laddooTime * 2.4 + l.phase) * 0.12;
      if (l.sprite) {
        const sc = 1.5 + 0.35 * Math.sin(this._laddooTime * 4 + l.phase);
        l.sprite.scale.set(sc, sc, 1);
      }
    }
  }

  // ---- golden samosa hunt (v3, always active) ---------------------------------------
  _goldenize(group) {
    try {
      group.traverse?.((o) => {
        if (!o?.isMesh) return;
        try {
          const mats = Array.isArray(o.material)
            ? o.material.map((m) => (typeof m?.clone === 'function' ? m.clone() : m))
            : (typeof o.material?.clone === 'function' ? o.material.clone() : o.material);
          o.material = mats;
          for (const m of (Array.isArray(mats) ? mats : [mats])) {
            m?.color?.set?.(0xffc933);
            m?.emissive?.set?.(0xaa7700);
          }
        } catch { /* tint is cosmetic */ }
      });
      const tex = makeGlowTexture();
      if (tex) {
        const spr = new THREE.Sprite(new THREE.SpriteMaterial({
          map: tex, color: 0xffc933, transparent: true, opacity: 0.85,
          blending: THREE.AdditiveBlending, depthWrite: false,
        }));
        spr.scale.set(1.6, 1.6, 1);
        spr.position.set(0, 0.1, 0);
        group.add(spr);
      }
    } catch { /* glow is cosmetic */ }
  }

  _ensureSamosas() {
    if (this._samosaSpawned) return;
    const place = typeof this.ctx.placeModel === 'function' ? this.ctx.placeModel : null;
    const scene = this.ctx.scene || null;
    if (!place || !scene) return;
    this._samosaSpawned = true;
    const takenIdx = new Set(Array.isArray(S.flags?.samosaTaken) ? S.flags.samosaTaken : []);
    SAMOSA_SPOTS.forEach(([x, z], i) => {
      const entry = {
        group: null,
        pos: { x, y: LADDOO_BASE_Y, z },
        baseY: LADDOO_BASE_Y,
        taken: takenIdx.has(i),
        phase: i * 0.9,
      };
      this.samosas.push(entry);
      Promise.resolve()
        .then(() => place(LADDOO_MODEL, { parent: scene, x, z, y: LADDOO_BASE_Y, size: 0.45, mode: 'max' }))
        .then((group) => {
          if (!group) return;
          entry.group = group;
          if (group.position && finite(group.position.x)) entry.pos = group.position;
          this._goldenize(group);
          if (entry.taken) group.visible = false;
        })
        .catch(() => { /* a missing GLB must not break the hunt */ });
    });
  }

  _updateSamosas(step) {
    if (!this.samosas.length) return;
    const player = this._playerPos();
    if (!player) return;
    for (let i = 0; i < this.samosas.length; i++) {
      const s = this.samosas[i];
      if (s.taken) continue;
      if (this._dist(player, s.pos) < 1.5) {
        s.taken = true;
        if (s.group) s.group.visible = false;
        S.samosas = (S.samosas || 0) + 1;
        S.flags.samosaTaken = Array.isArray(S.flags.samosaTaken) ? S.flags.samosaTaken : [];
        if (!S.flags.samosaTaken.includes(i)) S.flags.samosaTaken.push(i);
        addBhaukaal(4);
        try { this._audio()?.collect?.(); } catch { /* audio optional */ }
        try { this._fx()?.confetti?.(s.pos); } catch { /* fx optional */ }
        this._hud()?.toast?.(`🍬 Golden samosa! ${S.samosas}/${SAMOSA_SPOTS.length}`, 'Poora shehar ghumte raho');
        const ms = SAMOSA_MILESTONES[S.samosas];
        if (ms) {
          addMoney(ms.money);
          addBhaukaal(ms.bhaukaal);
          this._hud()?.caption?.(S.samosas >= SAMOSA_SPOTS.length ? '👑 SAMOSA KING!' : `Milestone! +₹${ms.money}`);
        }
        emit('save');
      }
    }
  }

  // ---- free-roam jobs (v3, repeatable; story mission must be idle) ------------------
  startJob(type) {
    const hud = this._hud();
    if (this._mission) { hud?.toast?.('Pehle mission khatam karo!', 'Uske baad kaam milega'); return false; }
    if (this.job) { hud?.toast?.('Ek kaam chal raha hai', 'Pehle wo pura karo'); return false; }
    if (type === 'delivery') {
      const pois = ['delivery_kirana', 'delivery_bhelpuri', 'clue_paan', 'clue_police'];
      const poi = pois[Math.floor(Math.random() * pois.length)];
      this.job = { type: 'delivery', phase: 'pickup', poi, timer: 90 };
      hud?.setObjective?.('☕ Chai delivery: tapri se chai uthao, phir dukaan tak pahunchao!');
      try { hud?.setTimer?.(this.job.timer); } catch { /* hud optional */ }
      return true;
    }
    if (type === 'cows') {
      const jam = this._poiPos('cow_jam') || { x: 0, z: -18 };
      const player = this._playerPos();
      let best = null;
      let bestD = Infinity;
      for (const cow of this._cows()) {
        if (!cow || cow.cleared === true) continue;
        const cp = this._posOf(cow);
        if (!cp) continue;
        const d = this._dist(player, cp) + this._dist(cp, jam) * 0.25;
        if (d < bestD) { bestD = d; best = cow; }
      }
      if (!best) { hud?.toast?.('Sab cows thande!', 'Jam already clear hai 🐄'); return false; }
      this.job = { type: 'cows', cow: best, timer: 0 };
      hud?.setObjective?.('🐄 Cow jam hatao: paas jao, H honk / Q Gabbar / mukka');
      return true;
    }
    return false;
  }

  _updateJob(step) {
    const job = this.job;
    if (!job) return;
    const hud = this._hud();
    const player = this._playerPos();
    if (job.type === 'delivery') {
      job.timer -= step;
      const remain = Math.max(0, Math.ceil(job.timer));
      try { hud?.setTimer?.(remain); } catch { /* hud optional */ }
      if (job.timer <= 0) {
        this.job = null;
        try { hud?.setTimer?.(null); } catch { /* hud optional */ }
        hud?.toast?.('⏱ Kaam fail!', 'Chai thandi ho gayi — dobara try karo');
        try { this._audio()?.fail?.(); } catch { /* audio optional */ }
        this._freeRoamObjective();
        return;
      }
      if (job.phase === 'pickup') {
        const t = this._poiPos('tapri');
        if (t && this._dist(player, t) < 3.5) {
          job.phase = 'deliver';
          const name = String(job.poi).replace(/_/g, ' ');
          hud?.setObjective?.(`☕ Chai uthayi! Ab ${name} tak pahunchao — ${remain}s`);
          hud?.toast?.('Chai garam hai!', `${name} tak le jao`);
          try { this._audio()?.collect?.(); } catch { /* audio optional */ }
        }
      } else {
        const t = this._poiPos(job.poi);
        if (t && this._dist(player, t) < 3) {
          this.job = null;
          try { hud?.setTimer?.(null); } catch { /* hud optional */ }
          addMoney(150);
          addBhaukaal(10);
          try { this._audio()?.missionWin?.(); } catch { /* audio optional */ }
          hud?.toast?.('Kaam pura!', '+₹150 · +10 Bhaukaal');
          this._freeRoamObjective();
          emit('save');
        }
      }
    } else if (job.type === 'cows') {
      if (job.cow?.cleared === true) {
        this.job = null;
        addMoney(200);
        addBhaukaal(12);
        try { this._audio()?.missionWin?.(); } catch { /* audio optional */ }
        hud?.toast?.('Cow jam clear!', '+₹200 · +12 Bhaukaal');
        this._freeRoamObjective();
        emit('save');
      }
    }
  }

  /** Restore the Free Roam objective text after a job ends. */
  _freeRoamObjective() {
    this._hud()?.setObjective?.('🎯 Free Roam', 'Tab dabao — SheruPhone se missions replay karo ya naya kaam lo!');
  }

  /** Quit-to-menu cleanup (main calls this): drop mission/job state, keep the world. */
  stop() {
    this._clearChaseTimer();
    this._releaseThief();
    this._chaseFrozen = null;
    this._chaseCaught = false;
    this._despawnLaddoos();
    this.job = null;
    this._mission = null;
    this._completed = false;
    this._failed = false;
    this._replay = false;
    this._pendingNext = null;
    this._runToken++;
    try { this._hud()?.setTimer?.(null); } catch { /* hud optional */ }
    try { this._hud()?.setObjective?.(''); } catch { /* hud optional */ }
  }

  // ---- objective beacon + talk prompt (v2 guidance) -------------------------------
  _ensureBeacon() {
    if (this._beacon) return this._beacon;
    const scene = this.ctx?.scene;
    if (!scene?.add) return null;
    try {
      const g = new THREE.Group();
      g.name = 'objectiveBeacon';
      const cylGeo = new THREE.CylinderGeometry(0.7, 0.7, 7, 20, 1, true);
      const cylMat = new THREE.MeshBasicMaterial({
        color: 0xffc933, transparent: true, opacity: 0.32,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      const cyl = new THREE.Mesh(cylGeo, cylMat);
      cyl.position.y = 3.5;
      g.add(cyl);
      const ringGeo = new THREE.RingGeometry(1.2, 1.7, 32);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffc933, transparent: true, opacity: 0.7,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.06;
      g.add(ring);
      g.visible = false;
      scene.add(g);
      this._beacon = g; this._beaconCyl = cyl; this._beaconMat = cylMat;
      this._beaconRing = ring; this._beaconRingMat = ringMat;
    } catch { this._beacon = null; }
    return this._beacon;
  }

  _updateBeacon() {
    const b = this._ensureBeacon();
    if (!b) return;
    let target = null;
    try { target = this.getTargetPos(); } catch { target = null; }
    if (!target || !finite(target.x) || !finite(target.z)) { b.visible = false; return; }
    const chase = this.objective?.type === 'chase';
    b.visible = true;
    b.position.set(target.x, 0, target.z);
    const s = chase ? 0.6 : 1;
    this._beaconCyl.scale.set(s, chase ? 4 / 7 : 1, s);
    this._beaconCyl.position.y = chase ? 2 : 3.5;
    const now = (typeof performance !== 'undefined' ? performance.now() / 1000 : 0);
    this._beaconMat.opacity = 0.26 + 0.12 * Math.sin(now * 4);
    this._beaconRing.scale.setScalar(1 + 0.15 * Math.sin(now * 4));
    this._beaconRingMat.opacity = 0.55 + 0.2 * Math.sin(now * 4);
  }

  /** True when the current objective is a talk and the player is in range (main prompt). */
  nearTalkPoi() {
    const obj = this.objective;
    if (obj?.type !== 'talk' || this._dialogue()?.isPlaying) return false;
    const p = this._poiPos(obj.poi);
    if (!p) return false;
    return this._dist(this._playerPos(), p) < 4.0;
  }

  /** HUD interact prompt text for the current talk objective, or null. */
  interactLabel() {
    if (!this.nearTalkPoi()) return null;
    const poi = this.objective.poi;
    let who;
    if (poi === 'boss_arena') who = 'Tiger se takraav hai!';
    else if (poi === 'chintu' || poi === 'tapri') who = 'Chintu se baat karo';
    else if (poi === 'pandit') who = 'Pandit ji se baat karo';
    else who = `Baat karo (${String(poi).replace(/_/g, ' ')})`;
    return `E — ${who}`;
  }

  // ---- minimap target (main.js: missions.getTargetPos()) --------------------------
  /** Plain {x,z} of the current objective's target for the minimap star, or null. */
  getTargetPos() {
    if (this._dialogue()?.isPlaying) return null;
    const obj = this.objective;
    if (!obj) {
      // free-roam job target (v3)
      if (this.job) {
        if (this.job.type === 'delivery') {
          return this.job.phase === 'pickup' ? this._poiPos('tapri') : this._poiPos(this.job.poi);
        }
        if (this.job.type === 'cows') {
          const cp = this.job.cow && this._posOf(this.job.cow);
          if (cp) return { x: cp.x, z: cp.z };
          return this._poiPos('cow_jam');
        }
      }
      return null;
    }
    const player = this._playerPos();

    switch (obj.type) {
      case 'goto':
      case 'talk':
        return this._poiPos(obj.poi);
      case 'chase': {
        const tp = this._posOf(this._thief());
        return tp ? { x: tp.x, z: tp.z } : null;
      }
      case 'deliver':
        return this._poiPos((obj.pois || [])[this.deliverIdx]);
      case 'clearCows': {
        const cow = this._nearestUnclearedCow(player, Infinity);
        const cp = cow && this._posOf(cow);
        if (cp) return { x: cp.x, z: cp.z };
        return this._poiPos('cow_jam');
      }
      case 'collect': {
        let best = null;
        let bestD = Infinity;
        for (const l of this.laddoos) {
          if (l.taken) continue;
          const d = this._dist(player, l.pos);
          if (d < bestD) { bestD = d; best = l; }
        }
        return best ? { x: best.pos.x, z: best.pos.z } : null;
      }
      case 'fight': {
        if (this._fightSpawned) {
          let best = null;
          let bestD = Infinity;
          for (const g of this._goons()) {
            if (this._goonDead(g)) continue;
            const gp = this._posOf(g);
            const d = this._dist(player, gp);
            if (d < bestD) { bestD = d; best = gp; }
          }
          if (best) return { x: best.x, z: best.z };
        }
        return this._poiPos(obj.poi || 'warehouse');
      }
      case 'boss': {
        if (this._bossActive) {
          const bp = this._posOf(this._crowd()?.boss);
          if (bp) return { x: bp.x, z: bp.z };
        }
        return this._poiPos(obj.poi || 'boss_arena');
      }
      case 'race': {
        const pts = Array.isArray(obj.points) ? obj.points : [];
        const gate = pts[this._raceIdx || 0];
        return gate ? { x: gate[0], z: gate[1] } : null;
      }
      default:
        return null;
    }
  }
}
