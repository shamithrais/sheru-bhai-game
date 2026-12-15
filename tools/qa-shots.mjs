// Director QA harness: real Chrome (D3D11 WebGL), waits for __gameReady, screenshots districts + gallery rows.
// Run dev server first (npm run dev), then: node tools/qa-shots.mjs [row,row,...]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const OUT = 'qa-shots';
fs.mkdirSync(OUT, { recursive: true });
const rows = process.argv[2] === 'none' ? [] : (process.argv[2] || '0,2,7,9').split(',').map(Number);
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => logs.push('PAGEERROR ' + String(e).slice(0, 300)));

async function waitReady(label) {
  await page.waitForFunction(() => window.__gameReady === true, { timeout: 420000, polling: 1000 });
  await new Promise((r) => setTimeout(r, 3500));
  console.log('ready:', label);
}

console.log('loading game…');
await page.goto('http://localhost:5173/?play=1&quality=low', { waitUntil: 'domcontentloaded', timeout: 120000 });
await waitReady('game');
await page.screenshot({ path: `${OUT}/01-spawn-dialogue.png` });
await page.evaluate(() => { try { window.__game?.dialogue?.skip?.(); } catch {} });
const spots = [
  [-2, 28, '01-spawn'],
  [16, -12, '02-chowk'],
  [-34, -30, '03-mallroad'],
  [38, 30, '04-industrial'],
  [-44, 48, '05-ghat'],
];
for (const [x, z, name] of spots) {
  await page.evaluate((x, z) => {
    const g = window.__game;
    try { g.dialogue?.skip?.(); } catch {}
    if (g.player?.respawn) g.player.respawn(x, z, 0);
    else if (g.player?.group) g.player.group.position.set(x, 0, z);
    if (window.__S) window.__S.mode = 'playing';
  }, x, z);
  await new Promise((r) => setTimeout(r, 2000));
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('shot', name);
}

for (const row of rows) {
  console.log(`loading gallery row ${row}…`);
  await page.goto(`http://localhost:5173/?gallery=1&row=${row}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await waitReady(`gallery${row}`);
  await page.screenshot({ path: `${OUT}/gallery-row${row}.png` });
  console.log('shot gallery', row);
}

fs.writeFileSync(`${OUT}/console-errors.txt`, [...new Set(logs)].slice(0, 120).join('\n---\n'));
await browser.close();
console.log('QA DONE, unique console errors:', new Set(logs).size);
