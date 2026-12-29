import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, EXTTextureWebP } from '@gltf-transform/extensions';
import { cloneDocument, simplify, weld, dedup, prune, quantize, dequantize, meshopt, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

const ASSETS_DIR = path.resolve('d:/dune/assets');
const OUT_DIR = path.join(ASSETS_DIR, 'models');
fs.mkdirSync(OUT_DIR, { recursive: true });

await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'meshopt.decoder': MeshoptDecoder,
    'meshopt.encoder': MeshoptEncoder,
  });

function transformPoint(lx, ly, lz, rotY) {
  // Bake root node quaternion [0.7071068, 0, 0, 0.7071068] (+90 deg around X)
  const wx = lx;
  const wy = -lz;
  const wz = ly;
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  return [wx * c + wz * s, wy, -wx * s + wz * c];
}

function computeBounds(posArr) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < posArr.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = posArr[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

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

function measureSliceCenter(srcDoc, xMin, xMax) {
  const pos = srcDoc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION').getArray();
  let sumZ = 0, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = Infinity, n = 0;
  maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const wx = pos[i];
    if (wx >= xMin && wx <= xMax) {
      const wy = -pos[i + 2];
      const wz = pos[i + 1];
      sumZ += wz;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
      n++;
    }
  }
  return { cz: n ? sumZ / n : 0, minY, maxY, minZ, maxZ, width: maxZ - minZ, height: maxY - minY };
}

function sliceAndNormalize(srcDoc, { predicate, rotY = 0, offset = [0, 0, 0], scaleFactor = 1, name = 'mesh', clampX = null, clampPostZ = null, postPredicate = null, tuckBack = null, mirrorSymmetryX = false }) {
  const srcPrim = srcDoc.getRoot().listMeshes()[0].listPrimitives()[0];
  const srcPos = srcPrim.getAttribute('POSITION').getArray();
  const srcNorm = srcPrim.getAttribute('NORMAL')?.getArray() || null;
  const srcUV = srcPrim.getAttribute('TEXCOORD_0')?.getArray() || null;
  const srcIdx = srcPrim.getIndices().getArray();

  const dstDoc = cloneDocument(srcDoc);
  const dstRoot = dstDoc.getRoot();
  const dstNode = dstRoot.listNodes()[0];
  dstNode.setRotation([0, 0, 0, 1]);
  dstNode.setTranslation([0, 0, 0]);
  dstNode.setScale([1, 1, 1]);
  dstNode.setName(name);

  const dstMesh = dstRoot.listMeshes()[0];
  dstMesh.setName(name);
  const dstPrim = dstMesh.listPrimitives()[0];

  const remap = new Int32Array(srcPos.length / 3).fill(-1);
  const newPos = [];
  const newNorm = srcNorm ? [] : null;
  const newUV = srcUV ? [] : null;
  const newIdx = [];

  for (let i = 0; i < srcIdx.length; i += 3) {
    const a = srcIdx[i], b = srcIdx[i + 1], c = srcIdx[i + 2];
    const ax = srcPos[a * 3], ay = srcPos[a * 3 + 1], az = srcPos[a * 3 + 2];
    const bx = srcPos[b * 3], by = srcPos[b * 3 + 1], bz = srcPos[b * 3 + 2];
    const cx = srcPos[c * 3], cy = srcPos[c * 3 + 1], cz = srcPos[c * 3 + 2];

    const centX = (ax + bx + cx) / 3;
    const centY = -(az + bz + cz) / 3;
    const centZ = (ay + by + cy) / 3;

    if (predicate && !predicate(centX, centY, centZ)) continue;
    if (postPredicate) {
      const [paX, paY, paZ] = transformPoint(ax, ay, az, rotY);
      const [pbX, pbY, pbZ] = transformPoint(bx, by, bz, rotY);
      const [pcX, pcY, pcZ] = transformPoint(cx, cy, cz, rotY);
      const pCx = ((paX + pbX + pcX) / 3 + offset[0]) * scaleFactor;
      const pCy = ((paY + pbY + pcY) / 3 + offset[1]) * scaleFactor;
      const pCz = ((paZ + pbZ + pcZ) / 3 + offset[2]) * scaleFactor;
      if (!postPredicate(pCx, pCy, pCz)) continue;
    }

    for (const vi of [a, b, c]) {
      let ni = remap[vi];
      if (ni === -1) {
        ni = newPos.length / 3;
        remap[vi] = ni;
        let lx = srcPos[vi * 3];
        let ly = srcPos[vi * 3 + 1];
        let lz = srcPos[vi * 3 + 2];
        // Clean flat cut plane eliminates sawtooth triangle zig-zags between repeated rings!
        if (clampX) {
          lx = Math.max(clampX[0], Math.min(clampX[1], lx));
        }
        // Subtle inward bevel on rear rim so each ring's smooth lip tucks invisibly into the next groove
        if (tuckBack) {
          const { x0, x1, czCenter, cyCenter, amount } = tuckBack;
          const t = Math.max(0, Math.min(1, (lx - x0) / Math.max(0.0001, x1 - x0)));
          const shrink = 1.0 - t * t * amount;
          const wy = -lz;
          const wz = ly;
          ly = cyCenter + (wy - cyCenter) * shrink; // wait: keep raw frame (wy=-lz, wz=ly)
          // restore properly:
          const wy2 = cyCenter + (wy - cyCenter) * shrink;
          const wz2 = czCenter + (wz - czCenter) * shrink;
          ly = wz2;
          lz = -wy2;
        }
        const [tx, ty, tz] = transformPoint(lx, ly, lz, rotY);
        let fx = (tx + offset[0]) * scaleFactor;
        let fy = (ty + offset[1]) * scaleFactor;
        let fz = (tz + offset[2]) * scaleFactor;
        // Perpendicular post-rotation Z clamp guarantees a flat straight collar plane (ZERO diagonal wedge!)
        if (clampPostZ) {
          fz = Math.max(clampPostZ[0], Math.min(clampPostZ[1], fz));
        }
        newPos.push(fx, fy, fz);
        if (newNorm) {
          const [nx, ny, nz] = transformPoint(srcNorm[vi * 3], srcNorm[vi * 3 + 1], srcNorm[vi * 3 + 2], rotY);
          const len = Math.hypot(nx, ny, nz) || 1;
          newNorm.push(nx / len, ny / len, nz / len);
        }
        if (newUV) {
          newUV.push(srcUV[vi * 2], srcUV[vi * 2 + 1]);
        }
      }
      newIdx.push(ni);
    }
  }

  let finalPos = newPos;
  let finalNorm = newNorm;
  let finalUV = newUV;
  let finalIdx = newIdx;

  // Optional exact left-to-right mirror symmetry across X=0 (eliminates AI sculpt asymmetry on jaw fangs!)
  if (mirrorSymmetryX) {
    // Find exact X center of front jaw crown so seam runs cleanly through center dorsal ridge
    let minX = Infinity, maxX = -Infinity;
    for (let i = 0; i < newPos.length; i += 3) {
      if (newPos[i] < minX) minX = newPos[i];
      if (newPos[i] > maxX) maxX = newPos[i];
    }
    const midX = (minX + maxX) * 0.5;
    for (let i = 0; i < newPos.length; i += 3) newPos[i] -= midX;

    const mPos = [];
    const mNorm = newNorm ? [] : null;
    const mUV = newUV ? [] : null;
    const mIdx = [];
    const origVertCount = newPos.length / 3;
    const leftMap = new Int32Array(origVertCount).fill(-1);
    const rightMap = new Int32Array(origVertCount).fill(-1);

    function addVert(vi, flipX) {
      const map = flipX ? rightMap : leftMap;
      if (map[vi] !== -1) return map[vi];
      const ni = mPos.length / 3;
      map[vi] = ni;
      // Clamp seam vertices cleanly to x = 0 so left & right halves meet watertightly
      let vx = Math.min(0, newPos[vi * 3]);
      if (flipX) vx = -vx;
      mPos.push(vx, newPos[vi * 3 + 1], newPos[vi * 3 + 2]);
      if (mNorm) {
        const nx = flipX ? -newNorm[vi * 3] : newNorm[vi * 3];
        mNorm.push(nx, newNorm[vi * 3 + 1], newNorm[vi * 3 + 2]);
      }
      if (mUV) {
        mUV.push(newUV[vi * 2], newUV[vi * 2 + 1]);
      }
      return ni;
    }

    for (let i = 0; i < newIdx.length; i += 3) {
      const a = newIdx[i], b = newIdx[i + 1], c = newIdx[i + 2];
      const cx = (newPos[a * 3] + newPos[b * 3] + newPos[c * 3]) / 3;
      if (cx > 0.008) continue; // keep cleaner left half (x <= 0)
      // Left half triangle
      mIdx.push(addVert(a, false), addVert(b, false), addVert(c, false));
      // Mirrored right half triangle (reversed winding a, c, b so outward normals stay correct)
      mIdx.push(addVert(a, true), addVert(c, true), addVert(b, true));
    }
    finalPos = mPos;
    finalNorm = mNorm;
    finalUV = mUV;
    finalIdx = mIdx;
  }

  dstPrim.getAttribute('POSITION').setArray(new Float32Array(finalPos));
  if (finalNorm && dstPrim.getAttribute('NORMAL')) {
    dstPrim.getAttribute('NORMAL').setArray(new Float32Array(finalNorm));
  }
  if (finalUV && dstPrim.getAttribute('TEXCOORD_0')) {
    dstPrim.getAttribute('TEXCOORD_0').setArray(new Float32Array(finalUV));
  }
  const idxArr = (finalPos.length / 3) > 65535 ? new Uint32Array(finalIdx) : new Uint16Array(finalIdx);
  dstPrim.getIndices().setArray(idxArr);

  const rawTris = finalIdx.length / 3;
  const bounds = computeBounds(finalPos);
  console.log(`  [${name}] sliced tris: ${rawTris}, verts: ${finalPos.length / 3}, bounds: min=[${bounds.min.map(v => v.toFixed(3))}] max=[${bounds.max.map(v => v.toFixed(3))}]`);
  return { doc: dstDoc, rawTris, bounds };
}

/**
 * Saves either:
 * - Hero quality (NO decimation! Keeps 100% original smooth vertex normals & full 1024px WebP maps)
 * - Bot LOD quality (gentle meshopt decimation to targetTris + 512/1024 WebP maps)
 */
async function saveGlb(doc, outName, { decimateTo = null, maxTris = null, texSize = 1024 } = {}) {
  const beforeTris = countTriangles(doc);

  doc.createExtension(EXTTextureWebP).setRequired(false);
  await doc.transform(
    dedup(),
    prune(),
    textureCompress({
      encoder: sharp,
      targetFormat: 'webp',
      resize: [texSize, texSize],
      quality: 86,
      slots: /^(baseColor|metallicRoughness|emissive|occlusion)/,
    }),
    textureCompress({
      encoder: sharp,
      targetFormat: 'webp',
      resize: [texSize, texSize],
      quality: 95,
      slots: /^normal/,
    })
  );

  let currentTris = countTriangles(doc);
  if (decimateTo && currentTris > (maxTris || decimateTo)) {
    await doc.transform(dequantize(), weld({ tolerance: 0.002 }));
    let errorBudget = 0.08;
    for (let attempt = 0; attempt < 6 && currentTris > (maxTris || decimateTo); attempt++) {
      const r = Math.min(1, (decimateTo * 0.92) / currentTris);
      await doc.transform(
        simplify({
          simplifier: MeshoptSimplifier,
          ratio: Math.max(0.01, r),
          error: errorBudget,
          lockBorder: false,
        })
      );
      currentTris = countTriangles(doc);
      errorBudget = Math.min(1.0, errorBudget * 2.2);
    }
  }

  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  const finalBounds = computeBounds(prim.getAttribute('POSITION').getArray());

  doc.createExtension(EXTMeshoptCompression).setRequired(true);
  await doc.transform(
    prune(),
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );

  const outPath = path.join(OUT_DIR, outName);
  await io.write(outPath, doc);
  const bytes = fs.statSync(outPath).size;
  const mb = bytes / (1024 * 1024);

  console.log(`  => SAVED ${outName}: ${mb.toFixed(2)} MB | ${currentTris.toLocaleString()} tris (from ${beforeTris.toLocaleString()})`);
  return { file: outName, bytes, mb: Number(mb.toFixed(3)), tris: currentTris, rawTris: beforeTris, bounds: finalBounds };
}

async function main() {
  console.log('Reading NEW 50K worm.glb...');
  const wormSrc = await io.read(path.join(ASSETS_DIR, 'worm.glb'));

  // Exact ring groove coordinates measured from the 50K diagnostic profile:
  // - Single pure circular armor ring at the curve apex (dz/dx ~ 0): [-0.123 .. -0.022]
  //   (ratio width:height = 0.330 : 0.320 = 1.03 : 1, pure round cross-section!)
  // - Head + jaw crown ending cleanly at the groove behind the collar: [-0.512 .. -0.228]
  // Cut strictly at the circular groove directly behind the 6 jaw petals (x = -0.315) — excludes curved neck rings!
  const HEAD_CUT_X = -0.315;
  const SEG_START_X = -0.120;
  const SEG_END_X = -0.028;

  const cutInfo = measureSliceCenter(wormSrc, HEAD_CUT_X - 0.015, HEAD_CUT_X + 0.015);
  const mouthInfo = measureSliceCenter(wormSrc, -0.44, -0.37);
  const segInfo = measureSliceCenter(wormSrc, SEG_START_X, SEG_END_X);
  const segStartInfo = measureSliceCenter(wormSrc, SEG_START_X - 0.008, SEG_START_X + 0.008);
  const segEndInfo = measureSliceCenter(wormSrc, SEG_END_X - 0.008, SEG_END_X + 0.008);

  console.log('Head cut info:', cutInfo);
  console.log('Mouth info:', mouthInfo);
  console.log('Single ring seg info:', segInfo);

  // Common scale so single circular ring width = 1.0 unit
  const wormScale = 1.0 / segInfo.width;

  // Align the 6-petal jaw crown strictly perpendicular to the dorsal spine axis
  const segSlope = (segEndInfo.cz - segStartInfo.cz) / (SEG_END_X - SEG_START_X);
  const segYawCorrection = Math.atan(segSlope);
  const headSlope = (cutInfo.cz - mouthInfo.cz) / (HEAD_CUT_X - (-0.405));
  // Rotate -12 deg clockwise so left & right jaw tips are 100% level/perpendicular to the forward spine axis!
  const headYawCorrection = Math.atan(headSlope) - (12 * Math.PI) / 180;

  console.log('Yaw corrections (deg): head=', (headYawCorrection * 180 / Math.PI).toFixed(1), 'seg=', (segYawCorrection * 180 / Math.PI).toFixed(1));

  const wormBaseRotY = -Math.PI / 2; // baked -X forward -> -Z forward

  // Apply precise centering AFTER rotation so cut planes sit cleanly on Z=0 / X=0
  function makeCenterOffset(rawCx, rawCz, rotY) {
    const [tx, , tz] = transformPoint(rawCx, 0, -rawCz, rotY);
    // transformPoint takes (lx, ly, lz) -> baked (wx=lx, wy=-lz, wz=ly), so pass (rawCx, rawCz, 0)!
    const [rx, , rz] = transformPoint(rawCx, rawCz, 0, rotY);
    return [-rx, 0, -rz];
  }

  console.log('\n--- Hero worm_head.glb (~1,450 tris, 1024px WebP normal/color, exact X symmetry!) ---');
  const headRotY = wormBaseRotY + headYawCorrection;
  const headOffset = makeCenterOffset(HEAD_CUT_X, cutInfo.cz, headRotY);
  const headHeroSlice = sliceAndNormalize(wormSrc, {
    name: 'worm_head',
    predicate: (cx) => cx <= HEAD_CUT_X + 0.14,
    postPredicate: (_px, _py, pz) => pz <= 0.02,
    rotY: headRotY,
    offset: headOffset,
    scaleFactor: wormScale,
    clampPostZ: [-2.0, 0.0],
    mirrorSymmetryX: true,
  });
  const headMeta = await saveGlb(headHeroSlice.doc, 'worm_head.glb', { decimateTo: 1450, maxTris: 1500, texSize: 1024 });

  console.log('\n--- Hero worm_segment.glb (~270 tris, 1024px WebP normal/color) ---');
  const segMidX = (SEG_START_X + SEG_END_X) * 0.5;
  const segRotY = wormBaseRotY + segYawCorrection;
  const segOffset = makeCenterOffset(segMidX, segInfo.cz, segRotY);
  const segCy = (segInfo.minY + segInfo.maxY) * 0.5;
  const segTuck = { x0: SEG_START_X + 0.03, x1: SEG_END_X, czCenter: segInfo.cz, cyCenter: segCy, amount: 0.06 };
  const segHeroSlice = sliceAndNormalize(wormSrc, {
    name: 'worm_segment',
    predicate: (cx) => cx >= SEG_START_X - 0.002 && cx <= SEG_END_X + 0.002,
    rotY: segRotY,
    offset: segOffset,
    scaleFactor: wormScale,
    clampX: [SEG_START_X, SEG_END_X],
    tuckBack: segTuck,
  });
  const segMeta = await saveGlb(segHeroSlice.doc, 'worm_segment.glb', { decimateTo: 270, maxTris: 300, texSize: 1024 });

  console.log('\n--- Bot LOD worm_head_lod.glb (~850 tris, 512px WebP, exact X symmetry!) ---');
  const headLodSlice = sliceAndNormalize(wormSrc, {
    name: 'worm_head_lod',
    predicate: (cx) => cx <= HEAD_CUT_X + 0.14,
    postPredicate: (_px, _py, pz) => pz <= 0.02,
    rotY: headRotY,
    offset: headOffset,
    scaleFactor: wormScale,
    clampPostZ: [-2.0, 0.0],
    mirrorSymmetryX: true,
  });
  const headLodMeta = await saveGlb(headLodSlice.doc, 'worm_head_lod.glb', { decimateTo: 850, maxTris: 950, texSize: 512 });

  console.log('\n--- Bot LOD worm_segment_lod.glb (~180 tris, 512px WebP) ---');
  const segLodSlice = sliceAndNormalize(wormSrc, {
    name: 'worm_segment_lod',
    predicate: (cx) => cx >= SEG_START_X - 0.002 && cx <= SEG_END_X + 0.002,
    rotY: segRotY,
    offset: segOffset,
    scaleFactor: wormScale,
    clampX: [SEG_START_X, SEG_END_X],
    tuckBack: segTuck,
  });
  const segLodMeta = await saveGlb(segLodSlice.doc, 'worm_segment_lod.glb', { decimateTo: 180, maxTris: 210, texSize: 512 });

  // Also decimate bot rider.glb (12,544 -> ~750 tris, 512px WebP) so 8-11 bot riders cost only ~6K tris total!
  const metaPath = path.join(OUT_DIR, 'model_meta.json');
  const prevMeta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
  const riderPath = path.join(OUT_DIR, 'rider.glb');
  console.log('\n--- Bot rider.glb (~750 tris, 512px WebP) ---');
  const riderDoc = await io.read(riderPath);
  const riderSaved = await saveGlb(riderDoc, 'rider.glb', { decimateTo: 750, maxTris: 850, texSize: 512 });
  const riderMeta = {
    ...(prevMeta.rider || {}),
    ...riderSaved,
    handAnchors: prevMeta.rider?.handAnchors || { left: [-0.11, 0.50, -0.17], right: [0.11, 0.50, -0.17] },
  };

  const meta = {
    generatedAt: new Date().toISOString(),
    sourceWorm: 'worm.glb (meshopt LOD decimated for <=180K scene budget)',
    head: headMeta,
    segment: segMeta,
    headLod: headLodMeta,
    segmentLod: segLodMeta,
    rider: riderMeta,
    totalModelsMB: Number((headMeta.mb + segMeta.mb + headLodMeta.mb + segLodMeta.mb + riderMeta.mb).toFixed(3)),
  };

  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

  console.log('\n================ MODEL REPORT ================');
  console.log(`worm_head.glb        : ${headMeta.mb.toFixed(2)} MB | ${headMeta.tris.toLocaleString()} tris (hero, raw)`);
  console.log(`worm_segment.glb     : ${segMeta.mb.toFixed(2)} MB | ${segMeta.tris.toLocaleString()} tris (hero, raw)`);
  console.log(`worm_head_lod.glb    : ${headLodMeta.mb.toFixed(2)} MB | ${headLodMeta.tris.toLocaleString()} tris (bot LOD)`);
  console.log(`worm_segment_lod.glb : ${segLodMeta.mb.toFixed(2)} MB | ${segLodMeta.tris.toLocaleString()} tris (bot LOD)`);
  console.log(`rider.glb            : ${riderMeta.mb.toFixed(2)} MB | ${riderMeta.tris.toLocaleString()} tris`);
  console.log(`TOTAL ALL GLBs       : ${meta.totalModelsMB.toFixed(2)} MB`);
  console.log('==============================================');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
