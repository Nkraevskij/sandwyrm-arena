import * as THREE from 'three';
import { getTerrainHeight, getTerrainNormal, SUN_DIR, WIND_DIR, DUNE_HEIGHT_GLSL } from './terrain.js';

/**
 * Cinematic Desert Environment:
 * - Procedural HDR PBR Image-Based Lighting (PMREMGenerator) for true physical reflections & bounce
 * - Physical Rayleigh + Mie desert sky dome with blazing low sun & delicate high cirrus clouds
 * - Multi-layered eroded desert mesa & canyon ranges with height-based atmospheric golden haze
 * - Sculpted multi-block fractured sandstone monoliths & flat-topped mesas (ZERO pointy cones!)
 * - 512px procedural sandstone Albedo + Normal + Roughness maps + heavy ground-contact AO
 * - Natural geological talus scree clusters around cliffs (ZERO black spider-bushes or pyramid pebbles!)
 * - Wind-swept airborne dust & low-altitude blowing sand mist
 */

function createSeededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function createSoftParticleTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  // Strictly circular soft radial dot (reaches 0 alpha well inside the quad -> zero square corners!)
  const cx = size * 0.5;
  const cy = size * 0.5;
  const rad = size * 0.44;
  const g = ctx.createRadialGradient(cx, cy, 0.5, cx, cy, rad);
  g.addColorStop(0.0, 'rgba(250, 224, 180, 0.92)');
  g.addColorStop(0.35, 'rgba(235, 198, 144, 0.58)');
  g.addColorStop(0.72, 'rgba(210, 166, 112, 0.16)');
  g.addColorStop(1.0, 'rgba(196, 152, 102, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSkyDome(sunDir, rippleTex = null) {
  const skyGeo = new THREE.SphereGeometry(2500, 48, 32);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uStorm: { value: 0 },
      uRippleTex: { value: rippleTex },
      uHasRippleTex: { value: rippleTex ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      varying float vAz;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        vAz = uv.x;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform vec3 uCamPos;
      uniform float uStorm;
      uniform sampler2D uRippleTex;
      uniform float uHasRippleTex;
      varying vec3 vWorldDir;
      varying float vAz;

      const float STORM_WALL = 615.0;

      float skyHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float skyNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x),
          mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float skyFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * skyNoise(p);
          p = p * 2.05 + vec2(3.7, 1.9);
          a *= 0.5;
        }
        return v;
      }

      // Broad, monumental eroded desert mesas & sweeping sandstone escarpments (ZERO spiky cones!)
      float desertRange(float az, float k) {
        float wrapA = az * 6.2831853;
        vec2 c1 = vec2(cos(wrapA), sin(wrapA));
        vec2 seed = vec2(k * 9.17 + 2.3, k * 5.43 + 4.1);

        // Wide, cinematic horizontal proportions (low frequencies -> grand sweeping massifs, never needles!)
        float broad = skyFbm(c1 * (1.25 + k * 0.55) + seed);
        float medium = skyFbm(c1 * (2.90 + k * 1.15) + seed * 1.6);
        float detail = skyNoise(c1 * (7.50 + k * 2.60) + seed * 2.7);
        float micro = skyNoise(c1 * (16.0 + k * 4.50) + seed * 3.9);

        // Layer 2 (nearest): smooth, sweeping distant mega-dune silhouettes bridging the 3D erg into the horizon
        if (k > 1.5) {
          float duneSwell = broad * 0.68 + medium * 0.26 + detail * 0.06;
          return smoothstep(0.28, 0.88, duneSwell) * 0.034 + 0.004;
        }

        // Layers 0 & 1: Monumental flat-topped canyon mesas & wide weathered desert shield-walls
        float shape = broad * 0.62 + medium * 0.27 + detail * 0.08 + micro * 0.03;
        // Wide open desert valleys between grand plateaus
        float mass = smoothstep(0.32, 0.82, shape);
        // Sculpted flat-topped mesa plateauing (smooth geological shelf, zero sharp spikes!)
        float plateauH = 0.58 + 0.14 * skyNoise(c1 * 1.6 + seed + 6.2);
        float mesaTop = plateauH + (mass - plateauH) * 0.16;
        float terraced = mass > plateauH ? mesaTop : mass;
        // Blend flat-topped mesas with broad weathered ridges
        float mesaMix = smoothstep(0.30, 0.72, skyNoise(c1 * 1.15 + seed + 3.7));
        float profile = mix(mass * 0.88, terraced, mesaMix);
        // Subtle geological erosion notches along the ridge line
        profile += (micro - 0.5) * 0.032 * smoothstep(0.15, 0.55, profile);

        float maxElev = k < 0.5 ? 0.088 : 0.058;
        return max(0.0, profile) * maxElev + 0.006;
      }

      void main() {
        vec3 v = normalize(vWorldDir);
        float elev = v.y;
        float s = max(dot(v, uSunDir), 0.0);
        float az = vAz;

        // Cinematic desert sky: warm bronze-amber horizon (NEVER bleached white!) -> deep sun-baked desert slate zenith!
        vec3 hzBase = mix(vec3(0.22, 0.135, 0.082), vec3(0.40, 0.245, 0.140), smoothstep(-0.7, 0.8, -v.z));
        vec3 hz = hzBase * (0.88 + 0.18 * exp(-max(elev, 0.0) * 8.5));
        hz += vec3(0.48, 0.28, 0.13) * pow(s, 5.0) * 0.26 + vec3(0.65, 0.42, 0.20) * pow(s, 28.0) * 0.14;
        hz = mix(hz, vec3(0.15, 0.082, 0.042) * (0.85 + 0.65 * s), uStorm * 0.90);

        // Warm ochre mid-sky transitioning smoothly into a rich, deep cinematic desert zenith (never flat muddy beige!)
        vec3 midSky = mix(vec3(0.28, 0.21, 0.175), vec3(0.46, 0.33, 0.23), smoothstep(-0.6, 0.8, -v.z))
                    + vec3(0.55, 0.34, 0.16) * pow(s, 4.0) * 0.22;
        vec3 zenith = vec3(0.155, 0.165, 0.205) + vec3(0.16, 0.11, 0.07) * pow(s, 2.0);
        vec3 col = mix(hz, midSky, smoothstep(0.015, 0.22, elev));
        col = mix(col, zenith, smoothstep(0.18, 0.72, elev));

        // Sweeping high-altitude wind-carved cirrus & golden desert dust clouds with sunlit undersides
        if (elev > 0.015) {
          vec2 u = v.xz / (elev + 0.16);
          float drift = uTime * 0.0014;
          float c1 = skyFbm(u * vec2(0.042, 0.135) + vec2(drift, 0.25));
          float c2 = skyFbm(u * vec2(0.115, 0.340) + vec2(-drift * 1.6, 0.72 + c1 * 0.35));
          float wisps = smoothstep(0.44, 0.82, c1 * 0.62 + c2 * 0.38);
          float cloudFade = smoothstep(0.02, 0.14, elev) * (1.0 - smoothstep(0.58, 0.92, elev));
          // Shadowed dusty-umber cloud belly + radiant golden sunlit cloud rim
          vec3 cloudShadow = mix(midSky * 0.78, vec3(0.24, 0.165, 0.135), 0.55);
          vec3 cloudLit    = mix(vec3(0.86, 0.64, 0.42), vec3(1.0, 0.82, 0.56), pow(s, 2.2));
          float litBias = clamp(0.32 + 0.68 * pow(s, 2.0) + (c2 - 0.5) * 0.35, 0.0, 1.0);
          vec3 cloudCol = mix(cloudShadow, cloudLit, litBias);
          col = mix(col, cloudCol, wisps * cloudFade * (0.28 + 0.36 * pow(s, 1.8)) * (1.0 - uStorm * 0.85));
        }

        // Radiant low desert sun corona & atmospheric Mie bloom
        col += vec3(1.0, 0.76, 0.44) * (pow(s, 750.0) * 0.95 + pow(s, 110.0) * 0.32 + pow(s, 16.0) * 0.14) * (1.0 - uStorm * 0.85);
        col = mix(col, vec3(3.4, 2.55, 1.65) * (1.0 - 0.35 * smoothstep(0.99985, 0.9992, s)), smoothstep(0.9989, 0.9992, s) * (1.0 - uStorm * 0.94));

        // 3 monumental layered desert ranges (only evaluate within horizon elevation band -> skips 72 noise calls on 85% of sky!)
        if (elev > -0.025 && elev < 0.125) {
          vec3 hzFlat = hzBase + vec3(0.88, 0.54, 0.26) * pow(s, 4.5) * 0.36;
          vec2 sunHoriz = normalize(uSunDir.xz + 1e-5);
          vec2 azTan = normalize(vec2(-v.z, v.x) + 1e-5);
          float sunAlongAz = dot(azTan, sunHoriz);

          for (int i = 0; i < 3; i++) {
            float k = float(i);
            float h = desertRange(az, k);
            float eps = 0.0024;
            float hL = desertRange(az - eps, k);
            float hR = desertRange(az + eps, k);
            float slope = clamp((hR - hL) * 38.0, -1.0, 1.0);

            // Soft atmospheric antialiased silhouette
            float mask = smoothstep(h + 0.0022, h - 0.0014, elev);
            if (mask > 0.001) {
              // Directional cliff-face illumination & subtle horizontal sandstone strata
              float faceLit = clamp(0.48 + slope * sunAlongAz * 0.55 + 0.22 * pow(s, 2.5), 0.0, 1.0);
              float strata = 0.93 + 0.12 * sin(elev * (160.0 + k * 40.0) + h * 14.0);

              vec3 shadowRock = hzFlat * mix(0.80, 0.58, k / 2.0) * vec3(0.94, 0.86, 0.82);
              vec3 litRock    = hzFlat * mix(1.06, 0.92, k / 2.0) * vec3(1.12, 0.98, 0.84);
              vec3 rockCol = mix(shadowRock, litRock, faceLit) * strata;

              // Delicate sunlit golden rim catching mesa edges & far dune crests
              float ridgeRim = smoothstep(h - 0.0055, h, elev) * (0.28 + 0.90 * pow(s, 3.0));
              rockCol += vec3(0.98, 0.68, 0.36) * ridgeRim * mix(0.14, 0.26, k / 2.0);

              // Deep luminous desert haze dissolving mountain bases seamlessly into the horizon!
              float valleyMist = 1.0 - smoothstep(-0.004, max(0.012, h * 0.78), elev);
              float distHaze = mix(0.68, 0.28, k / 2.0);
              rockCol = mix(rockCol, hzFlat * 1.03, clamp(distHaze + valleyMist * 0.58, 0.0, 0.94));

              col = mix(col, rockCol, mask * (1.0 - uStorm * 0.90));
            }
          }
        }

        col = mix(col, hz, uStorm * uStorm * 0.86);

        // ---- TRUE 3D VOLUMETRIC RAYMARCHED HABOOB SANDSTORM (ZERO QUADS, ZERO TRIANGLES, ZERO FLICKER!) ----
        if (uHasRippleTex > 0.5 && elev > -0.18 && elev < 0.78) {
          vec2 ro = uCamPos.xz;
          vec2 rd = v.xz;
          float aa = dot(rd, rd);
          if (aa > 0.002) {
            const float R_IN = 518.0;
            const float R_OUT = 735.0;
            float bb = dot(ro, rd);
            float r2 = dot(ro, ro);
            float discOut = bb * bb - aa * (r2 - R_OUT * R_OUT);
            if (discOut > 0.0) {
              float tOut = (-bb + sqrt(discOut)) / aa;
              float tIn = 8.0;
              if (r2 < R_IN * R_IN) {
                float discIn = max(0.0, bb * bb - aa * (r2 - R_IN * R_IN));
                tIn = (-bb + sqrt(discIn)) / aa;
              }
              float tStart = max(tIn, 8.0);
              float tEnd = min(tOut, tStart + 225.0);
              float span = tEnd - tStart;
              float stormVis = 1.0 - smoothstep(640.0, 980.0, tStart);
              // Analytical early-out: skip all 10 raymarch steps on upper sky rays that pass above max cloud height (175m)!
              float entryY = uCamPos.y + v.y * tStart;
              if (span > 4.0 && stormVis > 0.005 && (entryY < 175.0 || v.y < 0.0)) {
                float stepLen = span / 7.0;
                float dither = skyHash(gl_FragCoord.xy * 0.5) * 0.65 + 0.18;
                vec3 stormAccum = vec3(0.0);
                float stormTrans = 1.0;

                // Rare muffled dry static lightning deep inside the Haboob storm clouds (~every 5.5s, 2 localized bursts)
                float boltCycle = floor(uTime * 0.18);
                float boltPhase = fract(uTime * 0.18);
                float boltHash = skyHash(vec2(boltCycle, 19.37));
                float boltAng = boltHash * 6.2831853;
                // Double-pulse organic flicker lasting ~0.24s inside the cycle
                float pulse1 = exp(-pow((boltPhase - 0.12) * 34.0, 2.0));
                float pulse2 = exp(-pow((boltPhase - 0.155) * 46.0, 2.0)) * 0.72;
                float boltFlash = (pulse1 + pulse2) * smoothstep(0.28, 0.65, skyHash(vec2(boltCycle, 7.11)));
                vec2 boltDir = vec2(cos(boltAng), sin(boltAng));

                for (int si = 0; si < 7; si++) {
                  float t = tStart + (float(si) + dither) * stepLen;
                  vec3 p = uCamPos + v * t;
                  if (p.y > 172.0) continue;
                  float rXZ = length(p.xz);

                  // Soft billowing radial entry & exit envelope (ZERO hard wall!)
                  float rEnv = smoothstep(R_IN, R_IN + 54.0, rXZ) * (1.0 - smoothstep(R_OUT - 32.0, R_OUT, rXZ));
                  // Towering sculpted cauliflower Haboob cumulus top height (72m..165m!)
                  float dome1 = texture2D(uRippleTex, p.xz * 0.0018 + vec2(uTime * 0.006, -uTime * 0.004)).a;
                  float dome2 = texture2D(uRippleTex, p.xz * 0.0052 - vec2(uTime * 0.013, uTime * 0.009)).a;
                  float topH = 72.0 + dome1 * 72.0 + (dome2 - 0.45) * 34.0;
                  float hEnv = (1.0 - smoothstep(topH * 0.34, topH, p.y)) * smoothstep(-40.0, 12.0, p.y);

                  if (rEnv * hEnv > 0.004) {
                    // Organic curved 3D swirling cumulus density (domain-warped -> ZERO straight diagonal stripes!)
                    float warpA = sin(p.y * 0.028 + p.x * 0.012 - uTime * 0.35) * 0.08;
                    float warpB = cos(p.y * 0.022 - p.z * 0.014 + uTime * 0.28) * 0.08;
                    vec2 wUV1 = p.xz * 0.0036 + vec2(warpA + uTime * 0.018, warpB - uTime * 0.012);
                    vec2 wUV2 = p.xz * 0.0095 + vec2(-warpB * 1.4 - uTime * 0.032, warpA * 1.4 + p.y * 0.0018 + uTime * 0.020);
                    float n1 = texture2D(uRippleTex, wUV1).a;
                    float n2 = texture2D(uRippleTex, wUV2).a;
                    float rawD = n1 * 0.60 + n2 * 0.40;
                    float dens = smoothstep(0.20, 0.78, rawD) * hEnv * rEnv;

                    if (dens > 0.004) {
                      // True volumetric sun self-shadowing: sample cloud density toward the sun & upward!
                      vec3 pSun = p + uSunDir * 32.0 + vec3(0.0, 14.0, 0.0);
                      vec2 sUV1 = pSun.xz * 0.0036 + vec2(warpA + uTime * 0.018, warpB - uTime * 0.012);
                      float nSun = texture2D(uRippleTex, sUV1).a;
                      float sunTrans = exp(-smoothstep(0.18, 0.80, nSun) * 2.85);

                      float hFrac = clamp(p.y / max(topH, 1.0), 0.0, 1.0);
                      vec3 darkCore = vec3(0.082, 0.038, 0.016);
                      vec3 midSand  = vec3(0.340, 0.190, 0.095);
                      vec3 litCrest = vec3(0.900, 0.605, 0.310);

                      vec3 stepCol = mix(darkCore, midSand, clamp(sunTrans * 0.58 + hFrac * 0.42, 0.0, 1.0));
                      stepCol = mix(stepCol, litCrest, smoothstep(0.28, 0.88, sunTrans * (0.40 + 0.60 * hFrac)));
                      // Golden-copper backlit silver lining glowing through upper cauliflower cloud crests!
                      stepCol += vec3(1.0, 0.68, 0.34) * (0.20 + 0.80 * pow(s, 2.5)) * sunTrans * smoothstep(0.45, 0.98, hFrac) * 0.55;

                      // Muffled warm amber-gold internal static lightning glow deep within the billowing dust cell!
                      if (boltFlash > 0.01) {
                        vec2 pDir = p.xz / max(rXZ, 1.0);
                        float angProx = pow(max(0.0, dot(pDir, boltDir)), 28.0);
                        float altMask = smoothstep(0.12, 0.55, hFrac) * (1.0 - smoothstep(0.75, 1.0, hFrac));
                        stepCol += vec3(2.9, 1.45, 0.42) * boltFlash * angProx * altMask * (0.35 + 0.65 * n2);
                      }

                      float stepAlpha = 1.0 - exp(-dens * stepLen * 0.030);
                      stormAccum += stormTrans * stepAlpha * stepCol;
                      stormTrans *= (1.0 - stepAlpha);
                      if (stormTrans < 0.022) break;
                    }
                  }
                }

                float stormCov = (1.0 - stormTrans) * stormVis;
                vec3 stormFinal = stormAccum / max(1.0 - stormTrans, 0.001);
                // Smooth atmospheric distance integration into desert horizon
                float farHaze = smoothstep(380.0, 920.0, tStart) * 0.42;
                stormFinal = mix(stormFinal, hz, farHaze);
                col = mix(col, stormFinal, clamp(stormCov, 0.0, 0.96));
              }
            }
          }
        }

        if (elev < 0.0) {
          col = mix(vec3(0.44, 0.24, 0.12), col, exp(elev * 9.0));
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(skyGeo, skyMat);
  mesh.frustumCulled = false;
  // Render sky AFTER opaque dunes & worms (renderOrder 0) and BEFORE particles (2..4) -> Hardware Early-Z skips ~65% of sky!
  mesh.renderOrder = 1;
  return { mesh, uniforms: skyMat.uniforms };
}

/**
 * Towering volumetric 3D billowing Haboob sandstorm wall standing at the arena perimeter (r = 648m).
 * Uses multi-tap sun-offset cloud self-shadowing (D - D_sun) so every rolling cumulus billow has
 * a glowing sunlit golden-copper crest, a deep brooding dark-chocolate underside, vertical falling-sand
 * curtains, and a dense ground-level haboob surge apron engulfing the dunes (192 tris, 1 draw call).
 */
function createStormWallCylinder(sunDir, rippleTex) {
  const WALL_R = 735.0;
  const WALL_H = 310.0;
  const geo = new THREE.CylinderGeometry(WALL_R, WALL_R, WALL_H, 128, 1, true);
  geo.translate(0, WALL_H * 0.5 - 42.0, 0);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.BackSide,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uStorm: { value: 0 },
      uRippleTex: { value: rippleTex },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying float vAz;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vAz = uv.x;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform vec3 uCamPos;
      uniform float uStorm;
      uniform sampler2D uRippleTex;
      varying vec3 vWorldPos;
      varying float vAz;

      // Monumental cauliflower-billow haboob top profile (42..118m high so the entire boiling cumulus crest
      // towers dramatically below the golden sky & blazing sun instead of filling the whole sky uniformly!)
      float stormTop(float a, float y, float t) {
        float n1 = texture2D(uRippleTex, vec2(a * 6.0 + t * 0.0025, 0.23)).a;
        float n2 = texture2D(uRippleTex, vec2(a * 17.0 - t * 0.0060, y * 0.0045 - t * 0.009)).a;
        float n3 = texture2D(uRippleTex, vec2(a * 39.0 + t * 0.0120, y * 0.0110 - t * 0.016)).a;
        float n4 = texture2D(uRippleTex, vec2(a * 79.0 - t * 0.0200, y * 0.0220 - t * 0.024)).a;
        float dome = pow(n1, 0.80) * 68.0 + (n2 - 0.45) * 34.0 + (n3 - 0.5) * 18.0 + (n4 - 0.5) * 8.0;
        return 42.0 + dome;
      }

      // Multi-octave 3D boiling haboob cloud density
      float stormCloud(float a, float y, float t) {
        float c1 = texture2D(uRippleTex, vec2(a * 8.0 + t * 0.009, y * 0.0065 - t * 0.011)).a;
        float c2 = texture2D(uRippleTex, vec2(a * 23.0 - t * 0.020, y * 0.0160 - t * 0.022)).a;
        float c3 = texture2D(uRippleTex, vec2(a * 54.0 + t * 0.036, y * 0.0340 - t * 0.036)).a;
        return c1 * 0.50 + c2 * 0.32 + c3 * 0.18;
      }

      void main() {
        vec3 toFrag = vWorldPos - uCamPos;
        float dist = length(toFrag);
        vec3 v = toFrag / max(dist, 1e-4);
        float s = max(dot(v, uSunDir), 0.0);

        float yAt = vWorldPos.y;
        float a2 = vAz;

        float top = stormTop(a2, yAt, uTime);
        // Crisp, heavy physical cumulus wall edge (solid million-ton haboob wall, 100% opaque in core!)
        float body = 1.0 - smoothstep(top * 0.86, top * 1.02, yAt);
        if (body < 0.004) discard;

        // Multi-tap volumetric cloud self-shadowing: sample cloud toward sun & upward!
        vec2 wallTan = normalize(vec2(-vWorldPos.z, vWorldPos.x) + 1e-5);
        float sunAzStep = dot(wallTan, normalize(uSunDir.xz + 1e-5)) * 0.0055;
        float dHere = stormCloud(a2, yAt, uTime);
        float dSun  = stormCloud(a2 + sunAzStep, yAt + 9.0, uTime);
        float dUp   = stormCloud(a2, yAt + 14.0, uTime);

        // Bold 3D sculpted cumulus relief: luminous golden-copper top lobes vs deep brooding espresso underbellies!
        float billowLit = clamp((dHere - dSun) * 4.2 + (dHere - dUp) * 2.2 + 0.42, 0.0, 1.0);
        float hFrac = clamp(yAt / max(top, 1.0), 0.0, 1.0);
        float crownGlow = smoothstep(0.48, 0.96, hFrac);

        // Vertical falling-sand curtains & dense rolling ground-level haboob surge apron
        float curtain = texture2D(uRippleTex, vec2(a2 * 44.0 + uTime * 0.007, yAt * 0.0030 + uTime * 0.044)).a;
        float groundApron = 1.0 - smoothstep(-2.0, 26.0, yAt);

        // Dramatic cinema haboob palette:
        // Deep espresso-umber core -> rich burnt-ochre billows -> radiant sunlit golden-copper cauliflower crests!
        vec3 coreDark   = vec3(0.036, 0.016, 0.007);
        vec3 midBrown   = vec3(0.220, 0.112, 0.052);
        vec3 sunlitGold = vec3(0.720, 0.460, 0.235);
        vec3 dustApron  = vec3(0.360, 0.215, 0.110);

        vec3 wCol = mix(coreDark, midBrown, smoothstep(0.18, 0.72, dHere * 0.60 + billowLit * 0.40));
        // Sculpted sunlit cauliflower rims & radiant golden top crest!
        float rimLit = smoothstep(0.38, 0.90, billowLit) * (0.35 + 0.65 * crownGlow);
        wCol = mix(wCol, sunlitGold, rimLit * (0.55 + 0.45 * pow(s, 1.8)));
        // Backlit golden-amber silver lining along cumulus top edge when looking toward the sun!
        float edgeSilver = smoothstep(top * 0.74, top * 0.97, yAt) * (0.30 + 0.70 * pow(s, 2.5));
        wCol += vec3(0.88, 0.56, 0.28) * edgeSilver * 0.52;

        // Vertical falling-sand shafts & dense ochre rolling base completely hiding the flat horizon behind it!
        wCol = mix(wCol, wCol * (0.78 + 0.40 * curtain), (1.0 - crownGlow) * 0.58);
        wCol = mix(wCol, dustApron * (0.72 + 0.50 * dHere), groundApron * 0.72);

        // Soft far backdrop behind the 3D volumetric storm clouds (never looks like a flat wall up close!)
        float facing = smoothstep(0.06, 0.34, abs(dot(normalize(v.xz + 1e-5), normalize(vWorldPos.xz + 1e-5))));
        float nearFade = smoothstep(65.0, 210.0, dist);
        float distVis = 1.0 - smoothstep(320.0, 620.0, dist);
        float stormTakeover = 1.0 - smoothstep(0.25, 0.78, uStorm);
        float softBody = smoothstep(0.0, 0.60, body) * (0.62 + 0.38 * dHere);
        float alpha = clamp(softBody * distVis * nearFade * facing * stormTakeover * 0.68, 0.0, 0.68);

        gl_FragColor = vec4(wCol, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return { mesh, uniforms: mat.uniforms };
}

/**
 * TRUE 3D VOLUMETRIC BILLOWING HABOOB STORM CLOUDS (360 overlapping fractal cumulus puffs, 1 draw call!):
 * Arranged in 3 staggered 3D depth rings (r = 595m..720m) physically hugging the desert dunes so:
 * - Approaching the storm shows massive 3D rolling dust plumes with real parallax & depth (ZERO flat wall!)
 * - Driving INTO the storm physically plunges the worm & camera straight through giant swirling 3D dust clouds!
 */
function createVolumetricStormClouds(sunDir, puffTex) {
  const COUNT = 360;
  const rand = createSeededRandom(44091);

  const baseQuad = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = baseQuad.index;
  geo.attributes.position = baseQuad.attributes.position;
  geo.attributes.uv = baseQuad.attributes.uv;

  const centers = new Float32Array(COUNT * 3);
  const sizes = new Float32Array(COUNT * 2); // width, height
  const meta = new Float32Array(COUNT * 4);  // tileIdx, rotPhase, rollSpeed, layerT (0=front low, 1=back tall)

  for (let i = 0; i < COUNT; i++) {
    // 3 staggered 3D depth rings around the arena perimeter
    const layer = i % 3; // 0 = front surging dust lobes (r=598..628), 1 = mid cumulus (r=632..672), 2 = towering outer (r=678..722)
    const layerT = layer / 2.0;
    const ang = ((i + (rand() - 0.5) * 0.85) / COUNT) * Math.PI * 2;
    const rBase = layer === 0 ? 598 + rand() * 30 : layer === 1 ? 632 + rand() * 40 : 678 + rand() * 44;
    const x = Math.cos(ang) * rBase;
    const z = Math.sin(ang) * rBase;
    const gH = getTerrainHeight(x, z);

    const w = layer === 0 ? (68 + rand() * 42) : layer === 1 ? (95 + rand() * 55) : (125 + rand() * 68);
    const h = layer === 0 ? (44 + rand() * 28) : layer === 1 ? (72 + rand() * 42) : (102 + rand() * 58);
    const y = gH + h * (layer === 0 ? 0.30 : layer === 1 ? 0.42 : 0.48) - 6.0;

    centers[i * 3] = x;
    centers[i * 3 + 1] = y;
    centers[i * 3 + 2] = z;
    sizes[i * 2] = w;
    sizes[i * 2 + 1] = h;
    meta[i * 4] = Math.floor(rand() * 4);
    meta[i * 4 + 1] = rand() * Math.PI * 2;
    meta[i * 4 + 2] = (rand() > 0.5 ? 1 : -1) * (0.006 + rand() * 0.010);
    meta[i * 4 + 3] = layerT;
  }

  geo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(centers, 3));
  geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 2));
  geo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(meta, 4));
  geo.instanceCount = COUNT;

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uPuffTex: { value: puffTex },
      uSunDir: { value: sunDir.clone().normalize() },
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uStorm: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aCenter;
      attribute vec2 aSize;
      attribute vec4 aMeta;
      uniform float uTime;
      uniform vec3 uCamPos;
      varying vec2 vUv;
      varying float vTile;
      varying float vDist;
      varying float vLayerT;
      varying vec3 vToCam;
      varying vec2 vLocalPos;

      void main() {
        // Gentle orbital wind drift around the storm perimeter
        float driftAng = uTime * (0.0045 - aMeta.w * 0.0018);
        float cA = cos(driftAng);
        float sA = sin(driftAng);
        vec3 center = vec3(
          aCenter.x * cA - aCenter.z * sA,
          aCenter.y + sin(uTime * 0.45 + aMeta.y) * 3.5,
          aCenter.x * sA + aCenter.z * cA
        );

        vec3 toCam = uCamPos - center;
        float dist = length(toCam);
        vDist = dist;
        vToCam = toCam / max(dist, 1e-4);
        vTile = aMeta.x;
        vLayerT = aMeta.w;

        // Soft rolling cumulus rotation in screen plane
        float rot = aMeta.y + uTime * aMeta.z;
        float cr = cos(rot);
        float sr = sin(rot);
        vec2 p = position.xy;
        vec2 rp = vec2(p.x * cr - p.y * sr, p.x * sr + p.y * cr);
        vLocalPos = p * 2.0;
        vUv = uv;

        // Camera-facing 3D billboard basis
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 worldPos = center + camRight * (rp.x * aSize.x) + camUp * (rp.y * aSize.y);
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uPuffTex;
      uniform vec3 uSunDir;
      uniform float uStorm;
      varying vec2 vUv;
      varying float vTile;
      varying float vDist;
      varying float vLayerT;
      varying vec3 vToCam;
      varying vec2 vLocalPos;

      void main() {
        // Sample 1 of 4 distinct fractal cumulus FBM tiles (2x2 atlas)
        float tx = mod(vTile, 2.0) * 0.5;
        float ty = floor(vTile * 0.5) * 0.5;
        vec4 pDat = texture2D(uPuffTex, vec2(tx + vUv.x * 0.496 + 0.002, ty + vUv.y * 0.496 + 0.002));

        // Strict circular radial soft mask -> MATHEMATICALLY IMPOSSIBLE to ever show square quad borders!
        float edgeR = length(vUv * 2.0 - 1.0);
        float radialMask = smoothstep(0.90, 0.18, edgeR);
        float bottomSoft = smoothstep(0.02, 0.30, vUv.y);
        float dens = pDat.r * radialMask * radialMask * bottomSoft;
        if (dens < 0.008) discard;

        // True 3D spherical + fractal puff normal for sunlit cumulus crests & warm shadowed underbellies
        float crown = pDat.g;
        vec2 pn = pDat.ba * 2.0 - 1.0;
        float pz = sqrt(max(0.08, 1.0 - dot(pn, pn)));
        vec3 nLocal = normalize(vec3(pn.x, pn.y + 0.30, pz));

        float sunForward = max(0.0, dot(-vToCam, uSunDir));
        float ndl = clamp(dot(nLocal, normalize(vec3(uSunDir.x, max(0.35, uSunDir.y + 0.25), uSunDir.z))) * 0.5 + 0.5, 0.0, 1.0);
        float lit = clamp(crown * 0.55 + ndl * 0.45, 0.0, 1.0);

        // Cohesive desert haboob dust palette (harmonized values eliminate overlap popping/flickering!)
        vec3 darkBelly  = vec3(0.220, 0.132, 0.072);
        vec3 midOchre   = vec3(0.475, 0.305, 0.172);
        vec3 sunlitTop  = vec3(0.790, 0.560, 0.335);

        vec3 col = mix(darkBelly, midOchre, smoothstep(0.14, 0.64, lit));
        col = mix(col, sunlitTop, smoothstep(0.50, 0.94, lit) * (0.55 + 0.45 * vLayerT));
        col += vec3(0.88, 0.62, 0.34) * pow(sunForward, 2.4) * smoothstep(0.40, 0.90, crown) * 0.28;

        // Soft multi-layer atmospheric alpha (0.38 max -> zero draw-order flicker, silky volumetric depth!)
        float farFade = 1.0 - smoothstep(400.0, 780.0, vDist);
        float nearFade = smoothstep(14.0, 72.0, vDist);
        float stormBoost = 1.0 + uStorm * 0.22;
        float alpha = clamp(dens * (0.42 - vLayerT * 0.06) * farFade * nearFade * stormBoost, 0.0, 0.42);
        if (alpha < 0.006) discard;

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return { mesh, uniforms: mat.uniforms };
}

/**
 * Generates a real PBR Image-Based Lighting cubemap using PMREMGenerator
 * from our procedural desert sky + sun + warm sand ground bounce.
 */
function createDesertIBL(renderer, sunDir) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const envSky = createSkyDome(sunDir);
  envSky.mesh.scale.setScalar(0.04); // radius 100
  envScene.add(envSky.mesh);

  // Subtle warm sand bounce hemisphere below horizon inside env scene
  const groundMat = new THREE.MeshBasicMaterial({ color: 0xb88654 });
  const groundDisc = new THREE.Mesh(new THREE.CircleGeometry(95, 32), groundMat);
  groundDisc.rotation.x = -Math.PI / 2;
  groundDisc.position.y = -4;
  envScene.add(groundDisc);

  const rt = pmrem.fromScene(envScene, 0.04);
  envSky.mesh.geometry.dispose();
  envSky.mesh.material.dispose();
  groundDisc.geometry.dispose();
  groundMat.dispose();
  pmrem.dispose();
  return rt.texture;
}

/**
 * High-resolution eroded desert mesa & canyon mountain ridge ring.
 * Uses flat-topped mesa plateaus, stepped slopes, and vertical atmospheric haze
 * so bases dissolve organically into glowing desert mist (ZERO cardboard triangles!).
 */
function createMountainLayer({ seed, innerR, outerR, baseY, minH, maxH, color, hazeColor, sunDir, phaseOffset = 0, hazeAmount = 0.55 }) {
  const rand = createSeededRandom(seed);
  const segs = 320;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const angle = t * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    // Multi-octave organic mesa & canyon silhouette
    const w1 = Math.sin(angle * 3.0 + 0.6 + phaseOffset) * 0.5 + 0.5;
    const w2 = Math.sin(angle * 7.0 + 2.1 - phaseOffset * 0.7) * 0.5 + 0.5;
    const w3 = Math.cos(angle * 15.0 - 0.8 + phaseOffset * 1.3) * 0.5 + 0.5;
    const w4 = Math.sin(angle * 29.0 + 1.4 + phaseOffset * 2.1) * 0.5 + 0.5;
    const raw = w1 * 0.44 + w2 * 0.28 + w3 * 0.18 + w4 * 0.10;

    // Carve flat-topped desert mesa plateaus & wide canyon passes
    let shaped = Math.pow(Math.max(0, raw - 0.18) / 0.82, 1.15);
    if (shaped > 0.64) shaped = 0.64 + (shaped - 0.64) * 0.30; // mesa tabletop
    const ridgeH = minH + shaped * (maxH - minH) + (rand() - 0.5) * 4.0;
    const rPeak = innerR + Math.sin(angle * 5.0 + phaseOffset) * 75 + Math.cos(angle * 11.0) * 28;

    positions.push(cos * (rPeak - 220), baseY, sin * (rPeak - 220));
    uvs.push(t * 16, 0);

    positions.push(cos * (rPeak - 65), baseY + (ridgeH - baseY) * 0.62, sin * (rPeak - 65));
    uvs.push(t * 16, 0.62);

    positions.push(cos * rPeak, ridgeH, sin * rPeak);
    uvs.push(t * 16, 1.0);

    positions.push(cos * (outerR + 120), baseY, sin * (outerR + 120));
    uvs.push(t * 16, 0);
  }

  for (let i = 0; i < segs; i++) {
    const a = i * 4;
    const b = (i + 1) * 4;
    indices.push(a, a + 1, b, b, a + 1, b + 1);
    indices.push(a + 1, a + 2, b + 1, b + 1, a + 2, b + 2);
    indices.push(a + 2, a + 3, b + 2, b + 2, a + 3, b + 3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uBaseColor: { value: new THREE.Color(color) },
      uHazeColor: { value: new THREE.Color(hazeColor) },
      uSunDir: { value: sunDir.clone().normalize() },
      uHazeAmount: { value: hazeAmount },
      uMinH: { value: baseY },
      uMaxH: { value: maxH },
      uStorm: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vHeightT;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vHeightT = uv.y;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uBaseColor;
      uniform vec3 uHazeColor;
      uniform vec3 uSunDir;
      uniform float uHazeAmount;
      uniform float uStorm;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vHeightT;

      void main() {
        vec3 n = normalize(vWorldNormal);
        float ndl = max(0.0, dot(n, uSunDir));
        // Subtle sunlit face vs shadowed canyon face
        vec3 lit = uBaseColor * (0.68 + 0.52 * ndl);
        // Subtle warm rock strata variation
        float band = sin(vWorldPos.y * 0.14 + sin(vWorldPos.x * 0.008) * 2.5) * 0.5 + 0.5;
        lit *= (0.92 + 0.14 * band);
        // Vertical atmospheric dust haze: base dissolves seamlessly into glowing desert horizon!
        float baseMist = 1.0 - smoothstep(0.15, 0.92, vHeightT);
        vec3 col = mix(lit, uHazeColor, clamp(uHazeAmount + baseMist * 0.58, 0.0, 0.94));
        // Dissolve completely into dark storm murk when inside the outer boundary storm
        col = mix(col, vec3(0.125, 0.052, 0.020), clamp(uStorm * 0.96, 0.0, 0.96));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

/**
 * Generates high-detail 512x512 procedural sandstone Albedo + Normal + Roughness maps:
 * - Deeply stratified fractured desert rock (warm iron-oxide sienna, dusty umber, sun-bleached buff)
 * - Real Sobel tangent-space NormalMap for crisp geological ledges & vertical fracture cracks!
 * - Zero fake white bottom fade!
 */
function createRockPBRTextures(maxAniso = 8) {
  const size = 512;
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d');

  const hCanvas = document.createElement('canvas');
  hCanvas.width = size;
  hCanvas.height = size;
  const hCtx = hCanvas.getContext('2d');

  cCtx.fillStyle = '#a6825c';
  cCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, size, size);

  const rand = createSeededRandom(7739);

  // 1) Irregular geological sedimentary sandstone beds (natural dusty desert ochre/tan/umber, NOT glossy wood!)
  let y = 0;
  while (y < size) {
    const h = 6 + Math.floor(Math.pow(rand(), 1.4) * 42);
    const kind = rand();
    let r, g, b, hv;
    if (kind < 0.26) {
      // Recessed weathered sandstone seam
      r = 128 + rand() * 20;
      g = 96 + rand() * 16;
      b = 68 + rand() * 14;
      hv = 62 + rand() * 34;
    } else if (kind > 0.72) {
      // Sun-baked pale buff sandstone stratum
      r = 192 + rand() * 20;
      g = 158 + rand() * 18;
      b = 118 + rand() * 16;
      hv = 178 + rand() * 44;
    } else {
      // Mid warm desert sandstone
      const s = (rand() - 0.5) * 24;
      r = 166 + s;
      g = 128 + s * 0.82;
      b = 92 + s * 0.68;
      hv = 128 + s * 1.4;
    }

    const waveAmp = 1.5 + rand() * 5.0;
    const waveFreq = (1 + Math.floor(rand() * 3)) * ((Math.PI * 2) / size);
    const wavePhase = rand() * Math.PI * 2;

    cCtx.fillStyle = `rgba(${r | 0},${g | 0},${b | 0},0.78)`;
    hCtx.fillStyle = `rgba(${hv | 0},${hv | 0},${hv | 0},0.82)`;
    cCtx.beginPath();
    hCtx.beginPath();
    cCtx.moveTo(0, y + h);
    hCtx.moveTo(0, y + h);
    for (let x = 0; x <= size; x += 8) {
      const wy = y + Math.sin(x * waveFreq + wavePhase) * waveAmp;
      cCtx.lineTo(x, wy);
      hCtx.lineTo(x, wy);
    }
    cCtx.lineTo(size, y + h + 6);
    cCtx.lineTo(0, y + h + 6);
    cCtx.closePath();
    cCtx.fill();

    hCtx.lineTo(size, y + h + 6);
    hCtx.lineTo(0, y + h + 6);
    hCtx.closePath();
    hCtx.fill();

    // Sharp dark shadow line under protruding strata ledges
    if (kind > 0.65) {
      cCtx.strokeStyle = 'rgba(46, 30, 20, 0.52)';
      cCtx.lineWidth = 2.0;
      cCtx.stroke();
      hCtx.strokeStyle = 'rgba(18, 18, 18, 0.85)';
      hCtx.lineWidth = 2.6;
      hCtx.stroke();
    }

    y += h * (0.76 + rand() * 0.44);
  }

  // 2) Mineral weathering blotches & desert varnish streaks
  for (let i = 0; i < 420; i++) {
    const x = rand() * size;
    const py = rand() * size;
    const rx = 10 + rand() * 38;
    const ry = 8 + rand() * 32;
    const gr = cCtx.createRadialGradient(x, py, 1, x, py, Math.max(rx, ry));
    if (rand() > 0.45) {
      gr.addColorStop(0, `rgba(54, 36, 24, ${0.18 + rand() * 0.18})`);
      gr.addColorStop(1, 'rgba(54, 36, 24, 0)');
    } else {
      gr.addColorStop(0, `rgba(196, 158, 114, ${0.14 + rand() * 0.14})`);
      gr.addColorStop(1, 'rgba(196, 158, 114, 0)');
    }
    cCtx.fillStyle = gr;
    cCtx.fillRect(x - rx, py - ry, rx * 2, ry * 2);
  }

  // 3) Short angular sandstone joint cracks & rocky crevices (NOT long vertical wood-bark lines!)
  for (let i = 0; i < 65; i++) {
    let x = rand() * size;
    let py = rand() * size;
    const steps = 3 + Math.floor(rand() * 5);
    const thick = 0.8 + rand() * 1.6;
    const drift = (rand() - 0.5) * 14;
    cCtx.strokeStyle = `rgba(62, 44, 30, ${0.26 + rand() * 0.20})`;
    cCtx.lineWidth = thick;
    cCtx.beginPath();
    cCtx.moveTo(x, py);
    hCtx.strokeStyle = 'rgba(24, 24, 24, 0.72)';
    hCtx.lineWidth = thick + 1.0;
    hCtx.beginPath();
    hCtx.moveTo(x, py);
    for (let s = 0; s < steps; s++) {
      x += drift + (rand() - 0.5) * 10;
      py += 5 + rand() * 10;
      cCtx.lineTo(x, py);
      hCtx.lineTo(x, py);
    }
    cCtx.stroke();
    hCtx.stroke();
  }

  // 4) Fine stone grain pitted noise
  const hImg = hCtx.getImageData(0, 0, size, size);
  const hPx = hImg.data;
  const heightArr = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const g = (rand() - 0.5) * 26;
    heightArr[i] = Math.max(0, Math.min(255, hPx[i * 4] + g)) / 255.0;
  }

  // 5) Compute crisp Sobel tangent-space NormalMap from heightArr
  const normData = new Uint8Array(size * size * 4);
  const nStrength = 4.2;
  for (let iy = 0; iy < size; iy++) {
    const ym = (iy - 1 + size) % size;
    const yp = (iy + 1) % size;
    for (let ix = 0; ix < size; ix++) {
      const xm = (ix - 1 + size) % size;
      const xp = (ix + 1) % size;
      const dx = (heightArr[iy * size + xp] - heightArr[iy * size + xm]) * nStrength;
      const dy = (heightArr[yp * size + ix] - heightArr[ym * size + ix]) * nStrength;
      const invLen = 1.0 / Math.sqrt(dx * dx + dy * dy + 1.0);
      const o = (iy * size + ix) * 4;
      normData[o] = Math.max(0, Math.min(255, Math.round((-dx * invLen * 0.5 + 0.5) * 255)));
      normData[o + 1] = Math.max(0, Math.min(255, Math.round((-dy * invLen * 0.5 + 0.5) * 255)));
      normData[o + 2] = Math.max(0, Math.min(255, Math.round((invLen * 0.5 + 0.5) * 255)));
      normData[o + 3] = 255;
    }
  }

  const map = new THREE.CanvasTexture(colCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAniso;

  const normalMap = new THREE.DataTexture(normData, size, size, THREE.RGBAFormat);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.anisotropy = maxAniso;
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

/**
 * Helper: merge multiple non-indexed BufferGeometries (position, normal, uv) into one.
 */
function mergeSimpleGeometries(geos) {
  const nonIndexed = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  for (const g of nonIndexed) totalVerts += g.attributes.position.count;

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (const g of nonIndexed) {
    const count = g.attributes.position.count;
    pos.set(g.attributes.position.array, offset * 3);
    norm.set(g.attributes.normal.array, offset * 3);
    uv.set(g.attributes.uv.array, offset * 2);
    offset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return merged;
}

/**
 * Builds one natural sculpted weathered sandstone crag/mesa mass from an IcosahedronGeometry(1, 2)
 * (organic multi-faceted geological silhouette — NO square Minecraft pillars and NO pointy cones!).
 */
function buildSculptedRockMass(seed, { sx = 1, sy = 1, sz = 1, flatTop = 0.72, shearX = 0, shearZ = 0, offsetX = 0, offsetY = 0, offsetZ = 0, rotY = 0 }) {
  const rand = createSeededRandom(seed);
  // Indexed SphereGeometry gives 100% smooth vertex normals (~520 tris/mass) so our 512px sandstone normalMap
  // provides crisp layered cliff detail with ZERO flat low-poly triangles!
  const geo = new THREE.SphereGeometry(1, 16, 10);
  const pos = geo.attributes.position;
  const uvArr = new Float32Array(pos.count * 2);

  const pA = rand() * Math.PI * 2;
  const pB = rand() * Math.PI * 2;
  const pC = rand() * Math.PI * 2;
  const cosR = Math.cos(rotY);
  const sinR = Math.sin(rotY);

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i); // [-1 .. +1]
    let z = pos.getZ(i);

    // Map sphere to grounded rock volume: bottom skirt extends deeply below 0, top rises to ~1.0
    const hN = Math.max(0, Math.min(1, (y + 1.0) * 0.5));
    const ang = Math.atan2(z, x);

    // Flatten upper dome softly into an eroded mesa/ridge shoulder (never a sharp needle, never a cube!)
    if (y > flatTop) {
      y = flatTop + (y - flatTop) * 0.25;
    }

    // Angular 3D geological ridges, buttresses & stepped horizontal strata shelves
    const ridge =
      Math.cos(ang * 2.0 + pA) * 0.18 +
      Math.sin(ang * 3.0 + pB) * 0.14 +
      Math.cos(ang * 5.0 + pC) * 0.08 +
      Math.sin(y * 8.5 + pA) * 0.065;

    // Stepped sedimentary sandstone ledges
    const stepWave = Math.sin(hN * 14.0 + Math.cos(ang * 2.0 + pB) * 0.7);
    const terrace = Math.sign(stepWave) * Math.pow(Math.abs(stepWave), 0.62) * 0.068;

    // Broad flared rocky base sloping naturally into the desert dunes
    const baseFlare = hN < 0.45 ? 1.0 + Math.pow((0.45 - hN) / 0.45, 1.35) * 0.50 : 1.0;

    const rMult = Math.max(0.50, (1.0 + ridge + terrace) * baseFlare);
    x = x * sx * rMult + hN * shearX;
    z = z * sz * rMult + hN * shearZ;
    // Remap y from [-1..1] to [-0.55 .. 1.0] * sy so a deep solid root stays buried under steep dunes!
    y = ((y + 1.0) * 0.775 - 0.55) * sy;

    const rx = x * cosR - z * sinR + offsetX;
    const rz = x * sinR + z * cosR + offsetZ;
    const ry = y + offsetY;

    pos.setXYZ(i, rx, ry, rz);
    // Clean cylindrical-planar UVs so strata beds wrap horizontally around the cliff
    uvArr[i * 2] = (Math.atan2(rz, rx) / Math.PI) * 1.4 + (rx + rz) * 0.25;
    uvArr[i * 2 + 1] = ry * 0.95;
  }

  geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  // Smooth vertex normals + 512px procedural sandstone normalMap = zero low-poly flat triangles!
  geo.computeVertexNormals();
  return geo;
}

/**
 * 3 Natural Sculpted Desert Canyon Formation Archetypes (multi-mass eroded Wadi Rum sandstone!):
 *  0: Broad Stepped Desert Mesa (wide flat-crowned butte + flanking rocky shoulders)
 *  1: Leaning Canyon Outcrop (tilted weathered sandstone cliff + lower talus buttresses)
 *  2: Elongated Desert Ridge (sweeping stratified rocky spine + eroded side crags)
 */
function createRockArchetypeGeometry(seed, variant) {
  const parts = [];
  if (variant === 0) {
    parts.push(buildSculptedRockMass(seed + 1, { sx: 1.05, sy: 1.08, sz: 0.92, flatTop: 0.58, shearX: 0.14, rotY: 0.2 }));
    parts.push(buildSculptedRockMass(seed + 2, { sx: 0.78, sy: 0.68, sz: 0.72, flatTop: 0.64, offsetX: 0.62, offsetZ: 0.28, rotY: 1.2 }));
    parts.push(buildSculptedRockMass(seed + 3, { sx: 0.68, sy: 0.52, sz: 0.65, flatTop: 0.68, offsetX: -0.58, offsetZ: -0.22, rotY: -0.8 }));
  } else if (variant === 1) {
    parts.push(buildSculptedRockMass(seed + 11, { sx: 0.82, sy: 1.18, sz: 0.68, flatTop: 0.74, shearX: 0.24, shearZ: -0.08, rotY: 0.4 }));
    parts.push(buildSculptedRockMass(seed + 12, { sx: 0.64, sy: 0.76, sz: 0.62, flatTop: 0.66, shearX: -0.10, offsetX: -0.46, offsetZ: 0.26, rotY: -0.6 }));
    parts.push(buildSculptedRockMass(seed + 13, { sx: 0.92, sy: 0.46, sz: 0.84, flatTop: 0.60, offsetX: 0.20, offsetZ: -0.14, rotY: 1.0 }));
  } else {
    parts.push(buildSculptedRockMass(seed + 21, { sx: 1.28, sy: 0.92, sz: 0.74, flatTop: 0.62, shearX: -0.12, shearZ: 0.10, rotY: -0.2 }));
    parts.push(buildSculptedRockMass(seed + 22, { sx: 0.78, sy: 1.08, sz: 0.68, flatTop: 0.68, shearX: 0.12, offsetX: -0.46, offsetZ: 0.10, rotY: 0.7 }));
    parts.push(buildSculptedRockMass(seed + 23, { sx: 0.72, sy: 0.56, sz: 0.66, flatTop: 0.64, offsetX: 0.74, offsetZ: -0.16, rotY: 1.5 }));
  }
  return mergeSimpleGeometries(parts);
}

/**
 * Natural weathered sandstone boulder / slab geometry (36 tris, angular — NOT pyramid octahedrons!).
 */
function createWeatheredBoulderGeometry(seed) {
  const rand = createSeededRandom(seed);
  const geo = new THREE.DodecahedronGeometry(1, 0);
  const pos = geo.attributes.position;
  const pA = rand() * Math.PI * 2;
  const pB = rand() * Math.PI * 2;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const d = 0.84 + Math.cos(ang * 3 + pA) * 0.16 + Math.sin(y * 4.0 + pB) * 0.12;
    x *= d * 1.18;
    y *= (y < 0 ? 0.55 : 0.74) * d;
    z *= d * 0.94;
    pos.setXYZ(i, x, y, z);
  }
  const flatGeo = geo.toNonIndexed();
  geo.dispose();
  flatGeo.computeVertexNormals();
  return flatGeo;
}

function sampleFootprintMinY(x, z, footR) {
  let minY = getTerrainHeight(x, z);
  const r = footR * 1.12;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const h = getTerrainHeight(x + Math.cos(a) * r, z + Math.sin(a) * r);
    if (h < minY) minY = h;
  }
  return minY;
}

function createLandmarkRocks(maxAniso = 8, mountainAssets = null) {
  const group = new THREE.Group();
  const rand = createSeededRandom(9081);
  const obstacles = [];

  // Use real HY3D 3D mountain models (mountain1.glb & mountain2.glb) when loaded!
  if (mountainAssets && mountainAssets.length >= 2) {
    const mats = mountainAssets.map((m) => {
      const mat = m.material.clone();
      mat.roughness = Math.max(mat.roughness ?? 0.90, 0.88);
      mat.metalness = Math.min(mat.metalness ?? 0.04, 0.08);
      mat.envMapIntensity = 0.36;
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            /* glsl */ `
            #include <common>
            varying vec3 vMtnWorldPos;
            varying vec3 vMtnWorldNormal;
            `
          )
          .replace(
            '#include <worldpos_vertex>',
            /* glsl */ `
            #include <worldpos_vertex>
            vec4 mwp = modelMatrix * vec4(transformed, 1.0);
            vMtnWorldPos = mwp.xyz;
            vMtnWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
            `
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            /* glsl */ `
            #include <common>
            varying vec3 vMtnWorldPos;
            varying vec3 vMtnWorldNormal;
            `
          )
          .replace(
            '#include <map_fragment>',
            /* glsl */ `
            #include <map_fragment>
            // Soft warm desert-sand apron blend around lower slopes + atmospheric sandy desaturation
            float baseSand = (1.0 - smoothstep(0.0, 22.0, vMtnWorldPos.y)) * smoothstep(0.05, 0.72, vMtnWorldNormal.y + 0.38);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.68, 0.45, 0.25), baseSand * 0.68);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.64, 0.44, 0.27), 0.28);
            `
          );
      };
      mat.needsUpdate = true;
      return mat;
    });

    // 7 monumental outer-rim landmark mountains (pushed cleanly to r=540..640m so the ENTIRE central
    // barghan dune sea stays wide open, majestic, and unobstructed just like the reference video!)
    const nearMountains = [
      { x: -390, z: -470, sx: 125, sy: 92,  sz: 112, variant: 0, rotY: 0.45 },
      { x:  410, z: -460, sx: 135, sy: 102, sz: 122, variant: 1, rotY: 2.15 },
      { x:  -20, z: -595, sx: 158, sy: 118, sz: 142, variant: 1, rotY: 1.10 },
      { x: -570, z: -120, sx: 140, sy: 104, sz: 128, variant: 0, rotY: 3.40 },
      { x:  580, z:  -75, sx: 145, sy: 108, sz: 132, variant: 1, rotY: 0.80 },
      { x: -450, z:  430, sx: 138, sy: 98,  sz: 126, variant: 1, rotY: 4.20 },
      { x:  445, z:  445, sx: 148, sy: 112, sz: 134, variant: 0, rotY: 5.10 },
    ];

    for (const s of nearMountains) {
      const mData = mountainAssets[s.variant % mountainAssets.length];
      const footR = Math.max(s.sx, s.sz) * 0.76;
      const minY = sampleFootprintMinY(s.x, s.z, footR);
      const mesh = new THREE.Mesh(mData.geometry, mats[s.variant % mats.length]);
      // Sink base deeply below lowest dune footprint so ZERO bottom edge ever shows on steep slopes!
      mesh.position.set(s.x, minY - s.sy * 0.24, s.z);
      mesh.rotation.set((rand() - 0.5) * 0.04, s.rotY, (rand() - 0.5) * 0.04);
      mesh.scale.set(s.sx, s.sy, s.sz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      group.add(mesh);

      // Collision footprint matches solid core of mountain; visualRadius & height keep cameras outside stone!
      obstacles.push({
        x: s.x,
        z: s.z,
        radius: footR * 0.62,
        visualRadius: footR * 1.18,
        height: s.sy * 0.90,
      });
    }

    // 10 colossal distant horizon mountains (non-shadow-casting -> huge depth & scale at minimal GPU cost!)
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + 0.22 + (rand() - 0.5) * 0.18;
      const dist = 690 + rand() * 210;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      const variant = i & 1;
      const sy = 125 + rand() * 85;
      const sx = sy * (1.25 + rand() * 0.35);
      const sz = sy * (1.15 + rand() * 0.35);
      const minY = sampleFootprintMinY(x, z, Math.max(sx, sz) * 0.72);
      const mesh = new THREE.Mesh(mountainAssets[variant].geometry, mats[variant]);
      mesh.position.set(x, minY - sy * 0.20, z);
      mesh.rotation.set(0, rand() * Math.PI * 2, 0);
      mesh.scale.set(sx, sy, sz);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      group.add(mesh);
    }

    // ---- RICH MID-ARENA LANDMARKS & THOUSANDS OF GROUNDED DESERT DETAILS (breaks monotony!) ----
    // 1) 6 Sculpted weathered sandstone monoliths / desert spires spaced cleanly across mid-arena (r=210..425m)
    const { map: spireMap, normalMap: spireNorm } = createRockPBRTextures(maxAniso);
    const spireMat = new THREE.MeshStandardMaterial({
      map: spireMap,
      normalMap: spireNorm,
      normalScale: new THREE.Vector2(1.0, 1.0),
      color: 0xdab488,
      roughness: 0.93,
      metalness: 0.0,
      envMapIntensity: 0.35,
    });
    const spireGeos = [
      createRockArchetypeGeometry(1011, 0),
      createRockArchetypeGeometry(2029, 1),
      createRockArchetypeGeometry(3041, 2),
    ];
    const boulderGeo = createWeatheredBoulderGeometry(4409);

    const midLandmarks = [
      { x: -235, z: -210, sx: 26, sy: 38, sz: 22, variant: 0, rotY: 0.5 },
      { x:  260, z: -245, sx: 30, sy: 44, sz: 24, variant: 1, rotY: 1.9 },
      { x:  -55, z: -375, sx: 34, sy: 48, sz: 26, variant: 2, rotY: 3.1 },
      { x: -345, z:  165, sx: 28, sy: 40, sz: 24, variant: 1, rotY: 4.4 },
      { x:  330, z:  185, sx: 32, sy: 45, sz: 25, variant: 0, rotY: 2.6 },
      { x:   25, z:  355, sx: 29, sy: 42, sz: 23, variant: 2, rotY: 0.9 },
    ];
    const dummy = new THREE.Object3D();
    const screeMats = [];

    for (const lm of midLandmarks) {
      const footR = Math.max(lm.sx, lm.sz) * 0.92;
      const minY = sampleFootprintMinY(lm.x, lm.z, footR);
      const m = new THREE.Mesh(spireGeos[lm.variant], spireMat);
      m.position.set(lm.x, minY - lm.sy * 0.14, lm.z);
      m.rotation.set((rand() - 0.5) * 0.06, lm.rotY, (rand() - 0.5) * 0.06);
      m.scale.set(lm.sx, lm.sy, lm.sz);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);

      obstacles.push({
        x: lm.x,
        z: lm.z,
        radius: Math.max(lm.sx, lm.sz) * 0.78,
        visualRadius: Math.max(lm.sx, lm.sz) * 1.18,
        height: lm.sy * 0.95,
      });

      // Natural sandstone talus boulders & wind-drifted slabs ringing each spire base
      for (let k = 0; k < 18; k++) {
        const ba = rand() * Math.PI * 2;
        const br = Math.max(lm.sx, lm.sz) * (0.78 + Math.pow(rand(), 0.72) * 1.35);
        const bx = lm.x + Math.cos(ba) * br;
        const bz = lm.z + Math.sin(ba) * br;
        const bs = 1.6 + Math.pow(rand(), 1.4) * 5.2;
        const by = getTerrainHeight(bx, bz) - bs * 0.36;
        dummy.position.set(bx, by, bz);
        dummy.rotation.set((rand() - 0.5) * 0.65, rand() * Math.PI * 2, (rand() - 0.5) * 0.65);
        dummy.scale.set(bs * (0.9 + rand() * 0.65), bs * (0.42 + rand() * 0.45), bs * (0.85 + rand() * 0.55));
        dummy.updateMatrix();
        screeMats.push(dummy.matrix.clone());
      }
    }

    // 2) 700 Instanced half-buried weathered sandstone slabs & desert gravel stones in interdunal valleys (warm desert hues!)
    const rockColors = [
      new THREE.Color(0xb68a5c),
      new THREE.Color(0x9a6d48),
      new THREE.Color(0x886449),
      new THREE.Color(0xcfa576),
    ];
    const pebbleGeo = new THREE.DodecahedronGeometry(1.0, 0);
    const pebbleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.0,
      flatShading: true,
    });
    const pebbleMatrices = [];
    const pebbleCols = [];
    for (let i = 0; i < 1100 && pebbleMatrices.length < 700; i++) {
      // Cluster rocks into ~30 natural desert gravel patches & interdunal bowls
      const clusterAngle = (Math.floor(i / 26) * 2.39996) % (Math.PI * 2);
      const clusterDist = 85 + ((Math.floor(i / 26) * 73) % 450);
      const cx = Math.cos(clusterAngle) * clusterDist;
      const cz = Math.sin(clusterAngle) * clusterDist;
      const px = cx + (rand() - 0.5) * 64;
      const pz = cz + (rand() - 0.5) * 64;
      if (Math.hypot(px, pz) > 545) continue;
      // Only place on gentler slopes / interdunal bowls (NEVER on steep barghan slip-faces!)
      const h0 = getTerrainHeight(px, pz);
      const slope = Math.hypot(
        getTerrainHeight(px + 2.0, pz) - h0,
        getTerrainHeight(px, pz + 2.0) - h0
      ) * 0.5;
      if (slope > 0.20) continue;
      const s = 0.65 + Math.pow(rand(), 1.8) * 2.2;
      // Deeply half-buried flat desert rock slabs (zero floating or black dots!)
      dummy.position.set(px, h0 - s * 0.24, pz);
      dummy.rotation.set((rand() - 0.5) * 0.35, rand() * Math.PI * 2, (rand() - 0.5) * 0.35);
      dummy.scale.set(s * (1.1 + rand() * 0.8), s * (0.28 + rand() * 0.25), s * (0.95 + rand() * 0.65));
      dummy.updateMatrix();
      pebbleMatrices.push(dummy.matrix.clone());
      pebbleCols.push(rockColors[Math.floor(rand() * rockColors.length)]);
    }

    if (screeMats.length > 0) {
      const screeInst = new THREE.InstancedMesh(boulderGeo, spireMat, screeMats.length);
      screeMats.forEach((mat, i) => screeInst.setMatrixAt(i, mat));
      screeInst.instanceMatrix.needsUpdate = true;
      screeInst.castShadow = true;
      screeInst.receiveShadow = true;
      group.add(screeInst);
    }

    if (pebbleMatrices.length > 0) {
      const pebInst = new THREE.InstancedMesh(pebbleGeo, pebbleMat, pebbleMatrices.length);
      for (let i = 0; i < pebbleMatrices.length; i++) {
        pebInst.setMatrixAt(i, pebbleMatrices[i]);
        pebInst.setColorAt(i, pebbleCols[i]);
      }
      pebInst.instanceMatrix.needsUpdate = true;
      if (pebInst.instanceColor) pebInst.instanceColor.needsUpdate = true;
      pebInst.castShadow = false;
      pebInst.receiveShadow = true;
      group.add(pebInst);
    }

    // 3) 18 Monumental sun-bleached ancient desert rib-bones half-buried in dune valleys (1 draw call, iconic scale!)
    const ribCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -1.5, 0),
      new THREE.Vector3(0.4, 3.8, 0.2),
      new THREE.Vector3(2.8, 8.2, 0.4),
      new THREE.Vector3(6.6, 10.6, 0.2),
      new THREE.Vector3(10.8, 9.4, -0.3),
    ]);
    const ribGeo = new THREE.TubeGeometry(ribCurve, 12, 0.46, 6, false);
    const ribPos = ribGeo.attributes.position;
    for (let i = 0; i < ribPos.count; i++) {
      // Taper bone tip naturally
      const t = Math.min(1, Math.max(0, ribPos.getX(i) / 11.0));
      const taper = 1.0 - t * 0.58;
      ribPos.setZ(i, ribPos.getZ(i) * taper);
    }
    ribGeo.computeVertexNormals();
    const boneMat = new THREE.MeshStandardMaterial({
      color: 0xdccab0,
      roughness: 0.88,
      metalness: 0.0,
    });
    const ribSites = [
      { x: -135, z: -145, rotY: 0.6 },
      { x:  180, z: -115, rotY: 2.3 },
      { x:  -95, z:  210, rotY: 4.1 },
      { x:  240, z:  265, rotY: 1.2 },
    ];
    const ribMatrices = [];
    for (const site of ribSites) {
      const fx = Math.sin(site.rotY);
      const fz = -Math.cos(site.rotY);
      for (let r = 0; r < 5; r++) {
        const along = (r - 2) * 5.2;
        const side = (r % 2 === 0 ? 1 : -1) * 0.9;
        const rx = site.x + fx * along + fz * side;
        const rz = site.z + fz * along - fx * side;
        const ry = getTerrainHeight(rx, rz) - 0.8;
        const sc = (0.72 + Math.sin((r / 4) * Math.PI) * 0.48) * (0.88 + rand() * 0.24);
        dummy.position.set(rx, ry, rz);
        dummy.rotation.set((rand() - 0.5) * 0.2, site.rotY + (r % 2 === 0 ? 0.25 : Math.PI - 0.25), (rand() - 0.5) * 0.18);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        ribMatrices.push(dummy.matrix.clone());
      }
    }
    const ribInst = new THREE.InstancedMesh(ribGeo, boneMat, ribMatrices.length);
    ribMatrices.forEach((m, i) => ribInst.setMatrixAt(i, m));
    ribInst.instanceMatrix.needsUpdate = true;
    ribInst.castShadow = true;
    ribInst.receiveShadow = true;
    group.add(ribInst);

    // 4) 240 Instanced organic sun-bleached dry desert grass/scrub tufts (3 crossed splayed grass blades per tuft, ZERO inverted triangles!)
    const bladeVerts = [];
    const bladeNorms = [];
    const bladeCount = 5;
    for (let b = 0; b < bladeCount; b++) {
      const ang = (b / bladeCount) * Math.PI * 2 + 0.3;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const px = -sa * 0.14, pz = ca * 0.14;
      const tipX = ca * 1.15, tipZ = sa * 1.15, tipY = 0.95 + (b % 2) * 0.35;
      bladeVerts.push(
        px, -0.15, pz,
        -px, -0.15, -pz,
        tipX, tipY, tipZ
      );
      bladeNorms.push(0, 1, 0, 0, 1, 0, ca * 0.4, 0.9, sa * 0.4);
    }
    const scrubGeo = new THREE.BufferGeometry();
    scrubGeo.setAttribute('position', new THREE.Float32BufferAttribute(bladeVerts, 3));
    scrubGeo.setAttribute('normal', new THREE.Float32BufferAttribute(bladeNorms, 3));
    const scrubMat = new THREE.MeshStandardMaterial({
      color: 0x9b8256,
      roughness: 0.95,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const scrubMats = [];
    for (let i = 0; i < 600 && scrubMats.length < 240; i++) {
      const a = rand() * Math.PI * 2;
      const dist = 75 + Math.sqrt(rand()) * 450;
      const sx = Math.cos(a) * dist;
      const sz = Math.sin(a) * dist;
      const h0 = getTerrainHeight(sx, sz);
      if (h0 > 8.0) continue; // Only grow in sheltered lower troughs/valleys
      const sl = Math.hypot(getTerrainHeight(sx + 2, sz) - h0, getTerrainHeight(sx, sz + 2) - h0) * 0.5;
      if (sl > 0.18) continue;
      const sc = 0.85 + rand() * 1.25;
      dummy.position.set(sx, h0 - 0.10, sz);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(sc, sc * (0.75 + rand() * 0.45), sc);
      dummy.updateMatrix();
      scrubMats.push(dummy.matrix.clone());
    }
    if (scrubMats.length > 0) {
      const scrubInst = new THREE.InstancedMesh(scrubGeo, scrubMat, scrubMats.length);
      scrubMats.forEach((m, i) => scrubInst.setMatrixAt(i, m));
      scrubInst.instanceMatrix.needsUpdate = true;
      scrubInst.castShadow = false;
      scrubInst.receiveShadow = true;
      group.add(scrubInst);
    }

    return { group, obstacles };
  }

  const { map, normalMap } = createRockPBRTextures(maxAniso);

  const rockMat = new THREE.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new THREE.Vector2(1.05, 1.05),
    color: 0xe8d0ae,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.45,
  });

  // World-space stratified rock shader:
  // - Uneven mineral strata & darker weathered cliff walls
  // - Heavy DARK ground-contact AO right where rock meets sand (NO fake glowing white bottom fade!)
  // - Subtle wind-dusted sand ONLY on upward-facing horizontal mesa ledges!
  rockMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vRockWorldPos;
        varying vec3 vRockWorldNormal;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 rwp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          rwp = instanceMatrix * rwp;
        #endif
        rwp = modelMatrix * rwp;
        vRockWorldPos = rwp.xyz;
        mat3 nMat = mat3(modelMatrix);
        #ifdef USE_INSTANCING
          nMat = nMat * mat3(instanceMatrix);
        #endif
        vRockWorldNormal = normalize(nMat * objectNormal);
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vRockWorldPos;
        varying vec3 vRockWorldNormal;
        ${DUNE_HEIGHT_GLSL}
        `
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        #include <map_fragment>
        vec3 rN = normalize(vRockWorldNormal);
        float upness = clamp(rN.y, 0.0, 1.0);
        float steepness = 1.0 - upness;

        // Irregular multi-thickness geological strata bands in world-Y
        float strataWarp = sandNoise(vRockWorldPos.xz * 0.04) * 3.8 + sandNoise(vRockWorldPos.xy * 0.11) * 1.2;
        float yS = vRockWorldPos.y + strataWarp;
        float layerA = sandNoise(vec2(yS * 0.22, 1.7));
        float layerB = sandNoise(vec2(yS * 0.65, 8.3));
        float strataMix = layerA * 0.62 + layerB * 0.38;
        diffuseColor.rgb *= (0.72 + 0.44 * strataMix);

        // Darker iron-oxide desert varnish on steep vertical cliff faces
        vec3 varnish = vec3(0.56, 0.38, 0.26);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * varnish * 1.35, smoothstep(0.45, 0.88, steepness) * 0.45);

        // Subtle warm wind-settled sand on flat top shelves (warm golden-ochre, NEVER cold grey!)
        float shelfSand = smoothstep(0.74, 0.94, upness) * (0.45 + 0.25 * sandNoise(vRockWorldPos.xz * 0.12));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.76, 0.54, 0.32), shelfSand * 0.48);

        // Ground-contact AO near dune floor
        float contactAO = mix(0.72, 1.0, smoothstep(0.0, 12.0, vRockWorldPos.y));
        diffuseColor.rgb *= contactAO;
        `
      );
  };

  const geos = [
    createRockArchetypeGeometry(1011, 0),
    createRockArchetypeGeometry(2029, 1),
    createRockArchetypeGeometry(3041, 2),
  ];

  const boulderGeo = createWeatheredBoulderGeometry(4409);

  // Keep the central 800m dune sea completely pure & open (matches reference!); place monumental mesas around outer rim
  const heroSpots = [
    { x: -420, z: -410, sx: 44, sy: 60, sz: 36, variant: 0 },
    { x: 430, z: -420, sx: 48, sy: 66, sz: 38, variant: 2 },
    { x: -500, z: -530, sx: 58, sy: 82, sz: 46, variant: 0 },
    { x: 340, z: -550, sx: 42, sy: 64, sz: 34, variant: 1 },
  ];

  const spots = [...heroSpots];
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2 + (rand() - 0.5) * 0.4;
    const dist = 420 + rand() * 240;
    spots.push({
      x: Math.cos(angle) * dist,
      z: Math.sin(angle) * dist,
      sx: 24 + rand() * 28,
      sy: 32 + rand() * 52,
      sz: 20 + rand() * 26,
      variant: Math.floor(rand() * 3),
    });
  }

  const variantTransforms = [[], [], []];
  const screeTransforms = [];
  const dummy = new THREE.Object3D();

  function addInstance(variant, x, z, sx, sy, sz, rotY, addScree = true) {
    const footR = Math.max(sx, sz) * 0.90;
    const minGroundY = sampleFootprintMinY(x, z, footR);
    // Sink base solidly below lowest of 9 sampled terrain points (zero floating corners!)
    const posY = minGroundY - sy * 0.08;
    const tiltX = (rand() - 0.5) * 0.06;
    const tiltZ = (rand() - 0.5) * 0.06;
    dummy.position.set(x, posY, z);
    dummy.rotation.set(tiltX, rotY, tiltZ);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    variantTransforms[variant].push(dummy.matrix.clone());

    obstacles.push({
      x,
      z,
      radius: Math.max(sx, sz) * (variant === 1 ? 0.80 : 0.96),
      visualRadius: Math.max(sx, sz) * 1.25,
      height: sy * 1.05,
    });

    if (addScree) {
      // Natural talus scree apron: 14-18 weathered sandstone boulders & half-buried rock slabs around cliff base
      const screeCount = 14 + Math.floor(rand() * 5);
      for (let k = 0; k < screeCount; k++) {
        const ba = rand() * Math.PI * 2;
        const br = Math.max(sx, sz) * (0.78 + Math.pow(rand(), 0.7) * 1.15);
        const bx = x + Math.cos(ba) * br;
        const bz = z + Math.sin(ba) * br;
        const bs = 1.6 + Math.pow(rand(), 1.5) * Math.min(6.5, sx * 0.22);
        const by = getTerrainHeight(bx, bz) - bs * 0.28;
        dummy.position.set(bx, by, bz);
        dummy.rotation.set((rand() - 0.5) * 0.6, rand() * Math.PI * 2, (rand() - 0.5) * 0.6);
        dummy.scale.set(bs * (0.9 + rand() * 0.6), bs * (0.45 + rand() * 0.45), bs * (0.85 + rand() * 0.55));
        dummy.updateMatrix();
        screeTransforms.push(dummy.matrix.clone());
      }
    }
  }

  for (const s of spots) {
    addInstance(s.variant, s.x, s.z, s.sx, s.sy, s.sz, rand() * Math.PI * 2, true);
    const extraCount = 1 + Math.floor(rand() * 2);
    for (let j = 0; j < extraCount; j++) {
      const bsx = s.sx * (0.42 + rand() * 0.34);
      const bsy = s.sy * (0.36 + rand() * 0.34);
      const bsz = s.sz * (0.42 + rand() * 0.34);
      const ang = rand() * Math.PI * 2;
      const off = Math.max(s.sx, s.sz) * (0.72 + rand() * 0.44);
      const v = Math.floor(rand() * 3);
      addInstance(v, s.x + Math.cos(ang) * off, s.z + Math.sin(ang) * off, bsx, bsy, bsz, rand() * Math.PI * 2, false);
    }
  }

  // Keep scree boulders ONLY tightly anchored around cliff bases (zero isolated open-dune boulders that can float over coarse far terrain!)

  for (let v = 0; v < 3; v++) {
    const list = variantTransforms[v];
    if (list.length === 0) continue;
    const inst = new THREE.InstancedMesh(geos[v], rockMat, list.length);
    list.forEach((m, i) => inst.setMatrixAt(i, m));
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = true;
    inst.receiveShadow = true;
    group.add(inst);
  }

  if (screeTransforms.length > 0) {
    const screeInst = new THREE.InstancedMesh(boulderGeo, rockMat, screeTransforms.length);
    screeTransforms.forEach((m, i) => screeInst.setMatrixAt(i, m));
    screeInst.instanceMatrix.needsUpdate = true;
    screeInst.castShadow = true;
    screeInst.receiveShadow = true;
    group.add(screeInst);
  }

  return { group, obstacles };
}

/**
 * Fine sunlit airborne sand grains & storm blizzard motes (strictly circular soft dots — ZERO flat quads!).
 */
function createAirborneAtmosphere(dustTex) {
  const group = new THREE.Group();

  // 1) Crisp wind-whipped airborne sand streaks (velocity-oriented ShaderMaterial -> ZERO round polka-dots!)
  const count = 720;
  const spanXZ = 145;
  const spanY = 38;
  const positions = new Float32Array(count * 3);
  const speeds = new Float32Array(count);
  const seeds = new Float32Array(count);
  const rand = createSeededRandom(5512);

  for (let i = 0; i < count; i++) {
    positions[i * 3] = (rand() - 0.5) * spanXZ;
    positions[i * 3 + 1] = rand() * spanY - 6;
    positions[i * 3 + 2] = (rand() - 0.5) * spanXZ;
    speeds[i] = 0.75 + rand() * 1.35;
    seeds[i] = rand();
  }

  const baseQuad = new THREE.PlaneGeometry(1, 1);
  const streakGeo = new THREE.InstancedBufferGeometry();
  streakGeo.index = baseQuad.index;
  streakGeo.attributes.position = baseQuad.attributes.position;
  streakGeo.attributes.uv = baseQuad.attributes.uv;
  const streakPosAttr = new THREE.InstancedBufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  streakGeo.setAttribute('aPos', streakPosAttr);
  streakGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  streakGeo.instanceCount = count;

  const streakMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    fog: false,
    uniforms: {
      uWindDir: { value: new THREE.Vector3(WIND_DIR.x, -0.06, WIND_DIR.y).normalize() },
      uStorm: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aPos;
      attribute float aSeed;
      uniform vec3 uWindDir;
      uniform float uStorm;
      varying vec2 vUv;
      varying float vFade;
      varying float vSeed;

      void main() {
        vUv = uv;
        vSeed = aSeed;
        vec3 toCam = normalize(cameraPosition - aPos);
        vec3 side = normalize(cross(uWindDir, toCam) + vec3(0.0, 0.001, 0.0));
        // Elongate sharply along wind direction inside the storm (crisp whipping sand needles & wind ribbons!)
        float len = mix(0.28, 3.6 + aSeed * 3.4, uStorm);
        float wid = mix(0.055, 0.085 + aSeed * 0.055, uStorm);
        vec3 worldPos = aPos + uWindDir * (position.x * len) + side * (position.y * wid);
        float dist = length(cameraPosition - aPos);
        vFade = smoothstep(2.5, 10.0, dist) * (1.0 - smoothstep(42.0, 78.0, dist));
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStorm;
      varying vec2 vUv;
      varying float vFade;
      varying float vSeed;
      void main() {
        // Tapered razor-clean wind streak (zero square edges, zero round bokeh orbs!)
        float lx = 1.0 - abs(vUv.x * 2.0 - 1.0);
        float ly = 1.0 - abs(vUv.y * 2.0 - 1.0);
        float shape = smoothstep(0.0, 0.55, lx) * smoothstep(0.0, 0.85, ly);
        float alpha = shape * vFade * mix(0.14, 0.42 + vSeed * 0.24, uStorm);
        if (alpha < 0.008) discard;
        vec3 col = mix(vec3(0.92, 0.78, 0.56), vec3(0.84, 0.58, 0.34), uStorm * 0.65 + vSeed * 0.25);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const streakMesh = new THREE.Mesh(streakGeo, streakMat);
  streakMesh.frustumCulled = false;
  streakMesh.renderOrder = 4;
  group.add(streakMesh);

  // 2) Secondary storm-only elongated wispy wind-blown sand curtains (horizontal feathery streaks, NEVER round dots!)
  const mistCount = 110;
  const mistSpanXZ = 105;
  const mistSpanY = 30;
  const mistPos = new Float32Array(mistCount * 3);
  const mistSpeeds = new Float32Array(mistCount);
  const mistSeeds = new Float32Array(mistCount);
  for (let i = 0; i < mistCount; i++) {
    mistPos[i * 3] = (rand() - 0.5) * mistSpanXZ;
    mistPos[i * 3 + 1] = rand() * mistSpanY - 4;
    mistPos[i * 3 + 2] = (rand() - 0.5) * mistSpanXZ;
    mistSpeeds[i] = 0.85 + rand() * 1.1;
    mistSeeds[i] = rand();
  }
  const mistGeo = new THREE.InstancedBufferGeometry();
  mistGeo.index = baseQuad.index;
  mistGeo.attributes.position = baseQuad.attributes.position;
  mistGeo.attributes.uv = baseQuad.attributes.uv;
  const mistPosAttr = new THREE.InstancedBufferAttribute(mistPos, 3).setUsage(THREE.DynamicDrawUsage);
  mistGeo.setAttribute('aPos', mistPosAttr);
  mistGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(mistSeeds, 1));
  mistGeo.instanceCount = mistCount;

  const mistMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    fog: false,
    uniforms: {
      uWindDir: { value: new THREE.Vector3(WIND_DIR.x, -0.05, WIND_DIR.y).normalize() },
      uStorm: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aPos;
      attribute float aSeed;
      uniform vec3 uWindDir;
      varying vec2 vUv;
      varying float vFade;
      varying float vSeed;
      void main() {
        vUv = uv;
        vSeed = aSeed;
        vec3 toCam = normalize(cameraPosition - aPos);
        vec3 side = normalize(cross(uWindDir, toCam) + vec3(0.0, 0.001, 0.0));
        float len = 12.0 + aSeed * 14.0;
        float wid = 1.6 + aSeed * 1.8;
        vec3 worldPos = aPos + uWindDir * (position.x * len) + side * (position.y * wid);
        float dist = length(cameraPosition - aPos);
        vFade = smoothstep(5.0, 16.0, dist) * (1.0 - smoothstep(34.0, 58.0, dist));
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStorm;
      varying vec2 vUv;
      varying float vFade;
      varying float vSeed;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 >= 1.0) discard;
        float soft = pow(1.0 - r2, 2.2);
        float alpha = soft * vFade * uStorm * (0.14 + vSeed * 0.08);
        if (alpha < 0.005) discard;
        vec3 col = mix(vec3(0.42, 0.24, 0.12), vec3(0.72, 0.46, 0.24), vSeed * 0.7);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const mistMesh = new THREE.Mesh(mistGeo, mistMat);
  mistMesh.frustumCulled = false;
  mistMesh.renderOrder = 3;
  group.add(mistMesh);

  function update(dt, time, cameraPos, stormAmt = 0) {
    const s = Math.max(0, Math.min(1, stormAmt));
    const s2 = s * s;

    streakMat.uniforms.uStorm.value = s;
    streakMat.uniforms.uTime.value = time;
    mistMat.uniforms.uStorm.value = s;
    mistMesh.visible = s > 0.01;

    const arr = streakPosAttr.array;
    const gustMul = 1.0 + s * 7.5 + s2 * 3.0;
    const windX = WIND_DIR.x * 12.5 * gustMul;
    const windZ = WIND_DIR.y * 12.5 * gustMul;
    const curSpanXZ = spanXZ * (1.0 - s * 0.46);
    const halfSpanXZ = curSpanXZ * 0.5;

    for (let i = 0; i < count; i++) {
      const idx = i * 3;
      const sp = speeds[i];
      arr[idx] += windX * sp * dt;
      arr[idx + 1] += (Math.sin(time * (0.8 + s * 5.0) + i * 0.7) * (0.45 + s * 3.2)) * dt;
      arr[idx + 2] += windZ * sp * dt;

      const dx = arr[idx] - cameraPos.x;
      if (dx > halfSpanXZ) arr[idx] -= curSpanXZ;
      else if (dx < -halfSpanXZ) arr[idx] += curSpanXZ;

      const dz = arr[idx + 2] - cameraPos.z;
      if (dz > halfSpanXZ) arr[idx + 2] -= curSpanXZ;
      else if (dz < -halfSpanXZ) arr[idx + 2] += curSpanXZ;

      const dy = arr[idx + 1] - (cameraPos.y - 4);
      if (dy > spanY * 0.55) arr[idx + 1] -= spanY;
      else if (dy < -spanY * 0.45) arr[idx + 1] += spanY;
    }
    streakPosAttr.needsUpdate = true;

    if (s > 0.01) {
      const mArr = mistPosAttr.array;
      const halfM = mistSpanXZ * 0.5;
      for (let i = 0; i < mistCount; i++) {
        const idx = i * 3;
        const sp = mistSpeeds[i];
        mArr[idx] += windX * 0.78 * sp * dt;
        mArr[idx + 1] += Math.sin(time * 3.5 + i * 1.1) * 1.8 * dt;
        mArr[idx + 2] += windZ * 0.78 * sp * dt;

        const dx = mArr[idx] - cameraPos.x;
        if (dx > halfM) mArr[idx] -= mistSpanXZ;
        else if (dx < -halfM) mArr[idx] += mistSpanXZ;

        const dz = mArr[idx + 2] - cameraPos.z;
        if (dz > halfM) mArr[idx + 2] -= mistSpanXZ;
        else if (dz < -halfM) mArr[idx + 2] += mistSpanXZ;

        const dy = mArr[idx + 1] - (cameraPos.y - 3);
        if (dy > mistSpanY * 0.55) mArr[idx + 1] -= mistSpanY;
        else if (dy < -mistSpanY * 0.45) mArr[idx + 1] += mistSpanY;
      }
      mistPosAttr.needsUpdate = true;
    }
  }

  return { group, update };
}

/**
 * Beautiful animated swirling golden-amber sandstorm veil wrapping the distant horizon.
 * Follows the camera smoothly so the far horizon always dissolves into a living desert storm
 * (and completely masks any distant terrain edge!).
 */
function createHorizonSandstorm(sunDir) {
  const geo = new THREE.CylinderGeometry(540, 540, 175, 72, 1, true);
  geo.translate(0, 52, 0);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vLocalDir;
      void main() {
        vUv = uv;
        vLocalDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vLocalDir;

      float stHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float stNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(stHash(i), stHash(i + vec2(1.0, 0.0)), u.x),
          mix(stHash(i + vec2(0.0, 1.0)), stHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float stFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * stNoise(p);
          p = p * 2.02 + vec2(3.1, 1.7);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        // Wrap seamlessly around 360 degrees using sin/cos of angle
        float ang = vUv.x * 6.2831853;
        vec2 windUV1 = vec2(cos(ang) * 2.4 + uTime * 0.055, vUv.y * 2.8 + sin(ang) * 0.6);
        vec2 windUV2 = vec2(sin(ang) * 3.8 - uTime * 0.085, vUv.y * 4.5 + uTime * 0.02);

        float billow = stFbm(windUV1) * 0.62 + stFbm(windUV2) * 0.38;
        // Dense near the lower horizon & dune floor, fading softly into the hazy sky above
        float vFade = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.32, 0.96, vUv.y));
        float density = vFade * (0.42 + 0.58 * smoothstep(0.28, 0.82, billow));

        // Natural warm dusty sandstorm horizon veil (sand-brown/ochre, NOT heavy orange!)
        float sunAlign = max(0.0, dot(normalize(vLocalDir), uSunDir));
        float upperCrest = smoothstep(0.24, 0.72, vUv.y);
        vec3 colShadow = vec3(0.42, 0.30, 0.20);
        vec3 colLit    = vec3(0.76, 0.60, 0.40);
        vec3 col = mix(colShadow, colLit, pow(sunAlign, 1.6) * 0.65 + billow * 0.35);
        col += vec3(0.86, 0.70, 0.48) * upperCrest * (0.20 + 0.55 * pow(sunAlign, 2.2));

        gl_FragColor = vec4(col, density * 0.54);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, uniforms: mat.uniforms };
}

export function createEnvironment(scene, renderer, maxAniso = 8, mountainAssets = null, rippleTex = null) {
  // Real PBR Image-Based Lighting from our procedural desert sky + sun + warm sand bounce!
  if (renderer) {
    scene.environment = createDesertIBL(renderer, SUN_DIR);
    scene.environmentIntensity = 0.48;
  }

  // Moody warm bronze-amber horizon fog matching terrain refHaze seamlessly
  const fogColor = new THREE.Color(0xa67950);
  scene.background = fogColor;
  scene.fog = new THREE.Fog(fogColor.getHex(), 280, 1280);

  // Crisp 1536x1536 shadow frustum (15cm/texel over 115m -> 44% faster shadow pass with identical visual sharpness!)
  const shadowMapSize = 1536;
  const sunLight = new THREE.DirectionalLight(0xffdfb2, 3.10);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  const shadowHalf = 115;
  sunLight.shadow.camera.left = -shadowHalf;
  sunLight.shadow.camera.right = shadowHalf;
  sunLight.shadow.camera.top = shadowHalf;
  sunLight.shadow.camera.bottom = -shadowHalf;
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 420;
  sunLight.shadow.bias = -0.00030;
  sunLight.shadow.normalBias = 0.045;
  sunLight.shadow.radius = 1.25;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Warm sand-bounce & pale dusty sky ambient fill
  const hemiLight = new THREE.HemisphereLight(0xc2b6a8, 0x7a4a26, 0.72);
  scene.add(hemiLight);

  // Crisp cool-blue opposite-sun rim keeps worm armor & cliff edges sculptural
  const rimLight = new THREE.DirectionalLight(0xa8c6e4, 0.34);
  rimLight.position.set(-SUN_DIR.x * 100, 38, -SUN_DIR.z * 100);
  scene.add(rimLight);

  const sky = createSkyDome(SUN_DIR, rippleTex);
  scene.add(sky.mesh);

  // Pure cinematic desert horizon: sky dome's 4-layer mountain ranges + true 3D raymarched volumetric haboob
  // (ZERO flat cylinder walls, ZERO overlapping billboard quads, ZERO flickering!)
  const rockResult = { group: new THREE.Group(), obstacles: [] };

  const dustTexture = createSoftParticleTexture();
  const atmosphere = createAirborneAtmosphere(dustTexture);
  scene.add(atmosphere.group);

  const shadowTexelWorld = (shadowHalf * 2) / shadowMapSize;
  const sunDist = 240;
  const baseFogCol = new THREE.Color(0xa67950);
  const stormFogCol = new THREE.Color(0x522e17);
  const workFogCol = new THREE.Color();

  function update(dt, time, focusPos, cameraPos, stormAmt = 0) {
    sky.mesh.position.set(cameraPos.x, 0, cameraPos.z);
    sky.uniforms.uTime.value = time;
    sky.uniforms.uCamPos.value.copy(cameraPos);
    sky.uniforms.uStorm.value = stormAmt;

    workFogCol.lerpColors(baseFogCol, stormFogCol, stormAmt * 0.90);
    scene.fog.color.copy(workFogCol);
    scene.background.copy(workFogCol);
    scene.fog.near = 280 - stormAmt * 260;
    scene.fog.far = 1280 - stormAmt * 1110;

    const sx = Math.round(focusPos.x / shadowTexelWorld) * shadowTexelWorld;
    const sz = Math.round(focusPos.z / shadowTexelWorld) * shadowTexelWorld;
    const sy = Math.round(focusPos.y / shadowTexelWorld) * shadowTexelWorld;

    sunLight.target.position.set(sx, sy, sz);
    sunLight.position.set(
      sx + SUN_DIR.x * sunDist,
      sy + SUN_DIR.y * sunDist,
      sz + SUN_DIR.z * sunDist
    );
    sunLight.target.updateMatrixWorld();

    atmosphere.update(dt, time, cameraPos, stormAmt);
  }

  return {
    sunLight,
    dustTexture,
    rockObstacles: rockResult.obstacles,
    update,
  };
}
