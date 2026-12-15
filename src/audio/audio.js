// Sheru Bhai: Bhaukaal Nagar — 100% WebAudio synthesis. No audio files/samples.
// Lazy ctx: nothing is created (or heard) until unlock() on a user gesture.
import { S, emit } from '../core/state.js';

const MASTER_GAIN = 0.9;
const MUSIC_GAIN = 0.35;
const BPM = 112;
const STEP_DUR = 60 / BPM / 4; // 16th note at 112 BPM

const DHOL_STEPS = new Set([0, 3, 6, 8, 11, 14]);
const TABLA_STEPS = new Set([2, 4, 7, 10, 12, 15]);
const BASS_ROOTS = [55, 43.65, 65.4, 49]; // A1, F1, C2, G1 — one per bar
const PENTATONIC = [440, 523.25, 659.25, 783.99, 880]; // A C E A C (A minor pent)
// Deterministic "seeded" pluck pattern per bar: index into PENTATONIC, -1 = rest.
const MELODY = [
  [0, -1, -1, 2, -1, -1, 1, -1, -1, -1, 3, -1, -1, -1, 2, -1], // Am
  [-1, -1, 3, -1, -1, 2, -1, -1, 1, -1, -1, 0, -1, -1, -1, -1], // F
  [2, -1, -1, -1, 3, -1, -1, 4, -1, 3, -1, -1, 2, -1, 1, -1], // C
  [1, -1, 3, -1, -1, -1, 2, -1, 0, -1, -1, 1, -1, 3, -1, -1], // G
];
const BHAUKAAL_NOTES = [110, 130.8, 164.8, 220, 164.8, 130.8];

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this._noiseBuf = null;
    this._engine = null; // {osc, sub, filter, gain}
    this.engineSpeed = 0;
    this.engineOn = false;
    this._musicGain = null;
    this._musicTimer = null;
    this._musicOn = false;
    this._nextStep = 0;
    this._nextStepTime = 0;
    this._bhaukaalTimer = null;
    this._bhaukaalShaper = null;
    this._bhaukaalGain = null;
    this._bhaukaalStep = 0;
  }

  /** Create AudioContext + master gain -> destination. Starts nothing else. */
  unlock() {
    try {
      if (this.ctx) {
        this._tryResume();
        return this.ctx;
      }
      const AC = typeof window !== 'undefined'
        ? (window.AudioContext || window.webkitAudioContext)
        : null;
      if (!AC) return null;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = S.muted ? 0 : MASTER_GAIN;
      this.masterGain.connect(this.ctx.destination);
      this._tryResume();
      return this.ctx;
    } catch (e) {
      return null;
    }
  }

  _tryResume() {
    try {
      if (this.ctx && this.ctx.state === 'suspended') {
        const p = this.ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) { /* never crash the game over audio */ }
  }

  /** One-shot gate: false when no ctx, or suspended/closed (resume attempted). */
  _gate() {
    if (!this.ctx || !this.masterGain) return false;
    const st = this.ctx.state;
    if (st === 'closed') return false;
    if (st === 'suspended' || st === 'interrupted') {
      this._tryResume();
      return false;
    }
    return true;
  }

  _getNoiseBuffer() {
    if (this._noiseBuf) return this._noiseBuf;
    const len = Math.floor(this.ctx.sampleRate * 1);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this._noiseBuf = buf;
    return buf;
  }

  /** Schedule a tone at absolute ctx time t. Internal workhorse for tone(). */
  _toneAt(t, { freq = 440, freqEnd, type = 'sine', dur = 0.2, vol = 0.2, dest } = {}) {
    try {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const v = Math.max(0.0001, vol);
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freq), t);
      if (freqEnd && freqEnd > 0) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + dur);
      }
      g.gain.setValueAtTime(v, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(dest || this.masterGain);
      osc.start(t);
      osc.stop(t + dur + 0.03);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** Schedule filtered noise at absolute ctx time t. */
  _noiseAt(t, { dur = 0.1, vol = 0.2, filterFreq = 1000, type = 'bandpass', q = 0.9, dest } = {}) {
    try {
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this._getNoiseBuffer();
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = filterFreq;
      f.Q.value = q;
      const g = ctx.createGain();
      const v = Math.max(0.0001, vol);
      g.gain.setValueAtTime(v, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f);
      f.connect(g);
      g.connect(dest || this.masterGain);
      src.start(t, Math.random() * 0.5);
      src.stop(t + dur + 0.03);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** tone({freq, freqEnd, type, dur, vol, when}) — `when` = delay in seconds. */
  tone({ freq = 440, freqEnd, type = 'sine', dur = 0.2, vol = 0.2, when = 0, dest } = {}) {
    try {
      if (!this._gate()) return;
      this._toneAt(this.ctx.currentTime + (when || 0), { freq, freqEnd, type, dur, vol, dest });
    } catch (e) { /* no-op */ }
  }

  /** noise({dur, vol, filterFreq, type, when}) — type = biquad filter type. */
  noise({ dur = 0.1, vol = 0.2, filterFreq = 1000, type = 'bandpass', when = 0, q = 0.9, dest } = {}) {
    try {
      if (!this._gate()) return;
      this._noiseAt(this.ctx.currentTime + (when || 0), { dur, vol, filterFreq, type, q, dest });
    } catch (e) { /* no-op */ }
  }

  // ---- SFX ---------------------------------------------------------------

  honk() {
    try {
      if (!this._gate()) return;
      // Dual-tone Indian horn, two 180ms beeps.
      for (const when of [0, 0.24]) {
        this.tone({ freq: 392, type: 'square', dur: 0.18, vol: 0.13, when });
        this.tone({ freq: 493.88, type: 'square', dur: 0.18, vol: 0.13, when });
      }
    } catch (e) { /* no-op */ }
  }

  punch() {
    try {
      if (!this._gate()) return;
      this.noise({ dur: 0.07, vol: 0.45, filterFreq: 800, type: 'bandpass' });
      this.tone({ freq: 160, freqEnd: 70, type: 'sine', dur: 0.12, vol: 0.5 });
    } catch (e) { /* no-op */ }
  }

  hit() {
    try {
      if (!this._gate()) return;
      this.tone({ freq: 120, freqEnd: 50, type: 'sine', dur: 0.18, vol: 0.55 });
      this.noise({ dur: 0.1, vol: 0.3, filterFreq: 600, type: 'lowpass' });
    } catch (e) { /* no-op */ }
  }

  collect() {
    try {
      if (!this._gate()) return;
      [784, 1046.5, 1318.5].forEach((freq, i) => {
        this.tone({ freq, type: 'sine', dur: 0.14, vol: 0.2, when: i * 0.07 });
      });
    } catch (e) { /* no-op */ }
  }

  missionWin() {
    try {
      if (!this._gate()) return;
      // Major arp.
      [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5].forEach((freq, i) => {
        this.tone({ freq, type: 'triangle', dur: 0.28, vol: 0.2, when: i * 0.09 });
      });
      // Brighter final chord stab.
      for (const freq of [523.25, 659.25, 783.99]) {
        this.tone({ freq, type: 'triangle', dur: 0.4, vol: 0.12, when: 0.56 });
      }
      // Dhol roll: quick low hits + snaps building under the arp tail.
      for (let i = 0; i < 10; i++) {
        const when = 0.3 + i * 0.055;
        this.tone({ freq: 180, freqEnd: 60, type: 'sine', dur: 0.09, vol: 0.16, when });
        this.noise({ dur: 0.04, vol: 0.08, filterFreq: 1500, type: 'bandpass', when });
      }
    } catch (e) { /* no-op */ }
  }

  uiClick() {
    try {
      if (!this._gate()) return;
      this.tone({ freq: 660, type: 'square', dur: 0.05, vol: 0.12 });
    } catch (e) { /* no-op */ }
  }

  fail() {
    try {
      if (!this._gate()) return;
      // Descending wah-trombone: main saw + slight detuned partner.
      this.tone({ freq: 220, freqEnd: 80, type: 'sawtooth', dur: 0.6, vol: 0.16 });
      this.tone({ freq: 224, freqEnd: 82, type: 'sawtooth', dur: 0.6, vol: 0.07 });
    } catch (e) { /* no-op */ }
  }

  // ---- Engine loop ---------------------------------------------------------

  _ensureEngine() {
    if (this._engine) return this._engine;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 55;
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.value = 27.5;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 400;
    filter.Q.value = 0.7;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    osc.connect(filter);
    sub.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc.start();
    sub.start();
    this._engine = { osc, sub, filter, gain };
    return this._engine;
  }

  setEngine(speed01 = 0, on = false) {
    try {
      if (!this.ctx) return;
      this._tryResume();
      const s = Math.max(0, Math.min(1, Number(speed01) || 0));
      this.engineSpeed = s;
      this.engineOn = !!on;
      const eng = this._ensureEngine();
      const t = this.ctx.currentTime;
      const freq = 55 + s * 165;
      eng.osc.frequency.setTargetAtTime(freq, t, 0.08);
      eng.sub.frequency.setTargetAtTime(freq / 2, t, 0.08);
      eng.gain.gain.setTargetAtTime(on ? 0.05 + s * 0.06 : 0, t, 0.1);
    } catch (e) { /* no-op */ }
  }

  // ---- Music: 112 BPM A-minor dhol/tabla groove ----------------------------

  _ensureMusicGain() {
    if (!this._musicGain) {
      this._musicGain = this.ctx.createGain();
      this._musicGain.gain.value = MUSIC_GAIN; // 0.35
      this._musicGain.connect(this.masterGain);
    }
    return this._musicGain;
  }

  _scheduleStep(step, t) {
    const dest = this._musicGain;
    const s = step % 16;
    const bar = Math.floor(step / 16) % 4;

    if (DHOL_STEPS.has(s)) {
      this._toneAt(t, { freq: 180, freqEnd: 55, type: 'sine', dur: 0.16, vol: 0.5, dest });
      this._noiseAt(t, { dur: 0.045, vol: 0.18, filterFreq: 1600, type: 'bandpass', q: 0.8, dest });
    }
    if (TABLA_STEPS.has(s)) {
      this._noiseAt(t, { dur: 0.05, vol: 0.12, filterFreq: 2500, type: 'bandpass', q: 1.1, dest });
    }
    if (s === 0 || s === 8) {
      this._toneAt(t, { freq: BASS_ROOTS[bar], type: 'sine', dur: 0.85, vol: 0.18, dest });
    }
    const mIdx = MELODY[bar][s];
    if (mIdx >= 0) {
      this._toneAt(t, { freq: PENTATONIC[mIdx], type: 'triangle', dur: 0.22, vol: 0.13, dest });
    }
  }

  _scheduleMusic() {
    try {
      if (!this.ctx || !this._musicOn) return;
      const ahead = this.ctx.currentTime + 0.18; // lookahead window
      let guard = 0;
      while (this._nextStepTime < ahead && guard++ < 64) {
        this._scheduleStep(this._nextStep, this._nextStepTime);
        this._nextStepTime += STEP_DUR;
        this._nextStep++;
      }
    } catch (e) { /* no-op */ }
  }

  startMusic() {
    try {
      if (!this.ctx) return;
      this._tryResume();
      if (this._musicOn) return; // idempotent
      this._ensureMusicGain();
      this._musicOn = true;
      if (!this._nextStepTime || this._nextStepTime < this.ctx.currentTime) {
        this._nextStepTime = this.ctx.currentTime + 0.08;
      }
      this._musicTimer = setInterval(() => this._scheduleMusic(), 100);
      this._scheduleMusic();
    } catch (e) { /* no-op */ }
  }

  stopMusic() {
    try {
      if (this._musicTimer) clearInterval(this._musicTimer);
      this._musicTimer = null;
      this._musicOn = false;
      this._nextStep = 0;
      this._nextStepTime = 0;
    } catch (e) { /* no-op */ }
  }

  // ---- Bhaukaal riff ---------------------------------------------------------

  _ensureBhaukaal() {
    if (this._bhaukaalShaper) return;
    const ctx = this.ctx;
    const shaper = ctx.createWaveShaper();
    const n = 256;
    const curve = new Float32Array(n);
    const k = 40;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    const gain = ctx.createGain();
    gain.gain.value = 0.12;
    shaper.connect(gain);
    gain.connect(this.masterGain);
    this._bhaukaalShaper = shaper;
    this._bhaukaalGain = gain;
  }

  _playBhaukaalNote() {
    try {
      if (!this.ctx || !this._bhaukaalShaper) return;
      if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
        this._tryResume();
        return;
      }
      const freq = BHAUKAAL_NOTES[this._bhaukaalStep % BHAUKAAL_NOTES.length];
      this._bhaukaalStep++;
      this._toneAt(this.ctx.currentTime, {
        freq, type: 'sawtooth', dur: 0.16, vol: 0.8, dest: this._bhaukaalShaper,
      });
    } catch (e) { /* no-op */ }
  }

  setBhaukaalMode(on) {
    try {
      if (!on) {
        if (this._bhaukaalTimer) clearInterval(this._bhaukaalTimer);
        this._bhaukaalTimer = null;
        return;
      }
      if (!this.ctx) return;
      this._tryResume();
      if (this._bhaukaalTimer) return; // already riffing
      this._ensureBhaukaal();
      this._playBhaukaalNote();
      this._bhaukaalTimer = setInterval(() => this._playBhaukaalNote(), 150);
    } catch (e) { /* no-op */ }
  }

  // ---- Mute ------------------------------------------------------------------

  toggleMute() {
    try {
      S.muted = !S.muted;
      try {
        if (this.ctx && this.masterGain) {
          this.masterGain.gain.setTargetAtTime(
            S.muted ? 0 : MASTER_GAIN, this.ctx.currentTime, 0.02);
        }
      } catch (e) { /* state still flipped */ }
      emit('mute', S.muted);
      return S.muted;
    } catch (e) {
      return S.muted;
    }
  }
}

export const audio = new GameAudio();
