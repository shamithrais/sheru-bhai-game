import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.goto('http://localhost:4173/?play=1&quality=low', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__gameReady === true, { timeout: 420000, polling: 1000 });
const out = await page.evaluate(() => {
  const scene = window.__game.scene;
  let Box3 = null;
  scene.traverse((o) => { if (!Box3 && o.isMesh && o.geometry) { o.geometry.computeBoundingBox(); if (o.geometry.boundingBox) Box3 = o.geometry.boundingBox.constructor; } });
  const rows = [];
  scene.traverse((o) => {
    if (o.name && o.name.includes('.glb')) {
      try {
        const b = new Box3().setFromObject(o, true);
        const cx = (b.max.x + b.min.x) / 2, cz = (b.max.z + b.min.z) / 2;
        if (cx > -8 && cx < 6 && cz > 14 && cz < 26) {
          rows.push({ name: o.name.slice(0, 60), sx: +(b.max.x-b.min.x).toFixed(2), sy: +(b.max.y-b.min.y).toFixed(2), sz: +(b.max.z-b.min.z).toFixed(2), cx: +cx.toFixed(1), cz: +cz.toFixed(1), minY: +b.min.y.toFixed(2), maxY: +b.max.y.toFixed(2) });
        }
      } catch (e) { rows.push({ name: o.name, err: String(e).slice(0, 100) }); }
    }
  });
  return rows;
});
for (const r of out) console.log(JSON.stringify(r));
await browser.close();
