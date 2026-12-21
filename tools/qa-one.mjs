// Single-spot screenshot in a fresh Chrome session (avoids context-loss accumulation across teleports).
// Usage: node tools/qa-one.mjs <x> <z> <name> [quality]
import puppeteer from 'puppeteer-core';
const [x, z, name, quality = 'low'] = process.argv.slice(2);
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  protocolTimeout: 600000,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
const BASE = process.env.QA_BASE || 'http://localhost:5173';
const _t0 = Date.now();
await page.goto(`${BASE}/?play=1&quality=${quality}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__gameReady === true, { timeout: 420000, polling: 1000 });
await page.evaluate((x, z) => {
  const g = window.__game;
  try { g.dialogue?.skip?.(); } catch {}
  if (g.player?.respawn) g.player.respawn(x, z, 0);
  if (window.__S) window.__S.mode = 'playing';
}, Number(x), Number(z));
await new Promise((r) => setTimeout(r, 1200));
await page.screenshot({ path: `qa-shots/${name}.png` });
const info = await page.evaluate(() => { const c = window.__game; const gl = c.renderer.getContext(); return { tris: c.renderer.info.render.triangles, calls: c.renderer.info.render.calls, lost: gl.isContextLost() }; });
console.log('shot', name, JSON.stringify(info), 'loadMs:', Date.now() - _t0, 'pageerrors:', errs.slice(0, 3));
await browser.close();
