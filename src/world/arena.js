import * as THREE from 'three';

/**
 * Circular Arena Boundary & Swirling Sandstorm Wall.
 * - ARENA_RADIUS = 540 m
 * - Warning zone: r > 485 m (HUD warning + amber edge vignette pulse)
 * - Outer zone: r > 540 m (drivable sandstorm, gentle wind push, 7.5s survival timer)
 * - Fatal zone: r > 740 m (extreme deep-storm limit)
 */
export const ARENA_RADIUS = 540;
export const ARENA_WARN_RADIUS = 485;
export const ARENA_FATAL_RADIUS = 740;
export const STORM_SURVIVAL_SECONDS = 7.5;

export function createArenaBoundary(scene) {
  const height = 195;
  const segs = 128;
  const geo = new THREE.CylinderGeometry(ARENA_RADIUS + 10, ARENA_RADIUS + 10, height, segs, 1, true);
  // Sit base deeply below lowest dune valleys so storm curtain rises unbroken from the desert floor!
  geo.translate(0, height * 0.5 - 32, 0);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uStormColor: { value: new THREE.Color(0x6b4d30) },
      uHighlightColor: { value: new THREE.Color(0xc4a070) },
      uFogColor: { value: new THREE.Color(0xcfa878) },
      uFogNear: { value: 420.0 },
      uFogFar: { value: 1700.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uStormColor;
      uniform vec3 uHighlightColor;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      varying vec2 vUv;
      varying float vFogDepth;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p *= 2.05;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        float h = vUv.y;
        // Seamless horizontal tiling around the full ring
        float ang = vUv.x * 6.2831853;
        vec2 p1 = vec2(cos(ang) * 9.0 + uTime * 0.42, sin(ang) * 9.0 + h * 3.8);
        vec2 p2 = vec2(cos(ang) * 18.0 - uTime * 0.65, sin(ang) * 18.0 + h * 6.2 - uTime * 0.14);
        float swirl = fbm(p1) * 0.65 + fbm(p2) * 0.35;

        // Dense churning sandstorm wall near desert floor, billowing tall copper-gold storm crests aloft!
        float vertMask = smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.42, 0.98, h));
        float streaks = smoothstep(0.22, 0.82, swirl);

        vec3 col = mix(uStormColor, uHighlightColor, streaks * 0.68 + h * 0.32);
        float baseBand = (1.0 - smoothstep(0.05, 0.36, h)) * 0.48;
        float alpha = (vertMask * (0.34 + streaks * 0.34) + baseBand * 0.72);

        // Keep unmistakable as an approaching boundary storm wall while never washing the arena orange
        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth) * 0.42;
        col = mix(col, uFogColor, fogFactor);

        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.68));
      }
    `,
  });

  // Dynamic storm state (Classic stays locked at 540m around 0,0; Royale shrinks in 4 stages over ~160s)
  let gameMode = 'classic';
  let matchTime = 0;
  let curRadius = ARENA_RADIUS;
  let curCx = 0;
  let curCz = 0;
  let nextRadius = ARENA_RADIUS;
  let nextCx = 0;
  let nextCz = 0;
  let stage = 1;
  let closing = false;
  let timerSec = 0;
  let stageLabel = '';

  // Nested shrinking storm centers (max offset <= 18% of ARENA_RADIUS = 97.2m)
  let finalX = 0;
  let finalZ = 0;
  const stageCenters = [
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
  ];
  const R1 = ARENA_RADIUS;                  // 540m (100%)
  const R2 = Math.round(ARENA_RADIUS * 0.65); // 351m (65%)
  const R3 = Math.round(ARENA_RADIUS * 0.35); // 189m (35%)
  const R4 = Math.round(ARENA_RADIUS * 0.14); // 76m  (14%)

  function resetStorm() {
    matchTime = 0;
    curRadius = ARENA_RADIUS;
    curCx = 0;
    curCz = 0;
    stage = 1;
    closing = false;
    timerSec = 30;
    stageLabel = 'STORM IN 30s';

    const ang = Math.random() * Math.PI * 2;
    const off = (0.06 + Math.random() * 0.12) * ARENA_RADIUS; // 6%..18% random shift
    finalX = Math.cos(ang) * off;
    finalZ = Math.sin(ang) * off;
    stageCenters[0].x = 0; stageCenters[0].z = 0;
    stageCenters[1].x = finalX * 0.35; stageCenters[1].z = finalZ * 0.35;
    stageCenters[2].x = finalX * 0.72; stageCenters[2].z = finalZ * 0.72;
    stageCenters[3].x = finalX; stageCenters[3].z = finalZ;

    nextRadius = R2;
    nextCx = stageCenters[1].x;
    nextCz = stageCenters[1].z;
  }

  function setGameMode(nextMode) {
    gameMode = nextMode === 'royale' ? 'royale' : 'classic';
    resetStorm();
  }

  function recomputeStormFromTime() {
    if (gameMode !== 'royale') {
      curRadius = ARENA_RADIUS;
      curCx = 0;
      curCz = 0;
      nextRadius = ARENA_RADIUS;
      nextCx = 0;
      nextCz = 0;
      stage = 1;
      closing = false;
      timerSec = 0;
      stageLabel = '';
      return;
    }

    const t = Math.max(0, matchTime);
    if (t < 30) {
      // Stage 1 (0-30s): full safe ring, calm opening
      stage = 1;
      closing = false;
      curRadius = R1;
      curCx = 0;
      curCz = 0;
      nextRadius = R2;
      nextCx = stageCenters[1].x;
      nextCz = stageCenters[1].z;
      timerSec = Math.ceil(30 - t);
      stageLabel = `STORM IN ${timerSec}s`;
    } else if (t < 75) {
      // Stage 2 (30-75s): smooth shrink 100% -> 65%
      const u = (t - 30) / 45;
      stage = 2;
      closing = true;
      curRadius = R1 + (R2 - R1) * u;
      curCx = stageCenters[0].x + (stageCenters[1].x - stageCenters[0].x) * u;
      curCz = stageCenters[0].z + (stageCenters[1].z - stageCenters[0].z) * u;
      nextRadius = R3;
      nextCx = stageCenters[2].x;
      nextCz = stageCenters[2].z;
      timerSec = Math.ceil(75 - t);
      stageLabel = 'STORM CLOSING';
    } else if (t < 120) {
      // Stage 3 (75-120s): smooth shrink 65% -> 35%
      const u = (t - 75) / 45;
      stage = 3;
      closing = true;
      curRadius = R2 + (R3 - R2) * u;
      curCx = stageCenters[1].x + (stageCenters[2].x - stageCenters[1].x) * u;
      curCz = stageCenters[1].z + (stageCenters[2].z - stageCenters[1].z) * u;
      nextRadius = R4;
      nextCx = stageCenters[3].x;
      nextCz = stageCenters[3].z;
      timerSec = Math.ceil(120 - t);
      stageLabel = 'STORM CLOSING';
    } else if (t < 160) {
      // Stage 4 (120-160s): smooth shrink 35% -> 14% final ring
      const u = (t - 120) / 40;
      stage = 4;
      closing = true;
      curRadius = R3 + (R4 - R3) * u;
      curCx = stageCenters[2].x + (stageCenters[3].x - stageCenters[2].x) * u;
      curCz = stageCenters[2].z + (stageCenters[3].z - stageCenters[2].z) * u;
      nextRadius = R4;
      nextCx = stageCenters[3].x;
      nextCz = stageCenters[3].z;
      timerSec = Math.ceil(160 - t);
      stageLabel = 'FINAL RING';
    } else {
      // Post-160s: hold final tight deathmatch circle
      stage = 4;
      closing = false;
      curRadius = R4;
      curCx = stageCenters[3].x;
      curCz = stageCenters[3].z;
      nextRadius = R4;
      nextCx = stageCenters[3].x;
      nextCz = stageCenters[3].z;
      timerSec = 0;
      stageLabel = 'FINAL RING';
    }
  }

  function step(dt) {
    if (gameMode !== 'royale') return;
    matchTime += dt;
    recomputeStormFromTime();
  }

  function advanceTime(sec) {
    if (gameMode !== 'royale') return;
    matchTime = Math.max(0, matchTime + sec);
    recomputeStormFromTime();
  }

  function getStormState() {
    return {
      mode: gameMode,
      matchTime,
      stage,
      closing,
      radius: curRadius,
      centerX: curCx,
      centerZ: curCz,
      nextRadius,
      nextCenterX: nextCx,
      nextCenterZ: nextCz,
      timerSec,
      label: stageLabel,
    };
  }

  // The apocalyptic volumetric storm wall is rendered seamlessly inside the sky dome & terrain shaders
  // (zero flat cylinder seam, swallows distant mountains, plunges into storm murk on entry!).
  function update(_time) {}

  function normalizeAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  /**
   * Evaluates a worm's position relative to the circular sandstorm boundary (supports shrinking Royale ring!).
   */
  function evaluateBoundary(x, z, heading) {
    const rx = x - curCx;
    const rz = z - curCz;
    const dist = Math.hypot(rx, rz);

    if (gameMode === 'royale') {
      const warnRad = Math.max(0, curRadius - Math.min(48, curRadius * 0.24));
      const fatalRad = curRadius + 145;
      const warning = dist > warnRad;
      const outside = dist > curRadius;
      const fatal = dist > fatalRad;
      let turnBias = 0;

      if (outside && dist > 1) {
        const toCenterHeading = Math.atan2(-rx, rz);
        const diff = normalizeAngle(toCenterHeading - heading);
        const overshoot = Math.min(1.0, (dist - curRadius) / 80);
        turnBias = diff * (0.35 + overshoot * 1.45);
      }

      const stormIntensity = Math.max(0, Math.min(1, (dist - (curRadius - 12)) / 65));
      return { dist, warning, outside, fatal, turnBias, stormIntensity, radius: curRadius };
    }

    const warning = dist > ARENA_WARN_RADIUS;
    const outside = dist > ARENA_RADIUS;
    const fatal = dist > ARENA_FATAL_RADIUS;
    let turnBias = 0;

    if (outside && dist > 1) {
      // Allow freely driving INTO the swirling sandstorm (only gentle wind push until extreme 760m+ edge!)
      const toCenterHeading = Math.atan2(-rx, rz);
      const diff = normalizeAngle(toCenterHeading - heading);
      if (dist > 750) {
        const urgency = Math.min(1.0, (dist - 750) / 60);
        turnBias = diff * (1.8 + urgency * 2.5);
      } else {
        turnBias = diff * 0.22;
      }
    }

    const stormIntensity = Math.max(0, Math.min(1, (dist - 565) / 85));
    return { dist, warning, outside, fatal, turnBias, stormIntensity, radius: ARENA_RADIUS };
  }

  return {
    ARENA_RADIUS,
    ARENA_WARN_RADIUS,
    ARENA_FATAL_RADIUS,
    setGameMode,
    resetStorm,
    step,
    advanceTime,
    getStormState,
    update,
    evaluateBoundary,
  };
}
