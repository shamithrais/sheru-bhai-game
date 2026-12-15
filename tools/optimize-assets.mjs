#!/usr/bin/env node
/**
 * Sheru Bhai asset pipeline: optimise every source GLB into public/models/<same rel path>.
 *
 * Equivalent per-file CLI command (validated manually on cricket_bat.glb and tulsi.glb):
 *   node_modules\.bin\gltf-transform.cmd optimize <in.glb> <out.glb> \
 *     --compress meshopt --texture-compress webp --texture-size <1024|2048>
 * All other optimize flags are the CLI 4.5.1 defaults (flatten, join, instance,
 * palette, weld, simplify --simplify-error 0.0001, resample, prune, sparse, dedup,
 * --meshopt-level high).
 *
 * This script runs that exact `optimize` pipeline (see `optimize` action in
 * @gltf-transform/cli dist/cli.mjs) via the glTF Transform scripting API in ONE
 * Node process instead of spawning the CLI 111 times: on this machine the CLI
 * bin waits ~20-50s per invocation initialising Draco WASM (programReady),
 * which meshopt mode never uses (and no source GLB uses Draco/KTX2 — verified
 * by scanning extensionsUsed). Same transforms, same defaults, ~50s/file saved.
 *
 * Texture size: 1024 everywhere, except 2048 for 04-buildings/* and the
 * 11-environments-scenes city map.
 * If an output is still >15MB (>40MB for the city map), it is re-optimised
 * from the original source with --simplify-error 0.001, then 0.005, until it
 * fits or attempts are exhausted.
 *
 * Usage:
 *   node tools/optimize-assets.mjs [--force] [--only <substr[,substr...]>]
 *   --force   reprocess even if output is newer than source
 *   --only    only process rel paths containing any substring (testing; does
 *             not overwrite asset-manifest.json)
 *
 * Re-runnable: files whose output is newer than the source are skipped
 * (unless --force). asset-manifest.json (project root) is rewritten
 * (sorted [{rel,inMB,outMB,ok}]) after every file, so a killed run resumes.
 * SRC_ROOT env var overrides the source dir (default: ../game-assets-glb).
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO, VertexLayout } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import {
  dedup, flatten, instance, join, meshopt, palette, prune, resample,
  simplify, sparse, textureCompress, weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { ready as resampleReady, resample as resampleWASM } from 'keyframe-resample';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TOOLS_DIR, '..');
const SRC_ROOT = process.env.SRC_ROOT || path.resolve(ROOT, '..', 'game-assets-glb');
const OUT_ROOT = path.join(ROOT, 'public', 'models');
const MANIFEST_PATH = path.join(ROOT, 'asset-manifest.json');
const CITY_MAP_REL = '11-environments-scenes/indian_bike_driving_3d_map.glb';
const MB = 1e6;
const toMB = (bytes) => Number((bytes / MB).toFixed(2));
const toPosix = (p) => p.split(path.sep).join('/');

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const onlyArg = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const ONLY = onlyArg ? onlyArg.split(',').map((s) => s.trim()).filter(Boolean) : null;

function textureSizeFor(rel) {
  const cat = rel.split('/')[0];
  return cat === '04-buildings' || cat === '11-environments-scenes' ? 2048 : 1024;
}
function sizeLimitFor(rel) {
  return (rel === CITY_MAP_REL ? 40 : 15) * MB;
}

async function listGlbs(dir, base = dir, out = []) {
  const { readdir } = await import('node:fs/promises');
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.isDirectory()) {
      if (e.name === '_duplicates') continue;
      await listGlbs(path.join(dir, e.name), base, out);
    } else if (e.name.toLowerCase().endsWith('.glb')) {
      out.push(toPosix(path.relative(base, path.join(dir, e.name))));
    }
  }
  return out;
}

async function readMagic(p) {
  const fh = await import('node:fs/promises').then((m) => m.open(p, 'r'));
  try {
    const buf = Buffer.alloc(4);
    await fh.read(buf, 0, 4, 0);
    return buf.toString('ascii');
  } finally { await fh.close(); }
}

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
await resampleReady;

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'meshopt.decoder': MeshoptDecoder,
    'meshopt.encoder': MeshoptEncoder,
  });
io.setVertexLayout(VertexLayout.INTERLEAVED);

async function optimizeOne(inPath, outPath, textureSize, simplifyError) {
  const doc = await io.read(inPath);
  await doc.transform(
    dedup(),
    instance({ min: 5 }),
    palette({ min: 5 }),
    flatten(),
    join({ keepNamed: false, keepMeshes: false }),
    weld(),
    simplify({ simplifier: MeshoptSimplifier, error: simplifyError, ratio: 0, lockBorder: undefined }),
    resample({ ready: resampleReady, resample: resampleWASM }),
    prune({ keepAttributes: false, keepIndices: false, keepLeaves: false, keepSolidTextures: false }),
    sparse(),
    textureCompress({ encoder: sharp, resize: [textureSize, textureSize], targetFormat: 'webp' }),
    meshopt({ encoder: MeshoptEncoder, level: 'high' }),
  );
  const binary = await io.writeBinary(doc);
  if (Buffer.from(binary.slice(0, 4)).toString('ascii') !== 'glTF') {
    throw new Error('output does not start with glTF magic');
  }
  await mkdir(path.dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp-${process.pid}`;
  try {
    await writeFile(tmp, binary);
    await rename(tmp, outPath);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return outPath;
}

async function writeManifest(entriesByRel) {
  const entries = [...entriesByRel.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const tmp = `${MANIFEST_PATH}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(entries, null, 1) + '\n');
  await rename(tmp, MANIFEST_PATH);
  return entries;
}

const allFiles = (await listGlbs(SRC_ROOT)).sort();
const files = ONLY ? allFiles.filter((rel) => ONLY.some((s) => rel.includes(s))) : allFiles;
console.log(`optimize-assets: ${files.length} file(s) from ${SRC_ROOT} -> ${OUT_ROOT}${FORCE ? ' [force]' : ''}${ONLY ? ` [only=${ONLY.join(',')}]` : ''}`);

const entriesByRel = new Map();
if (!ONLY && existsSync(MANIFEST_PATH)) {
  try {
    for (const e of JSON.parse(await readFile(MANIFEST_PATH, 'utf8'))) entriesByRel.set(e.rel, e);
  } catch { /* start fresh */ }
}

const failures = [];
let totalIn = 0;
let totalOut = 0;

for (let i = 0; i < files.length; i++) {
  const rel = files[i];
  const inPath = path.join(SRC_ROOT, ...rel.split('/'));
  const outPath = path.join(OUT_ROOT, ...rel.split('/'));
  const t0 = Date.now();
  let inBytes = 0;
  try {
    inBytes = (await stat(inPath)).size;
  } catch (err) {
    failures.push({ rel, error: `stat input: ${err.message}` });
    entriesByRel.set(rel, { rel, inMB: 0, outMB: 0, ok: false });
    continue;
  }

  // Skip if output exists, is valid, and newer than source.
  if (!FORCE && existsSync(outPath)) {
    const [inStat, outStat] = await Promise.all([stat(inPath), stat(outPath)]);
    if (outStat.size > 0 && outStat.mtimeMs > inStat.mtimeMs && (await readMagic(outPath)) === 'glTF') {
      entriesByRel.set(rel, { rel, inMB: toMB(inBytes), outMB: toMB(outStat.size), ok: true });
      totalIn += inBytes; totalOut += outStat.size;
      console.log(`[${i + 1}/${files.length}] SKIP ${rel} ${toMB(inBytes)}MB -> ${toMB(outStat.size)}MB`);
      if (!ONLY) await writeManifest(entriesByRel);
      continue;
    }
  }

  try {
    const textureSize = textureSizeFor(rel);
    const limit = sizeLimitFor(rel);
    let outBytes = (await stat(await optimizeOne(inPath, outPath, textureSize, 0.0001))).size;
    for (const err of [0.001, 0.005]) {
      if (outBytes <= limit) break;
      console.log(`[${i + 1}/${files.length}] RETRY ${rel} ${toMB(outBytes)}MB > ${toMB(limit)}MB limit, simplify-error=${err}`);
      outBytes = (await stat(await optimizeOne(inPath, outPath, textureSize, err))).size;
    }
    const magic = await readMagic(outPath);
    if (magic !== 'glTF') throw new Error(`bad magic '${magic}'`);
    if (outBytes === 0) throw new Error('empty output');
    entriesByRel.set(rel, { rel, inMB: toMB(inBytes), outMB: toMB(outBytes), ok: true });
    totalIn += inBytes; totalOut += outBytes;
    console.log(`[${i + 1}/${files.length}] OK ${rel} ${toMB(inBytes)}MB -> ${toMB(outBytes)}MB (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err).slice(0, 500);
    failures.push({ rel, error: msg });
    let outMB = 0;
    if (existsSync(outPath)) {
      try {
        if ((await readMagic(outPath)) === 'glTF') outMB = toMB((await stat(outPath)).size);
      } catch { /* ignore */ }
    }
    entriesByRel.set(rel, { rel, inMB: toMB(inBytes), outMB, ok: false });
    console.error(`[${i + 1}/${files.length}] FAIL ${rel}: ${msg}`);
  }
  if (!ONLY) await writeManifest(entriesByRel);
}

if (!ONLY) await writeManifest(entriesByRel);
console.log(`\nDONE ${ONLY ? files.length : allFiles.length} files: in=${toMB(totalIn)}MB out=${toMB(totalOut)}MB failures=${failures.length}`);
for (const f of failures) console.log(`FAILED ${f.rel}: ${f.error}`);
if (!ONLY) {
  // Totals from the manifest itself (authoritative, includes skipped files).
  const entries = [...entriesByRel.values()];
  const mIn = entries.reduce((s, e) => s + e.inMB, 0);
  const mOut = entries.reduce((s, e) => s + e.outMB, 0);
  const over = entries.filter((e) => e.ok && e.outMB * MB > sizeLimitFor(e.rel))
    .map((e) => `${e.rel} (${e.outMB}MB)`);
  console.log(`MANIFEST totals: in=${mIn.toFixed(2)}MB out=${mOut.toFixed(2)}MB entries=${entries.length} ok=${entries.filter((e) => e.ok).length}`);
  if (over.length) console.log(`OVER LIMIT (>15MB / city >40MB): ${over.join('; ')}`);
}
if (failures.length) process.exitCode = 1;
