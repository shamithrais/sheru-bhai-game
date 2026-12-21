// HUD + SheruPhone + touch controls (W8). DOM ids are contractual (index.html) — do not rename.
// main.js owns game flow; this module only reflects S, emits UI events, and draws maps.
import { S, on, emit, SAMOSA_TOTAL } from '../core/state.js';
import { Input, queueEdge } from '../core/input.js';
import { Minimap } from './minimap.js';
import './hud.css';

const $ = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);
const clamp01 = (v) => Math.max(0, Math.min(100, Number.isFinite(v) ? v : 0));

const FAIL_LINES = [
  'Sheru Bhai ka scene off ho gaya',
  'Mummy ji ko pata chala toh?',
  'Chai abhi baaki hai, boss!',
  'Ticket kata… aur scene cancel!',
  'Basanti bhi hass rahi hogi.',
  'Uth Sheru! Shehar tera intezaar kar raha hai!',
  'Ek samosa aur try kar?',
  'Tiffin miss ho gaya — mummy se bach!',
  'Goons ne reel banayi… teri wali!',
  'Yeh toh trailer tha. Asli scene baaki hai!',
];

const TIPS = [
  '💡 Tip: TAB dabao — SheruPhone kholo! 📱',
  '💡 Gabbar 🐐 ko Q se bulao — takraav pakka!',
  '💡 Honk 📣 (H) bajao — gaayein khud hatt jayengi!',
  '💡 Bhaukaal full? Scene banega — slow-mo mein! 🦁',
  '💡 Samosa khao, HP badhao. ❤️',
  '💡 Gold star ⭐ wala marker mission target hai!',
  '💡 Photo 📸 lo, clip 🎬 banao — meme viral pakka!',
  '💡 Basanti ko E se chalao, H se honk karo!',
];

const FALLBACK_MISSIONS = [
  { id: 'm01_basanti_gayab', title: 'Basanti Gayab Hai', district: 'chai_chowk', reward: { money: 200, bhaukaal: 15 }, objectives: [] },
  { id: 'm02_chai_delivery', title: 'Chai Delivery Jugaad', district: 'chai_chowk', reward: { money: 300, bhaukaal: 20 }, objectives: [] },
  { id: 'm03_cow_jam', title: 'Cow Jam Chowk', district: 'chai_chowk', reward: { money: 250, bhaukaal: 20 }, objectives: [] },
  { id: 'm04_industrial_brawl', title: 'Fatafat Takraav', district: 'fatafat_industrial', reward: { money: 1000, bhaukaal: 30 }, objectives: [] },
  { id: 'm05_basanti_express', title: 'Basanti Express', district: 'bhaukaal_nagar', reward: { money: 400, bhaukaal: 25 }, objectives: [] },
  { id: 'm06_ghat_gang', title: 'Ghat Ki Gang', district: 'ghat', reward: { money: 800, bhaukaal: 30 }, objectives: [] },
];

const QUALITY_CYCLE = ['high', 'medium', 'low'];
const JOY_RADIUS = 40;

function getXZ(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Number.isFinite(obj.x) && Number.isFinite(obj.z)) return { x: obj.x, z: obj.z };
  const nested = obj.pos || obj.position || obj.targetPos || obj.target;
  if (nested && nested !== obj) return getXZ(nested);
  if (obj.group) return getXZ(obj.group.position || obj.group);
  return null;
}

/** Touch joystick + buttons. Exported for reuse/testing; Hud instantiates one internally. */
export class TouchControls {
  constructor() {
    this.joyBase = $('joy-base');
    this.knob = $('joy-knob');
    this.touchUi = $('touch-ui');
    this._joyPointerId = null;
    this._bindJoystick();
    this._bindButtons();
  }

  _bindJoystick() {
    const base = this.joyBase;
    if (!base) return;
    base.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this._joyPointerId = e.pointerId;
      try { base.setPointerCapture?.(e.pointerId); } catch { /* synthetic events */ }
      this._updateJoystick(e);
    });
    base.addEventListener('pointermove', (e) => {
      // #touch-ui is display:none on fine pointers, so a stray move here is a real
      // touch drag (or a synthetic test event) — accept it even without a prior
      // pointerdown, but ignore moves from a second simultaneous pointer.
      if (this._joyPointerId === null) this._joyPointerId = e.pointerId ?? 0;
      else if (e.pointerId !== this._joyPointerId) return;
      e.preventDefault();
      this._updateJoystick(e);
    });
    const end = (e) => {
      if (this._joyPointerId !== null && e.pointerId !== undefined && e.pointerId !== this._joyPointerId) return;
      this._resetJoystick();
    };
    base.addEventListener('pointerup', end);
    base.addEventListener('pointercancel', end);
    if (typeof window !== 'undefined') window.addEventListener('blur', () => this._resetJoystick());
  }

  _updateJoystick(e) {
    const base = this.joyBase;
    if (!base) return;
    const r = base.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const len = Math.hypot(dx, dy);
    if (len > JOY_RADIUS) {
      dx = (dx / len) * JOY_RADIUS;
      dy = (dy / len) * JOY_RADIUS;
    }
    if (this.knob) {
      this.knob.style.transform = `translate(-50%, -50%) translate(${dx}px, ${dy}px)`;
    }
    Input.touch.x = dx / JOY_RADIUS;
    Input.touch.z = -dy / JOY_RADIUS; // screen-up = forward
    Input.touch.active = true;
  }

  _resetJoystick() {
    this._joyPointerId = null;
    Input.touch.x = 0;
    Input.touch.z = 0;
    Input.touch.active = false;
    if (this.knob) this.knob.style.transform = 'translate(-50%, -50%)';
  }

  reset() { this._resetJoystick(); }

  _bindButton(el, fields) {
    if (!el) return;
    let suppressClick = false;
    const fire = () => { for (const f of fields) queueEdge(f); };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      suppressClick = true; // the follow-up click must not double-fire
      fire();
    });
    el.addEventListener('click', (e) => {
      e.preventDefault();
      if (suppressClick) { suppressClick = false; return; }
      fire();
    });
    el.addEventListener('pointercancel', () => { suppressClick = false; });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _bindButtons() {
    this._bindButton($('t-punch'), ['pressedPunch', 'pressedDialogueNext']);
    this._bindButton($('t-jump'), ['pressedJump']);
    this._bindButton($('t-special'), ['pressedSpecial']);
    this._bindButton($('t-enter'), ['pressedInteract']);
    this._bindButton($('t-honk'), ['pressedHonk']);
  }
}

export class Hud {
  /**
   * @param {{audio?: object, missionsData?: Array, pois?: object}} [ctx]
   * Main passes the full game ctx; only audio/missionsData/pois are read here.
   */
  constructor(ctx = {}) {
    this.ctx = ctx || {};
    this.audio = this.ctx.audio || null;

    // Cached DOM (all contractual ids from index.html)
    this.el = {
      hud: $('hud'),
      money: $('hud-money'),
      level: $('hud-level'),
      samosas: $('hud-samosas'),
      hpBar: $('hud-hp-bar'),
      hpLabel: $('hud-hp-label'),
      bhaukaalBar: $('hud-bhaukaal-bar'),
      bhaukaalWrap: $('hud-bhaukaal-wrap'),
      bhaukaalLabel: $('hud-bhaukaal-label'),
      objectivePanel: $('objective-panel'),
      objectiveTitle: $('objective-title'),
      objectiveText: $('objective-text'),
      objectiveSub: $('objective-sub'),
      timer: $('timer-display'),
      toast: $('toast'),
      toastTitle: $('toast-title'),
      toastSub: $('toast-sub'),
      caption: $('caption-flash'),
      vignette: $('bhaukaal-vignette'),
      phonePanel: $('phone-panel'),
      phoneMissions: $('phone-missions'),
      phoneJobs: $('phone-jobs'),
      phoneTips: $('phone-tips'),
      tutorialBox: $('tutorial-box'),
      tutorialText: $('tutorial-text'),
      completeCard: $('complete-card'),
      completeTitle: $('complete-title'),
      completeStars: $('complete-stars'),
      completeRewards: $('complete-rewards'),
      helpOverlay: $('help-overlay'),
      pauseOverlay: $('pause-overlay'),
      failScreen: $('fail-screen'),
      failSub: $('fail-sub'),
      touchUi: $('touch-ui'),
      btnMute: $('btn-mute'),
      btnLang: $('btn-lang'),
      btnQuality: $('btn-quality'),
    };

    this.phoneOpen = false;
    this.timerRemaining = null;
    this.timerActive = false;
    this.lastMapData = null;
    this._toastTimer = null;
    this._captionTimer = null;
    this._hurtTimer = null;
    this._failTimer = null;
    this._failIdx = 0;
    this._tipTimer = 0;
    this._tipIdx = 0;
    this._lastMoney = null;
    this._lastHp = null;
    this._lastBhaukaal = null;
    this._lastMissionIdx = null;
    this._lastPhoneRenderKey = '';
    this._lastLevel = null;
    this._lastSamosas = null;
    this._completeTimer = null;
    this._completeData = null;
    this._distTimer = 0;
    this.helpOpen = false;

    // Minimaps (small HUD map always; big phone map only while phone is open)
    const pois = this.ctx.pois && Object.keys(this.ctx.pois).length ? this.ctx.pois : undefined;
    const smallCanvas = $('minimap');
    const phoneCanvas = $('phone-map');
    this.minimap = smallCanvas ? new Minimap(smallCanvas, { pois }) : null;
    this.miniMap = this.minimap;
    this.phoneMinimap = phoneCanvas ? new Minimap(phoneCanvas, { pois }) : null;
    this.phoneMap = this.phoneMinimap;

    this.touchControls = new TouchControls();

    // Missions for the phone list: ctx-provided, else dynamic JSON import, else fallback.
    this.missionsData = Array.isArray(this.ctx.missionsData) && this.ctx.missionsData.length
      ? this.ctx.missionsData
      : null;
    if (!this.missionsData) {
      this._loadMissions()
        .then((m) => { this.missionsData = m; this.renderPhoneMissions(true); })
        .catch(() => { this.missionsData = FALLBACK_MISSIONS; this.renderPhoneMissions(true); });
    }

    this._wireButtons();
    this._wireEvents();
    this._rotateTip(true);
    this._syncSettingsLabels();
    this.renderPhoneMissions(true);
    this.update(0);
  }

  async _loadMissions() {
    try {
      const mod = await import('../data/missions.json');
      const d = mod?.default ?? mod;
      if (Array.isArray(d) && d.length) return d;
      if (Array.isArray(d?.missions) && d.missions.length) return d.missions;
    } catch { /* fall through to un-attributed import / fallback */ }
    try {
      const mod = await import('../data/missions.json');
      const d = mod?.default ?? mod;
      if (Array.isArray(d) && d.length) return d;
    } catch { /* guarded: fallback list below */ }
    return FALLBACK_MISSIONS;
  }

  _wireEvents() {
    on('bhaukaal-full', () => {
      this.caption('BHAUKAAL MODE! 🦁');
      this.el.vignette?.classList.remove('hidden');
    });
    on('bhaukaal', (v) => {
      // Main owns mode timing; update() keeps the vignette synced to S.bhaukaalMode.
      if (typeof v === 'number' && v < 100 && !S.bhaukaalMode) {
        this.el.vignette?.classList.add('hidden');
      }
    });
    on('bhaukaal-mode', (onMode) => {
      this.el.vignette?.classList.toggle('hidden', !onMode);
    });
    on('player-hurt', () => {
      const hud = this.el.hud;
      if (!hud) return;
      hud.classList.remove('damage-flash');
      void hud.offsetWidth; // restart animation
      hud.classList.add('damage-flash');
      clearTimeout(this._hurtTimer);
      this._hurtTimer = setTimeout(() => hud.classList.remove('damage-flash'), 380);
    });
    on('player-dead', () => {
      // Guarded: main.js also calls showFail() — don't reset the rotation on the second call.
      if (!this.el.failScreen?.classList.contains('hidden')) return;
      this.showFail();
    });
    on('mission-failed', () => {
      if (!this.el.failScreen?.classList.contains('hidden')) return;
      this.showFail(); // rotating funny lines; main.js follows with the specific reason text
    });
    on('mission-complete-card', (data) => this.showComplete(data || {}));
    on('mute', () => this._syncSettingsLabels());
  }

  _bind(id, fn) {
    const el = $(id);
    if (el) el.addEventListener('click', fn);
    return el;
  }

  _wireButtons() {
    this._bind('btn-shot', () => emit('take-shot'));
    this._bind('btn-clip', () => emit('take-clip'));
    this._bind('btn-mute', () => {
      const wasMuted = S.muted;
      try { this.audio?.toggleMute?.(); } catch { /* audio locked etc. */ }
      // Real GameAudio.toggleMute() syncs S.muted itself; if it didn't change,
      // flip S here so the 🔊/🔇 label always reflects the click.
      if (S.muted === wasMuted) S.muted = !wasMuted;
      this._syncMuteLabel(true);
    });
    this._bind('btn-lang', () => {
      S.lang = S.lang === 'hinglish' ? 'en' : 'hinglish';
      this._syncSettingsLabels();
      emit('lang', S.lang);
    });
    this._bind('btn-quality', () => {
      const i = QUALITY_CYCLE.indexOf(S.quality);
      S.quality = QUALITY_CYCLE[(i + 1) % QUALITY_CYCLE.length] || 'high';
      this._syncSettingsLabels();
      emit('quality', S.quality);
    });
    this._bind('btn-save', () => {
      emit('save');
      this.toast('Saved!', '💾 Scene save ho gaya');
    });
    this._bind('phone-close', () => this.closePhone());
    this._bind('fail-retry', () => {
      this.hideFail();
      emit('respawn');
    });
    // Mission-complete card buttons (persistent until clicked; main drives the flow)
    this._bind('btn-next-mission', () => {
      this.hideComplete();
      emit('complete-next');
    });
    this._bind('btn-complete-replay', () => {
      const d = this._completeData || {};
      const idx = Number.isFinite(d.missionIdx) ? d.missionIdx : (S.missionIdx || 0);
      this.hideComplete();
      emit('replay-mission', idx);
    });
    this._bind('btn-complete-menu', () => {
      this.hideComplete();
      emit('quit-to-menu');
    });
    // Help / pause / tutorial (v3)
    this._bind('btn-help', () => this.toggleHelp());
    this._bind('btn-pause', () => this.togglePause());
    this._bind('help-close', () => this.toggleHelp(false));
    this._bind('pause-close', () => this.togglePause(false));
    this._bind('btn-resume', () => this.togglePause(false));
    this._bind('btn-pause-help', () => { this.togglePause(false); this.toggleHelp(true); });
    this._bind('btn-pause-retry', () => { this.togglePause(false); emit('mission-retry'); });
    this._bind('btn-pause-quit', () => { this.togglePause(false); emit('quit-to-menu'); });
    this._bind('btn-pause-lang', () => { S.lang = S.lang === 'hinglish' ? 'en' : 'hinglish'; this._syncSettingsLabels(); emit('lang', S.lang); });
    this._bind('btn-pause-quality', () => {
      const i = QUALITY_CYCLE.indexOf(S.quality);
      S.quality = QUALITY_CYCLE[(i + 1) % QUALITY_CYCLE.length] || 'high';
      this._syncSettingsLabels();
      emit('quality', S.quality);
    });
    this._bind('btn-pause-mute', () => {
      const wasMuted = S.muted;
      try { this.audio?.toggleMute?.(); } catch { /* audio locked etc. */ }
      if (S.muted === wasMuted) S.muted = !wasMuted;
      this._syncSettingsLabels();
    });
    this._bind('tutorial-skip', () => { this.hideTutorial(); emit('tutorial-skip'); });
    // Phone list delegation: replay buttons + job buttons
    if (this.el.phoneMissions) {
      this.el.phoneMissions.addEventListener('click', (e) => {
        const btn = e.target?.closest?.('.pm-replay');
        if (!btn) return;
        const idx = Number(btn.dataset.idx);
        if (Number.isFinite(idx)) { this.closePhone(); emit('replay-mission', idx); }
      });
    }
    if (this.el.phoneJobs) {
      this.el.phoneJobs.addEventListener('click', (e) => {
        const btn = e.target?.closest?.('.phone-job');
        if (!btn || btn.disabled) return;
        this.closePhone();
        emit('start-job', btn.dataset.job);
      });
    }
    // Esc/P pause, H help (ignored while typing nowhere—in this game there are no inputs)
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', (e) => {
        if (e.repeat) return;
        const inGame = S.mode === 'playing' || S.mode === 'driving' || S.mode === 'dialogue';
        if (e.code === 'Escape' || e.code === 'KeyP') {
          if (this.helpOpen) { this.toggleHelp(false); return; }
          if (inGame || S.paused) this.togglePause();
        } else if (e.code === 'F1' && inGame && !S.paused) {
          e.preventDefault(); // F1 = Help; H is reserved for the horn (cow jam!)
          this.toggleHelp();
        }
      });
    }
  }

  _syncMuteLabel(force = false) {
    const btn = this.el.btnMute;
    if (!btn) return;
    const label = S.muted ? '🔇' : '🔊';
    if (force || btn.textContent !== label) btn.textContent = label;
  }

  _syncSettingsLabels() {
    if (this.el.btnLang) {
      this.el.btnLang.textContent = `Language: ${S.lang === 'hinglish' ? 'Hinglish' : 'English'}`;
    }
    if (this.el.btnQuality) {
      const q = String(S.quality || 'high');
      this.el.btnQuality.textContent = `Quality: ${q.charAt(0).toUpperCase()}${q.slice(1)}`;
    }
    const pLang = $('btn-pause-lang');
    if (pLang) pLang.textContent = `🌐 Language: ${S.lang === 'hinglish' ? 'Hinglish' : 'English'}`;
    const pQ = $('btn-pause-quality');
    if (pQ) {
      const q = String(S.quality || 'high');
      pQ.textContent = `🎨 Quality: ${q.charAt(0).toUpperCase()}${q.slice(1)}`;
    }
    const pMute = $('btn-pause-mute');
    if (pMute) pMute.textContent = S.muted ? '🔇 Sound off' : '🔊 Sound on';
    this._syncMuteLabel();
  }

  // ---------- Help / pause / tutorial / mission-complete card (v3) ----------
  toggleHelp(force) {
    const next = force !== undefined ? !!force : !this.helpOpen;
    this.helpOpen = next;
    this.el.helpOverlay?.classList.toggle('hidden', !next);
    if (next) { try { document.exitPointerLock?.(); } catch { /* noop */ } }
  }

  togglePause(force) {
    const next = force !== undefined ? !!force : !S.paused;
    S.paused = next;
    this.el.pauseOverlay?.classList.toggle('hidden', !next);
    if (next) {
      this._syncSettingsLabels();
      try { document.exitPointerLock?.(); } catch { /* noop */ }
    }
    return next;
  }

  showTutorial(text) {
    if (!this.el.tutorialBox) return;
    if (this.el.tutorialText) this.el.tutorialText.textContent = text || '';
    this.el.tutorialBox.classList.remove('hidden');
  }

  hideTutorial() {
    this.el.tutorialBox?.classList.add('hidden');
  }

  /**
   * Persistent mission-complete card (main shows it after the outro dialogue).
   * data: {mission, missionIdx, nextIdx, total, isLast, replay, stars, money, bhaukaal, nextTitle}
   */
  showComplete(data = {}) {
    const card = this.el.completeCard;
    if (!card) return;
    this._completeData = data || {};
    const mission = data.mission || {};
    const stars = Math.max(0, Math.min(3, Number(data.stars) || 0));
    const replay = !!data.replay;
    if (this.el.completeTitle) {
      this.el.completeTitle.textContent = replay ? 'Replay Complete!' : 'Mission Complete!';
    }
    if (this.el.completeStars) {
      this.el.completeStars.innerHTML =
        '★'.repeat(stars) + `<span class="dim">${'★'.repeat(3 - stars)}</span>`;
    }
    if (this.el.completeRewards) {
      const bits = [];
      if (data.money) bits.push(`+₹${data.money}`);
      if (data.bhaukaal) bits.push(`+${data.bhaukaal} Bhaukaal`);
      if (mission.title) bits.push(mission.title);
      this.el.completeRewards.textContent = bits.filter(Boolean).join(' · ');
    }
    const nextEl = $('complete-next-title');
    if (nextEl) {
      let line = '';
      if (replay) line = data.isLast ? '🏆 Chapter complete — ab Free Roam ya naya scene!' : 'Wapas apni story mission pe!';
      else if (data.isLast) line = '🏆 Saari 6 missions poori — Chapter Complete dekho!';
      else if (data.nextTitle) line = `Agla: Mission ${(data.nextIdx || 0) + 1}/${data.total || 6} — ${data.nextTitle}`;
      nextEl.textContent = line;
      nextEl.classList.toggle('hidden', !line);
    }
    const nextBtn = $('btn-next-mission');
    if (nextBtn) {
      nextBtn.textContent = data.isLast ? '🏆 Chapter Complete ▶' : replay ? '▶ Wapas' : 'Agla Mission ▶';
    }
    const replayBtn = $('btn-complete-replay');
    if (replayBtn) replayBtn.classList.toggle('hidden', replay);
    card.classList.remove('hidden');
    clearTimeout(this._completeTimer);
    this._completeTimer = null;
  }

  hideComplete() {
    clearTimeout(this._completeTimer);
    this._completeTimer = null;
    this._completeData = null;
    this.el.completeCard?.classList.add('hidden');
  }

  // ---------- Per-frame refresh (called by main every frame) ----------
  update(dt = 0) {
    const step = Number.isFinite(dt) ? dt : 0;

    if (this.el.money && S.money !== this._lastMoney) {
      this._lastMoney = S.money;
      this.el.money.textContent = `₹${S.money}`;
    }

    if (this.el.level && S.level !== this._lastLevel) {
      const was = this._lastLevel;
      this._lastLevel = S.level;
      this.el.level.textContent = `⭐ Lv ${S.level}`;
      if (was !== null && S.level > was) {
        this.el.level.classList.remove('pop');
        void this.el.level.offsetWidth;
        this.el.level.classList.add('pop');
      }
    }
    if (this.el.samosas && S.samosas !== this._lastSamosas) {
      this._lastSamosas = S.samosas;
      this.el.samosas.textContent = `🍬 ${S.samosas}/${SAMOSA_TOTAL}`;
    }

    // Objective distance + direction arrow (~6 Hz, into the objective sub-line)
    this._distTimer += step;
    if (this._distTimer >= 0.16) {
      this._distTimer = 0;
      this._updateObjectiveDistance();
    }

    const hp = clamp01(S.hp);
    if (hp !== this._lastHp) {
      this._lastHp = hp;
      if (this.el.hpBar) this.el.hpBar.style.width = `${hp}%`;
      if (this.el.hpLabel) this.el.hpLabel.textContent = `❤️ ${Math.ceil(hp)}`;
    }
    this.el.hud?.classList.toggle('low-hp', hp > 0 && hp <= 30);

    const bh = clamp01(S.bhaukaal);
    if (bh !== this._lastBhaukaal) {
      this._lastBhaukaal = bh;
      const full = bh >= 100 || !!S.bhaukaalMode;
      if (this.el.bhaukaalBar) {
        this.el.bhaukaalBar.style.width = `${bh}%`;
        this.el.bhaukaalBar.classList.toggle('full', full);
        this.el.bhaukaalBar.classList.toggle('full-glow', full);
      }
      this.el.bhaukaalWrap?.classList.toggle('full', full);
      this.el.bhaukaalWrap?.classList.toggle('full-glow', full);
    }

    // Vignette shown iff Bhaukaal mode is active (main owns the timing)
    if (this.el.vignette) {
      const shouldShow = !!S.bhaukaalMode;
      if (this.el.vignette.classList.contains('hidden') === shouldShow) {
        this.el.vignette.classList.toggle('hidden', !shouldShow);
      }
    }

    // Phone toggle (Tab edge) — only during actual gameplay (not menus/cards/fail)
    if (Input.pressedPhone && (S.mode === 'playing' || S.mode === 'driving' || S.mode === 'dialogue')) {
      this.togglePhone();
    }

    // Mission timer countdown
    if (this.timerActive && this.timerRemaining !== null && step > 0) {
      this.timerRemaining = Math.max(0, this.timerRemaining - step);
      this._renderTimer();
    }

    // Rotate phone tips every 6s
    this._tipTimer += step;
    if (this._tipTimer >= 6) {
      this._tipTimer = 0;
      this._rotateTip(false);
    }

    // Touch UI only during gameplay (CSS also gates it to coarse pointers)
    if (this.el.touchUi) {
      this.el.touchUi.classList.toggle('hidden', S.mode === 'menu');
    }

    // Keep phone mission list fresh when progress changes while open (key-guarded inside)
    if (this.phoneOpen) {
      this.renderPhoneMissions();
    }
    this._syncMuteLabel();
  }

  /** Distance + arrow to the current objective target, in the objective sub-line. */
  _updateObjectiveDistance() {
    const sub = this.el.objectiveSub;
    if (!sub) return;
    let target = null;
    let player = null;
    try { target = this.ctx.missions?.getTargetPos?.() || null; } catch { target = null; }
    try { player = this.ctx.getPlayerPos?.() || null; } catch { player = null; }
    if (!target || !player || !Number.isFinite(target.x) || !Number.isFinite(player.x)) {
      if (sub.dataset.hudOwned === '1') { sub.textContent = ''; sub.dataset.hudOwned = ''; }
      return;
    }
    const dx = target.x - player.x;
    const dz = target.z - player.z;
    const dist = Math.hypot(dx, dz);
    let arrow = '➤';
    const heading = this.ctx.player?.heading;
    if (Number.isFinite(heading)) {
      // controller forward = (-sinYaw, -cosYaw): yaw of a direction (fx,fz) is atan2(-fx,-fz)
      const targetYaw = Math.atan2(-dx, -dz);
      let rel = targetYaw - heading;
      while (rel > Math.PI) rel -= Math.PI * 2;
      while (rel < -Math.PI) rel += Math.PI * 2;
      arrow = `<span id="obj-arrow" style="transform:rotate(${(rel * 180) / Math.PI - 90}deg)">${arrow}</span>`;
    }
    sub.innerHTML = `📍 ${arrow} ${Math.round(dist)}m`;
    sub.dataset.hudOwned = '1';
  }

  // ---------- Objective / timer ----------
  setObjective(title, text, sub = '') {
    let t = title;
    let body = text;
    let s = sub;
    if (t && typeof t === 'object') { // setObjective({title,text,sub})
      s = t.sub ?? t.subtitle ?? '';
      body = t.text ?? t.body ?? '';
      t = t.title ?? '';
    } else if (body === undefined) { // single-arg convenience → objective text
      body = t;
      t = this.el.objectiveTitle?.textContent || '🎯 Mission';
    }
    if (this.el.objectiveTitle && t !== undefined && t !== null) this.el.objectiveTitle.textContent = String(t);
    if (this.el.objectiveText && body !== undefined && body !== null) this.el.objectiveText.textContent = String(body);
    if (this.el.objectiveSub) this.el.objectiveSub.textContent = s ? String(s) : '';
    const empty = !String(t || '').trim() && !String(body || '').trim();
    this.el.objectivePanel?.classList.toggle('hidden', empty);
  }

  /** sec: seconds remaining | null/undefined: hide. Counts down internally via update(dt). */
  setTimer(sec) {
    if (sec === null || sec === undefined) {
      this.timerActive = false;
      this.timerRemaining = null;
      this.el.timer?.classList.add('hidden');
      this.el.timer?.classList.remove('danger', 'urgent', 'low-time');
      return;
    }
    const value = typeof sec === 'object' ? (sec.seconds ?? sec.time ?? sec.value) : sec;
    const n = Number(value);
    this.timerActive = Number.isFinite(n);
    this.timerRemaining = this.timerActive ? Math.max(0, n) : null;
    if (!this.timerActive) {
      this.el.timer?.classList.add('hidden');
      return;
    }
    this._renderTimer();
  }
  // Alias some callers may expect
  setTimerDisplay(sec) { this.setTimer(sec); }
  hideTimer() { this.setTimer(null); }

  _renderTimer() {
    const el = this.el.timer;
    if (!el || this.timerRemaining === null) return;
    el.classList.remove('hidden');
    el.textContent = `⏱ ${Math.ceil(this.timerRemaining)}`;
    const danger = this.timerRemaining < 15;
    el.classList.toggle('danger', danger);
    el.classList.toggle('urgent', danger);
    el.classList.toggle('low-time', danger);
  }

  // ---------- Toast / caption ----------
  toast(title, sub = '') {
    let t = title;
    let s = sub;
    if (t && typeof t === 'object') { s = t.sub ?? t.subtitle ?? ''; t = t.title ?? ''; }
    const toastEl = this.el.toast;
    if (!toastEl) return;
    if (this.el.toastTitle) this.el.toastTitle.textContent = t ? String(t) : '';
    if (this.el.toastSub) this.el.toastSub.textContent = s ? String(s) : '';
    toastEl.classList.remove('hidden');
    toastEl.classList.remove('show');
    void toastEl.offsetWidth; // restart slide-down animation
    toastEl.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
      toastEl.classList.remove('show');
    }, 3200);
  }

  caption(text) {
    const cap = this.el.caption;
    if (!cap) return;
    cap.textContent = text ? String(text) : '';
    cap.classList.remove('hidden');
    cap.classList.remove('pop');
    void cap.offsetWidth; // restart zoom-pop
    cap.classList.add('pop');
    clearTimeout(this._captionTimer);
    this._captionTimer = setTimeout(() => {
      cap.classList.add('hidden');
      cap.classList.remove('pop');
    }, 1400);
  }

  // ---------- Fail screen ----------
  /**
   * showFail()        → rotating funny lines in #fail-sub
   * showFail('custom')→ #fail-sub shows the custom text (no rotation)
   */
  showFail(text) {
    const screen = this.el.failScreen;
    if (!screen) return;
    const alreadyVisible = !screen.classList.contains('hidden');
    const custom = typeof text === 'string' && text.trim() ? text : null;
    if (alreadyVisible && !custom) return; // main + player-dead listener may both call this

    screen.classList.remove('hidden');
    clearInterval(this._failTimer);
    this._failTimer = null;

    if (custom) {
      if (this.el.failSub) this.el.failSub.textContent = custom;
      return;
    }
    const apply = () => {
      this._failIdx = (this._failIdx + 1) % FAIL_LINES.length;
      if (this.el.failSub) this.el.failSub.textContent = FAIL_LINES[this._failIdx];
    };
    apply();
    this._failTimer = setInterval(apply, 2500);
  }

  hideFail() {
    clearInterval(this._failTimer);
    this._failTimer = null;
    this.el.failScreen?.classList.add('hidden');
  }

  // ---------- Phone ----------
  togglePhone() {
    if (this.phoneOpen) this.closePhone();
    else this.openPhone();
  }

  openPhone() {
    this.phoneOpen = true;
    this.el.phonePanel?.classList.remove('hidden');
    this.renderPhoneMissions(true);
    if (this.lastMapData) this.phoneMinimap?.draw(this.lastMapData);
  }

  closePhone() {
    this.phoneOpen = false;
    this.el.phonePanel?.classList.add('hidden');
  }

  isPhoneOpen() { return this.phoneOpen; }

  _rotateTip(reset) {
    if (reset) this._tipIdx = 0;
    else this._tipIdx = (this._tipIdx + 1) % TIPS.length;
    if (this.el.phoneTips) this.el.phoneTips.textContent = TIPS[this._tipIdx];
  }

  renderPhoneMissions(force = false) {
    const box = this.el.phoneMissions;
    if (!box) return;
    const starsKey = Object.values(S.flags?.stars || {}).join(',');
    const key = `${S.missionIdx}|${S.money}|${S.samosas}|${starsKey}|${this.missionsData ? this.missionsData.length : 0}`;
    if (!force && key === this._lastPhoneRenderKey) return;
    this._lastPhoneRenderKey = key;
    this._lastMissionIdx = S.missionIdx;

    box.textContent = '';
    const summary = document.createElement('div');
    summary.className = 'phone-summary';
    summary.textContent = `₹${S.money} · 🥮 ${S.samosas}`;
    box.appendChild(summary);

    const list = Array.isArray(this.missionsData) && this.missionsData.length ? this.missionsData : null;
    if (!list) {
      const empty = document.createElement('div');
      empty.className = 'phone-missions-empty';
      empty.textContent = 'Missions load ho rahe hain…';
      box.appendChild(empty);
      return;
    }

    const starsMap = S.flags?.stars || {};
    list.forEach((m, i) => {
      const id = m?.id || '';
      const stars = Math.max(0, Math.min(3, Number(starsMap[id]) || 0));
      const done = i < S.missionIdx || stars > 0;
      const row = document.createElement('div');
      row.className = 'phone-mission' + (done ? ' done' : i === S.missionIdx ? ' current' : '');
      const main = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'pm-title';
      title.textContent = m?.title || id || `Mission ${i + 1}`;
      const sub = document.createElement('div');
      sub.className = 'pm-sub';
      const reward = m?.reward?.money ? `₹${m.reward.money}` : '';
      const objCount = Array.isArray(m?.objectives) && m.objectives.length ? `${m.objectives.length} steps` : '';
      sub.textContent = [m?.district, objCount, reward].filter(Boolean).join(' · ');
      main.append(title, sub);
      if (stars > 0) {
        const st = document.createElement('div');
        st.className = 'pm-stars';
        st.innerHTML = '★'.repeat(stars) + `<span class="dim">${'★'.repeat(3 - stars)}</span>`;
        main.appendChild(st);
      }
      row.appendChild(main);
      if (done) {
        const replay = document.createElement('button');
        replay.type = 'button';
        replay.className = 'pm-replay';
        replay.dataset.idx = String(i);
        replay.textContent = '▶ Dobara';
        replay.title = 'Mission dobara khelo (stars behtar karo)';
        row.appendChild(replay);
      }
      const status = document.createElement('div');
      status.className = 'pm-status';
      status.textContent = done ? '✅' : i === S.missionIdx ? '🎯' : '🔒';
      row.appendChild(status);
      box.appendChild(row);
    });

    this.renderPhoneJobs();
  }

  /** Repeatable free-roam jobs (missions.startJob). Locked while a story mission runs. */
  renderPhoneJobs() {
    const box = this.el.phoneJobs;
    if (!box) return;
    const busy = !!(this.ctx.missions?.current || this.ctx.missions?.job);
    box.textContent = '';
    const jobs = [
      { type: 'delivery', label: '☕ Chai Delivery — tapri se dukaan tak', reward: '₹150' },
      { type: 'cows', label: '🐄 Cow Jam Khatam Karo', reward: '₹200' },
    ];
    for (const j of jobs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'phone-job';
      b.dataset.job = j.type;
      b.disabled = busy;
      const lb = document.createElement('span');
      lb.textContent = j.label;
      const rw = document.createElement('span');
      rw.className = 'pj-reward';
      rw.textContent = j.reward;
      b.append(lb, rw);
      box.appendChild(b);
    }
  }

  // ---------- Minimaps ----------
  /**
   * data: {playerPos, heading, targetPos?, markers:[{x,z,color,r,star}], pois?, cows?, enemies?}
   * Small map draws when #hud is visible; big phone map only while the phone is open.
   */
  drawMaps(data = {}) {
    this.lastMapData = data || {};
    const markers = Array.isArray(data?.markers) ? [...data.markers] : [];
    const target = getXZ(data?.targetPos || data?.target);
    if (target && !markers.some((m) => {
      const p = getXZ(m);
      return p && Math.abs(p.x - target.x) < 0.01 && Math.abs(p.z - target.z) < 0.01;
    })) {
      markers.push({ ...target, color: '#ffd23f', star: true });
    }
    const merged = { ...data, markers };

    const hudVisible = this.el.hud && !this.el.hud.classList.contains('hidden');
    if (hudVisible) this.minimap?.draw(merged);
    if (this.phoneOpen) this.phoneMinimap?.draw(merged);
  }

  // Contract alias (§9): main may call hud.drawMinimap(state)
  drawMinimap(data) { this.drawMaps(data); }
  draw(data) { this.drawMaps(data); }
}
