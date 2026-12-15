// Flat-ground 2D collision helpers (city is flat y=0; colliders are invisible AABBs
// derived from real GLB footprints — no visible primitive geometry involved).

// Push circle ({x,z}, radius r) out of axis-aligned box colliders {x,z,hx,hz}.
export function resolveCircle(pos, r, colliders) {
  for (const c of colliders) {
    const dx = pos.x - c.x, dz = pos.z - c.z;
    const px = c.hx + r - Math.abs(dx);
    const pz = c.hz + r - Math.abs(dz);
    if (px > 0 && pz > 0) {
      if (px < pz) pos.x = c.x + Math.sign(dx || 1) * (c.hx + r);
      else pos.z = c.z + Math.sign(dz || 1) * (c.hz + r);
    }
  }
  // world bounds (soft city edge, station/railway at north)
  pos.x = Math.max(-116, Math.min(116, pos.x));
  pos.z = Math.max(-108, Math.min(116, pos.z));
  return pos;
}

export function circleHit(ax, az, ra, bx, bz, rb) {
  const dx = ax - bx, dz = az - bz;
  return dx * dx + dz * dz <= (ra + rb) * (ra + rb);
}

export function dist2(ax, az, bx, bz) {
  const dx = ax - bx, dz = az - bz;
  return dx * dx + dz * dz;
}
