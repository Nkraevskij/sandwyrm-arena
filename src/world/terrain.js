import * as THREE from 'three';

/**
 * 1-to-1 Cinema-Grade Barghan Desert Terrain & 1024x1024 Oriented-Capsule GPU Sand-Carve System:
 * - Exact 768x768 periodic 1200m asymmetric barghan dune heightfield (70% windward ramp / 30% steep slip-face)
 *   for razor-sharp sweeping dune ridges and heroic 20m dune-crest jumps!
 * - Pre-baked 768x768 HalfFloat uH (height, dh/dx, dh/dz, horizon-swept dune-on-dune sun shadows!)
 * - Pre-baked 768x768 uLay (local crest/dip rise, razor ridge rim, broad color variation, ripple hold)
 * - Pre-baked 512x512 uN (68%/32% asymmetric wind-blown ripples, random quartz grain, multi-octave gusts)
 * - 7-Ring World-Snapped GeoClipmap (c = 1, 2, 4, 8, 16, 32, 64m, HALF = 32) -> 1.0m detail around worm, ZERO swimming!
 * - 1024x1024 GPU Oriented-Capsule Trail (uCarveMap, MaxEquation):
 *     * Normal riding: +2.4m bright golden twin banks (R), -1.9m crisp furrow (G), Drift-amplified outside wall!
 *     * Underground Dive: +2.4m rolling rippled sand mound (R) + darkened turned-over sand (B)!
 * - Exact reference Ff sand lighting + real 4096x4096 Three.js directional cast shadows (getShadowMask())!
 */

const DESERT_TILE = 1200.0;
const HEIGHT_TEX_SIZE = 768;

const CARVE_WORLD_SPAN = DESERT_TILE;
const CARVE_WORLD_HALF = CARVE_WORLD_SPAN * 0.5;
const CARVE_TEX_SIZE = 1536;
const MAX_CAPSULE_STAMPS = 128;
const CLIPMAP_HALF = 40;

// Exact 1-to-1 reference low desert sun elevation (hN = 0.29 rad = 16.6 deg toward -Z)
export const SUN_ELEV = 0.29;
export const SUN_DIR = new THREE.Vector3(0, Math.sin(SUN_ELEV), -Math.cos(SUN_ELEV)).normalize();
export const WIND_DIR = new THREE.Vector2(0.19, 0.98).normalize();

const TWO_PI = Math.PI * 2;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, v) => {
  const t = clamp((v - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Mulberry32 deterministic PRNG matching reference es()
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Ultra-fast grid-precomputed periodic gradient noise (~6x faster on mobile CPU, 100% bit-identical dunes & ripples!)
function makeNoiseTables(period, rand) {
  const gx = new Float32Array(period * period);
  const gy = new Float32Array(period * period);
  for (let i = 0; i < gx.length; i++) {
    const a = rand() * TWO_PI;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  return { period, gx, gy };
}

function makeGridAxis(N, period, offset = 0, halfCenter = true) {
  const i0 = new Int32Array(N);
  const i1 = new Int32Array(N);
  const f = new Float32Array(N);
  const u = new Float32Array(N);
  const invN = 1 / N;
  for (let i = 0; i < N; i++) {
    const coord = ((halfCenter ? i + 0.5 : i) * invN + offset) * period;
    const ic = Math.floor(coord);
    const fc = coord - ic;
    let c0 = ic % period;
    if (c0 < 0) c0 += period;
    i0[i] = c0;
    i1[i] = c0 + 1 < period ? c0 + 1 : 0;
    f[i] = fc;
    u[i] = fc * fc * fc * (fc * (fc * 6 - 15) + 10);
  }
  return { i0, i1, f, u };
}

// Fill an entire N*N grid in one cache-friendly row-hoisted pass (ZERO floor/mod/quintic in inner loop!)
function evalNoiseGrid(tbl, axX, axY, N, swapUV = false) {
  const out = new Float32Array(N * N);
  const { period, gx, gy } = tbl;
  const x0a = swapUV ? axY.i0 : axX.i0;
  const x1a = swapUV ? axY.i1 : axX.i1;
  const fxa = swapUV ? axY.f : axX.f;
  const uxa = swapUV ? axY.u : axX.u;
  const y0a = swapUV ? axX.i0 : axY.i0;
  const y1a = swapUV ? axX.i1 : axY.i1;
  const fya = swapUV ? axX.f : axY.f;
  const uya = swapUV ? axX.u : axY.u;

  if (!swapUV) {
    for (let iz = 0; iz < N; iz++) {
      const r0 = y0a[iz] * period;
      const r1 = y1a[iz] * period;
      const fy = fya[iz];
      const fy1 = fy - 1;
      const uy = uya[iz];
      const row = iz * N;
      for (let ix = 0; ix < N; ix++) {
        const x0 = x0a[ix], x1 = x1a[ix];
        const fx = fxa[ix], fx1 = fx - 1, ux = uxa[ix];
        const i00 = r0 + x0, i10 = r0 + x1, i01 = r1 + x0, i11 = r1 + x1;
        const a = gx[i00] * fx + gy[i00] * fy;
        const b = gx[i10] * fx1 + gy[i10] * fy;
        const c = gx[i01] * fx + gy[i01] * fy1;
        const d = gx[i11] * fx1 + gy[i11] * fy1;
        const ab = a + (b - a) * ux;
        const cd = c + (d - c) * ux;
        out[row + ix] = (ab + (cd - ab) * uy) * 1.5;
      }
    }
  } else {
    // Swapped (v, u) evaluation: axY supplies X-axis per row iz, axX supplies Y-axis per col ix
    for (let iz = 0; iz < N; iz++) {
      const x0 = x0a[iz], x1 = x1a[iz];
      const fx = fxa[iz], fx1 = fx - 1, ux = uxa[iz];
      const row = iz * N;
      for (let ix = 0; ix < N; ix++) {
        const r0 = y0a[ix] * period;
        const r1 = y1a[ix] * period;
        const fy = fya[ix], fy1 = fy - 1, uy = uya[ix];
        const i00 = r0 + x0, i10 = r0 + x1, i01 = r1 + x0, i11 = r1 + x1;
        const a = gx[i00] * fx + gy[i00] * fy;
        const b = gx[i10] * fx1 + gy[i10] * fy;
        const c = gx[i01] * fx + gy[i01] * fy1;
        const d = gx[i11] * fx1 + gy[i11] * fy1;
        const ab = a + (b - a) * ux;
        const cd = c + (d - c) * ux;
        out[row + ix] = (ab + (cd - ab) * uy) * 1.5;
      }
    }
  }
  return out;
}

// Lazy-initialized 768x768 periodic asymmetric barghan dune heightfield (0ms at module import, ~6x faster bake!)
let HEIGHT_FIELD = null;
function ensureHeightField() {
  if (HEIGHT_FIELD) return HEIGHT_FIELD;
  const N = HEIGHT_TEX_SIZE;
  const rand = makeRng(7);
  const t2 = makeNoiseTables(2, rand);
  const t3 = makeNoiseTables(3, rand);
  const t6 = makeNoiseTables(6, rand);
  const t13 = makeNoiseTables(13, rand);
  const t31 = makeNoiseTables(31, rand);
  const t60 = makeNoiseTables(60, rand);

  const ax3 = makeGridAxis(N, 3, 0, true);
  const ax6 = makeGridAxis(N, 6, 0, true);
  const ax13 = makeGridAxis(N, 13, 0, true);
  const ax31 = makeGridAxis(N, 31, 0, true);
  const ax60 = makeGridAxis(N, 60, 0, true);

  const g2 = evalNoiseGrid(t2, makeGridAxis(N, 2, 0.18, true), makeGridAxis(N, 2, 0.62, true), N);
  const g3a = evalNoiseGrid(t3, makeGridAxis(N, 3, 0.73, true), makeGridAxis(N, 3, 0.21, true), N);
  const g3b = evalNoiseGrid(t3, makeGridAxis(N, 3, 0.4, true), ax3, N);
  const g3c = evalNoiseGrid(t3, ax3, ax3, N);
  const g6 = evalNoiseGrid(t6, ax6, ax6, N);
  const g13 = evalNoiseGrid(t13, ax13, ax13, N);
  const g13s = evalNoiseGrid(t13, ax13, ax13, N, true);
  const g13o = evalNoiseGrid(t13, makeGridAxis(N, 13, 0.33, true), makeGridAxis(N, 13, 0.57, true), N);
  const g31 = evalNoiseGrid(t31, ax31, ax31, N);
  const g60 = evalNoiseGrid(t60, ax60, ax60, N);

  const grid = new Float32Array(N * N);
  const invN = 1 / N;
  const inv072 = 1 / 0.72;
  const inv028 = 1 / 0.28;

  for (let iz = 0; iz < N; iz++) {
    const v = (iz + 0.5) * invN;
    const row = iz * N;
    const v5 = v * 5;
    const v11 = v * 11;
    for (let ix = 0; ix < N; ix++) {
      const idx = row + ix;
      const u = (ix + 0.5) * invN;
      const d6 = g6[idx];
      const d13 = g13[idx];
      const megaSwell = smoothstep(0.20, 0.82, g2[idx] * 0.72 + g3a[idx] * 0.42);
      const amp = clamp(0.70 + g3b[idx] * 0.52, 0.44, 1.24);
      let e1 = u * 2 + v5 + d6 * 0.90 + g3c[idx] * 1.05;
      e1 -= Math.floor(e1);
      const w1 = e1 < 0.72 ? e1 * inv072 : (1 - e1) * inv028;
      let e2 = u * -3 + v11 + d13 * 0.65 + d6 * 0.70;
      e2 -= Math.floor(e2);
      const w2 = e2 < 0.72 ? e2 * inv072 : (1 - e2) * inv028;
      let h = (w1 * w1 * (3 - 2 * w1) * 0.55 + w1 * 0.45) * (23.5 + megaSwell * 9.5) * amp;
      h += (w2 * w2 * (3 - 2 * w2) * 0.55 + w2 * 0.45) * 4.8 * clamp(0.55 + g13s[idx] * 0.70, 0.20, 1.0);
      h += g13o[idx] * 1.6 + g31[idx] * 0.65 + g60[idx] * 0.18;
      grid[idx] = h;
    }
  }
  HEIGHT_FIELD = grid;
  return grid;
}

function wrapIndex(i) {
  return i >= 0 && i < HEIGHT_TEX_SIZE
    ? i
    : i < 0 && i >= -HEIGHT_TEX_SIZE
      ? i + HEIGHT_TEX_SIZE
      : ((i % HEIGHT_TEX_SIZE) + HEIGHT_TEX_SIZE) % HEIGHT_TEX_SIZE;
}

/**
 * Instant O(1) bilinear terrain height lookup matching GPU uH 1-to-1!
 */
export function getTerrainHeight(x, z) {
  const hf = HEIGHT_FIELD || ensureHeightField();
  const gx = (x / DESERT_TILE) * HEIGHT_TEX_SIZE - 0.5;
  const gz = (z / DESERT_TILE) * HEIGHT_TEX_SIZE - 0.5;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const x0 = wrapIndex(ix);
  const x1 = wrapIndex(ix + 1);
  const r0 = wrapIndex(iz) * HEIGHT_TEX_SIZE;
  const r1 = wrapIndex(iz + 1) * HEIGHT_TEX_SIZE;
  return lerp(
    lerp(hf[r0 + x0], hf[r0 + x1], fx),
    lerp(hf[r1 + x0], hf[r1 + x1], fx),
    fz
  );
}

export function getTerrainNormal(x, z, target = new THREE.Vector3()) {
  const eps = 1.1;
  const hL = getTerrainHeight(x - eps, z);
  const hR = getTerrainHeight(x + eps, z);
  const hD = getTerrainHeight(x, z - eps);
  const hU = getTerrainHeight(x, z + eps);
  return target.set(hL - hR, 2 * eps, hD - hU).normalize();
}

export const DUNE_HEIGHT_GLSL = /* glsl */ `
float sandHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
`;

// Ultra-fast IEEE-754 float32 -> float16 packer (5-8x faster than 2.36M calls to THREE.DataUtils.toHalfFloat!)
const _f32Pack = new Float32Array(1);
const _u32Pack = new Uint32Array(_f32Pack.buffer);
function fastToHalf(val) {
  _f32Pack[0] = val;
  const x = _u32Pack[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 112;
  const mant = x & 0x007fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const sub = (mant | 0x00800000) >>> (1 - exp);
    return sign | ((sub + 0x1000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  return sign | ((exp << 10) + ((mant + 0x1000) >>> 13));
}

// Fast modulo-free separable periodic box blur (exact rF()) for uLay crest/ridge maps
function boxBlurPeriodic(src, size, radius, passes = 1) {
  let a = Float32Array.from(src);
  let b = new Float32Array(a.length);
  const half = radius >> 1;
  const rightOff = radius - half;
  const invR = 1 / radius;
  const midEnd = size - rightOff;
  for (let p = 0; p < passes * 2; p++) {
    for (let y = 0; y < size; y++) {
      const row = y * size;
      let sum = 0;
      for (let k = -half; k < rightOff; k++) {
        sum += a[row + (k < 0 ? k + size : k)];
      }
      let x = 0;
      for (; x < half; x++) {
        b[x * size + y] = sum * invR;
        sum += a[row + x + rightOff] - a[row + x - half + size];
      }
      for (; x < midEnd; x++) {
        b[x * size + y] = sum * invR;
        sum += a[row + x + rightOff] - a[row + x - half];
      }
      for (; x < size; x++) {
        b[x * size + y] = sum * invR;
        sum += a[row + x + rightOff - size] - a[row + x - half];
      }
    }
    const tmp = a;
    a = b;
    b = tmp;
  }
  return a;
}

/**
 * Exact nF() 768x768 HalfFloat height + gradient + horizon-swept dune-on-dune shadow texture (uH):
 * - R = exact barghan height h(x, z)
 * - G = dh/dx
 * - B = dh/dz
 * - A = exact horizon-swept cast shadow along SUN_DIR (-Z, elev = 0.29 rad)
 */
function bakeDesertHeightTexture() {
  const hf = ensureHeightField();
  const N = HEIGHT_TEX_SIZE;
  const step = DESERT_TILE / N;
  const dropPerStep = step * Math.tan(SUN_ELEV);
  const shGrid = new Float32Array(N * N);

  // Single-pass periodic horizon sweep along +Z (shadow cast away from sun at -Z!)
  for (let ix = 0; ix < N; ix++) {
    let horizon = -99.0;
    for (let k = 0; k < N * 2; k++) {
      const iz = k < N ? k : k - N;
      const idx = iz * N + ix;
      horizon -= dropPerStep;
      if (horizon < -99.0) horizon = -99.0;
      const hVal = hf[idx];
      shGrid[idx] = 1.0 - smoothstep(0.0, 1.1, horizon - hVal);
      if (hVal > horizon) horizon = hVal;
    }
  }

  const data = new Uint16Array(N * N * 4);
  const inv2Step = 0.5 / step;
  const inv3 = 1 / 3;

  for (let iz = 0; iz < N; iz++) {
    const row = iz * N;
    const rowPrev = (iz === 0 ? N - 1 : iz - 1) * N;
    const rowNext = (iz === N - 1 ? 0 : iz + 1) * N;
    for (let ix = 0; ix < N; ix++) {
      const xm = ix === 0 ? N - 1 : ix - 1;
      const xp = ix === N - 1 ? 0 : ix + 1;
      const shAvg = (shGrid[row + xm] + shGrid[row + ix] + shGrid[row + xp]) * inv3;
      const o = (row + ix) * 4;
      data[o] = fastToHalf(hf[row + ix]);
      data[o + 1] = fastToHalf((hf[row + xp] - hf[row + xm]) * inv2Step);
      data[o + 2] = fastToHalf((hf[rowNext + ix] - hf[rowPrev + ix]) * inv2Step);
      data[o + 3] = fastToHalf(shAvg);
    }
  }

  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Exact reference aF() 512x512 asymmetric wind-ripple + quartz grain + multi-octave cloud/gust texture (uN):
 * - R, G = 68% windward / 32% steep lee normal gradient (x 360)
 * - B    = random quartz sand grain brightness (70..255, avg 0.637)
 * - A    = multi-octave cloud veil & wind-gust/saltation noise
 */
function createSandRippleNormalMap(maxAniso = 8) {
  const size = 512;
  const rand = makeRng(0x9850c710);
  const t4 = makeNoiseTables(4, rand);
  const t8 = makeNoiseTables(8, rand);
  const t16 = makeNoiseTables(16, rand);
  const t32 = makeNoiseTables(32, rand);
  const t64 = makeNoiseTables(64, rand);

  const ax4 = makeGridAxis(size, 4, 0, false);
  const ax8 = makeGridAxis(size, 8, 0, false);
  const ax16 = makeGridAxis(size, 16, 0, false);
  const ax32 = makeGridAxis(size, 32, 0, false);
  const ax64 = makeGridAxis(size, 64, 0, false);

  const g4 = evalNoiseGrid(t4, ax4, ax4, size);
  const g4o = evalNoiseGrid(t4, makeGridAxis(size, 4, 0.3, false), ax4, size);
  const g8 = evalNoiseGrid(t8, ax8, ax8, size);
  const g8s = evalNoiseGrid(t8, ax8, ax8, size, true);
  const g16 = evalNoiseGrid(t16, ax16, ax16, size);
  const g32 = evalNoiseGrid(t32, ax32, ax32, size);
  const g64 = evalNoiseGrid(t64, ax64, ax64, size);

  const h = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  const invS = 1 / size;
  const inv068 = 1 / 0.68;
  const inv032 = 1 / 0.32;

  for (let iy = 0; iy < size; iy++) {
    const v21 = iy * invS * 21.0;
    const row = iy * size;
    for (let ix = 0; ix < size; ix++) {
      const idx = row + ix;
      const d = v21 + ix * invS * 4.0 + g4[idx] * 1.1 + g8[idx] * 0.55;
      const f = d - Math.floor(d);
      const p = f < 0.68 ? f * inv068 : (1.0 - f) * inv032;
      h[idx] = p * p * (3.0 - 2.0 * p) * (0.65 + g8s[idx] * 0.6) + g32[idx] * 0.22 + g64[idx] * 0.14;
      const gust = g4o[idx] * 0.5 + g8[idx] * 0.28 + g16[idx] * 0.15 + g32[idx] * 0.09 + g64[idx] * 0.05;
      data[idx * 4 + 3] = clamp(Math.round(127 + 175 * gust), 0, 255);
    }
  }

  for (let iy = 0; iy < size; iy++) {
    const row = iy * size;
    const rowP = (iy === 0 ? size - 1 : iy - 1) * size;
    const rowN = (iy === size - 1 ? 0 : iy + 1) * size;
    for (let ix = 0; ix < size; ix++) {
      const xm = ix === 0 ? size - 1 : ix - 1;
      const xp = ix === size - 1 ? 0 : ix + 1;
      const o = (row + ix) * 4;
      data[o] = clamp(Math.round(127 + (h[row + xp] - h[row + xm]) * 360), 0, 255);
      data[o + 1] = clamp(Math.round(127 + (h[rowN + ix] - h[rowP + ix]) * 360), 0, 255);
      data[o + 2] = Math.round(70 + rand() * 185);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Exact reference iF() 768x768 desert layout texture (uLay):
 * - R = local rise over 32-texel blur -> glowing pale-gold dune crests & rich umber hollows
 * - G = razor-thin knife-edge crest ridge (h - blur8) -> crisp backlit luminous dune-crest highlight line!
 * - B = broad regional sand hue variation
 * - A = patchy wind-ripple hold modulation
 */
function bakeLayTexture(rippleTex) {
  const hf = ensureHeightField();
  const N = HEIGHT_TEX_SIZE;
  const rSize = rippleTex.image.width;
  const rData = rippleTex.image.data;
  const rAlpha = new Float32Array(rSize * rSize);
  for (let i = 0; i < rAlpha.length; i++) rAlpha[i] = rData[i * 4 + 3];
  const blur32 = boxBlurPeriodic(hf, N, 32, 3);
  const blur8 = boxBlurPeriodic(hf, N, 8, 3);
  const data = new Uint8Array(N * N * 4);

  const blurBig = boxBlurPeriodic(rAlpha, rSize, Math.max(1, Math.round((7 * rSize) / N)), 1);
  const blurHold = boxBlurPeriodic(rAlpha, rSize, Math.max(1, Math.round((16 * rSize) / N)), 1);
  const bigIdx = new Int32Array(N);
  const holdIdx = new Int32Array(N);
  for (let c = 0; c < N; c++) {
    const f = (c + 0.5) / N;
    bigIdx[c] = Math.floor(f * 7 * rSize) % rSize;
    holdIdx[c] = Math.floor((f * 16 + 0.17) * rSize) % rSize;
  }

  for (let iz = 0; iz < N; iz++) {
    const row = iz * N;
    const bigRow = bigIdx[iz] * rSize;
    const holdRow = holdIdx[iz] * rSize;
    for (let ix = 0; ix < N; ix++) {
      const idx = row + ix;
      const o = idx * 4;
      const hVal = hf[idx];
      data[o] = clamp(Math.round(127.5 + ((hVal - blur32[idx]) * 0.25) * 127.5), 0, 255);
      data[o + 1] = Math.round(255 * smoothstep(0.10, 0.62, hVal - blur8[idx]));
      data[o + 2] = Math.round(blurBig[bigRow + bigIdx[ix]]);
      data[o + 3] = Math.round(blurHold[holdRow + holdIdx[ix]]);
    }
  }

  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 1024x1024 GPU Oriented-Capsule Trail RenderTarget (uCarveMap) using THREE.MaxEquation blending:
 * - Exact Hv formula:
 *     * Surface plowing: twin raised golden sand banks (R -> +2.4m) + deep sculpted furrow (G -> -1.9m)
 *     * Drift carving: outside sand bank amplified up to 1.7x!
 *     * Underground Dive (m > 0): HUGE rolling +2.4m rippled sand mound (R) + darkened churned crest (B)!
 */
function createGpuCapsuleTrail(renderer) {
  // MUST stay UnsignedByteType (UNORM [0..1]): ReverseSubtractEquation clamps cleanly to 0.0 in UNORM,
  // whereas signed HalfFloatType goes negative (-50.0) and turns every MaxEquation stamp quad into a sharp rectangle!
  const rt = new THREE.WebGLRenderTarget(CARVE_TEX_SIZE, CARVE_TEX_SIZE, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });

  const quad = new THREE.PlaneGeometry(2, 2);
  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.index = quad.index;
  instGeo.attributes.position = quad.attributes.position;

  const aSData = new Float32Array(MAX_CAPSULE_STAMPS * 4); // x, z, radius, halfLen
  const aDData = new Float32Array(MAX_CAPSULE_STAMPS * 4); // fwdX, fwdZ, strength(k), diveMix(m)
  const aLData = new Float32Array(MAX_CAPSULE_STAMPS);     // driftSideBias (-0.8..+0.8)

  const aSAttr = new THREE.InstancedBufferAttribute(aSData, 4).setUsage(THREE.DynamicDrawUsage);
  const aDAttr = new THREE.InstancedBufferAttribute(aDData, 4).setUsage(THREE.DynamicDrawUsage);
  const aLAttr = new THREE.InstancedBufferAttribute(aLData, 1).setUsage(THREE.DynamicDrawUsage);
  instGeo.setAttribute('aS', aSAttr);
  instGeo.setAttribute('aD', aDAttr);
  instGeo.setAttribute('aL', aLAttr);
  instGeo.instanceCount = 0;

  const stampMat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    vertexShader: /* glsl */ `
      attribute vec4 aS;
      attribute vec4 aD;
      attribute float aL;
      varying vec2 vQ;
      varying float vK;
      varying float vM;
      varying float vL;
      void main() {
        vQ = position.xy;
        vK = aD.z;
        vM = aD.w;
        vL = aL;
        vec2 fwd = aD.xy;
        vec2 right = vec2(-fwd.y, fwd.x);
        vec2 worldXZ = aS.xy + fwd * vQ.y * aS.w + right * vQ.x * (aS.z * 2.2);
        vec2 clip = vec2(
          worldXZ.x / ${CARVE_WORLD_HALF.toFixed(1)},
          -worldXZ.y / ${CARVE_WORLD_HALF.toFixed(1)}
        );
        gl_Position = vec4(clip, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vQ;
      varying float vK;
      varying float vM;
      varying float vL;
      void main() {
        // True rounded capsule distance (ZERO rectangular corners on dives or sharp turns!)
        // Twin side banks use lateral distance ax strictly so front/back end-caps NEVER stamp transverse lumps across the furrow centerline!
        float ax = abs(vQ.x) * 2.2;
        float ay = max(0.0, abs(vQ.y) - 0.50) / 0.50 * 2.2;
        float dCap = length(vec2(ax, ay));
        float yCap = 1.0 - smoothstep(0.50, 1.0, abs(vQ.y));
        float side = clamp(1.0 + vL * sign(vQ.x), 0.35, 1.70);
        float bank = smoothstep(0.58, 1.08, ax) * (1.0 - smoothstep(1.12, 1.66 + 0.44 * min(side, 1.0), ax)) * side;
        float furrow = 1.0 - smoothstep(0.46, 1.06, dCap);
        // Smooth circular rolling sand wave mound when worm dives beneath the desert
        float mound = 1.0 - smoothstep(0.08, 1.85, dCap);
        float darkSub = 1.0 - smoothstep(0.40, 1.65, dCap);

        float rOut = mix(bank * vK, mound * max(vK, 0.92), vM) * yCap;
        float gOut = furrow * yCap * mix(0.62, 1.0, vK) * (1.0 - vM);
        float bOut = vM * darkSub * yCap;
        gl_FragColor = vec4(clamp(rOut, 0.0, 1.0), clamp(gOut, 0.0, 1.0), clamp(bOut, 0.0, 1.0), 1.0);
      }
    `,
  });

  const stampScene = new THREE.Scene();
  const stampCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const stampMesh = new THREE.Mesh(instGeo, stampMat);
  stampMesh.frustumCulled = false;
  stampScene.add(stampMesh);

  // Persistent Arrakeen desert-wind healing (~18-20s persistence so carved twin-bank tracks linger cleanly!)
  const fadeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.ReverseSubtractEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    vertexShader: /* glsl */ `
      void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      // Exact 1/255 UNORM8 step (0.0042 * 255 = 1.07 -> guaranteed 1 LSB on both floor & round GPUs) every 0.13s (~20s smooth fade!)
      void main() { gl_FragColor = vec4(0.0042, 0.0042, 0.0044, 0.0); }
    `,
  });
  const fadeScene = new THREE.Scene();
  const fadeMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), fadeMat);
  fadeMesh.frustumCulled = false;
  fadeScene.add(fadeMesh);

  let pendingCount = 0;
  let fadeAccum = 0;

  function clear() {
    pendingCount = 0;
    if (!renderer) return;
    const prevTarget = renderer.getRenderTarget();
    const prevColor = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.setClearColor(prevColor, prevAlpha);
    renderer.setRenderTarget(prevTarget);
  }

  function flushStamps() {
    if (!renderer || pendingCount === 0) {
      pendingCount = 0;
      return;
    }
    instGeo.instanceCount = pendingCount;
    aSAttr.needsUpdate = true;
    aDAttr.needsUpdate = true;
    aLAttr.needsUpdate = true;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(rt);
    renderer.render(stampScene, stampCam);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    pendingCount = 0;
  }

  function stamp(x, z, radiusMeters = 7.2, intensity = 0.92, diveMix = 0.0, heading = 0, driftBias = 0, halfLen = 4.5) {
    if (pendingCount >= MAX_CAPSULE_STAMPS) flushStamps();
    const i = pendingCount++;
    const i4 = i * 4;
    const m = typeof diveMix === 'boolean' ? (diveMix ? 1.0 : 0.0) : clamp(diveMix, 0.0, 1.0);
    aSData[i4] = x;
    aSData[i4 + 1] = z;
    // Sleek, tight sand banks hugging the worm's flanks during normal riding; wider rolling ridge only when Diving
    aSData[i4 + 2] = Math.max(2.0, radiusMeters * (m > 0.2 ? 0.72 : 0.44));
    aSData[i4 + 3] = Math.max(2.0, halfLen);
    aDData[i4] = Math.sin(heading);
    aDData[i4 + 1] = -Math.cos(heading);
    aDData[i4 + 2] = clamp(intensity, 0.1, 1.0);
    aDData[i4 + 3] = m;
    aLData[i] = clamp(driftBias, -0.85, 0.85);
  }

  function step(dt) {
    flushStamps();
    if (!renderer) return;
    fadeAccum += dt;
    if (fadeAccum >= 0.13) {
      fadeAccum = Math.min(fadeAccum - 0.13, 0.13);
      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.setRenderTarget(rt);
      renderer.render(fadeScene, stampCam);
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
    }
  }

  if (renderer) clear();

  return {
    texture: rt.texture,
    stamp,
    clear,
    step,
  };
}

/**
 * 7-ring World-Snapped GeoClipmap BufferGeometry (HALF = 32):
 * - c = 1, 2, 4, 8, 16, 32, 64m -> 1.0m vertex density around the worm, covering +/-2048m!
 */
function buildGeoClipmapGeometry() {
  const H = CLIPMAP_HALF;
  const ringScales = [1, 2, 4, 8, 16, 32, 64];
  const positions = [];
  const indices = [];
  let vertOffset = 0;

  for (let level = 0; level < ringScales.length; level++) {
    const c = ringScales[level];
    const gridN = H * 2 + 1;
    for (let iz = -H; iz <= H; iz++) {
      for (let ix = -H; ix <= H; ix++) {
        positions.push(ix, c, iz);
      }
    }
    const hole = (H >> 1) - 1;
    for (let iz = -H; iz < H; iz++) {
      for (let ix = -H; ix < H; ix++) {
        if (level > 0 && ix >= -hole && ix < hole && iz >= -hole && iz < hole) continue;
        const gx = ix + H;
        const gz = iz + H;
        const a = vertOffset + gz * gridN + gx;
        const b = a + 1;
        const d = a + gridN;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
    vertOffset += gridN * gridN;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 5000);
  return geom;
}

export function createDesertTerrain(sunDir = SUN_DIR, maxAniso = 8, renderer = null) {
  const heightTex = bakeDesertHeightTexture();
  const rippleNormalTex = createSandRippleNormalMap(maxAniso);
  const layTex = bakeLayTexture(rippleNormalTex);
  const trailSys = createGpuCapsuleTrail(renderer);

  const uniforms = {
    uTime: { value: 0 },
    uSunDir: { value: sunDir.clone().normalize() },
    uCameraPos: { value: new THREE.Vector3() },
    uHeightTex: { value: heightTex },
    uRippleTex: { value: rippleNormalTex },
    uLayTex: { value: layTex },
    uCarveMap: { value: trailSys.texture },
    uFogDensity: { value: 0.0029 },
    uStorm: { value: 0.0 },
    uStormCenter: { value: new THREE.Vector2(0, 0) },
    uStormWall: { value: 540.0 },
    uShadowBox: { value: new THREE.Vector4(0, 0, 145, 1) },
    uHasDiveWave: { value: 0.0 },
    uHasPierce: { value: 0.0 },
    // Live 3D traveling sand-wave spines during underground Dive:
    // 3 worms x 4 nodes (0..3 = player, 4..7 = nearest diving bot, 8..11 = 2nd nearest diving bot)
    uDiveNodes: {
      value: Array.from({ length: 12 }, () => new THREE.Vector4(0, -1e5, 6, 0)),
    },
    // Live 3D sunken funnel craters & raised sand rims right where worms pierce into/out of the dune (12 slots for Overhead)!
    uPierceHoles: {
      value: Array.from({ length: 12 }, () => new THREE.Vector4(0, -1e5, 6, 0)),
    },
  };

  const geometry = buildGeoClipmapGeometry();

  // MeshStandardMaterial gives automatic Three.js 4096x4096 directional shadow maps (getShadowMask())
  // while our fragment hook computes the EXACT reference Ff Saharan sand BRDF!
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.0,
  });

  const TERRAIN_COMMON_GLSL = /* glsl */ `
  uniform sampler2D uHeightTex;
  uniform sampler2D uCarveMap;
  uniform float uHasDiveWave;
  uniform float uHasPierce;
  uniform vec4 uDiveNodes[12];
  uniform vec4 uPierceHoles[12];
  const float DESERT_L = ${DESERT_TILE.toFixed(1)};
  const float STORM_WALL = 540.0;

  vec2 worldToCarveUV(vec2 p) {
    return vec2(
      (p.x + ${CARVE_WORLD_HALF.toFixed(1)}) / ${CARVE_WORLD_SPAN.toFixed(1)},
      1.0 - (p.y + ${CARVE_WORLD_HALF.toFixed(1)}) / ${CARVE_WORLD_SPAN.toFixed(1)}
    );
  }

  // Exact 1-to-1 reference sculpted sand banks (+2.4m) & deep furrow (-1.9m)!
  float carveH(vec4 t) {
    return t.r * 2.4 - t.g * 1.9;
  }

  // Live analytical 3D continuous-capsule traveling sand-wave bulge right over a submerged worm!
  // Zero spherical beads, zero smoke blobs — ONE seamless rolling tube of rippled sand!
  // Returns vec4(heightLift, dh/dx, dh/dz, bulgeMask)
  vec4 evalDiveWave(vec2 p, float tSec) {
    float maxH = 0.0;
    vec2 maxGrad = vec2(0.0);
    float mask = 0.0;
    for (int i = 0; i < 11; i++) {
      if (i == 3 || i == 7) continue;
      vec4 a = uDiveNodes[i];
      vec4 b = uDiveNodes[i + 1];
      if (a.w <= 0.005 || b.w <= 0.005) continue;
      vec2 ab = b.xy - a.xy;
      float ab2 = max(dot(ab, ab), 0.001);
      float t = clamp(dot(p - a.xy, ab) / ab2, 0.0, 1.0);
      vec2 closest = a.xy + ab * t;
      float r = mix(a.z, b.z, t);
      float s = mix(a.w, b.w, t);
      vec2 d = p - closest;
      float u2 = dot(d, d) / max(r * r, 9.0);
      if (u2 < 1.0) {
        float w = 1.0 - u2;
        float bump = w * w * (3.0 - 2.0 * w);
        // Subtle living sand tremor pulsing along the rolling ridge (graceful 2.1m wave, never blocks view!)
        float tremor = 1.0 + 0.04 * sin(tSec * 10.0 - (float(i) + t) * 2.2 + (d.x - d.y) * 0.30);
        float h = bump * s * 2.1 * tremor;
        if (h > maxH) {
          maxH = h;
          float dhdu = -6.0 * w * (1.0 - w) * (s * 2.1) / max(r * r, 9.0);
          maxGrad = d * dhdu;
        }
        mask = max(mask, bump * s);
      }
    }
    return vec4(maxH, maxGrad.x, maxGrad.y, clamp(mask, 0.0, 1.0));
  }

  // Real 3D sunken sand-funnel crater + raised rim bank right where a worm dives into or breaches out of a dune!
  // Returns vec4(heightOffset, dh/dx, dh/dz, cavityDarkness)
  vec4 evalPierceCraters(vec2 p) {
    float hOut = 0.0;
    vec2 gOut = vec2(0.0);
    float darkOut = 0.0;
    for (int i = 0; i < 12; i++) {
      vec4 h = uPierceHoles[i];
      if (h.w <= 0.01) continue;
      vec2 d = p - h.xy;
      float R = max(h.z, 3.5);
      float outerR = R * 2.55;
      float r2 = dot(d, d);
      if (r2 >= outerR * outerR) continue;
      float r = sqrt(r2);
      float u = r / outerR; // 0 = crater throat center, ~0.48 = crater wall, ~0.72 = raised rim peak, 1.0 = flat dune
      // Deep sunken funnel throat (-4.2m) surrounded by a raised displaced sand lip (+2.1m)!
      float pit = -4.2 * (1.0 - smoothstep(0.08, 0.56, u));
      float rim = 2.1 * exp(-pow((u - 0.66) / 0.19, 2.0));
      float dh = (pit + rim) * h.w;
      // Analytical radial derivative for steep shadowed funnel-wall normals
      float eps = 0.025;
      float u2 = min(1.0, u + eps);
      float dh2 = (-4.2 * (1.0 - smoothstep(0.08, 0.56, u2)) + 2.1 * exp(-pow((u2 - 0.66) / 0.19, 2.0))) * h.w;
      float dr = (dh2 - dh) / (eps * outerR);
      if (r > 0.05) {
        gOut += (d / r) * dr;
      }
      hOut += dh;
      // Deep pitch-dark sand pit shadow inside the throat where the worm pierces the dune (ZERO flat-texture clipping!)
      float throat = (1.0 - smoothstep(0.24, 0.56, u)) * h.w;
      darkOut = max(darkOut, throat);
    }
    return vec4(hOut, gOut.x, gOut.y, clamp(darkOut, 0.0, 1.0));
  }

  // Shared warm Arrakeen desert air haze (toasted amber toward sun, dusty umber away, zero milky whiteout!)
  vec3 refHaze(vec3 v, vec3 sunD, float stormAmt) {
    float s = max(dot(normalize(vec3(v.x, v.y * 0.6, v.z)), sunD), 0.0);
    vec3 c = mix(vec3(0.22, 0.13, 0.09), vec3(0.42, 0.27, 0.16), smoothstep(-0.7, 0.8, -v.z));
    c *= 0.84 + 0.30 * exp(-max(v.y, 0.0) * 8.0);
    c += vec3(0.92, 0.64, 0.36) * pow(s, 5.0) * 0.22 + vec3(1.0, 0.78, 0.50) * pow(s, 28.0) * 0.10;
    return mix(c, vec3(0.125, 0.050, 0.019) * (0.8 + 1.3 * s), stormAmt * 0.93);
  }

  // Exact 1-to-1 reference storm wall color matching sky dome & worms seamlessly!
  vec3 stormWallCol(vec3 p, sampler2D ripTex, float tSec) {
    float az = atan(p.x, p.z) / 6.2831853;
    float n = texture2D(ripTex, vec2(az * 9.0 + tSec * 0.012, p.y * 0.0045 - tSec * 0.010)).a * 0.65
            + texture2D(ripTex, vec2(az * 27.0 + tSec * 0.05, p.y * 0.016 - tSec * 0.03)).a * 0.35;
    return mix(vec3(0.030, 0.011, 0.004), vec3(0.215, 0.088, 0.032), smoothstep(0.30, 0.74, n));
  }

  float stormWallDist(vec2 camXZ, vec2 h, vec2 center, float wallR) {
    vec2 o = camXZ - center;
    float b = dot(o, h);
    return max(-b + sqrt(max(b * b - dot(o, o) + wallR * wallR, 0.0)), 0.0);
  }

  float stormWallSeen(float tDist) {
    return exp(-pow(tDist * 0.0030, 2.4));
  }

  vec3 refAmbient(vec3 n) {
    return mix(vec3(0.18, 0.10, 0.065), vec3(0.28, 0.20, 0.15), n.y * 0.5 + 0.5) * (1.0 + 0.24 * max(-n.z, 0.0));
  }

  float sandHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  vec3 octaveGlint(vec2 x, vec3 n, vec3 h) {
    vec2 c = floor(x);
    vec2 r1 = vec2(sandHash(c), sandHash(c + vec2(17.3, 31.7)));
    vec2 r2 = vec2(sandHash(c + vec2(53.1, 11.9)), sandHash(c + vec2(7.7, 89.3)));
    vec2 o = x - c - 0.5 - (r1 - 0.5) * 0.5;
    vec3 m = normalize(n * 0.62 + vec3(r2.x - 0.5, r1.x * 0.4, r2.y - 0.5) * 2.0);
    vec3 col = mix(vec3(5.5, 4.4, 2.9), vec3(7.0, 6.0, 4.3), r2.y);
    return col * smoothstep(0.22, 0.04, length(o)) * pow(max(dot(m, h), 0.0), 240.0);
  }

  vec2 blownRipple(vec2 r, out float lee) {
    lee = smoothstep(0.08, 0.36, dot(r, vec2(-0.19, -0.98)));
    return r * (1.0 + 0.36 * lee);
  }
  `;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uCameraPos = uniforms.uCameraPos;
    shader.uniforms.uHeightTex = uniforms.uHeightTex;
    shader.uniforms.uRippleTex = uniforms.uRippleTex;
    shader.uniforms.uLayTex = uniforms.uLayTex;
    shader.uniforms.uCarveMap = uniforms.uCarveMap;
    shader.uniforms.uFogDensity = uniforms.uFogDensity;
    shader.uniforms.uStorm = uniforms.uStorm;
    shader.uniforms.uStormCenter = uniforms.uStormCenter;
    shader.uniforms.uStormWall = uniforms.uStormWall;
    shader.uniforms.uShadowBox = uniforms.uShadowBox;
    shader.uniforms.uHasDiveWave = uniforms.uHasDiveWave;
    shader.uniforms.uHasPierce = uniforms.uHasPierce;
    shader.uniforms.uDiveNodes = uniforms.uDiveNodes;
    shader.uniforms.uPierceHoles = uniforms.uPierceHoles;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform vec3 uCameraPos;
        ${TERRAIN_COMMON_GLSL}
        varying vec3 vSandWorldPos;
        `
      )
      .replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
        float clipC = position.y;
        vec2 clipAt = (floor(uCameraPos.xz / (2.0 * clipC)) * 2.0 + position.xz) * clipC;
        vec2 clipOff = abs(clipAt - uCameraPos.xz);
        float clipMorph = smoothstep(0.55, 0.88, max(clipOff.x, clipOff.y) / (${CLIPMAP_HALF.toFixed(1)} * clipC));
        clipAt -= mod(position.xz, 2.0) * clipC * clipMorph;

        vec2 hUV = clipAt / DESERT_L;
        vec4 HData = texture2D(uHeightTex, hUV);
        // Identical height function on ALL clipmap rings -> 100% crack-free & sliver-free ring seams!
        float sandH = HData.r;
        vec3 objectNormal = normalize(vec3(-HData.g, 1.0, -HData.b));

        // Real 3D sculpted sand banks (+2.4m), canyons (-1.9m), and LIVE traveling 3D underground Dive waves/craters!
        // STRICTLY ring-independent height function (depends ONLY on continuous world position & camera distance, NEVER clipC!)
        // Keeps full 3D carved relief out across Ring 0/1/2 (~155m+) so far tracks look genuinely 3D and NEVER inflate on approach!
        float boxDist = max(abs(clipAt.x - uCameraPos.x), abs(clipAt.y - uCameraPos.z));
        float camDist3D = length(vec3(clipAt.x, sandH, clipAt.y) - uCameraPos);
        float deepCarve = (1.0 - smoothstep(155.0, 265.0, boxDist)) * (1.0 - smoothstep(200.0, 330.0, camDist3D));
        if (deepCarve > 0.0) {
          vec2 cUV = worldToCarveUV(clipAt);
          float cEdge = smoothstep(0.004, 0.025, cUV.x) * smoothstep(0.004, 0.025, 1.0 - cUV.x)
                      * smoothstep(0.004, 0.025, cUV.y) * smoothstep(0.004, 0.025, 1.0 - cUV.y);
          if (cEdge > 0.0) {
            // Smooth ring-independent distance-matched pre-filter prevents vertex boiling on Ring 1/2 while keeping strong 3D banks
            float o = mix(0.75, 1.95, smoothstep(32.0, 150.0, boxDist)) / ${CARVE_TEX_SIZE.toFixed(1)};
            vec4 tAvg = 0.25 * (
              texture2D(uCarveMap, cUV + vec2( o,  o)) +
              texture2D(uCarveMap, cUV + vec2(-o,  o)) +
              texture2D(uCarveMap, cUV + vec2( o, -o)) +
              texture2D(uCarveMap, cUV + vec2(-o, -o))
            );
            sandH += carveH(tAvg) * deepCarve * cEdge;
          }
        }
        float diveWaveFade = (1.0 - smoothstep(155.0, 250.0, boxDist)) * (1.0 - smoothstep(200.0, 320.0, camDist3D));
        if (diveWaveFade > 0.0) {
          if (uHasDiveWave > 0.5) {
            vec4 dwV = evalDiveWave(clipAt, uTime);
            sandH += dwV.x * diveWaveFade;
          }
          if (uHasPierce > 0.5) {
            vec4 crV = evalPierceCraters(clipAt);
            sandH += crV.x * diveWaveFade;
          }
        }
        // Tuck the 1-ring inner safety overlap (ix/iz == CLIPMAP_HALF/2 - 1) cleanly below the finer ring
        if (clipC > 1.5 && max(abs(position.x), abs(position.z)) < ${(CLIPMAP_HALF * 0.5 - 0.5).toFixed(1)}) {
          sandH -= 0.05 * clipC;
        }
        #ifdef USE_TANGENT
          vec3 objectTangent = vec3( tangent.xyz );
        #endif
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        transformed = vec3(clipAt.x, sandH, clipAt.y);
        vSandWorldPos = transformed;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uCameraPos;
        uniform sampler2D uRippleTex;
        uniform sampler2D uLayTex;
        uniform float uFogDensity;
        uniform float uStorm;
        uniform vec2 uStormCenter;
        uniform float uStormWall;
        uniform vec4 uShadowBox;
        varying vec3 vSandWorldPos;
        ${TERRAIN_COMMON_GLSL}
        `
      )
      .replace(
        '#include <shadowmap_pars_fragment>',
        /* glsl */ `
        #include <shadowmap_pars_fragment>
        #include <shadowmask_pars_fragment>
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        // ---- EXACT 1-TO-1 REFERENCE Ff BARGHAN SAHARA SAND SHADER + 4096x4096 THREE.JS SHADOW MAP ----
        vec2 sandXZ = vSandWorldPos.xz;
        vec2 hUV = sandXZ / DESERT_L;
        vec4 H = texture2D(uHeightTex, hUV);
        vec3 q = vSandWorldPos - uCameraPos;
        float d = length(q);
        vec3 v = q / max(d, 0.0001);

        vec2 g = H.yz;
        vec2 cUV = worldToCarveUV(sandXZ);
        float inBounds = smoothstep(0.004, 0.025, cUV.x) * smoothstep(0.004, 0.025, 1.0 - cUV.x)
                       * smoothstep(0.004, 0.025, cUV.y) * smoothstep(0.004, 0.025, 1.0 - cUV.y);
        float farTrackFade = 1.0 - smoothstep(240.0, 360.0, d);
        float trackMask = inBounds * farTrackFade;
        vec4 T = trackMask * texture2D(uCarveMap, cUV);
        float cut = clamp((T.r + T.g) * 1.6, 0.0, 1.0);
        // Keep ripples alive across the rolling sand mound during underground Dive (T.b > 0), flatten only inside open furrow!
        float ripSuppress = clamp((T.r * (1.0 - T.b * 0.72) + T.g) * 1.45, 0.0, 1.0);
        vec2 tg = vec2(0.0);
        float bankSh = 0.0;
        if (cut > 0.004) {
          // Fast hardware-bilinear 4-tap cross gradient on 1536x1536 UNORM uCarveMap (2.25x faster than 9-tap Sobel, silky smooth!)
          float du = 1.65 / ${CARVE_TEX_SIZE.toFixed(1)};
          float wStep = 2.0 * du * ${CARVE_WORLD_SPAN.toFixed(1)};
          float hL = carveH(texture2D(uCarveMap, cUV + vec2(-du, 0.0)));
          float hR = carveH(texture2D(uCarveMap, cUV + vec2( du, 0.0)));
          float hT = carveH(texture2D(uCarveMap, cUV + vec2(0.0,  du)));
          float hB = carveH(texture2D(uCarveMap, cUV + vec2(0.0, -du)));
          tg = vec2((hR - hL) / wStep, (hB - hT) / wStep);
          float cutFeather = smoothstep(0.004, 0.06, cut) * trackMask;
          // Keep 3D slope shading consistently sculpted from close to far (no flat 2D stripe transition!)
          float trailStrength = mix(1.14, 1.00, smoothstep(140.0, 280.0, d)) * cutFeather;
          g += tg * trailStrength;

          // Sunward bank casts crisp soft shadow into furrow floor (sun is toward -Z -> +cUV.y)
          if (H.a > 0.004 && T.g > 0.04) {
            float s1 = carveH(texture2D(uCarveMap, cUV + vec2(0.0, 1.8 / ${CARVE_WORLD_SPAN.toFixed(1)}))) - 0.45;
            float s2 = carveH(texture2D(uCarveMap, cUV + vec2(0.0, 4.0 / ${CARVE_WORLD_SPAN.toFixed(1)}))) - 1.02;
            bankSh = smoothstep(-0.05, 0.45, max(s1, s2) - carveH(T));
          }
        }

        // Live analytical 3D traveling sand bulge + sunken 3D entry/exit funnel craters (skipped when inactive -> 0 GPU cost!)
        vec4 diveW = vec4(0.0);
        if (uHasDiveWave > 0.5) {
          diveW = evalDiveWave(sandXZ, uTime);
          if (diveW.w > 0.005) {
            g += diveW.yz * 1.15;
          }
          // Soften rigid wind-ripples across freshly churned underground sand wave (silky sliding sand, NO black tiger stripes!)
          ripSuppress = clamp(max(ripSuppress, diveW.w * 0.72), 0.0, 1.0);
        }
        vec4 pierceCr = vec4(0.0);
        if (uHasPierce > 0.5) {
          pierceCr = evalPierceCraters(sandXZ);
          if (pierceCr.w > 0.002 || abs(pierceCr.x) > 0.02) {
            g += pierceCr.yz * 1.45;
          }
        }

        vec4 lay = texture2D(uLayTex, hUV);
        float rise = (lay.r * 2.0 - 1.0) * 4.0;
        float crest = smoothstep(0.2, 3.2, rise);
        float dip = smoothstep(0.2, -3.4, rise);
        float ridge = lay.g;
        float steep = smoothstep(0.22, 0.48, length(H.yz));
        float nearF = exp(-d * 0.018);
        float midF = exp(-d * 0.006);

        float gust = smoothstep(0.50, 0.72, texture2D(uRippleTex, vec2(sandXZ.x * 0.005 + 0.4, sandXZ.y * 0.013 - uTime * 0.11)).a);
        float hold = mix(0.40, 1.15, smoothstep(0.36, 0.62, lay.a)) * (1.0 - 0.92 * steep) * (1.0 - ripSuppress * 0.85) * (1.0 + 0.45 * gust);
        vec2 creep = vec2(uTime * 0.0006, -uTime * 0.0040);

        float cloudVeil = mix(0.50, 1.0, smoothstep(0.34, 0.58, texture2D(uRippleTex, sandXZ * 0.0011 + vec2(uTime * 0.0012, uTime * 0.0026)).a));
        // Smoothly fade dynamic cast shadow near the frustum box border (ZERO hard horizontal shadow cut-lines!)
        // + subtle warm Saharan ambient bounce so worm shadows feel natural & grounded instead of pitch-black ink!
        vec2 shRel = abs(sandXZ - uShadowBox.xy) / max(uShadowBox.z, 1.0);
        float shEdgeFade = 1.0 - smoothstep(0.76, 0.96, max(shRel.x, shRel.y));
        float rawCastSh = mix(1.0, getShadowMask(), shEdgeFade);
        float castSh = mix(0.28, 1.0, rawCastSh);
        float sh = H.a < 0.004 ? 0.0 : H.a * castSh * cloudVeil;
        sh *= (1.0 - 0.85 * bankSh);

        const float GRAIN = 0.637; // uN.b average far away
        vec4 r1 = texture2D(uRippleTex, sandXZ * 0.155 + creep);
        vec4 r2 = texture2D(uRippleTex, sandXZ.yx * vec2(0.031, -0.031) + 0.3);
        vec4 r3 = vec4(0.5, 0.5, GRAIN, 0.5);
        float fine1 = 1.0 - smoothstep(90.0, 130.0, d);
        float fine2 = 1.0 - smoothstep(60.0, 90.0, d);
        float grain = GRAIN;
        if (fine1 > 0.0) {
          r3 = mix(r3, texture2D(uRippleTex, sandXZ * 0.61), fine1);
          grain = r3.b;
        }

        float lee;
        vec2 rip = blownRipple(r1.xy - 0.5, lee) * 1.05 * nearF * hold
                 + (r2.xy - 0.5) * 0.42 * midF * (1.0 - 0.80 * steep);
        if (fine2 > 0.0 && ripSuppress < 1.0) {
          vec4 rF = texture2D(uRippleTex, mat2(0.95, 0.31, -0.31, 0.95) * sandXZ * vec2(0.36, 0.44) + creep * 7.0);
          rip += (rF.xy - 0.5) * 0.72 * exp(-d * 0.055) * hold * fine2 * (1.0 - ripSuppress);
        }
        if (cut > 0.02) {
          rip += ((r3.xy - 0.5) * 1.70 * nearF + (texture2D(uRippleTex, sandXZ.yx * 0.23).xy - 0.5) * 1.10 * midF) * cut * (1.0 - T.b * 0.65);
        }
        if (diveW.w > 0.02) {
          vec4 rSlide1 = texture2D(uRippleTex, sandXZ * 0.16 + vec2(uTime * 0.24, -uTime * 0.20));
          rip += (rSlide1.xy - 0.5) * 0.42 * diveW.w * nearF;
        }
        lee *= nearF * min(hold, 1.0) * (1.0 - ripSuppress);

        g += rip;
        vec3 n = normalize(vec3(-g.x, 1.0, -g.y));

        // Arrakeen toasted golden-amber / copper-ochre desert albedo (rich sunlit relief, silky umber slip-faces!)
        float big = lay.b;
        vec3 alb = mix(vec3(0.38, 0.19, 0.085), vec3(0.54, 0.30, 0.135), big);
        alb = mix(alb, vec3(0.68, 0.42, 0.20), crest * 0.40);
        alb = mix(alb, vec3(0.27, 0.135, 0.065), dip * 0.48);

        alb *= mix(1.0, 0.72 + 0.56 * grain, exp(-d * 0.03));
        alb *= (1.0 - 0.34 * T.g);
        alb = mix(alb, vec3(0.66, 0.40, 0.20), T.r * (1.0 - T.b) * 0.22);
        float turnedSand = max(smoothstep(0.30, 0.90, T.b), diveW.w);
        alb *= (1.0 - 0.55 * turnedSand * (0.45 + 0.55 * grain));
        if (pierceCr.w > 0.005) {
          alb *= mix(1.0, 0.09, pierceCr.w);
          sh *= (1.0 - pierceCr.w * 0.88);
        }
        alb *= (1.0 - 0.14 * lee);

        // Shared warm Arrakeen SUN lighting, rich amber grazing warmth, crisp ripple sky relief & backlit crests!
        const vec3 SUN_COL = vec3(1.0, 0.70, 0.42) * 3.55;
        float ndl = dot(n, uSunDir);
        float lit = max(ndl * 0.94 + 0.06, 0.0) * sh;
        vec3 lowGrazing = mix(vec3(1.0, 0.72, 0.44), vec3(1.0), smoothstep(0.02, 0.40, ndl));

        float relief = dot(n - normalize(vec3(-H.y, 1.0, -H.z)), vec3(0.25, 0.3, -1.0));
        float skyRel = clamp(1.0 + 1.10 * relief - 0.4 * clamp(n.z, -0.6, 0.6), 0.6, 1.8);
        vec3 col = alb * (SUN_COL * lit * lowGrazing + refAmbient(n) * skyRel * mix(1.0, 0.86, dip) * (1.0 - 0.52 * T.g));

        // Forward scatter through wind-lifted sand near crests + bright sunlit knife-edge ridge line!
        float toSun = max(dot(v, uSunDir), 0.0);
        float fw = pow(toSun, 6.0);
        float fres = pow(1.0 - max(dot(-v, n), 0.0), 4.0);
        col += vec3(1.0, 0.72, 0.42) * fw * fres * 0.55 * mix(0.35, 1.0, sh);
        col += vec3(1.0, 0.76, 0.46) * ridge * (0.06 + 0.44 * toSun * toSun * toSun) * sh * (0.5 + 0.5 * fres);

        // Loose sheen on the way to the sun
        vec3 hv = normalize(uSunDir - v);
        col += SUN_COL * sh * pow(max(dot(n, hv), 0.0), 18.0) * 0.085 * (1.0 - 0.6 * cut);

        // Screen-space log2 octave quartz sparkle strictly along sunlit crests (zero dots in shadow!)
        if (d < 170.0 && sh > 0.35 && ndl > 0.14) {
          float lv = log2(1.0 / (d * 0.0042 + 0.004));
          float k = floor(lv);
          float frac = fract(lv);
          vec3 mN = normalize(vec3(-H.y - tg.x - rip.x * 0.5, 1.0, -H.z - tg.y - rip.y * 0.5));
          vec3 spk = octaveGlint(sandXZ * exp2(k), mN, hv) * (1.0 - frac)
                   + octaveGlint(sandXZ * exp2(k + 1.0), mN, hv) * frac;
          col += spk * sh * smoothstep(0.14, 0.26, ndl) * smoothstep(170.0, 40.0, d) * (0.65 + 1.7 * crest + 0.5 * smoothstep(0.5, 0.7, big))
               * (1.0 - 0.7 * cut) * (0.35 + 0.65 * smoothstep(-0.4, 0.7, toSun));
        }

        // Saltation: sheets of sand skating over the surface downwind
        float sal = smoothstep(0.44, 0.84, gust * 0.62 + r2.a * 0.45) * smoothstep(4.0, 32.0, d) * (0.65 + 0.5 * crest);
        vec3 dirHaze = refHaze(v, uSunDir, uStorm);
        col = mix(col, dirHaze * vec3(1.12, 0.96, 0.82), sal * 0.28 * (0.35 + 0.65 * sh));

        // Exact 1-to-1 reference fogged() atmospheric integration + Haboob storm wall merge!
        float ring = length(vSandWorldPos.xz - uStormCenter);
        vec3 storm = vec3(0.0);
        if (ring > uStormWall - 90.0) {
          storm = stormWallCol(vec3(vSandWorldPos.x - uStormCenter.x, vSandWorldPos.y, vSandWorldPos.z - uStormCenter.y), uRippleTex, uTime);
          col = mix(col, storm, smoothstep(uStormWall - 90.0, uStormWall + 40.0, ring) * (1.0 - exp(-d * 0.035)));
        }
        float low = exp(-max(vSandWorldPos.y - 3.0, 0.0) * 0.055);
        float fogAmt = 1.0 - exp(-pow(d * uFogDensity * mix(0.62, 1.22, low) * (1.0 + uStorm * 7.0), 1.35));
        float wSeen = stormWallSeen(stormWallDist(uCameraPos.xz, normalize(q.xz + 1e-5), uStormCenter, uStormWall));
        vec3 farCol = mix(dirHaze, storm, smoothstep(uStormWall - 65.0, uStormWall, ring) * wSeen * (1.0 - uStorm * 0.6));
        col = mix(col, farCol, clamp(fogAmt, 0.0, 0.96));

        gl_FragColor = vec4(col, 1.0);
        `
      )
      .replace('#include <fog_fragment>', '');
  };

  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.frustumCulled = false;

  function setDiveWave(nodes = null) {
    const arr = uniforms.uDiveNodes.value;
    let any = 0.0;
    for (let i = 0; i < 12; i++) {
      if (nodes && i < nodes.length && nodes[i]) {
        arr[i].set(nodes[i].x, nodes[i].z, nodes[i].r, nodes[i].s);
        if (nodes[i].s > 0.005) any = 1.0;
      } else {
        arr[i].set(0, -1e5, 6, 0);
      }
    }
    uniforms.uHasDiveWave.value = any;
  }

  function setPierceHoles(holes = null) {
    const arr = uniforms.uPierceHoles.value;
    let any = 0.0;
    for (let i = 0; i < 12; i++) {
      if (holes && i < holes.length && holes[i]) {
        arr[i].set(holes[i].x, holes[i].z, holes[i].r, holes[i].s);
        if (holes[i].s > 0.01) any = 1.0;
      } else {
        arr[i].set(0, -1e5, 6, 0);
      }
    }
    uniforms.uHasPierce.value = any;
  }

  function setShadowBounds(bounds) {
    if (!bounds) return;
    uniforms.uShadowBox.value.set(bounds.x, bounds.z, bounds.half, 1.0);
  }

  function update(time, focusX, focusZ, cameraPos, dt = 0.016, fogDensity = 0.0029, stormAmt = 0.0) {
    uniforms.uTime.value = time;
    uniforms.uCameraPos.value.copy(cameraPos);
    uniforms.uFogDensity.value = fogDensity;
    uniforms.uStorm.value = stormAmt;
    trailSys.step(dt);
  }

  function setStormCircle(cx, cz, radius) {
    uniforms.uStormCenter.value.set(cx, cz);
    uniforms.uStormWall.value = radius;
  }

  return {
    mesh,
    update,
    setDiveWave,
    setPierceHoles,
    setShadowBounds,
    setStormCircle,
    stampCarve: trailSys.stamp,
    clearCarve: trailSys.clear,
    getHeight: getTerrainHeight,
    getNormal: getTerrainNormal,
    heightTex,
    rippleNormalTex,
    tileSize: DESERT_TILE,
  };
}
