// Dialogue runner (W6) — CONTRACT.md §8 + task spec.
// DOM contract (index.html): #dialogue-box > #dlg-speaker, #dlg-text, #dlg-choices, #dlg-next.
// Data: dialogues.json maps id -> lines [{speaker,text,en,fx?,choice?:[{label,bhaukaal,reply}]}].
// Flow: play(id,onDone) shows lines with a 30 chars/s typewriter, sets S.mode='dialogue'
// (remembering the previous mode). Advance = Input.pressedDialogueNext OR Input.pressedInteract
// (KeyE — main does not consume interact while in dialogue mode) OR a click on the dialogue
// box/canvas. First press on a typing line completes the line; next press advances.
// Consuming a press CLEARS pressedInteract/pressedDialogueNext/pressedPunch so missions/main
// do not reuse the same edge later in the same frame (main clears all edges at frame end).
// Lines with `choice` render buttons into #dlg-choices (fallback #dlg-next) once fully revealed
// and pause advancing until a button is clicked: +bhaukaal, audio.uiClick, reply line spliced
// in as the next line, then resume. Missing/empty dialogue id -> onDone fires immediately and
// dialogue mode is never entered (missions intro/outro must never soft-lock).
import dialoguesData from '../data/dialogues.json';
import { S, emit, addBhaukaal } from '../core/state.js';
import { Input } from '../core/input.js';

const TYPEWRITER_CHARS_PER_SEC = 30;

const SPEAKER_COLORS = {
  Sheru: '#ffd23f',
  Chintu: '#6ee7ff',
  'Tiger Tandon': '#ff6b6b',
  'Mummy ji': '#ffa8d2',
  Chor: '#c9c9c9',
  Gabbar: '#ffb26e',
  'Pappu Pandit': '#c3a6ff',
};

function speakerColor(name) {
  if (SPEAKER_COLORS[name]) return SPEAKER_COLORS[name];
  let h = 0;
  const s = String(name || '?');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return `hsl(${h}, 85%, 72%)`;
}

export class DialogueRunner {
  /**
   * @param {{audio?: object, onModeChange?: (mode:string, prev:string)=>void}} [ctx]
   *   ctx is held by reference and read lazily (main mutates its shared ctx object).
   *   onModeChange, if supplied, fires whenever S.mode is changed by this runner.
   */
  constructor(ctx = {}) {
    this.ctx = ctx || {};
    const doc = typeof document !== 'undefined' ? document : null;
    this.boxEl = doc?.getElementById('dialogue-box') ?? null;
    this.speakerEl = doc?.getElementById('dlg-speaker') ?? null;
    this.textEl = doc?.getElementById('dlg-text') ?? null;
    this.nextEl = doc?.getElementById('dlg-next') ?? null;
    this.choicesEl = doc?.getElementById('dlg-choices') ?? null;

    this.lines = [];
    this.idx = 0;
    this._onDone = null;
    this._prevMode = null;
    this._playing = false;
    this._currentLine = null;
    this._revealed = 0;
    this._choicePending = false;
    this._choicesRendered = false;

    // Clicking the dialogue box itself advances (canvas clicks arrive via Input edges).
    if (this.boxEl?.addEventListener) {
      this.boxEl.addEventListener('click', () => {
        if (this._playing) this._handleAdvancePress();
      });
    }
  }

  get isPlaying() {
    return this._playing;
  }

  /** Display text for a line in the current language (en falls back to Hinglish text). */
  _lineText(line) {
    if (!line) return '';
    const t = S.lang === 'en' ? (line.en ?? line.text) : (line.text ?? line.en);
    return t ?? '';
  }

  _setMode(mode) {
    if (S.mode === mode) return;
    const prev = S.mode;
    S.mode = mode;
    try { this.ctx?.onModeChange?.(mode, prev); } catch { /* listener optional */ }
  }

  /**
   * Play dialogue `id`; onDone fires exactly once when playback ends (or immediately
   * if the id is missing/empty). Supersedes any dialogue already playing (its onDone
   * is dropped — missions never overlaps dialogues).
   */
  play(id, onDone) {
    const src = dialoguesData?.[id];
    if (!Array.isArray(src) || !src.length) {
      try { onDone?.(); } catch (e) { console.error('dialogue onDone', e); }
      return;
    }
    if (this._playing) this._finish(false); // restore prev mode, drop old onDone

    this.lines = src.slice(); // copy: choice replies are spliced in, never mutate data
    this.idx = 0;
    this._onDone = typeof onDone === 'function' ? onDone : null;
    this._prevMode = S.mode === 'dialogue' ? (this._prevMode || 'playing') : S.mode;
    this._playing = true;

    this.boxEl?.classList?.remove('hidden');
    this._setMode('dialogue');
    this._showLine(0);
  }

  /** End playback now, firing onDone (used by missions retry paths to avoid soft-lock). */
  skip() {
    if (!this._playing) return;
    this._finish(true);
  }

  update(dt) {
    if (!this._playing) return;
    const line = this._currentLine || this.lines[this.idx];
    if (!line) { this._finish(true); return; }

    const full = this._lineText(line);
    if (this._revealed < full.length) {
      this._revealed = Math.min(full.length, this._revealed + TYPEWRITER_CHARS_PER_SEC * Math.max(0, dt || 0));
      this._renderText();
      if (this._revealed >= full.length && line.choice && !this._choicesRendered) {
        this._renderChoices(line);
      }
    }

    if (Input.pressedDialogueNext || Input.pressedInteract) {
      // Swallow the edge: main runs missions/handleInteract later this same frame
      // after a finishing advance restored mode='playing' — the press that ended
      // the dialogue must not immediately re-trigger a talk/vehicle/punch.
      Input.pressedDialogueNext = false;
      Input.pressedInteract = false;
      Input.pressedPunch = false;
      this._handleAdvancePress();
    }
  }

  _renderText() {
    if (!this.textEl || !this._currentLine) return;
    this.textEl.textContent = this._lineText(this._currentLine).slice(0, Math.floor(this._revealed));
  }

  _showLine(idx) {
    const line = this.lines[idx];
    if (!line) { this._finish(true); return; }
    this._currentLine = line;
    this._revealed = 0;
    this._choicePending = false;
    this._choicesRendered = false;

    if (this.speakerEl) {
      const name = line.speaker || '';
      this.speakerEl.textContent = name;
      // Speaker colours live in hud.css, keyed on #dialogue-box[data-speaker='…']
      // (plus a .sp-<first-name> class on the speaker element). Setting an inline
      // colour would override that CSS (e.g. washed-out gold on Sheru's marigold).
      if (this.boxEl?.dataset) {
        this.boxEl.dataset.speaker = name;
        this.speakerEl.className = `sp-${name.toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9-]/g, '')}`;
      } else if (this.speakerEl.style) {
        this.speakerEl.style.color = speakerColor(name); // non-DOM fallback
      }
    }
    this._clearChoices();
    this.nextEl?.classList?.remove('hidden');
    this._renderText();
    // fx hints (dramatic_zoom / sunglasses_on) are surfaced as an event only;
    // camera control belongs to the player rig, so this runner never moves the camera.
    if (line.fx) emit('dialogue-fx', line.fx, line);
  }

  _clearChoices() {
    const el = this.choicesEl || this.nextEl; // fallback container used by _renderChoices
    if (el) { try { el.innerHTML = ''; } catch { /* non-DOM stub */ } }
  }

  _renderChoices(line) {
    this._choicesRendered = true;
    this._choicePending = true;
    const container = this.choicesEl || this.nextEl; // #dlg-choices in index.html; §8 fallback #dlg-next
    if (this.choicesEl && this.nextEl && this.choicesEl !== this.nextEl) {
      this.nextEl.classList?.add('hidden');
    }
    if (!container || typeof document === 'undefined') return;
    try { container.innerHTML = ''; } catch { /* ignore */ }
    for (const choice of line.choice || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dlg-choice-btn';
      btn.textContent = choice?.label || '…';
      btn.addEventListener('click', (e) => {
        e?.stopPropagation?.(); // box-click advance must not also fire for this click
        this._pickChoice(choice, line);
      });
      container.appendChild(btn);
    }
  }

  _pickChoice(choice, line) {
    if (!this._playing || this._currentLine !== line || !choice) return;
    addBhaukaal(choice.bhaukaal || 0);
    try { this.ctx?.audio?.uiClick?.(); } catch { /* audio optional */ }
    if (choice.reply) this.lines.splice(this.idx + 1, 0, choice.reply);
    this._choicePending = false;
    this._advanceLine();
  }

  /** One advance press: complete the typing line first, otherwise move on. */
  _handleAdvancePress() {
    if (!this._playing || this._choicePending) return false;
    const line = this._currentLine || this.lines[this.idx];
    if (!line) { this._finish(true); return true; }
    const full = this._lineText(line);
    if (this._revealed < full.length) {
      this._revealed = full.length;
      this._renderText();
      if (line.choice && !this._choicesRendered) this._renderChoices(line);
    } else {
      this._advanceLine();
    }
    return true;
  }

  _advanceLine() {
    this.idx++;
    if (this.idx >= this.lines.length) this._finish(true);
    else this._showLine(this.idx);
  }

  _finish(callOnDone) {
    const cb = this._onDone;
    const shouldCall = callOnDone && typeof cb === 'function';
    this._playing = false;
    this.lines = [];
    this.idx = 0;
    this._currentLine = null;
    this._onDone = null;
    this._choicePending = false;
    this._choicesRendered = false;
    this._revealed = 0;

    this.boxEl?.classList?.add('hidden');
    this._clearChoices();
    this.nextEl?.classList?.remove('hidden');

    const prev = this._prevMode;
    this._prevMode = null;
    this._setMode(prev || 'playing'); // mode restored BEFORE onDone (missions may chain a dialogue)

    if (shouldCall) {
      try { cb(); } catch (e) { console.error('dialogue onDone', e); }
    }
  }
}
