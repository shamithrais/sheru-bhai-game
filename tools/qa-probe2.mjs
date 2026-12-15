import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import { ASSET_SPECS } from '../src/core/registry.js';
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.goto('http://localhost:5173/?play=1&quality=low', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__gameReady === true, { timeout: 420000, polling: 1000 });
const rows = await page.evaluate(() => {
  const scene = window.__game.scene;
  let Box3 = null;
  scene.traverse((o) => { if (!Box3 && o.isMesh && o.geometry) { o.geometry.computeBoundingBox(); if (o.geometry.boundingBox) Box3 = o.geometry.boundingBox.constructor; } });
  const out = [];
  const walk = (o, depth) => {
    for (const ch of o.children || []) {
      const name = ch.name || '';
      if (name.includes('.glb')) {
        try {
          const b = new Box3().setFromObject(ch);
          out.push({ name, sx: +(b.max.x-b.min.x).toFixed(2), sy: +(b.max.y-b.min.y).toFixed(2), sz: +(b.max.z-b.min.z).toFixed(2),
                     cx: +((b.max.x+b.min.x)/2).toFixed(1), cz: +((b.max.z+b.min.z)/2).toFixed(1), minY: +b.min.y.toFixed(2), maxY: +b.max.y.toFixed(2) });
        } catch {}
      }
      walk(ch, depth + 1);
    }
  };
  walk(scene, 0);
  return out;
});
const flagged = [];
for (const r of rows) {
  const spec = ASSET_SPECS[r.name];
  const maxd = Math.max(r.sx, r.sy, r.sz);
  if (spec && maxd > spec.size * 3) flagged.push({ ...r, spec: spec.mode + '/' + spec.size, ratio: +(maxd / spec.size).toFixed(1) });
  if (r.minY < -1) flagged.push({ ...r, spec: spec ? spec.mode + '/' + spec.size : '?', ratio: 'below-ground' });
}
fs.writeFileSync('qa-shots/probe-rows.json', JSON.stringify({ total: rows.length, flagged }, null, 1));
console.log('wraps:', rows.length, 'flagged:', flagged.length);
for (const f of flagged.slice(0, 30)) console.log(JSON.stringify(f));
await browser.close();
