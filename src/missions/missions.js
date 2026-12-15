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
import missionsData from '../data/missions.json';
import { S, on, emit, addBhaukaal, addMoney } from '../core/state.js';
import { Input } from '../core/input.js';

const LADDOO_MODEL = '10-culture-sports-props/cricket_ball_sports..glb'; // registry.js:519 (sic, double dot)
const LADDOO_SPOTS = [[6, -6], [-14, 6], [20, 18], [-40, 36], [8, -30]]; // [x, z]
const LADDOO_BASE_Y = 0.9;

// Fallbacks (CONTRACT POI table) used only if city.js has not supplied a poi yet.
const POI_FALLBACK = {
  tapri: { x: -6, z: 24 }, chintu: { x: -4, z: 22 },
  clue_salon: { x: 18, z: -16 }, clue_paan: { x: 30, z: -6 }, clue_police: { x: 8, z: -24 },
  delivery_kirana: { x: 24, z: -20 }, delivery_bhelpuri: { x: 14, z: -2 },
  cow_jam: { x: 0, z: -18 }, mall_road: { x: -34, z: -30 },
  industrial_gate: { x: 34, z: 22 }, warehouse: { x: 38, z: 30 }, boss_arena: { x: 46, z: 40 },
  temple: { x: -44, z: 52 }, wedding_stage: { x: -36, z: 44 }, cricket: { x: -52, z: 30 },
  station: { x: 0, z: -92 },
};

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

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

    // Registered once for the runner's lifetime; handlers no-op unless that
    // objective type is current. Cow counting also polls crowd.cows[].cleared
    // each frame, so gabbar/punch clears count even if the event shape differs.
    on('cow-cleared', (cow) => this._onCowClearedEvent(cow));
    on('boss-dead', () => this._onBossDead());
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
  /** Start mission `idx` (defaults to S.missionIdx). Intro dialogue plays first if present. */
  start(idx) {
    this._clearChaseTimer();
    this._chaseFrozen = null;
    this._chaseCaught = false;
    this._despawnLaddoos();
    try { this._hud()?.setTimer?.(null); } catch { /* hud optional */ }
    this._lastTimerShown = null;

    this._runToken++;
    const token = this._runToken;
    const n = finite(idx) ? idx : (finite(S.missionIdx) ? S.missionIdx : 0);
    this.idx = n;
    S.missionIdx = n;
    this.objIdx = 0;
    this._completed = false;
    this._advanceLock = false;

    const mission = Array.isArray(missionsData) ? (missionsData[n] || null) : null;
    this._mission = mission;
    if (!mission) {
      this._hud()?.setObjective?.('Chapter complete!');
      return;
    }
    const dialogue = this._dialogue();
    if (mission.intro && dialogue?.play) {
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
        this.clearedCount = 0;
        this._countedCows = new Set();
        break;
      case 'collect':
        this._despawnLaddoos();
        this._laddoCount = 0;
        this._spawnLaddoos(obj.n);
        break;
      case 'fight':
        this._fightSpawned = false; // spawnGoons() fires on the <7m warehouse trigger in update
        break;
      case 'boss':
        this._bossActive = false; // re-approach to boss_arena re-triggers activateBoss()
        break;
      case 'chase': {
        this._chaseCaught = false;
        this._chaseFrozen = null;
        const thief = this._thief();
        if (thief) {
          thief.caught = false;
          thief.speedHold = false;
          if ('active' in thief) thief.active = true;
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
    this._hud()?.setObjective?.(this._objectiveText(obj));

    if (obj.type === 'chase') this._hud()?.caption?.('THIEF!auto ke peeche!');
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
    this._despawnLaddoos();
    try { this._hud()?.setTimer?.(null); } catch { /* hud optional */ }
    this._lastTimerShown = null;

    const reward = mission.reward || {};
    const money = reward.money || 0;
    const bhaukaal = reward.bhaukaal || 0;
    addMoney(money);
    addBhaukaal(bhaukaal);
    try { this._audio()?.missionWin?.(); } catch { /* audio optional */ }
    this._hud()?.toast?.('Mission Complete!', `+₹${money} · +${bhaukaal} Bhaukaal`);
    emit('save');

    const nextIdx = this.idx + 1;
    const total = Array.isArray(missionsData) ? missionsData.length : 0;
    const isLast = nextIdx >= total;
    const token = this._runToken;
    const proceed = () => {
      if (token !== this._runToken) return; // superseded by a newer start()
      this._mission = null;
      S.missionIdx = nextIdx;
      emit('save'); // persist the advanced index (main saves on 'save')
      if (isLast) emit('chapter-complete');
      else this.start(nextIdx);
    };

    this._mission = null; // no current objective during the outro dialogue
    const dialogue = this._dialogue();
    if (mission.outro && dialogue?.play) {
      dialogue.play(mission.outro, () => { this._noteDialogueEnd(); proceed(); });
    } else {
      proceed();
    }
  }

  /**
   * Fail the current objective: emit 'mission-failed' (main/HUD may show a fail
   * screen) and reset this objective's substate so it can be retried in place.
   */
  fail(reason) {
    emit('mission-failed', reason);
    if (reason === 'time') this._hud()?.toast?.('⏱ Time khatam!', 'Chai phir se deliver karo');
    this.retryObjective();
  }

  /** Reset the current objective (main calls this on respawn after player-dead). */
  retryObjective() {
    const mission = this._mission;
    if (!mission) return;
    const obj = mission.objectives?.[this.objIdx];
    if (!obj) return;
    this._clearChaseTimer();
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

    const mission = this._mission;
    if (!mission) return;
    if (this._dialogue()?.isPlaying) return;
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
          if (tp && this._dist(player, tp) < (obj.catchR || 3.4)) {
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
          const cow = this._nearestUnclearedCow(player, 6.5);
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
        if (!this._fightSpawned) {
          const wp = this._poiPos('warehouse');
          if (wp && this._dist(player, wp) < 7) {
            this._fightSpawned = true;
            const crowd = this._crowd();
            let spawned = false;
            if (typeof crowd?.spawnGoons === 'function') {
              try { crowd.spawnGoons(obj.count); } catch { /* crowd optional */ }
              spawned = true;
            }
            if (!spawned || this._goons().length === 0) this._activateGoonsFallback(obj.count);
            hud?.caption?.('BHAUKAAL CHECK!');
            hud?.toast?.('Goons aa gaye!', 'Click / F punch — dhool chatao!');
          }
        } else {
          const goons = this._goons();
          if (goons.length && goons.every((g) => this._goonDead(g))) this.advance();
        }
        break;
      }

      case 'boss': {
        if (!this._bossActive) {
          const ap = this._poiPos('boss_arena');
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
    if (!p || this._dist(this._playerPos(), p) >= 3.5) return false;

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
    if (!this.laddoos.length) return;
    this._laddooTime += Math.max(0, dt || 0);
    for (const l of this.laddoos) {
      const g = l.group;
      if (!g || l.taken) continue;
      if (g.rotation) g.rotation.y = (g.rotation.y || 0) + dt * 2.2;
      if (g.position) g.position.y = l.baseY + Math.sin(this._laddooTime * 2.4 + l.phase) * 0.12;
    }
  }

  // ---- minimap target (main.js: missions.getTargetPos()) --------------------------
  /** Plain {x,z} of the current objective's target for the minimap star, or null. */
  getTargetPos() {
    if (this._dialogue()?.isPlaying) return null;
    const obj = this.objective;
    if (!obj) return null;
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
        return this._poiPos('warehouse');
      }
      case 'boss': {
        if (this._bossActive) {
          const bp = this._posOf(this._crowd()?.boss);
          if (bp) return { x: bp.x, z: bp.z };
        }
        return this._poiPos('boss_arena');
      }
      default:
        return null;
    }
  }
}
