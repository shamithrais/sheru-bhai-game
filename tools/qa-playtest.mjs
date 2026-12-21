// qa-playtest: scripted gameplay checks on the real page.
// Usage: node tools/qa-playtest.mjs [base]
import puppeteer from 'puppeteer-core';
const BASE = process.argv[2] || process.env.QA_BASE || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  protocolTimeout: 600000,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 250)));
const t0 = Date.now();
await page.goto(`${BASE}/?play=1&quality=low`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__gameReady === true, { timeout: 420000, polling: 1000 });
const bootMs = Date.now() - t0;
const results = { bootMs };
const ev = (fn, ...a) => page.evaluate(fn, ...a);

// skip M1 intro dialogue -> objective goto tapri
await ev(() => { window.__game.dialogue?.skip?.(); });
await sleep(500);
results.objectiveAfterIntro = await ev(() => window.__game.missions?.objective?.type || null);
results.walkers = await ev(() => window.__game.crowd?.walkers?.length || 0);
results.vendors = await ev(() => window.__game.crowd?.vendors?.length || 0);
results.loopVehicles = await ev(() => window.__game.vehicles?.loopVehicles?.length || 0);

// --- walk forward 2.5s (camera yaw 0 => north, -Z)
const p0 = await ev(() => { const p = window.__game.player.pos; return { x: p.x, z: p.z }; });
await page.keyboard.down('KeyW');
await sleep(2500);
await page.keyboard.up('KeyW');
const p1 = await ev(() => { const p = window.__game.player.pos; return { x: p.x, z: p.z, speed: window.__game.player.speed, walkW: window.__game.player._walkW }; });
results.walk = { dz: +(p1.z - p0.z).toFixed(2), dx: +(p1.x - p0.x).toFixed(2), speedNow: +p1.speed.toFixed(2), walkWeight: +p1.walkW.toFixed(2) };

// --- sprint 1.5s
const p2 = await ev(() => { const p = window.__game.player.pos; return { x: p.x, z: p.z }; });
await page.keyboard.down('ShiftLeft');
await page.keyboard.down('KeyW');
await sleep(1500);
await page.keyboard.up('KeyW');
await page.keyboard.up('ShiftLeft');
const p3 = await ev(() => { const p = window.__game.player.pos; return { x: p.x, z: p.z, speed: window.__game.player.speed }; });
results.sprint = { dz: +(p3.z - p2.z).toFixed(2), rate: +((p2.z - p3.z) / 1.5).toFixed(2) };

// --- M1 goto tapri completes when walking onto the poi (teleport + settle)
await ev(() => {
  const g = window.__game;
  g.dialogue?.skip?.();
  g.player.respawn(-6, 24, Math.PI);
});
await sleep(1200);
results.objectiveAfterTapri = await ev(() => window.__game.missions?.objective?.type || null);
results.nearTalk = await ev(() => window.__game.missions?.nearTalkPoi?.() || false);
results.talkLabel = await ev(() => window.__game.missions?.interactLabel?.() || null);

// --- dialogue: press E near chintu, advance, skip
await ev(() => { window.__game.player.respawn(-4, 24, Math.PI); });
await sleep(400);
await page.keyboard.press('KeyE');
await sleep(600);
results.dialoguePlaying = await ev(() => !!window.__game.dialogue?.isPlaying);
results.dialogueIdx0 = await ev(() => window.__game.dialogue?.idx ?? null);
await page.keyboard.press('Enter');
await sleep(400);
await page.keyboard.press('Enter');
await sleep(400);
results.dialogueIdx1 = await ev(() => window.__game.dialogue?.idx ?? null);
await ev(() => { window.__game.dialogue?.skip?.(); });
await sleep(500);
results.objectiveAfterTalk = await ev(() => window.__game.missions?.objective?.type || null);

// --- drive the hero auto: enter, hold W, steer D
const drive = await ev(async () => {
  const g = window.__game;
  g.dialogue?.skip?.();
  const v = g.vehicles.heroAuto;
  // park player at spawn first (clear of colliders), then enter programmatically
  g.player.respawn(-2, 28, Math.PI);
  g.vehicles.enter(v);
  g.player.setDriving(true);
  g.player.setFollow(v.group.position);
  return { x: v.pos.x, z: v.pos.z, heading: v.heading, speed: v.speed };
});
results.driveStart = drive;
await page.keyboard.down('KeyW');
await sleep(3000);
const d1 = await ev(() => { const v = window.__game.vehicles.heroAuto; return { x: v.pos.x, z: v.pos.z, heading: v.heading, speed: v.speed, steer: v._steer }; });
await page.keyboard.down('KeyD');
await sleep(1500);
const d2 = await ev(() => { const v = window.__game.vehicles.heroAuto; return { x: v.pos.x, z: v.pos.z, heading: v.heading, speed: v.speed }; });
await page.keyboard.up('KeyD');
await page.keyboard.up('KeyW');
results.drive = {
  dist3s: +Math.hypot(d1.x - drive.x, d1.z - drive.z).toFixed(2),
  speed3s: +d1.speed.toFixed(2),
  dist45s: +Math.hypot(d2.x - drive.x, d2.z - drive.z).toFixed(2),
  headingDelta: +Math.abs(Math.atan2(Math.sin(d2.heading - drive.heading), Math.cos(d2.heading - drive.heading))).toFixed(2),
  handbrakeTest: null,
};
results.pageerrors = errs.slice(0, 5);
results.tris = await ev(() => window.__game.renderer.info.render.triangles);
console.log(JSON.stringify(results, null, 1));
await browser.close();
