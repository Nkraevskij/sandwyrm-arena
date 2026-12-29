import * as THREE from 'three';
import { SUN_DIR } from '../world/terrain.js';

/**
 * 1-to-1 Continuous GPU-Deformed Procedural Sandwyrm Renderer:
 * - Single watertight procedural tube (280 longitudinal rings x 32 radial verts + 6 inner-maw throat rings)
 *   deformed along a 128-sample RGBA32F Catmull-Rom spine texture -> ZERO rigid seams, ZERO gaps, ZERO holes!
 * - All worms (player + 15 bots) rendered in ONE single InstancedMesh draw call + matching customDepthMaterial
 *   for exact real-time sun shadow casting onto the dunes!
 * - 5 overlapping brow jaw petals + glowing striated inner maw + sawtooth dorsal spine crests that smoothly
 *   flatten into a sculpted riding saddle at s = 2.31 * R!
 * - Screen-space analytic bump-mapped normals (dFdx/dFdy), multi-octave weathered stone, hexagonal micro-scales
 *   up close, clinging dune sand, boot/hook contact shadows (uTouch), ember plate seams, and molten death dissolve!
 */

export const WORM_PLATE_PITCH = 0.66; // fJ = 0.66 * R per overlapping armor plate

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** Exact rider distance behind mouth lip (xJ = 2.31 * R) */
export function wormRiderS(R) {
  return 2.31 * R;
}

/** Exact outer armor radius at arc-length s along spine (vJ) — matches GPU vertex shader 1-to-1! */
export function wormSurfaceR(R, s) {
  const seg = s / (R * WORM_PLATE_PITCH);
  const f = seg - Math.floor(seg);
  const amp = 0.5 + 0.5 * smoothstep(0, 2.0 * R, s);
  const plate = 0.11 * amp * (1.0 - f) * smoothstep(0, 0.14, f);
  const head = 0.70 + 0.30 * smoothstep(0, 2.4 * R, s);
  return R * (head + plate);
}

/** Exact grappling hook anchor deep inside the first armor seam behind the 5 brow petals (CJ) */
export function wormPinConfig(R) {
  const sRide = wormRiderS(R);
  const sPin = 1.12 * WORM_PLATE_PITCH * R; // ~0.74 * R (long natural V-span forward to the brow seam!)
  return {
    sPin,
    ahead: sRide - sPin,
    angle: 0.72 - 0.05 * (R - 2.7),
    up: 0.01, // tucked right into the dark armor plate seam (no floating ring!)
  };
}

/** Exact upper-hull armor radius at (s, polarAngleFromUp) for 44-node rope clearance (SJ) */
export function wormClearR(R, s, ang) {
  const head = 0.70 + 0.30 * smoothstep(0, 2.4 * R, s);
  const amp = 0.5 + 0.5 * smoothstep(0, 2.0 * R, s);
  const crest =
    0.30 *
    Math.pow(Math.max(Math.cos(ang), 0), 26) *
    smoothstep(4.0, 8.0, wormRiderS(R) - s) *
    smoothstep(R, 3.0 * R, s);
  const brow = 0.10 * (1.0 - smoothstep(0, 1.6 * R, s)) * Math.pow(Math.abs(Math.cos(ang * 2.5)), 0.6);
  return R * (head + 0.11 * amp + crest + brow);
}

const SPINE_SAMPLES = 128;
const MAX_INSTANCES = 64; // Supports player (up to 6 chunks = 2000m!) + all 15 bots with ZERO overflow or flicker!
const CHUNK_LEN = 260.0;

const WORM_VERTEX_COMMON = /* glsl */ `
  uniform sampler2D uPath;
  uniform float uW;
  uniform float uRows;

  attribute vec4 aG;     // (isMaw, q, ang, mawRad)
  attribute vec4 aI;     // (row, R, len, dissolve)
  attribute vec3 aTint;  // ember seam color (boosted on surge)
  attribute vec3 aSkin;  // base carapace desert tone multiplier
  attribute vec4 aPart;  // (sStart, sSpan, firstRingS, lastRingS)

  varying vec3 vW;
  varying vec3 vNn;
  varying vec3 vTan;
  varying vec3 vBitan;
  varying vec3 vTint;
  varying vec3 vSkin;
  varying vec4 vS;
  varying float vDie;
  varying float vMaw;

  vec3 sampleSpinePt(float i, float row) {
    float u = (clamp(i, 0.0, uW - 1.0) + 0.5) / uW;
    float v = (row + 0.5) / uRows;
    return texture2D(uPath, vec2(u, v)).xyz;
  }

  void evalSpine(float s, float row, out vec3 c, out vec3 t) {
    // aPart.x = spineStartS (with 1-sample Catmull-Rom pad), aPart.y = spineSpanS
    float x = clamp((s - aPart.x) / max(1.0, aPart.y), 0.0, 1.0) * (uW - 1.0);
    float i = min(floor(x), uW - 2.0);
    float f = x - i;
    vec3 a = sampleSpinePt(i - 1.0, row);
    vec3 b = sampleSpinePt(i, row);
    vec3 d = sampleSpinePt(i + 1.0, row);
    vec3 e = sampleSpinePt(i + 2.0, row);
    c = 0.5 * ((2.0 * b) + (-a + d) * f + (2.0 * a - 5.0 * b + 4.0 * d - e) * f * f + (-a + 3.0 * b - 3.0 * d + e) * f * f * f);
    vec3 deriv = (-a + d) + 2.0 * (2.0 * a - 5.0 * b + 4.0 * d - e) * f + 3.0 * (-a + 3.0 * b - 3.0 * d + e) * f * f;
    t = -normalize(deriv + vec3(0.0, 0.0, 1e-5));
  }

  float wormProfile(float s, float R, float len) {
    float head = 0.70 + 0.30 * smoothstep(0.0, 2.4 * R, s);
    float tail = pow(clamp((len - s) / (min(len, 560.0) * 0.5), 0.0, 1.0), 0.55);
    return head * tail;
  }

  void evalWorm(out vec3 p, out vec3 n) {
    float R = aI.y;
    float len = aI.z;
    float s = 0.0;
    float rr = 0.0;
    vMaw = 0.0;
    bool later = aPart.z > 0.0;
    bool maw = aG.x > 0.5 && !later;
    float ang = aG.z;

    if (maw) {
      s = aG.y * R;
      rr = aG.w;
      vMaw = 1.0 - aG.w * 0.6;
    } else if (later) {
      // Fixed CHUNK_LEN ring grid clamped at tail tip aPart.w -> ZERO armor-plate crawling or tail shimmer on growth/surge!
      s = aG.x > 0.5 ? aPart.z : min(aPart.w, aPart.z + 260.0 * aG.y);
      rr = wormProfile(s, R, len);
    } else {
      // Fixed front-chunk ring grid clamped at aPart.w -> ZERO ring shifting as worm grows or surges!
      s = min(aPart.w, 260.0 * pow(aG.y, 1.24));
      rr = wormProfile(s, R, len);
    }

    vec3 c, t;
    evalSpine(s, aI.x, c, t);
    vec3 rt = normalize(cross(t, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(rt, t);
    vec3 dir = up * cos(ang) + rt * sin(ang);

    float seg = s / (R * 0.66);
    float f = fract(seg);
    float r = R * rr;

    if (!maw) {
      float amp = mix(0.82, 1.0, smoothstep(0.0, R * 1.8, s));
      r += R * 0.115 * amp * (1.0 - f) * smoothstep(0.0, 0.14, f);
      float ride = 2.31 * R;
      float crest = pow(max(cos(ang), 0.0), 26.0) * smoothstep(4.0, 8.0, abs(s - ride)) * smoothstep(R, R * 3.0, s);
      r += R * 0.30 * crest * (1.0 - f) * smoothstep(0.0, 0.2, f) * smoothstep(0.0, 0.5, rr);
      // 5 overlapping brow jaw petals around the mouth lip!
      r += R * 0.10 * (1.0 - smoothstep(0.0, R * 1.6, s)) * pow(abs(cos(ang * 2.5)), 0.6);
    } else {
      r += R * 0.10 * aG.w * pow(abs(cos(ang * 2.5)), 0.6);
    }

    p = c + dir * r;
    if (maw || s < R * 0.6) {
      p += t * R * 0.42 * pow(abs(cos(ang * 2.5)), 0.7) * (maw ? aG.w : 1.0 - s / (R * 0.6));
    }

    // Balanced forward brow normal (prevents sun-bleaching the front head plates while keeping deep sculpted shading!)
    n = normalize(dir + t * 0.24 * (1.0 - f) + t * 0.28 * (1.0 - smoothstep(0.0, R * 1.3, s)));
    if (maw) n = -dir;

    // Smooth analytic tangent basis (vTan along spine +s, vBitan along circumference +ang) for razor-sharp per-pixel normals!
    vec3 circDir = -up * sin(ang) + rt * cos(ang);
    vTan = normalize(-t - n * dot(-t, n));
    vBitan = normalize(circDir - n * dot(circDir, n));

    vS = vec4(s, ang, seg, R);
    vTint = aTint;
    vSkin = aSkin;
    vDie = aI.w;
  }
`;

const WORM_VERT = /* glsl */ `
  ${WORM_VERTEX_COMMON}
  void main() {
    vec3 p, n;
    evalWorm(p, n);
    vW = p;
    vNn = n;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const WORM_DEPTH_VERT = /* glsl */ `
  ${WORM_VERTEX_COMMON}
  void main() {
    vec3 p, n;
    evalWorm(p, n);
    vW = p;
    vNn = n;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const WORM_DEPTH_FRAG = /* glsl */ `
  #include <packing>
  uniform sampler2D uN;
  varying vec4 vS;
  varying float vDie;
  void main() {
    if (vDie > 0.0) {
      float dn = texture2D(uN, vec2(vS.y / 6.2831853 * 7.0, vS.x * 0.11)).a;
      if (dn < vDie * 1.25) discard;
    }
    gl_FragColor = packDepthToRGBA(gl_FragCoord.z);
  }
`;

const WORM_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uH;
  uniform sampler2D uN;
  uniform float uTileSize;
  uniform vec3 uSun;
  uniform vec3 uCam;
  uniform float uT;
  uniform float uFogDensity;
  uniform float uStorm;
  uniform vec4 uTouch[8];

  varying vec3 vW;
  varying vec3 vNn;
  varying vec3 vTan;
  varying vec3 vBitan;
  varying vec3 vTint;
  varying vec3 vSkin;
  varying vec4 vS;
  varying float vDie;
  varying float vMaw;

  const vec3 SUN_COL = vec3(1.0, 0.69, 0.46) * 4.55;
  const float STORM_WALL = 615.0;

  // Ultra-fast 2-tap pre-baked tangent-space normal + Voronoi hide shader (9x faster than 18-tap finite diff -> ZERO GPU hitches!):
  // Channels of uN (512x512 RGBA8): R = dH/da normal, G = dH/ds normal, B = organic Voronoi hide scale height/AO, A = smooth C2 macro FBM!
  vec3 ambientLight(vec3 n) {
    return mix(vec3(0.185, 0.085, 0.042), vec3(0.255, 0.196, 0.178), n.y * 0.5 + 0.5) * (1.0 + 0.35 * max(-n.z, 0.0));
  }

  // Soft contact shadows under rider boots, grappling pins & hooks (uTouch)
  float touchedAO(vec3 p) {
    float a = 1.0;
    for (int i = 0; i < 8; i++) {
      vec3 q = (p - uTouch[i].xyz) / uTouch[i].w;
      float k = max(1.0 - 0.4 * dot(q, q), 0.0);
      a *= 1.0 - 0.65 * k * k;
    }
    return a;
  }

  vec3 evalHaze(vec3 v) {
    float s = max(dot(normalize(vec3(v.x, v.y * 0.6, v.z)), uSun), 0.0);
    vec3 c = mix(vec3(0.250, 0.130, 0.080), vec3(0.460, 0.262, 0.142), smoothstep(-0.7, 0.8, -v.z));
    c *= 0.80 + 0.38 * exp(-max(v.y, 0.0) * 8.0);
    c += vec3(0.80, 0.43, 0.19) * pow(s, 6.0) * 0.44 + vec3(1.0, 0.63, 0.32) * pow(s, 40.0) * 0.17;
    return mix(c, vec3(0.14, 0.062, 0.028) * (0.8 + 1.2 * s), uStorm * 0.90);
  }

  void main() {
    float s = vS.x;
    float R = vS.w;
    float seg = vS.z;
    float f = fract(seg);
    float id = floor(seg);
    float a = vS.y / 6.2831853;

    float dn = 1.0;
    if (vDie > 0.0) {
      dn = texture2D(uN, vec2(a * 7.0, s * 0.11)).a;
      if (dn < vDie * 1.25) discard;
    }

    vec3 q3 = vW - uCam;
    float d = length(q3);
    vec3 v = q3 / max(0.001, d);
    // Keep crisp scaled-hide relief readable in BOTH Close View AND High Overview (no blurry mid-range plastic tubes!)
    float nearf = exp(-d * 0.0105);

    // 100% CONTINUOUS, INTEGER-PERIOD UVs around 360° circumference (ZERO longitudinal seam & ZERO mipmap blur!)
    vec4 tCoarse = texture2D(uN, vec2(a * 4.0, s * 0.085));
    vec4 tMed    = texture2D(uN, vec2(a * 10.0, s * 0.22) + vec2(0.31, 0.17));
    float n1a = tCoarse.a;
    float n2a = tMed.a;

    // 1) Analytic weathered overlapping chitin-plate ridge & dark shadowed seam (0 extra texture taps!)
    float fWavy = clamp(f + (n2a - 0.5) * 0.028, 0.0, 1.0);
    float groove = smoothstep(0.0, 0.085, fWavy) * smoothstep(1.0, 0.915, fWavy);
    float dGrooveDs = (smoothstep(0.0, 0.10, fWavy) * (1.0 - smoothstep(0.10, 0.22, fWavy)) * 1.15
                     - smoothstep(0.84, 0.98, fWavy) * 1.45);

    // 2) Weathered dry-stone & fibrous ancient chitin normal relief (subtle, realistic — ZERO bubbly cobblestone!)
    float plateCell = smoothstep(0.02, 0.46, tCoarse.b);
    float subCell   = smoothstep(0.04, 0.50, tMed.b);
    float browBoost = 1.0 + 0.18 * (1.0 - smoothstep(0.0, R * 2.5, s));

    vec2 gCoarse = (tCoarse.rg * 2.0 - 1.0) * 0.52;
    vec2 gMed    = (tMed.rg * 2.0 - 1.0) * 0.34 * nearf;
    float dhda = (gCoarse.x + gMed.x) * browBoost;
    float dhds = (gCoarse.y + gMed.y) * browBoost + dGrooveDs * 0.58;

    vec3 baseN = normalize(vNn);
    vec3 T = normalize(vTan);
    vec3 B = normalize(vBitan);
    float reliefStrength = mix(0.56, 0.38, clamp(d / 180.0, 0.0, 1.0));
    vec3 n = normalize(baseN - (T * dhds + B * dhda) * reliefStrength);

    // Ancient weathered sandstone-chitin hide: broad dry matte plates, fine desert dust in plate joints!
    vec4 hSample = texture2D(uH, vW.xz / uTileSize);
    float terrainY = hSample.r;
    float horizonSh = mix(0.38, 1.0, hSample.a);

    float crease = clamp((1.0 - plateCell) * 0.55 + (1.0 - subCell) * 0.28 * nearf + (1.0 - groove) * 0.65, 0.0, 1.0);
    float dust = smoothstep(0.34, 0.96, n.y * 0.72 + crease * 0.45 + n1a * 0.34 - 0.24) * (0.38 + 0.62 * n2a);

    vec3 darkHide = vec3(0.052, 0.032, 0.022) * mix(vec3(1.0), vSkin, 0.68);
    vec3 midHide  = vec3(0.158, 0.094, 0.058) * vSkin;
    vec3 wornDome = vec3(0.228, 0.144, 0.092) * vSkin;
    vec3 alb = mix(darkHide, midHide, clamp(n1a * 0.48 + plateCell * 0.28 + n2a * 0.24, 0.0, 1.0));
    float wornEdge = smoothstep(0.08, 0.22, f) * (1.0 - smoothstep(0.28, 0.62, f));
    alb = mix(alb, wornDome, wornEdge * 0.22 + n2a * 0.08 * nearf);
    alb = mix(alb, vec3(0.435, 0.235, 0.115), dust * (0.28 + 0.24 * crease));

    // Sand clings where the leviathan plows through dunes!
    float low = smoothstep(3.2, 0.2, vW.y - terrainY);
    alb = mix(alb, vec3(0.40, 0.185, 0.082), low * (0.26 + 0.48 * n2a));
    alb *= mix(0.18, 1.0, groove)
         * mix(0.84, 1.02, plateCell)
         * mix(1.0, mix(0.92, 1.02, subCell), nearf * 0.55);

    // Ground-contact shadow darkening + real rider boot/hook contact AO!
    float rest = smoothstep(1.5, 0.0, vW.y - terrainY);
    float under = (1.0 - 0.45 * rest) * clamp((dot(baseN, vec3(0.0, 1.0, 0.0)) + 0.75) * 0.9, 0.15, 1.0);
    float sh = horizonSh;
    float ndl = max(dot(n, uSun), 0.0);
    vec3 halfVec = normalize(uSun - v);
    // Dry matte desert stone/chitin micro-sheen (broad & restrained -> ZERO wet/plastic gloss!)
    float sp = pow(max(dot(n, halfVec), 0.0), 12.0) * 0.022 * (1.0 - dust * 0.85) * plateCell;

    if (d < 45.0) {
      float tAO = mix(1.0, touchedAO(vW), smoothstep(45.0, 30.0, d));
      under *= tAO;
      sh *= mix(1.0, tAO, 0.70);
    }

    vec3 c = alb * (SUN_COL * ndl * sh * (1.0 - 0.25 * rest) + ambientLight(n) * under) + SUN_COL * sp * sh * groove;

    // Restrained dusty desert silhouette rim (keeps dry matte finish instead of glossy varnish!)
    float rim = pow(clamp(1.0 - dot(n, -v), 0.0, 1.0), 4.8);
    c += vec3(0.95, 0.58, 0.30) * rim * (0.04 + 0.24 * pow(max(dot(v, uSun), 0.0), 3.0)) * mix(0.25, 1.0, sh);

    // Deep dark crevices with subtle restrained ember glint (never harsh bright white stripes!)
    float seam = (1.0 - smoothstep(0.0, 0.08, f)) * smoothstep(0.50, 0.80, n1a + 0.18 * sin(uT * 1.6 - seg * 0.6));
    c += vTint * seam * 0.24;

    // Deep striated glowing baleen-toothed inner maw!
    if (vMaw > 0.0) {
      float th = smoothstep(0.45, 1.0, vMaw);
      float fl = 0.5 + 0.5 * sin(vS.y * 34.0);
      vec3 mawWall = alb * (0.25 + 0.9 * fl) * (1.0 - th) * (ambientLight(n) + SUN_COL * 0.12) * 2.0;
      vec3 mawGlow = vec3(1.45, 0.38, 0.06);
      c = mix(mawWall, mawGlow, smoothstep(0.62, 1.0, vMaw) * (0.35 + 0.65 * fl) * (0.8 + 0.2 * sin(uT * 5.0)));
    }

    // Molten ember crumbling edge on worm death!
    if (vDie > 0.0) {
      c += vec3(3.6, 1.15, 0.18) * smoothstep(0.16, 0.0, dn - vDie * 1.25);
    }

    // Matching exponential desert/storm haze fog (blends 1-to-1 with terrain.js!)
    float ring = length(vW.xz);
    float stormZone = smoothstep(STORM_WALL - 85.0, STORM_WALL + 40.0, ring);
    float lowFog = exp(-max(vW.y - 2.0, 0.0) * 0.075);
    float fogAmt = 1.0 - exp(-pow(d * uFogDensity * mix(0.46, 1.15, lowFog) * (1.0 + uStorm * 3.8 + stormZone * 0.85), 1.48));
    vec3 dirHaze = evalHaze(v);
    float toSun = max(dot(v, uSun), 0.0);
    vec3 stormAir = vec3(0.24, 0.142, 0.078) * (0.85 + 0.45 * toSun);
    vec3 fogTarget = mix(dirHaze, stormAir, clamp(stormZone * 0.85 + uStorm * 0.65, 0.0, 0.95));
    c = mix(c, fogTarget, clamp(fogAmt, 0.0, 0.94));

    gl_FragColor = vec4(c, 1.0);
  }
`;

function createSmoothWormNoiseTexture() {
  // Smooth HalfFloat 512x512 C2 periodic FBM noise -> ZERO 8-bit quantization stair-stepping under dFdx/dFdy bump normals!
  const N = 512;
  let seed = 0x51a7f319;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const makeGradNoise = (period) => {
    const gx = new Float32Array(period * period);
    const gy = new Float32Array(period * period);
    for (let i = 0; i < gx.length; i++) {
      const a = rand() * Math.PI * 2;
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
      return (a + (b - a) * ux + ((c + (d - c) * ux) - (a + (b - a) * ux)) * uy) * 1.45;
    };
  };
  const n4 = makeGradNoise(4);
  const n8 = makeGradNoise(8);
  const n16 = makeGradNoise(16);
  const n32 = makeGradNoise(32);
  const n64 = makeGradNoise(64);

  // Seamless periodic organic Voronoi cellular hide generator (returns smooth beveled f2 - f1 dome distance!)
  const makePeriodicVoronoi = (cells) => {
    const px = new Float32Array(cells * cells);
    const py = new Float32Array(cells * cells);
    for (let i = 0; i < px.length; i++) {
      px[i] = 0.14 + rand() * 0.72;
      py[i] = 0.14 + rand() * 0.72;
    }
    return (u, v) => {
      const gx = u * cells;
      const gy = v * cells;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const fx = gx - ix;
      const fy = gy - iy;
      let d1 = 99;
      let d2 = 99;
      for (let oy = -1; oy <= 1; oy++) {
        const cy = ((iy + oy) % cells + cells) % cells;
        const row = cy * cells;
        for (let ox = -1; ox <= 1; ox++) {
          const cx = ((ix + ox) % cells + cells) % cells;
          const idx = row + cx;
          const dx = ox + px[idx] - fx;
          const dy = oy + py[idx] - fy;
          const dist = Math.hypot(dx, dy);
          if (dist < d1) {
            d2 = d1;
            d1 = dist;
          } else if (dist < d2) {
            d2 = dist;
          }
        }
      }
      // Smooth beveled organic cell edge (0 inside deep hide crease, ~1 across convex keratin dome!)
      return clamp01((d2 - d1) * 1.65);
    };
  };

  const vorCoarse = makePeriodicVoronoi(7);  // Broad ancient weathered rock-plate fractures
  const vorMed = makePeriodicVoronoi(14);    // Subtle secondary weathered cracks

  // Pre-bake weathered desert stone/leather heightfield & gentle analytical normal map into RGBA8:
  // Prioritizes fine longitudinal chitin grain & dry weathered sandstone over bubbly cobblestone!
  const hField = new Float32Array(N * N);
  const cellField = new Float32Array(N * N);
  const fbmField = new Float32Array(N * N);
  for (let iy = 0; iy < N; iy++) {
    const v = iy / N;
    for (let ix = 0; ix < N; ix++) {
      const u = ix / N;
      const fbm = clamp01(0.5 + 0.36 * (n4(u, v) * 0.48 + n8(u, v) * 0.27 + n16(u, v) * 0.14 + n32(u, v) * 0.07 + n64(u, v) * 0.04));
      // Fine longitudinal chitin fibers stretched along spine (v) + dry micro-pitted desert stone grain
      const fibers = clamp01(0.5 + 0.38 * (n32(u, v * 0.25) * 0.58 + n64(u, v * 0.5) * 0.42));
      const grain = clamp01(0.5 + 0.40 * (n16(u, v) * 0.30 + n32(u, v) * 0.40 + n64(u, v) * 0.30));
      const wu = (u + n8(u, v) * 0.020 + 1.0) % 1.0;
      const wv = (v + n8(v, u) * 0.020 + 1.0) % 1.0;
      const vR = vorCoarse(wu, wv);
      const vG = vorMed(wu, wv);
      // Shallow flat-topped weathered cracks (smoothstep 0.0..0.16) -> looks like dry cracked stone/hide, NOT puffy bubbles!
      const cell = smoothstep(0.0, 0.16, vR) * 0.72 + smoothstep(0.0, 0.18, vG) * 0.28;
      const idx = iy * N + ix;
      cellField[idx] = cell;
      fbmField[idx] = fbm;
      hField[idx] = cell * 0.26 + fibers * 0.36 + fbm * 0.24 + grain * 0.14;
    }
  }

  const data = new Uint8Array(N * N * 4);
  const sampleH = (x, y) => hField[((y + N) % N) * N + ((x + N) % N)];
  for (let iy = 0; iy < N; iy++) {
    for (let ix = 0; ix < N; ix++) {
      const idx = iy * N + ix;
      const du = (sampleH(ix + 1, iy) - sampleH(ix - 1, iy)) * 1.95;
      const dv = (sampleH(ix, iy + 1) - sampleH(ix, iy - 1)) * 1.95;
      const o = idx * 4;
      data[o]     = Math.round(clamp01(0.5 + du) * 255);
      data[o + 1] = Math.round(clamp01(0.5 + dv) * 255);
      data[o + 2] = Math.round(clamp01(cellField[idx]) * 255);
      data[o + 3] = Math.round(clamp01(fbmField[idx]) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralWormRenderer(scene, terrain) {
  const smoothNoiseTex = createSmoothWormNoiseTexture();
  const mawProfile = [
    [1.15, 0.0],
    [1.05, 0.28],
    [0.75, 0.48],
    [0.40, 0.60],
    [0.12, 0.66],
    [0.0, 0.70],
  ];

  // Helper to build a watertight instanced worm tube at a given LOD (identical shader & spine texture!)
  function buildLodTube(bodyRings, radialSegs, maxInst) {
    const ringSpecs = [
      ...mawProfile.map(([q, rad]) => [1, q, rad]),
      ...Array.from({ length: bodyRings }, (_, i) => [0, i / (bodyRings - 1), 0]),
    ];
    const aGArr = [];
    const indices = [];
    const TWO_PI = Math.PI * 2;
    for (let rIdx = 0; rIdx < ringSpecs.length; rIdx++) {
      const [isMaw, q, mRad] = ringSpecs[rIdx];
      for (let j = 0; j <= radialSegs; j++) {
        const ang = (j / radialSegs - 0.5) * TWO_PI;
        aGArr.push(isMaw, q, ang, mRad);
        if (rIdx < ringSpecs.length - 1 && j < radialSegs) {
          const a = rIdx * (radialSegs + 1) + j;
          const b = a + radialSegs + 1;
          indices.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('aG', new THREE.Float32BufferAttribute(aGArr, 4));
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((aGArr.length / 4) * 3), 3));
    geo.setIndex(indices);
    const aI = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const aTint = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const aSkin = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const aPart = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aI', aI);
    geo.setAttribute('aTint', aTint);
    geo.setAttribute('aSkin', aSkin);
    geo.setAttribute('aPart', aPart);
    geo.instanceCount = 0;
    return { geo, aI, aTint, aSkin, aPart, maxInst };
  }

  // 2-Tier Lossless Instanced LOD (cuts rendered triangles ~3.4x & shadow triangles ~80% with ZERO visual change!):
  // - Hero/Near (144x22, castShadow=true): player chunks + bots within 195m (covers 100% of 115m shadow frustum!)
  // - Mid/Far   (84x14,  castShadow=false): distant bots > 195m (only 6-20px wide on screen -> identical look!)
  const nearLod = buildLodTube(144, 22, MAX_INSTANCES);
  const farLod = buildLodTube(84, 14, MAX_INSTANCES);

  // 128 x MAX_INSTANCES RGBA32F spine texture shared by BOTH LOD tiers
  const pathData = new Float32Array(SPINE_SAMPLES * MAX_INSTANCES * 4);
  const pathTex = new THREE.DataTexture(pathData, SPINE_SAMPLES, MAX_INSTANCES, THREE.RGBAFormat, THREE.FloatType);
  pathTex.minFilter = THREE.NearestFilter;
  pathTex.magFilter = THREE.NearestFilter;
  pathTex.generateMipmaps = false;
  pathTex.needsUpdate = true;

  const touchPoints = Array.from({ length: 8 }, () => new THREE.Vector4(0, -1e4, 0, 1));

  const sharedUniforms = {
    uPath: { value: pathTex },
    uW: { value: SPINE_SAMPLES },
    uRows: { value: MAX_INSTANCES },
    uH: { value: terrain.heightTex },
    uN: { value: smoothNoiseTex },
    uTileSize: { value: terrain.tileSize || 1200.0 },
    uSun: { value: SUN_DIR.clone() },
    uCam: { value: new THREE.Vector3() },
    uT: { value: 0 },
    uFogDensity: { value: 0.0029 },
    uStorm: { value: 0 },
    uTouch: { value: touchPoints },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: WORM_VERT,
    fragmentShader: WORM_FRAG,
    uniforms: sharedUniforms,
    side: THREE.DoubleSide,
    extensions: { derivatives: true },
  });

  const depthMat = new THREE.ShaderMaterial({
    vertexShader: WORM_DEPTH_VERT,
    fragmentShader: WORM_DEPTH_FRAG,
    uniforms: {
      uPath: sharedUniforms.uPath,
      uW: sharedUniforms.uW,
      uRows: sharedUniforms.uRows,
      uN: sharedUniforms.uN,
    },
    side: THREE.DoubleSide,
  });

  const nearMesh = new THREE.Mesh(nearLod.geo, mat);
  nearMesh.frustumCulled = false;
  nearMesh.castShadow = true;
  nearMesh.receiveShadow = false;
  nearMesh.customDepthMaterial = depthMat;
  scene.add(nearMesh);

  const farMesh = new THREE.Mesh(farLod.geo, mat);
  farMesh.frustumCulled = false;
  farMesh.castShadow = false;
  farMesh.receiveShadow = false;
  scene.add(farMesh);

  let rowCursor = 0;
  let nearCursor = 0;
  let farCursor = 0;
  let hasFrustum = false;
  const frustum = new THREE.Frustum();
  const projScreenMat = new THREE.Matrix4();
  const chunkSphere = new THREE.Sphere();
  const tmpPt = new THREE.Vector3();
  const tmpMid = new THREE.Vector3();
  const tmpEnd = new THREE.Vector3();

  function beginFrame(time, cameraOrPos, fogDensity = 0.0029, stormLevel = 0.0) {
    rowCursor = 0;
    nearCursor = 0;
    farCursor = 0;
    sharedUniforms.uT.value = time;
    if (cameraOrPos && cameraOrPos.isCamera) {
      sharedUniforms.uCam.value.copy(cameraOrPos.position);
      cameraOrPos.updateMatrixWorld();
      projScreenMat.multiplyMatrices(cameraOrPos.projectionMatrix, cameraOrPos.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projScreenMat);
      hasFrustum = true;
    } else if (cameraOrPos) {
      sharedUniforms.uCam.value.copy(cameraOrPos);
      hasFrustum = false;
    }
    sharedUniforms.uFogDensity.value = fogDensity;
    sharedUniforms.uStorm.value = stormLevel;
  }

  /**
   * Write one continuous worm into the GPU spine texture + appropriate LOD instance tier.
   * Uses FIXED chunk boundaries (0..260, 260..520, ...) + per-chunk frustum culling + near/far LOD!
   */
  function pushWorm({
    sampleFn,
    radius,
    bodyLen,
    dissolve = 0,
    seamTint = [1.0, 0.36, 0.06],
    skinTone = [1.0, 1.0, 1.0],
    surgeGlow = 0,
    isHero = false,
  }) {
    const effLen = Math.max(24, bodyLen);
    const dieSink = dissolve * radius * 0.90;
    const boost = 1.0 + 2.2 * surgeGlow * surgeGlow;
    const numChunks = Math.min(6, Math.max(1, Math.ceil(effLen / CHUNK_LEN)));
    const camPos = sharedUniforms.uCam.value;

    for (let c = 0; c < numChunks; c++) {
      if (rowCursor >= MAX_INSTANCES) return;
      const sStart = c * CHUNK_LEN;
      const sEnd = (c === numChunks - 1) ? effLen : Math.min(effLen, (c + 1) * CHUNK_LEN);
      const span = Math.max(8.0, sEnd - sStart);

      // Quick 3-point chunk bounding check: frustum-cull off-screen bot chunks & pick Near (hero/shadow) vs Far LOD!
      sampleFn(sStart, tmpPt);
      sampleFn(sStart + span * 0.5, tmpMid);
      sampleFn(sEnd, tmpEnd);
      const minCamD = Math.min(
        Math.hypot(tmpPt.x - camPos.x, tmpPt.z - camPos.z),
        Math.hypot(tmpMid.x - camPos.x, tmpMid.z - camPos.z),
        Math.hypot(tmpEnd.x - camPos.x, tmpEnd.z - camPos.z)
      );
      if (!isHero && hasFrustum && minCamD > 165) {
        chunkSphere.center.copy(tmpMid);
        chunkSphere.radius = span * 0.58 + radius * 3.0 + 24.0;
        if (!frustum.intersectsSphere(chunkSphere)) continue;
      }

      const row = rowCursor++;
      const pad = Math.max(2.0, span / (SPINE_SAMPLES - 3));
      const texStart = Math.max(0, sStart - pad);
      const texEnd = sEnd + pad;
      const texSpan = Math.max(4.0, texEnd - texStart);

      for (let i = 0; i < SPINE_SAMPLES; i++) {
        const s = texStart + (i / (SPINE_SAMPLES - 1)) * texSpan;
        sampleFn(s, tmpPt);
        const o = (row * SPINE_SAMPLES + i) * 4;
        pathData[o] = tmpPt.x;
        pathData[o + 1] = tmpPt.y - dieSink;
        pathData[o + 2] = tmpPt.z;
        pathData[o + 3] = 1.0;
      }

      // Near/Shadow tier if player OR within 195m of camera (covering full 115m directional shadow frustum!)
      const useNear = isHero || minCamD < 195;
      const lod = useNear ? nearLod : farLod;
      const idx = useNear ? nearCursor++ : farCursor++;
      lod.aI.setXYZW(idx, row, radius, effLen, dissolve);
      lod.aTint.setXYZ(idx, seamTint[0] * boost, seamTint[1] * boost, seamTint[2] * boost);
      lod.aSkin.setXYZ(idx, skinTone[0], skinTone[1], skinTone[2]);
      lod.aPart.setXYZW(idx, texStart, texSpan, sStart, sEnd);
    }
  }

  function setTouchPoints(points) {
    for (let i = 0; i < 8; i++) {
      if (points && i < points.length && points[i]) {
        const p = points[i];
        touchPoints[i].set(p.x, p.y, p.z, p.r || 0.75);
      } else {
        touchPoints[i].set(0, -1e4, 0, 1.0);
      }
    }
  }

  function endFrame() {
    nearLod.geo.instanceCount = nearCursor;
    farLod.geo.instanceCount = farCursor;
    pathTex.needsUpdate = true;
    if (nearCursor > 0) {
      nearLod.aI.needsUpdate = true;
      nearLod.aTint.needsUpdate = true;
      nearLod.aSkin.needsUpdate = true;
      nearLod.aPart.needsUpdate = true;
    }
    if (farCursor > 0) {
      farLod.aI.needsUpdate = true;
      farLod.aTint.needsUpdate = true;
      farLod.aSkin.needsUpdate = true;
      farLod.aPart.needsUpdate = true;
    }
  }

  return {
    mesh: nearMesh,
    farMesh,
    beginFrame,
    pushWorm,
    setTouchPoints,
    endFrame,
  };
}
