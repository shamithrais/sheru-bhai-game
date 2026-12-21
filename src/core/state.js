// Shared game state + tiny event bus. All modules import S/on/emit.

// Player level from lifetime bhaukaal earned (xp). Level perks read S.level:
// +10 max HP per level, +2% walk/sprint speed, Gabbar cooldown -5%/level
// (floor 3s), +5% mission money per level. Level 10 at 3200 xp.
export const LEVEL_XP = [0, 100, 250, 450, 700, 1000, 1400, 1900, 2500, 3200];
export function levelForXp(xp) {
  let lv = 1;
  for (let i = 1; i < LEVEL_XP.length; i++) if (xp >= LEVEL_XP[i]) lv = i + 1;
  return Math.min(lv, LEVEL_XP.length);
}
export const SAMOSA_TOTAL = 15; // golden samosa hunt (missions.js spawns them)

export const S = {
  money: 20,
  bhaukaal: 0,          // 0..100
  bhaukaalMode: false,
  hp: 100,
  hpCap: 100,           // 100 + 10*(level-1)
  xp: 0,                // lifetime bhaukaal earned (drives level)
  level: 1,
  samosas: 0,           // golden samosa hunt pickups (see missions.js)
  missionIdx: 0,
  flags: {},
  mode: 'menu',         // menu | playing | driving | dialogue
  paused: false,        // pause overlay open (main loop freezes the world)
  lang: 'hinglish',     // or 'en'
  quality: 'medium',
  muted: false,
};
const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt)?.delete(fn);
}
export function emit(evt, ...args) {
  listeners.get(evt)?.forEach((fn) => { try { fn(...args); } catch (e) { console.error('listener', evt, e); } });
}
export function addBhaukaal(n) {
  const before = S.bhaukaal;
  S.bhaukaal = Math.max(0, Math.min(100, S.bhaukaal + n));
  if (n > 0) {
    S.xp += n;
    S.flags.xp = S.xp;
    const lv = levelForXp(S.xp);
    if (lv > S.level) {
      S.level = lv;
      S.hpCap = 100 + 10 * (lv - 1);
      emit('level-up', lv);
    }
  }
  emit('bhaukaal', S.bhaukaal);
  if (before < 100 && S.bhaukaal >= 100 && !S.bhaukaalMode) emit('bhaukaal-full');
}
export function addMoney(n) { S.money = Math.max(0, S.money + n); emit('money', S.money); }
export function hurtPlayer(n) {
  if (S.mode === 'menu') return;
  S.hp = Math.max(0, S.hp - n);
  emit('player-hurt', S.hp);
  if (S.hp <= 0) emit('player-dead');
}
export function healPlayer(n) { S.hp = Math.min(S.hpCap || 100, S.hp + n); emit('player-hp', S.hp); }
