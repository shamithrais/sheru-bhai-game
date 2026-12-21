// qa-rigprobe: verify a rigged GLB actually walks (hands/feet displace, bbox sane).
// Usage: node tools/qa-rigprobe.mjs <rel> [label]
// Browser-evaluates: placeModel -> startAnim('Walk') -> sample foot/hand verts over time.
import puppeteer from 'puppeteer-core';
const [rel, label] = process.argv.slice(2);
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl=true', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 300)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200)); });
const BASE = process.env.QA_BASE || 'http://localhost:5173';
await page.goto(`${BASE}/?play=1&quality=low`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__gameReady === true, { timeout: 420000, polling: 1000 });
const out = await page.evaluate(async (rel) => {
  const g = window.__game;
  try { g.dialogue?.skip?.(); } catch {}
  const loader = await import('/src/core/loader.js');
  const grp = await g.placeModel(rel, { parent: g.scene, x: 0, z: 6, rotYDeg: 0 });
  const fp = grp.userData.footprint;
  const clips = (grp.userData.gltf?.animations || []).map((c) => c.name);
  const mixer = loader.startAnim(grp, 'Walk');
  let mesh = null;
  grp.traverse((o) => { if (!mesh && o.isSkinnedMesh) mesh = o; });
  if (!mesh) return { error: 'no SkinnedMesh', clips, fp };
  // Sample BONE world positions over the cycle (ankle/wrist/kernel pivots move
  // a lot when the swing works; ~0 when the clip or bindings are broken).
  const want = ['thigh_L', 'shin_L', 'foot_L', 'hand_L', 'thigh_R', 'foot_R', 'hand_R',
    'uleg_FL', 'lleg_FL', 'foot_FL', 'head'];
  const found = {};
  grp.traverse((o) => { if (want.includes(o.name) && !found[o.name]) found[o.name] = o; });
  // skinned models: fall back to any bone whose name smells like foot/hand
  if (!Object.keys(found).length && mesh.skeleton?.bones) {
    mesh.skeleton.bones.forEach((b) => {
      if (/foot|hand|wrist/i.test(b.name) && !found[b.name]) found[b.name] = b;
      if (/thigh|upleg|upperarm|forearm/i.test(b.name) && !found[b.name]) found[b.name] = b;
    });
  }
  const times = [0, 0.25, 0.5, 0.75];
  const series = {};
  for (const [name, obj] of Object.entries(found)) {
    series[name] = [];
    for (const t of times) {
      mixer.setTime(t);
      grp.updateMatrixWorld(true);
      const p = obj.getWorldPosition(obj.position.clone());
      series[name].push([+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)]);
    }
  }
  function disp(a, b) {
    if (!a || !b) return null;
    return +Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]).toFixed(3);
  }
  const disp2 = {};
  for (const [name, pts] of Object.entries(series)) {
    disp2[name] = { d05: disp(pts[0], pts[2]), d2575: disp(pts[1], pts[3]), at0: pts[0], at025: pts[1] };
  }
  return { clips, fp, bonesSeen: Object.keys(found), disp: disp2 };
}, rel);
console.log(label || rel, JSON.stringify(out, null, 1));
console.log('pageerrors:', errs.slice(0, 5));
await browser.close();
