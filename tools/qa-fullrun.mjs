// qa-fullrun: full M1 -> M6 scripted playthrough on the real built page (real Chrome headless).
// Verifies: menu fresh state, intro/outro dialogues, objective flow, real-key talk (E) / punch (F) /
// honk (H) / vehicle enter (E), checkpoint + reload -> Continue (mid-mission resume), mission-complete
// card buttons, chapter-end, Free Roam job, phone replay (M1), chapter-replay (M6 start), pause->quit,
// Continue at chapter-complete -> chapter-end, New Game reset + reload, and save persistence.
// Usage: node tools/qa-fullrun.mjs [baseUrl]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || process.env.QA_BASE || 'http://localhost:4173';
const SHOTS = path.resolve('qa-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = { base: BASE, startedAt: new Date().toISOString(), phases: {}, shots: [] };
const passed = [];
const pageErrors = [];
const consoleErrors = [];

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  protocolTimeout: 600000,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 300)));
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  const t = m.text();
  if (/favicon|AudioContext|autoplay|GPU stall|WebGL: INVALID/i.test(t)) return;
  consoleErrors.push(t.slice(0, 300));
});

const ev = (fn, ...a) => page.evaluate(fn, ...a);
const T0 = Date.now();
const ts = () => ((Date.now() - T0) / 1000).toFixed(1) + 's';

function ok(cond, msg) {
  if (!cond) throw new Error('CHECK FAILED: ' + msg);
  passed.push(msg);
}
function eq(actual, expected, msg) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`CHECK FAILED: ${msg} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
  }
  passed.push(msg);
}
async function waitFor(fn, { timeout = 8000, interval = 100, label = 'condition', arg } = {}) {
  const start = Date.now();
  for (;;) {
    let v;
    try { v = await page.evaluate(fn, arg); } catch { v = undefined; }
    if (v) return v;
    if (Date.now() - start > timeout) {
      const s = await snap().catch(() => null);
      throw new Error(`TIMEOUT waiting for ${label} | state=${JSON.stringify(s)}`);
    }
    await sleep(interval);
  }
}
async function snap() {
  return ev(() => {
    const g = window.__game || {};
    const S = window.__S || {};
    const m = g.missions || {};
    const el = (id) => document.getElementById(id);
    const vis = (id) => { const e = el(id); return !!e && !e.classList.contains('hidden'); };
    const pp = g.player?.group?.position;
    return {
      t: Math.round(performance.now() / 1000),
      mode: S.mode, paused: !!S.paused, money: S.money, bhaukaal: S.bhaukaal, samosas: S.samosas,
      hp: S.hp, missionIdx: S.missionIdx, ch: !!S.flags?.chapterComplete,
      cp: S.flags?.checkpoint || null, stars: S.flags?.stars || null,
      idx: m.idx, objIdx: m.objIdx, objType: m.objective?.type || null, objPoi: m.objective?.poi || null,
      repro: !!m._replay, failed: !!m._failed, job: m.job ? m.job.type : null,
      dlg: !!g.dialogue?.isPlaying, driving: g.vehicles?.driving ? (g.vehicles.driving.kind || 'veh') : null,
      card: vis('complete-card'), chapterEnd: vis('chapter-end'), fail: vis('fail-screen'),
      phone: vis('phone-panel'), pause: vis('pause-overlay'),
      objTitle: el('objective-title')?.textContent || '', objText: el('objective-text')?.textContent || '',
      timer: vis('timer-display') ? el('timer-display')?.textContent : null,
      px: pp ? +pp.x.toFixed(2) : null, pz: pp ? +pp.z.toFixed(2) : null,
    };
  });
}
async function phase(name, fn) {
  const t = Date.now();
  process.stdout.write(`[${ts()}] ▶ ${name} ... `);
  try {
    const extra = await fn();
    const s = await snap().catch(() => null);
    console.log(`ok (${((Date.now() - t) / 1000).toFixed(1)}s) | mode=${s?.mode} idx=${s?.idx} obj=${s?.objIdx}:${s?.objType}`);
    results.phases[name] = { ms: Date.now() - t, state: s, ...(extra ? { extra } : {}) };
  } catch (e) {
    console.log('FAILED');
    const s = await snap().catch(() => null);
    results.phases[name] = { ms: Date.now() - t, state: s, error: String(e.message || e) };
    throw e;
  }
}

async function bootWait() {
  await page.waitForFunction(() => window.__gameReady === true, { timeout: 420000, polling: 1000 });
  await sleep(500);
}
async function tp(x, z, rot) {
  await ev((x, z, rot) => {
    const g = window.__game;
    if (window.__S.mode === 'driving' || g.vehicles?.driving) { try { g.vehicles.exit(); } catch { /* */ } g.player.setDriving?.(false); g.player.setFollow?.(null); }
    g.player.respawn(x, z, rot);
    g.player.group.position.set(x, 0, z);
  }, x, z, rot === undefined ? Math.PI : rot);
  await sleep(320);
}
async function blur() { await ev(() => { try { document.activeElement?.blur?.(); } catch { /* */ } }); }
async function pressKey(code, after = 350) { await blur(); await page.keyboard.press(code); await sleep(after); }
async function clickSel(sel) { await ev((s) => { const e = document.querySelector(s); if (!e) throw new Error('missing ' + s); e.click(); }, sel); await sleep(350); }
async function readLS() { return ev(() => JSON.parse(localStorage.getItem('sheru-bhai-v1') || 'null')); }
async function shot(name) {
  await sleep(250);
  const p = path.join(SHOTS, name);
  await page.screenshot({ path: p });
  results.shots.push(name);
}
async function cardInfo() {
  return ev(() => {
    const el = (id) => document.getElementById(id);
    const vis = (id) => { const e = el(id); return !!e && !e.classList.contains('hidden'); };
    return {
      visible: vis('complete-card'), title: el('complete-title')?.textContent || '',
      next: el('complete-next-title')?.textContent || '', nextHidden: !vis('complete-next-title'),
      nextBtn: el('btn-next-mission')?.textContent || '', replayHidden: !vis('btn-complete-replay'),
      stars: el('complete-stars')?.textContent || '', rewards: el('complete-rewards')?.textContent || '',
    };
  });
}
/** Skip whatever intro dialogue is playing and wait for the first objective. */
async function skipIntro() {
  await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'intro dialogue playing' });
  await ev(() => window.__game.dialogue.skip());
  await waitFor(() => { const g = window.__game; return !g.dialogue.isPlaying && !!g.missions.objective; }, { label: 'objective after intro' });
  await sleep(180);
}
/** Walk onto a POI by teleport (the game's update polls distance, same as walking there). */
async function goPoi(x, z, waitObjIdx, timeout = 5000) {
  await tp(x, z);
  if (waitObjIdx !== undefined) {
    await waitFor((n) => window.__game.missions.objIdx === n, { timeout, label: `objIdx -> ${waitObjIdx} (at ${x},${z})`, arg: waitObjIdx });
    await sleep(150);
  }
}
/** Real E press near talk POI; skips the talk dialogue. Outro (if mission ends) is left playing. */
async function talkAt(x, z) {
  await tp(x, z);
  await waitFor(() => window.__game.missions.nearTalkPoi() === true, { label: `nearTalkPoi at ${x},${z}` });
  await blur();
  await page.keyboard.press('KeyE');
  await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'talk dialogue started' });
  await sleep(130);
  await ev(() => window.__game.dialogue.skip());
  await sleep(300);
}
/** For talk objectives that finish the mission: skip outro dialogue -> wait complete card. */
async function outroToCard() {
  await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'outro dialogue playing' });
  await sleep(150);
  await ev(() => window.__game.dialogue.skip());
  await waitFor(() => !document.getElementById('complete-card').classList.contains('hidden'), { label: 'complete card visible' });
  await sleep(200);
}
/** Press F to punch the nearest live target (goon or boss) standing 1.15 m in front of the player. */
async function punchUntilGone(kind, label) {
  const liveSum = () => ev((kind) => {
    if (kind === 'boss') { const b = window.__game.crowd.boss; return (b && b.alive && b.hp > 0) ? b.hp : 0; }
    return window.__game.crowd.goons.filter((x) => x.group?.visible && x.alive && x.hp > 0).reduce((a, x) => a + x.hp, 0);
  }, kind);
  const initialTotal = await liveSum();
  if (initialTotal <= 0) return { attempts: 0, totalDmg: 0, initialTotal };
  let prevTotal = initialTotal;
  let attempts = 0;
  for (let i = 0; i < 90; i++) {
    const t = await ev((kind) => {
      const g = window.__game;
      if (window.__S.mode !== 'playing') return { bad: 'mode ' + window.__S.mode };
      window.__S.hp = 100; // keep Sheru on his feet during the scripted brawl
      let target = null;
      if (kind === 'boss') {
        const b = g.crowd.boss;
        if (b && b.alive && b.hp > 0) target = b;
      } else {
        target = g.crowd.goons.find((x) => x.group?.visible && x.alive && x.hp > 0) || null;
      }
      if (!target) return null;
      const p = target.pos;
      const pp = g.player.group.position;
      let vx = p.x - pp.x, vz = p.z - pp.z;
      let len = Math.hypot(vx, vz);
      if (len < 0.05) { const ry0 = target.group?.rotation?.y ?? 0; vx = Math.sin(ry0) || 1; vz = Math.cos(ry0); len = Math.hypot(vx, vz) || 1; }
      const ux = vx / len, uz = vz / len;
      const px = p.x - ux * 1.15, pz = p.z - uz * 1.15;
      const ry = Math.atan2(p.x - px, p.z - pz) - Math.PI / 2; // face the target (FACE_OFFSET = -PI/2)
      g.player.respawn(px, pz, ry);
      return { hp: target.hp };
    }, kind);
    if (!t) break;
    if (t.bad) { await sleep(150); continue; }
    await sleep(70);
    await page.keyboard.press('KeyF');
    attempts++;
    await sleep(400);
    const totalNow = await liveSum();
    prevTotal = totalNow;
    if (totalNow <= 0) return { attempts, totalDmg: initialTotal, initialTotal };
  }
  throw new Error(`punch loop did not finish ${label} (attempts=${attempts}, remainingHp=${prevTotal})`);
}

// =====================================================================================
try {
  // ---------- Boot to main menu ----------
  await page.goto(`${BASE}/?quality=low`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await bootWait();
  await phase('menu-fresh', async () => {
    const m = await ev(() => {
      const el = (id) => document.getElementById(id);
      const vis = (id) => { const e = el(id); return !!e && !e.classList.contains('hidden'); };
      const S = window.__S;
      return {
        mode: S.mode, overlay: vis('menu-overlay'), hud: vis('hud'), play: vis('btn-play'), cont: vis('btn-continue'), nw: vis('btn-newgame'),
        playDisabled: el('btn-play')?.disabled, playText: el('btn-play')?.textContent || '', saveInfo: el('menu-save-info')?.textContent || '',
      };
    });
    eq(m.mode, 'menu', 'boot lands on menu');
    ok(m.overlay && !m.hud, 'menu overlay visible, HUD hidden');
    ok(m.play && !m.playDisabled && !m.cont && !m.nw, 'fresh profile: only "Scene Banega" button, Continue/New Game hidden');
    ok(/Scene Banega/.test(m.playText), 'fresh play button text');
    return m;
  });

  // ---------- M1: start via real button click ----------
  await phase('m1-start', async () => {
    await clickSel('#btn-play');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M1 intro dialogue' });
    const s = await snap();
    eq(s.mode, 'dialogue', 'intro enters dialogue mode');
    ok(await ev(() => document.getElementById('menu-overlay').classList.contains('hidden')), 'menu overlay hidden after Play');
    ok(await ev(() => !document.getElementById('hud').classList.contains('hidden')), 'HUD shown after Play');
    await skipIntro();
    const s2 = await snap();
    eq(s2.idx, 0, 'M1 index 0');
    eq(s2.objType, 'goto', 'M1 objective 1 is goto');
    eq(s2.objPoi, 'tapri', 'M1 objective 1 POI tapri');
    ok(/Mission 1\/6/.test(s2.objTitle), `objective title shows Mission 1/6 (${s2.objTitle})`);
    ok(/Tapri/.test(s2.objText), 'objective text mentions Tapri');
    eq(s2.cp, { active: true, missionIdx: 0, objIdx: 0 }, 'checkpoint active M1 step 1');
    await sleep(350);
    const sv = await readLS();
    ok(sv && sv.v === 2 && sv.missionIdx === 0 && sv.flags?.checkpoint?.active === true && sv.flags.checkpoint.missionIdx === 0, 'save persisted with active checkpoint');
    return { s2 };
  });

  await phase('m1-play', async () => {
    // 1 goto tapri -> 2 talk chintu
    await goPoi(-6, 24, 1);
    ok((await snap()).objType === 'talk', 'tapri goto advances to talk');
    await tp(-4, 23.4);
    await waitFor(() => window.__game.missions.nearTalkPoi() === true, { label: 'near chintu' });
    const lbl = await ev(() => window.__game.missions.interactLabel());
    ok(/Chintu/.test(lbl || ''), `interact label mentions Chintu (${lbl})`);
    await blur(); await page.keyboard.press('KeyE');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'chintu talk dialogue' });
    await sleep(120);
    await ev(() => window.__game.dialogue.skip());
    await waitFor(() => window.__game.missions.objIdx === 2 && !window.__game.dialogue.isPlaying, { label: 'objIdx 2 after chintu' });
    eq((await snap()).objPoi, 'clue_salon', 'after Chintu -> clue_salon');
    await sleep(320);
    ok((await readLS()).flags.checkpoint.objIdx === 2, 'checkpoint objIdx 2 saved');

    // 3,4,5 clue gotos
    await goPoi(18, -11.3, 3);
    await goPoi(30, -6, 4);
    await goPoi(8, -24, 5);
    let s = await snap();
    eq(s.objType, 'chase', 'clue_police advances to chase');
    // thief loop active
    const th0 = await ev(() => { const t = window.__game.vehicles.thiefAuto; return { active: t.active, caught: !!t.caught, speed: t.loopSpeed, x: t.pos.x, z: t.pos.z }; });
    ok(th0.active !== false && !th0.caught, 'thief auto looping at chase start');
    await sleep(360);
    ok((await readLS()).flags.checkpoint.objIdx === 5, 'checkpoint objIdx 5 saved');
    // catch the thief: step next to the auto
    await ev(() => {
      const g = window.__game; const t = g.vehicles.thiefAuto; const p = t.pos;
      g.player.respawn(p.x + 1.4, p.z + 1.0, 0); g.player.group.position.set(p.x + 1.4, 0, p.z + 1.0);
    });
    await waitFor(() => window.__game.missions.objIdx === 6, { timeout: 5000, label: 'chase catch -> goto tapri' });
    const th1 = await ev(() => { const t = window.__game.vehicles.thiefAuto; return { caught: !!t.caught, frozen: !!window.__game.missions._chaseFrozen, dist: Math.hypot(t.pos.x - window.__game.player.group.position.x, t.pos.z - window.__game.player.group.position.z) }; });
    ok(th1.frozen === true, 'thief frozen after catch');
    ok(th1.dist < 6, `thief held next to the catch spot (dist ${th1.dist.toFixed(2)})`);
    // 7 goto tapri -> 8 talk chintu
    await goPoi(-6, 24, 7);
    const s7 = await snap();
    eq(s7.objType, 'talk', 'back to tapri -> final talk');
    eq(s7.objPoi, 'chintu', 'final talk POI chintu');
    return { th0, th1, s7 };
  });

  await phase('m1-complete', async () => {
    const moneyBefore = (await snap()).money;
    await talkAt(-4, 23.4); // skip the talk dialogue -> completeMission -> outro dialogue starts
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M1 outro dialogue' });
    let s = await snap();
    eq(s.mode, 'dialogue', 'outro plays in dialogue mode');
    ok(s.card === false, 'no card yet while outro plays');
    eq(s.missionIdx, 1, 'progress banked to missionIdx 1 at win');
    eq(s.cp, { active: false, missionIdx: 1, objIdx: 0 }, 'checkpoint cleared + banked at M1 win');
    ok(s.money === moneyBefore + 200, `M1 reward +₹200 (${moneyBefore} -> ${s.money})`);
    const th = await ev(() => { const t = window.__game.vehicles.thiefAuto; return { caught: !!t.caught, active: t.active }; });
    ok(!th.caught && th.active !== false, 'thief auto released after mission');
    await outroToCard();
    s = await snap();
    eq(s.mode, 'complete', 'card freezes world in complete mode');
    const c = await cardInfo();
    ok(c.visible, 'complete card visible');
    eq(c.title, 'Mission Complete!', 'complete card title');
    ok(/Agla: Mission 2\/6/.test(c.next) && /Chai Delivery/.test(c.next), `next-mission teaser (${c.next})`);
    ok(/Agla Mission/.test(c.nextBtn), `next button text (${c.nextBtn})`);
    ok(!c.replayHidden, 'replay button visible on story completion');
    ok(/★{1,3}/.test(c.stars), 'stars rendered');
    await sleep(380);
    const sv = await readLS();
    ok(sv.missionIdx === 1 && sv.flags.checkpoint.active === false && sv.flags.checkpoint.missionIdx === 1, 'save persisted after M1 card');
    return { card: c, money: s.money };
  });

  // ---------- M2 ----------
  await phase('m2-chai-delivery', async () => {
    await clickSel('#btn-next-mission');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M2 intro dialogue' });
    let s = await snap();
    ok(s.idx === 1 && s.mode === 'dialogue', 'Next starts M2 intro');
    ok(await ev(() => document.getElementById('complete-card').classList.contains('hidden')), 'complete card hidden during M2 intro');
    await skipIntro();
    s = await snap();
    eq(s.objType, 'deliver', 'M2 objective deliver');
    ok(s.objIdx === 0 && s.timer !== null, 'delivery timer visible');
    eq(s.cp, { active: true, missionIdx: 1, objIdx: 0 }, 'checkpoint M2 deliver');
    const pois = [[24, -14.4], [14, -2], [30, -6]];
    for (let i = 0; i < pois.length; i++) {
      await tp(pois[i][0], pois[i][1]);
      if (i < pois.length - 1) {
        await waitFor((n) => window.__game.missions.deliverIdx >= n || !window.__game.missions.objective, { timeout: 8000, label: `delivery ${i + 1}/3`, arg: i + 1 });
      } else {
        await waitFor(() => window.__game.missions.deliverIdx >= 3 || !!window.__game.dialogue.isPlaying || !window.__game.missions.objective, { timeout: 8000, label: 'delivery 3/3' });
      }
      const di = await ev(() => window.__game.missions.deliverIdx);
      ok(di >= i + 1 || !(await ev(() => !!window.__game.missions.objective)), `delivery ${i + 1}/3 registered (deliverIdx=${di})`);
    }
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M2 outro dialogue' });
    ok((await snap()).card === false, 'no card before M2 outro finishes');
    await outroToCard();
    const c = await cardInfo();
    eq(c.title, 'Mission Complete!', 'M2 card title');
    ok(/Agla: Mission 3\/6/.test(c.next) && /Cow Jam/.test(c.next), `M2 next teaser (${c.next})`);
    return { card: c };
  });

  // ---------- M3: cows (real H honk) + laddoos, then RELOAD -> Continue mid-mission ----------
  await phase('m3-start-cows', async () => {
    await clickSel('#btn-next-mission');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M3 intro dialogue' });
    await skipIntro();
    let s = await snap();
    ok(s.idx === 2 && s.objType === 'clearCows', 'M3 starts with clearCows');
    const cows = await ev(() => window.__game.crowd.cows.map((c, i) => ({ i, x: c.pos.x, z: c.pos.z, cleared: !!c.cleared })));
    results.cowsTotal = cows.length;
    ok(cows.length >= 3, `cow herd present (${cows.length})`);
    let cleared = 0;
    for (const c of cows) {
      if (cleared >= 3) break;
      await tp(c.x + 1.15, c.z + 0.15);
      await sleep(150);
      await pressKey('KeyH', 150);
      try {
        await waitFor((i) => !!window.__game.crowd.cows[i].cleared, { timeout: 1800, label: `cow ${c.i} cleared` , arg: c.i });
      } catch { /* try next cow */ }
      const isC = await ev((i) => !!window.__game.crowd.cows[i].cleared, c.i);
      if (isC) cleared++;
    }
    ok(cleared >= 3, `honk cleared 3 cows (${cleared})`);
    await waitFor(() => { const m = window.__game.missions; return m.objIdx === 1 && m.objective?.type === 'collect'; }, { label: 'collect objective after cows' });
    s = await snap();
    eq(s.cp, { active: true, missionIdx: 2, objIdx: 1 }, 'checkpoint moved to M3 step 2 (collect)');
    await sleep(420);
    const sv = await readLS();
    ok(sv.missionIdx === 2 && sv.flags.checkpoint.active === true && sv.flags.checkpoint.missionIdx === 2 && sv.flags.checkpoint.objIdx === 1, 'save persisted mid-M3 (step 2)');
    return { cleared, save: sv.flags.checkpoint };
  });

  await phase('reload-continue', async () => {
    const moneyBefore = (await snap()).money;
    const samosasBefore = (await snap()).samosas;
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
    await bootWait();
    const m = await ev(() => {
      const el = (id) => document.getElementById(id);
      const vis = (id) => { const e = el(id); return !!e && !e.classList.contains('hidden'); };
      return {
        mode: window.__S.mode, play: vis('btn-play'), cont: vis('btn-continue'), nw: vis('btn-newgame'),
        contText: el('btn-continue')?.textContent || '', info: el('menu-save-info')?.textContent || '', nwText: el('btn-newgame')?.textContent || '',
        savedMoney: window.__S.money, savedSamosas: window.__S.samosas, missionIdx: window.__S.missionIdx,
      };
    });
    eq(m.mode, 'menu', 'reload lands on menu');
    ok(!m.play && m.cont && m.nw, 'with save: Continue + New Game shown, Play hidden');
    ok(/Continue — Mission 3\/6 — Cow Jam Chowk · step 2/.test(m.contText), `continue label shows checkpoint (${m.contText})`);
    ok(/Saved: Mission 3\/6/.test(m.info), `menu save info line (${m.info})`);
    ok(m.savedMoney === moneyBefore && m.savedSamosas === samosasBefore && m.missionIdx === 2, 'money/samosas/missionIdx restored from save');
    await clickSel('#btn-continue');
    await waitFor(() => window.__game.missions.objective?.type === 'collect', { label: 'resumed collect objective' });
    await sleep(250);
    const s = await snap();
    eq(s.mode, 'playing', 'Continue resumes straight into gameplay (no intro)');
    ok(s.idx === 2 && s.objIdx === 1 && s.objType === 'collect', 'resumed M3 at step 2 (collect)');
    ok(!s.dlg, 'no dialogue on resume');
    ok(Math.hypot(s.px - (-2), s.pz - 28) < 1.5, `player respawned at M3 spawn (${s.px},${s.pz})`);
    ok(s.money === moneyBefore, 'money preserved after Continue');
    return { m, s };
  });

  await phase('m3-collect-laddoos', async () => {
    await waitFor(() => { const ls = window.__game.missions.laddoos || []; return ls.length === 5 && ls.every((l) => !!l.group); }, { timeout: 20000, label: 'laddoos spawned+loaded' });
    const spots = [[6, -6], [-14, 6], [20, 18], [-9, 34], [8, -30]];
    for (let i = 0; i < spots.length; i++) {
      await tp(spots[i][0], spots[i][1]);
      if (i < spots.length - 1) {
        await waitFor((n) => window.__game.missions._laddoCount >= n || window.__game.dialogue.isPlaying, { timeout: 3000, label: `laddoo ${i + 1}/5`, arg: i + 1 });
      }
    }
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M3 outro dialogue' });
    await outroToCard();
    const c = await cardInfo();
    eq(c.title, 'Mission Complete!', 'M3 card title');
    ok(/Agla: Mission 4\/6/.test(c.next) && /Fatafat/.test(c.next), `M3 next teaser (${c.next})`);
    const s = await snap();
    ok(s.samosas >= 5, 'laddoos counted as samosas');
    return { card: c, samosas: s.samosas };
  });

  // ---------- M4: goto warehouse, RELOAD mid-fight, resume, fight + boss ----------
  await phase('m4-start-reload', async () => {
    await clickSel('#btn-next-mission');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M4 intro dialogue' });
    await skipIntro();
    let s = await snap();
    ok(s.idx === 3 && s.objType === 'goto' && s.objPoi === 'warehouse', 'M4 starts: goto warehouse');
    await goPoi(42, 33, 1);
    await waitFor(() => { const g = window.__game; return g.missions._fightSpawned === true && g.crowd.goons.filter((x) => x.group?.visible && x.alive).length === 3; }, { label: 'M4 fight goons spawned' });
    ok((await ev(() => window.__game.crowd.goons[3].group?.visible === false)), '4th goon stays hidden for 3-goon fight');
    const gp = await ev(() => window.__game.crowd.goons.map((x) => ({ x: +x.pos.x.toFixed(1), z: +x.pos.z.toFixed(1), vis: !!x.group?.visible, hp: x.hp })));
    ok(gp.filter((x) => x.vis).every((x) => Math.hypot(x.x - 42, x.z - 33) < 9), `goons spawned around warehouse (${JSON.stringify(gp.filter((x) => x.vis))})`);
    await shot('v2-ind.png');
    const weapons = await ev(() => window.__game.crowd.goons.filter((x) => x.group?.visible).map((x) => x.name));
    s = await snap();
    eq(s.cp, { active: true, missionIdx: 3, objIdx: 1 }, 'checkpoint M4 step 2 (fight)');
    await sleep(430);
    const sv = await readLS();
    ok(sv.missionIdx === 3 && sv.flags.checkpoint.active === true && sv.flags.checkpoint.objIdx === 1, 'save persisted mid-M4 fight');
    // --- reload mid-mission ---
    const moneyBefore = s.money;
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
    await bootWait();
    const contText = await ev(() => document.getElementById('btn-continue')?.textContent || '');
    ok(/Continue — Mission 4\/6 — Fatafat Takraav · step 2/.test(contText), `mid-fight reload offers Continue at step 2 (${contText})`);
    await clickSel('#btn-continue');
    await waitFor(() => window.__game.missions.objective?.type === 'fight', { label: 'resumed fight objective' });
    await sleep(300);
    const s2 = await snap();
    eq(s2.mode, 'playing', 'resumed into playing');
    ok(s2.idx === 3 && s2.objIdx === 1 && s2.objType === 'fight', 'resumed M4 at fight step without intro');
    ok(Math.hypot(s2.px - 34, s2.pz - 22) < 1.5, `player at M4 respawn (${s2.px},${s2.pz})`);
    ok(s2.money === moneyBefore, 'money preserved across mid-mission Continue');
    const hidden = await ev(() => window.__game.crowd.goons.every((x) => !x.group?.visible));
    ok(hidden, 'goons hidden until warehouse is approached again');
    return { goons: gp, weapons, contText };
  });

  await phase('m4-fight', async () => {
    await tp(42, 33);
    await waitFor(() => { const g = window.__game; return g.missions._fightSpawned === true && g.crowd.goons.filter((x) => x.group?.visible && x.alive).length === 3; }, { label: 'goons respawned after Continue' });
    const sum0 = await ev(() => window.__game.crowd.goons.filter((x) => x.group?.visible).reduce((a, x) => a + x.hp, 0));
    eq(sum0, 90, 'goons total HP 90');
    // one real F punch first to prove hit registration before the loop
    await ev(() => {
      const g = window.__game; const t = g.crowd.goons.find((x) => x.group?.visible && x.alive);
      const p = t.pos; const px = p.x - 1.15, pz = p.z; const ry = Math.atan2(p.x - px, p.z - pz) - Math.PI / 2;
      g.player.respawn(px, pz, ry);
    });
    await sleep(80);
    await blur(); await page.keyboard.press('KeyF');
    await sleep(420);
    const sum1 = await ev(() => window.__game.crowd.goons.filter((x) => x.group?.visible && x.alive).reduce((a, x) => a + x.hp, 0));
    ok(sum1 < 90, `real F punch damaged a goon (hp sum 90 -> ${sum1})`);
    const r = await punchUntilGone('goons', 'M4 goons');
    ok(r.totalDmg >= sum1 && r.totalDmg > 0, `M4 goons defeated by punches (remaining ${sum1} -> 0, hits=${r.attempts})`);
    await waitFor(() => window.__game.missions.objIdx === 2, { label: 'M4 fight -> talk boss_arena' });
    let s = await snap();
    ok(s.objType === 'talk' && s.objPoi === 'boss_arena', 'fight advances to talk boss_arena');
    // talk Tiger
    await talkAt(45, 37.8);
    await waitFor(() => window.__game.missions.objIdx === 3 && window.__game.missions.objective?.type === 'boss', { label: 'M4 boss objective' });
    const boss1 = await ev(() => { const b = window.__game.crowd.boss; return { hp: b.hp, maxHp: b.maxHp, alive: b.alive, active: b.active, name: b.name }; });
    ok(boss1.hp === 150, `boss spawned with 150 HP (${boss1.name})`);
    await waitFor(() => { const b = window.__game.crowd.boss; return b.active === true && b.alive === true; }, { timeout: 4000, label: 'boss activates near arena' });
    return { sum0, sum1, punch: r, boss: boss1 };
  });

  await phase('m4-boss', async () => {
    const bossHp0 = await ev(() => window.__game.crowd.boss.hp);
    const r = await punchUntilGone('boss', 'Tiger Tandon');
    const b = await ev(() => { const b = window.__game.crowd.boss; return { hp: b.hp, alive: b.alive, active: b.active }; });
    ok(b.hp <= 0 && b.alive === false, `boss defeated by real punches (hp ${bossHp0} -> ${b.hp}, hits=${r.attempts})`);
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M4 outro dialogue' });
    await outroToCard();
    const c = await cardInfo();
    eq(c.title, 'Mission Complete!', 'M4 card title');
    ok(/Agla: Mission 5\/6/.test(c.next) && /Basanti Express/.test(c.next), `M4 next teaser (${c.next})`);
    const s = await snap();
    ok(s.missionIdx === 4 && s.cp?.active === false, 'M4 banked (missionIdx 4)');
    return { card: c, punch: r, boss: b };
  });

  // ---------- M5: race (fail/respawn, on-foot gate guard, mount Basanti with E, 8 gates) ----------
  await phase('m5-start-fail', async () => {
    await clickSel('#btn-next-mission');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M5 intro dialogue' });
    await skipIntro();
    let s = await snap();
    ok(s.idx === 4 && s.objType === 'race' && s.objIdx === 0, 'M5 race objective started');
    ok(s.timer !== null && /120/.test(s.timer), `race timer shows 120 (${s.timer})`);
    eq(s.cp, { active: true, missionIdx: 4, objIdx: 0 }, 'checkpoint M5 race');
    const t0 = await ev(() => Math.round(window.__game.missions._raceTimer));
    ok(t0 <= 120 && t0 >= 115, `race timer counting (${t0})`);
    // fail the objective (shortcut for a 120 s timeout): fail screen + frozen world
    await ev(() => window.__game.missions.fail('time'));
    await sleep(450);
    s = await snap();
    eq(s.mode, 'failed', 'mission-failed freezes world in failed mode');
    ok(s.fail === true, 'fail screen visible');
    const failSub = await ev(() => document.getElementById('fail-sub')?.textContent || '');
    ok(/Time khatam/.test(failSub), `fail screen text explains timeout (${failSub})`);
    const frz = await ev(() => ({ t: window.__game.missions._raceTimer }));
    await sleep(400);
    const frz2 = await ev(() => ({ t: window.__game.missions._raceTimer, m: window.__S.mode }));
    ok(frz2.m === 'failed' && Math.abs(frz2.t - frz.t) < 0.01, 'race timer frozen while fail screen is up');
    await clickSel('#fail-retry');
    await waitFor(() => window.__S.mode === 'playing' && !window.__game.missions._failed && document.getElementById('fail-screen').classList.contains('hidden'), { label: 'respawn after fail' });
    await sleep(300);
    s = await snap();
    eq(s.mode, 'playing', 'Respawn returns to playing');
    ok(s.fail === false, 'fail screen hidden after Respawn');
    ok(s.objType === 'race' && s.objIdx === 0, 'same objective retried (race step 1)');
    ok(Math.hypot(s.px - 2, s.pz - 24) < 1.6, `player respawned at M5 respawn spot (${s.px},${s.pz})`);
    const t1 = await ev(() => window.__game.missions._raceTimer);
    ok(t1 >= 112, `race timer reset after retry (${Math.round(t1)})`);
    ok(s.hp >= 100, `HP healed on respawn (${s.hp})`);
    return { timerBefore: t0, timerAfter: Math.round(t1), failSub };
  });

  await phase('m5-race', async () => {
    // on-foot gate does NOT count (must be riding Basanti)
    await tp(0, 8);
    await sleep(550);
    eq(await ev(() => window.__game.missions._raceIdx), 0, 'walking through gate 1 on foot does not count');
    // mount Basanti with a real E press
    const bike = await ev(() => { const b = window.__game.vehicles.basanti; return { x: b.pos.x, z: b.pos.z, kind: b.kind }; });
    ok(bike.kind === 'bike', 'Basanti is the bike');
    await tp(bike.x + 2.3, bike.z + 0.1);
    await sleep(200);
    await blur(); await page.keyboard.press('KeyE');
    await waitFor(() => window.__S.mode === 'driving' && window.__game.vehicles.driving?.kind === 'bike', { label: 'mounted Basanti' });
    await sleep(350);
    let s = await snap();
    eq(s.mode, 'driving', 'E near Basanti enters driving mode');
    eq(await ev(() => window.__game.player.driving === true), true, 'player controller flagged driving');
    // real throttle still works (W for 1.2 s moves the bike forward)
    const p0 = await ev(() => { const v = window.__game.vehicles.driving; return { x: v.pos.x, z: v.pos.z }; });
    await page.keyboard.down('KeyW'); await sleep(1200); await page.keyboard.up('KeyW'); await sleep(200);
    const p1 = await ev(() => { const v = window.__game.vehicles.driving; return { x: v.pos.x, z: v.pos.z, speed: v.speed }; });
    const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    ok(moved > 1.5 && p1.speed > 1, `Basanti actually drives with W (${moved.toFixed(1)} m in 1.2 s, speed ${p1.speed.toFixed(1)})`);
    // run the 8 gates in order
    const gates = [[0, 8], [34, 0], [62, 0], [62, 62], [0, 62], [-62, 62], [-62, 0], [-26, 0]];
    for (let i = 0; i < gates.length; i++) {
      await ev(([x, z]) => { const v = window.__game.vehicles.driving; if (!v) throw new Error('not driving'); v.speed = 0; v.pos.x = x; v.pos.z = z; }, gates[i]);
      await waitFor((n) => window.__game.missions._raceIdx >= n || !!window.__game.dialogue.isPlaying, { timeout: 3500, label: `race gate ${i + 1}/8`, arg: i + 1 });
    }
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M5 outro dialogue' });
    ok(true, 'all 8 race gates counted in order');
    await outroToCard();
    const c = await cardInfo();
    eq(c.title, 'Mission Complete!', 'M5 card title');
    ok(/Agla: Mission 6\/6/.test(c.next) && /Ghat Ki Gang/.test(c.next), `M5 next teaser (${c.next})`);
    const s2 = await snap();
    eq(s2.mode, 'complete', 'M5 card up in complete mode');
    // Next: main must step off the bike before M6
    await clickSel('#btn-next-mission');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M6 intro dialogue' });
    await sleep(200);
    const off = await ev(() => ({ driving: !!window.__game.vehicles.driving, pd: !!window.__game.player.driving }));
    ok(!off.driving && !off.pd, 'leaving the race card dismounts Basanti');
    await skipIntro();
    s = await snap();
    ok(s.idx === 5 && s.objType === 'goto' && s.objPoi === 'ghat_chowk', 'M6 starts: goto ghat_chowk');
    eq(s.cp, { active: true, missionIdx: 5, objIdx: 0 }, 'checkpoint M6 step 1');
    return { bike, moved: +moved.toFixed(2), card: c };
  });

  // ---------- M6: ghat gang ----------
  await phase('m6-play', async () => {
    await goPoi(-28.5, 33.2, 1);
    ok((await snap()).objPoi === 'wedding_front', 'ghat chowk -> goto wedding_front');
    await goPoi(-34.5, 41.6, 2);
    await waitFor(() => { const g = window.__game; return g.missions._fightSpawned === true && g.crowd.goons.filter((x) => x.group?.visible && x.alive).length === 4; }, { label: 'wedding fight: 4 goons visible' });
    const gp = await ev(() => window.__game.crowd.goons.map((x) => ({ x: +x.pos.x.toFixed(1), z: +x.pos.z.toFixed(1), vis: !!x.group?.visible, hp: x.hp, name: x.name })));
    const expect = [[-37.5, 43.8], [-34.5, 44.1], [-31.3, 43.2], [-35.7, 38.4]];
    gp.forEach((g, i) => {
      ok(g.vis && Math.hypot(g.x - expect[i][0], g.z - expect[i][1]) < 3.0, `goon ${i + 1} spawned at wedding set-piece (${g.x},${g.z})`);
    });
    eq(gp.length, 4, '4 goons in wedding set');
    await shot('v2-ghat.png');
    const r = await punchUntilGone('goons', 'M6 goons');
    ok(r.totalDmg >= 120, `4 wedding goons defeated by punches (dmg=${r.totalDmg}, hits=${r.attempts})`);
    await waitFor(() => window.__game.missions.objIdx === 3, { label: 'M6 fight -> talk pandit' });
    let s = await snap();
    ok(s.objType === 'talk' && s.objPoi === 'pandit', 'fight advances to talk pandit');
    await tp(-30.2, 42.2);
    await waitFor(() => window.__game.missions.nearTalkPoi() === true, { label: 'near pandit' });
    const lbl = await ev(() => window.__game.missions.interactLabel());
    ok(/Pandit/.test(lbl || ''), `interact label mentions Pandit (${lbl})`);
    await talkAt(-30.2, 42.2);
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'M6 outro dialogue' });
    s = await snap();
    eq(s.missionIdx, 6, 'M6 win banks missionIdx 6');
    eq(s.ch, true, 'chapterComplete banked at M6 win');
    eq(s.cp, { active: false, missionIdx: 6, objIdx: 0, freeRoam: true }, 'checkpoint -> freeRoam at M6 win');
    await outroToCard();
    const c = await cardInfo();
    eq(c.title, 'Mission Complete!', 'M6 card title');
    ok(/Chapter/i.test(c.next), `M6 card announces chapter complete (${c.next})`);
    ok(/Chapter Complete/.test(c.nextBtn), `M6 next button is Chapter Complete (${c.nextBtn})`);
    return { goons: gp, punch: r, card: c };
  });

  await phase('chapter-end', async () => {
    await clickSel('#btn-next-mission');
    await waitFor(() => !document.getElementById('chapter-end').classList.contains('hidden'), { label: 'chapter-end overlay' });
    await sleep(300);
    const info = await ev(() => {
      const el = (id) => document.getElementById(id);
      const vis = (id) => { const e = el(id); return !!e && !e.classList.contains('hidden'); };
      return {
        mode: window.__S.mode, ch: !!window.__S.flags.chapterComplete, starsTxt: el('chapter-stars')?.textContent || '',
        btns: ['btn-freeroam', 'btn-chapter-replay', 'btn-chapter-menu'].map(vis), card: vis('complete-card'),
        stars: window.__S.flags.stars,
      };
    });
    eq(info.mode, 'complete', 'chapter-end freezes world in complete mode');
    ok(info.ch === true, 'chapterComplete flag set');
    ok(/⭐ \d+\/18 stars/.test(info.starsTxt) && /₹/.test(info.starsTxt) && /samose/.test(info.starsTxt), `chapter stars summary (${info.starsTxt})`);
    ok(info.btns.every(Boolean), 'chapter-end has Free Roam / Replay / Menu buttons');
    ok(!info.card, 'mission complete card hidden behind chapter-end');
    await shot('v2-chapter-end.png');
    return info;
  });

  await phase('freeroam-job', async () => {
    await clickSel('#btn-freeroam');
    await sleep(400);
    let s = await snap();
    eq(s.mode, 'playing', 'Free Roam button resumes play');
    ok(s.chapterEnd === false, 'chapter-end hidden');
    ok(/Free Roam/.test(s.objTitle), `objective title Free Roam (${s.objTitle})`);
    eq(s.cp, { active: false, missionIdx: 6, objIdx: 0, freeRoam: true }, 'checkpoint stays freeRoam');
    // start a repeatable delivery job through missions API (same call the SheruPhone button makes)
    const money0 = s.money;
    const started = await ev(() => { const m = window.__game.missions; return m.startJob('delivery'); });
    ok(started === true, 'free-roam delivery job starts');
    const job = await ev(() => ({ type: window.__game.missions.job?.type, poi: window.__game.missions.job?.poi, phase: window.__game.missions.job?.phase }));
    eq(job.phase, 'pickup', 'job starts at chai pickup');
    await tp(-6, 24);
    await waitFor(() => window.__game.missions.job?.phase === 'deliver', { label: 'chai picked up at tapri' });
    const P = { delivery_kirana: [24, -14.4], delivery_bhelpuri: [14, -2], clue_paan: [30, -6], clue_police: [8, -24] }[job.poi];
    const moneyAtDelivery = await ev(() => window.__S.money);
    await tp(P[0], P[1]);
    // money can also move from a golden-samosa milestone during the teleport, hence >=
    await waitFor((m) => window.__game.missions.job === null && window.__S.money >= m + 150, { label: 'job delivered (+₹150)', arg: moneyAtDelivery });
    ok(true, `free-roam job completed (${job.poi}) +₹150`);
    return { job, money: await ev(() => window.__S.money) };
  });

  await phase('phone-replay-m1', async () => {
    // open SheruPhone with real Tab, click the M1 replay row
    await blur(); await page.keyboard.press('Tab');
    await waitFor(() => window.__game.hud.isPhoneOpen?.() === true, { label: 'phone opens with Tab' });
    const rows = await ev(() => Array.from(document.querySelectorAll('#phone-missions .pm-replay')).map((b) => ({ idx: b.dataset.idx, label: b.textContent })));
    ok(rows.length === 6, `phone lists 6 replayable missions (${rows.length})`);
    await clickSel('.pm-replay[data-idx="0"]');
    await waitFor(() => { const g = window.__game; return g.missions.idx === 0 && g.missions._replay === true && g.missions.objective?.type === 'goto'; }, { label: 'M1 replay objective started' });
    await sleep(250);
    let s = await snap();
    eq(s.mode, 'playing', 'replay starts directly in gameplay (no intro)');
    ok(s.phone === false, 'phone closed after choosing replay');
    ok(s.objPoi === 'tapri' && s.cp?.freeRoam === true && s.missionIdx === 6, 'replay leaves story progress + checkpoint untouched');
    // replay M1 objectives
    await goPoi(-6, 24, 1);
    await tp(-4, 23.4);
    await waitFor(() => window.__game.missions.nearTalkPoi() === true, { label: 'near chintu (replay)' });
    await blur(); await page.keyboard.press('KeyE');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'replay chintu talk' });
    await ev(() => window.__game.dialogue.skip());
    await waitFor(() => window.__game.missions.objIdx === 2 && !window.__game.dialogue.isPlaying, { label: 'replay objIdx 2' });
    await goPoi(18, -11.3, 3);
    await goPoi(30, -6, 4);
    await goPoi(8, -24, 5);
    await ev(() => { const g = window.__game; const p = g.vehicles.thiefAuto.pos; g.player.respawn(p.x + 1.4, p.z + 1.0, 0); g.player.group.position.set(p.x + 1.4, 0, p.z + 1.0); });
    await waitFor(() => window.__game.missions.objIdx === 6, { timeout: 5000, label: 'replay chase catch' });
    await goPoi(-6, 24, 7);
    await tp(-4, 23.4);
    await waitFor(() => window.__game.missions.nearTalkPoi() === true, { label: 'near chintu final (replay)' });
    const moneyBefore = (await snap()).money;
    await blur(); await page.keyboard.press('KeyE');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'replay final talk' });
    await ev(() => window.__game.dialogue.skip());
    // replay: no outro, card directly
    await waitFor(() => !document.getElementById('complete-card').classList.contains('hidden'), { label: 'replay complete card' });
    await sleep(250);
    s = await snap();
    eq(s.mode, 'complete', 'replay card freezes world');
    const c = await cardInfo();
    eq(c.title, 'Replay Complete!', 'replay card title');
    ok(c.replayHidden === true, 'replay button hidden on replay card');
    ok(/Wapas/.test(c.nextBtn), `replay card button says Wapas (${c.nextBtn})`);
    ok(/Wapas/.test(c.next), `replay card text (${c.next})`);
    const announced = Number((String(c.rewards).match(/₹(\d+)/) || [])[1] || 0);
    ok(announced > 0 && s.money === moneyBefore + announced, `replay awards the money the card announces (${moneyBefore} -> ${s.money}, card +₹${announced})`);
    ok(s.missionIdx === 6 && s.ch === true && s.cp?.freeRoam === true, 'story state unchanged during replay');
    await clickSel('#btn-next-mission');
    await waitFor(() => { const g = window.__game; return window.__S.mode === 'playing' && g.missions._mission === null && /Free Roam/.test(document.getElementById('objective-title').textContent); }, { label: 'back to free roam after replay' });
    await sleep(300);
    s = await snap();
    eq(s.mode, 'playing', 'Wapas returns to Free Roam');
    ok(s.idx === 6 && s.ch === true && s.cp?.freeRoam === true, 'free roam restored after replay');
    ok(s.driving === null, 'not stuck in a vehicle after replay');
    return { card: c, money: s.money };
  });

  await phase('pause-quit-continue', async () => {
    // pause -> quit to menu
    await clickSel('#btn-pause');
    await waitFor(() => document.getElementById('pause-overlay') && !document.getElementById('pause-overlay').classList.contains('hidden'), { label: 'pause overlay' });
    ok(await ev(() => window.__S.paused === true), 'pause sets S.paused');
    await clickSel('#btn-pause-quit');
    await waitFor(() => window.__S.mode === 'menu', { label: 'quit to menu' });
    await sleep(300);
    const m = await ev(() => {
      const el = (id) => document.getElementById(id);
      const vis = (id) => { const e = el(id); return !!e && !e.classList.contains('hidden'); };
      return {
        overlay: vis('menu-overlay'), hud: vis('hud'), play: vis('btn-play'), cont: vis('btn-continue'), nw: vis('btn-newgame'),
        contText: el('btn-continue')?.textContent || '', info: el('menu-save-info')?.textContent || '', paused: window.__S.paused,
        mission: !!window.__game.missions.current,
      };
    });
    ok(m.overlay && !m.hud && !m.play && m.cont && m.nw && !m.paused, 'menu restored with Continue + New Game');
    ok(/Continue — Chapter Complete/.test(m.contText), `chapter-complete Continue label (${m.contText})`);
    ok(/Chapter 1 poora/.test(m.info), `chapter-complete save info (${m.info})`);
    ok(m.mission === false, 'no active mission in menu');
    // Continue at chapter-complete -> chapter-end card again
    await clickSel('#btn-continue');
    await waitFor(() => !document.getElementById('chapter-end').classList.contains('hidden'), { label: 'chapter-end on Continue' });
    await sleep(300);
    const s = await snap();
    eq(s.mode, 'complete', 'Continue(chapter complete) opens chapter-end');
    ok(/Free Roam/.test(s.objTitle), 'free-roam objective underneath chapter-end');
    // chapter replay button -> M6 replay starts directly (no intro)
    await clickSel('#btn-chapter-replay');
    await waitFor(() => { const g = window.__game; return window.__S.mode === 'playing' && g.missions.idx === 5 && g.missions._replay === true && !!g.missions.objective; }, { label: 'M6 replay started' });
    await sleep(250);
    const s2 = await snap();
    ok(s2.idx === 5 && s2.objType === 'goto' && s2.objPoi === 'ghat_chowk' && !s2.dlg, 'chapter replay starts M6 directly at objective 1 (no intro)');
    ok(s2.missionIdx === 6 && s2.ch === true, 'M6 replay keeps chapterComplete + missionIdx 6');
    eq(s2.cp, { active: false, missionIdx: 6, objIdx: 0, freeRoam: true }, 'M6 replay keeps freeRoam checkpoint');
    return { m, s2 };
  });

  // ---------- New Game ----------
  let preNewGame = null;
  await phase('new-game', async () => {
    // quit M6 replay via pause menu
    await clickSel('#btn-pause');
    await sleep(250);
    await clickSel('#btn-pause-quit');
    await waitFor(() => window.__S.mode === 'menu', { label: 'menu again' });
    preNewGame = await ev(() => ({ money: window.__S.money, samosas: window.__S.samosas, stars: Object.keys(window.__S.flags.stars || {}).length }));
    ok(preNewGame.stars === 6, 'all 6 missions had stars before New Game');
    await clickSel('#btn-newgame');
    await waitFor(() => window.__game.dialogue.isPlaying === true, { label: 'New Game M1 intro' });
    await sleep(250);
    let s = await snap();
    eq(s.mode, 'dialogue', 'New Game starts with M1 intro');
    ok(s.money === 20 && s.samosas === 0 && s.missionIdx === 0 && s.ch === false, `New Game resets stats (money=${s.money}, samosas=${s.samosas}, missionIdx=${s.missionIdx})`);
    ok(s.cp?.active !== true, 'checkpoint not active during M1 intro');
    ok(!s.stars || Object.keys(s.stars).length === 0, `stars reset (${JSON.stringify(s.stars)})`);
    const world = await ev(() => {
      const g = window.__game;
      return {
        cowsCleared: g.crowd.cows.filter((c) => c.cleared).length,
        goonsVisible: g.crowd.goons.filter((x) => x.group?.visible).length,
        bossActive: !!g.crowd.boss?.active, bossHp: g.crowd.boss?.hp, bossVis: !!g.crowd.boss?.group?.visible,
        samosasTaken: g.missions.samosas.filter((x) => x.taken).length, samosas: g.missions.samosas.length,
        laddoos: (g.missions.laddoos || []).length, driving: !!g.vehicles.driving,
        px: +g.player.group.position.x.toFixed(1), pz: +g.player.group.position.z.toFixed(1),
      };
    });
    ok(world.cowsCleared === 0 && world.goonsVisible === 0 && !world.bossActive && world.bossHp === 150, `New Game resets world actors (${JSON.stringify({ cows: world.cowsCleared, goons: world.goonsVisible, bossHp: world.bossHp })})`);
    ok(world.samosasTaken === 0 && world.laddoos === 0 && !world.driving, 'New Game resets pickups + vehicle state');
    ok(Math.abs(world.px - (-2)) < 12 && Math.abs(world.pz - 28) < 12, `New Game puts player at chowk spawn (${world.px},${world.pz})`);
    await skipIntro();
    s = await snap();
    ok(s.idx === 0 && s.objType === 'goto' && s.objPoi === 'tapri', 'New Game begins at Mission 1 objective 1');
    eq(s.cp, { active: true, missionIdx: 0, objIdx: 0 }, 'fresh checkpoint M1 step 1');
    await sleep(400);
    const sv = await readLS();
    ok(sv.missionIdx === 0 && sv.money === 20 && sv.samosas === 0 && !sv.flags.chapterComplete && !sv.flags.stars && sv.flags.checkpoint.active === true, 'fresh save overwrote the old chapter-complete save');
    // reload: menu must offer Continue for Mission 1 (not Chapter Complete)
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
    await bootWait();
    const m = await ev(() => ({
      cont: document.getElementById('btn-continue')?.textContent || '',
      contVis: !document.getElementById('btn-continue').classList.contains('hidden'),
      nwVis: !document.getElementById('btn-newgame').classList.contains('hidden'),
      playVis: !document.getElementById('btn-play').classList.contains('hidden'),
      info: document.getElementById('menu-save-info')?.textContent || '',
      money: window.__S.money, missionIdx: window.__S.missionIdx,
    }));
    ok(m.contVis && m.nwVis && !m.playVis, 'after New Game reload: Continue + New Game shown');
    ok(/Continue — Mission 1\/6 — Basanti Gayab Hai · step 1/.test(m.cont), `Continue label after New Game (${m.cont})`);
    ok(/Saved: Mission 1\/6/.test(m.info) && m.money === 20 && m.missionIdx === 0, `save info after New Game (${m.info})`);
    return { preNewGame, world, menu: m };
  });

  await phase('errors', async () => {
    eq(pageErrors, [], 'no uncaught page errors');
    eq(consoleErrors, [], 'no console errors');
    return { pageErrors, consoleErrors };
  });

  results.ok = true;
  results.passedCount = passed.length;
  results.passed = passed;
  results.finishedAt = new Date().toISOString();
  results.totalSec = +((Date.now() - T0) / 1000).toFixed(1);
  fs.writeFileSync(path.join(SHOTS, 'qa-fullrun-result.json'), JSON.stringify(results, null, 2));
  console.log(`\nALL PASSED — ${passed.length} checks, ${results.totalSec}s, shots: ${results.shots.join(', ')}`);
} catch (e) {
  results.ok = false;
  results.error = String(e?.stack || e);
  results.passedCount = passed.length;
  results.passed = passed;
  results.pageErrors = pageErrors;
  results.consoleErrors = consoleErrors;
  results.state = await snap().catch(() => null);
  try { await page.screenshot({ path: path.join(SHOTS, 'qa-fullrun-fail.png') }); } catch { /* */ }
  fs.writeFileSync(path.join(SHOTS, 'qa-fullrun-result.json'), JSON.stringify(results, null, 2));
  console.error('\nFAILED:', e?.message || e);
  console.error('state:', JSON.stringify(results.state));
  console.error('pageErrors:', JSON.stringify(pageErrors.slice(0, 5)));
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
}
