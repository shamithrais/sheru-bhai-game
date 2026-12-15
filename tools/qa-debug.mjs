import puppeteer from 'puppeteer-core';
const BASE = process.env.QA_BASE || 'http://localhost:4173';
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 250)); });
page.on('pageerror', (e) => errs.push('PAGEERROR ' + String(e).slice(0, 400)));
await page.goto(`${BASE}/?play=1&quality=low`, { waitUntil: 'domcontentloaded', timeout: 120000 });
for (let i = 0; i < 24; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  const st = await page.evaluate(() => ({
    ready: window.__gameReady === true,
    loading: document.getElementById('loading-text')?.textContent,
    bar: document.getElementById('loading-bar')?.style.width,
    hasGame: !!window.__game,
  })).catch((e) => ({ evalErr: String(e).slice(0, 150) }));
  console.log(`t=${(i + 1) * 5}s`, JSON.stringify(st), 'errs:', errs.length);
  if (st.ready) break;
}
console.log('--- console errors (first 12 unique) ---');
for (const e of [...new Set(errs)].slice(0, 12)) console.log(e);
await browser.close();
