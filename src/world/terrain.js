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
const CARVE_TEX_SIZE = 2048;
const MAX_CAPSULE_STAMPS = 32;
const CLIPMAP_HALF = 40;

// Lower dramatic golden sun (elev = 0.245 rad = 14.0 deg toward -Z) so sweeping dunes cast long cinematic shadows without darkening valleys
export const SUN_ELEV = 0.245;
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

// Tileable 2D periodic gradient noise matching reference gl()
function makePeriodicNoise(period, rand) {
  const gx = new Float64Array(period * period);
  const gy = new Float64Array(period * period);
  for (let i = 0; i < gx.length; i++) {
    const a = rand() * TWO_PI;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  return (u, v) => {
    const x = u * period;
    const y = v * period;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const x0 = ((ix % period) + period) % period;
    const x1 = x0 + 1 < period ? x0 + 1 : 0;
    const y0 = ((iy % period) + period) % period;
    const r0 = y0 * period;
    const r1 = y0 + 1 < period ? r0 + period : 0;
    const a = gx[r0 + x0] * fx + gy[r0 + x0] * fy;
    const b = gx[r0 + x1] * (fx - 1) + gy[r0 + x1] * fy;
    const c = gx[r1 + x0] * fx + gy[r1 + x0] * (fy - 1);
    const d = gx[r1 + x1] * (fx - 1) + gy[r1 + x1] * (fy - 1);
    return lerp(lerp(a, b, ux), lerp(c, d, ux), uy) * 1.5;
  };
}

// Generate exact 768x768 periodic asymmetric barghan dune heightfield (70% windward ramp / 30% crisp slip-face!)
const HEIGHT_FIELD = (() => {
  const rand = makeRng(7);
  const n2 = makePeriodicNoise(2, rand);
  const n3 = makePeriodicNoise(3, rand);
  const n6 = makePeriodicNoise(6, rand);
  const n13 = makePeriodicNoise(13, rand);
  const n31 = makePeriodicNoise(31, rand);
  const n60 = makePeriodicNoise(60, rand);
  const grid = new Float32Array(HEIGHT_TEX_SIZE * HEIGHT_TEX_SIZE);

  const crestWave = (e) => {
    e -= Math.floor(e);
    const t = 0.72;
    const n = e < t ? e / t : (1 - e) / 0.28;
    return n * n * (3 - 2 * n) * 0.55 + n * 0.45;
  };

  for (let iz = 0; iz < HEIGHT_TEX_SIZE; iz++) {
    const v = (iz + 0.5) / HEIGHT_TEX_SIZE;
    for (let ix = 0; ix < HEIGHT_TEX_SIZE; ix++) {
      const u = (ix + 0.5) / HEIGHT_TEX_SIZE;
      const d6 = n6(u, v);
      const d13 = n13(u, v);
      // Broad, majestic sweeping barghan dunes: moderate ~16-24m rolling crests across most of the desert,
      // with selective ~32-38m monumental megadunes rising gracefully in ~25% of the arena.
      const megaSwell = smoothstep(0.20, 0.82, n2(u + 0.18, v + 0.62) * 0.72 + n3(u + 0.73, v + 0.21) * 0.42);
      const amp = clamp(0.70 + n3(u + 0.4, v) * 0.52, 0.44, 1.24);
      let h = crestWave(u * 2 + v * 5 + d6 * 0.90 + n3(u, v) * 1.05) * (23.5 + megaSwell * 9.5) * amp;
      h += crestWave(u * -3 + v * 11 + d13 * 0.65 + d6 * 0.70) * 4.8 * clamp(0.55 + n13(v, u) * 0.70, 0.20, 1.0);
      h += n13(u + 0.33, v + 0.57) * 1.6 + n31(u, v) * 0.65 + n60(u, v) * 0.18;
      grid[iz * HEIGHT_TEX_SIZE + ix] = h;
    }
  }
  return grid;
})();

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
    lerp(HEIGHT_FIELD[r0 + x0], HEIGHT_FIELD[r0 + x1], fx),
    lerp(HEIGHT_FIELD[r1 + x0], HEIGHT_FIELD[r1 + x1], fx),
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

// Fast separable periodic box blur (exact rF()) for uLay crest/ridge maps
function boxBlurPeriodic(src, size, radius, passes = 1) {
  let a = Float32Array.from(src);
  let b = new Float32Array(a.length);
  const half = radius >> 1;
  for (let p = 0; p < passes * 2; p++) {
    for (let y = 0; y < size; y++) {
      const row = y * size;
      let sum = 0;
      for (let k = -half; k < radius - half; k++) {
        sum += a[row + ((k + size) % size)];
      }
      for (let x = 0; x < size; x++) {
        b[x * size + y] = sum / radius;
        sum += a[row + ((x + radius - half + size) % size)] - a[row + ((x - half + size) % size)];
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
  const N = HEIGHT_TEX_SIZE;
  const step = DESERT_TILE / N;
  const dropPerStep = step * Math.tan(SUN_ELEV);
  const shGrid = new Float32Array(N * N);

  // Single-pass periodic horizon sweep along +Z (shadow cast away from sun at -Z!)
  for (let ix = 0; ix < N; ix++) {
    let horizon = -99.0;
    for (let k = 0; k < N * 2; k++) {
      const iz = k % N;
      const idx = iz * N + ix;
      horizon = Math.max(horizon - dropPerStep, -99.0);
      shGrid[idx] = 1.0 - smoothstep(0.0, 1.1, horizon - HEIGHT_FIELD[idx]);
      horizon = Math.max(horizon, HEIGHT_FIELD[idx]);
    }
  }

  const data = new Uint16Array(N * N * 4);
  const toHalf = THREE.DataUtils.toHalfFloat;
  const sampleH = (x, z) => HEIGHT_FIELD[((z + N) % N) * N + ((x + N) % N)];
  const inv2Step = 0.5 / step;

  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      let shAvg = 0;
      for (let dx = -1; dx <= 1; dx++) {
        shAvg += shGrid[iz * N + ((ix + dx + N) % N)];
      }
      const o = (iz * N + ix) * 4;
      data[o] = toHalf(sampleH(ix, iz));
      data[o + 1] = toHalf((sampleH(ix + 1, iz) - sampleH(ix - 1, iz)) * inv2Step);
      data[o + 2] = toHalf((sampleH(ix, iz + 1) - sampleH(ix, iz - 1)) * inv2Step);
      data[o + 3] = toHalf(shAvg / 3.0);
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
 * - R, G = 68% windward / 32% steep lee normal gradient (x 420)
 * - B    = random quartz sand grain brightness (70..255, avg 0.637)
 * - A    = multi-octave cloud veil & wind-gust/saltation noise
 */
function createSandRippleNormalMap(maxAniso = 8) {
  const size = 512;
  const rand = makeRng(0x9850c710);
  const n4 = makePeriodicNoise(4, rand);
  const n8 = makePeriodicNoise(8, rand);
  const n16 = makePeriodicNoise(16, rand);
  const n32 = makePeriodicNoise(32, rand);
  const n64 = makePeriodicNoise(64, rand);
  const h = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);

  for (let iy = 0; iy < size; iy++) {
    const v = iy / size;
    for (let ix = 0; ix < size; ix++) {
      const u = ix / size;
      const d = v * 21.0 + u * 4.0 + n4(u, v) * 1.1 + n8(u, v) * 0.55;
      const f = d - Math.floor(d);
      const p = f < 0.68 ? f / 0.68 : (1.0 - f) / 0.32;
      h[iy * size + ix] = p * p * (3.0 - 2.0 * p) * (0.65 + n8(v, u) * 0.6) + n32(u, v) * 0.22 + n64(u, v) * 0.14;
      const gust = n4(u + 0.3, v) * 0.5 + n8(u, v) * 0.28 + n16(u, v) * 0.15 + n32(u, v) * 0.09 + n64(u, v) * 0.05;
      data[(iy * size + ix) * 4 + 3] = clamp(Math.round(127 + 175 * gust), 0, 255);
    }
  }

  const sampleR = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let iy = 0; iy < size; iy++) {
    for (let ix = 0; ix < size; ix++) {
      const o = (iy * size + ix) * 4;
      data[o] = clamp(Math.round(127 + (sampleR(ix + 1, iy) - sampleR(ix - 1, iy)) * 420), 0, 255);
      data[o + 1] = clamp(Math.round(127 + (sampleR(ix, iy + 1) - sampleR(ix, iy - 1)) * 420), 0, 255);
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
  const N = HEIGHT_TEX_SIZE;
  const rSize = rippleTex.image.width;
  const rAlpha = Float32Array.from({ length: rSize * rSize }, (_, i) => rippleTex.image.data[i * 4 + 3]);
  const blur32 = boxBlurPeriodic(HEIGHT_FIELD, N, 32, 3);
  const blur8 = boxBlurPeriodic(HEIGHT_FIELD, N, 8, 3);
  const data = new Uint8Array(N * N * 4);

  const makeSampler = (freq, off) => {
    const blurred = boxBlurPeriodic(rAlpha, rSize, Math.max(1, Math.round((freq * rSize) / N)), 1);
    const mapIdx = (c) => Math.floor((((c + 0.5) / N) * freq + off) * rSize) % rSize;
    return (x, y) => blurred[mapIdx(y) * rSize + mapIdx(x)];
  };
  const sBig = makeSampler(7, 0);
  const sHold = makeSampler(16, 0.17);

  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      const idx = iz * N + ix;
      const o = idx * 4;
      data[o] = clamp(Math.round(127.5 + ((HEIGHT_FIELD[idx] - blur32[idx]) / 4.0) * 127.5), 0, 255);
      data[o + 1] = Math.round(255 * smoothstep(0.10, 0.62, HEIGHT_FIELD[idx] - blur8[idx]));
      data[o + 2] = Math.round(sBig(ix, iz));
      data[o + 3] = Math.round(sHold(ix, iz));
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
        float ax = abs(vQ.x) * 2.2;
        float ay = max(0.0, abs(vQ.y) - 0.35) / 0.65 * 2.2;
        float dCap = length(vec2(ax, ay));
        float yCap = 1.0 - smoothstep(0.35, 1.0, abs(vQ.y));
        float side = clamp(1.0 + vL * sign(vQ.x), 0.35, 1.70);
        float bank = smoothstep(0.58, 1.08, dCap) * (1.0 - smoothstep(1.12, 1.66 + 0.44 * min(side, 1.0), dCap)) * side;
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

  // Brisk desert-wind healing (~9-10s persistence so fresh trails read crisply while old tracks vanish cleanly!)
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
      void main() { gl_FragColor = vec4(0.013, 0.014, 0.015, 0.0); }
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
    aSData[i4 + 3] = Math.max(3.2, halfLen);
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
    if (fadeAccum >= 0.24) {
      fadeAccum = 0;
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
    // Live 3D traveling sand-wave spines during underground Dive:
    // 3 worms x 4 nodes (0..3 = player, 4..7 = nearest diving bot, 8..11 = 2nd nearest diving bot)
    uDiveNodes: {
      value: Array.from({ length: 12 }, () => new THREE.Vector4(0, -1e5, 6, 0)),
    },
    // Live 3D sunken funnel craters & raised sand rims right where worms pierce into/out of the dune!
    uPierceHoles: {
      value: Array.from({ length: 4 }, () => new THREE.Vector4(0, -1e5, 6, 0)),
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
  uniform vec4 uDiveNodes[12];
  uniform vec4 uPierceHoles[4];
  const float DESERT_L = ${DESERT_TILE.toFixed(1)};
  const float STORM_WALL = 558.0;

  vec2 worldToCarveUV(vec2 p) {
    return vec2(
      (p.x + ${CARVE_WORLD_HALF.toFixed(1)}) / ${CARVE_WORLD_SPAN.toFixed(1)},
      1.0 - (p.y + ${CARVE_WORLD_HALF.toFixed(1)}) / ${CARVE_WORLD_SPAN.toFixed(1)}
    );
  }

  // Refined natural sand banks (+1.45m) & crisp furrow (-1.25m) — never fat bulbous walls on normal riding!
  float carveH(vec4 t) {
    return t.r * 1.45 - t.g * 1.25;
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
    for (int i = 0; i < 4; i++) {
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

  // Rich, warm bronze-amber desert haze (NEVER bleached white!) matching sky dome & storm base 1:1
  vec3 refHaze(vec3 v, vec3 sunD, float stormAmt) {
    float s = max(dot(normalize(vec3(v.x, v.y * 0.6, v.z)), sunD), 0.0);
    vec3 c = mix(vec3(0.22, 0.135, 0.082), vec3(0.40, 0.245, 0.140), smoothstep(-0.7, 0.8, -v.z));
    c *= 0.88 + 0.18 * exp(-max(v.y, 0.0) * 8.5);
    c += vec3(0.48, 0.28, 0.13) * pow(s, 5.0) * 0.26 + vec3(0.65, 0.42, 0.20) * pow(s, 28.0) * 0.14;
    return mix(c, vec3(0.15, 0.082, 0.042) * (0.85 + 0.65 * s), stormAmt * 0.90);
  }

  // Seamless volumetric haboob dust ground merge matching the 3D raymarched storm palette
  vec3 stormWallCol(vec3 p, sampler2D ripTex, float tSec) {
    float n = texture2D(ripTex, p.xz * 0.0044 + vec2(tSec * 0.020, -tSec * 0.013)).a * 0.62
            + texture2D(ripTex, p.xz * 0.0115 - vec2(tSec * 0.036, -tSec * 0.024)).a * 0.38;
    return mix(vec3(0.145, 0.074, 0.034), vec3(0.390, 0.232, 0.122), smoothstep(0.24, 0.78, n));
  }

  float stormWallDist(vec2 camXZ, vec2 h) {
    float b = dot(camXZ, h);
    return max(-b + sqrt(max(b * b - dot(camXZ, camXZ) + STORM_WALL * STORM_WALL, 0.0)), 0.0);
  }

  float stormWallSeen(float tDist) {
    return exp(-pow(tDist * 0.0024, 2.2));
  }

  vec3 refAmbient(vec3 n) {
    return mix(vec3(0.22, 0.115, 0.060), vec3(0.31, 0.255, 0.225), n.y * 0.5 + 0.5) * (1.0 + 0.35 * max(-n.z, 0.0));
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
    vec3 col = mix(vec3(11.0, 7.0, 3.6), vec3(12.0, 8.8, 5.6), r2.y);
    return col * smoothstep(0.30, 0.06, length(o)) * pow(max(dot(m, h), 0.0), 240.0);
  }

  vec2 blownRipple(vec2 r, out float lee) {
    lee = smoothstep(0.08, 0.36, dot(r, vec2(-0.19, -0.98)));
    return r * (1.0 + 0.45 * lee);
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

        // Real 3D sculpted sand banks (+2.4m), canyons (-1.9m), and LIVE traveling 3D underground Dive sand waves (player + bots!)
        float camDist = distance(clipAt, uCameraPos.xz);
        float deepCarve = 1.0 - smoothstep(95.0, 195.0, camDist);
        if (deepCarve > 0.0) {
          vec2 cUV = worldToCarveUV(clipAt);
          if (cUV.x > 0.006 && cUV.x < 0.994 && cUV.y > 0.006 && cUV.y < 0.994) {
            // Ring-independent carve filter offset so adjacent clipmap rings match height 1:1 at seams
            float o = 0.75 / ${CARVE_TEX_SIZE.toFixed(1)};
            vec4 tAvg = 0.25 * (
              texture2D(uCarveMap, cUV + vec2( o,  o)) +
              texture2D(uCarveMap, cUV + vec2(-o,  o)) +
              texture2D(uCarveMap, cUV + vec2( o, -o)) +
              texture2D(uCarveMap, cUV + vec2(-o, -o))
            );
            sandH += carveH(tAvg) * deepCarve;
          }
        }
        float diveWaveFade = 1.0 - smoothstep(240.0, 420.0, camDist);
        if (diveWaveFade > 0.0) {
          vec4 dwV = evalDiveWave(clipAt, uTime);
          sandH += dwV.x * diveWaveFade;
          vec4 crV = evalPierceCraters(clipAt);
          sandH += crV.x * diveWaveFade;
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
        float inBounds = step(0.005, cUV.x) * step(cUV.x, 0.995) * step(0.005, cUV.y) * step(cUV.y, 0.995);
        vec4 T = inBounds * texture2D(uCarveMap, cUV);
        float cut = clamp((T.r + T.g) * 1.6, 0.0, 1.0);
        // Keep ripples alive across the rolling sand mound during underground Dive (T.b > 0), flatten only inside open furrow!
        float ripSuppress = clamp((T.r * (1.0 - T.b * 0.72) + T.g) * 1.45, 0.0, 1.0);
        vec2 tg = vec2(0.0);
        float bankSh = 0.0;
        if (cut > 0.008) {
          // Smooth 3x3 Sobel gradient on 2048x2048 HalfFloat uCarveMap (ZERO pixelated stair-stepping even from 225m Overhead!)
          float du = 1.55 / ${CARVE_TEX_SIZE.toFixed(1)};
          float wStep = 8.0 * du * ${CARVE_WORLD_SPAN.toFixed(1)};
          float hTL = carveH(texture2D(uCarveMap, cUV + vec2(-du,  du)));
          float hT  = carveH(texture2D(uCarveMap, cUV + vec2(0.0,  du)));
          float hTR = carveH(texture2D(uCarveMap, cUV + vec2( du,  du)));
          float hL  = carveH(texture2D(uCarveMap, cUV + vec2(-du, 0.0)));
          float hR  = carveH(texture2D(uCarveMap, cUV + vec2( du, 0.0)));
          float hBL = carveH(texture2D(uCarveMap, cUV + vec2(-du, -du)));
          float hB  = carveH(texture2D(uCarveMap, cUV + vec2(0.0, -du)));
          float hBR = carveH(texture2D(uCarveMap, cUV + vec2( du, -du)));
          float gx = (hTR + 2.0 * hR + hBR) - (hTL + 2.0 * hL + hBL);
          float gz = (hBL + 2.0 * hB + hBR) - (hTL + 2.0 * hT + hTR);
          tg = vec2(gx / wStep, gz / wStep);
          float trailStrength = mix(1.12, 0.70, smoothstep(75.0, 235.0, d));
          g += tg * trailStrength;

          // Sunward bank casts crisp soft shadow into furrow floor (sun is toward -Z -> +cUV.y)
          if (H.a > 0.004 && T.g > 0.04) {
            float s1 = carveH(texture2D(uCarveMap, cUV + vec2(0.0, 1.8 / ${CARVE_WORLD_SPAN.toFixed(1)}))) - 0.45;
            float s2 = carveH(texture2D(uCarveMap, cUV + vec2(0.0, 4.0 / ${CARVE_WORLD_SPAN.toFixed(1)}))) - 1.02;
            bankSh = smoothstep(-0.05, 0.45, max(s1, s2) - carveH(T));
          }
        }

        // Live analytical 3D traveling sand bulge + sunken 3D entry/exit funnel craters!
        vec4 diveW = evalDiveWave(sandXZ, uTime);
        if (diveW.w > 0.005) {
          g += diveW.yz * 1.15;
        }
        // Soften rigid wind-ripples across freshly churned underground sand wave (silky sliding sand, NO black tiger stripes!)
        ripSuppress = clamp(max(ripSuppress, diveW.w * 0.72), 0.0, 1.0);
        vec4 pierceCr = evalPierceCraters(sandXZ);
        if (pierceCr.w > 0.002 || abs(pierceCr.x) > 0.02) {
          g += pierceCr.yz * 1.45;
        }

        vec4 lay = texture2D(uLayTex, hUV);
        float rise = (lay.r * 2.0 - 1.0) * 4.0;
        float crest = smoothstep(0.2, 3.2, rise);
        float dip = smoothstep(0.2, -3.4, rise);
        float ridge = lay.g;
        float steep = smoothstep(0.36, 0.66, length(H.yz));
        float nearF = exp(-d * 0.0115);
        // Keep mid- and far-distance sculpted sand ripples & wind-carved dune texture physically readable!
        float midF = exp(-d * 0.0024);

        // Subtle natural macro sand variation (warm golden ergs + subtle iron-ochre wind drifts + mineral bands — NO artificial flat patches!)
        float biomeRedNoise = texture2D(uRippleTex, sandXZ * 0.00075 + vec2(0.18, 0.63)).a;
        float biomeRed = smoothstep(0.48, 0.80, biomeRedNoise);
        float streakNoise = texture2D(uRippleTex, vec2(sandXZ.x * 0.0055, sandXZ.y * 0.0011) + vec2(0.35, 0.12)).a;
        float biomeBasalt = smoothstep(0.62, 0.86, streakNoise) * (0.40 + 0.60 * (1.0 - crest));

        float gust = smoothstep(0.50, 0.72, texture2D(uRippleTex, vec2(sandXZ.x * 0.005 + 0.4, sandXZ.y * 0.013 - uTime * 0.11)).a);
        float hold = mix(0.40, 1.15, smoothstep(0.36, 0.62, lay.a)) * (1.0 - 0.78 * steep) * (1.0 - ripSuppress * 0.85) * (1.0 + 0.45 * gust);
        vec2 creep = vec2(uTime * 0.0006, -uTime * 0.0040);

        // Pre-compute shadow mask so ripples stay crisp on sunlit slopes and melt into silky smooth sand in shadow & afar!
        float cloudVeil = mix(0.55, 1.0, smoothstep(0.34, 0.58, texture2D(uRippleTex, sandXZ * 0.0011 + vec2(uTime * 0.0012, uTime * 0.0026)).a));
        float castSh = getShadowMask();
        float sh = H.a < 0.004 ? 0.0 : H.a * castSh * cloudVeil;
        sh *= (1.0 - 0.50 * bankSh);
        float sunRippleVis = mix(0.18, 1.0, smoothstep(0.06, 0.58, sh));

        const float GRAIN = 0.637; // uN.b average far away
        // Broader, softer, more sculptural wind ripples (0.118 instead of busy 0.172!)
        vec4 r1 = texture2D(uRippleTex, sandXZ * 0.118 + creep);
        vec4 r2 = texture2D(uRippleTex, sandXZ.yx * vec2(0.036, -0.036) + 0.3);
        vec4 r3 = vec4(0.5, 0.5, GRAIN, 0.5);
        float fine1 = 1.0 - smoothstep(85.0, 125.0, d);
        float fine2 = 1.0 - smoothstep(48.0, 82.0, d);
        float grain = GRAIN;
        if (fine1 > 0.0) {
          r3 = mix(r3, texture2D(uRippleTex, sandXZ * 0.85), fine1);
          grain = r3.b * 0.6 + mix(GRAIN, texture2D(uRippleTex, sandXZ * 3.1).b, fine1) * 0.4;
        }

        float lee;
        float farSilk = exp(-d * 0.0052);
        vec2 rip = blownRipple(r1.xy - 0.5, lee) * 0.62 * nearF * hold * sunRippleVis
                 + (r2.xy - 0.5) * 0.36 * farSilk * (1.0 - 0.60 * steep) * mix(0.28, 1.0, sunRippleVis);
        if (fine2 > 0.0 && ripSuppress < 1.0) {
          vec4 rF = texture2D(uRippleTex, mat2(0.95, 0.31, -0.31, 0.95) * sandXZ * vec2(0.36, 0.44) + creep * 6.0);
          rip += (rF.xy - 0.5) * 0.24 * exp(-d * 0.055) * hold * fine2 * sunRippleVis * (1.0 - ripSuppress);
        }
        if (cut > 0.02) {
          rip += ((r3.xy - 0.5) * 1.45 * nearF + (texture2D(uRippleTex, sandXZ.yx * 0.20).xy - 0.5) * 0.85 * midF) * cut * (1.0 - T.b * 0.65);
        }
        // Gentle silky cascading sand texture sliding over the moving underground Dive wave (no harsh black stripes!)
        if (diveW.w > 0.02) {
          vec4 rSlide1 = texture2D(uRippleTex, sandXZ * 0.16 + vec2(uTime * 0.24, -uTime * 0.20));
          vec4 rSlide2 = texture2D(uRippleTex, sandXZ.yx * 0.34 + vec2(-uTime * 0.32, uTime * 0.26));
          rip += ((rSlide1.xy - 0.5) * 0.38 + (rSlide2.xy - 0.5) * 0.22) * diveW.w * nearF * sunRippleVis;
        }
        lee *= nearF * min(hold, 1.0) * sunRippleVis * (1.0 - ripSuppress);

        g += rip;
        vec3 n = normalize(vec3(-g.x, 1.0, -g.y));

        float big = lay.b;
        // High-contrast cinema desert albedo: luminous cream-gold crests vs deep rich bronze-umber troughs!
        vec3 alb = mix(vec3(0.415, 0.172, 0.074), vec3(0.555, 0.282, 0.134), big);
        alb = mix(alb, vec3(0.745, 0.445, 0.235), crest * 0.72);
        alb = mix(alb, vec3(0.275, 0.112, 0.052), dip * 0.64);
        alb = mix(alb, mix(vec3(0.45, 0.16, 0.072), vec3(0.66, 0.31, 0.155), crest), biomeRed * 0.32);
        alb = mix(alb, alb * vec3(0.76, 0.68, 0.60), biomeBasalt * 0.26);

        alb *= mix(1.0, 0.78 + 0.44 * grain, exp(-d * 0.03));
        // Crisp, deeply sculpted warm-sand carved furrow & upturned dive ridge
        alb *= (1.0 - 0.30 * T.g);
        float turnedSand = max(smoothstep(0.30, 0.90, T.b), diveW.w);
        alb *= (1.0 - 0.54 * turnedSand * (0.45 + 0.55 * grain));
        // Deep dark shadowed crater cavity right where a worm pierces into/out of the sand (ZERO flat-texture clipping!)
        if (pierceCr.w > 0.005) {
          alb *= mix(1.0, 0.09, pierceCr.w);
          sh *= (1.0 - pierceCr.w * 0.88);
        }
        // Soft silky trough shading (zero harsh busy stripes!)
        alb *= (1.0 - 0.08 * lee);

        // Dramatic low-sun lighting: rich sunlit golden slopes vs deep dark-bronze shadow faces (zero white blowout!)
        const vec3 SUN_COL = vec3(1.0, 0.71, 0.46) * 4.45;
        float ndl = dot(n, uSunDir);
        float lit = max(ndl * 0.94 + 0.06, 0.0) * sh;
        vec3 lowGrazing = mix(vec3(1.0, 0.60, 0.34), vec3(1.0), smoothstep(0.02, 0.40, ndl));

        float relief = dot(n - normalize(vec3(-H.y, 1.0, -H.z)), vec3(0.25, 0.3, -1.0));
        float skyRel = clamp(1.0 + 1.35 * relief - 0.42 * clamp(n.z, -0.6, 0.6), 0.56, 1.75);
        float shadowDepth = mix(0.74, 1.0, sh);
        vec3 col = alb * (SUN_COL * lit * lowGrazing + refAmbient(n) * skyRel * shadowDepth * mix(1.0, 0.82, dip) * (1.0 - 0.26 * T.g));

        // Subtle golden backlit dune-crest rim (keeps ripples crisp without blinding white glare!)
        float toSun = max(dot(v, uSunDir), 0.0);
        float fw = pow(toSun, 6.0);
        float fres = pow(1.0 - max(dot(-v, n), 0.0), 4.0);
        col += vec3(1.0, 0.74, 0.44) * fw * fres * 0.32 * mix(0.25, 1.0, sh);
        col += vec3(1.0, 0.76, 0.46) * ridge * (0.04 + 0.22 * toSun * toSun * toSun) * sh * (0.55 + 0.45 * fres);

        // Soft sunlit sand sheen (clamped so steep sun-facing slopes never blow out to white!)
        vec3 hv = normalize(uSunDir - v);
        col += SUN_COL * sh * pow(max(dot(n, hv), 0.0), 22.0) * 0.035 * (1.0 - 0.6 * cut);

        // Screen-space log2 octave quartz sparkle (fine delicate Saharan mineral glint!)
        if (d < 155.0 && sh > 0.02) {
          float lv = log2(1.0 / (d * 0.0030 + 0.003));
          float k = floor(lv);
          float frac = fract(lv);
          vec3 mN = normalize(vec3(-H.y - tg.x - rip.x * 0.5, 1.0, -H.z - tg.y - rip.y * 0.5));
          vec3 spk = octaveGlint(sandXZ * exp2(k), mN, hv) * (1.0 - frac)
                   + octaveGlint(sandXZ * exp2(k + 1.0), mN, hv) * frac;
          col += spk * sh * smoothstep(155.0, 35.0, d) * (0.42 + 1.25 * crest + 0.35 * smoothstep(0.5, 0.7, big)) * (1.0 - 0.7 * cut);
        }

        // Subtle warm golden windblown saltation without ever whitening distant dunes!
        float s1 = texture2D(uRippleTex, vec2(sandXZ.x * 0.012 + uTime * 0.02, sandXZ.y * 0.05 - uTime * 0.62)).a;
        float s2 = texture2D(uRippleTex, vec2(sandXZ.x * 0.031 - uTime * 0.03, sandXZ.y * 0.11 - uTime * 1.15)).a;
        float sal = smoothstep(0.54, 0.86, s1 * 0.6 + s2 * 0.5 + 0.05 * gust) * smoothstep(4.0, 32.0, d) * (0.65 + 0.5 * crest);
        vec3 dirHaze = refHaze(v, uSunDir, uStorm);
        col = mix(col, dirHaze * vec3(1.08, 0.96, 0.82), sal * 0.22 * (0.35 + 0.65 * sh));

        // Keep 100% crisp PBR sand ripples, dune shadows & lighting inside the storm zone (NEVER paint blurry noise over terrain!)
        float ring = length(vSandWorldPos.xz);
        float stormZone = smoothstep(STORM_WALL - 70.0, STORM_WALL + 50.0, ring);
        // Subtle moody storm-cloud darkening on ground while keeping every sand ripple razor-sharp
        col *= (1.0 - stormZone * 0.24);
        // Crisp high-frequency windblown sand saltation skimming across dunes inside the storm
        if (stormZone > 0.01 || uStorm > 0.01) {
          float sBoost = max(stormZone * 0.65, uStorm);
          float wFine1 = texture2D(uRippleTex, vec2(sandXZ.x * 0.045 - uTime * 0.55, sandXZ.y * 0.14 - uTime * 2.2)).a;
          float wFine2 = texture2D(uRippleTex, vec2(sandXZ.x * 0.095 - uTime * 0.90, sandXZ.y * 0.26 - uTime * 3.1)).a;
          float fineSalt = smoothstep(0.50, 0.88, wFine1 * 0.55 + wFine2 * 0.45) * smoothstep(3.0, 22.0, d);
          col = mix(col, dirHaze * vec3(1.12, 0.96, 0.80), fineSalt * sBoost * 0.26);
        }

        // Physical exponential atmospheric fog: blends seamlessly into warm bronze storm air (ZERO white snow-band!)
        float low = exp(-max(vSandWorldPos.y - 2.0, 0.0) * 0.075);
        float stormFogBoost = 1.0 + uStorm * 3.8 + stormZone * 0.85;
        float fogAmt = 1.0 - exp(-pow(d * uFogDensity * mix(0.46, 1.15, low) * stormFogBoost, 1.48));
        vec3 stormAirCol = vec3(0.24, 0.142, 0.078) * (0.85 + 0.45 * toSun);
        vec3 fogTarget = mix(dirHaze, stormAirCol, clamp(stormZone * 0.85 + uStorm * 0.65, 0.0, 0.95));
        col = mix(col, fogTarget, clamp(fogAmt, 0.0, 0.94));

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
    for (let i = 0; i < 12; i++) {
      if (nodes && i < nodes.length && nodes[i]) {
        arr[i].set(nodes[i].x, nodes[i].z, nodes[i].r, nodes[i].s);
      } else {
        arr[i].set(0, -1e5, 6, 0);
      }
    }
  }

  function setPierceHoles(holes = null) {
    const arr = uniforms.uPierceHoles.value;
    for (let i = 0; i < 4; i++) {
      if (holes && i < holes.length && holes[i]) {
        arr[i].set(holes[i].x, holes[i].z, holes[i].r, holes[i].s);
      } else {
        arr[i].set(0, -1e5, 6, 0);
      }
    }
  }

  function update(time, focusX, focusZ, cameraPos, dt = 0.016, fogDensity = 0.0029, stormAmt = 0.0) {
    uniforms.uTime.value = time;
    uniforms.uCameraPos.value.copy(cameraPos);
    uniforms.uFogDensity.value = fogDensity;
    uniforms.uStorm.value = stormAmt;
    trailSys.step(dt);
  }

  return {
    mesh,
    update,
    setDiveWave,
    setPierceHoles,
    stampCarve: trailSys.stamp,
    clearCarve: trailSys.clear,
    getHeight: getTerrainHeight,
    getNormal: getTerrainNormal,
    heightTex,
    rippleNormalTex,
    tileSize: DESERT_TILE,
  };
}
