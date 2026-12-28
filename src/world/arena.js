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

  // The apocalyptic volumetric storm wall is rendered seamlessly inside the sky dome & terrain shaders
  // (zero flat cylinder seam, swallows distant mountains, plunges into storm murk on entry!).
  function update(_time) {}

  function normalizeAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  /**
   * Evaluates a worm's position relative to the circular sandstorm boundary.
   */
  function evaluateBoundary(x, z, heading) {
    const dist = Math.hypot(x, z);
    const warning = dist > ARENA_WARN_RADIUS;
    const outside = dist > ARENA_RADIUS;
    const fatal = dist > ARENA_FATAL_RADIUS;
    let turnBias = 0;

    if (outside && dist > 1) {
      // Allow freely driving INTO the swirling sandstorm (only gentle wind push until extreme 760m+ edge!)
      const toCenterHeading = Math.atan2(-x, z);
      const diff = normalizeAngle(toCenterHeading - heading);
      if (dist > 750) {
        const urgency = Math.min(1.0, (dist - 750) / 60);
        turnBias = diff * (1.8 + urgency * 2.5);
      } else {
        turnBias = diff * 0.22;
      }
    }

    const stormIntensity = Math.max(0, Math.min(1, (dist - 565) / 85));
    return { dist, warning, outside, fatal, turnBias, stormIntensity };
  }

  return {
    ARENA_RADIUS,
    ARENA_WARN_RADIUS,
    ARENA_FATAL_RADIUS,
    update,
    evaluateBoundary,
  };
}
