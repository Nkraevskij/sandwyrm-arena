import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { simplify, weld, dedup, prune, quantize, meshopt, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';

const ASSETS_DIR = path.resolve('d:/dune/assets');
const OUT_DIR = path.join(ASSETS_DIR, 'models');
fs.mkdirSync(OUT_DIR, { recursive: true });

await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'meshopt.decoder': MeshoptEncoder,
    'meshopt.encoder': MeshoptEncoder,
  });

function countTriangles(doc) {
  let tris = 0;
  for (const m of doc.getRoot().listMeshes()) {
    for (const p of m.listPrimitives()) {
      const idx = p.getIndices();
      const pos = p.getAttribute('POSITION');
      tris += idx ? idx.getCount() / 3 : pos.getCount() / 3;
    }
  }
  return Math.round(tris);
}

async function processMountain(fileName, targetTris = 6800, texSize = 1024) {
  const srcPath = path.join(ASSETS_DIR, fileName);
  const outPath = path.join(OUT_DIR, fileName);
  console.log(`\nProcessing ${fileName} ...`);

  const doc = await io.read(srcPath);
  const root = doc.getRoot();
  const node = root.listNodes()[0];
  const mesh = root.listMeshes()[0];
  const prim = mesh.listPrimitives()[0];

  // Bake HY3D +90 deg X rotation: (x, y, z) -> (x, -z, y) so peak points strictly +Y!
  const posAttr = prim.getAttribute('POSITION');
  const posArr = new Float32Array(posAttr.getArray());
  const normAttr = prim.getAttribute('NORMAL');
  const normArr = normAttr ? new Float32Array(normAttr.getArray()) : null;

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < posArr.length; i += 3) {
    const lx = posArr[i];
    const ly = posArr[i + 1];
    const lz = posArr[i + 2];
    const wx = lx;
    const wy = -lz;
    const wz = ly;
    posArr[i] = wx;
    posArr[i + 1] = wy;
    posArr[i + 2] = wz;
    if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
    if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;

    if (normArr) {
      const nx = normArr[i];
      const ny = normArr[i + 1];
      const nz = normArr[i + 2];
      normArr[i] = nx;
      normArr[i + 1] = -nz;
      normArr[i + 2] = ny;
    }
  }

  // Center X/Z at 0, sit base cleanly at Y = 0, normalize height to 1.0!
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const height = Math.max(0.001, maxY - minY);
  const invH = 1.0 / height;

  let nMinX = Infinity, nMaxX = -Infinity, nMinZ = Infinity, nMaxZ = -Infinity;
  for (let i = 0; i < posArr.length; i += 3) {
    const x = (posArr[i] - cx) * invH;
    const y = (posArr[i + 1] - minY) * invH;
    const z = (posArr[i + 2] - cz) * invH;
    posArr[i] = x;
    posArr[i + 1] = y;
    posArr[i + 2] = z;
    if (x < nMinX) nMinX = x; if (x > nMaxX) nMaxX = x;
    if (z < nMinZ) nMinZ = z; if (z > nMaxZ) nMaxZ = z;
  }

  posAttr.setArray(posArr);
  if (normAttr) normAttr.setArray(normArr);
  node.setRotation([0, 0, 0, 1]);
  node.setTranslation([0, 0, 0]);
  node.setScale([1, 1, 1]);

  const rawTris = countTriangles(doc);
  const ratio = Math.min(1.0, targetTris / Math.max(1, rawTris));
  console.log(`  Raw tris: ${rawTris}, target ratio: ${ratio.toFixed(3)}, normalized footprint X=[${nMinX.toFixed(2)}, ${nMaxX.toFixed(2)}] Z=[${nMinZ.toFixed(2)}, ${nMaxZ.toFixed(2)}] Y=[0, 1]`);

  await doc.transform(
    dedup(),
    weld({ tolerance: 0.0005 }),
    simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.004, lockBorder: false }),
    textureCompress({
      encoder: sharp,
      targetFormat: 'webp',
      resize: [texSize, texSize],
      quality: 82,
    }),
    prune(),
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );

  await io.write(outPath, doc);
  const outBytes = fs.statSync(outPath).size;
  const outTris = countTriangles(doc);
  console.log(`  Saved ${outPath}: ${(outBytes / 1024).toFixed(1)} KB, ${outTris} tris`);
  return { file: fileName, bytes: outBytes, mb: +(outBytes / (1024 * 1024)).toFixed(3), tris: outTris, rawTris };
}

const r1 = await processMountain('mountain1.glb', 6800, 1024);
const r2 = await processMountain('mountain2.glb', 6800, 1024);
console.log('\nDone!', { mountain1: r1, mountain2: r2 });
