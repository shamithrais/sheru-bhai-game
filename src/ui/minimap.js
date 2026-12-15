// Top-down 240x240m minimap. World: x east+, z south+ (north = -z).
// Canvas mapping: mx=(x+120)/240*W, my=(z+120)/240*H  (so world +z is canvas DOWN).

const WORLD_HALF = 120;
const WORLD_SIZE = 240;

export const DEFAULT_POIS = {
  tapri: { x: -6, z: 24 },
  chintu: { x: -4, z: 22 },
  clue_salon: { x: 18, z: -16 },
  clue_paan: { x: 30, z: -6 },
  clue_police: { x: 8, z: -24 },
  delivery_kirana: { x: 24, z: -20 },
  delivery_bhelpuri: { x: 14, z: -2 },
  cow_jam: { x: 0, z: -18 },
  mall_road: { x: -34, z: -30 },
  industrial_gate: { x: 34, z: 22 },
  warehouse: { x: 38, z: 30 },
  boss_arena: { x: 46, z: 40 },
  temple: { x: -44, z: 52 },
  wedding_stage: { x: -36, z: 44 },
  cricket: { x: -52, z: 30 },
  station: { x: 0, z: -92 },
};

// Faint district tints (world rects). Labels only drawn on the big phone map.
const DISTRICTS = [
  { x1: 10, z1: -120, x2: 120, z2: -10, fill: 'rgba(255,159,28,0.08)', label: 'CHAI CHOWK', lx: 64, lz: -66 },
  { x1: -120, z1: -120, x2: 0, z2: 0, fill: 'rgba(14,124,134,0.13)', label: 'MALL ROAD', lx: -62, lz: -66 },
  { x1: 10, z1: 10, x2: 120, z2: 120, fill: 'rgba(160,160,160,0.09)', label: 'INDUSTRIAL', lx: 64, lz: 66 },
  { x1: -120, z1: 10, x2: 0, z2: 120, fill: 'rgba(64,160,90,0.09)', label: 'GHAT · MANDIR', lx: -66, lz: 66 },
];

function getXZ(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Number.isFinite(obj.x) && Number.isFinite(obj.z)) return { x: obj.x, z: obj.z };
  // THREE.Vector3-like / nested wrappers
  const nested = obj.pos || obj.position || obj.playerPos || obj.targetPos;
  if (nested && nested !== obj) return getXZ(nested);
  if (obj.group) return getXZ(obj.group.position || obj.group);
  return null;
}

function poiList(pois) {
  if (!pois) return [];
  if (Array.isArray(pois)) return pois.map((p) => getXZ(p)).filter(Boolean);
  return Object.values(pois).map((p) => getXZ(p)).filter(Boolean);
}

function hasValue(obj) {
  return obj && (
    (Array.isArray(obj) && obj.length > 0) ||
    (typeof obj === 'object' && Object.keys(obj).length > 0)
  );
}

export class Minimap {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{pois?: object|Array}} [opts]
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas || null;
    this.ctx = this.canvas?.getContext?.('2d') || null;
    this.opts = opts || {};
    this.pois = hasValue(opts.pois) ? opts.pois : DEFAULT_POIS;
  }

  /** data: {playerPos|player|pos, heading(rad), targetPos?, markers:[{x,z,color,r,star}], pois?, cows?, enemies?} */
  draw(data = {}) {
    const canvas = this.canvas;
    const ctx = this.ctx;
    if (!canvas || !ctx) return;
    const W = canvas.width || 170;
    const H = canvas.height || 170;
    const cx = W / 2;
    const cy = H / 2;
    const R = Math.min(W, H) / 2;
    const mx = (x) => ((x + WORLD_HALF) / WORLD_SIZE) * W;
    const my = (z) => ((z + WORLD_HALF) / WORLD_SIZE) * H;
    const now = performance.now();

    ctx.save();
    ctx.clearRect(0, 0, W, H);

    // Circular clip + base
    ctx.beginPath();
    ctx.arc(cx, cy, R - 1, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#0d2b33';
    ctx.fillRect(0, 0, W, H);

    // District tints
    for (const d of DISTRICTS) {
      ctx.fillStyle = d.fill;
      ctx.fillRect(mx(d.x1), my(d.z1), mx(d.x2) - mx(d.x1), my(d.z2) - my(d.z1));
    }
    // Railway band along north edge (z=-92)
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(mx(-120), my(-99), mx(120) - mx(-120), my(-85) - my(-99));

    const metre = W / WORLD_SIZE; // px per metre (canvas square in practice)

    // Roads: avenues cross (10m) + ring road (8m at +/-62) + plaza circle (0,14,r16)
    ctx.strokeStyle = '#3a4a4d';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(2, 10 * metre);
    ctx.beginPath();
    ctx.moveTo(mx(0), my(-120)); ctx.lineTo(mx(0), my(120));     // N-S avenue x=0
    ctx.moveTo(mx(-120), my(0)); ctx.lineTo(mx(120), my(0));     // E-W avenue z=0
    ctx.stroke();

    ctx.lineWidth = Math.max(1.5, 8 * metre);
    ctx.strokeRect(mx(-62), my(-62), mx(62) - mx(-62), my(62) - my(-62));

    ctx.fillStyle = '#454f52';
    ctx.beginPath();
    ctx.arc(mx(0), my(14), 16 * metre, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#3a4a4d';
    ctx.lineWidth = Math.max(1.5, 3 * metre);
    ctx.stroke();

    // Faint centre dashes on the avenues
    ctx.strokeStyle = 'rgba(255,210,63,0.35)';
    ctx.lineWidth = Math.max(1, 0.6 * metre);
    ctx.setLineDash?.([Math.max(3, 4 * metre), Math.max(3, 4 * metre)]);
    ctx.beginPath();
    ctx.moveTo(mx(0), my(-120)); ctx.lineTo(mx(0), my(120));
    ctx.moveTo(mx(-120), my(0)); ctx.lineTo(mx(120), my(0));
    ctx.stroke();
    ctx.setLineDash?.([]);

    // District labels on the big (phone) map only
    if (W >= 240) {
      ctx.fillStyle = 'rgba(255,255,255,0.42)';
      ctx.font = `700 ${Math.round(W * 0.032)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const d of DISTRICTS) ctx.fillText(d.label, mx(d.lx), my(d.lz));
    }

    // POI gold dots
    const pois = poiList(hasValue(data.pois) ? data.pois : this.pois);
    const poiR = Math.max(1.6, W * 0.011);
    ctx.fillStyle = '#ffd23f';
    ctx.strokeStyle = 'rgba(10,20,25,0.85)';
    ctx.lineWidth = 1;
    for (const p of pois) {
      ctx.beginPath();
      ctx.arc(mx(p.x), my(p.z), poiR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Cows (white) and enemies (red) if supplied
    const dot = (list, fill, r) => {
      for (const item of list || []) {
        const p = getXZ(item);
        if (!p) continue;
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(mx(p.x), my(p.z), r, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    dot(data.cows, '#f5f0e6', Math.max(2, W * 0.016));
    dot(data.enemies, '#ff4757', Math.max(2, W * 0.016));

    // Markers + pulsing gold star target
    const markers = Array.isArray(data.markers) ? [...data.markers] : [];
    const target = getXZ(data.targetPos || data.target);
    if (target && !markers.some((m) => {
      const p = getXZ(m);
      return p && Math.abs(p.x - target.x) < 0.01 && Math.abs(p.z - target.z) < 0.01;
    })) {
      markers.push({ ...target, color: '#ffd23f', star: true });
    }

    for (const m of markers) {
      const p = getXZ(m);
      if (!p) continue;
      const px = mx(p.x);
      const py = my(p.z);
      const baseR = Number.isFinite(m.r) ? m.r : Math.max(3, W * 0.021);
      if (m.star) {
        const pulse = 1 + 0.28 * Math.sin(now / 180);
        const r = baseR * 1.5 * pulse;
        // Pulsing halo ring
        ctx.strokeStyle = 'rgba(255,210,63,0.75)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, py, r + 3 + 1.5 * Math.sin(now / 180), 0, Math.PI * 2);
        ctx.stroke();
        drawStar(ctx, px, py, 5, r, r * 0.48);
        ctx.fillStyle = m.color || '#ffd23f';
        ctx.fill();
        ctx.strokeStyle = '#ff9f1c';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.fillStyle = m.color || '#ffd23f';
        ctx.beginPath();
        ctx.arc(px, py, baseR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // Player triangle. heading θ is the atan2 convention: world forward = (sinθ, cosθ) in (x,z).
    // Canvas: +z maps DOWN, so canvas dir = (sinθ, +cosθ). North (-z, θ=π) points up. ✓
    const player = getXZ(data.playerPos || data.player || data.pos);
    if (player) {
      const h = Number.isFinite(data.heading) ? data.heading : 0;
      const dirX = Math.sin(h);
      const dirY = Math.cos(h); // canvas y down == world +z
      const px = mx(player.x);
      const py = my(player.z);
      const s = Math.max(5, W * 0.04);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(dirY, dirX));
      ctx.beginPath();
      ctx.moveTo(s, 0);
      ctx.lineTo(-s * 0.72, s * 0.62);
      ctx.lineTo(-s * 0.72, -s * 0.62);
      ctx.closePath();
      ctx.fillStyle = '#ff9f1c';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
      // Player halo so Sheru is findable at a glance
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, py, s * 1.35, 0, Math.PI * 2);
      ctx.stroke();
    }

    // North marker
    if (W >= 140) {
      ctx.fillStyle = 'rgba(255,210,63,0.9)';
      ctx.font = `700 ${Math.round(Math.max(9, W * 0.055))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('N', cx, 3);
    }

    ctx.restore();

    // Outer ring (outside clip)
    ctx.beginPath();
    ctx.arc(cx, cy, R - 2, 0, Math.PI * 2);
    ctx.strokeStyle = '#ff9f1c';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
}

function drawStar(ctx, cx, cy, spikes, outer, inner) {
  let rot = (Math.PI / 2) * 3;
  const step = Math.PI / spikes;
  ctx.beginPath();
  ctx.moveTo(cx, cy - outer);
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(cx + Math.cos(rot) * outer, cy + Math.sin(rot) * outer);
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * inner, cy + Math.sin(rot) * inner);
    rot += step;
  }
  ctx.lineTo(cx, cy - outer);
  ctx.closePath();
}
