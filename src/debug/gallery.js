// Visual-QA gallery (CONTRACT §12): every registry asset once, on a 12-column grid.
import * as THREE from 'three';
import { ALL_ASSETS } from '../core/registry.js';

export const GALLERY_CAMERA = { pos: [0, 26, 34], look: [0, 0, 44] };

const COLS = 12;
const SPACING = 7;

export function galleryCamForRow(row, totalCols = 12) {
  const r = Number(row) || 0;
  // Director fix: frame the row straight-on from the south, centred on the row.
  return {
    pos: [0, 15, r * SPACING - 21],
    look: [0, 0.5, r * SPACING],
  };
}

export async function buildGallery(ctx) {
  const scene = ctx?.scene;
  const placeModel = ctx?.placeModel;
  if (typeof placeModel !== 'function') throw new TypeError('[gallery] ctx.placeModel is required');

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1200, 1200),
    new THREE.MeshStandardMaterial({ color: 0xd6b98a, roughness: 1 }),
  );
  ground.name = 'gallery-ground';
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.01, 0);
  ground.receiveShadow = true;
  if (scene && typeof scene.add === 'function') scene.add(ground);

  const failures = [];
  let count = 0;
  for (let i = 0; i < ALL_ASSETS.length; i++) {
    const rel = ALL_ASSETS[i];
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const x = (col - (COLS - 1) / 2) * SPACING;
    const z = row * SPACING;
    try {
      const group = await placeModel(rel, { x, z, rotYDeg: 35 });
      // loader.placeModel only parents when opts.parent is passed; attach here if needed.
      if (group && scene && !group.parent && typeof scene.add === 'function') scene.add(group);
      count++;
    } catch (err) {
      failures.push(rel);
      console.warn(`[gallery] failed to place ${rel}`, err);
    }
  }
  return { count, failures, rows: Math.ceil(ALL_ASSETS.length / COLS) };
}
