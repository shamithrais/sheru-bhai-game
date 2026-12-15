import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.goto('http://localhost:5173/?play=1&quality=low', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__gameReady === true, { timeout: 420000, polling: 1000 });
const out = await page.evaluate(() => {
  const scene = window.__game.scene;
  let Box3 = null;
  scene.traverse((o) => { if (!Box3 && o.isMesh && o.geometry) { o.geometry.computeBoundingBox(); if (o.geometry.boundingBox) Box3 = o.geometry.boundingBox.constructor; } });
  const rows = [];
  for (const ch of scene.children) {
    const name = ch.name || ch.type;
    if (!name || name === 'undefined') continue;
    try {
      const b = new Box3().setFromObject(ch);
      const sx = b.max.x - b.min.x, sy = b.max.y - b.min.y, sz = b.max.z - b.min.z;
      const cn = new (b.min.constructor)();
      b.getCenter(cn);
      rows.push({ name: String(name).slice(0, 70), sx: +sx.toFixed(1), sy: +sy.toFixed(1), sz: +sz.toFixed(1), cx: +cn.x.toFixed(1), cz: +cn.z.toFixed(1), minY: +b.min.y.toFixed(1) });
    } catch (e) { rows.push({ name, err: String(e).slice(0, 80) }); }
  }
  rows.sort((a, b) => Math.max(b.sx||0, b.sz||0) - Math.max(a.sx||0, a.sz||0));
  const overChowk = rows.filter(r => r.cx > 2 && r.cx < 34 && r.cz > -26 && r.cz < 4 && Math.max(r.sx||0, r.sz||0) > 12);
  return { top: rows.slice(0, 18), overChowk };
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
