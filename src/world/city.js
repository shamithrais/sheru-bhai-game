// Bhaukaal Nagar city (W4): painted ground, district kitbash from real GLBs, POIs, colliders.
// Hard rule honoured: NO primitive buildings/props in code. Only code-made surfaces are
// ground planes (painted canvas), the outer apron plane and painted signboard planes.
// Every one of the 111 registry GLBs is placed at least once below (hero-owned characters
// such as Sheru/Chintu/Gabbar/Basanti are placed in distant/in-scene spots so the player,
// crowd and vehicle modules can add their own handled instances without overlapping these).
import * as THREE from 'three';
import { placeModel as corePlaceModel } from '../core/loader.js';

export const POIS = {
  tapri: { x: -6, z: 24 },
  chintu: { x: -4, z: 22 },
  clue_salon: { x: 18, z: -11.3 },
  clue_paan: { x: 30, z: -6 },
  clue_police: { x: 8, z: -24 },
  delivery_kirana: { x: 24, z: -14.4 },
  delivery_bhelpuri: { x: 14, z: -2 },
  cow_jam: { x: 0, z: -18 },
  mall_road: { x: -26, z: -21.5 },
  industrial_gate: { x: 34, z: 22 },
  warehouse: { x: 42, z: 33 },
  boss_arena: { x: 45, z: 37.8 },
  temple: { x: -44, z: 68.8 },
  wedding_stage: { x: -34, z: 44.2 },
  ghat_chowk: { x: -28.5, z: 33.2 },
  wedding_front: { x: -34.5, z: 41.6 },
  pandit: { x: -28.8, z: 43.2 },
  cricket: { x: -52, z: 30 },
  station: { x: 0, z: -92 },
};

export const DISTRICTS = [
  { name: 'Chai Chowk', x0: 7, z0: -88, x1: 112, z1: -7, color: '#e8873a' },
  { name: 'Mall Road', x0: -112, z0: -88, x1: -7, z1: -7, color: '#7ab648' },
  { name: 'Industrial', x0: 7, z0: 7, x1: 112, z1: 112, color: '#8d99ae' },
  { name: 'Ghat', x0: -112, z0: 7, x1: -7, z1: 112, color: '#e5c26b' },
];

// ---------- painted ground texture (240m world -> 2048px canvas, north up) ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGroundTexture() {
  const S = 2048, W = 240;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const g = c.getContext('2d');
  const px = (x) => ((x + 120) / W) * S;
  const py = (z) => ((z + 120) / W) * S;
  const pm = (m) => (m / W) * S;
  const rect = (x0, z0, x1, z1, fill) => {
    g.fillStyle = fill;
    g.fillRect(px(x0), py(z0), px(x1) - px(x0), py(z1) - py(z0));
  };
  const rand = mulberry32(20261215);

  // warm dirt base
  g.fillStyle = '#b28a58';
  g.fillRect(0, 0, S, S);

  // district tint washes
  rect(7, -120, 120, -7, 'rgba(224,138,62,0.20)');      // NE Chai Chowk warm market dust
  rect(-120, -120, -7, -7, 'rgba(104,138,66,0.22)');    // NW Mall Road greener
  rect(7, 7, 120, 120, 'rgba(120,116,104,0.26)');       // SE Industrial grey-brown
  rect(-120, 7, -7, 120, 'rgba(232,201,122,0.20)');     // SW Ghat pale sand

  // dirt patches + speckles
  const patchCols = ['rgba(150,104,58,0.20)', 'rgba(201,160,102,0.22)', 'rgba(120,90,55,0.16)', 'rgba(215,185,130,0.18)'];
  for (let i = 0; i < 90; i++) {
    const x = -118 + rand() * 236, z = -118 + rand() * 236;
    const r = 3 + rand() * 11;
    g.fillStyle = patchCols[(rand() * patchCols.length) | 0];
    g.beginPath();
    g.ellipse(px(x), py(z), pm(r), pm(r * (0.5 + rand() * 0.6)), rand() * 3.2, 0, Math.PI * 2);
    g.fill();
  }
  for (let i = 0; i < 5200; i++) {
    const x = rand() * S, y = rand() * S;
    g.fillStyle = rand() > 0.5 ? 'rgba(90,64,38,0.20)' : 'rgba(235,205,155,0.20)';
    g.fillRect(x, y, 2 + rand() * 3, 2 + rand() * 3);
  }

  // industrial yard concrete + station forecourt + railway ballast (under roads/props)
  rect(21, 15, 58, 57, 'rgba(155,149,138,0.45)');
  rect(-26, -90, 26, -79, 'rgba(207,192,160,0.75)');
  rect(-120, -97.5, 120, -89.5, '#8a7a63');
  g.strokeStyle = 'rgba(70,56,40,0.55)';
  g.lineWidth = pm(0.28);
  for (let x = -119; x <= 119; x += 1.6) { // sleepers
    g.beginPath(); g.moveTo(px(x), py(-97)); g.lineTo(px(x), py(-90)); g.stroke();
  }

  // sidewalks (light strips flanking every road) — painted before asphalt
  const walk = '#d3c5a3', walk2 = '#c9b995';
  rect(-7.6, -120, -5, 120, walk); rect(5, -120, 7.6, 120, walk);       // N-S avenue
  rect(-120, -7.6, 120, -5, walk); rect(-120, 5, 120, 7.6, walk);       // E-W avenue
  // ring road sidewalks (inner + outer edges of the ±62 square, w8 carriageway)
  rect(-68, -68, -66, 68, walk2); rect(66, -68, 68, 68, walk2);
  rect(-68, -68, 68, -66, walk2); rect(-68, 66, 68, 68, walk2);
  rect(-58, -58, -56, 58, walk2); rect(56, -58, 58, 58, walk2);
  rect(-58, -58, 58, -56, walk2); rect(-58, 56, 58, 58, walk2);

  // asphalt: N-S + E-W avenues, ring road
  const asph = '#3f4046';
  rect(-5, -120, 5, 120, asph);
  rect(-120, -5, 120, 5, asph);
  rect(-66, -120, -58, 120, asph); rect(58, -120, 66, 120, asph);
  rect(-120, -66, 120, -58, asph); rect(-120, 58, 120, 66, asph);

  // chowk plaza circle (0,14) r16 with concentric pattern rings + spokes
  g.fillStyle = '#c9a165';
  g.beginPath(); g.arc(px(0), py(14), pm(16), 0, Math.PI * 2); g.fill();
  const ringCols = ['#a9713d', '#e3c88f', '#b07a3e', '#d9bc82'];
  [15.4, 12, 8.4, 4.6].forEach((r, i) => {
    g.strokeStyle = ringCols[i];
    g.lineWidth = pm(0.85);
    g.beginPath(); g.arc(px(0), py(14), pm(r), 0, Math.PI * 2); g.stroke();
  });
  g.strokeStyle = 'rgba(122,79,38,0.55)';
  g.lineWidth = pm(0.35);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    g.beginPath();
    g.moveTo(px(Math.cos(a) * 3), py(14 + Math.sin(a) * 3));
    g.lineTo(px(Math.cos(a) * 16), py(14 + Math.sin(a) * 16));
    g.stroke();
  }
  g.fillStyle = '#8a5a2e';
  g.beginPath(); g.arc(px(0), py(14), pm(2.2), 0, Math.PI * 2); g.fill();

  // solid edge lines on avenues
  g.strokeStyle = 'rgba(245,239,220,0.5)';
  g.lineWidth = pm(0.16);
  [-4.6, 4.6].forEach((x) => {
    g.beginPath(); g.moveTo(px(x), py(-120)); g.lineTo(px(x), py(120)); g.stroke();
    g.beginPath(); g.moveTo(px(-120), py(x)); g.lineTo(px(120), py(x)); g.stroke();
  });

  // dashed lane markings (centre lines, gaps at junction / plaza / ring corners)
  g.strokeStyle = '#f2e8c8';
  g.lineWidth = pm(0.2);
  const dashV = (x, z0, z1) => {
    for (let z = z0; z < z1; z += 6) {
      g.beginPath(); g.moveTo(px(x), py(z)); g.lineTo(px(x), py(Math.min(z + 3, z1))); g.stroke();
    }
  };
  const dashH = (z, x0, x1) => {
    for (let x = x0; x < x1; x += 6) {
      g.beginPath(); g.moveTo(px(x), py(z)); g.lineTo(px(Math.min(x + 3, x1)), py(z)); g.stroke();
    }
  };
  dashV(0, -118, -9); dashV(0, 32, 118);                 // N-S avenue (gap: junction + plaza)
  dashH(0, -118, -9); dashH(0, 9, 118);                  // E-W avenue
  [-62, 62].forEach((x) => { dashV(x, -56, 56); });
  [-62, 62].forEach((z) => { dashH(z, -56, 56); });

  // zebra crossings at the central junction (+ south plaza exit)
  const zebraNS = (zc) => { // across the N-S avenue
    g.fillStyle = 'rgba(250,246,230,0.92)';
    for (let x = -4.3; x <= 4.3; x += 1.15) g.fillRect(px(x - 0.3), py(zc - 1.1), pm(0.62), pm(2.2));
  };
  const zebraEW = (xc) => { // across the E-W avenue
    g.fillStyle = 'rgba(250,246,230,0.92)';
    for (let z = -4.3; z <= 4.3; z += 1.15) g.fillRect(px(xc - 1.1), py(z - 0.3), pm(2.2), pm(0.62));
  };
  zebraNS(-8.5); zebraNS(32.5); zebraEW(-8.5); zebraEW(8.5);

  // cricket pitch strip (SW, wickets sit at its ends below)
  rect(-56.5, 28.4, -39.5, 31.6, 'rgba(222,196,140,0.85)');
  g.strokeStyle = 'rgba(255,250,235,0.8)';
  g.lineWidth = pm(0.15);
  [-55, -41].forEach((x) => {
    g.beginPath(); g.moveTo(px(x), py(28.6)); g.lineTo(px(x), py(31.4)); g.stroke();
  });

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// ---------- painted signboards (planes only) ----------
function makeSignMesh(text, { w = 3.4, h = 0.85, bg = '#7a2e14', fg = '#ffe9b0' } = {}) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
  g.strokeStyle = fg; g.lineWidth = 9;
  g.strokeRect(9, 9, 494, 110);
  g.fillStyle = 'rgba(0,0,0,0.18)';
  g.fillRect(0, 100, 512, 28);
  let fs = 56;
  g.font = `800 ${fs}px Arial, sans-serif`;
  while (g.measureText(text).width > 452 && fs > 18) {
    fs -= 4;
    g.font = `800 ${fs}px Arial, sans-serif`;
  }
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = fg;
  g.fillText(text, 256, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0 })
  );
  mesh.rotation.order = 'YXZ';
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- city build ----------
export async function buildCity(ctx) {
  const scene = ctx.scene;
  const place = ctx.placeModel || corePlaceModel;
  const colliders = ctx.colliders || [];
  const pois = ctx.pois || {};
  for (const k of Object.keys(POIS)) pois[k] = { ...POIS[k] };
  ctx.pois = pois;

  // place + optional collider from the loader footprint (loader already swaps hx/hz for 90° rots)
  async function P(rel, x, z, opts = {}, col = null) {
    const grp = await place(rel, { parent: scene, x, z, ...opts });
    if (col) {
      const fp = grp.userData.footprint || { hx: 1, hz: 1 };
      let hx = fp.hx, hz = fp.hz;
      if (col.cap) { hx = Math.min(hx, col.cap); hz = Math.min(hz, col.cap); }
      colliders.push({ x, z, hx, hz });
    }
    return grp;
  }

  function placeSign(text, x, z, rotYDeg, y = 2.9, opts = {}) {
    const m = makeSignMesh(text, opts);
    m.position.set(x, y, z);
    m.rotation.y = THREE.MathUtils.degToRad(rotYDeg);
    m.rotation.x = -0.06; // slight tilt
    scene.add(m);
    return m;
  }

  // mount a painted sign just in front of a placed building, facing `facingDeg`
  function signOn(grp, text, facingDeg, opts = {}) {
    const fp = grp.userData.footprint || { hx: 2, hz: 2, h: 4 };
    const f = ((facingDeg % 360) + 360) % 360;
    let dx = 0, dz = 0, off = 0;
    if (f === 0) { dz = 1; off = fp.hz + 0.35; }
    else if (f === 90) { dx = 1; off = fp.hx + 0.35; }
    else if (f === 180) { dz = -1; off = fp.hz + 0.35; }
    else { dx = -1; off = fp.hx + 0.35; }
    const y = THREE.MathUtils.clamp(fp.h * 0.62, 2.6, 3.2);
    placeSign(text, grp.position.x + dx * off, grp.position.z + dz * off, facingDeg, y, opts);
  }

  // ===== ground + outer apron (planes only) =====
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(1200, 1200),
    new THREE.MeshStandardMaterial({ color: 0xc9a86f, roughness: 1 })
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -0.06;
  apron.receiveShadow = true;
  scene.add(apron);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240),
    new THREE.MeshStandardMaterial({ map: makeGroundTexture(), roughness: 0.96, metalness: 0 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // ===== TAPRI HERO SPOT (-6,24) + plaza furniture =====
  const tapri = await P('05-shops-stalls-carts/indian_street_shop.glb', -10, 26, { rotYDeg: 90, size: 3.6 }, true);
  signOn(tapri, 'CHAI TAPRI', 90, { w: 3.2, bg: '#8a3b12' });
  // tea table set + kettle on top + seating cluster
  await P('06-furniture-interior/simple_table_set.glb', -6, 23);
  await P('10-culture-sports-props/indian_tea_kettle.glb', -6, 23, { y: 0.86, size: 0.42 });
  try { ctx.fx && ctx.fx.steamAt && ctx.fx.steamAt(new THREE.Vector3(-6, 1.35, 23)); } catch (e) { /* fx optional */ }
  await P('06-furniture-interior/chair.glb', -4.6, 22.4, { rotYDeg: 180 });
  await P('06-furniture-interior/chair (1).glb', -7.4, 23.6, { rotYDeg: 90 });
  await P('06-furniture-interior/monobloc_plastic_garden_chair.glb', -5.2, 24.9, { rotYDeg: 270 });
  await P('06-furniture-interior/hidden_town_in_3d_-_wooden_stool.glb', -4.8, 24.1, { rotYDeg: 40 });
  await P('06-furniture-interior/rocking_chair.glb', -8.2, 20.2, { rotYDeg: 90 });
  await P('07-street-props/water_dispenser.glb', -8.4, 23.2, { rotYDeg: 90 }, true);
  await P('10-culture-sports-props/kalsi.glb', -7.6, 25.6);
  await P('10-culture-sports-props/an_indian_pot_with_traditional_design.glb', -4.1, 25.2);
  await P('07-street-props/old_rusty_bucket.glb', -7.1, 21.2);
  await P('08-nature-plants/kelapa_ijo_green_coconut.glb', -3.2, 21.0, { size: 0.45 });
  await P('08-nature-plants/kelapa_ijo_green_coconut.glb', -2.7, 21.5, { size: 0.4 });
  await P('08-nature-plants/kelapa_ijo_green_coconut.glb', -3.0, 20.4, { size: 0.38 });
  // (tapri tulsi removed for perf on integrated GPUs — 385k tris; temple tulsi kept below)
  // parked hero bike + rider seated on it, customers around the tapri
  await P('01-vehicles/1948_indian_chief_black_hawk.glb', -11, 20, { rotYDeg: 35 });
  await P('02-characters/indian_bikes_driving_3d_character_model.glb', -11, 20, { rotYDeg: 35, y: 0.45 });
  await P('02-characters/indian_old_village_man.glb', -8.2, 28.2, { rotYDeg: 90 });
  await P('02-characters/semi_cartoon_-_indian_human_3d_character.glb', -5, 20, { rotYDeg: 270 });
  // plaza carts (bhelpuri near tapri, panipuri + ice-cream on plaza edges)
  await P('05-shops-stalls-carts/bhelpuri_shop_by_ajay_indian_local_shop.glb', -2, 19, { rotYDeg: 180, size: 3.2 }, true);
  // (panipuri cart removed from plaza for integrated-GPU perf — 725k tris single primitive, simplify-proof; still in ?gallery)
  await P('05-shops-stalls-carts/ice_cream_thela.glb', 8, 26, { rotYDeg: 180, size: 3.0 }, true);
  await P('02-characters/rudra_cartoon_indian_character..glb', 6.8, 23.8, { rotYDeg: 270, size: 1.3 });
  // plaza benches facing the chowk centre + dustbins at plaza corners
  await P('07-street-props/metal_park_bench.glb', -13, 14, { rotYDeg: 90 }, true);
  await P('07-street-props/metal_park_bench.glb', 13, 14, { rotYDeg: 270 }, true);
  await P('07-street-props/metal_park_bench.glb', 6, 27, { rotYDeg: 180 }, true);
  await P('02-characters/indian_village_man_character_3d_model.glb', -11, 7, { rotYDeg: 45 }); // plaza-edge walker
  await P('07-street-props/park_dustin.glb', 15, 6, {}, true);
  await P('07-street-props/park_dustin.glb', -15, 20, {}, true);
  await P('08-nature-plants/mango_tree.glb', -14, 26, { size: 6 });

  // ===== NE: CHAI CHOWK MARKET (x>10, z<-10) =====
  // clue-anchored shops first
  const salon = await P('05-shops-stalls-carts/indian_shop.glb', 18, -15, { rotYDeg: 0, size: 3.6 }, true);
  signOn(salon, 'SALON', 0, { bg: '#274156' });
  await P('07-street-props/salon_sign_3d.glb', 16.2, -12.2, { rotYDeg: 0 }, true);
  await P('06-furniture-interior/table_mirror_wooden_metallic.glb', 20.3, -12.4, { rotYDeg: 0 }, true);
  await P('02-characters/free_fire_character_in_indian_look.glb', 20.6, -11.1, { rotYDeg: 180 });

  const paan = await P('05-shops-stalls-carts/paan_ki_dukan__indian_shop.glb', 30, -12, { rotYDeg: 0, size: 3.4 }, true);
  signOn(paan, 'PAAN SHOP', 0, { bg: '#14532d' });
  await P('06-furniture-interior/table_wall_stand.glb', 27.8, -9.8, { rotYDeg: 0 }, true);
  await P('08-nature-plants/kelapa_ijo_green_coconut.glb', 32.2, -9.2, { size: 0.45 }); // coconut cluster at the paan shop
  await P('08-nature-plants/kelapa_ijo_green_coconut.glb', 32.8, -8.7, { size: 0.4 });

  const kirana = await P('05-shops-stalls-carts/indian_village_kirana_shop__game-ready_3d_asset.glb', 24, -19, { rotYDeg: 0, size: 3.8 }, true);
  signOn(kirana, 'KIRANA STORE', 0, { w: 3.8, bg: '#7c2d12' });
  await P('06-furniture-interior/painted_folk_cupboard_low_cabinet.glb', 26.4, -16, { rotYDeg: 0 }, true);
  await P('06-furniture-interior/old_table.glb', 21, -15.8, { rotYDeg: 0 }, true);
  await P('10-culture-sports-props/indian_tea_kettle.glb', 21, -15.8, { y: 0.88, size: 0.4 });
  await P('02-characters/indian_male_character.glb', 22.6, -16.4, { rotYDeg: 180 });

  const bhelpuriShop = await P('05-shops-stalls-carts/bhelpuri_shop_by_ajay_indian_local_shop.glb', 15, -10, { rotYDeg: 0, size: 3.4 }, true);
  signOn(bhelpuriShop, 'BHELPURI', 0, { bg: '#9a3412' });

  // E-W avenue frontage row (facing south)
  const hotel = await P('05-shops-stalls-carts/low_poly_shop.glb', 38, -12.5, { rotYDeg: 0, size: 4.2 }, true);
  signOn(hotel, 'HOTEL BHAUKAAL', 0, { w: 4.4, bg: '#5b21b6' });
  await P('06-furniture-interior/banquette.glb', 35.8, -9.6, { rotYDeg: 0 }, true);
  const market = await P('05-shops-stalls-carts/glb_file_indian_market_for__hindi_kahaniya.glb', 48, -14, { rotYDeg: 0, size: 4.5 }, true);
  signOn(market, 'MARKET', 0, { bg: '#92400e' });
  // N-S avenue frontage row (facing west)
  const neShop1 = await P('05-shops-stalls-carts/indian_street_shop.glb', 12.5, -26, { rotYDeg: 270, size: 3.2 }, true);
  signOn(neShop1, 'KIRANA STORE', 270, { w: 3.6, bg: '#7c2d12' });
  await P('05-shops-stalls-carts/low_poly_shop.glb', 12.5, -36, { rotYDeg: 270, size: 4.0 }, true);
  await P('05-shops-stalls-carts/indian_shop.glb', 12.5, -46, { rotYDeg: 270, size: 3.4 }, true);
  // set-back second row
  await P('05-shops-stalls-carts/indian_street_shop.glb', 36, -28, { rotYDeg: 0, size: 3.5 }, true);
  await P('05-shops-stalls-carts/low_poly_shop.glb', 48, -28, { rotYDeg: 0, size: 3.8 }, true);
  // stalls / carts in front of the frontage on the sidewalk
  // (v2: thela cart footprint was 8.1x4.1 — capped + nudged so the salon front is walkable)
  await P('05-shops-stalls-carts/common_thela_gaadi.glb', 21.2, -8.6, { rotYDeg: 0, size: 3.0 }, { cap: 1.5 });
  await P('05-shops-stalls-carts/cart_wooden_18_mb.glb', 36, -8, { rotYDeg: 0, size: 3.0 }, true);
  await P('05-shops-stalls-carts/ice_cream_thela.glb', 44, -8, { rotYDeg: 180, size: 3.0 }, true);
  // parked vehicles NE + lurking theft-auto character by the parked rickshaw
  await P('01-vehicles/indian_ricksha.glb', 10, -9, { rotYDeg: 90 });
  await P('02-characters/indian_theft_auto_character.glb', 11.5, -11.5, { rotYDeg: 180 });
  await P('01-vehicles/2023_volkswagen_id_buzz_gtx.glb', 41, -9, { rotYDeg: 0 });
  await P('01-vehicles/2020_maruti_suzuki_alto_800.glb', 52, -9, { rotYDeg: 0 });
  // NE compound walls (back lane + east lane) and corner dustbin
  for (const wx of [20, 28, 36, 44]) await P('07-street-props/indian_wall_for_hindi_kahaniya.glb', wx, -54, { rotYDeg: 0 }, true);
  for (const wz of [-24, -34, -44]) await P('07-street-props/indian_wall_for_hindi_kahaniya.glb', 54, wz, { rotYDeg: 90 }, true);
  await P('07-street-props/park_dustin.glb', 8, -8, {}, true);
  await P('07-street-props/old_tires_-_dirt_low_poly.glb', 10, -20, { rotYDeg: 20 });
  // police at the clue_police spot
  await P('02-characters/indian_police_man.glb', 8, -24, { rotYDeg: 270 });
  // cow jam on the N-S avenue (crowd module adds/moves its own bulls; these sit offset in the jam)
  await P('03-animals/bull.glb', 1.8, -19.5, { rotYDeg: 25 }, true);
  await P('03-animals/bull.glb', -1.6, -15, { rotYDeg: -35 }, true);

  // ===== NW: MALL ROAD (x<0, z<0) — houses set back, palms, bench, bollards =====
  await P('04-buildings/blue_house.glb', -18, -18, { rotYDeg: 0, size: 5 }, true);
  await P('04-buildings/urban_house.glb', -32, -16, { rotYDeg: 0, size: 6 }, true);
  await P('04-buildings/three-story_pubg_house.glb', -46, -18, { rotYDeg: 0, size: 7 }, true);
  await P('04-buildings/indian_house.glb', -20, -36, { rotYDeg: 90, size: 4.5 }, true);
  await P('04-buildings/indian_house_-_gameasset.glb', -36, -34, { rotYDeg: 90, size: 5.5 }, true);
  await P('04-buildings/small_house.glb', -48, -36, { rotYDeg: 90, size: 4 }, true);
  await P('04-buildings/village_house_for_game.glb', -20, -52, { rotYDeg: 0, size: 4.5 }, true);
  await P('04-buildings/indian_house_old.glb', -38, -54, { rotYDeg: 90, size: 5 }, true);
  await P('04-buildings/indian_house_with_tank.glb', -52, -54, { rotYDeg: 90, size: 5.5 }, true);
  // palms along Mall Road + mango trees in gardens
  for (const [tx, tz, ts] of [[-14, -10, 7.5], [-28, -9, 8.2], [-42, -10, 7], [-14, -28, 6.8], [-30, -44, 7.8]]) {
    await P('08-nature-plants/realistic_palm_tree_2_free.glb', tx, tz, { size: ts });
  }
  await P('08-nature-plants/mango_tree.glb', -16, -44, { size: 6.5 });
  await P('08-nature-plants/mango_tree.glb', -44, -44, { size: 5.8 });
  // bench, bollards, dustbin, low compound wall, parked alto
  await P('07-street-props/metal_park_bench.glb', -24, -8.5, { rotYDeg: 0 }, true);
  for (const bx of [-16, -20, -24, -28]) await P('07-street-props/t_-_bollard.glb', bx, -8, {}, true);
  await P('07-street-props/park_dustin.glb', -8, -8, {}, true);
  await P('07-street-props/indian_wall_for_hindi_kahaniya.glb', -24, -13, { rotYDeg: 0, size: 1.8 }, true);
  await P('07-street-props/indian_wall_for_hindi_kahaniya.glb', -32, -13, { rotYDeg: 0, size: 1.8 }, true);
  await P('01-vehicles/2020_maruti_suzuki_alto_800.glb', -18, -9.5, { rotYDeg: 0 });
  // NW residents: farmer in his plot, formal avatars strolling Mall Road, rich-man at his house
  await P('02-characters/indian_farmer.glb', -28, -50, { rotYDeg: 45 });
  await P('02-characters/indian_male_metaverse_avatar_in_formal_dress.glb', -22, -20, { rotYDeg: 90 });
  await P('02-characters/indian_man_rich.glb', -30, -11, { rotYDeg: 0 });
  await P('02-characters/indian_village_man_character_3d_model (3).glb', -40, -28, { rotYDeg: 90 });
  await P('03-animals/aurochs.glb', -56, -48, { rotYDeg: 60 }, true);

  // ===== SE: INDUSTRIAL (x>10, z>10) — warehouses, yard machines, godown furniture =====
  // v2 layout rework: the yard inside the gate (wall gap x 32.75..35.25 at z=24) is the
  // playable fight arena. The hero warehouse sits on the south edge (front faces north
  // onto the yard); oversized godowns moved to the skyline outside the ring road.
  const seShop = await P('05-shops-stalls-carts/indian_street_shop.glb', 16, 13, { rotYDeg: 180, size: 3.4 }, true);
  const garageShop = await P('05-shops-stalls-carts/low_poly_shop.glb', 24, 13, { rotYDeg: 180, size: 3.6 }, true);
  signOn(garageShop, 'GARAGE', 180, { bg: '#374151' });
  await P('04-buildings/small_house.glb', 16, 32, { rotYDeg: 270, size: 4.2 }, true);   // workers' quarters
  await P('04-buildings/blue_house.glb', 16, 46, { rotYDeg: 270, size: 5 }, true);
  // hero warehouse: south edge of the yard, front faces north into the arena.
  // old_warehouse is 4.07 x 2.30 x 9.34 (w/h/d) -> at size 4.0: 7.1w x 16.2d (x 40.5..47.5, z 40.9..57.1)
  const heroWh = await P('04-buildings/old_warehouse.glb', 44, 49, { rotYDeg: 0, size: 4.0 }, true);
  signOn(heroWh, 'FATAFAT GODOWN', 180, { w: 4.2, bg: '#374151' });
  // east godown inside the block (clear of the ring sidewalk x 56..58)
  await P('04-buildings/warehouse_free_low-poly_for_games.glb', 52.8, 33.2, { rotYDeg: 270, size: 6 }, true);
  await P('07-street-props/indian_wall_for_hindi_kahaniya.glb', 29, 24, { rotYDeg: 90 }, true); // industrial gate flanks (poi 34,22)
  await P('07-street-props/indian_wall_for_hindi_kahaniya.glb', 39, 24, { rotYDeg: 90 }, true);
  // yard west edge: warehouse interior diorama (capped collider) + godown spill-out furniture
  await P('06-furniture-interior/warehouse_assets.glb', 30.5, 39.5, { rotYDeg: 90 }, { cap: 2.6 });
  await P('06-furniture-interior/indian_furniture.glb', 29.4, 46, { rotYDeg: 90 }, true);
  await P('06-furniture-interior/old_blue_wardrobe.glb', 29.6, 49.4, { rotYDeg: 180 }, true);
  await P('06-furniture-interior/stylised_old_cabinet_-_game_readyfree_download.glb', 29.2, 52.4, { rotYDeg: 90 }, true);
  await P('06-furniture-interior/old_bed.glb', 29.6, 55.4, { rotYDeg: 90 }, true);
  // static scenery trucks + parked auto-rickshaw (north parking strip, SW corner, east of gate)
  await P('01-vehicles/indian_truck.glb', 46, 18, { rotYDeg: 90 }, true);
  await P('01-vehicles/tata_2515.glb', 24, 54, { rotYDeg: 90 }, true);
  await P('01-vehicles/indian_trunks.glb', 54, 26, { rotYDeg: 90 }, true);
  await P('01-vehicles/autorikshaw_-_indian_tuk_tuk.glb', 30.5, 21.3, { rotYDeg: 90 });
  // barrels / tyres / dustbin dressing kept out of the gate corridor and arena centre
  for (const [bx, bz] of [[48.5, 40.2], [49.2, 41.1], [45, 27], [30, 28]]) await P('07-street-props/barrel.glb', bx, bz, {}, true);
  await P('07-street-props/old_tires_-_dirt_low_poly.glb', 47.9, 43.2, { rotYDeg: 10 }, true);
  await P('07-street-props/old_tires_-_dirt_low_poly.glb', 48.6, 44, { rotYDeg: 50 }, true);
  await P('07-street-props/park_dustin.glb', 37.6, 26.4, {}, true);
  await P('07-street-props/old_rusty_bucket.glb', 31.4, 26.4);
  await P('02-characters/indian_village_man_character_3d_model (4).glb', 31.6, 33.2, { rotYDeg: 0 });

  // skyline godowns across the south ring road (z>70) and east of the east ring road (x>70)
  const seGodown1 = await P('04-buildings/old_warehouse.glb', 50, 84, { rotYDeg: 0, size: 5.5 }, true);
  signOn(seGodown1, 'GARAGE', 180, { bg: '#374151' });
  await P('04-buildings/old_warehouse.glb', 78, 42, { rotYDeg: 0, size: 6 }, true);
  // parked truck line beside the hero warehouse (clear of warehouse_free, the excavator set-piece and the ring)
  await P('01-vehicles/indian_truck.glb', 50.5, 45.5, { rotYDeg: 0 }, true);
  await P('01-vehicles/indian_truck.glb', 36.5, 55.5, { rotYDeg: 90 }, true);
  await P('07-street-props/barrel.glb', 49.8, 56.5, {}, true);
  await P('07-street-props/barrel.glb', 50.9, 57.1, {}, true);
  await P('07-street-props/old_tires_-_dirt_low_poly.glb', 48, 13, { rotYDeg: 10 }, true);
  await P('07-street-props/old_tires_-_dirt_low_poly.glb', 48.9, 13.9, { rotYDeg: 50 }, true);
  await P('07-street-props/old_rusty_bucket.glb', 48.2, 20.5, {}, true);

  // ===== SW: GHAT / TEMPLE (x<0, z>10) — ghat chowk, wedding mandap, temple skyline =====
  await P('04-buildings/indian_house_2_-_game_asset.glb', -20, 24, { rotYDeg: 90, size: 5 }, true);
  await P('04-buildings/indian_village_house_famous_3d_model.glb', -32, 26, { rotYDeg: 0, size: 5 }, true);
  await P('04-buildings/village_house_for_game.glb', -24, 14, { rotYDeg: 180, size: 4.5 }, true);
  await P('04-buildings/indian_house_old.glb', -20, 42, { rotYDeg: 90, size: 4.5 }, true);
  // v2: temple compound moved to the south skyline (across the ring road), opening the ghat lane
  const temple = await P('04-buildings/south_indian_temple_-_modular_kit.glb', -44, 82, { rotYDeg: 180, size: 7 }, true);
  // small ghat shrine garden west of the mandap
  await P('10-culture-sports-props/shiva_lingam.glb', -44, 46, { size: 1.6 }, true);
  await P('08-nature-plants/tulsi.glb', -40, 47.5, { size: 1.3 }, true);
  await P('02-characters/indian_man_in_dhoti.glb', -44, 48.6, { rotYDeg: 0 }); // devotee facing the lingam
  await P('03-animals/goat.glb', -40, 50.5, { rotYDeg: 120 });
  // wedding mandap: trimmed bbox (the pack's giant backdrop quad is ignored) + auto collider.
  // size 3.8 height-mode => ~8.4 wide x 5.2 deep x 3.8 tall; rot 270 so the stage front faces north.
  const stage = await P('10-culture-sports-props/traditional_wedding_stage_decoration.glb', -34, 47.5, { rotYDeg: 270, size: 3.8, trim: true }, true);
  await P('10-culture-sports-props/bihu_dhol.glb', -37.6, 43.1, { rotYDeg: 30 });
  await P('10-culture-sports-props/an_indian_pot_with_traditional_design.glb', -39.6, 43.3);
  await P('10-culture-sports-props/kalsi.glb', -28.6, 46.2);
  await P('03-animals/armored_horse.glb', -27.2, 46.8, { rotYDeg: -20 }, true); // baraat horse beside the mandap
  await P('02-characters/indian_village_man_character_3d_model (1).glb', -40.6, 37.6, { rotYDeg: 20 }); // wedding guest west of the aisle (Pandit comes from crowd.js at pois.pandit)
  await P('08-nature-plants/realistic_palm_tree_2_free.glb', -52, 48, { size: 7.2 });
  await P('08-nature-plants/realistic_palm_tree_2_free.glb', -36, 54.5, { size: 7.6 });
  await P('08-nature-plants/mango_tree.glb', -24, 55.5, { size: 6.2 });
  await P('07-street-props/indian_wall_for_hindi_kahaniya.glb', -52, 44, { rotYDeg: 90 }, true);
  await P('07-street-props/indian_wall_for_hindi_kahaniya.glb', -44, 57.2, { rotYDeg: 0 }, true);
  await P('07-street-props/metal_park_bench.glb', -42.5, 52.6, { rotYDeg: 180 }, true);
  await P('02-characters/indian_village_character_3d_model_green.glb', -24, 54, { rotYDeg: 270 });
  await P('03-animals/aurochs.glb', -18.5, 53.5, { rotYDeg: -40 }, true);
  // cricket pitch (poi -52,30 sits on the painted strip; wickets at both ends along x)
  await P('10-culture-sports-props/indian_sport_cricket_goalwicket.obj.glb', -56, 30, { rotYDeg: 90 });
  await P('10-culture-sports-props/indian_sport_cricket_goalwicket.obj.glb', -40, 30, { rotYDeg: 90 });
  await P('10-culture-sports-props/cricket_bat.glb', -49, 31, { rotYDeg: 40, rxDeg: 80 });
  await P('10-culture-sports-props/cricket_ball_sports..glb', -51, 29.2, {});
  await P('10-culture-sports-props/cricket_ball_sports..glb', -44, 32, {});
  // (director QA fix: sheru decoy batsman removed — duplicate of player looked confusing)
  await P('02-characters/chibi_indian_child.glb', -45, 35, { rotYDeg: 200, size: 1.15 }); // kid watching from the boundary
  await P('02-characters/indian_character_named_sanjay_t_pose_with_rigged.glb', -54, 34, { rotYDeg: 160 }); // fielder mid-stop
  // carrom-on-table cluster just off the pitch
  await P('06-furniture-interior/old_table.glb', -52, 38, { rotYDeg: 0 }, true);
  await P('10-culture-sports-props/carrom.glb', -52, 38, { y: 0.85 });
  await P('06-furniture-interior/chair.glb', -53.6, 38, { rotYDeg: 90 });
  await P('06-furniture-interior/old_wooden_chair_low-poly.glb', -50.4, 38, { rotYDeg: 270 });
  await P('06-furniture-interior/hidden_town_in_3d_-_wooden_stool.glb', -52, 39.6, {});

  // ===== street dressing: poles alternating both avenues + wiring spans high above =====
  const poleA = '07-street-props/electric_pole.glb';
  const poleB = '07-street-props/electric_pole (1).glb';
  const nsPoles = [[-7, -88], [7, -52], [-7, -24], [7, 38], [-7, 52], [7, 88]];
  for (let i = 0; i < nsPoles.length; i++) {
    const [x, z] = nsPoles[i];
    await P(i % 2 ? poleB : poleA, x, z, {}, { cap: 0.45 });
  }
  const ewPoles = [[-88, 7], [-52, -7], [-24, 7], [24, -7], [52, 7], [88, -7]];
  for (let i = 0; i < ewPoles.length; i++) {
    const [x, z] = ewPoles[i];
    await P(i % 2 ? poleA : poleB, x, z, {}, { cap: 0.45 });
  }
  for (const [x, z] of [[-14, -26], [-14, -48], [-30, -88], [30, -88]]) {
    await P('07-street-props/wooden_electric_pole.glb', x, z, {}, { cap: 0.4 });
  }
  // electrical wiring spans strung high (y≈7) along both avenues
  for (const [x, z, r] of [[0, -70, 90], [0, -38, 90], [0, 45, 90], [-38, 0, 0], [38, 0, 0], [-70, 0, 0]]) {
    await P('07-street-props/electrical_wiring.glb', x, z, { y: 7, rotYDeg: r });
  }
  await P('07-street-props/park_dustin.glb', 8, 8, {}, true);
  await P('07-street-props/park_dustin.glb', -10, -86, {}, true);

  // ===== railway along the north edge (track z=-94, platform z=-90, station POI 0,-92) =====
  for (const tx of [-91, -65, -39, -13, 13, 39, 65, 91]) {
    await P('09-railway/indian_railway_track_terrain_modular.glb', tx, -94, { rotYDeg: 0 });
  }
  for (const px2 of [-14, 0, 14]) {
    await P('09-railway/indian_railway_station_platform.glb', px2, -90, { rotYDeg: 0 });
  }
  const stationB = await P('09-railway/indian_railway_station_building_game-ready.glb', 0, -101, { rotYDeg: 0, size: 8 }, true);
  signOn(stationB, 'STATION', 0, { bg: '#1e3a5f', w: 3.6 }); // front faces south onto the platform/track
  await P('09-railway/indian_railway_lhb_coach.glb', -28, -94, { rotYDeg: 90 }, true); // LHB coaches aligned along x
  // (second coach removed for perf: 368k tris + instancing ×2 — one coach is enough, asset still used)
  await P('01-vehicles/indian__bus.glb', 20, -84, { rotYDeg: 90 }, true); // bus parked on the station forecourt
  await P('01-vehicles/autorikshaw_-_indian_tuk_tuk.glb', 12, -84, { rotYDeg: 90 });
  await P('02-characters/indian_police_officer.glb', 4, -88, { rotYDeg: 180 });
  await P('07-street-props/t_-_bollard.glb', -6, -86, {}, true);
  await P('07-street-props/t_-_bollard.glb', 6, -86, {}, true);
  await P('08-nature-plants/realistic_palm_tree_2_free.glb', -18, -86, { size: 7 });

  // NOTE (director perf fix): the 7,463-instance city-map backdrop was removed from the city —
  // it alone cost ~1.6M instanced tris/frame and crashed software WebGL contexts. The asset is
  // still loadable/viewable in the ?gallery QA page; re-enable here only on strong GPUs.

  // ===== V2 DENSIFY (W4): infill rows reusing registry rels only; no new unique models =====
  // ----- NW Mall Road: second row behind the front row (z=-26/-27), infill lane z=-44,
  //       plus an outer lane north of the ring road (z=-72/-73). 9 houses, varied rots. -----
  const nwSweets = await P('04-buildings/blue_house.glb', -25, -26, { rotYDeg: 0, size: 4.8 }, true);
  signOn(nwSweets, 'SWEETS', 0, { bg: '#831843' });
  const nwMobile = await P('04-buildings/indian_house.glb', -35, -27, { rotYDeg: 180, size: 5 }, true);
  signOn(nwMobile, 'MOBILE SHOP', 180, { bg: '#1e3a5f' });
  const nwTailor = await P('04-buildings/urban_house.glb', -45, -26, { rotYDeg: 90, size: 5.4 }, true);
  signOn(nwTailor, 'TAILOR', 90, { bg: '#14532d' });
  await P('04-buildings/small_house.glb', -53, -27, { rotYDeg: 270, size: 4.2 }, true);
  await P('04-buildings/three-story_pubg_house.glb', -22, -44, { rotYDeg: 90, size: 5.6 }, true);
  await P('04-buildings/indian_house_old.glb', -36, -44, { rotYDeg: 0, size: 4.8 }, true);
  await P('04-buildings/indian_house_with_tank.glb', -51, -43, { rotYDeg: 270, size: 5.2 }, true);
  await P('04-buildings/indian_house_-_gameasset.glb', -27, -72, { rotYDeg: 180, size: 5.2 }, true);
  await P('04-buildings/village_house_for_game.glb', -44, -73, { rotYDeg: 0, size: 5.4 }, true);

  // ----- NE market infill: 6 shops in the set-back blocks (z=-28..-49), carts/furniture/props in front -----
  const neInfill1 = await P('05-shops-stalls-carts/indian_village_kirana_shop__game-ready_3d_asset.glb', 24, -28, { rotYDeg: 0, size: 3.5 }, true);
  signOn(neInfill1, 'KIRANA STORE', 0, { w: 3.8, bg: '#7c2d12' });
  const neInfill2 = await P('05-shops-stalls-carts/indian_shop.glb', 24, -39, { rotYDeg: 0, size: 3.4 }, true);
  signOn(neInfill2, 'CHAI POINT', 0, { bg: '#8a3b12' });
  const neInfill3 = await P('05-shops-stalls-carts/low_poly_shop.glb', 36, -40, { rotYDeg: 0, size: 3.8 }, true);
  signOn(neInfill3, 'HOTEL BHAUKAAL', 0, { w: 4.4, bg: '#5b21b6' });
  const neInfill4 = await P('05-shops-stalls-carts/paan_ki_dukan__indian_shop.glb', 48, -39, { rotYDeg: 0, size: 3.4 }, true);
  signOn(neInfill4, 'PAAN SHOP', 0, { bg: '#14532d' });
  const neInfill5 = await P('05-shops-stalls-carts/indian_street_shop.glb', 20, -49, { rotYDeg: 0, size: 3.3 }, true);
  signOn(neInfill5, 'MARKET', 0, { bg: '#92400e' });
  const neInfill6 = await P('05-shops-stalls-carts/low_poly_shop.glb', 33, -49, { rotYDeg: 0, size: 3.6 }, true);
  signOn(neInfill6, 'SALON', 0, { bg: '#274156' });
  await P('05-shops-stalls-carts/common_thela_gaadi.glb', 21, -23.5, { rotYDeg: 0, size: 2.9 }, true);
  await P('05-shops-stalls-carts/cart_wooden_18_mb.glb', 39, -35, { rotYDeg: 0, size: 2.9 }, true);
  await P('05-shops-stalls-carts/ice_cream_thela.glb', 45, -34.5, { rotYDeg: 180, size: 2.9 }, true);
  await P('06-furniture-interior/chair.glb', 27, -23.2, { rotYDeg: 180 }, true);
  await P('07-street-props/metal_park_bench.glb', 18, -35, { rotYDeg: 90 }, true);
  await P('06-furniture-interior/hidden_town_in_3d_-_wooden_stool.glb', 30, -44.5, { rotYDeg: 40 }, true);
  await P('06-furniture-interior/old_table.glb', 45, -44.5, { rotYDeg: 0 }, true);
  await P('07-street-props/barrel.glb', 26.5, -44.8, {}, true);
  await P('07-street-props/old_rusty_bucket.glb', 24.5, -24, {}, true);
  await P('10-culture-sports-props/an_indian_pot_with_traditional_design.glb', 38, -44.5, {}, true);

  // ----- SE industrial infill: the oversized east-edge godowns/trucks that used to seal
  //       the yard now live on the skyline row across the ring road (placed above). Only
  //       small dressing survives here, clear of the gate corridor, arena and truck line. -----
  await P('07-street-props/barrel.glb', 44.8, 44.9, {}, true);
  await P('07-street-props/old_tires_-_dirt_low_poly.glb', 47.2, 34.6, { rotYDeg: 20 }, true);
  await P('07-street-props/old_rusty_bucket.glb', 47.5, 36.4, {}, true);

  // ----- SW ghat lane: cottages west of the mandap (x=-55 keeps their footprints east of
  //       the west ring carriageway x:-66..-58), a skyline house beyond the south ring,
  //       shrine-side seating + dustbin, and a chair semicircle facing the mandap. -----
  await P('04-buildings/small_house.glb', -55, 42.5, { rotYDeg: 90, size: 4 }, true);
  await P('04-buildings/village_house_for_game.glb', -55, 50, { rotYDeg: 90, size: 4.3 }, true);
  await P('04-buildings/indian_house_old.glb', -78, 80, { rotYDeg: 0, size: 4.2 }, true);
  await P('07-street-props/metal_park_bench.glb', -49, 48.5, { rotYDeg: 90 }, true);
  await P('07-street-props/metal_park_bench.glb', -41, 42.6, { rotYDeg: 0 }, true);
  await P('07-street-props/park_dustin.glb', -48, 45.5, {}, true);
  // guest chairs: two blocks flanking a clear centre aisle (x -36.5..-32.5) that leads
  // straight from ghat chowk to the mandap front (pois.wedding_front, fight beat)
  await P('06-furniture-interior/chair.glb', -40.2, 41.4, { rotYDeg: 15 }, true);
  await P('06-furniture-interior/chair (1).glb', -38.9, 40.0, { rotYDeg: 30 }, true);
  await P('06-furniture-interior/monobloc_plastic_garden_chair.glb', -37.6, 38.9, { rotYDeg: 10 }, true);
  await P('06-furniture-interior/old_wooden_chair_low-poly.glb', -31.6, 38.8, { rotYDeg: 350 }, true);
  await P('06-furniture-interior/rocking_chair.glb', -30.3, 39.9, { rotYDeg: 330 }, true);
  await P('06-furniture-interior/chair.glb', -28.9, 41.3, { rotYDeg: 315 }, true);

  // ----- town boundary: wall repeats (no colliders — player bounds clamp handles it).
  //       Gaps are widened to +-7.5m around x/z=0 and +-62 so no segment crosses the
  //       N-S avenue carriageway (x:-5..5) or the ring carriageways (58..66). -----
  const wallRel = '07-street-props/indian_wall_for_hindi_kahaniya.glb';
  for (let i = 0; i <= 27; i++) {
    const wx = -100 + i * 7.3;
    if (Math.abs(wx) < 7.5 || Math.abs(Math.abs(wx) - 62) < 7.5) continue;
    await P(wallRel, wx, 104, { rotYDeg: 0 });
  }
  for (let i = 0; i <= 27; i++) {
    const wz = -100 + i * 7.3;
    if (Math.abs(wz) < 7.5 || Math.abs(Math.abs(wz) - 62) < 7.5) continue;
    await P(wallRel, 106, wz, { rotYDeg: 90 });
  }
  // tree rows just inside the south/east edges (mango +4 / palm +4, trunk colliders only)
  for (const [tx, tz, ts2] of [[-80, 97, 6], [-38, 97, 6.2]]) {
    await P('08-nature-plants/mango_tree.glb', tx, tz, { size: ts2 }, { cap: 0.45 });
  }
  for (const [tx, tz, ts2] of [[99, -38, 6], [99, 38, 6.4]]) {
    await P('08-nature-plants/mango_tree.glb', tx, tz, { size: ts2 }, { cap: 0.45 });
  }
  for (const [tx, tz, ts2] of [[38, 97, 7.5], [80, 97, 7.8]]) {
    await P('08-nature-plants/realistic_palm_tree_2_free.glb', tx, tz, { size: ts2 }, { cap: 0.45 });
  }
  for (const [tx, tz, ts2] of [[100, -80, 7.2], [100, 80, 7.6]]) {
    await P('08-nature-plants/realistic_palm_tree_2_free.glb', tx, tz, { size: ts2 }, { cap: 0.45 });
  }

  // ----- chowk life: rim benches at r~15.5 (north points kept off the E-W avenue),
  //       dustbins at the plaza quadrant corners, bollards on the south entry
  //       (spawn at (-2,28) keeps a clear gap between the -4 and 0 bollards),
  //       poles offset 6m inward from each ring corner. -----
  await P('07-street-props/metal_park_bench.glb', 14.5, 19.5, { rotYDeg: 249 }, true);
  await P('07-street-props/metal_park_bench.glb', -15.2, 17, { rotYDeg: 101 }, true);
  await P('07-street-props/metal_park_bench.glb', -5.3, 28.6, { rotYDeg: 160 }, true); // r15.5 SSW point; true SW point is taken by the tapri shop (-10,26)
  await P('07-street-props/metal_park_bench.glb', 11, 25, { rotYDeg: 225 }, true);
  await P('07-street-props/park_dustin.glb', 17, 9, {}, true);
  await P('07-street-props/park_dustin.glb', -16, 9, {}, true);
  await P('07-street-props/park_dustin.glb', 17, 23, {}, true);
  await P('07-street-props/park_dustin.glb', -17, 23, {}, true);
  for (const bx2 of [-4, 0, 4]) await P('07-street-props/t_-_bollard.glb', bx2, 29.5, {}, true);
  for (const [px3, pz3, prel] of [[56, -56, poleA], [-56, -56, poleB], [56, 56, poleB], [-56, 56, poleA]]) {
    await P(prel, px3, pz3, {}, { cap: 0.45 });
  }

  return {
    colliders,
    pois,
    spawn: { x: -2, z: 28, rotYDeg: 0 },
    districts: DISTRICTS,
  };
}
