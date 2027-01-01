import * as THREE from 'three';
import { getTerrainHeight, SUN_DIR, WIND_DIR } from './terrain.js';
import { createNormalPuffTexture } from '../entities/sandwyrm.js';

/**
 * Unified Cinema-Grade Desert Sand Scatter, Ballistic Spray Curtain & Windblown Crest System
 * (1 single InstancedBufferGeometry draw call for Player + all nearby Bots + Windblown Dune Crests!):
 * - 960 depth-sorted volumetric puffs & velocity-stretched heavy falling sand sheets (pull + gravity)
 * - 1600 velocity-stretched razor-fine ballistic sand grains & sunlit quartz glints
 * - Samples baked dune shadows (uHeightTex.a) so sand in dune shadows turns rich dark umber,
 *   while sunlit spray glows warm golden-amber with forward backlit scatter!
 * - Premultiplied alpha blending handles volumetric clouds AND additive quartz glints in 1 pass.
 */
export function createDesertSandParticles(scene, terrain) {
  // Tight high-performance ring-buffer pools (1 draw call!): soft sand-mist veil + 3,600 fine individual ballistic grains!
  const MAX_PUFFS = 960;
  const MAX_GRAINS = 3600;
  const TOTAL = MAX_PUFFS + MAX_GRAINS;
  const DESERT_L = terrain.tileSize || 1200.0;

  const puffTex = createNormalPuffTexture();

  // Base quad (-1..+1)
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)
  );
  geo.setIndex([0, 1, 2, 0, 2, 3]);

  const aP = new THREE.InstancedBufferAttribute(new Float32Array(TOTAL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aC = new THREE.InstancedBufferAttribute(new Float32Array(TOTAL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aV = new THREE.InstancedBufferAttribute(new Float32Array(TOTAL * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aP', aP);
  geo.setAttribute('aC', aC);
  geo.setAttribute('aV', aV);
  geo.instanceCount = 0;

  const uniforms = {
    uPuff: { value: puffTex },
    uHeightTex: { value: terrain.heightTex },
    uRippleTex: { value: terrain.rippleNormalTex },
    uSunDir: { value: SUN_DIR.clone().normalize() },
    uCamPos: { value: new THREE.Vector3() },
    uTime: { value: 0 },
    uFogDensity: { value: 0.00195 },
    uStorm: { value: 0.0 },
  };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    uniforms,
    vertexShader: /* glsl */ `
      uniform vec3 uSunDir;
      attribute vec4 aP; // xyz = world pos, w = radius/width
      attribute vec4 aC; // x = alpha, y = rot/seed, z = tileId + pull(fract), w = kind (0=puff, 0.15=dense sheet, 1=grain, 2=spark)
      attribute vec4 aV; // xyz = relative velocity, w = normalized age (0..1)
      varying vec2 vU;
      varying vec4 vC;
      varying vec3 vW;
      varying vec3 vL;
      varying float vZ;
      varying float vAge;

      void main() {
        vec4 c = viewMatrix * vec4(aP.xyz, 1.0);
        vec2 q = position.xy;
        vC = aC;
        vAge = aV.w;
        vL = vec3(0.0, 0.5, 0.86);

        vec3 fly = (viewMatrix * vec4(aV.xyz, 0.0)).xyz;
        if (aC.w > 0.5) {
          // Natural wind-whipped desert sand grit & tactile airborne sand clumps
          float isClump = aC.w < 1.5 ? smoothstep(0.036, 0.044, aP.w) : 0.0;
          vC.z = isClump;
          vec2 dir = fly.xy * 0.0068;
          float len = length(dir) + 1e-4;
          float w = max(aP.w * mix(0.65, 0.92, isClump), -c.z * 0.00062);
          dir /= len;
          float streak = min(len, mix(w * 2.4 + 0.08, w * 1.1 + 0.03, isClump));
          c.xy += dir * q.y * (w + streak) + vec2(-dir.y, dir.x) * q.x * w;
          vU = q;
        } else {
          // Churning organic desert sand plume (smooth natural stretch <= 1.44x -> cohesive wave, ZERO card edges!)
          float ang = aC.y;
          float pull = fract(aC.z);
          float sp = length(fly.xy);
          vec2 s2 = q * aP.w;
          if (pull > 0.01 && sp > 0.5) {
            ang = atan(-fly.y, fly.x);
            s2 *= vec2(1.0 + pull * min(sp * 0.055, 0.44), 1.0 - pull * 0.14);
          }
          float s = sin(ang);
          float k = cos(ang);
          mat2 m = mat2(k, -s, s, k);
          c.xy += m * s2;

          // Exact 3D view-space sun vector in sprite plane (sculptural backlit golden rims + dark undersides!)
          vec3 sunV = (viewMatrix * vec4(uSunDir, 0.0)).xyz;
          vL = normalize(vec3(sunV.xy * m, sunV.z));

          float tile = floor(aC.z);
          vU = (q * 0.5 + 0.5 + vec2(mod(tile, 2.0), floor(tile * 0.5))) * 0.5;
        }

        vZ = -c.z;
        vW = aP.xyz;
        gl_Position = projectionMatrix * c;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uPuff;
      uniform sampler2D uHeightTex;
      uniform sampler2D uRippleTex;
      uniform vec3 uSunDir;
      uniform vec3 uCamPos;
      uniform float uTime;
      uniform float uFogDensity;
      uniform float uStorm;

      varying vec2 vU;
      varying vec4 vC;
      varying vec3 vW;
      varying vec3 vL;
      varying float vZ;
      varying float vAge;

      const float DESERT_L = ${DESERT_L.toFixed(1)};

      vec3 desertHaze(vec3 v, vec3 sunD) {
        float s = max(dot(normalize(vec3(v.x, v.y * 0.6, v.z)), sunD), 0.0);
        vec3 c = mix(vec3(0.29, 0.19, 0.14), vec3(0.58, 0.43, 0.28), smoothstep(-0.7, 0.8, -v.z));
        c *= 0.84 + 0.36 * exp(-max(v.y, 0.0) * 8.0);
        c += vec3(0.95, 0.74, 0.48) * pow(s, 5.0) * 0.34 + vec3(1.0, 0.86, 0.62) * pow(s, 28.0) * 0.16;
        return mix(c, vec3(0.125, 0.052, 0.020) * (0.8 + 1.3 * s), uStorm * 0.93);
      }

      vec3 applyFog(vec3 col, vec3 wPos, vec3 vDir) {
        float d = length(wPos - uCamPos);
        float low = exp(-max(wPos.y - 2.0, 0.0) * 0.075);
        float fogAmt = 1.0 - exp(-pow(d * uFogDensity * mix(0.46, 1.18, low) * (1.0 + uStorm * 7.0), 1.48));
        return mix(col, desertHaze(vDir, uSunDir), clamp(fogAmt, 0.0, 0.94));
      }

      void main() {
        vec3 vDir = normalize(vW - uCamPos);
        float toSun = max(dot(vDir, uSunDir), 0.0);
        float fs = pow(toSun, 3.0);
        vec4 hTex = texture2D(uHeightTex, vW.xz / DESERT_L);
        float terrainH = hTex.r;
        float duneSh = mix(0.34, 1.0, hTex.a);

        // ---- Tactile Desert Sand Grit, Airborne Clumps & Rare Sunlit Quartz Glints ----
        if (vC.w > 0.5) {
          float r = length(vU);
          if (r > 1.0) discard;
          float clumpGain = mix(0.58, 0.84, vC.z);
          float a = smoothstep(1.0, 0.25, r) * vC.x * clumpGain * smoothstep(0.45, 2.0, vZ);
          if (a < 0.005) discard;
          if (vC.w > 1.5) {
            // Subtle sunlit quartz glint (creamy champagne whisper, NEVER harsh dots!)
            float twk = 0.45 + 0.55 * sin(uTime * 28.0 + vC.y * 40.0);
            vec3 spk = vec3(1.35, 1.05, 0.68) * a * twk * duneSh * exp(-vZ * uFogDensity * 0.8);
            gl_FragColor = vec4(spk, 0.0);
            return;
          }
          // Warm shadowed desert umber-tan grit & clumps (silhouettes cleanly against bright sky/plumes!)
          vec3 gCol = mix(vec3(0.28, 0.19, 0.12), vec3(0.88, 0.68, 0.44), clamp(fs * 0.65 + 0.25, 0.0, 1.0)) * duneSh;
          gCol = applyFog(gCol, vW, vDir);
          gl_FragColor = vec4(gCol * a, a);
          return;
        }

        // ---- Lush Volumetric Arrakeen Sand Plumes (terrain height-softened -> ZERO card edges!) ----
        vec4 t = texture2D(uPuff, vU);
        vec2 localUv = fract(vU * 2.0);
        vec2 centered = localUv * 2.0 - 1.0;
        float r2 = dot(centered, centered);
        if (r2 >= 1.0) discard;
        // Organic turbulent edge-fraying using baked fractal t.g (eliminates 3rd texture fetch on high-overdraw puffs!)
        float softRad = pow(1.0 - r2, 1.25);
        float n = t.g;
        float fray = smoothstep(-0.08, 0.48, t.r + 0.28 - vAge * 0.55 * (1.30 - n) - (0.58 - n) * 0.45);
        float body = softRad * t.r * fray;
        float terrainSoft = smoothstep(-0.65, 1.25, vW.y - terrainH);
        float a = clamp(body * vC.x * 1.0 * mix(0.45, 1.0, terrainSoft) * smoothstep(1.2, 5.8, vZ), 0.0, 1.0);
        if (a < 0.003) discard;

        // Warm dusty caramel-tan Arrakeen volumetric sand shading: sunlit tan crests, deep umber-taupe core, golden backlit rim!
        vec3 N = vec3(t.ba * 2.0 - 1.0, 0.0);
        N.z = sqrt(max(1.0 - dot(N.xy, N.xy), 0.06));
        float wrap = clamp(dot(normalize(N), vL) * 0.5 + 0.5, 0.0, 1.0);
        float lit = mix(0.16, 0.98, wrap * wrap) * (0.48 + 0.52 * t.g) * duneSh;

        vec3 col = mix(vec3(0.24, 0.15, 0.09), vec3(0.95, 0.69, 0.42), lit);
        col += vec3(1.00, 0.76, 0.48) * fs * (0.20 + 0.95 * (1.0 - body)) * (0.35 + 0.65 * t.g) * duneSh;

        col = applyFog(col, vW, vDir);
        gl_FragColor = vec4(col * a, a);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  scene.add(mesh);

  // ---- Flat Struct-of-Arrays Particle Pool (zero GC per frame!) ----
  const px = new Float32Array(TOTAL);
  const py = new Float32Array(TOTAL);
  const pz = new Float32Array(TOTAL);
  const vx = new Float32Array(TOTAL);
  const vy = new Float32Array(TOTAL);
  const vz = new Float32Array(TOTAL);
  const age = new Float32Array(TOTAL);
  const life = new Float32Array(TOTAL);
  const size0 = new Float32Array(TOTAL);
  const grow = new Float32Array(TOTAL);
  const alpha0 = new Float32Array(TOTAL);
  const rot0 = new Float32Array(TOTAL);
  const tileId = new Uint8Array(TOTAL);
  const kindArr = new Float32Array(TOTAL); // puffs: 0=dust, 0.5=dense curtain; grains: 0=sand, 1=spark
  const gravArr = new Float32Array(TOTAL); // puffs: 0=buoyant, 13-15=heavy falling sand curtain
  const pullArr = new Float32Array(TOTAL); // puffs: 0=round, 0.6-0.9=velocity-stretched streak curtain
  const camRel = new Float32Array(TOTAL);  // grains: camera-motion stretch weight

  const distSq = new Float32Array(TOTAL);
  const groundY = new Float32Array(TOTAL);
  const sortBuf = new Float64Array(MAX_PUFFS);
  let particleFrame = 0;

  let puffCursor = 0;
  let grainCursor = 0;

  const rnd = (a = 1, b = undefined) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
  const smoothstep = (e0, e1, v) => {
    const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  function spawnPuff(x, y, z, u, v, w, sz, g, lifeSec, a, kind = 0, grav = 0, pull = 0) {
    const i = puffCursor;
    puffCursor = (puffCursor + 1) % MAX_PUFFS;
    px[i] = x;
    py[i] = y;
    pz[i] = z;
    vx[i] = u;
    vy[i] = v;
    vz[i] = w;
    size0[i] = sz;
    grow[i] = g;
    age[i] = 0;
    life[i] = lifeSec;
    alpha0[i] = a;
    rot0[i] = Math.random() * Math.PI * 2;
    tileId[i] = Math.floor(Math.random() * 4);
    kindArr[i] = kind;
    gravArr[i] = grav;
    pullArr[i] = Math.min(0.95, Math.max(0, pull));
    groundY[i] = grav > 2.0 ? getTerrainHeight(x, z) : -9999;
  }

  function spawnGrain(x, y, z, u, v, w, sz, lifeSec, isSpark = 0, camStretch = 0.14) {
    const i = MAX_PUFFS + grainCursor;
    grainCursor = (grainCursor + 1) % MAX_GRAINS;
    px[i] = x;
    py[i] = y;
    pz[i] = z;
    vx[i] = u;
    vy[i] = v;
    vz[i] = w;
    // ~25% of ballistic sand grains are chunkier airborne sand clumps (0.04..0.10)
    size0[i] = isSpark ? sz : (Math.random() < 0.25 ? rnd(0.04, 0.10) : sz);
    age[i] = 0;
    life[i] = lifeSec;
    alpha0[i] = 1;
    rot0[i] = Math.random();
    kindArr[i] = isSpark;
    camRel[i] = camStretch;
    groundY[i] = getTerrainHeight(x, z);
  }

  // Per-worm emission accumulators (slot 0 = player, 1..15 = bots)
  const dustAcc = new Float32Array(16);
  const grainAcc = new Float32Array(16);
  const diveAcc = new Float32Array(16);
  const wakeAcc = new Float32Array(16);
  const roosterAcc = new Float32Array(16);
  const pierceAcc = new Float32Array(16);
  let shedAcc = 0;
  const tmpPt = new THREE.Vector3();
  const tmpPtPrev = new THREE.Vector3();

  /**
   * Emits exact Arrakeen-style continuous plowing sand clouds, heavy ballistic spray curtains,
   * towering Drift rooster-tails, and dense razor-fine ballistic sand grain cascades for any worm!
   */
  function emitWorm(slot, dt, time, cameraPos, worm) {
    const {
      x, z, heading, speed, radius,
      isPlayer = false,
      surgeFactor = 0,
      driftFactor = 0,
      bank = 0,
      isAirborne = false,
      diveDepth = 0,
      lift = 0,
      sampleTrail,
      activeBodyLen = 120,
    } = worm;

    const camDist = Math.hypot(x - cameraPos.x, z - cameraPos.z);
    const maxCamDist = diveDepth > 2.2 ? 340 : 280;
    const fx = Math.sin(heading);
    const fz = -Math.cos(heading);
    const rx = -fz;
    const rz = fx;
    const R = radius;

    // 0) LIVE SAND-PIERCING COLLAR (Entry & Exit Holes — strictly during actual Dive / Breach, NEVER during normal riding!)
    if (sampleTrail && (diveDepth > 1.2 || isAirborne) && (camDist < 340 || isPlayer)) {
      const scanMax = Math.min(activeBodyLen, 165);
      const stepS = 4.0;
      sampleTrail(0, tmpPtPrev);
      let prevRel = tmpPtPrev.y - getTerrainHeight(tmpPtPrev.x, tmpPtPrev.z);
      let foundHoles = 0;

      for (let s = stepS; s <= scanMax && foundHoles < 2; s += stepS) {
        sampleTrail(s, tmpPt);
        const curRel = tmpPt.y - getTerrainHeight(tmpPt.x, tmpPt.z);
        const thresh = -0.85;
        if ((prevRel >= thresh && curRel < thresh) || (prevRel < thresh && curRel >= thresh)) {
          const isExitHole = prevRel >= thresh;
          const denom = curRel - prevRel;
          const frac = Math.abs(denom) > 1e-4 ? Math.max(0, Math.min(1, (thresh - prevRel) / denom)) : 0.5;
          const hx = tmpPtPrev.x + (tmpPt.x - tmpPtPrev.x) * frac;
          const hz = tmpPtPrev.z + (tmpPt.z - tmpPtPrev.z) * frac;
          const hy = getTerrainHeight(hx, hz);

          if (worm.onPierce) worm.onPierce(hx, hz, R, isExitHole);

          const rate = (isPlayer ? 85 : 68) * (isExitHole ? 1.25 : 1.0);
          pierceAcc[slot] += rate * dt;
          while (pierceAcc[slot] >= 1) {
            pierceAcc[slot] -= 1;
            const ang = Math.random() * Math.PI * 2;
            const ca = Math.cos(ang);
            const sa = Math.sin(ang);
            const ringR = R * rnd(1.04, 1.50);
            const px0 = hx + ca * ringR;
            const pz0 = hz + sa * ringR;
            const py0 = hy + rnd(0.25, 1.15);
            const outSpd = (isExitHole ? rnd(5.5, 13.0) : rnd(4.0, 9.5)) * (0.75 + R * 0.08);
            const upSpd = (isExitHole ? rnd(7.5, 15.5) : rnd(4.5, 10.5)) * (0.78 + R * 0.07);
            const vx0 = ca * outSpd + fx * speed * (isExitHole ? 0.18 : 0.08);
            const vz0 = sa * outSpd + fz * speed * (isExitHole ? 0.18 : 0.08);

            // Soft velvety billowing sand dust + dense cascade of pouring grains
            if (Math.random() < 0.78) {
              spawnPuff(
                px0, py0, pz0,
                vx0 * 0.75, upSpd * 0.78, vz0 * 0.75,
                rnd(0.95, 1.65) * (R / 4.0),
                rnd(1.8, 3.0),
                rnd(1.6, 2.5),
                isExitHole ? rnd(0.32, 0.48) : rnd(0.26, 0.40),
                0,
                16.5,
                0.22
              );
            }
            for (let k = 0; k < 10; k++) {
              const jAng = ang + rnd(-0.32, 0.32);
              const jSpd = outSpd * rnd(0.65, 1.45);
              spawnGrain(
                px0 + rnd(-0.7, 0.7), py0 + rnd(0.0, 0.8), pz0 + rnd(-0.7, 0.7),
                Math.cos(jAng) * jSpd + fx * speed * 0.12,
                upSpd * rnd(0.65, 1.40),
                Math.sin(jAng) * jSpd + fz * speed * 0.12,
                rnd(0.015, 0.036),
                rnd(2.1, 3.2),
                k === 0 && isExitHole ? 1 : 0,
                0.55
              );
            }
          }
          foundHoles++;
        }
        tmpPtPrev.copy(tmpPt);
        prevRel = curRel;
      }
    }

    if ((camDist > maxCamDist && !isPlayer) || isAirborne || lift > 1.6) return;

    const spdNorm = speed / 32;
    const driftSide = Math.abs(bank) > 0.14 ? (bank > 0 ? -1 : 1) : (driftFactor > 0.2 ? 1 : 0);
    const distFade = Math.max(0.2, Math.min(1, 1 - camDist / 230));

    // 1) Underground Dive: bold boiling sand-wave ridge spill & cascading sand grains so buried worms read clearly!
    if (diveDepth > 2.2) {
      diveAcc[slot] += (isPlayer ? 40 : 32) * dt;
      while (diveAcc[slot] >= 1) {
        diveAcc[slot] -= 1;
        const sx = x + fx * rnd(-8, 5) + rx * rnd(-R * 1.15, R * 1.15);
        const sz = z + fz * rnd(-8, 5) + rz * rnd(-R * 1.15, R * 1.15);
        const sy = getTerrainHeight(sx, sz) + 2.1;
        spawnPuff(
          sx, sy, sz,
          fx * speed * 0.45 + rnd(-3.5, 3.5),
          rnd(4.0, 8.2),
          fz * speed * 0.45 + rnd(-3.5, 3.5),
          rnd(1.05, 1.85),
          rnd(2.1, 3.4),
          rnd(0.75, 1.25),
          rnd(0.26, 0.42),
          0.5,
          12.5,
          0.72
        );
        for (let k = 0; k < 5; k++) {
          spawnGrain(
            sx, sy, sz,
            fx * speed * 0.75 + rnd(-6, 6),
            rnd(5, 12),
            fz * speed * 0.75 + rnd(-6, 6),
            rnd(0.020, 0.048),
            rnd(0.50, 1.05)
          );
        }
      }
      if (diveDepth > 3.8) return;
    }

    // 2) Heavy Ballistic Bow-Wave, Surge & Drift Spray Curtains (rich continuous twin wake for BOTH player & nearby bots!)
    if (camDist < (isPlayer ? 170 : 230)) {
      const dr = smoothstep(0.18, 0.90, driftFactor);
      const sg = smoothstep(0.22, 0.95, surgeFactor);
      const drRate = dr * 180;
      // Rich visible twin bow-wave cascade right off the plowing shoulders for player AND nearby rival bots!
      const sgRate = (isPlayer ? 64 : 46 * distFade) + sg * (isPlayer ? 58 : 44 * distFade);
      const pulse = 0.84 + 0.22 * Math.sin(time * 9.0 + slot * 1.7) + 0.14 * Math.sin(time * 24.3 + slot);
      wakeAcc[slot] += (drRate + sgRate) * (isPlayer ? 1.0 : 0.80) * dt;
      while (wakeAcc[slot] >= 1) {
        wakeAcc[slot] -= 1;
        const isDr = Math.random() * (drRate + sgRate) < drRate;
        const side = (isDr && driftSide !== 0) ? driftSide : (Math.random() < 0.5 ? 1 : -1);
        const frontShoulder = !isDr && Math.random() < 0.52;
        const sDist = isDr ? rnd(0, R * 5.2) : (frontShoulder ? rnd(0, R * 1.35) : rnd(R * 0.8, R * 3.8));
        sampleTrail(sDist, tmpPt);
        // Push bow-wave slightly forward of the plowing snout on frontShoulder so it reads crisply in Close View too!
        const fwdBump = frontShoulder ? rnd(0.2, 1.4) : 0.0;
        const lat = side * R * (isDr ? rnd(0.95, 1.98) : rnd(0.92, 1.72));
        const sx = tmpPt.x + fx * fwdBump + rx * lat;
        const sz = tmpPt.z + fz * fwdBump + rz * lat;
        const sy = getTerrainHeight(sx, sz) + (frontShoulder ? 0.78 : 0.48);
        const scR = Math.min(1.62, 0.72 + R * 0.085);
        const puffSc = Math.min(1.52, 0.76 + R * 0.068);
        const latSpd = (isDr ? rnd(12, 23) * dr : rnd(8.4, 15.8) * (0.90 + sg * 0.52)) * scR;
        const upSpd = (isDr ? rnd(8.5, 18.0) * dr : (frontShoulder ? rnd(6.8, 13.5) : rnd(5.4, 11.2)) * (0.90 + sg * 0.54)) * (0.80 + R * 0.062) * pulse;
        const fwdM = speed * (isDr ? 0.38 : (frontShoulder ? 0.54 : 0.46));
        const u = rx * side * latSpd + fx * fwdM;
        const w = rz * side * latSpd + fz * fwdM;
        // Lush, dense billowing sand plume wrapping armor edges (~1.4x alpha0, ~1.25x size)
        if (Math.random() < (isDr ? 0.76 : 0.88)) {
          spawnPuff(
            sx, sy, sz,
            u * 0.82, upSpd * 0.86, w * 0.82,
            isDr ? rnd(1.32, 2.22) * puffSc : rnd(1.40, 2.35) * puffSc,
            isDr ? rnd(3.5, 5.75) * puffSc : rnd(3.5, 6.0) * puffSc,
            isDr ? rnd(1.45, 2.35) : rnd(1.85, 2.85),
            isDr ? rnd(0.45, 0.68) : rnd(0.38, 0.55) * (0.94 + sg * 0.24),
            0,
            isDr ? 13.0 : 14.5,
            isDr ? 0.36 : 0.24
          );
        }
        const nG = isDr ? 5 : 4;
        for (let k = 0; k < nG; k++) {
          const gLat = side * R * rnd(1.04, 1.82);
          spawnGrain(
            tmpPt.x + fx * fwdBump + rx * gLat + rnd(-0.6, 0.6),
            sy + rnd(0.05, 0.45),
            tmpPt.z + fz * fwdBump + rz * gLat + rnd(-0.6, 0.6),
            u * rnd(0.68, 1.38) + rnd(-1.6, 1.6),
            upSpd * rnd(0.76, 1.44),
            w * rnd(0.68, 1.38) + rnd(-1.6, 1.6),
            isDr ? rnd(0.009, 0.021) : rnd(0.011, 0.024),
            isDr ? rnd(0.82, 1.48) : rnd(1.5, 2.4),
            isDr && k === 0 && Math.random() < 0.14 ? 1 : 0,
            isDr ? 0.48 : 0.18
          );
        }
        if ((sg > 0.35 || Math.random() < 0.14) && !isDr) {
          spawnGrain(sx, sy + rnd(R * 0.8), sz, u * 0.85, upSpd * 0.85, w * 0.85, rnd(0.012, 0.022), rnd(1.5, 2.3), 1);
        }
      }

      // 3) Drift Rooster-Tail Wall: ~1.9x denser churning backlit desert sand wave + fine falling grit (ZERO cards, ZERO potatoes!)
      const dBuild = worm.driftBuild !== undefined ? worm.driftBuild : driftFactor;
      const dSide = worm.driftDir !== undefined && worm.driftDir === worm.driftWDir ? -worm.driftDir : driftSide;
      const rStrength = dSide !== 0
        ? smoothstep(0.18, 0.88, dBuild) * smoothstep(0.24, 0.92, driftFactor)
        : 0;
      if (rStrength > 0.04) {
        const sc = Math.min(1.48, 0.72 + R * 0.095);
        const rPulse = 0.85 + 0.22 * Math.sin(time * 5.2 + slot) + 0.14 * Math.sin(time * 14.1 + slot);
        roosterAcc[slot] += rStrength * 350 * (isPlayer ? 1.0 : 0.45) * dt;
        while (roosterAcc[slot] >= 1) {
          roosterAcc[slot] -= 1;
          const tPow = Math.pow(Math.random(), 1.4);
          const nearHead = Math.random() < 0.46;
          sampleTrail(R * tPow * (nearHead ? 1.7 : 7.2), tmpPt);
          const lat = dSide * R * rnd(1.06, 1.42);
          const sx = tmpPt.x + rx * lat;
          const sz = tmpPt.z + rz * lat;
          const sy = getTerrainHeight(sx, sz) + 0.26;
          const latSpd = (nearHead ? rnd(4.5, 12.0) : rnd(11.0, 21.0) * (1.12 - tPow * 0.28)) * sc;
          const upSpd = (nearHead ? rnd(21.8, 36.6) : rnd(14.8, 27.1)) * sc * rPulse * rStrength;
          const fwdM = speed * (nearHead ? rnd(0.62, 0.98) : rnd(0.14, 0.56));
          const u = rx * dSide * latSpd + fx * fwdM;
          const w = rz * dSide * latSpd + fz * fwdM;
          // Towering dense velvety backlit sand-wall plume (alpha0 0.58..0.82, upward vel ~1.18x)
          if (Math.random() < 0.78) {
            spawnPuff(
              sx + rnd(-0.7, 0.7), sy, sz + rnd(-0.7, 0.7),
              u * 0.88, upSpd * 0.86, w * 0.88,
              rnd(0.95, 1.65) * Math.min(1.36, 0.78 + R * 0.07),
              rnd(3.0, 5.4) * Math.min(1.36, 0.78 + R * 0.07),
              rnd(1.00, 1.68),
              rnd(0.58, 0.82) * rStrength,
              0,
              14.5,
              0.44
            );
          }
          // Dense spray of individual fine backlit grains streaming off the wave crest
          const rgCount = Math.random() < 0.5 ? 5 : 4;
          for (let k = 0; k < rgCount; k++) {
            spawnGrain(
              sx + rnd(-1.0, 1.0), sy + rnd(0, 0.85), sz + rnd(-1.0, 1.0),
              u * rnd(0.68, 1.38) + rnd(-2.4, 2.4),
              upSpd * rnd(0.72, 1.38),
              w * rnd(0.68, 1.38) + rnd(-2.4, 2.4),
              rnd(0.009, 0.021),
              rnd(0.62, 1.30),
              k === 0 && Math.random() < 0.16 ? 1 : 0,
              0.54
            );
          }
        }
      }
    }

    // 4) Continuous Wide Plowing Sand Dust & Trailing Soft Plumes wrapping both flanks (~1.8-2.2x worm width!)
    const dustRate = isPlayer
      ? (68 + 42 * driftFactor + surgeFactor * 36)
      : (46 * distFade + 34 * driftFactor * distFade);
    dustAcc[slot] += dustRate * dt;
    while (dustAcc[slot] >= 1) {
      dustAcc[slot] -= 1;
      const side = (driftSide !== 0 && Math.random() < 0.5 + 0.35 * driftFactor)
        ? driftSide
        : (Math.random() < 0.5 ? 1 : -1);
      const baseDist = isPlayer ? rnd(0, R * 2.8) : rnd(0, R * 3.4);
      const sDist = Math.random() < 0.44 ? rnd(R * 2.0, Math.min(activeBodyLen * 0.58, isPlayer ? 36 : 58)) : baseDist;
      sampleTrail(sDist, tmpPt);
      const lat = side * R * rnd(0.94, 1.88);
      const sx = tmpPt.x + rx * lat;
      const sz = tmpPt.z + rz * lat;
      const sy = getTerrainHeight(sx, sz) + rnd(0.35, 1.45);
      const latSpd = 5.4 + 10.5 * driftFactor + rnd(4.5);
      const dustSc = Math.min(1.65, R / 3.4);
      spawnPuff(
        sx, sy, sz,
        rx * side * latSpd + fx * speed * 0.28,
        3.2 + rnd(4.2) * spdNorm + 5.6 * driftFactor,
        rz * side * latSpd + fz * speed * 0.28,
        rnd(1.35, 2.40) * dustSc,
        rnd(4.5, 8.5) * (1.0 + driftFactor * 0.45),
        rnd(1.6, 2.9),
        rnd(0.38, 0.55) * (1.0 - 0.16 * driftFactor),
        0,
        0,
        0
      );
    }

    // 5) Continuous Dense Ballistic Micro-Sand Grain Stream Scattering Off Both Outer Flanks
    if (camDist < (isPlayer ? 130 : 180)) {
      const grainRate = isPlayer
        ? (360 + 360 * driftFactor + surgeFactor * 220)
        : (185 + 170 * driftFactor) * distFade;
      grainAcc[slot] += grainRate * dt;
      while (grainAcc[slot] >= 1) {
        grainAcc[slot] -= 1;
        const side = (driftSide !== 0 && Math.random() < 0.5 + 0.38 * driftFactor)
          ? driftSide
          : (Math.random() < 0.5 ? 1 : -1);
        sampleTrail(rnd(0, isPlayer ? 22 : 28), tmpPt);
        const lat = side * R * rnd(1.05, 1.40);
        const sx = tmpPt.x + rx * lat;
        const sz = tmpPt.z + rz * lat;
        const sy = getTerrainHeight(sx, sz) + 0.40;
        const latSpd = rnd(4.8, 11.2) + 8.5 * driftFactor;
        spawnGrain(
          sx, sy, sz,
          rx * side * latSpd + fx * speed * 0.48,
          rnd(4.5, 10.5) + 4.8 * driftFactor,
          rz * side * latSpd + fz * speed * 0.48,
          rnd(0.012, 0.032),
          rnd(2.2, 3.4),
          Math.random() < 0.05 ? 1 : 0
        );
      }
    }
  }

  /**
   * Living windblown golden sand wisps & grains streaming off sharp dune crests near the camera (exact Hu!).
   */
  let crestAcc = 0;
  function emitDuneCrestBlow(dt, cameraPos) {
    crestAcc += dt * 28;
    let tries = 0;
    while (crestAcc >= 1 && tries < 24) {
      tries++;
      const ang = Math.random() * Math.PI * 2;
      const dist = rnd(18, 115);
      const sx = cameraPos.x + Math.cos(ang) * dist;
      const sz = cameraPos.z + Math.sin(ang) * dist;
      const h = getTerrainHeight(sx, sz);
      // Detect sharp wind-scoured barghan dune crest facing downwind (+Z)
      if (h - getTerrainHeight(sx, sz + 7) >= 0.72 && h - getTerrainHeight(sx, sz - 7) >= -0.45) {
        crestAcc -= 1;
        const a = rnd(0.14, 0.28) * (1 - 0.72 * smoothstep(50, 115, dist));
        spawnPuff(
          sx + rnd(-1.5, 1.5),
          h + 0.18,
          sz + rnd(-1.5, 1.5),
          rnd(0.5, 2.8),
          rnd(0.4, 1.6),
          rnd(9, 15),
          rnd(0.55, 1.25),
          rnd(3.0, 6.5),
          rnd(1.3, 2.5),
          a,
          0,
          0,
          0.90
        );
        for (let k = 0; k < 2; k++) {
          spawnGrain(
            sx + rnd(-2, 2),
            h + 0.24,
            sz + rnd(-2, 2),
            rnd(1, 4),
            rnd(1, 3),
            rnd(10, 18),
            rnd(0.010, 0.022),
            rnd(0.5, 1.0)
          );
        }
      }
    }
    if (crestAcc > 4) crestAcc = 4;
  }

  /**
   * Massive sand explosion for dune-crest Jump, Landing slam, Underground Breach, or Worm Death!
   */
  function spawnBurst(x, y, z, power = 1.0, radiusScale = 1.0, count = 30) {
    const nPuffs = Math.min(60, Math.round(count));
    for (let k = 0; k < nPuffs; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = rnd(6.5, 19.0) * power * radiusScale;
      const heavy = k < nPuffs * 0.55;
      spawnPuff(
        x + Math.cos(ang) * rnd(0.8, 3.2 * radiusScale),
        y + rnd(0.3, 1.2),
        z + Math.sin(ang) * rnd(0.8, 3.2 * radiusScale),
        Math.cos(ang) * spd,
        (heavy ? rnd(8.5, 19.0) : rnd(4.0, 10.5)) * power,
        Math.sin(ang) * spd,
        rnd(1.0, 2.2) * radiusScale,
        rnd(3.5, 7.5) * radiusScale,
        rnd(1.8, 2.8),
        heavy ? rnd(0.52, 0.78) : rnd(0.28, 0.46),
        heavy ? 0.5 : 0,
        heavy ? 19.5 : 0,
        heavy ? 0.80 : 0
      );
      for (let g = 0; g < 3; g++) {
        const ga = ang + rnd(-0.35, 0.35);
        const gs = spd * rnd(0.8, 1.45);
        spawnGrain(
          x + Math.cos(ga) * rnd(0.6, 2.6 * radiusScale),
          y + rnd(0.4, 1.4),
          z + Math.sin(ga) * rnd(0.6, 2.6 * radiusScale),
          Math.cos(ga) * gs,
          rnd(9.0, 21.0) * power,
          Math.sin(ga) * gs,
          rnd(0.018, 0.050),
          rnd(1.75, 2.75),
          g === 0 && Math.random() < 0.25 ? 1 : 0
        );
      }
    }
  }

  function clear() {
    life.fill(0);
    geo.instanceCount = 0;
  }

  const prevCam = new THREE.Vector3();
  const camVel = new THREE.Vector3();
  let hasPrevCam = false;

  let stormAcc = 0;
  function emitStormGusts(dt, cameraPos, stormAmt) {
    if (stormAmt < 0.04) return;
    stormAcc += dt * (28 + stormAmt * 95);
    while (stormAcc >= 1) {
      stormAcc -= 1;
      const sx = cameraPos.x + rnd(-45, 45);
      const sz = cameraPos.z + rnd(-45, 45);
      const gH = getTerrainHeight(sx, sz);
      const sy = Math.max(gH + rnd(0.5, 16), cameraPos.y + rnd(-8, 12));
      // Violent horizontal howling sandstorm gusts whipping past the camera!
      spawnPuff(
        sx, sy, sz,
        rnd(18, 36) * (0.6 + stormAmt * 0.8),
        rnd(-1.5, 3.0),
        rnd(14, 28) * (0.6 + stormAmt * 0.8),
        rnd(2.2, 4.4),
        rnd(4.5, 8.5),
        rnd(0.9, 1.7),
        rnd(0.18, 0.36) * stormAmt,
        0,
        0,
        0.72
      );
      for (let k = 0; k < 2; k++) {
        spawnGrain(
          sx + rnd(-4, 4), sy + rnd(-2, 2), sz + rnd(-4, 4),
          rnd(26, 48), rnd(-2, 3), rnd(20, 38),
          rnd(0.016, 0.042), rnd(0.35, 0.75), 0, 0.35
        );
      }
    }
  }

  function update(dt, time, cameraPos, fogDensity = 0.00195, stormAmt = 0.0) {
    uniforms.uTime.value = time;
    uniforms.uCamPos.value.copy(cameraPos);
    uniforms.uFogDensity.value = fogDensity;
    uniforms.uStorm.value = stormAmt;

    if (hasPrevCam && dt > 1e-4) {
      camVel.subVectors(cameraPos, prevCam).divideScalar(dt);
      if (camVel.lengthSq() > 140 * 140) camVel.set(0, 0, 0);
    } else {
      camVel.set(0, 0, 0);
      hasPrevCam = true;
    }
    prevCam.copy(cameraPos);

    emitDuneCrestBlow(dt, cameraPos);
    emitStormGusts(dt, cameraPos, stormAmt);

    const cx = cameraPos.x;
    const cy = cameraPos.y;
    const cz = cameraPos.z;
    const cvx = camVel.x;
    const cvy = camVel.y;
    const cvz = camVel.z;

    // Precompute drag constants ONCE per frame (saves 960 Math.exp() calls/frame!)
    const dragHeavy = Math.exp(-dt * 0.8);
    const dragLight = Math.exp(-dt * 1.7);
    const gTick = (++particleFrame) & 3;

    // Step physics for all active puffs & grains (cached groundY refreshed only when descending near terrain -> ~3x faster!)
    for (let i = 0; i < TOTAL; i++) {
      if (life[i] <= 0) {
        distSq[i] = -1;
        continue;
      }
      age[i] += dt;
      if (age[i] >= life[i]) {
        life[i] = 0;
        distSq[i] = -1;
        continue;
      }
      if (i < MAX_PUFFS) {
        const drag = gravArr[i] > 0 ? dragHeavy : dragLight;
        vx[i] = vx[i] * drag + 1.2 * dt;
        vz[i] = vz[i] * drag + 5.0 * dt;
        vy[i] = vy[i] * drag + (0.4 - gravArr[i]) * dt;
      } else {
        vy[i] -= (kindArr[i] > 0.5 ? 4.5 : 19.5) * dt;
      }
      px[i] += vx[i] * dt;
      py[i] += vy[i] * dt;
      pz[i] += vz[i] * dt;

      // Real physical ground-landing: falling sand NEVER vanishes in mid-air — refresh terrain height only when near landing!
      if ((i >= MAX_PUFFS || gravArr[i] > 2.0) && vy[i] < 0) {
        let gH = groundY[i];
        if (py[i] <= gH + 3.2 || (i & 3) === gTick) {
          gH = getTerrainHeight(px[i], pz[i]);
          groundY[i] = gH;
        }
        if (py[i] <= gH + 0.12) {
          py[i] = gH + 0.08;
          vy[i] = 0;
          vx[i] *= 0.65;
          vz[i] *= 0.65;
          // Settle smoothly into the sand over ~0.18s after landing
          const settleAge = life[i] - 0.18;
          if (age[i] < settleAge) age[i] = settleAge;
        }
      }
      const dx = px[i] - cx;
      const dy = py[i] - cy;
      const dz = pz[i] - cz;
      distSq[i] = dx * dx + dy * dy + dz * dz;
    }

    // Back-to-front distance sort on volumetric puffs (eliminates overlap pop artifacts!)
    let m = 0;
    for (let i = 0; i < MAX_PUFFS; i++) {
      if (distSq[i] >= 0) {
        sortBuf[m++] = Math.floor(distSq[i] * 64) * MAX_PUFFS + i;
      }
    }
    sortBuf.subarray(0, m).sort();

    const pArr = aP.array;
    const cArr = aC.array;
    const vArr = aV.array;
    let outCount = 0;

    // Write sorted puffs far -> near
    for (let k = m - 1; k >= 0; k--) {
      const i = sortBuf[k] % MAX_PUFFS;
      const t = age[i] / life[i];
      const o = outCount++ * 4;
      pArr[o] = px[i];
      pArr[o + 1] = py[i];
      pArr[o + 2] = pz[i];
      pArr[o + 3] = size0[i] + grow[i] * Math.sqrt(t);

      const fadeIn = Math.min(1, t / 0.08);
      const smoothIn = fadeIn * fadeIn * (3 - 2 * fadeIn);
      // Heavy falling sand curtains stay visibly dense all the way to ground impact, fading smoothly on landing!
      const fadeOut = gravArr[i] > 2.0
        ? (1.0 - smoothstep(0.76, 1.0, t))
        : Math.pow(1 - t, 1.4);
      cArr[o] = alpha0[i] * smoothIn * fadeOut;
      cArr[o + 1] = rot0[i] + t * 0.55 * ((tileId[i] & 1) ? 1 : -1);
      cArr[o + 2] = tileId[i] + pullArr[i];
      cArr[o + 3] = kindArr[i] * 0.30;

      vArr[o] = vx[i] - cvx * 0.15;
      vArr[o + 1] = vy[i];
      vArr[o + 2] = vz[i] - cvz * 0.15;
      vArr[o + 3] = t;
    }

    // Write ballistic grains & sunlit sparks
    for (let i = MAX_PUFFS; i < TOTAL; i++) {
      if (distSq[i] < 0) continue;
      const t = age[i] / life[i];
      const o = outCount++ * 4;
      pArr[o] = px[i];
      pArr[o + 1] = py[i];
      pArr[o + 2] = pz[i];
      pArr[o + 3] = size0[i];

      // Ballistic sand grains stay crisp & visible all the way until they hit the dune surface!
      cArr[o] = (1.0 - smoothstep(0.82, 1.0, t)) * Math.min(1, t * 10.0);
      cArr[o + 1] = rot0[i];
      cArr[o + 2] = 0;
      cArr[o + 3] = kindArr[i] > 0.5 ? 2.0 : 1.0;

      const cm = camRel[i];
      vArr[o] = vx[i] - cvx * cm;
      vArr[o + 1] = vy[i] - cvy * cm;
      vArr[o + 2] = vz[i] - cvz * cm;
      vArr[o + 3] = t;
    }

    geo.instanceCount = outCount;
    if (outCount > 0) {
      const floatCount = outCount * 4;
      aP.clearUpdateRanges();
      aP.addUpdateRange(0, floatCount);
      aC.clearUpdateRanges();
      aC.addUpdateRange(0, floatCount);
      aV.clearUpdateRanges();
      aV.addUpdateRange(0, floatCount);
      aP.needsUpdate = true;
      aC.needsUpdate = true;
      aV.needsUpdate = true;
    }
  }

  /**
   * Streams shimmering wind-blown sand grains & fine golden dust off the player's dorsal plates
   * for 2-3 seconds after breaching out of an underground Dive!
   */
  function emitSandShedding(dt, worm) {
    const { heading, speed, radius, sandCling = 0, sampleTrail, activeBodyLen = 100 } = worm;
    if (sandCling <= 0.04 || !sampleTrail) return;
    const fx = Math.sin(heading);
    const fz = -Math.cos(heading);
    const rx = -fz;
    const rz = fx;
    shedAcc += (54 * sandCling + 24 * sandCling * (speed / 36)) * dt;
    while (shedAcc >= 1) {
      shedAcc -= 1;
      const sDist = rnd(0, Math.min(activeBodyLen * 0.78, 105));
      sampleTrail(sDist, tmpPt);
      const lat = rnd(-radius * 0.64, radius * 0.64);
      const sx = tmpPt.x + rx * lat;
      const sz = tmpPt.z + rz * lat;
      const sy = tmpPt.y + radius * rnd(0.98, 1.22);
      // Glittering sunlit sand grains & dust cascading off the dorsal armor plates in the wind!
      spawnGrain(
        sx, sy, sz,
        -fx * speed * rnd(0.18, 0.44) + WIND_DIR.x * rnd(4, 11) + rx * lat * 0.9,
        rnd(1.8, 5.2),
        -fz * speed * rnd(0.18, 0.44) + WIND_DIR.y * rnd(4, 11) + rz * lat * 0.9,
        rnd(0.014, 0.032),
        rnd(0.55, 1.15),
        Math.random() < 0.45 ? 1 : 0,
        0.55
      );
      if (Math.random() < 0.34 * sandCling) {
        spawnPuff(
          sx, sy, sz,
          -fx * speed * 0.22 + WIND_DIR.x * 7.5 + rnd(-1.5, 1.5),
          rnd(1.2, 3.0),
          -fz * speed * 0.22 + WIND_DIR.y * 7.5 + rnd(-1.5, 1.5),
          rnd(0.50, 0.96),
          rnd(1.3, 2.2),
          rnd(0.55, 0.98),
          rnd(0.14, 0.28) * sandCling,
          0,
          4.0,
          0.52
        );
      }
    }
  }

  // Exact 1-to-1 Reference $u (6-tier ballistic sand geyser columns) + Qu (expanding shockwave dust ring) + Du (lens spray)!
  function spawnShockRing(x, z, radius, power = 1.0) {
    const count = Math.round(26 * Math.min(1.4, power));
    const gY = getTerrainHeight(x, z);
    for (let i = 0; i < count; i++) {
      const ang = ((i + Math.random()) / count) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const spd = rnd(13, 19) * power;
      spawnPuff(
        x + ca * radius * 1.08, gY + 0.4, z + sa * radius * 1.08,
        ca * spd, rnd(0.4, 1.6), sa * spd,
        rnd(0.9, 1.6), rnd(4, 7) * power, rnd(1.1, 1.9), rnd(0.30, 0.48),
        0, 0, 0.45
      );
    }
  }

  function spawnGeyserColumns(x, z, heading, speed, radius, colCount, power = 1.0, fwdCarry = 0.45, upScale = 1.0) {
    const gY = getTerrainHeight(x, z);
    const fx = Math.sin(heading) * speed * fwdCarry;
    const fz = -Math.cos(heading) * speed * fwdCarry;
    const sc = Math.min(1.48, 0.72 + radius * 0.095);
    for (let i = 0; i < colCount; i++) {
      const ang = ((i + rnd(0.9)) / colCount) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const bx = x + ca * radius * 1.08;
      const bz = z + sa * radius * 1.08;
      const upMax = rnd(11, 22) * power * sc * upScale;
      const outMax = rnd(3.5, 9.5) * power;
      for (let tier = 1; tier <= 5; tier++) {
        const t = (tier + rnd(0.6)) / 5;
        spawnPuff(
          bx + rnd(-0.6, 0.6), gY + rnd(0.6), bz + rnd(-0.6, 0.6),
          ca * outMax * (0.5 + t * 0.7) + fx,
          upMax * t * 0.90,
          sa * outMax * (0.5 + t * 0.7) + fz,
          (1.45 - t * 0.62) * Math.min(1.36, 0.78 + radius * 0.07),
          rnd(2.4, 4.1) * Math.min(1.36, 0.78 + radius * 0.07),
          rnd(1.2, 2.0),
          rnd(0.46, 0.68),
          0, 15.5, 0.34
        );
        for (let k = 0; k < 3; k++) {
          const sJ = rnd(0.72, 1.32);
          spawnGrain(
            bx + rnd(-0.8, 0.8), gY + rnd(0.2, 0.8), bz + rnd(-0.8, 0.8),
            ca * outMax * sJ + fx + rnd(-1.8, 1.8),
            upMax * t * sJ * 1.08,
            sa * outMax * sJ + fz + rnd(-1.8, 1.8),
            rnd(0.011, 0.025),
            rnd(1.0, 1.95),
            k === 0 && upScale > 1.1 && Math.random() < 0.25 ? 1 : 0,
            0.52
          );
        }
      }
      if (i % 2 === 0) {
        spawnPuff(
          bx, gY + rnd(1, 3), bz,
          ca * outMax * 0.5 + fx * 0.6,
          rnd(2.5, 7.0) * power * upScale,
          sa * outMax * 0.5 + fz * 0.6,
          rnd(1.6, 2.8), rnd(4.6, 7.6) * power * sc, rnd(2.0, 3.4), rnd(0.22, 0.36),
          0, 0, 0
        );
      }
    }
  }

  function spawnEventBurst(type, x, z, heading, speed, radius, power = 1.0) {
    if (type === 'dive') {
      spawnGeyserColumns(x, z, heading, speed, radius, 18, 0.96 * power, 0.42, 1.10);
      spawnShockRing(x, z, radius, 0.88 * power);
    } else if (type === 'surface') {
      // Dramatic vertical-ring breach eruption + dense radial curtain of falling sand grains!
      spawnGeyserColumns(x, z, heading, speed, radius, 30, 1.40 * power, 0.36, 1.38);
      spawnShockRing(x, z, radius, 1.35 * power);
      const gY = getTerrainHeight(x, z);
      const fx = Math.sin(heading) * speed * 0.28;
      const fz = -Math.cos(heading) * speed * 0.28;
      const sc = Math.min(1.62, 0.72 + radius * 0.085);
      const ringGrains = 80;
      for (let i = 0; i < ringGrains; i++) {
        const ang = (i / ringGrains) * Math.PI * 2 + rnd(-0.08, 0.08);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rOff = radius * rnd(1.06, 1.34);
        const outSpd = rnd(5.2, 15.5) * power * sc;
        const upSpd = rnd(14.5, 30.0) * power * sc;
        spawnGrain(
          x + ca * rOff, gY + rnd(0.2, 1.2), z + sa * rOff,
          ca * outSpd + fx,
          upSpd,
          sa * outSpd + fz,
          rnd(0.011, 0.025),
          rnd(1.3, 2.3),
          i % 7 === 0 ? 1 : 0,
          0.56
        );
      }
    } else if (type === 'jump') {
      spawnGeyserColumns(x, z, heading, speed, radius, 14, 0.84 * power, 0.30, 1.05);
    } else if (type === 'land') {
      spawnGeyserColumns(x, z, heading, speed, radius, 26, 1.12 * power, 0.56, 1.20);
      spawnShockRing(x, z, radius, 1.22 * power);
      const gY = getTerrainHeight(x, z);
      const sc = Math.min(1.60, 0.72 + radius * 0.085);
      const landGrains = 48;
      for (let i = 0; i < landGrains; i++) {
        const ang = (i / landGrains) * Math.PI * 2 + rnd(-0.1, 0.1);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rOff = radius * rnd(1.04, 1.30);
        const outSpd = rnd(6.5, 16.5) * power * sc;
        const upSpd = rnd(8.5, 19.5) * power * sc;
        spawnGrain(
          x + ca * rOff, gY + rnd(0.2, 0.9), z + sa * rOff,
          ca * outSpd,
          upSpd,
          sa * outSpd,
          rnd(0.011, 0.024),
          rnd(1.1, 2.0),
          i % 8 === 0 ? 1 : 0,
          0.52
        );
      }
    }
  }

  let camSprayAcc = 0;
  function emitCameraDriftSpray(dt, cameraPos, camHeading, driftStrength, driftSide) {
    if (driftStrength <= 0.05 || driftSide === 0) return;
    camSprayAcc += driftStrength * 18 * dt;
    const fx = Math.sin(camHeading);
    const fz = -Math.cos(camHeading);
    while (camSprayAcc >= 1) {
      camSprayAcc -= 1;
      const dist = rnd(14, 24);
      const sideOff = rnd(3.5, 9.0) * driftSide;
      const sx = cameraPos.x + fx * dist - fz * sideOff;
      const sz = cameraPos.z + fz * dist + fx * sideOff;
      const sy = Math.max(getTerrainHeight(sx, sz) + 0.4, cameraPos.y + rnd(-2.2, 0.6));
      spawnPuff(sx, sy, sz, rnd(-1, 1), rnd(0, 0.8), rnd(-1, 1), rnd(0.8, 1.4), rnd(1.5, 3.0), rnd(0.9, 1.4), rnd(0.12, 0.22), 0, 0, 0.6);
      for (let k = 0; k < 2; k++) {
        spawnGrain(sx + rnd(-1, 1), sy + rnd(-0.6, 0.6), sz + rnd(-1, 1), 0, rnd(0, 1), 0, rnd(0.008, 0.018), rnd(0.6, 1.0), 0, 0.9);
      }
    }
  }

  function getStats() {
    let activePuffs = 0;
    let activeGrains = 0;
    for (let i = 0; i < MAX_PUFFS; i++) if (distSq[i] >= 0) activePuffs++;
    for (let i = MAX_PUFFS; i < TOTAL; i++) if (distSq[i] >= 0) activeGrains++;
    return {
      activePuffs,
      activeGrains,
      maxPuffs: MAX_PUFFS,
      maxGrains: MAX_GRAINS,
      instanceCount: geo.instanceCount,
    };
  }

  return {
    mesh,
    emitWorm,
    emitSandShedding,
    emitCameraDriftSpray,
    spawnEventBurst,
    spawnBurst,
    update,
    clear,
    getStats,
  };
}
