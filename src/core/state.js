// Shared game state + tiny event bus. All modules import S/on/emit.
export const S = {
  money: 20,
  bhaukaal: 0,          // 0..100
  bhaukaalMode: false,
  hp: 100,
  samosas: 0,           // golden laddoo collectables (called samosas in HUD jokes? no — laddoo)
  missionIdx: 0,
  flags: {},
  mode: 'menu',         // menu | playing | driving | dialogue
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
export function healPlayer(n) { S.hp = Math.min(100, S.hp + n); emit('player-hp', S.hp); }
