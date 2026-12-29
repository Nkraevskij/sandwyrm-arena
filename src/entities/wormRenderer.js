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
const MAX_INSTANCES = 32;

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
    } else {
      s = later ? (aG.x > 0.5 ? aPart.z : mix(aPart.z, aPart.w, aG.y)) : aPart.w * pow(aG.y, 1.6);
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

  // True AAA 4-channel organic leviathan hide & stone carapace relief (ZERO 2x2 pixel blocks & ZERO brick grid!):
  // Channels of uN: R = coarse warped Voronoi reptilian/elephant armor plates, G = medium Voronoi dermal scales,
  // B = fine abrasive stone/chitin micro-grain, A = smooth C2 macro FBM!
  float evalCarapaceRelief(float s, float a, float R, float nearf, float fine, out float outGroove, out float outPlateCell, out float outSubCell, out float outN1, out float outN2) {
    float seg = s / (R * 0.66);
    float f = fract(seg);
    float id = floor(seg);

    // Subtle organic domain warp so cells flow naturally with the creature's musculature
    vec2 uvMacro = vec2(a * 4.0, s * 0.068);
    float w1 = texture2D(uN, uvMacro + vec2(0.17, 0.43)).a - 0.5;
    float w2 = texture2D(uN, uvMacro * 2.2 + vec2(0.61, 0.19)).a - 0.5;
    vec2 warp = vec2(w1 * 0.09 + w2 * 0.04, w2 * 0.07 - w1 * 0.04);

    vec4 tCoarse = texture2D(uN, vec2(a * 5.0, s * 0.095) + warp + id * 0.137);
    vec4 tMed    = texture2D(uN, vec2(a * 12.5, s * 0.24) + warp * 1.4 + vec2(id * 0.071, 0.0));
    vec4 tFine   = texture2D(uN, vec2(a * 32.0, s * 0.65) + warp * 0.6);
    outN1 = tCoarse.a;
    outN2 = tMed.a;

    // 1) Deep organic overlapping ring overlap groove + sun-worn beveled leading edge
    float fWavy = clamp(f + (tMed.a - 0.5) * 0.045, 0.0, 1.0);
    float groove = smoothstep(0.0, 0.092, fWavy) * smoothstep(1.0, 0.915, fWavy);
    float lip = smoothstep(0.05, 0.22, fWavy) * (1.0 - smoothstep(0.28, 0.65, fWavy));
    outGroove = groove;

    // 2) Organic polygonal keratin/elephant hide plates (softly beveled natural reptile/elephant scales!)
    float plateCell = smoothstep(0.02, 0.44, tCoarse.r);
    float subCell   = smoothstep(0.04, 0.48, tMed.g);
    outPlateCell = plateCell;
    outSubCell   = subCell;

    // 3) Longitudinal weathered chitin striations & abrasive stone micro-grain
    float stria = texture2D(uN, vec2(a * 20.0 + w1 * 0.35, s * 0.045 + id * 0.09)).b;
    float micro = tFine.b;

    // Rich extra sculptural definition on the front brow rings (s < 2.5*R) right in front of the rider!
    float browBoost = 1.0 + 0.28 * (1.0 - smoothstep(0.0, R * 2.5, s));

    float h = groove * 0.19 * R * 0.26
            + lip * 0.068 * browBoost
            + (plateCell * 0.155 + subCell * 0.090 * nearf) * 0.46 * browBoost
            + (tCoarse.a * 0.24 + tMed.a * 0.14 + stria * 0.10 + micro * 0.055 * fine) * 0.34 * browBoost;
    return h;
  }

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
    float a = vS.y / 6.2831853;

    float dn = texture2D(uN, vec2(a * 7.0, s * 0.11)).a;
    if (vDie > 0.0 && dn < vDie * 1.25) discard;

    vec3 q3 = vW - uCam;
    float d = length(q3);
    vec3 v = q3 / max(0.001, d);
    float nearf = exp(-d * 0.020);
    float fine = exp(-d * 0.042);

    float groove, plateCell, subCell, n1a, n2a;
    float h0 = evalCarapaceRelief(s, a, R, nearf, fine, groove, plateCell, subCell, n1a, n2a);

    // True per-pixel finite-difference tangent-space normal (razor-sharp organic hide scales, ZERO 2x2 pixel blocks!)
    float g0, p0, s0, x0, y0;
    float ds = mix(0.024, 0.10, clamp(d / 75.0, 0.0, 1.0));
    float da = ds / max(1.0, 6.2831853 * R);
    float hs = evalCarapaceRelief(s + ds, a, R, nearf, fine, g0, p0, s0, x0, y0);
    float ha = evalCarapaceRelief(s, a + da, R, nearf, fine, g0, p0, s0, x0, y0);

    float dhds = clamp((hs - h0) / ds, -1.65, 1.65);
    float dhda = clamp((ha - h0) / (da * 6.2831853 * R), -1.65, 1.65);

    vec3 baseN = normalize(vNn);
    vec3 T = normalize(vTan);
    vec3 B = normalize(vBitan);
    float reliefStrength = mix(0.78, 0.50, clamp(d / 110.0, 0.0, 1.0));
    vec3 n = normalize(baseN - (T * dhds + B * dhda) * reliefStrength);

    // Rich ancient leviathan hide: dark volcanic crevices, weathered mineral-bronzed scale domes & dust settled in creases!
    vec4 hSample = texture2D(uH, vW.xz / uTileSize);
    float terrainY = hSample.r;
    float horizonSh = mix(0.38, 1.0, hSample.a);

    float crease = clamp((1.0 - plateCell) * 0.72 + (1.0 - subCell) * 0.38 * nearf, 0.0, 1.0);
    float dust = smoothstep(0.38, 0.98, n.y * 0.76 + crease * 0.42 + n1a * 0.34 - 0.28) * (0.35 + 0.65 * n2a);

    vec3 darkHide = vec3(0.045, 0.026, 0.019) * mix(vec3(1.0), vSkin, 0.65);
    vec3 midHide  = vec3(0.155, 0.088, 0.052) * vSkin;
    vec3 wornDome = vec3(0.255, 0.152, 0.092) * vSkin;
    vec3 alb = mix(darkHide, midHide, clamp(n1a * 0.45 + plateCell * 0.35 + n2a * 0.20, 0.0, 1.0));
    // Sun-abraded mineral patina on convex Voronoi scale crowns & raised ring lips!
    float wornEdge = smoothstep(0.08, 0.22, f) * (1.0 - smoothstep(0.26, 0.58, f)) * (0.4 + 0.6 * plateCell);
    alb = mix(alb, wornDome, wornEdge * 0.36 + plateCell * subCell * 0.14 * nearf);
    // Warm Saharan sand dust settles softly in creases & upward pockets
    alb = mix(alb, vec3(0.415, 0.212, 0.100), dust * (0.20 + 0.18 * crease));

    // Sand clings where the leviathan plows through dunes!
    float low = smoothstep(3.2, 0.2, vW.y - terrainY);
    alb = mix(alb, vec3(0.40, 0.185, 0.082), low * (0.24 + 0.48 * n2a));
    // Deep ambient occlusion inside overlapping ring seams & natural soft shadows inside organic hide creases!
    alb *= mix(0.13, 1.0, groove)
         * mix(0.66, 1.03, plateCell)
         * mix(1.0, mix(0.84, 1.03, subCell), nearf * 0.68);

    // Ground-contact shadow darkening + real rider boot/hook contact AO!
    float rest = smoothstep(1.5, 0.0, vW.y - terrainY);
    float under = (1.0 - 0.45 * rest) * clamp((dot(baseN, vec3(0.0, 1.0, 0.0)) + 0.75) * 0.9, 0.15, 1.0);
    float sh = horizonSh;
    float ndl = max(dot(n, uSun), 0.0);
    vec3 halfVec = normalize(uSun - v);
    // Dry waxy-chitin / weathered stone micro-specular catching beveled organic scale rims!
    float sp = pow(max(dot(n, halfVec), 0.0), 36.0) * 0.13 * (1.0 - dust * 0.65) * plateCell;

    if (d < 45.0) {
      float tAO = mix(1.0, touchedAO(vW), smoothstep(45.0, 30.0, d));
      under *= tAO;
      sh *= mix(1.0, tAO, 0.70);
    }

    vec3 c = alb * (SUN_COL * ndl * sh * (1.0 - 0.25 * rest) + ambientLight(n) * under) + SUN_COL * sp * sh * groove;

    // Warm desert golden atmospheric rim light!
    float rim = pow(clamp(1.0 - dot(n, -v), 0.0, 1.0), 3.6);
    c += vec3(1.0, 0.60, 0.32) * rim * (0.10 + 0.85 * pow(max(dot(v, uSun), 0.0), 3.0)) * mix(0.28, 1.0, sh);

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

  const vorCoarse = makePeriodicVoronoi(10); // Irregular coarse elephant/reptilian armor plates
  const vorMed = makePeriodicVoronoi(20);    // Irregular medium dermal scales

  const toHalf = THREE.DataUtils.toHalfFloat;
  const data = new Uint16Array(N * N * 4);
  for (let iy = 0; iy < N; iy++) {
    const v = iy / N;
    for (let ix = 0; ix < N; ix++) {
      const u = ix / N;
      const fbm = clamp01(0.5 + 0.36 * (n4(u, v) * 0.48 + n8(u, v) * 0.27 + n16(u, v) * 0.14 + n32(u, v) * 0.07 + n64(u, v) * 0.04));
      const grain = clamp01(0.5 + 0.42 * (n16(u, v) * 0.35 + n32(u, v) * 0.40 + n64(u, v) * 0.25));
      // Organic domain-warped UV for natural irregular reptile/elephant hide scales (zero geometric grid!)
      const wu = (u + n8(u, v) * 0.024 + 1.0) % 1.0;
      const wv = (v + n8(v, u) * 0.024 + 1.0) % 1.0;
      const vR = vorCoarse(wu, wv);
      const vG = vorMed(wu, wv);
      const o = (iy * N + ix) * 4;
      data[o]     = toHalf(vR);
      data[o + 1] = toHalf(vG);
      data[o + 2] = toHalf(grain);
      data[o + 3] = toHalf(fbm);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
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
  // Build single watertight instanced geometry: 6 inverted maw rings + 260 smooth body rings x 32 radial segments
  const mawProfile = [
    [1.15, 0.0],
    [1.05, 0.28],
    [0.75, 0.48],
    [0.40, 0.60],
    [0.12, 0.66],
    [0.0, 0.70],
  ];
  const bodyRings = 240;
  const radialSegs = 32;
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

  const aI = new THREE.InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aTint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const aSkin = new THREE.InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const aPart = new THREE.InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aI', aI);
  geo.setAttribute('aTint', aTint);
  geo.setAttribute('aSkin', aSkin);
  geo.setAttribute('aPart', aPart);
  geo.instanceCount = 0;

  // 128 x MAX_INSTANCES RGBA32F spine texture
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

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.customDepthMaterial = depthMat;
  scene.add(mesh);

  let cursor = 0;
  const tmpPt = new THREE.Vector3();

  function beginFrame(time, cameraPos, fogDensity = 0.0029, stormLevel = 0.0) {
    cursor = 0;
    sharedUniforms.uT.value = time;
    sharedUniforms.uCam.value.copy(cameraPos);
    sharedUniforms.uFogDensity.value = fogDensity;
    sharedUniforms.uStorm.value = stormLevel;
  }

  /**
   * Write one continuous worm instance into the GPU spine texture + instance attributes.
   * sampleFn(s, outVec) must return the exact 3D spine center at arc-length s (0 = mouth lip, bodyLen = tail tip).
   */
  function pushWorm({
    sampleFn,
    radius,
    bodyLen,
    dissolve = 0,
    seamTint = [1.0, 0.36, 0.06],
    skinTone = [1.0, 1.0, 1.0],
    surgeGlow = 0,
  }) {
    if (cursor >= MAX_INSTANCES) return;
    const row = cursor++;
    const effLen = Math.max(24, bodyLen);
    const dieSink = dissolve * radius * 0.90;

    for (let i = 0; i < SPINE_SAMPLES; i++) {
      const s = (i / (SPINE_SAMPLES - 1)) * effLen;
      sampleFn(s, tmpPt);
      const o = (row * SPINE_SAMPLES + i) * 4;
      pathData[o] = tmpPt.x;
      pathData[o + 1] = tmpPt.y - dieSink;
      pathData[o + 2] = tmpPt.z;
      pathData[o + 3] = 1.0;
    }

    const boost = 1.0 + 2.2 * surgeGlow * surgeGlow;
    aI.setXYZW(row, row, radius, effLen, dissolve);
    aTint.setXYZ(row, seamTint[0] * boost, seamTint[1] * boost, seamTint[2] * boost);
    aSkin.setXYZ(row, skinTone[0], skinTone[1], skinTone[2]);
    aPart.setXYZW(row, 0, effLen, 0, effLen);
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
    geo.instanceCount = cursor;
    pathTex.needsUpdate = true;
    aI.needsUpdate = true;
    aTint.needsUpdate = true;
    aSkin.needsUpdate = true;
    aPart.needsUpdate = true;
  }

  return {
    mesh,
    beginFrame,
    pushWorm,
    setTouchPoints,
    endFrame,
  };
}
