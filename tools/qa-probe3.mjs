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
  function tris(o) {
    let t = 0;
    o.traverse((n) => {
      if (n.isMesh || n.isInstancedMesh) {
        const g = n.geometry; if (!g) return;
        const c = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
        t += Math.floor(c / 3) * (n.isInstancedMesh ? n.count : 1);
      }
    });
    return t;
  }
  const agg = new Map();
  scene.traverse((o) => {
    if (o.name && o.name.includes('.glb')) {
      const t = tris(o);
      agg.set(o.name, (agg.get(o.name) || 0) + t);
    }
  });
  const rows = [...agg.entries()].map(([name, t]) => ({ name, tris: t })).sort((a, b) => b.tris - a.tris);
  return { total: rows.reduce((s, r) => s + r.tris, 0), top: rows.slice(0, 18) };
});
console.log('TOTAL placed tris:', out.total);
for (const r of out.top) console.log(r.tris, r.name);
await browser.close();
