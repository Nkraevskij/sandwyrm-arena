import * as THREE from 'three';
import { getTerrainHeight, getTerrainNormal, SUN_DIR } from '../world/terrain.js';
import { ARENA_RADIUS } from '../world/arena.js';
import { computeWormRadius, createNormalPuffTexture } from './sandwyrm.js';
import { wormRiderS, wormSurfaceR } from './wormRenderer.js';

/**
 * 11 intelligent, growing AI bot sandwyrms sharing TWO InstancedMesh draw calls
 * (worm_head_lod.glb + worm_segment_lod.glb):
 * - Dynamic colossal girth & length scaling matching the player (computeWormRadius)
 * - 3 tactical AI modes: feed (hunts crystal clusters & death trails), pace (flanks rivals),
 *   hunt (surges ahead and cuts across rival noses to kill & feast!)
 * - 9-ray look-ahead clearance fan avoiding rocks, arena border, and rival bodies,
 *   using temporary Drift on sharp dodges and emergency Dive when boxed in!
 * - Individual skill [0.68..0.96] so apex bots grow into 300-600m+ Leviathans while
 *   weaker bots still die in dogfights and drop massive crystal feasts!
 */
// 4 distinct muted desert armor palettes via instanceColor so rival worms NEVER blend together in a tangle:
// Desert Ochre (0xdfb06e), Rust Terracotta (0xc46948), Bleached Bone (0xebe2ce), Dark Patinated Bronze (0x7c5d42)
const BOT_DEFS = [
  { name: 'Nyx',    tint: 0xdfb06e, startLen: 235, skill: 0.94, diver: true },
  { name: 'Sable',  tint: 0xc46948, startLen: 205, skill: 0.91, diver: true },
  { name: 'Riven',  tint: 0xebe2ce, startLen: 185, skill: 0.88, diver: true },
  { name: 'Vex',    tint: 0x7c5d42, startLen: 168, skill: 0.85, diver: true },
  { name: 'Taro',   tint: 0xdfb06e, startLen: 154, skill: 0.83, diver: true },
  { name: 'Valk',   tint: 0xc46948, startLen: 142, skill: 0.81, diver: true },
  { name: 'Kora',   tint: 0xebe2ce, startLen: 132, skill: 0.79, diver: true },
  { name: 'Zara',   tint: 0x7c5d42, startLen: 124, skill: 0.77, diver: true },
  { name: 'Drax',   tint: 0xdfb06e, startLen: 118, skill: 0.75, diver: true },
  { name: 'Onyx',   tint: 0xc46948, startLen: 114, skill: 0.73, diver: true },
  { name: 'Kael',   tint: 0xebe2ce, startLen: 110, skill: 0.72, diver: false },
  { name: 'Miro',   tint: 0x7c5d42, startLen: 106, skill: 0.71, diver: true },
  { name: 'Lyra',   tint: 0xdfb06e, startLen: 102, skill: 0.70, diver: true },
  { name: 'Cinder', tint: 0xc46948, startLen: 98,  skill: 0.69, diver: false },
  { name: 'Orin',   tint: 0xebe2ce, startLen: 95,  skill: 0.67, diver: false },
];
const MAX_BOT_LENGTH_CLASSIC = 960;
const MAX_BOT_LENGTH_ROYALE = 580;

const RAY_ANGLES = [0, -0.34, 0.34, -0.72, 0.72, -1.15, 1.15, -1.62, 1.62];
const TWO_PI = Math.PI * 2;

function normalizeAngle(a) {
  return ((((a + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
}

export function createBotsSystem(scene, assets, rockObstacles, arena, crystals, dustTexture = null, sandParticles = null) {
  const { headLodGeometry, headLodMaterial, segmentLodGeometry, segmentLodMaterial, riderGeometry, riderMaterial } = assets;

  // Give bots crisp sunlit readability matching the player's worm (no dark muddy silhouettes!)
  if (headLodMaterial) {
    headLodMaterial.envMapIntensity = 0.52;
    headLodMaterial.needsUpdate = true;
  }
  if (segmentLodMaterial) {
    segmentLodMaterial.envMapIntensity = 0.52;
    segmentLodMaterial.needsUpdate = true;
  }
  const segTopLocalY = segmentLodGeometry.boundingBox ? segmentLodGeometry.boundingBox.max.y : 0.47;

  const BOT_COUNT = BOT_DEFS.length;
  let royaleMode = false;
  function setRoyaleMode(enabled) {
    royaleMode = Boolean(enabled);
  }
  function getAliveCount() {
    let c = 0;
    for (let i = 0; i < BOT_COUNT; i++) if (bots[i].alive) c++;
    return c;
  }
  const MAX_SEG_PER_BOT = 100;
  // 680-slot instanced LOD pool (1 draw call!) guarantees ALL 15 bots keep a rock-steady segment count
  // with ZERO slot-stealing pop/jitter when bots cross in distance or eat crystals!
  const TOTAL_SEG_SLOTS = 680;

  const botHeadGeo = headLodGeometry.clone();
  const botHeadDissolveArr = new Float32Array(BOT_COUNT);
  const botHeadDissolveAttr = new THREE.InstancedBufferAttribute(botHeadDissolveArr, 1).setUsage(THREE.DynamicDrawUsage);
  botHeadGeo.setAttribute('aDissolve', botHeadDissolveAttr);

  const headInstanced = new THREE.InstancedMesh(botHeadGeo, headLodMaterial, BOT_COUNT);
  headInstanced.visible = false;

  // Every nearby bot also carries its hooded rider in ONE InstancedMesh draw call!
  const riderInstanced = new THREE.InstancedMesh(riderGeometry, riderMaterial, BOT_COUNT);
  riderInstanced.castShadow = false;
  riderInstanced.receiveShadow = true;
  riderInstanced.frustumCulled = false;
  riderInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(riderInstanced);

  const botSegGeo = segmentLodGeometry.clone();
  const botSegDissolveArr = new Float32Array(TOTAL_SEG_SLOTS);
  const botSegDissolveAttr = new THREE.InstancedBufferAttribute(botSegDissolveArr, 1).setUsage(THREE.DynamicDrawUsage);
  botSegGeo.setAttribute('aDissolve', botSegDissolveAttr);

  const segInstanced = new THREE.InstancedMesh(botSegGeo, segmentLodMaterial, TOTAL_SEG_SLOTS);
  segInstanced.visible = false;

  const botCoreInstanced = new THREE.InstancedMesh(botSegGeo, segmentLodMaterial, 1);
  botCoreInstanced.visible = false;

  const botShadowInstanced = new THREE.InstancedMesh(botSegGeo, segmentLodMaterial, 1);
  botShadowInstanced.visible = false;

  const ZERO_MAT = new THREE.Matrix4().makeScale(0, 0, 0);

  // Skip legacy CPU puff texture & dust mesh completely when unified GPU sandParticles is active!
  const MAX_BOT_DUST = sandParticles ? 1 : 160;
  const puffTex = sandParticles ? null : createNormalPuffTexture();
  const qGeo = new THREE.PlaneGeometry(1, 1);
  const dOffsets = new Float32Array(MAX_BOT_DUST * 3);
  const dScales = new Float32Array(MAX_BOT_DUST);
  const dAlphas = new Float32Array(MAX_BOT_DUST);
  const dRots = new Float32Array(MAX_BOT_DUST);
  const dAges = new Float32Array(MAX_BOT_DUST);
  const dSeeds = new Float32Array(MAX_BOT_DUST);
  const dOffsetAttr = new THREE.InstancedBufferAttribute(dOffsets, 3).setUsage(THREE.DynamicDrawUsage);
  const dScaleAttr = new THREE.InstancedBufferAttribute(dScales, 1).setUsage(THREE.DynamicDrawUsage);
  const dAlphaAttr = new THREE.InstancedBufferAttribute(dAlphas, 1).setUsage(THREE.DynamicDrawUsage);
  const dRotAttr = new THREE.InstancedBufferAttribute(dRots, 1).setUsage(THREE.DynamicDrawUsage);
  const dAgeAttr = new THREE.InstancedBufferAttribute(dAges, 1).setUsage(THREE.DynamicDrawUsage);
  const dSeedAttr = new THREE.InstancedBufferAttribute(dSeeds, 1).setUsage(THREE.DynamicDrawUsage);

  const dInstGeo = new THREE.InstancedBufferGeometry();
  dInstGeo.index = qGeo.index;
  dInstGeo.attributes.position = qGeo.attributes.position;
  dInstGeo.attributes.uv = qGeo.attributes.uv;
  dInstGeo.setAttribute('aOffset', dOffsetAttr);
  dInstGeo.setAttribute('aScale', dScaleAttr);
  dInstGeo.setAttribute('aAlpha', dAlphaAttr);
  dInstGeo.setAttribute('aRot', dRotAttr);
  dInstGeo.setAttribute('aAge', dAgeAttr);
  dInstGeo.setAttribute('aSeed', dSeedAttr);
  dInstGeo.instanceCount = MAX_BOT_DUST;

  const dMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uPuff: { value: puffTex },
      uSunDir: { value: SUN_DIR.clone().normalize() },
      uFogColor: { value: new THREE.Color(0xcfa878) },
      uFogNear: { value: 360.0 },
      uFogFar: { value: 1620.0 },
      uTime: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uSunDir;
      attribute vec3 aOffset;
      attribute float aScale;
      attribute float aAlpha;
      attribute float aRot;
      attribute float aAge;
      attribute float aSeed;
      varying vec2 vUv;
      varying float vAlpha;
      varying float vAge;
      varying float vSeed;
      varying float vFogDepth;
      varying vec3 vSunView;
      void main() {
        float tileId = floor(fract(aSeed * 13.73) * 4.0);
        vUv = (uv + vec2(mod(tileId, 2.0), floor(tileId * 0.5))) * 0.5;
        vAlpha = aAlpha;
        vAge = aAge;
        vSeed = aSeed;
        float c = cos(aRot);
        float s = sin(aRot);
        vec2 stretched = vec2(position.x * 1.15, position.y * 0.96);
        vec2 localPos = vec2(stretched.x * c - stretched.y * s, stretched.x * s + stretched.y * c) * aScale;
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 worldPos = aOffset + camRight * localPos.x + camUp * localPos.y;
        vec3 sLocal = vec3(dot(uSunDir, camRight), dot(uSunDir, camUp), 0.55);
        vSunView = normalize(vec3(sLocal.x * c + sLocal.y * s, -sLocal.x * s + sLocal.y * c, sLocal.z));
        vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uPuff;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      uniform float uTime;
      varying vec2 vUv;
      varying float vAlpha;
      varying float vAge;
      varying float vSeed;
      varying float vFogDepth;
      varying vec3 vSunView;
      void main() {
        vec4 t = texture2D(uPuff, vUv);
        vec2 localUv = fract(vUv * 2.0);
        float n = texture2D(uPuff, fract(localUv * 0.82 + vec2(vSeed * 0.71, vSeed * 0.43 - uTime * 0.04)) * 0.5 + 0.5).r;
        float body = t.r * smoothstep(-0.14, 0.56, t.r + 0.18 - vAge * 0.92 * (1.35 - n) - (0.62 - n) * 0.54);
        float a = body * smoothstep(0.0, 0.28, localUv.y) * vAlpha;
        if (a < 0.004) discard;
        vec3 N = vec3(t.ba * 2.0 - 1.0, 0.0);
        N.z = sqrt(max(1.0 - dot(N.xy, N.xy), 0.06));
        float wrap = clamp(dot(normalize(N), vSunView) * 0.5 + 0.5, 0.0, 1.0);
        float lit = mix(0.18, 1.0, wrap * wrap) * (0.45 + 0.55 * t.g);
        // Warm natural Saharan sand-ochre dust (ZERO pale/cream cotton balls in bot shadows!)
        vec3 col = mix(vec3(0.24, 0.125, 0.062), vec3(0.80, 0.48, 0.23), lit);
        col = mix(col, uFogColor, smoothstep(uFogNear, uFogFar, vFogDepth));
        gl_FragColor = vec4(col, a);
      }
    `,
  });

  const dMesh = new THREE.Mesh(dInstGeo, dMat);
  dMesh.frustumCulled = false;
  if (!sandParticles) scene.add(dMesh);

  const dVelX = new Float32Array(MAX_BOT_DUST);
  const dVelY = new Float32Array(MAX_BOT_DUST);
  const dVelZ = new Float32Array(MAX_BOT_DUST);
  const dAge = new Float32Array(MAX_BOT_DUST);
  const dLife = new Float32Array(MAX_BOT_DUST);
  const dBaseSz = new Float32Array(MAX_BOT_DUST);
  dAge.fill(999);
  dLife.fill(1);
  dAges.fill(1);
  let dCursor = 0;

  const botDustSys = {
    spawn(x, y, z, vx, vy, vz, sz, lifeSec, initAge = 0) {
      const i = dCursor;
      dCursor = (dCursor + 1) % MAX_BOT_DUST;
      dOffsets[i * 3] = x;
      dOffsets[i * 3 + 1] = y;
      dOffsets[i * 3 + 2] = z;
      dVelX[i] = vx;
      dVelY[i] = vy;
      dVelZ[i] = vz;
      dAge[i] = initAge;
      dLife[i] = lifeSec;
      dBaseSz[i] = sz;
      dRots[i] = Math.random() * Math.PI * 2;
      dSeeds[i] = Math.random();
      dAges[i] = Math.min(1, initAge / Math.max(0.01, lifeSec));
    },
    step(dt, time) {
      dMat.uniforms.uTime.value = time;
      for (let i = 0; i < MAX_BOT_DUST; i++) {
        if (dAge[i] >= dLife[i]) { dAlphas[i] = 0; dAges[i] = 1; continue; }
        dAge[i] += dt;
        const t = Math.min(1, dAge[i] / dLife[i]);
        dOffsets[i * 3] += dVelX[i] * dt;
        dOffsets[i * 3 + 1] += dVelY[i] * dt;
        dOffsets[i * 3 + 2] += dVelZ[i] * dt;
        dVelX[i] *= 0.985;
        dVelZ[i] *= 0.985;
        dVelY[i] *= 0.98;
        dScales[i] = dBaseSz[i] * (0.88 + t * 1.90);
        dAges[i] = t;
        dAlphas[i] = Math.sin(Math.min(1, t * 4.5) * Math.PI * 0.5) * Math.pow(1 - t, 1.55) * 0.25;
      }
      dOffsetAttr.needsUpdate = true;
      dScaleAttr.needsUpdate = true;
      dAlphaAttr.needsUpdate = true;
      dRotAttr.needsUpdate = true;
      dAgeAttr.needsUpdate = true;
      dSeedAttr.needsUpdate = true;
    },
  };
  let botDustAccum = 0;

  function computeBotSegCount(len, segSpacing) {
    // True 1-to-1 visual length matching the player (~74% of reported length in visible curving body!)
    const targetBodyMeters = Math.max(44, len * 0.74);
    return Math.max(20, Math.min(MAX_SEG_PER_BOT, Math.round(targetBodyMeters / Math.max(0.85, segSpacing))));
  }

  // Exact 1.000m-spaced 3D Ring-Buffer Trail helpers for all 15 bots (1024m capacity so 800m+ giants never pinch!)
  const BOT_TRAIL_CAP = 1024;
  const BOT_TRAIL_MASK = BOT_TRAIL_CAP - 1;

  function sampleBotRideHeight(x, z, heading, radius) {
    // Smooth 5-point spine-averaged contour (zero sharp crest kinks when climbing dunes!)
    const r = radius * 1.15;
    const dx = Math.sin(heading) * r;
    const dz = -Math.cos(heading) * r;
    return (
      getTerrainHeight(x, z) * 0.34 +
      (getTerrainHeight(x + dx, z + dz) + getTerrainHeight(x - dx, z - dz)) * 0.21 +
      (getTerrainHeight(x + dx * 2, z + dz * 2) + getTerrainHeight(x - dx * 2, z - dz * 2)) * 0.12
    );
  }

  function createBotTrail() {
    return {
      x: new Float32Array(BOT_TRAIL_CAP),
      y: new Float32Array(BOT_TRAIL_CAP),
      z: new Float32Array(BOT_TRAIL_CAP),
      head: 0,
      count: 0,
      acc: 0,
      curX: 0,
      curY: 0,
      curZ: 0,
    };
  }

  function pushBotExactPoint(tr, x, y, z) {
    const next = tr.count === 0 ? 0 : (tr.head + 1) & BOT_TRAIL_MASK;
    tr.x[next] = x;
    tr.y[next] = y;
    tr.z[next] = z;
    tr.head = next;
    if (tr.count < BOT_TRAIL_CAP) tr.count++;
  }

  // Exact 4-point Catmull-Rom spine sampler (matching player's sandwyrm.js -> silky C1-smooth curves from Overhead!)
  function sampleTrail(tr, dist, outVec) {
    if (tr.count === 0) return outVec.set(tr.curX, tr.curY, tr.curZ);
    if (dist <= 0) return outVec.set(tr.curX, tr.curY, tr.curZ);
    const maxK = tr.count - 1;
    if (dist <= tr.acc && tr.acc > 1e-6) {
      const f = dist / tr.acc;
      return outVec.set(
        tr.curX + (tr.x[tr.head] - tr.curX) * f,
        tr.curY + (tr.y[tr.head] - tr.curY) * f,
        tr.curZ + (tr.z[tr.head] - tr.curZ) * f
      );
    }
    const u = dist - tr.acc;
    if (u >= maxK) {
      const oldIdx = (tr.head - maxK) & BOT_TRAIL_MASK;
      return outVec.set(tr.x[oldIdx], tr.y[oldIdx], tr.z[oldIdx]);
    }
    const k = Math.floor(u);
    const f = u - k;
    const k1 = k;
    const k2 = Math.min(maxK, k + 1);
    const k3 = Math.min(maxK, k + 2);
    const i1 = (tr.head - k1) & BOT_TRAIL_MASK;
    const i2 = (tr.head - k2) & BOT_TRAIL_MASK;
    const i3 = (tr.head - k3) & BOT_TRAIL_MASK;
    let p0x, p0y, p0z;
    if (k > 0) {
      const i0 = (tr.head - (k - 1)) & BOT_TRAIL_MASK;
      p0x = tr.x[i0]; p0y = tr.y[i0]; p0z = tr.z[i0];
    } else if (tr.acc > 0.02) {
      const invA = 1.0 / tr.acc;
      p0x = tr.x[i1] + (tr.curX - tr.x[i1]) * invA;
      p0y = tr.y[i1] + (tr.curY - tr.y[i1]) * invA;
      p0z = tr.z[i1] + (tr.curZ - tr.z[i1]) * invA;
    } else {
      p0x = 2.0 * tr.x[i1] - tr.x[i2];
      p0y = 2.0 * tr.y[i1] - tr.y[i2];
      p0z = 2.0 * tr.z[i1] - tr.z[i2];
    }
    const f2 = f * f;
    const f3 = f2 * f;
    const c0 = -0.5 * f3 + f2 - 0.5 * f;
    const c1 = 1.5 * f3 - 2.5 * f2 + 1.0;
    const c2 = -1.5 * f3 + 2.0 * f2 + 0.5 * f;
    const c3 = 0.5 * f3 - 0.5 * f2;
    return outVec.set(
      p0x * c0 + tr.x[i1] * c1 + tr.x[i2] * c2 + tr.x[i3] * c3,
      p0y * c0 + tr.y[i1] * c1 + tr.y[i2] * c2 + tr.y[i3] * c3,
      p0z * c0 + tr.z[i1] * c1 + tr.z[i2] * c2 + tr.z[i3] * c3
    );
  }

  function findSpawnPos(index, avoidX = 0, avoidZ = 0) {
    for (let attempt = 0; attempt < 24; attempt++) {
      // Spawn 2 majestic rivals visibly flanking left/right so the arena immediately feels alive!
      const isNear = index < 2 && attempt < 10;
      const ang = isNear ? (index === 0 ? -0.95 : 1.05) + (Math.random() - 0.5) * 0.25 : Math.random() * Math.PI * 2;
      const dist = isNear ? (135 + Math.random() * 55) : (165 + Math.random() * (ARENA_RADIUS - 245));
      const x = isNear ? avoidX + Math.sin(ang) * dist : Math.cos(ang) * dist;
      const z = isNear ? avoidZ - Math.cos(ang) * dist : Math.sin(ang) * dist;
      if (Math.hypot(x, z) > ARENA_RADIUS - 95) continue;
      if (Math.hypot(x - avoidX, z - avoidZ) < 120) continue;
      if (z < avoidZ && Math.abs(x - avoidX) < 110 && Math.abs(z - avoidZ) < 250) continue;

      let blocked = false;
      for (const r of rockObstacles) {
        if (Math.hypot(x - r.x, z - r.z) < r.radius + 36) {
          blocked = true;
          break;
        }
      }
      if (!blocked) return { x, z };
    }
    const fallbackAng = (index / BOT_COUNT) * Math.PI * 2;
    return { x: Math.cos(fallbackAng) * 280, z: Math.sin(fallbackAng) * 280 };
  }

  function seedBotTrail(bot) {
    const tr = bot.trail;
    const neededLen = Math.ceil(bot.segmentCount * bot.segSpacing + 36);
    const count = Math.min(BOT_TRAIL_CAP - 2, Math.max(150, neededLen));
    const xs = new Float32Array(count);
    const ys = new Float32Array(count);
    const zs = new Float32Array(count);
    let sx = bot.x;
    let sz = bot.z;
    let sh = bot.heading;
    const curveSign = (bot.id % 2 === 0 ? 1 : -1);
    const curveFreq = 0.032 + (bot.id % 4) * 0.007;
    for (let i = 0; i < count; i++) {
      xs[i] = sx;
      ys[i] = sampleBotRideHeight(sx, sz, sh, bot.radius);
      zs[i] = sz;
      sh += Math.sin(i * curveFreq + bot.wanderPhase) * 0.032 * curveSign;
      sx -= Math.sin(sh) * 1.0;
      sz += Math.cos(sh) * 1.0;
    }
    bot.surfaceY = ys[0];
    bot.vy = 0;
    bot.lift = 0;
    bot.liftTime = 0;
    bot.isAirborne = false;
    bot.turnRate = 0;
    bot.bank = 0;
    tr.head = 0;
    tr.count = 0;
    tr.acc = 0;
    tr.curX = bot.x;
    tr.curY = bot.surfaceY;
    tr.curZ = bot.z;
    for (let i = count - 1; i >= 0; i--) {
      pushBotExactPoint(tr, xs[i], ys[i], zs[i]);
    }
  }

  function syncBotScale(bot) {
    const effLen = bot.displayLength || bot.length;
    bot.radius = computeWormRadius(effLen);
    bot.wormScale = bot.radius * 2.0;
    bot.segSpacing = bot.wormScale * 0.34;
    bot.segmentCount = computeBotSegCount(effLen, bot.segSpacing);
  }

  const bots = BOT_DEFS.map((def, idx) => {
    const sp = findSpawnPos(idx, 0, 0);
    const heading = Math.random() * Math.PI * 2;
    const initR = computeWormRadius(def.startLen);
    const initScale = initR * 2.0;
    const initSpacing = initScale * 0.34;
    const initSurfY = sampleBotRideHeight(sp.x, sp.z, heading, initR);
    const bot = {
      id: idx,
      name: def.name,
      tint: new THREE.Color(def.tint),
      x: sp.x,
      z: sp.z,
      surfaceY: initSurfY,
      y: initSurfY + initScale * 0.28,
      vy: 0,
      lift: 0,
      liftTime: 0,
      isAirborne: false,
      heading,
      turnRate: 0,
      bank: 0,
      pitch: 0,
      speed: 42,
      length: def.startLen,
      displayLength: def.startLen,
      radius: initR,
      wormScale: initScale,
      segSpacing: initSpacing,
      segmentCount: computeBotSegCount(def.startLen, initSpacing),
      alive: true,
      dying: false,
      deathTime: 0,
      deathWaveIdx: 0,
      deathCrystalVal: 3.0,
      feastTimer: 0,
      feastX: 0,
      feastZ: 0,
      spawnShield: 2.5,
      respawnTimer: 0,
      skill: def.skill,
      diver: def.diver,
      mode: idx % 3 === 0 ? 'hunt' : (idx % 3 === 1 ? 'pace' : 'feed'),
      modeTimer: 3.5 + Math.random() * 5.5,
      // Evenly staggered think slots so all 15 bots NEVER think on the same frame!
      thinkTimer: (idx / BOT_COUNT) * 0.08,
      wantSteer: 0,
      wantDrift: false,
      wantSurge: false,
      wantDive: false,
      flankSide: idx % 2 === 0 ? 1 : -1,
      flankGap: 24 + Math.random() * 18,
      wanderPhase: Math.random() * Math.PI * 2,
      wanderRate: 0.4 + Math.random() * 0.45,
      surgeEnergy: 1.0,
      isSurging: false,
      surgeDropAccum: 0,
      diveSink: 0,
      diveDepth: 0,
      diveTimer: 0,
      diveCooldown: 2 + Math.random() * 5,
      isPlayer: false,
      trail: createBotTrail(),
      bodySamples: [],
      _samplePool: [],
      _yOff: initR * 0.24,
      _skinTone: [0.72 + new THREE.Color(def.tint).r * 0.42, 0.70 + new THREE.Color(def.tint).g * 0.40, 0.68 + new THREE.Color(def.tint).b * 0.38],
      _sampleFn: null,
    };
    bot._sampleFn = (s, out) => {
      sampleTrail(bot.trail, s, out);
      out.y += bot._yOff;
      return out;
    };
    seedBotTrail(bot);
    return bot;
  });

  function respawnBot(bot, playerPos) {
    const sp = findSpawnPos(bot.id, playerPos?.x ?? 0, playerPos?.z ?? 0);
    bot.x = sp.x;
    bot.z = sp.z;
    bot.heading = Math.random() * Math.PI * 2;
    // Respawn scaled dynamically so top-skill bots still bounce back strong while arena keeps varied sizes
    const baseStart = 105 + Math.random() * 95 + (bot.skill > 0.88 ? 45 : 0);
    bot.length = baseStart;
    bot.displayLength = baseStart;
    syncBotScale(bot);
    bot.alive = true;
    bot.dying = false;
    bot.deathTime = 0;
    bot.deathWaveIdx = 0;
    bot.respawnTimer = 0;
    bot.spawnShield = 2.8;
    bot.feastTimer = 0;
    bot.isSurging = false;
    bot.surgeEnergy = 1.0;
    bot.surgeDropAccum = 0;
    bot.diveSink = 0;
    bot.diveDepth = 0;
    bot.diveTimer = 0;
    bot.diveCooldown = 3 + Math.random() * 4;
    bot.mode = 'feed';
    bot.modeTimer = 3.0 + Math.random() * 4.5;
    bot.wantSteer = 0;
    bot.wantDrift = false;
    bot.wantSurge = false;
    bot.wantDive = false;
    seedBotTrail(bot);
  }

  function killBot(bot) {
    if (!bot.alive) return;
    bot.alive = false;
    bot.dying = true;
    bot.deathTime = 0;
    bot.deathWaveIdx = 0;
    bot.respawnTimer = 4.8;
    bot.isSurging = false;
    bot.diveDepth = 0;

    // Balanced feast value per progressive crystal spawned along the dissolving wave!
    const dropEst = Math.min(34, Math.max(12, Math.floor(bot.segmentCount / 2)));
    bot.deathCrystalVal = Math.max(2.5, (bot.length * 0.6) / dropEst);

    // Alert only the 2 closest bots to the fresh kill site (prevents 5-worm dogpile suicides!)
    const midPt = new THREE.Vector3();
    sampleTrail(bot.trail, Math.min(48, bot.segmentCount * bot.segSpacing * 0.35), midPt);
    const feastCandidates = [];
    for (let oi = 0; oi < BOT_COUNT; oi++) {
      const other = bots[oi];
      if (!other.alive || other.id === bot.id) continue;
      const distToKill = Math.hypot(other.x - midPt.x, other.z - midPt.z);
      if (distToKill < 175) {
        feastCandidates.push({ other, distToKill });
      }
    }
    feastCandidates.sort((a, b) => a.distToKill - b.distToKill);
    for (let k = 0; k < Math.min(2, feastCandidates.length); k++) {
      const other = feastCandidates[k].other;
      other.feastX = midPt.x;
      other.feastZ = midPt.z;
      other.feastTimer = 4.6;
    }

    // Dramatic initial head-impact sand explosion!
    const hg = getTerrainHeight(bot.x, bot.z);
    if (sandParticles) {
      const rs = Math.max(0.95, bot.radius / 3.6);
      sandParticles.spawnBurst(bot.x, hg, bot.z, 1.45, rs, 34);
    } else {
      for (let k = 0; k < 24; k++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 8.0 + Math.random() * 18.0;
        botDustSys.spawn(
          bot.x + Math.cos(ang) * (2.5 + Math.random() * 4.0),
          hg + 1.8 + Math.random() * 2.5,
          bot.z + Math.sin(ang) * (2.5 + Math.random() * 4.0),
          Math.cos(ang) * spd,
          4.5 + Math.random() * 8.5,
          Math.sin(ang) * spd,
          6.5 + Math.random() * 5.0,
          1.5 + Math.random() * 0.9
        );
      }
    }
  }

  // Initialize tint colors on head
  for (let i = 0; i < BOT_COUNT; i++) {
    headInstanced.setColorAt(i, bots[i].tint);
  }
  if (headInstanced.instanceColor) headInstanced.instanceColor.needsUpdate = true;

  /**
   * Casts a fast 2D clearance ray from (bx, bz) along heading `angle` up to `maxDist`.
   * Returns distance to the closest blocking rock, arena storm boundary, or rival worm body!
   */
  function rayClearance(bot, angle, maxDist, playerWorm, playerBody) {
    const dx = Math.sin(angle);
    const dz = -Math.cos(angle);
    let best = maxDist;
    const pad = bot.radius + 4.8;

    // 1) Arena / shrinking Storm Royale circular boundary check
    const bx = bot.x;
    const bz = bot.z;
    const endX = bx + dx * maxDist;
    const endZ = bz + dz * maxDist;
    const st = royaleMode && arena.getStormState ? arena.getStormState() : null;
    const cX = st ? st.centerX : 0;
    const cZ = st ? st.centerZ : 0;
    const rLimit = st ? Math.max(42, st.radius - 32) : (ARENA_RADIUS - 28);
    const endR = Math.hypot(endX - cX, endZ - cZ);
    if (endR > rLimit) {
      const curR = Math.hypot(bx - cX, bz - cZ);
      const frac = Math.max(0.05, (rLimit - curR) / Math.max(1, endR - curR));
      best = Math.min(best, maxDist * frac);
    }

    // 2) Sandstone rock outcrops
    for (let i = 0; i < rockObstacles.length; i++) {
      const r = rockObstacles[i];
      const ox = r.x - bx;
      const oz = r.z - bz;
      const proj = ox * dx + oz * dz;
      if (proj <= 0 || proj >= best) continue;
      const perp2 = ox * ox + oz * oz - proj * proj;
      const hitR = r.radius + pad + 4.5;
      if (perp2 < hitR * hitR) {
        const hitDist = Math.max(0, proj - Math.sqrt(hitR * hitR - perp2));
        if (hitDist < best) best = hitDist;
      }
    }

    // 3) Rival worm bodies (stride-2 fast scan cuts AI ray cost in half with zero dodge loss!)
    const testBody = (samples) => {
      for (let k = 0; k < samples.length; k += 2) {
        const s = samples[k];
        const ox = s.x - bx;
        const oz = s.z - bz;
        const proj = ox * dx + oz * dz;
        if (proj <= 0 || proj >= best) continue;
        const perp2 = ox * ox + oz * oz - proj * proj;
        const hitR = s.radius + pad;
        if (perp2 < hitR * hitR) {
          const hitDist = Math.max(0, proj - Math.sqrt(hitR * hitR - perp2));
          if (hitDist < best) best = hitDist;
        }
      }
    };

    if (playerWorm.state.alive && (playerWorm.state.diveDepth || 0) < 3.2) {
      testBody(playerBody);
    }
    for (let oi = 0; oi < BOT_COUNT; oi++) {
      const other = bots[oi];
      if (other.id === bot.id || !other.alive || other.diveDepth > 3.2) continue;
      // Fast bounding check before checking body samples
      const headDist = Math.hypot(other.x - bx, other.z - bz);
      if (headDist > maxDist + other.segmentCount * other.segSpacing + 18) continue;
      testBody(other.bodySamples);
    }

    return best;
  }

  /**
   * Picks the most interesting nearby rival worm (player or another bot) for pace/hunt tactics.
   * Respects `allowPlayer` so at most 1-2 bots actively hunt the player at once (never a 10-worm dogpile!).
   */
  function findNearestRival(bot, playerWorm, allowPlayer = true) {
    let best = null;
    let bestD = 270;

    // Never hunt a freshly spawned player while their spawn shield is active!
    if (allowPlayer && playerWorm.state.alive && (playerWorm.state.diveDepth || 0) < 3.0 && (playerWorm.state.spawnShield || 0) <= 0) {
      const d = Math.hypot(playerWorm.state.x - bot.x, playerWorm.state.z - bot.z);
      if (d < bestD) {
        bestD = d;
        best = {
          x: playerWorm.state.x,
          z: playerWorm.state.z,
          heading: playerWorm.state.heading,
          speed: playerWorm.state.speed || 36,
          length: playerWorm.state.length,
          d,
          isPlayer: true,
        };
      }
    }

    for (let oi = 0; oi < BOT_COUNT; oi++) {
      const other = bots[oi];
      if (other.id === bot.id || !other.alive || other.diveDepth > 3.0) continue;
      const d = Math.hypot(other.x - bot.x, other.z - bot.z);
      if (d < bestD) {
        bestD = d;
        best = {
          x: other.x,
          z: other.z,
          heading: other.heading,
          speed: other.speed || 36,
          length: other.length,
          d,
          isPlayer: false,
        };
      }
    }
    return best;
  }

  const tmpPos = new THREE.Vector3();
  const tmpPrev = new THREE.Vector3();
  const tmpNext = new THREE.Vector3();
  const tmpNormal = new THREE.Vector3();
  const tmpFwd = new THREE.Vector3();
  const tmpNegFwd = new THREE.Vector3();
  const tmpSide = new THREE.Vector3();
  const tmpUp = new THREE.Vector3();
  const tmpLookMat = new THREE.Matrix4();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const tmpMat = new THREE.Matrix4();
  const botRollQuat = new THREE.Quaternion();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const upVec = new THREE.Vector3(0, 1, 0);
  const frustum = new THREE.Frustum();
  const projScreenMat = new THREE.Matrix4();
  const cullSphere = new THREE.Sphere();
  const screenVec = new THREE.Vector3();

  function update(dt, time, playerWorm, camera, cachedPlayerBody = null, onBotBreach = null, onBotLand = null) {
    const playerPos = playerWorm.state.position;
    const playerBody = cachedPlayerBody || playerWorm.getBodySamples();

    // Update bot body collision samples across the FULL visual body length with ZERO per-frame GC allocations!
    for (const bot of bots) {
      bot.bodySamples.length = 0;
      if (!bot.alive) continue;
      const fullBotLen = Math.max(44, (bot.displayLength || bot.length) * 0.78);
      const tailHalf = Math.min(fullBotLen, 560.0) * 0.5;
      const stepS = Math.max(4.4, bot.radius * 1.15);
      const pool = bot._samplePool;
      let idx = 0;
      for (let s = bot.radius * 1.9; s < fullBotLen - bot.radius * 1.2; s += stepS) {
        const tailScale = Math.pow(Math.max(0, Math.min(1, (fullBotLen - s) / Math.max(1, tailHalf))), 0.55);
        if (tailScale < 0.18) continue;
        sampleTrail(bot.trail, s, tmpPos);
        // Physically buried underground segments NEVER collide with surface worms!
        if (tmpPos.y < getTerrainHeight(tmpPos.x, tmpPos.z) - 1.6) continue;
        let slot = pool[idx];
        if (!slot) {
          slot = { x: 0, z: 0, radius: 0 };
          pool[idx] = slot;
        }
        slot.x = tmpPos.x;
        slot.z = tmpPos.z;
        slot.radius = bot.radius * tailScale * 0.90;
        bot.bodySamples.push(slot);
        idx++;
      }
    }

    // Update camera frustum for smart distance/view culling
    let useFrustum = false;
    if (camera) {
      camera.updateMatrixWorld();
      projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projScreenMat);
      useFrustum = true;
    }

    // ---- Step 1: Intelligent AI & Physics for all 11 bots ----
    let activePlayerHunters = 0;
    for (let bi = 0; bi < BOT_COUNT; bi++) {
      if (bots[bi].alive && bots[bi].huntingPlayer) activePlayerHunters++;
    }

    for (let bi = 0; bi < BOT_COUNT; bi++) {
      const bot = bots[bi];

      if (!bot.alive) {
        bot.huntingPlayer = false;
        if (bot.dying) {
          bot.deathTime += dt;
          if (bot.deathTime >= 1.88) {
            bot.dying = false;
            headInstanced.setMatrixAt(bi, ZERO_MAT);
            botHeadDissolveArr[bi] = 0.0;
          }
        } else {
          headInstanced.setMatrixAt(bi, ZERO_MAT);
          botHeadDissolveArr[bi] = 0.0;
        }
        if (!royaleMode) {
          bot.respawnTimer -= dt;
          if (bot.respawnTimer <= 0) {
            respawnBot(bot, playerPos);
          }
        }
        continue;
      }

      // Decay spawn shield & remembered kill-feast site timer
      if (bot.spawnShield > 0) {
        bot.spawnShield = Math.max(0, bot.spawnShield - dt);
      }
      if (bot.feastTimer > 0) {
        bot.feastTimer = Math.max(0, bot.feastTimer - dt);
      }

      // Switch tactical mode periodically: prioritize steady growth (300-550m+ in Classic & longer Royale fights!)
      const stormSt = royaleMode && arena.getStormState ? arena.getStormState() : null;
      bot.modeTimer -= dt;
      if (bot.modeTimer <= 0) {
        const r = Math.random();
        let huntBias;
        let paceBias;
        if (royaleMode && stormSt) {
          if (stormSt.stage <= 1) {
            huntBias = 0.06;
            paceBias = 0.20;
          } else if (stormSt.stage === 2) {
            huntBias = 0.14;
            paceBias = 0.24;
          } else {
            huntBias = 0.26;
            paceBias = 0.24;
          }
        } else {
          // Classic: bots mostly farm & flank so giants genuinely cross 300-550m+ instead of kamikaze-trading!
          huntBias = bot.length > 260 ? 0.24 : (bot.length > 165 ? 0.16 : 0.08);
          paceBias = 0.22;
        }
        bot.mode = r < huntBias ? 'hunt' : (r < huntBias + paceBias ? 'pace' : 'feed');
        bot.modeTimer = 4.0 + Math.random() * 5.0;
        bot.flankSide = Math.random() < 0.5 ? -1 : 1;
        bot.flankGap = 24 + Math.random() * 18;
      }

      // Think at ~12-16 Hz (razor-sharp reflexes for crystal chains, head-on dodges & cut-offs!)
      bot.thinkTimer -= dt;
      if (bot.thinkTimer <= 0) {
        bot.thinkTimer = 0.055 + Math.random() * 0.025;

        let targetX = bot.x + Math.sin(bot.heading + 0.25) * 65;
        let targetZ = bot.z - Math.cos(bot.heading + 0.25) * 65;
        let wantSurge = false;
        let wantCutDrift = false;
        let lockedOnGoal = false;
        let headOnDanger = false;
        let crowdCount = 0;

        // Count nearby rival heads so bots avoid piling into multi-worm crash clusters
        for (let oi = 0; oi < BOT_COUNT; oi++) {
          const other = bots[oi];
          if (!other.alive || other.id === bot.id) continue;
          if (Math.hypot(other.x - bot.x, other.z - bot.z) < 88) crowdCount++;
        }

        const targetCrystal = crystals.findNearestForBot(bot.x, bot.z, 320, bot.heading);
        const allowPlayerHunt = bot.huntingPlayer || activePlayerHunters < 2;
        const rival = findNearestRival(bot, playerWorm, allowPlayerHunt);

        // Early head-on chicken detection: dodge cleanly whenever a rival charges toward our nose within 76m!
        if (rival && rival.d < 76) {
          const toBotX = (bot.x - rival.x) / Math.max(1, rival.d);
          const toBotZ = (bot.z - rival.z) / Math.max(1, rival.d);
          const rivalFacingUs = Math.sin(rival.heading) * toBotX + (-Math.cos(rival.heading)) * toBotZ;
          const weFacingRival = Math.sin(bot.heading) * (-toBotX) + (-Math.cos(bot.heading)) * (-toBotZ);
          if (rivalFacingUs > 0.52 && weFacingRival > 0.42) {
            headOnDanger = true;
          }
        }

        // 1) Prioritize dropped death-crystal feasts safely (no blind Surge into crowded dogpiles!)
        const isEarlyRoyale = royaleMode && stormSt && stormSt.stage <= 1;
        if (targetCrystal && targetCrystal.dropped && targetCrystal.d < 185 && crowdCount <= 2) {
          targetX = targetCrystal.x;
          targetZ = targetCrystal.z;
          wantSurge = targetCrystal.d > 42 && targetCrystal.d < 125 && crowdCount <= 1 && bot.length > 115 && bot.surgeEnergy > 0.65;
          lockedOnGoal = true;
          bot.feastX = targetCrystal.x;
          bot.feastZ = targetCrystal.z;
          if (bot.feastTimer < 1.2) bot.feastTimer = 1.2;
          if (bot.huntingPlayer) { bot.huntingPlayer = false; activePlayerHunters = Math.max(0, activePlayerHunters - 1); }
        } else if (bot.feastTimer > 0 && crowdCount <= 2 && Math.hypot(bot.x - bot.feastX, bot.z - bot.feastZ) < 175) {
          targetX = bot.feastX;
          targetZ = bot.feastZ;
          const dFeast = Math.hypot(bot.x - bot.feastX, bot.z - bot.feastZ);
          wantSurge = dFeast > 48 && dFeast < 120 && crowdCount === 0 && bot.length > 118 && bot.surgeEnergy > 0.65;
          lockedOnGoal = true;
          if (dFeast < 24) bot.feastTimer = Math.min(bot.feastTimer, 0.8);
          if (bot.huntingPlayer) { bot.huntingPlayer = false; activePlayerHunters = Math.max(0, activePlayerHunters - 1); }
        } else {
          // Opportunistic predatory snap: only when cleanly ahead, big enough, and not in a crowded brawl
          let opportunisticCut = false;
          if (!isEarlyRoyale && crowdCount <= 1 && rival && rival.d < 78 && bot.length > 140) {
            const orfx = Math.sin(rival.heading);
            const orfz = -Math.cos(rival.heading);
            const ou = (bot.x - rival.x) * orfx + (bot.z - rival.z) * orfz;
            if (ou > 14 && ou < 46) opportunisticCut = true;
          }

          if ((!opportunisticCut && bot.mode === 'feed') || !rival || (!opportunisticCut && targetCrystal && targetCrystal.d < 68 && rival.d > 58)) {
            // 2) Active crystal seam feeding: steer cleanly straight through crystals to grow big!
            if (bot.huntingPlayer) { bot.huntingPlayer = false; activePlayerHunters = Math.max(0, activePlayerHunters - 1); }
            if (targetCrystal) {
              targetX = targetCrystal.x;
              targetZ = targetCrystal.z;
              lockedOnGoal = targetCrystal.d < 115;
              wantSurge = false;
            } else {
              const wanderAng = bot.heading + Math.sin(time * bot.wanderRate + bot.wanderPhase) * 0.55;
              targetX = bot.x + Math.sin(wanderAng) * 70;
              targetZ = bot.z - Math.cos(wanderAng) * 70;
            }
          } else {
            // 3) Predictive intercept & safer flank/cut-off attack (targets player up to max 2 hunters, or other bots)
            if (rival.isPlayer && !bot.huntingPlayer) {
              bot.huntingPlayer = true;
              activePlayerHunters++;
            } else if (!rival.isPlayer && bot.huntingPlayer) {
              bot.huntingPlayer = false;
              activePlayerHunters = Math.max(0, activePlayerHunters - 1);
            }

            const rfx = Math.sin(rival.heading);
            const rfz = -Math.cos(rival.heading);
            const rrx = -rfz;
            const rrz = rfx;
            const leadT = Math.max(0.35, Math.min(1.05, rival.d / 95));
            const predX = rival.x + rfx * rival.speed * leadT;
            const predZ = rival.z + rfz * rival.speed * leadT;

            const relX = bot.x - rival.x;
            const relZ = bot.z - rival.z;
            const u = relX * rfx + relZ * rfz; // ahead (+) or behind (-) rival head
            const d = relX * rrx + relZ * rrz; // right (+) or left (-) of rival spine
            lockedOnGoal = true;

            if (rival.d > 155) {
              targetX = predX;
              targetZ = predZ;
              wantSurge = bot.length > 145 && bot.surgeEnergy > 0.70 && crowdCount === 0;
            } else if (bot.mode === 'pace' && !opportunisticCut) {
              const side = Math.sign(d) || bot.flankSide;
              targetX = predX + rrx * side * bot.flankGap;
              targetZ = predZ + rrz * side * bot.flankGap;
              wantSurge = false;
            } else {
              // 'hunt': overtake with wider margin before crossing nose so bots don't mutually suicide!
              if (u >= 20 && u < 68 && Math.abs(d) < 58 && !headOnDanger) {
                const ahead = Math.max(24, Math.min(54, u * 0.90 + 18));
                const cutSide = Math.sign(d) || 1;
                targetX = rival.x + rfx * ahead - rrx * cutSide * 30;
                targetZ = rival.z + rfz * ahead - rrz * cutSide * 30;
                wantSurge = u < 40 && bot.length > 125 && bot.surgeEnergy > 0.65 && crowdCount <= 1;
                wantCutDrift = Math.abs(d) < 36;
              } else {
                const side = Math.sign(d) || bot.flankSide;
                targetX = predX + rrx * side * 24 + rfx * 34;
                targetZ = predZ + rrz * side * 24 + rfz * 34;
                wantSurge = bot.length > 130 && bot.surgeEnergy > 0.65 && crowdCount === 0;
              }
            }
          }
        }

        // Gentle crowd repulsion when too many bots bunch up (keeps Royale spread organically!)
        if (crowdCount >= 2 && (!stormSt || Math.hypot(bot.x - stormSt.centerX, bot.z - stormSt.centerZ) < stormSt.radius - 75)) {
          let repX = 0;
          let repZ = 0;
          for (let oi = 0; oi < BOT_COUNT; oi++) {
            const other = bots[oi];
            if (!other.alive || other.id === bot.id) continue;
            const dxR = bot.x - other.x;
            const dzR = bot.z - other.z;
            const dR = Math.hypot(dxR, dzR);
            if (dR > 1 && dR < 95) {
              const w = (95 - dR) / 95;
              repX += (dxR / dR) * w;
              repZ += (dzR / dR) * w;
            }
          }
          if (Math.hypot(repX, repZ) > 0.25) {
            targetX = bot.x + repX * 85;
            targetZ = bot.z + repZ * 85;
            wantSurge = false;
            lockedOnGoal = true;
          }
        }

        // Pull back smoothly well before the sandstorm arena edge (in Royale, proactively hug next safe circle!)
        let mustEnterStorm = false;
        if (stormSt) {
          const dCur = Math.hypot(bot.x - stormSt.centerX, bot.z - stormSt.centerZ);
          const dNext = Math.hypot(bot.x - stormSt.nextCenterX, bot.z - stormSt.nextCenterZ);
          if (dCur > stormSt.radius - Math.min(95, stormSt.radius * 0.30)) {
            targetX = stormSt.nextCenterX + (Math.random() - 0.5) * Math.min(28, stormSt.nextRadius * 0.20);
            targetZ = stormSt.nextCenterZ + (Math.random() - 0.5) * Math.min(28, stormSt.nextRadius * 0.20);
            wantSurge = dCur > stormSt.radius - 10 && bot.surgeEnergy > 0.55 && bot.length > 78;
            lockedOnGoal = true;
            mustEnterStorm = true;
          } else if (dNext > stormSt.nextRadius - Math.min(52, stormSt.nextRadius * 0.28)) {
            targetX = stormSt.nextCenterX;
            targetZ = stormSt.nextCenterZ;
            wantSurge = false;
            lockedOnGoal = true;
          }
        } else if (Math.hypot(bot.x, bot.z) > ARENA_RADIUS - 105) {
          targetX = bot.x * 0.20;
          targetZ = bot.z * 0.20;
          wantSurge = false;
        }

        let desiredDiff = normalizeAngle(Math.atan2(targetX - bot.x, -(targetZ - bot.z)) - bot.heading);
        let boxedIn = false;
        let avoiding = false;

        // 9-ray look-ahead obstacle & rival-body avoidance — NEVER skipped!
        // Skill smoothly scales reaction distance & precision instead of blinding low-skill bots.
        const range = (68 + bot.radius * 7.2) * (0.90 + bot.skill * 0.22);
        const clampedDesired = Math.max(-0.55, Math.min(0.55, desiredDiff));
        const cDesired = rayClearance(bot, bot.heading + clampedDesired * 0.65, range, playerWorm, playerBody);
        const cStraight = rayClearance(bot, bot.heading, range * 0.80, playerWorm, playerBody) + range * 0.20;

        if (headOnDanger || Math.min(cDesired, cStraight) < range) {
          let bestScore = -1e9;
          let bestAngle = 0;
          let bestClear = 0;
          const curStormD = stormSt ? Math.hypot(bot.x - stormSt.centerX, bot.z - stormSt.centerZ) : 0;
          for (let k = 0; k < RAY_ANGLES.length; k++) {
            const a = RAY_ANGLES[k];
            if (headOnDanger && Math.abs(a) < 0.34) continue;
            const testAng = bot.heading + a;
            const clr = rayClearance(bot, testAng, range, playerWorm, playerBody);
            let stormPenalty = 0;
            if (stormSt && mustEnterStorm) {
              const pX = bot.x + Math.sin(testAng) * 55;
              const pZ = bot.z - Math.cos(testAng) * 55;
              if (Math.hypot(pX - stormSt.centerX, pZ - stormSt.centerZ) > curStormD - 6) {
                stormPenalty = 48;
              }
            }
            const score = clr - stormPenalty - Math.abs(a) * 3.8 - Math.abs(normalizeAngle(a - desiredDiff)) * 2.8;
            if (score > bestScore) {
              bestScore = score;
              bestAngle = a;
              bestClear = clr;
            }
          }
          boxedIn = bestClear < range * 0.42;
          desiredDiff = bestAngle * 1.65;
          avoiding = true;
          wantCutDrift = headOnDanger || bestClear < range * 0.62;
          if (!mustEnterStorm) wantSurge = false;
        }

        // Subtle organic S-curve ONLY when casually roaming (ZERO weave when eating crystals or cutting off a rival!)
        if (!avoiding && !lockedOnGoal) {
          const weave = Math.sin(time * (0.75 + (bi % 4) * 0.12) + bot.wanderPhase) * 0.14;
          desiredDiff = normalizeAngle(desiredDiff + weave);
        }

        const nextSteer = Math.max(-1, Math.min(1, desiredDiff * 2.15));
        bot.wantSteer += (nextSteer - bot.wantSteer) * (avoiding ? 0.92 : 0.66);
        bot.wantDrift = wantCutDrift || Math.abs(desiredDiff) > 0.58;
        bot.wantSurge = wantSurge && (bot.isSurging ? bot.surgeEnergy > 0.005 : bot.surgeEnergy > 0.50) && bot.length > (mustEnterStorm ? 78 : 112);
        // Emergency defensive Dive is available to ALL bots when boxed in (5.0s recharge matching player!),
        // while casual ambush/roam dives are rare so dive stays saved for real danger.
        const emergencyDive = boxedIn;
        const ambushDive = bot.diver && !avoiding && !isEarlyRoyale && rival && rival.d > 58 && rival.d < 125 && Math.random() < 0.010;
        const roamDive = bot.diver && !avoiding && !lockedOnGoal && !bot.isSurging && Math.random() < 0.004;
        bot.wantDive = !bot.isAirborne && bot.diveCooldown <= 0 && (emergencyDive || ambushDive || roamDive);
        bot._wasEmergencyDive = emergencyDive;
      }

      // Dive & explosive Breach execution for bots (matches player underground plunge + breach fountain!)
      bot.diveCooldown = Math.max(0, bot.diveCooldown - dt);
      if (bot.wantDive && bot.diveTimer <= 0) {
        bot.diveTimer = 1.60 + Math.random() * 0.70;
        bot.diveCooldown = bot._wasEmergencyDive ? 5.0 : (8.5 + Math.random() * 5.0);
        bot.wantDive = false;
        if (sandParticles && camera && Math.hypot(bot.x - camera.position.x, bot.z - camera.position.z) < 280) {
          sandParticles.spawnBurst(bot.x, getTerrainHeight(bot.x, bot.z), bot.z, 1.10, Math.max(1.0, bot.radius / 3.8), 20);
        }
      }
      const divingNow = bot.diveTimer > 0;
      if (divingNow) bot.diveTimer -= dt;
      bot.diveSink = Math.max(0, Math.min(1, bot.diveSink + (divingNow ? dt / 0.62 : -dt / 0.58)));
      const smoothSink = bot.diveSink * bot.diveSink * (3 - 2 * bot.diveSink);
      bot.diveDepth = smoothSink * (bot.radius + 9.5);

      // Surge energy (exact 1-to-1 with player: 3.0s duration, 5.0s recharge, >50% required to activate!)
      const botCanSurge = bot.isSurging ? bot.surgeEnergy > 0.005 : bot.surgeEnergy > 0.50;
      if (bot.wantSurge && bot.length > 72 && botCanSurge) {
        bot.isSurging = true;
        bot.surgeEnergy = Math.max(0, bot.surgeEnergy - dt / 3.0);
        bot.length = Math.max(68, bot.length - 7.0 * dt);
        bot.surgeDropAccum += dt;
        if (bot.surgeDropAccum >= 0.34) {
          bot.surgeDropAccum = 0;
          sampleTrail(bot.trail, bot.segmentCount * bot.segSpacing + 2.0, tmpPos);
          crystals.spawnDropped(tmpPos.x, tmpPos.z, 1.8);
        }
      } else {
        bot.isSurging = false;
        bot.surgeEnergy = Math.min(1, bot.surgeEnergy + dt / 5.0);
        bot.surgeDropAccum = 0;
      }

      // Unified 1-to-1 Ep physics for every bot: damped turn/speed inertia, critically-damped 2nd-order vertical spring,
      // dune-crest jumping, banking, and exact 1.000m-spaced 3D spine!
      const bnd = arena.evaluateBoundary(bot.x, bot.z, bot.heading);
      // Identical turn physics to the player (1.48 rad/s normal, 11.5 damp, 2.25x Drift carve!)
      const sizeTurnScale = 1.0 - 0.14 * Math.max(0, Math.min(1, (bot.radius - 4.0) / 4.0));
      const maxTurnRate = (1.48 - (bot.isSurging ? 0.18 : 0)) * (bot.wantDrift ? 2.25 : 1.0) * sizeTurnScale;
      const desiredTurn = bot.wantSteer * maxTurnRate;
      const turnDamp = bot.wantDrift ? 9.0 : 11.5;
      bot.turnRate += (desiredTurn - bot.turnRate) * (1 - Math.exp(-turnDamp * dt));
      if (bot.isAirborne) {
        bot.turnRate *= Math.pow(0.92, Math.min(1, dt * 20));
      }
      bot.heading = normalizeAngle(bot.heading + bot.turnRate * dt + (bnd.outside ? bnd.turnBias * dt : 0));
      const normTurn = Math.max(-1, Math.min(1, bot.turnRate / Math.max(0.5, maxTurnRate)));
      bot.bank += (normTurn - bot.bank) * (1 - Math.exp(-8.5 * dt));

      const targetSpeed = (bot.isSurging ? 52 : 30) + (divingNow ? 6.0 : 0) - (bot.wantDrift ? 3.5 : 0);
      bot.speed += (targetSpeed - bot.speed) * (1 - Math.exp(-2.6 * dt));

      const fx = Math.sin(bot.heading);
      const fz = -Math.cos(bot.heading);

      // Fast self-climb + lateral self-push for bots (skip scan when cruising straight with no lift!)
      let botTargetLift = 0;
      let botPushX = 0;
      let botPushZ = 0;
      if (!bot.isAirborne && bot.diveSink <= 0.04 && (Math.abs(bot.turnRate) > 0.35 || bot.lift > 0.05)) {
        const probeX = bot.x + fx * bot.radius;
        const probeZ = bot.z + fz * bot.radius;
        const minSelfDist = bot.radius * 5.2;
        const activeBodyLen = bot.segmentCount * bot.segSpacing;
        const maxCheckGap = bot.radius * 1.45;
        let minGap = maxCheckGap;
        let foundSelf = false;
        let bestCrossCos = 1.0;
        let maxPen = 0;
        let penNx = 0;
        let penNz = 0;

        for (let s = minSelfDist; s <= activeBodyLen; s += 4.0) {
          sampleTrail(bot.trail, s, tmpPos);
          const segGround = getTerrainHeight(tmpPos.x, tmpPos.z);
          if (tmpPos.y < segGround - 1.5) continue;
          const tSeg = s / Math.max(1, activeBodyLen);
          const tailScale = tSeg > 0.64 ? 1.0 - ((tSeg - 0.64) / 0.36) ** 2 * 0.76 : 1.0;
          const segR = bot.radius * tailScale;

          sampleTrail(bot.trail, Math.max(0, s - 2.0), tmpPrev);
          sampleTrail(bot.trail, s + 2.0, tmpNext);
          const tx = tmpPrev.x - tmpNext.x;
          const tz = tmpPrev.z - tmpNext.z;
          const tLen = Math.hypot(tx, tz) || 1;
          const cosCross = Math.abs((fx * tx + fz * tz) / tLen);

          if (s >= bot.radius * 6.5 && tmpPos.y <= segGround + bot.radius * 0.70) {
            const gap = Math.hypot(probeX - tmpPos.x, probeZ - tmpPos.z) - segR;
            if (gap < minGap) {
              bestCrossCos = cosCross;
              minGap = gap;
              foundSelf = true;
            }
          }

          const minSep = segR + bot.radius * 1.02;
          const dxH = bot.x - tmpPos.x;
          const dzH = bot.z - tmpPos.z;
          const distH = Math.hypot(dxH, dzH);
          const dyH = Math.abs(bot.surfaceY - tmpPos.y);
          if (distH < minSep && dyH < bot.radius * 1.25 && (cosCross >= 0.55 || bot.liftTime > 0.90)) {
            const pen = minSep - distH;
            if (pen > maxPen) {
              maxPen = pen;
              if (distH > 0.05) {
                penNx = dxH / distH;
                penNz = dzH / distH;
              } else {
                penNx = Math.cos(bot.heading);
                penNz = Math.sin(bot.heading);
              }
            }
          }
        }
        if (foundSelf && minGap < maxCheckGap) {
          const cT = Math.max(0, Math.min(1, (bestCrossCos - 0.56) / 0.28));
          const crossMask = 1.0 - cT * cT * (3 - 2 * cT);
          if (crossMask > 0.05) {
            const gFrac = Math.max(0, Math.min(1, minGap / maxCheckGap));
            const gSmooth = gFrac * gFrac * (3 - 2 * gFrac);
            const hT = Math.max(0, Math.min(1, (bot.liftTime - 0.95) / 0.50));
            const holdFade = 1.0 - hT * hT * (3 - 2 * hT);
            botTargetLift = 1.75 * bot.radius * (1.0 - gSmooth) * crossMask * holdFade;
          }
        }
        if (maxPen > 0.01 && botTargetLift < bot.radius * 0.55) {
          const rX = Math.cos(bot.heading);
          const rZ = Math.sin(bot.heading);
          const latSign = (penNx * rX + penNz * rZ) >= 0 ? 1 : -1;
          const stepPush = Math.min(maxPen * 0.35, bot.speed * 0.25 * dt);
          botPushX = rX * latSign * stepPush;
          botPushZ = rZ * latSign * stepPush;
        }
      }
      if (botTargetLift > 0.4) {
        bot.liftTime += dt;
      } else if (bot.lift < 0.35) {
        bot.liftTime = Math.max(0, bot.liftTime - dt * 2.5);
      }
      const bLiftRate = botTargetLift > bot.lift ? 9.0 : 4.5;
      bot.lift += (botTargetLift - bot.lift) * (1 - Math.exp(-bLiftRate * dt));

      // Smooth, critically-damped ground-hugging vertical spring (s = 8.5, ZERO hard crest clamps or mini-hop jerks!)
      const totalMove = bot.speed * dt;
      const subSteps = Math.max(1, Math.min(12, Math.ceil(totalMove / 0.35)));
      const subDt = dt / subSteps;
      const pushSubX = botPushX / subSteps;
      const pushSubZ = botPushZ / subSteps;
      const stepX = (fx * totalMove) / subSteps + pushSubX;
      const stepZ = (fz * totalMove) / subSteps + pushSubZ;
      const stepDist = Math.hypot(stepX, stepZ);
      const springK = 8.5;
      const lookAhead = (bot.speed * 0.38) / springK;
      const tr = bot.trail;

      for (let st = 0; st < subSteps; st++) {
        bot.x += stepX;
        bot.z += stepZ;
        tr.acc += stepDist;
        const prevY = bot.surfaceY;
        const curRide = sampleBotRideHeight(bot.x + fx * lookAhead, bot.z + fz * lookAhead, bot.heading, bot.radius);

        if (bot.isAirborne) {
          bot.vy -= 38.0 * subDt;
          bot.surfaceY += bot.vy * subDt;
          if (bot.vy <= 0 && bot.surfaceY <= curRide) {
            const impactPow = Math.min(1.2, Math.abs(bot.vy) / 12.0);
            bot.surfaceY = curRide;
            bot.isAirborne = false;
            bot.vy = Math.max(bot.vy, -5.0);
            const camDistL = camera ? Math.hypot(bot.x - camera.position.x, bot.z - camera.position.z) : 9999;
            if (sandParticles && camDistL < 280) {
              sandParticles.spawnBurst(bot.x, getTerrainHeight(bot.x, bot.z), bot.z, 0.90 + impactPow * 0.35, Math.max(1.0, bot.radius / 3.8), 20);
            }
            if (onBotLand && camDistL < 155) {
              onBotLand(bot, impactPow, 1.0 - camDistL / 155);
            }
          }
        } else {
          const targetY = curRide + Math.min(bot.lift, bot.radius * 1.15) - bot.diveDepth;
          bot.vy += ((targetY - bot.surfaceY) * springK * springK - 2.0 * springK * bot.vy) * subDt;
          bot.surfaceY += bot.vy * subDt;
        }

        if (tr.acc >= 1.0) {
          const rem = tr.acc - 1.0;
          const frac = stepDist > 1e-6 ? rem / stepDist : 0;
          tr.acc = rem;
          pushBotExactPoint(
            tr,
            bot.x - stepX * frac,
            bot.surfaceY + (prevY - bot.surfaceY) * frac,
            bot.z - stepZ * frac
          );
        }
      }
      tr.curX = bot.x;
      tr.curY = bot.surfaceY;
      tr.curZ = bot.z;

      // Dramatic sand breach when a bot resurfaces from an underground Dive (graceful arc + towering sand geyser!)
      const bHeightRel = bot.surfaceY - sampleBotRideHeight(bot.x, bot.z, bot.heading, bot.radius);
      if (bHeightRel < -2.6) {
        if (!bot.belowSand && sandParticles && camera && Math.hypot(bot.x - camera.position.x, bot.z - camera.position.z) < 340) {
          sandParticles.spawnBurst(bot.x, getTerrainHeight(bot.x, bot.z), bot.z, 1.35, Math.max(1.0, bot.radius / 3.6), 28);
        }
        bot.belowSand = true;
      } else if (bot.belowSand && bHeightRel > -1.2) {
        bot.belowSand = false;
        bot.isAirborne = true;
        bot.vy = Math.max(bot.vy, 14.5);
        const camDistB = camera ? Math.hypot(bot.x - camera.position.x, bot.z - camera.position.z) : 9999;
        if (sandParticles && camDistB < 380) {
          sandParticles.spawnBurst(bot.x, getTerrainHeight(bot.x, bot.z), bot.z, 2.15, Math.max(1.15, bot.radius / 4.2), 48);
        }
        if (onBotBreach && camDistB < 165) {
          const proximity = 1.0 - camDistB / 165;
          const massBoost = Math.min(1.5, bot.radius / 5.8);
          onBotBreach(bot, proximity * massBoost, proximity);
        }
      }

      if (royaleMode && bnd.outside) {
        bot.length -= 12.0 * dt;
        if (bot.length <= 42) {
          killBot(bot);
          headInstanced.setMatrixAt(bi, ZERO_MAT);
          continue;
        }
      }
      if (bnd.fatal) {
        killBot(bot);
        headInstanced.setMatrixAt(bi, ZERO_MAT);
        continue;
      }

      // Collect crystals: Classic lets apex bots grow into real 500-960m Leviathans; Royale keeps matches crisp (580m cap)
      const picked = crystals.collectNear(bot.x, bot.z, bot.radius + 9.2);
      if (picked.gained > 0) {
        const lenCap = royaleMode ? MAX_BOT_LENGTH_ROYALE : MAX_BOT_LENGTH_CLASSIC;
        bot.length = Math.min(lenCap, bot.length + picked.gained * 0.96);
      }
      // Smoothly interpolate visual displayLength so eating crystals NEVER snaps the tail in 1 frame!
      bot.displayLength += (bot.length - bot.displayLength) * (1 - Math.exp(-5.0 * dt));
      syncBotScale(bot);

      // Seat head smoothly with body spine (zero artificial bobbing mismatch with segment 0!)
      bot.y = bot.surfaceY + bot.wormScale * 0.16;
    }

    // ---- Step 2: Distance-prioritized rendering so closest giant bots (and dying bots!) get full colossal length ----
    const renderOrder = [];
    for (let bi = 0; bi < BOT_COUNT; bi++) {
      const bot = bots[bi];
      if (!bot.alive && !bot.dying) continue;
      const camDist = camera ? Math.hypot(bot.x - camera.position.x, bot.z - camera.position.z) : 0;
      renderOrder.push({ bot, bi, camDist });
    }
    renderOrder.sort((a, b) => a.camDist - b.camDist);

    let segCursor = 0;
    let shadowCursor = 0;
    let shadowBotsUsed = 0;
    let riderCursor = 0;
    botDustAccum += dt;
    const emitBotDust = botDustAccum >= 0.04;
    if (emitBotDust) botDustAccum = 0;

    for (let rIdx = 0; rIdx < renderOrder.length; rIdx++) {
      const { bot, bi, camDist } = renderOrder[rIdx];
      if (camDist > 1200) {
        headInstanced.setMatrixAt(bi, ZERO_MAT);
        continue;
      }

      // Strict frustum culling for distant bots (keeps nearby bots always visible, culls off-screen far bots!)
      const bodyLen = bot.segmentCount * bot.segSpacing;
      sampleTrail(bot.trail, bodyLen * 0.45, tmpPos);
      cullSphere.center.copy(tmpPos);
      cullSphere.radius = Math.max(135, bodyLen * 0.68 + 60);
      const inView = !useFrustum || frustum.intersectsSphere(cullSphere);
      if (!inView && camDist > 180) {
        headInstanced.setMatrixAt(bi, ZERO_MAT);
        continue;
      }

      // Legacy chopped GLB bot meshes stay hidden — skip dead headInstanced/getTerrainNormal CPU math completely!
      headInstanced.visible = false;
      segInstanced.visible = false;
      botCoreInstanced.visible = false;
      botShadowInstanced.visible = false;

      // Render hooded rider standing at exact procedural saddle s = 2.31 * R on nearby alive non-diving bots!
      if (bot.alive && camDist < 310 && bot.diveDepth < 2.2 && riderCursor < 10) {
        const rDist = wormRiderS(bot.radius);
        sampleTrail(bot.trail, rDist, tmpPos);
        const rFootY = tmpPos.y + bot.radius * 0.24 + wormSurfaceR(bot.radius, rDist) - 0.05;
        tmpQuat.setFromAxisAngle(upVec, -bot.heading);
        botRollQuat.setFromAxisAngle(zAxis, -bot.bank * (0.28 + (bot.wantDrift ? 0.28 : 0)));
        tmpQuat.multiply(botRollQuat);
        tmpPos.y = rFootY;
        tmpScale.setScalar(3.25);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        riderInstanced.setMatrixAt(riderCursor++, tmpMat);
      }

      // Advance progressive death crystal burst wave for dying bots!
      // Emit live desert sand spray & pierce burrows for all visible bots (use horizontal XZ distance so Overhead works cleanly!)
      const botHorizDist = camera ? Math.hypot(bot.x - camera.position.x, bot.z - camera.position.z) : camDist;
      if (bot.alive && sandParticles && camera && botHorizDist < 330) {
        sandParticles.emitWorm(1 + bi, dt, time, camera.position, {
          x: bot.x,
          z: bot.z,
          heading: bot.heading,
          speed: bot.speed,
          radius: bot.radius,
          isPlayer: false,
          surgeFactor: bot.isSurging ? 1.0 : 0.0,
          driftFactor: bot.wantDrift ? 0.85 : 0.0,
          bank: bot.bank,
          isAirborne: bot.isAirborne,
          diveDepth: bot.diveDepth,
          lift: bot.lift || 0,
          sampleTrail: (d, out) => sampleTrail(bot.trail, d, out),
          activeBodyLen: bot.segmentCount * bot.segSpacing,
          onPierce: bot._onPierceCb,
        });
      }
      if (bot.dying) {
        const segN = Math.max(1, bot.segmentCount);
        const denomSeg = Math.max(1, segN - 1);
        for (let i = bot.deathWaveIdx; i < segN; i++) {
          const segD = Math.max(0, Math.min(1, (bot.deathTime - (i / denomSeg) * 1.28) / 0.52));
          if (segD >= 0.38) {
            bot.deathWaveIdx = i + 1;
            if (i % 2 === 0) {
              sampleTrail(bot.trail, (i + 0.45) * bot.segSpacing, tmpPos);
              if (sandParticles && camDist < 320) {
                sandParticles.spawnBurst(tmpPos.x, getTerrainHeight(tmpPos.x, tmpPos.z), tmpPos.z, 0.95, Math.max(0.85, bot.radius / 3.8), 10);
              }
              crystals.spawnDropped(tmpPos.x, tmpPos.z, bot.deathCrystalVal);
            }
          } else {
            break;
          }
        }
      }
      continue;

      // Rock-steady segment count within 680 slots (15 * 44 = 660 <= 680) — ZERO distance-threshold snapping or slot stealing!
      const remainingSlots = Math.max(0, TOTAL_SEG_SLOTS - segCursor);
      const targetCap = camDist < 650 ? 44 : 24;
      const renderSegMax = Math.min(bot.segmentCount, targetCap, remainingSlots);
      const strideRatio = bot.segmentCount / Math.max(1, renderSegMax);
      const effSpacing = bot.segSpacing * Math.min(3.4, strideRatio);

      // Cast real soft directional sun shadows onto dunes for the closest 3 bots within the directional shadow frustum!
      const castBotShadow = bot.alive && camDist < 165 && shadowBotsUsed < 3 && shadowCursor < MAX_SHADOW_SEGS;
      if (castBotShadow) shadowBotsUsed++;

      // Pure C1-continuous spline height (ZERO hard Math.min kinks on hill crests!) + far GeoClipmap clearance
      const evalBotSpineY = (pt, tNorm, tailTVal, tailScaleVal) => {
        const sinkExtra = tailTVal * tailTVal * bot.radius * 0.22;
        return pt.y + farClearance + bot.wormScale * tailScaleVal * 0.14 - sinkExtra;
      };

      // Cumulative arc-length spacing scaled by each ring's taper so crisp sawtooth rings stay 100% interlocked!
      let curDist = effSpacing * 0.56 + bot.wormScale * 0.02;
      const denomSeg = Math.max(1, renderSegMax - 1);

      for (let i = 0; i < renderSegMax && segCursor < TOTAL_SEG_SLOTS; i++) {
        const t = i / denomSeg;
        const tailT = t > 0.56 ? (t - 0.56) / 0.44 : 0;
        const tailScale = 1.0 - tailT * tailT * 0.82;
        const stepNow = effSpacing * (0.24 + 0.76 * tailScale);
        if (i > 0) curDist += stepNow;

        const tanSpan = Math.max(1.2, stepNow * 0.95);
        sampleTrail(bot.trail, curDist, tmpPos);
        sampleTrail(bot.trail, Math.max(0, curDist - tanSpan), tmpPrev);
        sampleTrail(bot.trail, curDist + tanSpan, tmpNext);

        const tPrev = Math.max(0, (i - 1) / denomSeg);
        const tNext = Math.min(1, (i + 1) / denomSeg);
        const tailTPrev = tPrev > 0.56 ? (tPrev - 0.56) / 0.44 : 0;
        const tailTNext = tNext > 0.56 ? (tNext - 0.56) / 0.44 : 0;
        const tailScalePrev = 1.0 - tailTPrev * tailTPrev * 0.82;
        const tailScaleNext = 1.0 - tailTNext * tailTNext * 0.82;

        const waveAmp = (0.12 + (bot.isSurging ? 0.08 : 0)) * (1.0 - tailT * 0.65);
        // Phase-locked to physical arc-length curDist AND applied consistently to cur/prev/next so tangents never wobble!
        const wave = Math.sin(time * 3.0 - curDist * 0.12 + bi * 1.3) * waveAmp;
        const wavePrev = Math.sin(time * 3.0 - Math.max(0, curDist - tanSpan) * 0.12 + bi * 1.3) * waveAmp;
        const waveNext = Math.sin(time * 3.0 - (curDist + tanSpan) * 0.12 + bi * 1.3) * waveAmp;
        const yCur = evalBotSpineY(tmpPos, t, tailT, tailScale) + wave;
        const yPrev = evalBotSpineY(tmpPrev, tPrev, tailTPrev, tailScalePrev) + wavePrev;
        const yNext = evalBotSpineY(tmpNext, tNext, tailTNext, tailScaleNext) + waveNext;

        tmpFwd.set(tmpPrev.x - tmpNext.x, yPrev - yNext, tmpPrev.z - tmpNext.z);
        if (tmpFwd.lengthSq() < 1e-6) tmpFwd.set(0, 0, -1);
        else tmpFwd.normalize();

        getTerrainNormal(tmpPos.x, tmpPos.z, tmpNormal);
        tmpUp.copy(tmpNormal).lerp(upVec, 0.58).normalize();
        tmpSide.crossVectors(tmpFwd, tmpUp).normalize();
        tmpUp.crossVectors(tmpSide, tmpFwd).normalize();

        // Organic lateral serpentine slither phase-locked to physical arc-length curDist!
        const slitherEnv = Math.min(1, curDist / 14.0) * (1.0 - t * 0.55);
        const latSway = Math.sin(time * 3.1 - curDist * 0.12 + bi * 1.7) * (0.38 + (bot.isSurging ? 0.20 : 0)) * slitherEnv;
        tmpPos.x += tmpSide.x * latSway;
        tmpPos.z += tmpSide.z * latSway;

        tmpNegFwd.copy(tmpFwd).negate();
      tmpLookMat.makeBasis(tmpSide, tmpUp, tmpNegFwd);
        tmpQuat.setFromRotationMatrix(tmpLookMat);
        botRollQuat.setFromAxisAngle(zAxis, bot.bank * (0.24 + (bot.wantDrift ? 0.18 : 0)) * Math.exp(-i * 0.06));
        tmpQuat.multiply(botRollQuat);
        tmpPos.y = yCur;
        const pulse = 1.0 + Math.sin(time * 5.0 - i * 0.50 + bi) * (0.032 + (bot.isSurging ? 0.022 : 0));
        const bs = bot.wormScale * tailScale;
        // Generous 1.24x Z overlap keeps sawtooth armor rings 100% solid with ZERO gaps even on tight 90° bends!
        const zStretch = Math.min(3.4, strideRatio) * 1.24;
        tmpScale.set(bs * 1.12 * pulse, bs * 1.06 * pulse, bs * zStretch);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);

        const segDissolve = bot.dying
          ? Math.max(0, Math.min(1, (bot.deathTime - (i / denomSeg) * 1.28) / 0.52))
          : 0.0;

        // Progressive head-to-tail dust puffs & golden crystals erupting out of the crumbling bot spine!
        if (bot.dying && i >= bot.deathWaveIdx && segDissolve >= 0.38) {
          bot.deathWaveIdx = i + 1;
          if (i % 2 === 0) {
            if (sandParticles && camDist < 320) {
              sandParticles.spawnBurst(tmpPos.x, getTerrainHeight(tmpPos.x, tmpPos.z), tmpPos.z, 0.95, Math.max(0.85, bot.radius / 3.8), 10);
            }
            crystals.spawnDropped(tmpPos.x, tmpPos.z, bot.deathCrystalVal);
          }
        }

        if (segDissolve < 0.99) {
          segInstanced.setMatrixAt(segCursor, tmpMat);
          segInstanced.setColorAt(segCursor, bot.tint);
          botSegDissolveArr[segCursor] = segDissolve;
          // Hide inner core on the tapered tail tip OR once segment starts cracking with molten gold!
          if (i < renderSegMax - 4 && tailScale >= 0.55 && segDissolve < 0.16) {
            tmpScale.set(bs * 0.64 * pulse, bs * 0.60 * pulse, bs * 0.90 * zStretch);
            tmpMat.compose(tmpPos, tmpQuat, tmpScale);
            botCoreInstanced.setMatrixAt(segCursor, tmpMat);
          } else {
            botCoreInstanced.setMatrixAt(segCursor, ZERO_MAT);
          }
          if (castBotShadow && shadowCursor < MAX_SHADOW_SEGS && segDissolve < 0.35) {
            tmpScale.set(bs * 1.02, bs * 0.96, bs * zStretch * 0.92);
            tmpMat.compose(tmpPos, tmpQuat, tmpScale);
            botShadowInstanced.setMatrixAt(shadowCursor++, tmpMat);
          }
          segCursor++;
        }
      }

      if (bot.alive && sandParticles && camera && camDist < 340) {
        sandParticles.emitWorm(1 + bi, dt, time, camera.position, {
          x: bot.x,
          z: bot.z,
          heading: bot.heading,
          speed: bot.speed,
          radius: bot.radius,
          isPlayer: false,
          surgeFactor: bot.isSurging ? 1.0 : 0.0,
          driftFactor: bot.wantDrift ? 0.85 : 0.0,
          bank: bot.bank,
          isAirborne: bot.isAirborne,
          diveDepth: bot.diveDepth,
          lift: bot.lift || 0,
          sampleTrail: (d, out) => sampleTrail(bot.trail, d, out),
          activeBodyLen: bot.segmentCount * bot.segSpacing,
          onPierce: bot._onPierceCb,
        });
      } else if (!sandParticles && camDist < 260 && emitBotDust && !bot.isAirborne && bot.diveDepth <= 1.2) {
        const fx = Math.sin(bot.heading);
        const fz = -Math.cos(bot.heading);
        const scaleMul = Math.max(0.95, bot.radius / 3.6);
        const sd = 2.5 + Math.pow(Math.random(), 1.5) * 26.0;
        sampleTrail(bot.trail, sd, tmpPos);
        const sideSign = Math.random() < 0.5 ? -1 : 1;
        const lat = sideSign * (bot.radius * 1.05 + Math.random() * 2.2 * scaleMul);
        const bx = tmpPos.x + Math.cos(bot.heading) * lat;
        const bz = tmpPos.z + Math.sin(bot.heading) * lat;
        const puffSz = (3.8 + Math.random() * 3.4) * scaleMul;
        const by = getTerrainHeight(bx, bz) + puffSz * 0.22 + Math.random() * 0.4;
        botDustSys.spawn(
          bx, by, bz,
          -fx * 3.6 + Math.cos(bot.heading) * sideSign * 3.0 + 1.4,
          0.95 + Math.random() * 1.15,
          -fz * 3.6 + Math.sin(bot.heading) * sideSign * 3.0 + 0.8,
          puffSz,
          1.35 + Math.random() * 0.70
        );
      }
    }

    // Only update visible rider instances (skip uploading 6 hidden legacy GLB buffers every frame!)
    riderInstanced.count = riderCursor;
    riderInstanced.instanceMatrix.needsUpdate = true;
    if (!sandParticles) botDustSys.step(dt, time);
  }

  function getHeadScreenLabels(camera, width, height) {
    const labels = [];
    const maxDist = camera.position.y > 90 ? 680 : 310;
    const fadeStart = camera.position.y > 90 ? 280 : 90;
    const fadeSpan = camera.position.y > 90 ? 400 : 220;
    for (const bot of bots) {
      if (!bot.alive || bot.diveDepth > 3.0) continue;
      const dist = Math.hypot(bot.x - camera.position.x, bot.z - camera.position.z);
      if (dist > maxDist) continue;
      screenVec.set(bot.x, bot.y + bot.radius * 1.75 + 2.0, bot.z);
      screenVec.project(camera);
      if (screenVec.z < -1 || screenVec.z > 1) continue;
      const sx = (screenVec.x * 0.5 + 0.5) * width;
      const sy = (-screenVec.y * 0.5 + 0.5) * height;
      if (sx < -40 || sx > width + 40 || sy < -20 || sy > height + 20) continue;
      labels.push({
        id: bot.id,
        name: bot.name,
        length: Math.round(bot.length),
        x: sx,
        y: sy,
        alpha: Math.max(0.28, Math.min(1.0, 1.0 - (dist - fadeStart) / fadeSpan)),
      });
    }
    return labels;
  }

  function resetAll(playerPos) {
    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      const def = BOT_DEFS[i];
      const sp = findSpawnPos(bot.id, playerPos?.x ?? 0, playerPos?.z ?? 0);
      bot.x = sp.x;
      bot.z = sp.z;
      bot.heading = Math.random() * Math.PI * 2;
      bot.length = def.startLen;
      bot.displayLength = def.startLen;
      syncBotScale(bot);
      bot.alive = true;
      bot.dying = false;
      bot.deathTime = 0;
      bot.deathWaveIdx = 0;
      bot.respawnTimer = 0;
      bot.isSurging = false;
      bot.surgeEnergy = 1.0;
      bot.surgeDropAccum = 0;
      bot.diveSink = 0;
      bot.diveDepth = 0;
      bot.diveTimer = 0;
      bot.diveCooldown = 2 + Math.random() * 4;
      seedBotTrail(bot);
    }
  }

  function appendCarvePoints(outArr, focusPos, maxPoints = 20) {
    if (!focusPos) return;
    const near = [];
    for (let i = 0; i < bots.length; i++) {
      const b = bots[i];
      if (!b.alive) continue;
      const d2 = (b.x - focusPos.x) ** 2 + (b.z - focusPos.z) ** 2;
      if (d2 < 260 * 260) near.push({ b, d2 });
    }
    near.sort((a, b) => a.d2 - b.d2);
    const perBot = Math.floor(maxPoints / 2);
    const p = new THREE.Vector3();
    for (let k = 0; k < Math.min(2, near.length); k++) {
      const bot = near[k].b;
      for (let j = 0; j < perBot; j++) {
        const s = 3.5 + j * 6.2;
        sampleTrail(bot.trail, s, p);
        const tailFade = j > 5 ? Math.max(0, 1.0 - (j - 5) / (perBot - 5)) : 1.0;
        const depth = 2.05 * tailFade;
        if (depth > 0.1) outArr.push({ x: p.x, z: p.z, r: bot.radius * 1.18, depth });
      }
    }
  }

  function getDiveWaveNodes(focusPos, maxWorms = 2) {
    const out = [];
    if (!focusPos) return out;
    const diving = [];
    for (let i = 0; i < bots.length; i++) {
      const b = bots[i];
      if (!b.alive) continue;
      const d = b.diveDepth || 0;
      if (d <= 0.65) continue;
      const d2 = (b.x - focusPos.x) ** 2 + (b.z - focusPos.z) ** 2;
      if (d2 < 420 * 420) diving.push({ b, d2 });
    }
    diving.sort((a, b) => a.d2 - b.d2);
    const p = new THREE.Vector3();
    for (let k = 0; k < Math.min(maxWorms, diving.length); k++) {
      const bot = diving[k].b;
      const t = Math.max(0, Math.min(1, ((bot.diveDepth || 0) - 0.45) / 2.6));
      const strength = t * t * (3 - 2 * t);
      const step = bot.radius * 1.75;
      for (let j = 0; j < 4; j++) {
        sampleTrail(bot.trail, j * step, p);
        out.push({
          x: p.x,
          z: p.z,
          r: bot.radius * (2.65 - j * 0.14),
          s: strength * (1.08 - j * 0.15),
        });
      }
    }
    return out;
  }

  const BOT_SEAM_TINTS = [
    [0.52, 0.36, 0.16],
    [0.24, 0.44, 0.42],
    [0.62, 0.18, 0.08],
    [0.44, 0.42, 0.18],
    [0.52, 0.24, 0.38],
    [0.32, 0.36, 0.52],
    [0.62, 0.46, 0.14],
    [0.58, 0.22, 0.18],
    [0.34, 0.48, 0.32],
  ];

  function pushToWormRenderer(wormRenderer, cameraPos) {
    for (let bi = 0; bi < bots.length; bi++) {
      const bot = bots[bi];
      if (!bot.alive && !bot.dying) continue;
      const bodyLen = Math.max(44, (bot.displayLength || bot.length) * 0.78);
      const dissolve = bot.dying ? Math.min(1.0, bot.deathTime / 1.75) : 0.0;
      const camDist = cameraPos ? Math.hypot(bot.x - cameraPos.x, bot.z - cameraPos.z) : 0;
      const farLift = Math.min(1.2, Math.max(0, (camDist - 140) * 0.0028));
      bot._yOff = bot.radius * 0.24 + farLift;
      const seam = BOT_SEAM_TINTS[bi % BOT_SEAM_TINTS.length];
      wormRenderer.pushWorm({
        sampleFn: bot._sampleFn,
        radius: bot.radius,
        bodyLen,
        dissolve,
        seamTint: seam,
        skinTone: bot._skinTone,
        surgeGlow: bot.isSurging ? 0.85 : 0.0,
        isHero: false,
      });
    }
  }

  /**
   * Ultra-fast (<1ms) rebalance on PLAY / PLAY AGAIN:
   * - Trims runaway giants from prior runs back to fair starter lengths (<= 270m, never 750m walls at run start!)
   * - Relocates any bot whose head OR body segments sit within 145m of the player's safe spawn point
   */
  function rebalanceForNewRun(spawnX = 0, spawnZ = 0, safeRadius = 145, isRoyale = false) {
    const safeR2 = safeRadius * safeRadius;
    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      const def = BOT_DEFS[i];
      if (isRoyale) {
        // Storm Royale: ALL 15 bots start alive at equal 100m length inside the full safe ring!
        let sp = findSpawnPos(bot.id, spawnX, spawnZ);
        for (let attempt = 0; attempt < 24; attempt++) {
          const ang = (i / bots.length) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
          const dist = 160 + Math.random() * (ARENA_RADIUS * 0.50);
          const cx = Math.cos(ang) * dist;
          const cz = Math.sin(ang) * dist;
          if (Math.hypot(cx - spawnX, cz - spawnZ) < safeRadius + 40) continue;
          let rockHit = false;
          for (const r of rockObstacles) {
            if (Math.hypot(cx - r.x, cz - r.z) < r.radius + 40) { rockHit = true; break; }
          }
          if (!rockHit) { sp = { x: cx, z: cz }; break; }
        }
        bot.x = sp.x;
        bot.z = sp.z;
        bot.heading = Math.atan2(-sp.x, sp.z) + (Math.random() - 0.5) * 1.4;
        bot.length = 100;
        bot.displayLength = 100;
        syncBotScale(bot);
        bot.alive = true;
        bot.dying = false;
        bot.deathTime = 0;
        bot.deathWaveIdx = 0;
        bot.respawnTimer = 0;
        bot.spawnShield = 2.5;
        bot.feastTimer = 0;
        bot.isSurging = false;
        bot.surgeEnergy = 1.0;
        bot.surgeDropAccum = 0;
        bot.diveSink = 0;
        bot.diveDepth = 0;
        bot.diveTimer = 0;
        bot.diveCooldown = 3 + Math.random() * 5;
        seedBotTrail(bot);
        bot.bodySamples.length = 0;
        continue;
      }
      let needsRelocate = !bot.alive || bot.dying;

      if (!needsRelocate) {
        const hd2 = (bot.x - spawnX) * (bot.x - spawnX) + (bot.z - spawnZ) * (bot.z - spawnZ);
        if (hd2 < safeR2) {
          needsRelocate = true;
        } else if (bot.bodySamples && bot.bodySamples.length > 0) {
          for (let k = 0; k < bot.bodySamples.length; k++) {
            const s = bot.bodySamples[k];
            const dx = s.x - spawnX;
            const dz = s.z - spawnZ;
            if (dx * dx + dz * dz < safeR2) {
              needsRelocate = true;
              break;
            }
          }
        }
      }

      // Cap any bot that snowballed in the previous run / menu preview so new runs start fair!
      const maxStartLen = def.startLen + 38;
      if (bot.length > maxStartLen) {
        bot.length = def.startLen + Math.random() * 32;
        bot.displayLength = bot.length;
        syncBotScale(bot);
      }

      if (needsRelocate) {
        // Pick a clear spot well away from the player's spawn (>= 195m)
        let sp = findSpawnPos(bot.id, spawnX, spawnZ);
        for (let attempt = 0; attempt < 20; attempt++) {
          const ang = Math.random() * Math.PI * 2;
          const dist = 205 + Math.random() * (ARENA_RADIUS - 295);
          const cx = spawnX + Math.cos(ang) * dist;
          const cz = spawnZ + Math.sin(ang) * dist;
          if (Math.hypot(cx, cz) > ARENA_RADIUS - 95) continue;
          let rockHit = false;
          for (const r of rockObstacles) {
            if (Math.hypot(cx - r.x, cz - r.z) < r.radius + 40) {
              rockHit = true;
              break;
            }
          }
          if (!rockHit) {
            sp = { x: cx, z: cz };
            break;
          }
        }
        bot.x = sp.x;
        bot.z = sp.z;
        bot.heading = Math.random() * Math.PI * 2;
        bot.length = Math.min(maxStartLen, Math.max(def.startLen * 0.9, bot.length));
        bot.displayLength = bot.length;
        syncBotScale(bot);
        bot.alive = true;
        bot.dying = false;
        bot.deathTime = 0;
        bot.deathWaveIdx = 0;
        bot.respawnTimer = 0;
        bot.spawnShield = 2.5;
        bot.feastTimer = 0;
        bot.isSurging = false;
        bot.surgeEnergy = 1.0;
        bot.diveSink = 0;
        bot.diveDepth = 0;
        bot.diveTimer = 0;
        bot.diveCooldown = 3 + Math.random() * 5;
        seedBotTrail(bot);
        bot.bodySamples.length = 0;
      }
    }
  }

  return {
    bots,
    update,
    killBot,
    resetAll,
    rebalanceForNewRun,
    setRoyaleMode,
    getAliveCount,
    getHeadScreenLabels,
    appendCarvePoints,
    getDiveWaveNodes,
    pushToWormRenderer,
    getVisibleSegmentCount: () => bots.filter((b) => b.alive || b.dying).length,
  };
}
