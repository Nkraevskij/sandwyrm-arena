import * as THREE from 'three';
import { getTerrainHeight, getTerrainNormal, SUN_DIR } from '../world/terrain.js';
import { PLAYER_SKINS } from '../assets/modelLoader.js';
import {
  RIDER_CFG,
  createRiderSpringState,
  stepRiderSpring,
  getFlankFactor,
  ReferenceRiderPuppet,
  buildWrappedRopePlaces,
} from './riderRig.js';
import {
  wormRiderS,
  wormSurfaceR,
  wormPinConfig,
  wormClearR,
} from './wormRenderer.js';

/**
 * Monumental, unmistakable sandwyrm girth progression (shared by Player AND all 15 bots!):
 * - Starts ~29% thicker than before (100m -> R=4.65m, 9.3m diameter!)
 * - Scales powerfully into true Shai-Hulud Leviathans:
 *     200m -> R=5.90m (+27%)
 *     300m -> R=6.78m (+46%)
 *     400m -> R=7.50m (+61%)
 *     600m -> R=8.60m (+85%)
 *     900m -> R=9.48m (~19m diameter!)
 *     1200m+ -> smoothly caps around R=9.75m
 */
export function computeWormRadius(len) {
  const base = 4.65 + (Math.sqrt(Math.max(0, len - 40)) - Math.sqrt(60)) * 0.255;
  if (base < 4.50) return 4.50;
  return base > 8.60 ? 8.60 + Math.tanh((base - 8.60) / 1.55) * 1.15 : base;
}

/**
 * Exact reference oF() 4-tile 256x256 fractal volumetric desert-dust atlas (2x2 tiles of 128x128):
 * - 4 completely distinct multi-octave turbulent FBM wisp shapes (frequencies 5, 9, 18, 37)
 *   so NO two dust clouds ever look like repeated round cotton pads!
 * - R = soft powdery density (o^1.3, fades cleanly to 0 well inside tile edge)
 * - G = vertical optical depth crown (bright sunlit tops, dark self-shadowed undersides)
 * - B, A = 2D spherical+fractal puff normal for 3D sun wrapping!
 */
export function createNormalPuffTexture() {
  const tile = 128;
  const atlas = 256;
  const data = new Uint8Array(atlas * atlas * 4);

  let rng = 0x9850c710 >>> 0;
  const rand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  const makePerNoise = (period) => {
    const gx = new Float64Array(period * period);
    const gy = new Float64Array(period * period);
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
      const l1 = a + (b - a) * ux;
      const l2 = c + (d - c) * ux;
      return (l1 + (l2 - l1) * uy) * 1.5;
    };
  };

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const sstep = (e0, e1, v) => {
    const t = clamp01((v - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
  };

  const noises = [5, 9, 18, 37].map(makePerNoise);

  for (let n = 0; n < 4; n++) {
    const r = new Float32Array(tile * tile);
    const seed = n * 0.37;
    for (let y = 0; y < tile; y++) {
      for (let x = 0; x < tile; x++) {
        const u = x / tile;
        const v = y / tile;
        const sx = u * 2 - 1;
        const sy = v * 2 - 1;
        const rad = Math.hypot(sx, sy);
        const warpedRad = rad + noises[0](u * 0.6 + seed, v * 0.6) * 0.44;
        const turb =
          noises[0](u * 0.7 + seed, v * 0.7 + 0.2) * 0.80 +
          noises[1](u * 0.8, v * 0.8 + seed) * 0.55 +
          noises[2](u + seed, v) * 0.34 +
          noises[3](u, v + seed) * 0.22;
        r[y * tile + x] = clamp01((1.0 - warpedRad) * 1.18 + turb * 0.66) * sstep(0.98, 0.58, rad);
      }
    }

    const ox = (n & 1) * tile;
    const oy = (n >> 1) * tile;
    const sample = (x, y) => r[Math.max(0, Math.min(tile - 1, y)) * tile + Math.max(0, Math.min(tile - 1, x))];
    for (let x = 0; x < tile; x++) {
      let acc = 0;
      for (let y = tile - 1; y >= 0; y--) {
        const o = r[y * tile + x];
        const dst = ((y + oy) * atlas + (x + ox)) * 4;
        acc = acc * 0.93 + o * 0.075;
        data[dst] = Math.round(255 * Math.pow(o, 1.38));
        data[dst + 1] = Math.round(255 * clamp01(1.02 - acc * 1.05 + (o - sample(x, y + 3)) * 1.6));
        const nx = (sample(x - 5, y) - sample(x + 5, y)) * 1.5 + (x / tile * 2 - 1) * 0.55;
        const ny = (sample(x, y - 5) - sample(x, y + 5)) * 1.5 + (y / tile * 2 - 1) * 0.55;
        data[dst + 2] = Math.round(clamp01(0.5 + nx * 0.5) * 255);
        data[dst + 3] = Math.round(clamp01(0.5 + ny * 0.5) * 255);
      }
    }
  }

  const tex = new THREE.DataTexture(data, atlas, atlas, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Hero Sandwyrm entity powered by the NEW 50K worm.glb (zero decimation on hero slices!):
 * - worm_head.glb    (20,401 original smooth tris, 1024 WebP + normal map)
 * - worm_segment.glb (8,399 original smooth tris, InstancedMesh, 1024 WebP + normal map)
 * - Continuous solid dark inner core tube closing all inter-segment gaps from every angle
 * - rider.glb        (always upright by world gravity with gentle surfer turn-lean)
 * - World-space thin dark-brown sagging ropes from rider hands to forward head armor
 * - Low sand-colored translucent dust & plowed sand furrow ribbon
 */

function createSandWake(segmentCount = 86) {
  const vertexCount = segmentCount * 2;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = [];

  for (let i = 0; i < segmentCount; i++) {
    const v = i / (segmentCount - 1);
    uvs[i * 4] = 0;
    uvs[i * 4 + 1] = v;
    uvs[i * 4 + 2] = 1;
    uvs[i * 4 + 3] = v;
    if (i < segmentCount - 1) {
      const a = i * 2;
      indices.push(a, a + 2, a + 1);
      indices.push(a + 1, a + 2, a + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    uniforms: {
      uFogColor: { value: new THREE.Color(0xcba67c) },
      uFogNear: { value: 185.0 },
      uFogFar: { value: 1180.0 },
      uTime: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      uniform float uTime;
      varying vec2 vUv;
      varying float vFogDepth;

      float wakeHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      void main() {
        float d = abs(vUv.x - 0.5) * 2.0;
        float trough = exp(-pow(d / 0.50, 2.0));
        float berm = exp(-pow((d - 0.68) / 0.16, 2.0));
        float edgeFade = 1.0 - smoothstep(0.80, 1.0, d);
        float tailFade = (1.0 - smoothstep(0.42, 1.0, vUv.y));
        float headFade = smoothstep(0.0, 0.12, vUv.y);

        // Deep dark-umber plowed sand canyon + bright sunlit golden side berms + subtle shimmering disturbed dust
        vec3 colTrough = vec3(0.24, 0.14, 0.07);
        vec3 colBerm = vec3(0.92, 0.72, 0.46);
        vec3 col = mix(colTrough, colBerm, berm * 0.72);

        float spk = smoothstep(0.965, 1.0, wakeHash(floor(vec2(vUv.x * 28.0, vUv.y * 160.0 - uTime * 2.0))));
        col += vec3(1.0, 0.88, 0.62) * spk * trough * 0.55;

        float alpha = (trough * 0.82 + berm * 0.44) * edgeFade * tailFade * headFade;
        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;

  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const tang = new THREE.Vector3();
  const side = new THREE.Vector3();

  function update(samplePointFn, baseRadius, activeLen = 220, time = 0) {
    mat.uniforms.uTime.value = time;
    const pos = geo.attributes.position;
    const step = Math.max(2.0, Math.min(3.4, activeLen / (segmentCount - 1)));
    for (let i = 0; i < segmentCount; i++) {
      const s = i * step + 7.0;
      samplePointFn(s, p0);
      samplePointFn(s + 2.0, p1);

      tang.set(p0.x - p1.x, 0, p0.z - p1.z);
      if (tang.lengthSq() < 1e-6) tang.set(0, 0, -1);
      else tang.normalize();
      side.set(-tang.z, 0, tang.x);

      const width = baseRadius * (2.30 + (i / segmentCount) * 0.95);
      const lx = p0.x - side.x * width;
      const lz = p0.z - side.z * width;
      const rx = p0.x + side.x * width;
      const rz = p0.z + side.z * width;

      const ly = getTerrainHeight(lx, lz) + 0.14;
      const ry = getTerrainHeight(rx, rz) + 0.14;

      pos.setXYZ(i * 2, lx, ly, lz);
      pos.setXYZ(i * 2 + 1, rx, ry, rz);
    }
    pos.needsUpdate = true;
  }

  return { mesh, update };
}

/**
 * Continuous solid dark inner core cylinder along the entire worm spine so no hollow interior
 * or back-face gap can ever be seen between segments from any camera angle.
 */
function createSolidCoreTube(coreSegs = 56, radialSegs = 10) {
  const vertCount = (coreSegs + 1) * radialSegs;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const indices = [];
  for (let i = 0; i < coreSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * radialSegs + j;
      const b = i * radialSegs + ((j + 1) % radialSegs);
      const c = (i + 1) * radialSegs + j;
      const d = (i + 1) * radialSegs + ((j + 1) % radialSegs);
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(indices);

  const mat = new THREE.MeshStandardMaterial({
    color: 0x1c1e24,
    roughness: 0.88,
    metalness: 0.12,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;

  const pCur = new THREE.Vector3();
  const pPrev = new THREE.Vector3();
  const pNext = new THREE.Vector3();
  const tang = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  const refUp = new THREE.Vector3(0, 1, 0);
  const cosAng = new Float32Array(radialSegs);
  const sinAng = new Float32Array(radialSegs);
  for (let j = 0; j < radialSegs; j++) {
    const ang = (j / radialSegs) * Math.PI * 2;
    cosAng[j] = Math.cos(ang);
    sinAng[j] = Math.sin(ang);
  }

  function update(samplePointFn, totalLen, baseRadius, time, computeProfile) {
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    // Stop inner core smoothly before the narrow tapered tail tip so it NEVER pokes out and turns the tail dark!
    const coreSpan = Math.max(8, totalLen * 0.78 - 2.2);
    for (let i = 0; i <= coreSegs; i++) {
      const t = i / coreSegs;
      const s = 2.2 + t * coreSpan;
      const { scale, sinkExtra } = computeProfile(t * 0.78);
      const endFade = t > 0.82 ? Math.max(0, 1.0 - (t - 0.82) / 0.18) : 1.0;
      const r = baseRadius * 0.54 * scale * endFade;

      samplePointFn(s, pCur);
      samplePointFn(Math.max(0, s - 2.0), pPrev);
      samplePointFn(s + 2.0, pNext);

      const wave = Math.sin(time * 2.3 - t * 10.5) * 0.24;
      const yCur = pCur.y + baseRadius * 2 * scale * 0.33 - sinkExtra + wave;
      const yPrev = pPrev.y + baseRadius * 2 * scale * 0.33 - sinkExtra;
      const yNext = pNext.y + baseRadius * 2 * scale * 0.33 - sinkExtra;
      pCur.y = yCur;

      tang.set(pPrev.x - pNext.x, yPrev - yNext, pPrev.z - pNext.z);
      if (tang.lengthSq() < 1e-6) tang.set(0, 0, -1);
      else tang.normalize();

      side.crossVectors(tang, refUp);
      if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
      else side.normalize();
      up.crossVectors(side, tang).normalize();

      for (let j = 0; j < radialSegs; j++) {
        const nx = side.x * cosAng[j] + up.x * sinAng[j];
        const ny = side.y * cosAng[j] + up.y * sinAng[j];
        const nz = side.z * cosAng[j] + up.z * sinAng[j];
        const vi = i * radialSegs + j;
        pos.setXYZ(vi, pCur.x + nx * r, pCur.y + ny * r, pCur.z + nz * r);
        norm.setXYZ(vi, nx, ny, nz);
      }
    }
    pos.needsUpdate = true;
    norm.needsUpdate = true;
  }

  return { mesh, update };
}

/**
 * Volumetric 3D normal-shaded billowing sand-dust plumes hugging the worm body and wake.
 * Uses a 4-channel normal-encoded puff texture (R=density, G=crown, BA=2D puff normal)
 * with directional sun-wrapping, dark-umber self-shadowed undersides, golden backlit rims,
 * and turbulent edge-fraying erosion as each cloud ages!
 */
function createDustPlume(_unusedTexture, maxParticles = 360) {
  const puffTex = createNormalPuffTexture();
  const quadGeo = new THREE.PlaneGeometry(1, 1);

  const offsets = new Float32Array(maxParticles * 3);
  const scales = new Float32Array(maxParticles);
  const alphas = new Float32Array(maxParticles);
  const rots = new Float32Array(maxParticles);
  const ages = new Float32Array(maxParticles);
  const seeds = new Float32Array(maxParticles);

  const offsetAttr = new THREE.InstancedBufferAttribute(offsets, 3);
  offsetAttr.setUsage(THREE.DynamicDrawUsage);
  const scaleAttr = new THREE.InstancedBufferAttribute(scales, 1);
  scaleAttr.setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.InstancedBufferAttribute(alphas, 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);
  const rotAttr = new THREE.InstancedBufferAttribute(rots, 1);
  rotAttr.setUsage(THREE.DynamicDrawUsage);
  const ageAttr = new THREE.InstancedBufferAttribute(ages, 1);
  ageAttr.setUsage(THREE.DynamicDrawUsage);
  const seedAttr = new THREE.InstancedBufferAttribute(seeds, 1);
  seedAttr.setUsage(THREE.DynamicDrawUsage);

  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.index = quadGeo.index;
  instGeo.attributes.position = quadGeo.attributes.position;
  instGeo.attributes.uv = quadGeo.attributes.uv;
  instGeo.setAttribute('aOffset', offsetAttr);
  instGeo.setAttribute('aScale', scaleAttr);
  instGeo.setAttribute('aAlpha', alphaAttr);
  instGeo.setAttribute('aRot', rotAttr);
  instGeo.setAttribute('aAge', ageAttr);
  instGeo.setAttribute('aSeed', seedAttr);
  instGeo.instanceCount = maxParticles;

  const velX = new Float32Array(maxParticles);
  const velY = new Float32Array(maxParticles);
  const velZ = new Float32Array(maxParticles);
  const age = new Float32Array(maxParticles);
  const life = new Float32Array(maxParticles);
  const baseSize = new Float32Array(maxParticles);

  for (let i = 0; i < maxParticles; i++) {
    age[i] = 999;
    life[i] = 1;
    offsets[i * 3 + 1] = -9999;
    alphas[i] = 0;
    ages[i] = 1;
    seeds[i] = Math.random();
  }

  const mat = new THREE.ShaderMaterial({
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
      varying vec3 vWorldPos;
      varying vec3 vSunView;

      void main() {
        vUv = uv;
        vAlpha = aAlpha;
        vAge = aAge;
        vSeed = aSeed;

        float c = cos(aRot);
        float s = sin(aRot);
        vec2 stretched = vec2(position.x * 1.18, position.y * 0.96);
        vec2 localPos = vec2(
          stretched.x * c - stretched.y * s,
          stretched.x * s + stretched.y * c
        ) * aScale;

        // Pick 1 of 4 distinct fractal wisp tiles from the 256x256 2x2 atlas per particle!
        float tileId = floor(fract(aSeed * 13.73) * 4.0);
        vUv = (uv + vec2(mod(tileId, 2.0), floor(tileId * 0.5))) * 0.5;

        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 worldPos = aOffset + camRight * localPos.x + camUp * localPos.y;
        vWorldPos = worldPos;

        // Express sun direction in rotated billboard space for crisp 3D normal-lit billowing!
        vec3 sLocal = vec3(dot(uSunDir, camRight), dot(uSunDir, camUp), 0.55);
        vSunView = normalize(vec3(
          sLocal.x * c + sLocal.y * s,
          -sLocal.x * s + sLocal.y * c,
          sLocal.z
        ));

        vec4 mvPosition = viewMatrix * vec4(worldPos, 1.0);
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uPuff;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      uniform float uTime;
      varying vec2 vUv;
      varying float vAlpha;
      varying float vAge;
      varying float vSeed;
      varying float vFogDepth;
      varying vec3 vWorldPos;
      varying vec3 vSunView;

      void main() {
        vec4 t = texture2D(uPuff, vUv);
        float body = t.r;

        // Feathery wind-fraying edge erosion using a second offset atlas sample (zero round cotton-ball edges!)
        vec2 localUv = fract(vUv * 2.0);
        float n = texture2D(uPuff, fract(localUv * 0.82 + vec2(vSeed * 0.71, vSeed * 0.43 - uTime * 0.04)) * 0.5 + 0.5).r;
        body *= smoothstep(-0.14, 0.56, body + 0.20 - vAge * 0.92 * (1.35 - n) - (0.62 - n) * 0.54);

        // Soft bottom fade melts dust wisps seamlessly into dunes
        float groundSoft = smoothstep(0.0, 0.28, localUv.y);
        float a = body * groundSoft * vAlpha * smoothstep(2.0, 10.0, vFogDepth);
        if (a < 0.004) discard;

        // Warm natural Saharan ochre-sand dust matching dunes (NEVER milky white/ivory blobs!)
        vec3 N = vec3(t.ba * 2.0 - 1.0, 0.0);
        N.z = sqrt(max(1.0 - dot(N.xy, N.xy), 0.06));
        float wrap = clamp(dot(normalize(N), vSunView) * 0.5 + 0.5, 0.0, 1.0);
        float lit = mix(0.18, 1.0, wrap * wrap) * (0.45 + 0.55 * t.g);

        vec3 shadowCol = vec3(0.24, 0.125, 0.062);
        vec3 sunlitCol = vec3(0.82, 0.49, 0.24);
        vec3 col = mix(shadowCol, sunlitCol, lit);

        // Subtle warm golden forward-scatter ONLY when looking into the sun
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float backSun = pow(max(dot(viewDir, uSunDir), 0.0), 3.5);
        col += vec3(0.92, 0.56, 0.26) * backSun * (0.18 + 0.65 * (1.0 - body)) * (0.35 + 0.65 * t.g);

        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor);
        gl_FragColor = vec4(col, a);
      }
    `,
  });

  const mesh = new THREE.Mesh(instGeo, mat);
  mesh.frustumCulled = false;

  let cursor = 0;
  let spawnAccum = 0;
  let seeded = false;

  function spawnOne(x, y, z, vx, vy, vz, sz, lifeSec, initialAge = 0) {
    const i = cursor;
    cursor = (cursor + 1) % maxParticles;
    offsets[i * 3] = x;
    offsets[i * 3 + 1] = y;
    offsets[i * 3 + 2] = z;
    velX[i] = vx;
    velY[i] = vy;
    velZ[i] = vz;
    age[i] = initialAge;
    life[i] = lifeSec;
    baseSize[i] = sz;
    // Full 360-degree random rotation per puff eliminates identical silhouette repetition!
    rots[i] = Math.random() * Math.PI * 2;
    seeds[i] = Math.random();
    scales[i] = sz;
    alphas[i] = 0;
    ages[i] = Math.min(1, initialAge / Math.max(0.01, lifeSec));
  }

  function update(dt, time, headPos, heading, radius, surgeFactor, samplePointFn, activeLen = 145, emitActive = true, driftSide = 0, driftAmt = 0) {
    mat.uniforms.uTime.value = time;
    const rightX = Math.cos(heading);
    const rightZ = Math.sin(heading);
    const fwdX = Math.sin(heading);
    const fwdZ = -Math.cos(heading);
    const tmpPt = new THREE.Vector3();
    const scaleMul = Math.max(0.95, radius / 3.6);

    if (!seeded && emitActive) {
      seeded = true;
      for (let k = 0; k < 120; k++) {
        const s = 4 + (k / 120) * Math.min(activeLen, 220);
        samplePointFn(s, tmpPt);
        const sideSign = (k & 1) ? 1 : -1;
        const lat = sideSign * (radius * 1.25 + Math.random() * 2.8 * scaleMul);
        const sx = tmpPt.x + rightX * lat + (Math.random() - 0.5) * 1.8;
        const sz = tmpPt.z + rightZ * lat + (Math.random() - 0.5) * 1.8;
        const puffSz = (3.8 + Math.random() * 3.2) * scaleMul;
        const sy = getTerrainHeight(sx, sz) + puffSz * 0.28 + Math.random() * 0.5;
        const lifeSec = 1.6 + Math.random() * 0.9;
        spawnOne(
          sx, sy, sz,
          -fwdX * 4.5 + rightX * sideSign * 3.4,
          0.95 + Math.random() * 1.3,
          -fwdZ * 4.5 + rightZ * sideSign * 3.4,
          puffSz,
          lifeSec,
          Math.random() * lifeSec * 0.65
        );
      }
    }

    if (emitActive) {
      const rate = (95 + surgeFactor * 75 + driftAmt * 115) * Math.min(1.45, scaleMul);
      spawnAccum += dt * rate;

      while (spawnAccum >= 1) {
        spawnAccum -= 1;
        const isRooster = driftAmt > 0.25 && driftSide !== 0 && Math.random() < 0.68;
        // Concentrate wispy sand clouds near the plowing head & shoulders (no isolated spaced discs along the tail!)
        const s = isRooster ? (2.5 + Math.random() * 26.0) : (1.5 + Math.pow(Math.random(), 1.65) * 34.0);
        samplePointFn(s, tmpPt);
        const sideSign = isRooster ? driftSide : (Math.random() < 0.5 ? -1 : 1);
        const lat = sideSign * (radius * 1.05 + Math.random() * 2.2 * scaleMul);
        const sx = tmpPt.x + rightX * lat + (Math.random() - 0.5) * 2.0;
        const sz = tmpPt.z + rightZ * lat + (Math.random() - 0.5) * 2.0;
        const puffSz = (3.4 + Math.random() * 3.4 + surgeFactor * 1.4 + (isRooster ? 2.6 : 0)) * scaleMul;
        const sy = getTerrainHeight(sx, sz) + puffSz * 0.22 + Math.random() * 0.5;
        const upVel = isRooster
          ? (6.5 + Math.random() * 8.5) * (0.7 + driftAmt * 0.6)
          : (1.4 + Math.random() * 2.0 + surgeFactor * 1.8);
        const latVel = isRooster
          ? (8.5 + Math.random() * 7.5) * (0.7 + driftAmt * 0.5)
          : (4.4 + surgeFactor * 3.6);
        spawnOne(
          sx, sy, sz,
          -fwdX * (4.8 + surgeFactor * 4.0) + rightX * sideSign * latVel,
          upVel,
          -fwdZ * (4.8 + surgeFactor * 4.0) + rightZ * sideSign * latVel,
          puffSz,
          (isRooster ? 1.25 : 1.35) + Math.random() * 0.75
        );
      }
    }

    for (let i = 0; i < maxParticles; i++) {
      if (age[i] >= life[i]) {
        alphas[i] = 0;
        ages[i] = 1;
        continue;
      }
      age[i] += dt;
      const t = Math.min(1, age[i] / life[i]);
      const idx = i * 3;
      offsets[idx] += velX[i] * dt;
      offsets[idx + 1] += velY[i] * dt;
      offsets[idx + 2] += velZ[i] * dt;
      velX[i] *= 0.976;
      velZ[i] *= 0.976;
      velY[i] -= (velY[i] > 2.2 ? 12.5 : 0.75) * dt;
      rots[i] += (seeds[i] - 0.5) * 0.85 * dt;

      scales[i] = baseSize[i] * (0.85 + t * 1.95);
      ages[i] = t;
      // Soft, feathery, translucent Sahara dust (0.30 peak, smooth dissipation — NEVER solid opaque cotton pads!)
      alphas[i] = Math.sin(Math.min(1, t * 4.5) * Math.PI * 0.5) * Math.pow(1 - t, 1.55) * 0.30;
    }

    offsetAttr.needsUpdate = true;
    scaleAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
    rotAttr.needsUpdate = true;
    ageAttr.needsUpdate = true;
    seedAttr.needsUpdate = true;
  }

  function spawnBurst(x, y, z, count = 24, power = 1.0) {
    for (let k = 0; k < count; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (8.5 + Math.random() * 15.0) * power;
      spawnOne(
        x + Math.cos(ang) * (2.4 + Math.random() * 2.5),
        y + 0.5 + Math.random() * 1.2,
        z + Math.sin(ang) * (2.4 + Math.random() * 2.5),
        Math.cos(ang) * spd,
        (6.0 + Math.random() * 10.5) * power,
        Math.sin(ang) * spd,
        (3.6 + Math.random() * 3.0) * Math.min(1.4, power),
        1.15 + Math.random() * 0.70
      );
    }
  }

  function clear() {
    seeded = false;
    spawnAccum = 0;
    for (let i = 0; i < maxParticles; i++) {
      age[i] = 999;
      alphas[i] = 0;
      ages[i] = 1;
      offsets[i * 3 + 1] = -9999;
    }
    offsetAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
    ageAttr.needsUpdate = true;
  }

  return { points: mesh, update, spawnBurst, clear };
}

/**
 * Cinema-grade velocity-stretched ballistic sand-grain & golden spark streaks (InstancedBufferGeometry, 1 draw call!):
 * - Stretches each flying sand grain along its true camera-space velocity vector (fly.xy) for real kinetic motion blur!
 * - Mixes fine tumbling copper-amber sand streaks, soft airborne sand mist droplets, and sparkling golden quartz sparks!
 */
function createSandSprayChunks(maxGrains = 1000) {
  const quad = new THREE.PlaneGeometry(2, 2);
  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.index = quad.index;
  instGeo.attributes.position = quad.attributes.position;

  const aPData = new Float32Array(maxGrains * 4); // x, y, z, width
  const aVData = new Float32Array(maxGrains * 4); // vx, vy, vz, ageNorm (0..1)
  const aCData = new Float32Array(maxGrains * 4); // alpha, seed, kind (0=streak, 1=spark, 2=mist), unused
  const age = new Float32Array(maxGrains);
  const life = new Float32Array(maxGrains);
  age.fill(999);
  life.fill(1);
  for (let i = 0; i < maxGrains; i++) {
    aPData[i * 4 + 1] = -9999;
    aVData[i * 4 + 3] = 1;
  }

  const aPAttr = new THREE.InstancedBufferAttribute(aPData, 4).setUsage(THREE.DynamicDrawUsage);
  const aVAttr = new THREE.InstancedBufferAttribute(aVData, 4).setUsage(THREE.DynamicDrawUsage);
  const aCAttr = new THREE.InstancedBufferAttribute(aCData, 4).setUsage(THREE.DynamicDrawUsage);
  instGeo.setAttribute('aP', aPAttr);
  instGeo.setAttribute('aV', aVAttr);
  instGeo.setAttribute('aC', aCAttr);
  instGeo.instanceCount = maxGrains;

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uSunDir: { value: SUN_DIR.clone().normalize() },
      uFogColor: { value: new THREE.Color(0xcfa878) },
      uFogNear: { value: 360.0 },
      uFogFar: { value: 1620.0 },
      uTime: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aP;
      attribute vec4 aV;
      attribute vec4 aC;
      varying vec2 vQ;
      varying float vAge;
      varying float vSeed;
      varying float vKind;
      varying float vAlpha;
      varying float vFogDepth;
      varying vec3 vWorldPos;
      void main() {
        vQ = position.xy;
        vAge = aV.w;
        vSeed = aC.y;
        vKind = aC.z;
        vAlpha = aC.x;

        vec4 mv = viewMatrix * vec4(aP.xyz, 1.0);
        vFogDepth = -mv.z;
        vWorldPos = aP.xyz;

        // Fine, delicate sand-grain velocity stretching (compact & sandy, NEVER oversized bright white streaks!)
        vec3 fly = (viewMatrix * vec4(aV.xyz, 0.0)).xyz;
        float w = max(aP.w, -mv.z * 0.0009);
        if (vKind > 1.5) {
          // Fine soft sand-mist wisp
          float r = w * (0.85 + vAge * 1.25);
          mv.xy += vQ * r;
        } else {
          vec2 dir = fly.xy * 0.011;
          float len = length(dir) + 1e-4;
          vec2 uDir = dir / len;
          float streakLen = min(len, w * 2.4);
          mv.xy += uDir * vQ.y * (w + streakLen) + vec2(-uDir.y, uDir.x) * vQ.x * w;
        }

        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      uniform float uTime;
      varying vec2 vQ;
      varying float vAge;
      varying float vSeed;
      varying float vKind;
      varying float vAlpha;
      varying float vFogDepth;
      varying vec3 vWorldPos;

      void main() {
        if (vAge >= 0.995 || vAlpha <= 0.005) discard;
        float r = length(vQ);
        if (r > 1.0) discard;

        vec3 vDir = normalize(vWorldPos - cameraPosition);
        float fs = pow(max(dot(vDir, uSunDir), 0.0), 3.0);
        float lifeFade = sin(min(1.0, vAge * 7.5) * 1.5708) * (1.0 - smoothstep(0.55, 1.0, vAge));
        float nearFade = smoothstep(0.6, 3.2, vFogDepth);

        if (vKind > 0.5 && vKind < 1.5) {
          // Subtle warm amber-gold sunlit sand glint (blends organically with sand dust!)
          float sparkle = 0.65 + 0.35 * sin(uTime * 26.0 + vSeed * 54.0);
          float a = smoothstep(1.0, 0.25, r) * lifeFade * vAlpha * nearFade * 0.48;
          vec3 col = vec3(1.05, 0.72, 0.36) * sparkle;
          col = mix(col, uFogColor, smoothstep(uFogNear, uFogFar, vFogDepth));
          gl_FragColor = vec4(col, a);
          return;
        }

        // Authentic sunlit Sahara sand-colored grains & fine mist matching our barghan dunes!
        float shape = vKind > 1.5 ? smoothstep(1.0, 0.14, r) : smoothstep(1.0, 0.25, r);
        float shadeVar = 0.78 + fract(vSeed * 37.3) * 0.32;
        vec3 col = mix(vec3(0.46, 0.28, 0.14), vec3(0.96, 0.68, 0.38), clamp(fs * 0.55 + 0.42 - vQ.y * 0.20, 0.0, 1.0)) * shadeVar;
        col = mix(col, uFogColor, smoothstep(uFogNear, uFogFar, vFogDepth));
        float a = shape * lifeFade * vAlpha * nearFade * (vKind > 1.5 ? 0.36 : 0.62);
        if (a < 0.01) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
  });

  const mesh = new THREE.Mesh(instGeo, mat);
  mesh.frustumCulled = false;

  let cursor = 0;
  function spawn(x, y, z, uvx, uvy, uvz, lifeSec, width, kind = 0, alpha = 0.95) {
    const i = cursor;
    cursor = (cursor + 1) % maxGrains;
    const i4 = i * 4;
    aPData[i4] = x;
    aPData[i4 + 1] = y;
    aPData[i4 + 2] = z;
    aPData[i4 + 3] = width;
    aVData[i4] = uvx;
    aVData[i4 + 1] = uvy;
    aVData[i4 + 2] = uvz;
    aVData[i4 + 3] = 0;
    aCData[i4] = alpha;
    aCData[i4 + 1] = Math.random();
    aCData[i4 + 2] = kind;
    aCData[i4 + 3] = 0;
    age[i] = 0;
    life[i] = lifeSec;
  }

  function spawnSideSpray(x, y, z, heading, speed, radius, count = 10, power = 1.0, sideOnly = 0) {
    const rX = Math.cos(heading);
    const rZ = Math.sin(heading);
    const fX = Math.sin(heading);
    const fZ = -Math.cos(heading);
    const scaleMul = Math.max(0.95, radius / 3.6);
    const total = count * 3;
    for (let k = 0; k < total; k++) {
      const side = sideOnly !== 0 ? sideOnly : (Math.random() < 0.5 ? -1 : 1);
      const roll = Math.random();
      const kind = roll < 0.04 ? 1 : (roll < 0.52 ? 2 : 0);
      const w = kind === 1
        ? (0.042 + Math.random() * 0.036) * scaleMul
        : (kind === 2 ? (0.26 + Math.random() * 0.28) * scaleMul : (0.045 + Math.random() * 0.055) * scaleMul);
      const latSpd = side * (9.5 + Math.random() * 19.0) * power * scaleMul;
      const fwdSpd = speed * (0.16 + Math.random() * 0.44);
      const upSpd = (6.0 + Math.random() * 14.0) * power * (kind === 2 ? 0.70 : 1.08);
      const backJitter = (Math.random() - 0.35) * radius * 2.2;
      spawn(
        x + rX * side * radius * (0.76 + Math.random() * 0.52) - fX * backJitter,
        y + 0.30 + Math.random() * 1.1 * scaleMul,
        z + rZ * side * radius * (0.76 + Math.random() * 0.52) - fZ * backJitter,
        rX * latSpd + fX * fwdSpd,
        upSpd,
        rZ * latSpd + fZ * fwdSpd,
        (kind === 2 ? 0.70 : 0.48) + Math.random() * 0.65,
        w,
        kind,
        kind === 2 ? 0.80 : 0.95
      );
    }
  }

  function spawnFountain(x, y, z, count = 55, power = 1.2, radiusScale = 1.0) {
    const total = Math.min(150, count * 2);
    for (let k = 0; k < total; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (6.5 + Math.random() * 21.0) * power * radiusScale;
      const roll = Math.random();
      const kind = roll < 0.10 ? 1 : (roll < 0.38 ? 2 : 0);
      const w = kind === 1
        ? (0.048 + Math.random() * 0.042) * radiusScale
        : (kind === 2 ? (0.34 + Math.random() * 0.36) * radiusScale : (0.055 + Math.random() * 0.068) * radiusScale);
      spawn(
        x + Math.cos(ang) * (0.8 + Math.random() * 3.0 * radiusScale),
        y + 0.4 + Math.random() * 1.4,
        z + Math.sin(ang) * (0.8 + Math.random() * 3.0 * radiusScale),
        Math.cos(ang) * spd,
        (9.5 + Math.random() * 19.0) * power,
        Math.sin(ang) * spd,
        0.65 + Math.random() * 0.80,
        w,
        kind,
        kind === 2 ? 0.82 : 0.96
      );
    }
  }

  function update(dt, time = 0) {
    mat.uniforms.uTime.value = time;
    for (let i = 0; i < maxGrains; i++) {
      const i4 = i * 4;
      if (age[i] >= life[i]) {
        aPData[i4 + 1] = -9999;
        aVData[i4 + 3] = 1;
        aCData[i4] = 0;
        continue;
      }
      age[i] += dt;
      aVData[i4 + 3] = Math.min(1, age[i] / life[i]);
      const grav = aCData[i4 + 2] > 1.5 ? 15.0 : 30.0;
      aPData[i4] += (aVData[i4] + 2.6) * dt;
      aPData[i4 + 1] += aVData[i4 + 1] * dt;
      aPData[i4 + 2] += (aVData[i4 + 2] + 1.4) * dt;
      aVData[i4 + 1] -= grav * dt;
      aVData[i4] *= 0.984;
      aVData[i4 + 2] *= 0.984;
    }
    aPAttr.needsUpdate = true;
    aVAttr.needsUpdate = true;
    aCAttr.needsUpdate = true;
  }

  function clear() {
    age.fill(999);
    for (let i = 0; i < maxGrains; i++) {
      const i4 = i * 4;
      aPData[i4 + 1] = -9999;
      aVData[i4 + 3] = 1;
      aCData[i4] = 0;
    }
    aPAttr.needsUpdate = true;
    aVAttr.needsUpdate = true;
    aCAttr.needsUpdate = true;
  }

  return { mesh, spawnSideSpray, spawnFountain, update, clear };
}

/**
 * Exact reference upper convex-hull tautness pass (eQ):
 * Given radial push-out depths along a rope's nodes, computes the upper concave envelope
 * so the rope stretches tautly over curved armor plates like a real cable over a log (zero kinks, zero clipping!).
 */
const _hullStack = new Int32Array(48);
function applyUpperConvexHull(arr, count) {
  const n = count - 1;
  if (n <= 1) return arr;
  let r = 0;
  _hullStack[0] = 0;
  arr[0] = 0;
  arr[n] = 0;
  for (let i = 1; i <= n; i++) {
    while (r > 0) {
      const a = _hullStack[r - 1];
      const b = _hullStack[r];
      if ((arr[b] - arr[a]) * (i - a) > (arr[i] - arr[a]) * (b - a)) break;
      r--;
    }
    _hullStack[++r] = i;
  }
  for (let k = 1; k <= r; k++) {
    const a = _hullStack[k - 1];
    const b = _hullStack[k];
    const span = b - a;
    for (let i = a + 1; i < b; i++) {
      const t = (i - a) / span;
      arr[i] = arr[a] + (arr[b] - arr[a]) * t;
    }
  }
  return arr;
}

/**
 * Physical 44-node 6-sided 3D wrapped rope (matching reference pQ + xZ + De + eQ):
 * - 44 nodes from worm shoulder armor pin (node 0) to rider hand (node 43)
 * - Elliptical waist-wrap during Drift 360° spin (nodes 18..43 wrap smoothly around the rider's hips!)
 * - Worm armor cylinder clearance + upper convex hull so ropes stretch taut over curved scales without ever clipping
 * - Subtle living wind flutter on free spans + distance-adaptive thickness so ropes stay crisp at any camera angle
 */
function createPhysicalWrappedRope(baseRadius = 0.030, nodeCount = 44, radialSegs = 6) {
  const ropeMat = new THREE.MeshStandardMaterial({
    color: 0x1e130a,
    roughness: 0.96,
    metalness: 0.0,
  });
  const segs = nodeCount - 1;
  const vertCount = nodeCount * radialSegs;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const indices = [];
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * radialSegs + j;
      const b = i * radialSegs + ((j + 1) % radialSegs);
      const c = (i + 1) * radialSegs + j;
      const d = (i + 1) * radialSegs + ((j + 1) % radialSegs);
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setIndex(indices);
  const mesh = new THREE.Mesh(geo, ropeMat);
  mesh.castShadow = false;
  mesh.frustumCulled = false;

  const places = Array.from({ length: nodeCount }, () => new THREE.Vector3());
  const radDirs = Array.from({ length: nodeCount }, () => new THREE.Vector3());
  const pushDepths = new Float64Array(nodeCount);

  const cosAng = new Float32Array(radialSegs);
  const sinAng = new Float32Array(radialSegs);
  for (let j = 0; j < radialSegs; j++) {
    const ang = (j / radialSegs) * Math.PI * 2;
    cosAng[j] = Math.cos(ang);
    sinAng[j] = Math.sin(ang);
  }

  const pTan = new THREE.Vector3();
  const pRight = new THREE.Vector3();
  const pUp = new THREE.Vector3();
  const baseRight = new THREE.Vector3();
  const refUp = new THREE.Vector3(0, 1, 0);
  const tmpAxis = new THREE.Vector3();

  function updateRope(
    pinWorld,
    handWorld,
    {
      sagDepth = 0.085,
      time = 0,
      speedNorm = 0.6,
      tension = 0.65,
      sideSign = 1,
      bank = 0,
      wound = null,
      standMatrix = null,
      hipsMatrix = null,
      armorClear = null,
      cameraPos = null,
    } = {}
  ) {
    // 1) Exact 1-to-1 xZ() base / waist-wrap polyline (44 nodes: [0..43], armor seam -> closed fist palm center)
    const straightCount = buildWrappedRopePlaces(places, pinWorld, handWorld, wound, standMatrix, hipsMatrix);

    // 2) Living physical cable catenary sag + subtle wind-wave (taut under load, gentle weighty curve at cruise!)
    if (straightCount > 2) {
      pTan.subVectors(places[straightCount - 1], pinWorld);
      if (pTan.lengthSq() < 1e-6) pTan.set(0, 0, -1);
      else pTan.normalize();
      baseRight.crossVectors(pTan, refUp);
      if (baseRight.lengthSq() < 1e-4) baseRight.set(1, 0, 0);
      else baseRight.normalize();

      const slack = Math.max(0.06, 1.0 - tension * 0.86);
      const phase = sideSign * 1.9;
      for (let i = 1; i < straightCount - 1; i++) {
        const t = i / (straightCount - 1);
        const env = 4.0 * t * (1.0 - t);
        const w1 = Math.sin(t * 3.6 - time * (6.2 + speedNorm * 4.2) + phase);
        const w2 = Math.sin(t * 6.8 - time * (9.8 + speedNorm * 5.5) - phase * 0.6);
        const whipAmp = (0.014 + speedNorm * 0.028) * slack * env;
        const latBow = (w1 * 0.75 + w2 * 0.25) * whipAmp + (-bank * 0.11) * slack * env;
        const vertWhip = (w1 * 0.55 - w2 * 0.45) * whipAmp * 0.40;
        places[i].addScaledVector(baseRight, latBow);
        places[i].y += -env * sagDepth + vertWhip;
      }
    }

    // 3) EXACT per-node tapered worm-spine armor clearance + Upper Convex Hull (ZERO 90-deg coat-hanger kink!):
    //    Evaluates exact local wormSurfaceR/wormClearR at each node's actual arc-length sLocal along the tapered head!
    if (armorClear && straightCount > 2) {
      const { spinePts, baseRadius: wR, sPin, sRide } = armorClear;
      const segCount = (spinePts ? spinePts.length : 0) - 1;
      let anyHit = false;
      for (let i = 0; i < straightCount; i++) {
        const pt = places[i];
        let bestDistSq = Infinity;
        let bestCx = pt.x, bestCy = pt.y, bestCz = pt.z;
        let bestU = 0;
        for (let s = 0; s < segCount; s++) {
          const a = spinePts[s];
          const b = spinePts[s + 1];
          tmpAxis.subVectors(b, a);
          const lenSq = Math.max(1e-5, tmpAxis.lengthSq());
          const u = Math.max(0, Math.min(1, ((pt.x - a.x) * tmpAxis.x + (pt.y - a.y) * tmpAxis.y + (pt.z - a.z) * tmpAxis.z) / lenSq));
          const cx = a.x + tmpAxis.x * u;
          const cy = a.y + tmpAxis.y * u;
          const cz = a.z + tmpAxis.z * u;
          const dx = pt.x - cx, dy = pt.y - cy, dz = pt.z - cz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            bestCx = cx; bestCy = cy; bestCz = cz;
            bestU = (s + u) / segCount;
          }
        }
        radDirs[i].set(pt.x - bestCx, pt.y - bestCy, pt.z - bestCz);
        const dist = radDirs[i].length();
        if (dist > 1e-5) radDirs[i].multiplyScalar(1.0 / dist);
        else radDirs[i].set(0, 1, 0);

        // Exact tapered worm radius at this exact spine position sLocal & polar angle from dorsal up!
        const sLocal = sPin + (sRide - sPin) * bestU;
        const polarAng = Math.acos(Math.max(-1, Math.min(1, radDirs[i].y)));
        const localR = wormClearR(wR, sLocal, polarAng) + 0.03;
        const pinEase = i < 5 ? i / 5 : 1.0;
        const need = (localR - dist) * pinEase;
        pushDepths[i] = need > 0 ? need : 0;
        if (need > 0 && i > 0 && i < straightCount - 1) anyHit = true;
      }
      if (anyHit) {
        applyUpperConvexHull(pushDepths, straightCount);
        for (let i = 1; i < straightCount - 1; i++) {
          if (pushDepths[i] > 1e-4) {
            places[i].addScaledVector(radDirs[i], pushDepths[i]);
          }
        }
      }
    }

    // 4) Build smooth parallel-transported 6-sided tube mesh with camera-distance readable thickness
    const pos = geo.attributes.position.array;
    const norm = geo.attributes.normal.array;
    pRight.set(0.31, 0.9, 0.3);
    for (let i = 0; i < nodeCount; i++) {
      const pt = places[i];
      const prev = places[Math.max(0, i - 1)];
      const next = places[Math.min(nodeCount - 1, i + 1)];
      pTan.subVectors(next, prev);
      if (pTan.lengthSq() < 1e-8) pTan.set(0, 0, -1);
      else pTan.normalize();

      // Parallel transport normal frame along all nodes (zero twist-pinch even around 360° waist wrap!)
      pRight.addScaledVector(pTan, -pRight.dot(pTan));
      if (pRight.lengthSq() < 1e-6) {
        pRight.set(Math.abs(pTan.y) < 0.9 ? 0 : 1, Math.abs(pTan.y) < 0.9 ? 1 : 0, 0);
        pRight.addScaledVector(pTan, -pRight.dot(pTan));
      }
      pRight.normalize();
      pUp.crossVectors(pTan, pRight);

      let rad = baseRadius;
      if (cameraPos) {
        const camD = pt.distanceTo(cameraPos);
        rad = Math.min(0.068, Math.max(baseRadius, camD * 0.00165));
      }

      for (let j = 0; j < radialSegs; j++) {
        const nx = pRight.x * cosAng[j] + pUp.x * sinAng[j];
        const ny = pRight.y * cosAng[j] + pUp.y * sinAng[j];
        const nz = pRight.z * cosAng[j] + pUp.z * sinAng[j];
        const idx = (i * radialSegs + j) * 3;
        norm[idx] = nx;
        norm[idx + 1] = ny;
        norm[idx + 2] = nz;
        pos[idx] = pt.x + nx * rad;
        pos[idx + 1] = pt.y + ny * rad;
        pos[idx + 2] = pt.z + nz * rad;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
  }

  return { mesh, updateRope };
}

export function createSandwyrm(scene, dustTexture, assets, sandParticles = null) {
  const {
    headGeometry,
    headMaterial,
    segmentGeometry,
    segmentMaterial,
    segmentLodGeometry,
    riderGeometry,
    riderMaterial,
    riderAnimatedScene,
    riderAnimatedClips,
  } = assets;

  // Geometries are already vertically centered & head yaw/pitch normalized ONCE in modelLoader.js!
  const segTopLocalY = segmentGeometry.boundingBox.max.y;
  const headMaxLocalY = headGeometry.boundingBox.max.y;

  // Hybrid 2-tier colossal instancing:
  // - First 18 rings closest to camera use full-detail segmentGeometry (4,473 tris, casts shadow)
  // - Rings 19..160 use segmentLodGeometry (1,151 tris) with IDENTICAL segmentMaterial -> seamless 300m+ Leviathan!
  // - Solid inner coreTube casts shadow along the ENTIRE 300m+ spine for only 1.3K tris (saves ~160K shadow tris!)
  const HERO_MAX_SEGS = 12;
  const TAIL_LOD_MAX_SEGS = 118;
  const MAX_SEGMENTS = HERO_MAX_SEGS + TAIL_LOD_MAX_SEGS;
  const MIN_SEGMENTS = 24;

  // Dynamic girth & crisp sawtooth ring spacing matching 7d04de79 model (ring length 0.365)
  let baseRadius = computeWormRadius(100);
  let wormScale = baseRadius * 2.0;
  let segSpacing = wormScale * 0.34;

  function computeSegmentCount(len, spacing = segSpacing) {
    // True monumental visual length: ~74% of reported length in visible curving body + head!
    // 100m -> ~48 segs (~74m body); 200m -> ~83 segs (~148m); 300m -> ~114 segs (~224m!); 500m -> 160 segs (~355m!)
    const targetBodyMeters = Math.max(46, len * 0.74);
    return Math.max(MIN_SEGMENTS, Math.min(MAX_SEGMENTS, Math.round(targetBodyMeters / Math.max(0.8, spacing))));
  }

  const bodySegGeo = segmentGeometry.clone();
  const bodyDissolveArr = new Float32Array(HERO_MAX_SEGS);
  const bodyDissolveAttr = new THREE.InstancedBufferAttribute(bodyDissolveArr, 1).setUsage(THREE.DynamicDrawUsage);
  bodySegGeo.setAttribute('aDissolve', bodyDissolveAttr);

  const bodyInstanced = new THREE.InstancedMesh(bodySegGeo, segmentMaterial, HERO_MAX_SEGS);
  bodyInstanced.visible = false;

  const tailSegGeo = (segmentLodGeometry || segmentGeometry).clone();
  const tailDissolveArr = new Float32Array(TAIL_LOD_MAX_SEGS);
  const tailDissolveAttr = new THREE.InstancedBufferAttribute(tailDissolveArr, 1).setUsage(THREE.DynamicDrawUsage);
  tailSegGeo.setAttribute('aDissolve', tailDissolveAttr);

  const tailLodInstanced = new THREE.InstancedMesh(tailSegGeo, segmentMaterial, TAIL_LOD_MAX_SEGS);
  tailLodInstanced.visible = false;

  const coreTube = createSolidCoreTube(8, 6);
  coreTube.mesh.visible = false;

  const headGroup = new THREE.Group();
  headGroup.visible = false;
  const headMesh = new THREE.Mesh(headGeometry, headMaterial);
  headGroup.add(headMesh);

  // Surface footing & forward brow anchor markers (re-scaled dynamically as worm girth grows!)
  const riderFootAnchor = new THREE.Object3D();
  headGroup.add(riderFootAnchor);

  const headAnchorLeftObj = new THREE.Object3D();
  headGroup.add(headAnchorLeftObj);

  const headAnchorRightObj = new THREE.Object3D();
  headGroup.add(headAnchorRightObj);

  // Forged desert maker-hook iron pins wedged directly into the worm's forward armor seam!
  const hookGeo = new THREE.TorusGeometry(0.14, 0.042, 6, 12);
  const hookMat = new THREE.MeshStandardMaterial({ color: 0x3b2c1e, roughness: 0.55, metalness: 0.65 });
  const leftHook = new THREE.Mesh(hookGeo, hookMat);
  const rightHook = new THREE.Mesh(hookGeo, hookMat);
  leftHook.frustumCulled = false;
  rightHook.frustumCulled = false;
  scene.add(leftHook);
  scene.add(rightHook);

  function applyScaleFromLength(len) {
    baseRadius = computeWormRadius(len);
    wormScale = baseRadius * 2.0;
    segSpacing = wormScale * 0.34;
    headMesh.scale.set(wormScale * 1.12, wormScale * 1.06, wormScale * 1.08);
    const headTopLocalY = headMaxLocalY * wormScale * 1.10;
    riderFootAnchor.position.set(0, headTopLocalY * 0.90, -wormScale * 0.18);
    // Anchor grappling hooks cleanly on the upper-shoulder armor ridge (flush with outer scales -> zero rope kink!)
    headAnchorLeftObj.position.set(-baseRadius * 0.42, headTopLocalY * 0.86, -wormScale * 0.16);
    headAnchorRightObj.position.set(baseRadius * 0.42, headTopLocalY * 0.86, -wormScale * 0.16);
    leftHook.position.copy(headAnchorLeftObj.position);
    rightHook.position.copy(headAnchorRightObj.position);
  }
  applyScaleFromLength(100);
  // Legacy headGroup stays detached from scene (worm is rendered 100% by procedural GPU wormRenderer!)

  // Hero Rider scaled proportionally to the colossal sandwyrm (3.25m base, scaling smoothly as worm thickens!)
  const riderRoot = new THREE.Group();
  const riderHeight = 3.25;
  const riderScaleRatio = riderHeight / 2.45;
  const riderModelPivot = new THREE.Group();
  riderRoot.add(riderModelPivot);

  let riderFitScale = 1.0;
  let riderFootOffsetY = 0.0;
  const riderBones = {};
  const riderBoneRestQuat = {};
  const riderBoneRestPos = {};
  let riderPuppet = null;
  const riderPuppetWorldScale = riderHeight / 1.80;

  if (riderAnimatedScene) {
    // Exact 1-to-1 ReferenceRiderPuppet (lB): identity-space 1.80m Mixamo puppet facing +Z,
    // mounted on riderModelPivot rotated 180° (facing -Z worm forward) & scaled to riderHeight!
    riderPuppet = new ReferenceRiderPuppet(riderAnimatedScene);
    riderModelPivot.rotation.set(0, Math.PI, 0);
    riderModelPivot.scale.setScalar(riderPuppetWorldScale);
    riderModelPivot.add(riderAnimatedScene);

    riderAnimatedScene.traverse((obj) => {
      if (obj.isBone) {
        const clean = obj.name.replace(/^mixamorig:?/i, '');
        riderBones[clean] = obj;
        riderBoneRestQuat[clean] = obj.quaternion.clone();
        riderBoneRestPos[clean] = obj.position.clone();
      }
    });

    riderFitScale = riderPuppet.normScale;
    riderFootOffsetY = riderPuppet.normFloorY;
    riderAnimatedScene.scale.multiplyScalar(riderPuppet.normScale);
    riderAnimatedScene.position.set(0, riderPuppet.normFloorY, 0);
    riderAnimatedScene.updateMatrixWorld(true);
  } else {
    const fallbackMesh = new THREE.Mesh(riderGeometry, riderMaterial);
    fallbackMesh.scale.setScalar(riderHeight);
    fallbackMesh.castShadow = true;
    fallbackMesh.receiveShadow = true;
    riderModelPivot.add(fallbackMesh);
  }

  // Scratch math for 100% procedural shortest-arc limb aiming (preserves exact anatomical twist on every bone!)
  const tmpRootWorldQuat = new THREE.Quaternion();
  const tmpParentWorldQuat = new THREE.Quaternion();
  const tmpInvParentQuat = new THREE.Quaternion();
  const tmpCurBoneWorldQuat = new THREE.Quaternion();
  const tmpDeltaWorldQuat = new THREE.Quaternion();
  const tmpBonePosW = new THREE.Vector3();
  const tmpChildPosW = new THREE.Vector3();
  const tmpCurDirW = new THREE.Vector3();
  const tmpTargetDirW = new THREE.Vector3();
  const tmpHandTip = new THREE.Vector3();
  const tmpFootPos = new THREE.Vector3();
  const tmpInvRootMat = new THREE.Matrix4();
  const tmpBoneEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const tmpBoneRotQ = new THREE.Quaternion();
  const FOOT_BONE_NAMES = ['LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase', 'LeftToe_End', 'RightToe_End'];

  const vFootL = new THREE.Vector3();
  const vFootR = new THREE.Vector3();
  const vArmL = new THREE.Vector3();
  const vForeL = new THREE.Vector3();
  const vArmR = new THREE.Vector3();
  const vForeR = new THREE.Vector3();

  // Exact 2-bone analytic IK scratch vectors for BOTH legs AND arms (matching reference wX + iZ + dX + cX!)
  const ikHipR = new THREE.Vector3();
  const ikKneeR = new THREE.Vector3();
  const ikFootR = new THREE.Vector3();
  const ikToFoot = new THREE.Vector3();
  const ikAxisU = new THREE.Vector3();
  const ikPoleProj = new THREE.Vector3();
  const ikKneeTarget = new THREE.Vector3();
  const ikThighDir = new THREE.Vector3();
  const ikShinDir = new THREE.Vector3();
  const ikTargetL = new THREE.Vector3();
  const ikTargetR = new THREE.Vector3();
  const ikHandL = new THREE.Vector3();
  const ikHandR = new THREE.Vector3();
  const ikElbowPoleL = new THREE.Vector3();
  const ikElbowPoleR = new THREE.Vector3();
  const ikKneePoleL = new THREE.Vector3();
  const ikKneePoleR = new THREE.Vector3();
  const ikSocketL = new THREE.Vector3();
  const ikSocketR = new THREE.Vector3();
  const ikPelvisPos = new THREE.Vector3();
  const ikSpinQuat = new THREE.Quaternion();
  const ikBankQuat = new THREE.Quaternion();
  const ikPivotVec = new THREE.Vector3();
  const ikReachDiff = new THREE.Vector3();
  const ikYAxis = new THREE.Vector3(0, 1, 0);
  const ikZAxis = new THREE.Vector3(0, 0, 1);

  // Measure exact thigh (legL1), shin (legL2), upper arm (armL1), forearm (armL2),
  // rest ankle Y, rest hip height & hip socket offsets ONCE at init!
  let legL1 = 0.56;
  let legL2 = 0.52;
  let armL1 = 0.36;
  let armL2 = 0.34;
  let restAnkleY = 0.16;
  let restHipY = 1.55;
  let restShoulderY = 2.45;
  const restSocketOffL = new THREE.Vector3(-0.14, -0.06, 0);
  const restSocketOffR = new THREE.Vector3(0.14, -0.06, 0);
  if (riderAnimatedScene && riderBones.LeftUpLeg && riderBones.LeftLeg && riderBones.LeftFoot) {
    riderRoot.updateMatrixWorld(true);
    tmpInvRootMat.copy(riderRoot.matrixWorld).invert();
    riderBones.LeftUpLeg.getWorldPosition(ikHipR).applyMatrix4(tmpInvRootMat);
    riderBones.LeftLeg.getWorldPosition(ikKneeR).applyMatrix4(tmpInvRootMat);
    riderBones.LeftFoot.getWorldPosition(ikFootR).applyMatrix4(tmpInvRootMat);
    legL1 = Math.max(0.1, ikHipR.distanceTo(ikKneeR));
    legL2 = Math.max(0.1, ikKneeR.distanceTo(ikFootR));
    restAnkleY = Math.max(0.08, ikFootR.y);
    if (riderBones.Hips) {
      riderBones.Hips.getWorldPosition(ikPelvisPos).applyMatrix4(tmpInvRootMat);
      restHipY = ikPelvisPos.y;
      restSocketOffL.subVectors(ikHipR, ikPelvisPos);
      if (riderBones.RightUpLeg) {
        riderBones.RightUpLeg.getWorldPosition(ikKneeR).applyMatrix4(tmpInvRootMat);
        restSocketOffR.subVectors(ikKneeR, ikPelvisPos);
      }
    }
    if (riderBones.LeftArm && riderBones.LeftForeArm && riderBones.LeftHand) {
      riderBones.LeftArm.getWorldPosition(ikHipR).applyMatrix4(tmpInvRootMat);
      riderBones.LeftForeArm.getWorldPosition(ikKneeR).applyMatrix4(tmpInvRootMat);
      riderBones.LeftHand.getWorldPosition(ikFootR).applyMatrix4(tmpInvRootMat);
      restShoulderY = ikHipR.y;
      armL1 = Math.max(0.1, ikHipR.distanceTo(ikKneeR));
      armL2 = Math.max(0.1, ikKneeR.distanceTo(ikFootR));
    }
  }

  function solveTwoBoneIK(upperName, lowerName, endName, L1, L2, endTargetInRoot, poleDirInRoot) {
    const upBone = riderBones[upperName];
    const loBone = riderBones[lowerName];
    const endBone = riderBones[endName];
    if (!upBone || !loBone || !endBone) return;

    riderRoot.updateMatrixWorld(true);
    tmpInvRootMat.copy(riderRoot.matrixWorld).invert();
    upBone.getWorldPosition(ikHipR).applyMatrix4(tmpInvRootMat);

    ikToFoot.subVectors(endTargetInRoot, ikHipR);
    const rawD = ikToFoot.length();
    const minD = Math.abs(L1 - L2) + 0.04;
    const maxD = L1 + L2 - 0.015;
    const d = Math.max(minD, Math.min(maxD, rawD));
    ikAxisU.copy(ikToFoot).multiplyScalar(1.0 / Math.max(1e-5, rawD));

    const cosA = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
    const a = L1 * cosA;
    const h = L1 * Math.sqrt(Math.max(0, 1 - cosA * cosA));

    const poleDot = poleDirInRoot.dot(ikAxisU);
    ikPoleProj.copy(poleDirInRoot).addScaledVector(ikAxisU, -poleDot);
    if (ikPoleProj.lengthSq() < 1e-5) ikPoleProj.set(0, 0, -1);
    else ikPoleProj.normalize();

    ikKneeTarget.copy(ikHipR).addScaledVector(ikAxisU, a).addScaledVector(ikPoleProj, h);
    ikThighDir.subVectors(ikKneeTarget, ikHipR).normalize();
    ikShinDir.subVectors(endTargetInRoot, ikKneeTarget).normalize();

    aimBoneShortestArc(upperName, lowerName, ikThighDir);
    aimBoneShortestArc(lowerName, endName, ikShinDir);
  }

  function solveLegIK(upLegName, legName, footName, toeName, footTargetInRoot, kneePoleInRoot, footDirInRoot) {
    solveTwoBoneIK(upLegName, legName, footName, legL1, legL2, footTargetInRoot, kneePoleInRoot);
    aimBoneShortestArc(footName, toeName, footDirInRoot);
  }

  function solveArmIK(armName, foreArmName, handName, handTargetInRoot, elbowPoleInRoot) {
    solveTwoBoneIK(armName, foreArmName, handName, armL1, armL2, handTargetInRoot, elbowPoleInRoot);
  }

  // Exact reference xX(x, z, R, slope): cylindrical worm-back height under a boot at (x, z)
  function wormBackDropY(x, z, curveR, slope) {
    return -(x * x) / (2.0 * Math.max(1.5, curveR)) - z * slope * 0.45;
  }

  // Exact reference wound state for Drift 360° waist-wrapping rope solver (xZ)
  const riderWound = {
    round: 0,
    belt: 0,
    handSign: 1,
    hipWorld: new THREE.Vector3(),
    upWorld: new THREE.Vector3(0, 1, 0),
    fwdWorld: new THREE.Vector3(0, 0, -1),
    rightWorld: new THREE.Vector3(1, 0, 0),
    waistWide: 0.28 * riderScaleRatio,
    waistDeep: 0.23 * riderScaleRatio,
  };

  function pinRiderBootsToArmor() {
    // Feet are already analytically placed onto wormBackDropY(x, z, R, slope) with 12-iteration pelvis reach clamping (iZ),
    // so only guard against rare floating-point drift > 4cm above armor without ever canceling deliberate step-lifts!
    if (!riderAnimatedScene) return;
    riderRoot.updateMatrixWorld(true);
    tmpInvRootMat.copy(riderRoot.matrixWorld).invert();
    let minErr = Infinity;
    for (let i = 0; i < FOOT_BONE_NAMES.length; i++) {
      const b = riderBones[FOOT_BONE_NAMES[i]];
      if (!b) continue;
      b.getWorldPosition(tmpFootPos).applyMatrix4(tmpInvRootMat);
      const surf = wormBackDropY(tmpFootPos.x, tmpFootPos.z, baseRadius * 0.96, 0);
      const err = tmpFootPos.y - surf;
      if (err < minErr) minErr = err;
    }
    if (Number.isFinite(minErr) && (minErr > 0.05 || minErr < -0.04)) {
      riderModelPivot.position.y -= (minErr - 0.01);
      riderRoot.updateMatrixWorld(true);
    }
  }

  function applyBoneLocalDelta(boneName, rx, ry, rz) {
    const b = riderBones[boneName];
    const rest = riderBoneRestQuat[boneName];
    if (!b || !rest) return;
    tmpBoneEuler.set(rx, ry, rz, 'YXZ');
    tmpBoneRotQ.setFromEuler(tmpBoneEuler);
    b.quaternion.copy(rest).multiply(tmpBoneRotQ);
    b.updateMatrixWorld(true);
  }

  function aimBoneShortestArc(boneName, childName, targetDirInRoot) {
    const bone = riderBones[boneName];
    const child = riderBones[childName];
    if (!bone || !child || !bone.parent) return;

    if (riderBoneRestQuat[boneName]) {
      bone.quaternion.copy(riderBoneRestQuat[boneName]);
    }
    bone.updateMatrixWorld(true);

    bone.getWorldPosition(tmpBonePosW);
    child.getWorldPosition(tmpChildPosW);
    tmpCurDirW.subVectors(tmpChildPosW, tmpBonePosW);
    if (tmpCurDirW.lengthSq() < 1e-8) return;
    tmpCurDirW.normalize();

    riderRoot.getWorldQuaternion(tmpRootWorldQuat);
    tmpTargetDirW.copy(targetDirInRoot).applyQuaternion(tmpRootWorldQuat).normalize();

    tmpDeltaWorldQuat.setFromUnitVectors(tmpCurDirW, tmpTargetDirW);
    bone.getWorldQuaternion(tmpCurBoneWorldQuat);
    tmpCurBoneWorldQuat.premultiply(tmpDeltaWorldQuat);

    bone.parent.getWorldQuaternion(tmpParentWorldQuat);
    tmpInvParentQuat.copy(tmpParentWorldQuat).invert();
    bone.quaternion.copy(tmpInvParentQuat).multiply(tmpCurBoneWorldQuat);
    bone.updateMatrixWorld(true);
  }

  /**
   * Full reference-grade procedural rider solver (wX + dX + cX + iZ):
   * - Unified Y-spin via riderModelPivot.rotation.y = PI + spinRad AND identical quaternion on all IK targets -> ZERO leg twist!
   * - Clean fast 0.42s full 360° pirouette on Drift entry (NEVER gets stuck halfway at 180° facing backwards!)
   * - Upright athletic surfer posture (NO frog-squat!), hands measured relative to actual skeleton hip/shoulder heights
   * - Feet conform to curved worm back (xX) + 12-iteration pelvis reach clamp (iZ) -> ZERO floating boots!
   */
  function poseCustomRiderSkeleton(time, bank, surgeF, driftF, flankAmt, tuckAmt, giveAmt, isAir, speed, tugAmt = 0, spineSlope = 0) {
    if (!riderAnimatedScene) return;

    const sstep = (e0, e1, v) => {
      const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    const S = riderScaleRatio;
    const torsoSpan = Math.max(0.45, restShoulderY - restHipY);
    const rush = Math.min(1.0, speed / 46.0);
    const g = Math.max(0, Math.min(1, riderAnim.at));
    const dir = riderAnim.dir >= 0 ? 1 : -1;
    const notDrift = 1.0 - sstep(0.0, 0.45, g);
    const tuck = Math.max(0, Math.min(1, tuckAmt)) * notDrift;

    // Reference hL breathing + high-speed rumble + worm wave sway
    const breathPhase = (time / 3.6) * Math.PI * 2.0;
    const breathWave = Math.sin(breathPhase) + 0.18 * Math.sin(breathPhase * 2.0 + 0.6);
    const rumble = rush * notDrift * (Math.sin(time * 9.7) * 0.6 + Math.sin(time * 15.1 + 1.0) * 0.4);
    const swayX = (Math.sin(time * 1.7) * 0.025 + Math.sin(time * 3.9) * 0.010) * notDrift * (1.0 - surgeF) * S;
    const swayY = (giveAmt * 0.28 + Math.sin(time * 5.3) * 0.014) * (0.25 + 0.75 * notDrift) * (1.0 - 0.6 * surgeF) * S;

    // Effective lateral rein tug
    const w = Math.max(-1.15, Math.min(1.15, (tugAmt * 0.85 + bank * 0.45) * notDrift * (1.0 - 0.45 * surgeF) * (1.0 - 0.6 * tuck)));
    const pullR = Math.max(0, w);
    const pullL = Math.max(0, -w);
    const absW = pullR + pullL;

    // 1) Wide athletic surfer stance feet + dynamic stepping on Surge & Drift!
    const surgeStepL = surgeF > 0.01 ? Math.sin(Math.PI * sstep(0.0, 0.55, surgeF)) * 0.14 * S : 0;
    const surgeStepR = surgeF > 0.01 ? Math.sin(Math.PI * sstep(0.40, 0.95, surgeF)) * 0.14 * S : 0;
    const driftStep = g > 0.02 ? Math.sin(Math.PI * sstep(0.05, 0.75, g)) * 0.16 * S : 0;

    let footLX = (-0.34 - absW * 0.04 - surgeF * 0.04) * S;
    let footLZ = (-0.20 + surgeF * 0.08) * S;
    let footLY = restAnkleY + surgeStepL + (dir > 0 ? driftStep : 0);

    let footRX = (0.34 + absW * 0.04 + surgeF * 0.04) * S;
    let footRZ = (0.18 - surgeF * 0.06) * S;
    let footRY = restAnkleY + surgeStepR + (dir < 0 ? driftStep : 0);

    // 2) Pelvis & upright-athletic spine angles (NEVER frog-squat!)
    let hipX = -0.18 * w * S + swayX;
    let hipY = (-0.11 - 0.06 * absW - 0.24 * tuck + rumble * 0.02) * S + swayY;
    let hipZ = (0.04 + 0.18 * surgeF + 0.08 * tuck) * S;

    let hipPitch = 0.09 - 0.22 * surgeF + 0.22 * tuck + rumble * 0.025;
    let hipYaw = -0.22 * w;
    let hipRoll = 0.15 * w;

    let spinePitch = 0.02 - 0.08 * surgeF + 0.08 * tuck - breathWave * 0.018;
    let spineYaw = -0.12 * w;
    let spineRoll = 0.06 * w;

    // 3) 3D Hand targets measured relative to actual skeleton hip/shoulder heights!
    const baseHandY = restHipY + torsoSpan * 0.34;
    let handLX = (-0.32 - pullL * 0.14 + pullR * 0.10 + surgeF * 0.05) * S;
    let handLY = baseHandY + (-pullL * 0.12 - tuck * 0.24 + surgeF * 0.18 + Math.sin(time * 7.1) * 0.014) * S;
    let handLZ = (-0.56 + pullL * 0.36 - pullR * 0.14 + surgeF * 0.36 - tuck * 0.12) * S;

    let handRX = (0.32 + pullR * 0.14 - pullL * 0.10 - surgeF * 0.05) * S;
    let handRY = baseHandY + (-pullR * 0.12 - tuck * 0.24 + surgeF * 0.18 - Math.sin(time * 7.1) * 0.014) * S;
    let handRZ = (-0.56 + pullR * 0.36 - pullL * 0.14 + surgeF * 0.36 - tuck * 0.12) * S;

    ikElbowPoleL.set(-0.65 - pullL * 0.20, -0.35 - pullL * 0.25, 0.55 + pullL * 0.25);
    ikElbowPoleR.set(0.65 + pullR * 0.20, -0.35 - pullR * 0.25, 0.55 + pullR * 0.25);

    // 4) Clean fast 360° Drift pirouette (driven by riderAnim.spinProgress 0->1, NEVER stuck at 180°!)
    //    + athletic 28° carve lean around the supporting outer boot!
    const spinT = sstep(0.0, 1.0, riderAnim.spinProgress);
    const spinRad = spinT * Math.PI * 2.0 * dir;
    const beltWrap = sstep(0.05, 0.35, riderAnim.spinProgress) * sstep(0.08, 0.45, g);
    const carveHold = sstep(0.25, 0.90, g);
    const pivotLeanRad = dir * ((28.0 * Math.PI / 180.0) + 0.08 * (1.0 - Math.exp(-riderAnim.held / 2.2))) * carveHold;

    if (g > 0.005 || riderAnim.spinProgress > 0.005) {
      hipY -= (0.08 * Math.sin(Math.PI * spinT) + 0.07 * carveHold) * S;

      // Wrapping hand sweeps smoothly across hip/waist while bracing hand holds active rein forward-high!
      const wrapLocalX = dir * (-0.12 - 0.10 * spinT) * S;
      const wrapLocalY = restHipY + hipY + torsoSpan * 0.14;
      const wrapLocalZ = (-0.28) * S;

      const braceLocalX = -dir * 0.38 * S;
      const braceLocalY = restHipY + torsoSpan * 0.48;
      const braceLocalZ = (-0.52) * S;

      if (dir > 0) {
        handRX = handRX + (wrapLocalX - handRX) * beltWrap;
        handRY = handRY + (wrapLocalY - handRY) * beltWrap;
        handRZ = handRZ + (wrapLocalZ - handRZ) * beltWrap;
        handLX = handLX + (braceLocalX - handLX) * beltWrap;
        handLY = handLY + (braceLocalY - handLY) * beltWrap;
        handLZ = handLZ + (braceLocalZ - handLZ) * beltWrap;
      } else {
        handLX = handLX + (wrapLocalX - handLX) * beltWrap;
        handLY = handLY + (wrapLocalY - handLY) * beltWrap;
        handLZ = handLZ + (wrapLocalZ - handLZ) * beltWrap;
        handRX = handRX + (braceLocalX - handRX) * beltWrap;
        handRY = handRY + (braceLocalY - handRY) * beltWrap;
        handRZ = handRZ + (braceLocalZ - handRZ) * beltWrap;
      }

      // Unified Y-axis spin quaternion applied to ALL targets identically to riderModelPivot.rotation.y!
      if (Math.abs(spinRad) > 1e-4) {
        ikSpinQuat.setFromAxisAngle(ikYAxis, spinRad);
        ikPivotVec.set(hipX, 0, hipZ).applyQuaternion(ikSpinQuat);
        hipX = ikPivotVec.x; hipZ = ikPivotVec.z;
        ikPivotVec.set(handLX, 0, handLZ).applyQuaternion(ikSpinQuat);
        handLX = ikPivotVec.x; handLZ = ikPivotVec.z;
        ikPivotVec.set(handRX, 0, handRZ).applyQuaternion(ikSpinQuat);
        handRX = ikPivotVec.x; handRZ = ikPivotVec.z;
        ikPivotVec.set(footLX, 0, footLZ).applyQuaternion(ikSpinQuat);
        footLX = ikPivotVec.x; footLZ = ikPivotVec.z;
        ikPivotVec.set(footRX, 0, footRZ).applyQuaternion(ikSpinQuat);
        footRX = ikPivotVec.x; footRZ = ikPivotVec.z;
        ikElbowPoleL.applyQuaternion(ikSpinQuat);
        ikElbowPoleR.applyQuaternion(ikSpinQuat);
      }

      // Athletic carve lean around the supporting outer boot (cX)
      if (Math.abs(pivotLeanRad) > 1e-4) {
        const pivX = dir > 0 ? footRX : footLX;
        const pivY = restAnkleY;
        const cb = Math.cos(-pivotLeanRad);
        const sb = Math.sin(-pivotLeanRad);
        const rotXY = (x, y) => [
          pivX + (x - pivX) * cb - (y - pivY) * sb,
          pivY + (x - pivX) * sb + (y - pivY) * cb,
        ];
        let fullHipY = restHipY + hipY;
        [hipX, fullHipY] = rotXY(hipX, fullHipY);
        hipY = fullHipY - restHipY;
        [handLX, handLY] = rotXY(handLX, handLY);
        [handRX, handRY] = rotXY(handRX, handRY);
        const eLx = ikElbowPoleL.x, eLy = ikElbowPoleL.y;
        ikElbowPoleL.x = eLx * cb - eLy * sb;
        ikElbowPoleL.y = eLx * sb + eLy * cb;
        const eRx = ikElbowPoleR.x, eRy = ikElbowPoleR.y;
        ikElbowPoleR.x = eRx * cb - eRy * sb;
        ikElbowPoleR.y = eRx * sb + eRy * cb;
      }
    }

    // Clamp hipDrop safely so rider NEVER collapses into a frog squat
    hipY = Math.max(-0.34 * S, Math.min(0.10 * S, hipY));

    // 5) Conform BOTH boots to cylindrical worm-back curvature & dune slope (xX)!
    const curveR = baseRadius * 0.96;
    footLY += wormBackDropY(footLX, footLZ, curveR, spineSlope);
    footRY += wormBackDropY(footRX, footRZ, curveR, spineSlope);
    ikTargetL.set(footLX, footLY, footLZ);
    ikTargetR.set(footRX, footRY, footRZ);

    // 6) 12-iteration pelvis reach clamp (iZ) so boots NEVER detach from armor!
    const maxLegReach = (legL1 + legL2) * 0.97;
    ikSpinQuat.setFromAxisAngle(ikYAxis, spinRad);
    ikBankQuat.setFromAxisAngle(ikZAxis, -pivotLeanRad);
    ikSpinQuat.premultiply(ikBankQuat);
    ikSocketL.copy(restSocketOffL).applyQuaternion(ikSpinQuat);
    ikSocketR.copy(restSocketOffR).applyQuaternion(ikSpinQuat);
    ikPelvisPos.set(hipX, restHipY + hipY, hipZ);

    for (let iter = 0; iter < 12; iter++) {
      let maxPull = 0;
      for (let side = 0; side < 2; side++) {
        const footT = side === 0 ? ikTargetL : ikTargetR;
        const sock = side === 0 ? ikSocketL : ikSocketR;
        ikReachDiff.subVectors(footT, ikPelvisPos).sub(sock);
        const over = ikReachDiff.length() - maxLegReach;
        if (over > 0) {
          ikPelvisPos.addScaledVector(ikReachDiff.normalize(), over);
          if (over > maxPull) maxPull = over;
        }
      }
      if (maxPull < 1e-4) break;
    }
    hipX = ikPelvisPos.x;
    hipY = Math.max(-0.38 * S, ikPelvisPos.y - restHipY);
    hipZ = ikPelvisPos.z;

    // Apply unified pivot spin (ZERO leg twist!) + pelvis placement
    if (riderBones.Hips && riderBoneRestPos.Hips) {
      riderBones.Hips.position.copy(riderBoneRestPos.Hips);
    }
    riderModelPivot.rotation.set(0, Math.PI + spinRad, 0);
    riderModelPivot.position.set(hipX, hipY, hipZ);
    riderAnimatedScene.position.set(0, riderFootOffsetY, 0);
    riderRoot.updateMatrixWorld(true);

    applyBoneLocalDelta('Hips', hipPitch, hipYaw, hipRoll + pivotLeanRad);

    // 7) Upright-athletic Spine chain + gyro-stabilized Neck/Head
    applyBoneLocalDelta('Spine', spinePitch, spineYaw, spineRoll);
    applyBoneLocalDelta('Spine1', spinePitch * 0.90 - breathWave * 0.015, spineYaw * 1.1, spineRoll * 1.05);
    applyBoneLocalDelta('Spine2', spinePitch * 0.80 - breathWave * 0.018, spineYaw * 1.1, spineRoll * 1.0);

    const headCounterPitch = -(hipPitch * 0.65 + spinePitch * 2.2) + breathWave * 0.018;
    const headLookYaw = -w * 0.30 + (carveHold > 0.01 ? -dir * 0.28 * carveHold : 0);
    const headCounterRoll = -(hipRoll + pivotLeanRad) * 0.65;
    applyBoneLocalDelta('Neck', headCounterPitch * 0.45, headLookYaw * 0.45, headCounterRoll * 0.45);
    applyBoneLocalDelta('Head', headCounterPitch * 0.55, headLookYaw * 0.55, headCounterRoll * 0.55);

    // 8) Solve BOTH Legs with 2-bone analytic IK + forward knee poles rotated identically by spinRad!
    ikSpinQuat.setFromAxisAngle(ikYAxis, spinRad);
    ikKneePoleL.set(-0.22, 0.06, -0.97).normalize().applyQuaternion(ikSpinQuat);
    ikKneePoleR.set(0.22, 0.06, -0.97).normalize().applyQuaternion(ikSpinQuat);
    vFootL.set(-0.14, -0.62 - spineSlope * 0.20, -0.77).normalize().applyQuaternion(ikSpinQuat);
    vFootR.set(0.18, -0.62 - spineSlope * 0.20, -0.76).normalize().applyQuaternion(ikSpinQuat);

    solveLegIK('LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', ikTargetL, ikKneePoleL, vFootL);
    solveLegIK('RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase', ikTargetR, ikKneePoleR, vFootR);

    // 9) Solve BOTH Arms with 2-bone analytic IK targeting exact 3D chest/waist rein positions!
    applyBoneLocalDelta('LeftShoulder', 0, 0, 0.028 * breathWave);
    applyBoneLocalDelta('RightShoulder', 0, 0, -0.028 * breathWave);

    ikHandL.set(handLX, handLY, handLZ);
    ikHandR.set(handRX, handRY, handRZ);
    solveArmIK('LeftArm', 'LeftForeArm', 'LeftHand', ikHandL, ikElbowPoleL.normalize());
    solveArmIK('RightArm', 'RightForeArm', 'RightHand', ikHandR, ikElbowPoleR.normalize());

    if (riderBones.LeftHand && riderBoneRestQuat.LeftHand) {
      riderBones.LeftHand.quaternion.copy(riderBoneRestQuat.LeftHand);
      riderBones.LeftHand.updateMatrixWorld(true);
    }
    if (riderBones.RightHand && riderBoneRestQuat.RightHand) {
      riderBones.RightHand.quaternion.copy(riderBoneRestQuat.RightHand);
      riderBones.RightHand.updateMatrixWorld(true);
    }

    // 10) Export exact world-space waist frame for the 44-segment waist-wrapping rope solver (xZ)!
    riderWound.round = Math.abs(spinRad);
    riderWound.belt = beltWrap;
    riderWound.handSign = dir;
    riderRoot.updateMatrixWorld(true);
    if (riderBones.Hips) {
      riderBones.Hips.getWorldPosition(riderWound.hipWorld);
    } else {
      riderRoot.getWorldPosition(riderWound.hipWorld);
      riderWound.hipWorld.y += restHipY;
    }
    riderRoot.getWorldQuaternion(tmpRootWorldQuat);
    riderWound.upWorld.set(0, 1, 0).applyQuaternion(tmpRootWorldQuat).normalize();
    riderWound.fwdWorld.set(0, 0, -1).applyQuaternion(tmpRootWorldQuat).normalize();
    riderWound.rightWorld.set(1, 0, 0).applyQuaternion(tmpRootWorldQuat).normalize();
  }

  // Exact 1-to-1 reference xF 120 Hz spring-damper rider state machine
  const riderSpring = createRiderSpringState();
  const riderLinePins = [new THREE.Vector3(), new THREE.Vector3()];
  const tmpInvMountMat = new THREE.Matrix4();
  const tmpPinLeftW = new THREE.Vector3();
  const tmpPinRightW = new THREE.Vector3();

  // Scratch vectors for exact cylindrical flank-surface basis (T$)
  const tmpRiderN = new THREE.Vector3();
  const tmpRiderRight = new THREE.Vector3();
  const tmpRiderUp = new THREE.Vector3();
  const tmpRiderFwd = new THREE.Vector3();
  const tmpRiderBasis = new THREE.Matrix4();
  const tmpRiderExtraEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const tmpRiderExtraQuat = new THREE.Quaternion();

  // Fallback hand-ring anchors if skeleton hands are unavailable
  const leftHandAnchor = new THREE.Object3D();
  leftHandAnchor.position.set(-0.18 * riderHeight, 0.56 * riderHeight, -0.34 * riderHeight);
  riderRoot.add(leftHandAnchor);

  const rightHandAnchor = new THREE.Object3D();
  rightHandAnchor.position.set(0.18 * riderHeight, 0.56 * riderHeight, -0.34 * riderHeight);
  riderRoot.add(rightHandAnchor);

  scene.add(riderRoot);

  // World-space physical 44-node 6-sided matte dark cables (exact tapered-head clearance + 360° waist wrap!)
  const leftRope = createPhysicalWrappedRope(0.030, 44, 6);
  const rightRope = createPhysicalWrappedRope(0.030, 44, 6);
  scene.add(leftRope.mesh);
  scene.add(rightRope.mesh);

  // Visible desert maker-hook shafts gripped in both hands (matching ARRAKEEN's distinct hook handles + cable tips!)
  const handHookGeo = new THREE.CylinderGeometry(0.028, 0.020, 0.72, 6);
  handHookGeo.translate(0, 0.28, 0);
  const handHookMat = new THREE.MeshStandardMaterial({ color: 0x3b2c1d, roughness: 0.68, metalness: 0.48 });
  const leftHandHook = new THREE.Mesh(handHookGeo, handHookMat);
  const rightHandHook = new THREE.Mesh(handHookGeo, handHookMat);
  leftHandHook.frustumCulled = false;
  rightHandHook.frustumCulled = false;
  scene.add(leftHandHook);
  scene.add(rightHandHook);

  // Scratch vectors for exact ARRAKEEN T$ (world-up spine frame, ZERO double segRoll!) and E$ (forward flank pins!)
  const riderSpinePos = new THREE.Vector3();
  const riderSpineFwd = new THREE.Vector3();
  const riderSpineR = new THREE.Vector3();
  const riderSpineU = new THREE.Vector3();
  const riderFlankN = new THREE.Vector3();
  const riderBasisX = new THREE.Vector3();
  const riderBasisZ = new THREE.Vector3();
  const riderBasisMat = new THREE.Matrix4();
  const pinSpinePos = new THREE.Vector3();
  const pinSpineFwd = new THREE.Vector3();
  const pinSpineR = new THREE.Vector3();
  const pinSpineU = new THREE.Vector3();
  const tmpHookTip = new THREE.Vector3();
  const segRiderScale = new THREE.Vector3(1, 1, 1);

  const ropeArmorClear = {
    spinePts: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
    baseRadius: 3.4,
    sPin: 3.0,
    sRide: 7.8,
  };
  const tmpRiderTargetQuat = new THREE.Quaternion();
  const tmpHandTailDir = new THREE.Vector3();
  const tmpFingerA = new THREE.Vector3();
  const tmpFingerB = new THREE.Vector3();
  let hasRiderQuatInit = false;
  let lastCameraPos = null;

  const wake = createSandWake(86);
  scene.add(wake.mesh);

  const dustPlume = createDustPlume(dustTexture, 260);
  if (!sandParticles) scene.add(dustPlume.points);

  const sandSpray = createSandSprayChunks(1000);
  if (!sandParticles) scene.add(sandSpray.mesh);

  // 7-point spine-averaged terrain rideHeight (eliminates stiff Roblox snapping & dune stabbing!)
  function sampleRideHeight(x, z, heading) {
    const r = baseRadius * 1.25;
    const dx = Math.sin(heading) * r;
    const dz = -Math.cos(heading) * r;
    let h = getTerrainHeight(x, z) * 0.24;
    h += (getTerrainHeight(x + dx, z + dz) + getTerrainHeight(x - dx, z - dz)) * 0.19;
    h += (getTerrainHeight(x + dx * 2, z + dz * 2) + getTerrainHeight(x - dx * 2, z - dz * 2)) * 0.12;
    h += (getTerrainHeight(x + dx * 3, z + dz * 3) + getTerrainHeight(x - dx * 3, z - dz * 3)) * 0.07;
    return h;
  }

  // Worm motion, critically-damped 2nd-order spring vertical physics, exact 1m 3D spine,
  // trajectory-checked dune-crest jumps, deep dive & drift (1-to-1 Ep physics model!)
  const startLength = 100;
  const initialSegCount = computeSegmentCount(startLength);
  const startGroundY = sampleRideHeight(0, 0, 0.16);
  const state = {
    x: 0,
    z: 0,
    y: startGroundY + wormScale * 0.35,
    surfaceY: startGroundY,
    vy: 0,
    lift: 0,
    liftTime: 0,
    isAirborne: false,
    sink: 0,
    belowSand: false,
    diveDepth: 0,
    sandCling: 0,
    diveEnergy: 1.0,
    diveLocked: false,
    diveLatch: false,
    diveTimer: 0,
    diveActive: false,
    driftFactor: 0,
    driftEnergy: 1.0,
    driftLocked: false,
    driftActive: false,
    driftSlide: false,
    driftDir: 1,
    driftWDir: 1,
    driftBuild: 0,
    driftPower: 0,
    lean: 0,
    heightRel: 0,
    riderSpring: null,
    surgeCharge: 1.0,
    surgeLocked: false,
    heading: 0.16,
    turnRate: 0,
    bank: 0,
    speed: 24,
    surgeFactor: 0,
    position: new THREE.Vector3(0, startGroundY + wormScale * 0.35, 0),
    radius: baseRadius,
    length: startLength,
    displayLength: startLength,
    growQueue: 0,
    segmentCount: initialSegCount,
    alive: true,
    isSurgingActive: false,
  };
  bodyInstanced.count = Math.min(HERO_MAX_SEGS, initialSegCount);
  tailLodInstanced.count = Math.max(0, initialSegCount - HERO_MAX_SEGS);

  // Exact 1.000m-spaced O(1) Ring-Buffer 3D Spine with 4-point Catmull-Rom cubic interpolation (1-to-1 Ep.along()!):
  // 2048m capacity guarantees silky-smooth, unbroken tails even for 1500m+ mega-leviathans (ZERO tail pinching/folding!)
  const TRAIL_CAP = 2048;
  const TRAIL_MASK = TRAIL_CAP - 1;
  const trX = new Float32Array(TRAIL_CAP);
  const trY = new Float32Array(TRAIL_CAP);
  const trZ = new Float32Array(TRAIL_CAP);
  let trHead = 0;   // index of newest 1m spine point
  let trCount = 0;  // number of valid points (<= TRAIL_CAP)
  let trAcc = 0;    // distance traveled since last 1.000m push, in [0..1)
  let trTotalDist = 0; // monotonic world distance traveled along spine (for gap-free carve stamping)
  let lastCarveDist = -1;
  const stampP0 = new THREE.Vector3();
  const stampP1 = new THREE.Vector3();

  function pushExactTrailPoint(x, y, z) {
    const nextIdx = trCount === 0 ? 0 : (trHead + 1) & TRAIL_MASK;
    trX[nextIdx] = x;
    trY[nextIdx] = y;
    trZ[nextIdx] = z;
    trHead = nextIdx;
    if (trCount < TRAIL_CAP) trCount++;
  }

  function seedTrail(startX, startZ, startHeading, forLen = startLength) {
    const neededMeters = Math.max(320, Math.ceil(forLen * 1.15 + 120));
    const seedSteps = Math.min(TRAIL_CAP - 4, neededMeters);
    const xs = new Float32Array(seedSteps);
    const ys = new Float32Array(seedSteps);
    const zs = new Float32Array(seedSteps);
    let sx = startX;
    let sz = startZ;
    let sh = startHeading;
    for (let i = 0; i < seedSteps; i++) {
      xs[i] = sx;
      ys[i] = i === 0 ? state.surfaceY : sampleRideHeight(sx, sz, sh);
      zs[i] = sz;
      // Smooth heading ramp starting from 0 at i=0 so crossing the spawn-seed seam NEVER jolts the rider!
      const curveEnv = i < 16 ? i / 16 : 1.0;
      sh += Math.sin(i * 0.048) * 0.045 * curveEnv;
      sx -= Math.sin(sh) * 1.0;
      sz += Math.cos(sh) * 1.0;
    }
    trHead = 0;
    trCount = 0;
    trAcc = 0;
    trTotalDist = 0;
    lastCarveDist = -1;
    for (let i = seedSteps - 1; i >= 0; i--) {
      pushExactTrailPoint(xs[i], ys[i], zs[i]);
    }
  }
  seedTrail(state.x, state.z, state.heading, startLength);

  function sampleTrail(dist, outVec) {
    if (trCount === 0 || dist <= 0) return outVec.set(state.x, state.surfaceY, state.z);
    if (dist <= trAcc && trAcc > 1e-6) {
      const f = dist / trAcc;
      return outVec.set(
        state.x + (trX[trHead] - state.x) * f,
        state.surfaceY + (trY[trHead] - state.surfaceY) * f,
        state.z + (trZ[trHead] - state.z) * f
      );
    }
    const maxS = Math.max(0, trCount - 4);
    const s = Math.min(dist - trAcc, maxS);
    const c = Math.floor(s);
    const l = s - c;
    const i1 = (trHead - c) & TRAIL_MASK;
    const i2 = (trHead - c - 1) & TRAIL_MASK;
    const i3 = (trHead - c - 2) & TRAIL_MASK;
    // Exact unit-spaced C1-continuous Catmull-Rom (extrapolate p0 to exact 1.0m ahead of trHead when c === 0 -> ZERO 30-50Hz snout pulse!)
    let p0x, p0y, p0z;
    if (c > 0) {
      const i0 = (trHead - (c - 1)) & TRAIL_MASK;
      p0x = trX[i0]; p0y = trY[i0]; p0z = trZ[i0];
    } else if (trAcc > 0.02) {
      const invA = 1.0 / trAcc;
      p0x = trX[i1] + (state.x - trX[i1]) * invA;
      p0y = trY[i1] + (state.surfaceY - trY[i1]) * invA;
      p0z = trZ[i1] + (state.z - trZ[i1]) * invA;
    } else {
      p0x = 2.0 * trX[i1] - trX[i2];
      p0y = 2.0 * trY[i1] - trY[i2];
      p0z = 2.0 * trZ[i1] - trZ[i2];
    }
    const l2 = l * l;
    const l3 = l2 * l;
    const w0 = -0.5 * l + l2 - 0.5 * l3;
    const w1 = 1.0 - 2.5 * l2 + 1.5 * l3;
    const w2 = 0.5 * l + 2.0 * l2 - 1.5 * l3;
    const w3 = -0.5 * l2 + 0.5 * l3;
    return outVec.set(
      p0x * w0 + trX[i1] * w1 + trX[i2] * w2 + trX[i3] * w3,
      p0y * w0 + trY[i1] * w1 + trY[i2] * w2 + trY[i3] * w3,
      p0z * w0 + trZ[i1] * w1 + trZ[i2] * w2 + trZ[i3] * w3
    );
  }

  const tmpPos = new THREE.Vector3();
  const tmpPrev = new THREE.Vector3();
  const tmpNext = new THREE.Vector3();
  const tmpNormal = new THREE.Vector3();
  const tmpForward = new THREE.Vector3();
  const tmpNegForward = new THREE.Vector3();
  const tmpSide = new THREE.Vector3();
  const tmpUp = new THREE.Vector3();
  const tmpMat = new THREE.Matrix4();
  const tmpScale = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpLookMat = new THREE.Matrix4();
  const rollQuat = new THREE.Quaternion();
  const seg2Pos = new THREE.Vector3();
  const seg2Quat = new THREE.Quaternion();
  const seg2Scale = new THREE.Vector3(1, 1, 1);
  const tmpSamplePt = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const upVec = new THREE.Vector3(0, 1, 0);

  const tmpHandW = new THREE.Vector3();
  const tmpAnchorW = new THREE.Vector3();

  // Shared tail taper curve: sleek pointed tail gliding smoothly along the sand (ZERO vertical 90-deg pipe dive!)
  function computeProfileByT(t) {
    const tailStart = 0.58;
    if (t > tailStart) {
      const tt = (t - tailStart) / (1 - tailStart);
      const scale = 1.0 - tt * tt * 0.84;
      const sinkExtra = tt * tt * baseRadius * 0.25;
      return { scale, sinkExtra };
    }
    return { scale: 1.0, sinkExtra: 0 };
  }

  const activeSkinVisual = {
    skinTone: [1.0, 1.0, 1.0],
    seamTint: [1.0, 0.36, 0.06],
  };
  const touchPts = Array.from({ length: 6 }, () => ({ x: 0, y: -1e4, z: 0, r: 0.6 }));
  const tmpFootL = new THREE.Vector3();
  const tmpFootR = new THREE.Vector3();

  function sampleWormSpine(s, out) {
    sampleTrail(s, out);
    out.y += baseRadius * 0.24;
    return out;
  }

  function updateVisuals(time, steer, dt = 0) {
    // Legacy chopped GLB worm meshes stay permanently hidden — rendered by continuous GPU procedural wormRenderer!
    headGroup.visible = false;
    bodyInstanced.visible = false;
    tailLodInstanced.visible = false;
    coreTube.mesh.visible = false;

    if (!state.alive) {
      riderRoot.visible = false;
      leftRope.mesh.visible = false;
      rightRope.mesh.visible = false;
      leftHandHook.visible = false;
      rightHandHook.visible = false;
      wake.mesh.visible = false;
      for (let i = 0; i < touchPts.length; i++) touchPts[i].y = -1e4;
      return;
    }
    riderRoot.visible = true;
    leftRope.mesh.visible = true;
    rightRope.mesh.visible = true;
    wake.mesh.visible = false;

    const headGround = getTerrainHeight(state.x, state.z);
    const vx = Math.sin(state.heading);
    const vz = -Math.cos(state.heading);
    const aheadProbe = 3.8;
    const aheadGround = getTerrainHeight(state.x + vx * aheadProbe, state.z + vz * aheadProbe);
    const terrainSlope = (aheadGround - headGround) / aheadProbe;
    state.y = state.surfaceY + baseRadius * 0.24;
    state.position.set(state.x, state.y, state.z);

    // Orient logical headGroup strictly along 3D instantaneous velocity vector (used by camera & debug!)
    let pitchSlope = 0;
    if (state.isAirborne) {
      pitchSlope = Math.max(-0.85, Math.min(0.85, state.vy / Math.max(20, state.speed)));
    } else if (state.diveActive) {
      pitchSlope = Math.min(terrainSlope * 0.65, -0.72);
    } else if (state.lift > 0.15) {
      const climbPitch = Math.max(-0.68, Math.min(0.68, state.vy / Math.max(20, state.speed)));
      const liftBlend = Math.min(1, state.lift / (baseRadius * 0.65));
      pitchSlope = terrainSlope * 0.72 * (1 - liftBlend) + climbPitch * liftBlend;
    } else {
      pitchSlope = terrainSlope * 0.72 + state.surgeFactor * 0.08;
    }
    tmpForward.set(vx, pitchSlope, vz).normalize();

    getTerrainNormal(state.x, state.z, tmpNormal);
    tmpUp.copy(tmpNormal).lerp(upVec, state.isAirborne ? 0.85 : 0.55).normalize();
    tmpSide.crossVectors(tmpForward, tmpUp).normalize();
    tmpUp.crossVectors(tmpSide, tmpForward).normalize();

    tmpNegForward.copy(tmpForward).negate();
    tmpLookMat.makeBasis(tmpSide, tmpUp, tmpNegForward);
    headGroup.quaternion.setFromRotationMatrix(tmpLookMat);
    rollQuat.setFromAxisAngle(zAxis, state.bank * (0.22 + state.driftFactor * 0.24));
    headGroup.quaternion.multiply(rollQuat);
    headGroup.position.copy(state.position);
    headGroup.updateMatrixWorld(true);

    // ALWAYS update exact rider saddle world position (s = 2.31 * R) even while diving underground
    // so the camera anchor NEVER freezes or teleports on Dive entry or Breach exit!
    const sRide = wormRiderS(baseRadius);
    sampleWormSpine(sRide, riderSpinePos);
    sampleWormSpine(Math.max(0, sRide - 0.65), tmpPrev);
    sampleWormSpine(sRide + 0.65, tmpNext);
    riderSpineFwd.subVectors(tmpPrev, tmpNext);
    if (riderSpineFwd.lengthSq() < 1e-6) riderSpineFwd.copy(tmpForward);
    else riderSpineFwd.normalize();

    const flankAmt = getFlankFactor(riderSpring);
    const flankRad = flankAmt * RIDER_CFG.flank * Math.PI / 180.0;
    const cosPhi = Math.cos(flankRad);
    const sinPhi = Math.sin(flankRad);

    riderSpineR.crossVectors(riderSpineFwd, upVec);
    if (riderSpineR.lengthSq() < 1e-5) riderSpineR.set(1, 0, 0);
    else riderSpineR.normalize();
    riderSpineU.crossVectors(riderSpineR, riderSpineFwd).normalize();

    const surfR = wormSurfaceR(baseRadius, sRide) - 0.02;
    riderFlankN
      .copy(riderSpineU)
      .multiplyScalar(cosPhi)
      .addScaledVector(riderSpineR, sinPhi)
      .normalize();
    riderRoot.position
      .copy(riderSpinePos)
      .addScaledVector(riderFlankN, surfR);

    if (!state.riderWorldPos) state.riderWorldPos = new THREE.Vector3();
    state.riderWorldPos.copy(riderRoot.position);

    // Keep rider & ropes physically visible until the saddle ACTUALLY submerges below the desert dune surface!
    const riderGroundY = getTerrainHeight(riderRoot.position.x, riderRoot.position.z);
    const riderSubmerge = riderGroundY - riderRoot.position.y;
    const riderVisible = riderSubmerge < 1.85;
    riderRoot.visible = riderVisible;
    leftRope.mesh.visible = riderVisible;
    rightRope.mesh.visible = riderVisible;
    leftHook.visible = false;
    rightHook.visible = false;
    leftHandHook.visible = false;
    rightHandHook.visible = false;

    if (!riderVisible) {
      hasRiderQuatInit = false;
      for (let i = 0; i < touchPts.length; i++) touchPts[i].y = -1e4;
      return;
    }

    if (riderVisible) {
      riderBasisX.crossVectors(riderSpineFwd, riderFlankN).normalize();
      riderBasisZ.copy(riderSpineFwd).negate();
      riderBasisMat.makeBasis(riderBasisX, riderFlankN, riderBasisZ);
      tmpRiderTargetQuat.setFromRotationMatrix(riderBasisMat);
      if (hasRiderQuatInit && dt > 0 && dt < 0.12) {
        riderRoot.quaternion.slerp(tmpRiderTargetQuat, 1 - Math.exp(-12.5 * dt));
      } else {
        riderRoot.quaternion.copy(tmpRiderTargetQuat);
        hasRiderQuatInit = true;
      }

      // Proportional heroic rider scaling as the worm grows from 100m to 900m+
      const liveRiderWorldScale = riderPuppetWorldScale * Math.pow(Math.max(1.0, baseRadius / 4.50), 0.34);
      riderModelPivot.position.set(0, 0, 0);
      riderModelPivot.rotation.set(0, Math.PI, 0);
      riderModelPivot.scale.setScalar(liveRiderWorldScale);
      riderRoot.updateMatrixWorld(true);

      // Exact forward armor-seam grappling hooks (sPin ~ 0.94*R, ~30 deg off crest so hooks & draped cables read cleanly!)
      const pinCfg = wormPinConfig(baseRadius);
      const sPin = pinCfg.sPin;
      sampleWormSpine(sPin, pinSpinePos);
      sampleWormSpine(Math.max(0, sPin - 0.55), tmpPrev);
      sampleWormSpine(sPin + 0.55, tmpNext);
      pinSpineFwd.subVectors(tmpPrev, tmpNext);
      if (pinSpineFwd.lengthSq() < 1e-6) pinSpineFwd.copy(tmpForward);
      else pinSpineFwd.normalize();

      pinSpineR.crossVectors(pinSpineFwd, upVec);
      if (pinSpineR.lengthSq() < 1e-5) pinSpineR.set(1, 0, 0);
      else pinSpineR.normalize();
      pinSpineU.crossVectors(pinSpineR, pinSpineFwd).normalize();

      const pinAng = pinCfg.angle;
      const pinR = Math.max(wormSurfaceR(baseRadius, sPin), wormSurfaceR(baseRadius, sPin + 0.12)) + pinCfg.up;
      tmpPinLeftW
        .copy(pinSpinePos)
        .addScaledVector(pinSpineU, Math.cos(pinAng) * pinR)
        .addScaledVector(pinSpineR, -Math.sin(pinAng) * pinR);
      tmpPinRightW
        .copy(pinSpinePos)
        .addScaledVector(pinSpineU, Math.cos(pinAng) * pinR)
        .addScaledVector(pinSpineR, Math.sin(pinAng) * pinR);

      // Tuck ropes cleanly into the dark brow armor seam (no floating torus rings!)
      leftHook.visible = false;
      rightHook.visible = false;

      // Exact 5-point curved spine clearance from armor hook (sPin) to rider saddle (sRide)
      for (let k = 0; k < 5; k++) {
        sampleWormSpine(sPin + ((sRide - sPin) * k) / 4, ropeArmorClear.spinePts[k]);
      }
      ropeArmorClear.baseRadius = baseRadius;
      ropeArmorClear.sPin = sPin;
      ropeArmorClear.sRide = sRide;

      // Transform armor pin world positions into 1.80m puppet space (lines[0]=Left, lines[1]=Right)
      tmpInvMountMat.copy(riderModelPivot.matrixWorld).invert();
      riderLinePins[0].copy(tmpPinLeftW).applyMatrix4(tmpInvMountMat);
      riderLinePins[1].copy(tmpPinRightW).applyMatrix4(tmpInvMountMat);

      let activeWound = null;
      if (riderPuppet) {
        const slopeSurf = (wormSurfaceR(baseRadius, sRide - 0.3) - wormSurfaceR(baseRadius, sRide + 0.3)) / 0.6;
        const diveTuck = Math.min(1, state.sink / 0.28);
        const smoothDiveTuck = diveTuck * diveTuck * (3 - 2 * diveTuck);
        activeWound = riderPuppet.applyInputs({
          at: riderSpring.at,
          dir: riderSpring.dir,
          held: riderSpring.held,
          tug: riderSpring.tug,
          tugSpeed: riderSpring.tugSpeed,
          surge: state.surgeFactor,
          tuck: Math.max(smoothDiveTuck, riderSpring.tuck),
          give: riderSpring.give,
          rush: Math.min(1, state.speed / 47.0),
          t: time,
          R: Math.max(2.0, baseRadius / liveRiderWorldScale),
          slope: Math.max(-0.50, Math.min(0.50, riderSpineFwd.y + slopeSurf * 0.2)),
          lines: riderLinePins,
        }, dt);
        riderRoot.updateMatrixWorld(true);
      }

      // Export live world-space boot & pin contact shadow points (uTouch) for grounded shading on worm hide!
      if (riderBones.LeftFoot) {
        riderBones.LeftFoot.getWorldPosition(tmpFootL);
        touchPts[0].x = tmpFootL.x; touchPts[0].y = tmpFootL.y; touchPts[0].z = tmpFootL.z; touchPts[0].r = 0.65;
      }
      if (riderBones.RightFoot) {
        riderBones.RightFoot.getWorldPosition(tmpFootR);
        touchPts[1].x = tmpFootR.x; touchPts[1].y = tmpFootR.y; touchPts[1].z = tmpFootR.z; touchPts[1].r = 0.65;
      }
      touchPts[2].x = tmpPinLeftW.x; touchPts[2].y = tmpPinLeftW.y; touchPts[2].z = tmpPinLeftW.z; touchPts[2].r = 0.72;
      touchPts[3].x = tmpPinRightW.x; touchPts[3].y = tmpPinRightW.y; touchPts[3].z = tmpPinRightW.z; touchPts[3].r = 0.72;

      // Real taut braided cable physics: hauling hand ALWAYS snaps razor-taut!
      // Normal steering (tug > 0 = right hand pulling right rope taut; tug < 0 = left hand pulling left rope taut).
      // Drift (flankAmt > 0 = leaning right -> left anchoring rope razor-taut + right wrapped rope taut!).
      const speedNorm = Math.min(1.4, state.speed / 38.0);
      const absFlank = Math.min(1, Math.abs(flankAmt));
      const steerPull = riderSpring.tug * (1.0 - absFlank);
      const leftPull = Math.max(0, -steerPull) * 0.90 + (flankAmt > 0 ? absFlank * 1.0 : absFlank * 0.72);
      const rightPull = Math.max(0, steerPull) * 0.90 + (flankAmt < 0 ? absFlank * 1.0 : absFlank * 0.72);
      const leftSlack = Math.max(0, steerPull) * 0.75;
      const rightSlack = Math.max(0, -steerPull) * 0.75;
      const baseSag = Math.max(0.016, 0.088 - state.surgeFactor * 0.062 - absFlank * 0.055 - (state.isAirborne ? 0.03 : 0));
      const leftSag = Math.max(0.010, baseSag - leftPull * 0.070 + leftSlack * 0.085);
      const rightSag = Math.max(0.010, baseSag - rightPull * 0.070 + rightSlack * 0.085);
      const leftTension = Math.max(0.35, Math.min(1.0, 0.68 + state.surgeFactor * 0.28 + leftPull * 0.34 - leftSlack * 0.24));
      const rightTension = Math.max(0.35, Math.min(1.0, 0.68 + state.surgeFactor * 0.28 + rightPull * 0.34 - rightSlack * 0.24));
      const hipsMatW = riderBones.Hips ? riderBones.Hips.matrixWorld : null;

      // Weld each rope directly into the exact hollow palm center of each curled closed fist!
      // Both LeftHand & RightHand have +Y along fingers and +Z perpendicular out of palm (verified on rider_animated.glb).
      if (riderBones.LeftHandMiddle1 && riderBones.LeftHand) {
        riderBones.LeftHandMiddle1.getWorldPosition(tmpHandW);
        tmpPrev.set(0, 1, 0).transformDirection(riderBones.LeftHand.matrixWorld);
        tmpNext.set(0, 0, 1).transformDirection(riderBones.LeftHand.matrixWorld);
        tmpHandW.addScaledVector(tmpPrev, 0.016 * liveRiderWorldScale);
        tmpHandW.addScaledVector(tmpNext, 0.032 * liveRiderWorldScale);
      } else if (riderBones.LeftHand) {
        riderBones.LeftHand.getWorldPosition(tmpHandW);
      } else {
        leftHandAnchor.getWorldPosition(tmpHandW);
      }
      leftRope.updateRope(tmpPinLeftW, tmpHandW, {
        sagDepth: leftSag,
        time,
        speedNorm,
        tension: leftTension,
        sideSign: -1,
        bank: state.bank,
        wound: activeWound && activeWound.hand === 0 ? activeWound : null,
        standMatrix: riderModelPivot.matrixWorld,
        hipsMatrix: hipsMatW,
        armorClear: ropeArmorClear,
        cameraPos: lastCameraPos,
      });

      if (riderBones.RightHandMiddle1 && riderBones.RightHand) {
        riderBones.RightHandMiddle1.getWorldPosition(tmpHandW);
        tmpPrev.set(0, 1, 0).transformDirection(riderBones.RightHand.matrixWorld);
        tmpNext.set(0, 0, 1).transformDirection(riderBones.RightHand.matrixWorld);
        tmpHandW.addScaledVector(tmpPrev, 0.016 * liveRiderWorldScale);
        tmpHandW.addScaledVector(tmpNext, 0.032 * liveRiderWorldScale);
      } else if (riderBones.RightHand) {
        riderBones.RightHand.getWorldPosition(tmpHandW);
      } else {
        rightHandAnchor.getWorldPosition(tmpHandW);
      }
      rightRope.updateRope(tmpPinRightW, tmpHandW, {
        sagDepth: rightSag,
        time,
        speedNorm,
        tension: rightTension,
        sideSign: 1,
        bank: state.bank,
        wound: activeWound && activeWound.hand === 1 ? activeWound : null,
        standMatrix: riderModelPivot.matrixWorld,
        hipsMatrix: hipsMatW,
        armorClear: ropeArmorClear,
        cameraPos: lastCameraPos,
      });
    }
  }

  let surgeDropAccum = 0;

  function addLength(delta) {
    if (delta > 0) {
      state.growQueue += delta;
    } else {
      state.length = Math.max(40, state.length + delta);
      state.displayLength = Math.min(state.displayLength, state.length);
      applyScaleFromLength(state.displayLength);
      state.radius = baseRadius;
      state.segmentCount = computeSegmentCount(state.displayLength, segSpacing);
    }
  }

  function setLength(targetLen) {
    const clamped = Math.max(40, targetLen);
    state.length = clamped;
    state.displayLength = clamped;
    state.growQueue = 0;
    applyScaleFromLength(clamped);
    state.radius = baseRadius;
    state.segmentCount = computeSegmentCount(clamped, segSpacing);
    // Ensure exact-1m ring buffer has enough trail arc length for the FULL visual colossal body (up to 2000m!)
    const neededLen = Math.max(46, clamped * 0.78) + 50;
    const currentLen = Math.max(0, trCount - 1) + trAcc;
    if (currentLen < neededLen) {
      seedTrail(state.x, state.z, state.heading, clamped);
    }
    updateVisuals(0, 0);
  }

  function reset(x = 0, z = 0, heading = 0.16, len = 100, shieldSec = 0) {
    applyScaleFromLength(len);
    state.x = x;
    state.z = z;
    state.spawnShield = Math.max(0, shieldSec);
    state.spawnShieldMax = Math.max(0.01, shieldSec || 3.0);
    state.surfaceY = sampleRideHeight(x, z, heading);
    state.y = state.surfaceY + wormScale * 0.35;
    state.vy = 0;
    state.lift = 0;
    state.liftTime = 0;
    state.isAirborne = false;
    state.sink = 0;
    state.belowSand = false;
    state.diveDepth = 0;
    state.sandCling = 0;
    if (headMaterial?.userData?.uSandCling) headMaterial.userData.uSandCling.value = 0.0;
    if (segmentMaterial?.userData?.uSandCling) segmentMaterial.userData.uSandCling.value = 0.0;
    state.diveEnergy = 1.0;
    state.diveLocked = false;
    state.diveLatch = false;
    state.diveTimer = 0;
    state.diveActive = false;
    state.driftFactor = 0;
    state.driftEnergy = 1.0;
    state.driftLocked = false;
    state.driftActive = false;
    state.surgeCharge = 1.0;
    state.surgeLocked = false;
    state.heading = heading;
    state.turnRate = 0;
    state.bank = 0;
    state.speed = 24;
    state.surgeFactor = 0;
    state.driftFactor = 0;
    state.driftEnergy = 1.0;
    state.driftLocked = false;
    state.driftActive = false;
    state.driftSlide = false;
    state.driftBuild = 0;
    state.driftPower = 0;
    state.lean = 0;
    state.heightRel = 0;
    hasRiderQuatInit = false;
    riderSpring.at = 0;
    riderSpring.speed = 0;
    riderSpring.held = 0;
    riderSpring.tug = 0;
    riderSpring.rein = 0;
    state.isSurgingActive = false;
    state.radius = baseRadius;
    state.length = len;
    state.displayLength = len;
    state.growQueue = 0;
    state.segmentCount = computeSegmentCount(len, segSpacing);
    state.alive = true;
    state.dying = false;
    state.deathTime = 0;
    onDeathCrystalCb = null;
    deathWaveCursor = 0;
    if (headMaterial?.userData?.uDissolve) headMaterial.userData.uDissolve.value = 0.0;
    bodyDissolveArr.fill(0.0);
    tailDissolveArr.fill(0.0);
    bodyDissolveAttr.needsUpdate = true;
    tailDissolveAttr.needsUpdate = true;
    surgeDropAccum = 0;
    seedTrail(x, z, heading, len);
    dustPlume.clear();
    sandSpray.clear();
    updateVisuals(0, 0);
  }

  let onDeathCrystalCb = null;
  let deathWaveCursor = 0;
  let deathCrystalStride = 2;

  function startDeathDissolve(onCrystalDrop = null) {
    state.alive = false;
    state.dying = true;
    state.deathTime = 0;
    onDeathCrystalCb = onCrystalDrop;
    deathWaveCursor = 0;
    deathCrystalStride = Math.max(1, Math.floor(state.segmentCount / 26));
    // Hide rider, hooks, ropes & dark inner core immediately so glowing molten-cracking plates crumble cleanly!
    riderRoot.visible = false;
    leftRope.mesh.visible = false;
    rightRope.mesh.visible = false;
    leftHook.visible = false;
    rightHook.visible = false;
    leftHandHook.visible = false;
    rightHandHook.visible = false;
    coreTube.mesh.visible = false;
    wake.mesh.visible = false;
    headGroup.visible = false;
    bodyInstanced.visible = false;
    tailLodInstanced.visible = false;
    // Initial head impact sand explosion!
    const rScale = Math.max(1.0, baseRadius / 3.6);
    const gH = getTerrainHeight(state.x, state.z);
    if (sandParticles) {
      sandParticles.spawnBurst(state.x, gH, state.z, 1.45, rScale, 36);
    } else {
      dustPlume.spawnBurst(state.x, gH, state.z, 36, 1.45 * rScale);
      sandSpray.spawnFountain(state.x, gH, state.z, 56, 1.55, rScale);
    }
  }

  function triggerDeathBurst() {
    const rScale = Math.max(1.0, baseRadius / 3.6);
    const gH = getTerrainHeight(state.x, state.z);
    if (sandParticles) {
      sandParticles.spawnBurst(state.x, gH, state.z, 1.55, rScale, 42);
      const p = new THREE.Vector3();
      for (let k = 1; k <= 5; k++) {
        sampleTrail(k * 14.0, p);
        sandParticles.spawnBurst(p.x, getTerrainHeight(p.x, p.z), p.z, 1.15, rScale, 16);
      }
      return;
    }
    // Fallback legacy dust/spray
    dustPlume.spawnBurst(state.x, gH, state.z, 42, 1.55 * rScale);
    sandSpray.spawnFountain(state.x, gH, state.z, 75, 1.65, rScale);
    const p = new THREE.Vector3();
    for (let k = 1; k <= 5; k++) {
      sampleTrail(k * 14.0, p);
      const y = getTerrainHeight(p.x, p.z);
      dustPlume.spawnBurst(p.x, y, p.z, 12, 1.15 * rScale);
      sandSpray.spawnFountain(p.x, y, p.z, 22, 1.25, rScale);
    }
  }

  function setAlive(val) {
    state.alive = val;
    if (!val) {
      updateVisuals(0, 0);
    }
  }

  const bodySamplePool = [];
  const defaultBodyOut = [];

  function getBodySamples(outArr = defaultBodyOut) {
    outArr.length = 0;
    if (!state.alive) return outArr;
    // Cover the ENTIRE visual procedural body (up to 1500m+!) with ZERO per-frame heap allocations!
    const fullBodyLen = Math.max(46, state.displayLength * 0.78);
    const tailHalf = Math.min(fullBodyLen, 560.0) * 0.5;
    const stepS = Math.max(3.4, baseRadius * 0.88);
    let idx = 0;
    for (let s = baseRadius * 1.9; s < fullBodyLen - baseRadius * 1.2; s += stepS) {
      const tailScale = Math.pow(Math.max(0, Math.min(1, (fullBodyLen - s) / Math.max(1, tailHalf))), 0.55);
      if (tailScale < 0.16) continue;
      sampleTrail(s, tmpSamplePt);
      // Skip segments physically buried beneath the desert sand!
      if (tmpSamplePt.y < getTerrainHeight(tmpSamplePt.x, tmpSamplePt.z) - 1.6) continue;
      let slot = bodySamplePool[idx];
      if (!slot) {
        slot = { x: 0, z: 0, radius: 0 };
        bodySamplePool[idx] = slot;
      }
      slot.x = tmpSamplePt.x;
      slot.z = tmpSamplePt.z;
      slot.radius = baseRadius * tailScale * 0.92;
      outArr.push(slot);
      idx++;
    }
    return outArr;
  }

  function getTrailPoints(maxPoints = 22) {
    const pts = [];
    const activeBodyLen = state.segmentCount * segSpacing;
    const count = Math.max(6, Math.min(maxPoints, Math.floor(state.segmentCount * 0.72)));
    const p = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const d = (i / Math.max(1, count - 1)) * activeBodyLen;
      sampleTrail(d, p);
      pts.push({ x: p.x, z: p.z });
    }
    return pts;
  }

  function update(dt, time, steer, surging, options = {}) {
    if (!state.alive) {
      if (state.dying) {
        state.deathTime += dt;
        const headD = Math.max(0, Math.min(1, state.deathTime / 0.42));
        if (headMaterial?.userData?.uDissolve) headMaterial.userData.uDissolve.value = headD;
        headGroup.visible = headD < 0.99;

        const segN = Math.max(1, state.segmentCount);
        const denom = Math.max(1, segN - 1);
        const rScale = Math.max(1.0, baseRadius / 3.6);
        for (let i = 0; i < segN; i++) {
          const segStart = (i / denom) * 1.28;
          const segD = Math.max(0, Math.min(1, (state.deathTime - segStart) / 0.52));
          if (i < HERO_MAX_SEGS) bodyDissolveArr[i] = segD;
          else if (i - HERO_MAX_SEGS < TAIL_LOD_MAX_SEGS) tailDissolveArr[i - HERO_MAX_SEGS] = segD;

          // Progressive head-to-tail dust bursts & crystal trail erupting right out of each crumbling segment!
          if (i >= deathWaveCursor && segD >= 0.38) {
            deathWaveCursor = i + 1;
            if (i % deathCrystalStride === 0) {
              const dist = (i + 0.38) * segSpacing + wormScale * 0.05;
              sampleTrail(dist, tmpPos);
              const gY = getTerrainHeight(tmpPos.x, tmpPos.z);
              if (sandParticles) {
                sandParticles.spawnBurst(tmpPos.x, gY, tmpPos.z, 0.95, rScale * 0.9, 10);
              }
              if (onDeathCrystalCb) onDeathCrystalCb(tmpPos.x, tmpPos.z);
            }
          }
        }
        bodyDissolveAttr.needsUpdate = true;
        tailDissolveAttr.needsUpdate = true;

        if (state.deathTime >= 1.88) {
          state.dying = false;
          headGroup.visible = false;
          bodyInstanced.visible = false;
          tailLodInstanced.visible = false;
          if (headMaterial?.userData?.uDissolve) headMaterial.userData.uDissolve.value = 0.0;
        }
      }
      if (!sandParticles) {
        dustPlume.update(dt, time, state.position, state.heading, baseRadius, 0, sampleTrail, 80, false);
        sandSpray.update(dt, time);
      }
      return;
    }

    if (state.spawnShield > 0) {
      state.spawnShield = Math.max(0, state.spawnShield - dt);
    }

    // Smoothly absorb queued crystal growth so length & girth visibly expand smoothly!
    if (state.growQueue > 0.01) {
      const stepGrow = Math.min(state.growQueue, Math.max(24 * dt, state.growQueue * (1 - Math.exp(-5.5 * dt))));
      state.growQueue -= stepGrow;
      state.length += stepGrow;
    }
    state.displayLength += (state.length - state.displayLength) * (1 - Math.exp(-6.0 * dt));
    applyScaleFromLength(state.displayLength);
    state.radius = baseRadius;
    state.segmentCount = computeSegmentCount(state.displayLength, segSpacing);

    // Exact 1-to-1 Ep movement flow:
    // Drift (Shift): lasts 5.0s at full charge, recharges in 5.0s (requires >50% charge to activate!)
    // Pressing Dive immediately cancels active Drift so the rider crouches cleanly into the sand plunge!
    const wantDrift = Boolean(options.drifting) && !state.diveActive;
    const canStartOrHoldDrift = state.driftActive ? state.driftEnergy > 0.005 : state.driftEnergy > 0.50;
    if (wantDrift && canStartOrHoldDrift) {
      state.driftActive = true;
      state.driftEnergy = Math.max(0, state.driftEnergy - dt / 5.0);
    } else {
      state.driftActive = false;
      state.driftEnergy = Math.min(1, state.driftEnergy + dt / 5.0);
    }
    state.driftLocked = !state.driftActive && state.driftEnergy <= 0.50;
    state.driftFactor += ((state.driftActive ? 1 : 0) - state.driftFactor) * (1 - Math.exp(-10.0 * dt));

    // Surge charge: lasts 3.0s at full charge, recharges in 5.0s (requires >50% charge to activate!)
    const canStartOrHoldSurge = state.isSurgingActive ? state.surgeCharge > 0.005 : state.surgeCharge > 0.50;
    const canSurge = surging && !state.driftActive && state.length > 52 && canStartOrHoldSurge && !options.disableSurgeDrain;
    const effectiveSurge = options.disableSurgeDrain ? surging : canSurge;
    state.isSurgingActive = effectiveSurge;
    if (effectiveSurge) {
      state.surgeCharge = Math.max(0, state.surgeCharge - dt / 3.0);
    } else {
      state.surgeCharge = Math.min(1, state.surgeCharge + dt / 5.0);
    }
    state.surgeLocked = !state.isSurgingActive && state.surgeCharge <= 0.50;

    const targetSurge = effectiveSurge ? 1 : 0;
    state.surgeFactor += (targetSurge - state.surgeFactor) * (1 - Math.exp(-(effectiveSurge ? 4.8 : 5.6) * dt));

    if (canSurge) {
      state.length = Math.max(52, state.length - 6.5 * dt);
      state.segmentCount = computeSegmentCount(state.displayLength, segSpacing);
      surgeDropAccum += dt;
      if (surgeDropAccum >= 0.26) {
        surgeDropAccum = 0;
        if (options.onSurgeDrop) {
          const tailDist = state.segmentCount * segSpacing + 2.5;
          const tailPt = new THREE.Vector3();
          sampleTrail(tailDist, tailPt);
          options.onSurgeDrop(tailPt.x, tailPt.z, 1.5);
        }
      }
    } else {
      surgeDropAccum = 0;
    }

    const baseSpeed = 36;
    const surgeSpeed = 62;

    // Dive energy: lasts 5.0s underground, recharges in 5.0s (requires >50% charge to re-engage, 0.5s min hold)
    const wasDiving = state.diveActive;
    const wantDive = Boolean(options.diving);
    if (wantDive) {
      if (state.isAirborne) state.diveLatch = true;
    } else {
      state.diveLatch = false;
    }
    if (state.diveActive) {
      state.diveEnergy = Math.max(0, state.diveEnergy - dt / 5.0);
      state.diveTimer += dt;
      if (state.diveEnergy <= 0 || (!wantDive && state.diveTimer > 0.5)) {
        state.diveActive = false;
      }
    } else {
      state.diveEnergy = Math.min(1, state.diveEnergy + dt / 5.0);
      if (wantDive && !state.diveLatch && !state.isAirborne && state.sink <= 0.06 && state.diveEnergy > 0.50) {
        state.diveActive = true;
        state.diveLatch = true;
        state.diveTimer = 0;
      }
    }
    state.diveLocked = !state.diveActive && state.diveEnergy <= 0.50;

    // Exact 1-to-1 reference dive plunge geyser ($u + Qu)!
    if (state.diveActive && !wasDiving) {
      if (sandParticles && sandParticles.spawnEventBurst) {
        sandParticles.spawnEventBurst('dive', state.x, state.z, state.heading, state.speed, baseRadius, 1.0);
      } else if (sandParticles) {
        sandParticles.spawnBurst(state.x, getTerrainHeight(state.x, state.z), state.z, 1.25, Math.max(1.0, baseRadius / 3.6), 30);
      }
      if (options.onEvent) options.onEvent('dive', 0.8);
      if (options.onImpact) options.onImpact(0.45);
    }

    const TWO_PI = Math.PI * 2;
    const wrapA = (a) => ((((a + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
    const sstep = (e0, e1, v) => {
      const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    // Exact 1-to-1 reference lean + locked Drift slide (stepDrift + poseDrift)!
    let rawSteer = Math.max(-1, Math.min(1, steer));
    if (typeof options.targetHeading === 'number') {
      const diff = wrapA(options.targetHeading - state.heading);
      rawSteer = Math.max(-1, Math.min(1, diff * 2.2));
    }
    state.lean += (rawSteer - state.lean) * (1 - Math.exp(-10.0 * dt));

    const wantDriftDir = Math.abs(state.lean) > 0.04 ? Math.sign(state.lean) : 0;
    const canSlide = state.driftActive && wantDriftDir !== 0;
    if (!state.driftSlide && canSlide && state.driftEnergy > 0.12) {
      state.driftSlide = true;
      state.driftWDir = wantDriftDir;
    }
    if (state.driftSlide) {
      if (!state.driftActive || state.driftEnergy <= 0.01 || wantDriftDir === -state.driftWDir) {
        state.driftSlide = false;
      }
    }
    if (state.driftBuild <= 0.001) state.driftDir = state.driftWDir;
    const sameDir = state.driftSlide && state.driftDir === state.driftWDir;
    state.driftBuild = Math.max(0, Math.min(1, state.driftBuild + (sameDir ? dt / 0.95 : -dt / (state.driftSlide ? 0.38 : 0.62))));
    state.driftPower = Math.max(0, Math.min(1, state.driftPower + (state.driftSlide ? dt / 0.36 : -dt / 0.10)));
    const smoothDrift = sstep(0, 1, state.driftPower);
    state.driftFactor = smoothDrift;

    // Exact 1-to-1 Ep.stepHeading() turning, drift carving & responsive mid-air steering!
    const surgeT = sstep(0.35, 1.0, state.surgeFactor);
    const sizeTurnScale = 1.0 - 0.14 * sstep(4.0, 8.0, baseRadius);
    const normTurn = state.lean * (1.28 - 0.34 * surgeT);
    const driftTurn = state.driftWDir * 2.25;
    const targetTurn = (normTurn + (driftTurn - normTurn) * smoothDrift) * sizeTurnScale;
    const turnDamp = state.driftSlide ? 9.0 : 20.0;
    state.turnRate += (targetTurn - state.turnRate) * (1 - Math.exp(-turnDamp * dt));
    if (state.isAirborne) {
      // Reference fa airborne steering: keeps sweeping mid-air turns responsive without over-spinning!
      state.turnRate *= Math.pow(0.68, Math.min(1, dt * 20));
    }
    state.heading = wrapA(state.heading + state.turnRate * dt);

    // Exact 1-to-1 Ep speed damping (base 30 -> Surge 52, Drift -3.5, damp 2.6)
    const targetSpeed = baseSpeed + (surgeSpeed - baseSpeed) * surgeT + (state.diveActive ? 7.0 : 0) - 4.0 * smoothDrift;
    state.speed += (targetSpeed - state.speed) * (1 - Math.exp(-2.6 * dt));

    // Gentle optional external steering bias (e.g. sandstorm arena turn-back)
    if (options.turnBias) {
      state.heading = wrapA(state.heading + options.turnBias * dt);
    }

    const driftN = sstep(0.7, 1.0, state.driftBuild);
    state.bank = Math.max(-1, Math.min(1, state.lean * 0.55 * (1 - driftN) + state.driftDir * driftN));

    // Exact 1-to-1 reference xF 120 Hz spring-damper rider state machine!
    stepRiderSpring(riderSpring, dt, {
      slide: state.driftSlide,
      steerDir: state.driftWDir || (state.lean >= 0 ? 1 : -1),
      lean: state.lean,
      surgeA: state.surgeFactor,
      air: state.isAirborne,
      y: state.surfaceY,
    });
    state.riderSpring = riderSpring;

    // Smooth critically-damped 2nd-order spring-damper vertical physics + trajectory-checked dune-crest jumps + exact 1.000m spine!
    const fwdX = Math.sin(state.heading);
    const fwdZ = -Math.cos(state.heading);

    // Cinematic whale-like dive plunge arc:
    // 1) Initial 0.22s crest-up & rider aerodynamic tuck against the plates
    // 2) Steep dramatic nose-down plunge into the desert sand with erupting plunge geyser
    // 3) Crisp powerful breach arc back out through the dune (-dt / 0.42)!
    const prevSink = state.sink;
    state.sink = Math.max(0, Math.min(1, state.sink + (state.diveActive ? dt / 0.72 : -dt / 0.42)));
    const plungePhase = state.diveActive ? Math.max(0, (state.sink - 0.14) / 0.86) : state.sink;
    const smoothSink = plungePhase * plungePhase * (3 - 2 * plungePhase);
    // Subtle organic crest-up arch right before diving nose-first into the dune!
    const diveCrestLift = (state.diveActive && state.sink < 0.34)
      ? Math.sin((state.sink / 0.34) * Math.PI) * (baseRadius * 0.44)
      : 0;
    const sinkTargetDepth = smoothSink * (baseRadius + 7.2) - diveCrestLift;
    state.diveDepth = Math.max(0, sinkTargetDepth);

    // Trigger the dramatic sand-entry geyser right as the snout actually pierces the sand surface (sink crosses 0.28)!
    if (state.diveActive && prevSink < 0.28 && state.sink >= 0.28) {
      if (sandParticles && sandParticles.spawnEventBurst) {
        sandParticles.spawnEventBurst('dive', state.x, state.z, state.heading, state.speed, baseRadius, 1.15);
      }
      if (options.onImpact) options.onImpact(0.55);
    }

    // Exact Arrakeen Ep.climb() + solid lateral self-push across the ENTIRE visual length (even at 1000-2000m!):
    // - Crossing ANY part of own body at an angle -> smoothly arches UP and climbs cleanly OVER own back (never clips through!)
    // - Circling parallel into own flank -> gently pushes head outward along own side (NEVER clips texture-into-texture!)
    let targetLift = 0;
    let pushX = 0;
    let pushZ = 0;
    if (!state.isAirborne && state.sink <= 0.04) {
      const probeX = state.x + fwdX * baseRadius;
      const probeZ = state.z + fwdZ * baseRadius;
      const minSelfDist = baseRadius * 5.0;
      const activeBodyLen = Math.max(46, state.displayLength * 0.78);
      const tailHalf = Math.min(activeBodyLen, 560.0) * 0.5;
      const maxCheckGap = baseRadius * 1.65;
      let minGap = maxCheckGap;
      let bestSegR = baseRadius;
      let bestFound = false;
      let bestCrossCos = 1.0;

      // Also track deepest parallel flank overlap right at the head so circling slides smoothly along the outside!
      let maxPen = 0;
      let penNx = 0;
      let penNz = 0;

      const scanStep = activeBodyLen > 450 ? 2.8 : 2.0;
      for (let s = minSelfDist; s <= activeBodyLen - baseRadius * 0.8; s += scanStep) {
        sampleTrail(s, tmpPos);
        const segGround = getTerrainHeight(tmpPos.x, tmpPos.z);
        if (tmpPos.y < segGround - 1.5) continue;
        // Exact wormRenderer.js tail radius profile so even the far 400-1200m tail climbs accurately!
        const tailScale = Math.pow(Math.max(0, Math.min(1, (activeBodyLen - s) / Math.max(1, tailHalf))), 0.55);
        const segR = baseRadius * Math.max(0.22, tailScale);

        // Fast broadphase reject before sampling tangents (keeps 1500m scan < 0.04ms!)
        const dxProbe = probeX - tmpPos.x;
        const dzProbe = probeZ - tmpPos.z;
        const broadMax = segR + baseRadius * 2.6;
        if (dxProbe * dxProbe + dzProbe * dzProbe > broadMax * broadMax) continue;

        // Tangent along own body at s
        sampleTrail(Math.max(0, s - 2.0), tmpPrev);
        sampleTrail(s + 2.0, tmpNext);
        const tx = tmpPrev.x - tmpNext.x;
        const tz = tmpPrev.z - tmpNext.z;
        const tLen = Math.hypot(tx, tz) || 1;
        const cosCross = Math.abs((fwdX * tx + fwdZ * tz) / tLen);

        // 1) Climb-over check (covers all grounded & dune-crested segments across the entire body!)
        if (s >= baseRadius * 6.0 && tmpPos.y <= segGround + baseRadius * 1.45) {
          const gap = Math.hypot(dxProbe, dzProbe) - segR;
          if (gap < minGap) {
            minGap = gap;
            bestSegR = segR;
            bestCrossCos = cosCross;
            bestFound = true;
          }
        }

        // 2) Smooth lateral flank deflection when circling parallel into own side (NEVER pushes backward into a kink!)
        const minSep = segR + baseRadius * 1.04;
        const dxH = state.x - tmpPos.x;
        const dzH = state.z - tmpPos.z;
        const distH = Math.hypot(dxH, dzH);
        const dyH = Math.abs(state.surfaceY - tmpPos.y);
        if (distH < minSep && dyH < baseRadius * 1.35 && cosCross >= 0.65) {
          const pen = minSep - distH;
          if (pen > maxPen) {
            maxPen = pen;
            if (distH > 0.05) {
              penNx = dxH / distH;
              penNz = dzH / distH;
            } else {
              penNx = Math.cos(state.heading);
              penNz = Math.sin(state.heading);
            }
          }
        }
      }

      if (bestFound && minGap < maxCheckGap) {
        const crossMask = 1.0 - sstep(0.65, 0.88, bestCrossCos);
        if (crossMask > 0.05) {
          const gFrac = Math.max(0, Math.min(1, minGap / maxCheckGap));
          const gSmooth = gFrac * gFrac * (3 - 2 * gFrac);
          // Lift cleanly over the actual crossed segment radius (zero belly-into-back pass-through at any length!)
          targetLift = (baseRadius + bestSegR) * 1.06 * (1.0 - gSmooth) * crossMask;
        }
      }

      if (maxPen > 0.01 && targetLift < baseRadius * 0.55) {
        // Strictly perpendicular lateral nudge capped to <= 26% of forward speed -> mathematically IMPOSSIBLE to kink/fold!
        const rX = Math.cos(state.heading);
        const rZ = Math.sin(state.heading);
        const latProj = penNx * rX + penNz * rZ;
        const latSign = latProj >= 0 ? 1 : -1;
        const stepPush = Math.min(maxPen * 0.35, state.speed * 0.26 * dt);
        pushX = rX * latSign * stepPush;
        pushZ = rZ * latSign * stepPush;
        // Smoothly curve heading outward around own coil
        const intoWall = Math.max(0.18, -(fwdX * penNx + fwdZ * penNz));
        state.heading = wrapA(state.heading + latSign * intoWall * 2.1 * dt);
      }
    }
    if (targetLift > 0.4) {
      state.liftTime += dt;
    } else if (state.lift < 0.35) {
      state.liftTime = Math.max(0, state.liftTime - dt * 2.5);
    }
    const liftRate = targetLift > state.lift ? 9.0 : 4.5;
    state.lift += (targetLift - state.lift) * (1 - Math.exp(-liftRate * dt));

    // Exact Ep.tryJump() tuned for our 70%/30% barghan dunes -> heroic 16-24m airborne dune-crest arcs (00:30, 01:06, 01:13!)
    const rideAhead = (tSec, spd) => sampleRideHeight(state.x + fwdX * spd * tSec, state.z + fwdZ * spd * tSec, state.heading);
    if (!state.isAirborne && state.sink <= 0.04 && state.lift <= 0.2 && state.surgeFactor >= 0.38 && state.vy >= 1.1) {
      if (state.surfaceY + state.vy * 0.30 >= rideAhead(0.30, state.speed) + 0.32) {
        const launchVy = Math.max(24.0, Math.min(27.5, state.vy + 20.0));
        let peakClear = 0;
        let clears = true;
        for (let t = 0.30; peakClear < 7.0 && t < 2.2; t += 0.15) {
          const clr = state.surfaceY + launchVy * t - 15.0 * t * t - rideAhead(t, Math.min(54.0, state.speed * 0.8));
          if (clr <= 0) {
            clears = false;
            break;
          }
          if (clr > peakClear) peakClear = clr;
        }
        if (clears && peakClear >= 6.8) {
          state.isAirborne = true;
          const massScale = 1.0 - 0.08 * sstep(3.6, 6.2, baseRadius);
          state.vy = launchVy * massScale;
          if (sandParticles && sandParticles.spawnEventBurst) {
            sandParticles.spawnEventBurst('jump', state.x, state.z, state.heading, state.speed, baseRadius, 1.0);
          } else if (sandParticles) {
            sandParticles.spawnBurst(state.x, getTerrainHeight(state.x, state.z), state.z, 1.4, Math.max(1.0, baseRadius / 3.6), 34);
          }
          if (options.onEvent) options.onEvent('jump', 1.0);
          if (options.onImpact) options.onImpact(0.75);
        }
      }
    }

    // Exact Ep.travel(): sub-steps <= 0.25m, critically-damped 2nd-order spring (s = 7.5),
    // and interpolates EVERY 1.000m spine point cleanly into the O(1) ring buffer!
    const totalMove = state.speed * dt;
    const subSteps = Math.max(1, Math.min(18, Math.ceil(totalMove / 0.25)));
    const subDt = dt / subSteps;
    const stepX = (fwdX * totalMove + pushX) / subSteps;
    const stepZ = (fwdZ * totalMove + pushZ) / subSteps;
    const stepDist = Math.hypot(stepX, stepZ);
    const springK = 7.5;
    const lookAheadSpring = (state.speed * 2.0) / springK;

    for (let st = 0; st < subSteps; st++) {
      state.x += stepX;
      state.z += stepZ;
      trAcc += stepDist;
      trTotalDist += stepDist;
      const prevY = state.surfaceY;

      if (state.isAirborne) {
        state.vy -= 30.0 * subDt;
        state.surfaceY += state.vy * subDt;
        const landRide = sampleRideHeight(state.x, state.z, state.heading);
        if (state.vy < 0 && state.surfaceY <= landRide) {
          const impactSpeed = -state.vy;
          const impactPower = Math.min(1.6, impactSpeed / 14.0);
          state.surfaceY = landRide;
          state.isAirborne = false;
          // Exact Ep.land(): cushioned spring slam retains gentle downward compression!
          state.vy = Math.max(state.vy, -8.0);
          if (sandParticles && sandParticles.spawnEventBurst) {
            sandParticles.spawnEventBurst('land', state.x, state.z, state.heading, state.speed, baseRadius, Math.min(1.5, 0.6 + impactSpeed / 25.0));
          } else if (sandParticles) {
            sandParticles.spawnBurst(state.x, getTerrainHeight(state.x, state.z), state.z, 1.05 + impactPower * 0.45, Math.max(1.0, baseRadius / 3.6), Math.round(32 * impactPower));
          }
          if (options.onEvent) options.onEvent('land', Math.min(1.5, impactPower));
          if (options.onImpact) options.onImpact(impactPower);
        }
      } else {
        const targetY = sampleRideHeight(
          state.x + fwdX * lookAheadSpring,
          state.z + fwdZ * lookAheadSpring,
          state.heading
        ) + state.lift - sinkTargetDepth;
        // Critically damped harmonic oscillator: a = k^2 * (target - y) - 2*k * vy
        state.vy += ((targetY - state.surfaceY) * springK * springK - 2.0 * springK * state.vy) * subDt;
        state.surfaceY += state.vy * subDt;
      }

      if (trAcc >= 1.0) {
        const rem = trAcc - 1.0;
        const frac = stepDist > 1e-6 ? rem / stepDist : 0;
        trAcc = rem;
        pushExactTrailPoint(
          state.x - stepX * frac,
          state.surfaceY + (prevY - state.surfaceY) * frac,
          state.z - stepZ * frac
        );
      }
    }

    const newGround = getTerrainHeight(state.x, state.z);
    const heightRel = state.surfaceY - sampleRideHeight(state.x, state.z, state.heading);
    state.heightRel = heightRel;
    if (heightRel < -3.0) {
      state.belowSand = true;
    } else if (state.belowSand && heightRel > -1.5) {
      // Exact 1-to-1 reference surface breach: smooth organic crest out of the sand + massive vertical-ring sand geyser!
      state.belowSand = false;
      state.sandCling = 1.0;
      if (state.surgeFactor > 0.35) {
        state.isAirborne = true;
        state.vy = Math.max(state.vy, 18.0 + state.surgeFactor * 4.5);
      } else {
        state.vy = Math.max(state.vy, 8.5);
      }
      if (sandParticles && sandParticles.spawnEventBurst) {
        sandParticles.spawnEventBurst('surface', state.x, state.z, state.heading, state.speed, baseRadius, 1.18);
      } else if (sandParticles) {
        sandParticles.spawnBurst(state.x, newGround, state.z, 1.85, Math.max(1.0, baseRadius / 3.6), 56);
      }
      if (options.onEvent) options.onEvent('surface', 1.0);
      if (options.onImpact) options.onImpact(1.1);
    }

    // Decay post-breach sand shedding smoothly over ~2.3-3.1s (NEVER coats the worm while diving down!)
    if (state.sandCling > 0 && state.diveDepth < 1.8) {
      const shedRate = 0.32 + state.surgeFactor * 0.14 + state.driftFactor * 0.12;
      state.sandCling = Math.max(0.0, state.sandCling - dt * shedRate);
    }
    if (headMaterial?.userData?.uSandCling) headMaterial.userData.uSandCling.value = state.sandCling;
    if (segmentMaterial?.userData?.uSandCling) segmentMaterial.userData.uSandCling.value = state.sandCling;

    if (options.cameraPos) lastCameraPos = options.cameraPos;
    updateVisuals(time, steer, dt);
    const activeBodyLen = state.segmentCount * segSpacing + 28;
    if (sandParticles) {
      if (state.sandCling > 0.04 && state.diveDepth < 1.8) {
        sandParticles.emitSandShedding(dt, {
          heading: state.heading,
          speed: state.speed,
          radius: baseRadius,
          sandCling: state.sandCling,
          sampleTrail,
          activeBodyLen,
          onPierce: options.onPierce,
        });
      }
      if (options.cameraPos) {
        sandParticles.emitWorm(0, dt, time, options.cameraPos, {
          x: state.x,
          z: state.z,
          heading: state.heading,
          speed: state.speed,
          radius: baseRadius,
          isPlayer: true,
          surgeFactor: state.surgeFactor,
          driftFactor: state.driftFactor,
          driftBuild: state.driftBuild,
          driftDir: state.driftDir,
          driftWDir: state.driftWDir,
          bank: state.bank,
          isAirborne: state.isAirborne,
          diveDepth: state.diveDepth,
          heightRel: state.heightRel,
          lift: state.lift,
          sampleTrail,
          activeBodyLen: Math.max(46, state.displayLength * 0.78),
        });
      }
      return;
    }

    // Legacy particle fallback if sandParticles is not provided
    const rScale = Math.max(1.0, baseRadius / 3.6);
    if (state.diveDepth > 1.4) {
      if (Math.random() < 0.72) {
        sandSpray.spawnSideSpray(
          state.x,
          newGround + 1.8,
          state.z,
          state.heading,
          state.speed * 0.38,
          baseRadius * 0.85,
          3,
          0.42,
          0
        );
      }
    } else if (!state.isAirborne) {
      const sprayChance = 0.90 + state.surgeFactor * 0.10;
      if (Math.random() < sprayChance) {
        const sideOnly = (state.driftFactor > 0.25 && Math.abs(state.bank) > 0.18) ? (state.bank > 0 ? -1 : 1) : 0;
        const count = sideOnly !== 0 ? 14 : (6 + Math.round(state.surgeFactor * 9));
        sandSpray.spawnSideSpray(
          state.x + fwdX * 1.2,
          newGround,
          state.z + fwdZ * 1.2,
          state.heading,
          state.speed * (1.0 + state.surgeFactor * 0.48),
          baseRadius,
          count,
          1.05 + state.surgeFactor * 0.78 + state.driftFactor * 0.65,
          sideOnly
        );
      }
    }

    const dustIntensity = Math.min(1.8, state.surgeFactor + state.driftFactor * 0.85);
    const driftRoosterSide = Math.abs(state.bank) > 0.15 ? (state.bank > 0 ? -1 : 1) : 0;
    const emitBodyDust = !state.isAirborne && state.diveDepth <= 1.2;
    dustPlume.update(dt, time, state.position, state.heading, baseRadius, dustIntensity, sampleTrail, activeBodyLen, emitBodyDust, driftRoosterSide, state.driftFactor);
    sandSpray.update(dt, time);
  }

  updateVisuals(0, 0);

  function getCarvePoints(outArr = []) {
    outArr.length = 0;
    if (!state.alive) return outArr;
    const p = new THREE.Vector3();
    const fwdX = Math.sin(state.heading);
    const fwdZ = -Math.cos(state.heading);

    // When deeply submerged (Dive), push up a dramatic moving 3D sand-mound dome (-depth) on the surface instead of carving an open trench!
    if (state.diveDepth > 2.2) {
      outArr.push({ x: state.x, z: state.z, r: baseRadius * 1.75, depth: -2.4 });
      for (let i = 1; i <= 5; i++) {
        sampleTrail(i * 5.2, p);
        outArr.push({ x: p.x, z: p.z, r: baseRadius * 1.65, depth: -(2.1 - i * 0.28) });
      }
      return outArr;
    }

    if (!state.isAirborne) {
      outArr.push({ x: state.x + fwdX * 2.2, z: state.z + fwdZ * 2.2, r: baseRadius * 1.36, depth: 2.55 });
      outArr.push({ x: state.x, z: state.z, r: baseRadius * 1.40, depth: 2.75 });
    }
    const count = 20;
    const step = 5.4;
    for (let i = 0; i < count; i++) {
      const s = 3.5 + i * step;
      sampleTrail(s, p);
      const gH = getTerrainHeight(p.x, p.z);
      const airH = p.y - gH;
      if (airH > 1.8) continue;
      const tailFade = i > 12 ? Math.max(0, 1.0 - (i - 12) / (count - 12)) : 1.0;
      const depth = 2.65 * tailFade;
      if (depth > 0.1) {
        outArr.push({ x: p.x, z: p.z, r: baseRadius * 1.35, depth });
      }
    }
    return outArr;
  }

  function stampToCarveMap(stampFn, seedFullTrail = false, dt = 0.016) {
    if (!state.alive || !stampFn) return;
    const anchorS = Math.max(3.0, baseRadius * 0.65);
    if (seedFullTrail) {
      for (let s = anchorS; s < 170; s += 4.5) {
        sampleTrail(s, stampP0);
        sampleTrail(s + 4.5, stampP1);
        const mx = 0.5 * (stampP0.x + stampP1.x);
        const mz = 0.5 * (stampP0.z + stampP1.z);
        const h = Math.atan2(stampP0.x - stampP1.x, -(stampP0.z - stampP1.z));
        stampFn(mx, mz, baseRadius * 2.0, 0.92, false, h, 0, 4.5);
      }
      lastCarveDist = trTotalDist;
      return;
    }
    const relH = state.heightRel ?? 0;
    // Only stop carving when truly airborne or climbing high over own body (NEVER drop out on normal fast dune crests!)
    if ((state.isAirborne && relH > 2.2) || state.lift > baseRadius * 0.48) {
      lastCarveDist = trTotalDist;
      return;
    }
    const contactRaw = Math.max(0, Math.min(1, (3.0 - relH) / 1.8));
    const contactT = contactRaw * contactRaw * (3 - 2 * contactRaw);
    if (contactT <= 0.02) {
      lastCarveDist = trTotalDist;
      return;
    }

    const driftBias = state.driftFactor > 0.08 ? -Math.sign(state.bank || 0) * state.driftFactor * 0.75 : 0;
    const strength = Math.min(1.0, (0.68 + baseRadius * 0.05 + state.driftFactor * 0.28 + state.surgeFactor * 0.14) * contactT);
    // Exact reference smoothstep(1.5, 5.0, -e) transitions smoothly from open trench -> huge +2.4m rolling sand mound on Dive!
    const diveT = Math.max(0, Math.min(1, (-relH - 1.2) / 3.4));
    const diveMix = diveT * diveT * (3 - 2 * diveT);

    // Walk exact distance moved along the real curved spine behind the nose in <=2.4m chord sub-steps:
    // ZERO ahead-of-nose teleporting on dt spikes, ZERO freezing on recovery, ZERO gaps on sharp Drift curves!
    const moved = lastCarveDist < 0
      ? Math.min(4.0, state.speed * dt)
      : Math.min(28.0, Math.max(0, trTotalDist - lastCarveDist));
    lastCarveDist = trTotalDist;

    const steps = Math.max(1, Math.min(10, Math.ceil(moved / 2.4)));
    const segStep = moved / steps;
    for (let k = 0; k < steps; k++) {
      const s0 = anchorS + k * segStep;
      const s1 = s0 + Math.max(segStep, 1.4);
      sampleTrail(s0, stampP0);
      sampleTrail(s1, stampP1);
      const dx = stampP0.x - stampP1.x;
      const dz = stampP0.z - stampP1.z;
      const segLen = Math.hypot(dx, dz);
      const segHeading = segLen > 1e-3 ? Math.atan2(dx, -dz) : state.heading;
      const mx = 0.5 * (stampP0.x + stampP1.x);
      const mz = 0.5 * (stampP0.z + stampP1.z);
      const halfLen = Math.max(segLen * 0.95, 2.5) * (1.0 + diveMix * 0.22);
      stampFn(
        mx,
        mz,
        baseRadius * 2.0,
        strength,
        diveMix,
        segHeading,
        driftBias,
        halfLen
      );
    }
  }

  function getDiveWaveNodes(outArr = []) {
    outArr.length = 0;
    if (!state.alive) return outArr;
    const relH = state.heightRel ?? 0;
    const t = Math.max(0, Math.min(1, (-relH - 0.45) / 2.6));
    const strength = t * t * (3 - 2 * t);
    if (strength <= 0.01) return outArr;
    const p = new THREE.Vector3();
    const step = baseRadius * 1.75;
    for (let i = 0; i < 4; i++) {
      sampleTrail(i * step, p);
      outArr.push({
        x: p.x,
        z: p.z,
        r: baseRadius * (2.65 - i * 0.14),
        s: strength * (1.08 - i * 0.15),
      });
    }
    return outArr;
  }

  const SKIN_TONES = {
    obsidian:  { skinTone: [1.00, 1.00, 1.00], seamTint: [1.00, 0.36, 0.06] },
    dune_gold: { skinTone: [1.32, 1.08, 0.74], seamTint: [1.00, 0.56, 0.12] },
    crimson:   { skinTone: [1.28, 0.62, 0.48], seamTint: [1.10, 0.28, 0.08] },
    ivory:     { skinTone: [1.50, 1.38, 1.20], seamTint: [0.90, 0.62, 0.24] },
    emerald:   { skinTone: [0.68, 1.08, 0.84], seamTint: [0.30, 0.78, 0.48] },
  };

  function setSkin(skinId) {
    const skin = PLAYER_SKINS.find((s) => s.id === skinId) || PLAYER_SKINS[0];
    const preset = SKIN_TONES[skin.id] || SKIN_TONES.obsidian;
    activeSkinVisual.skinTone = preset.skinTone;
    activeSkinVisual.seamTint = preset.seamTint;
    const applyTo = (mat) => {
      if (!mat?.userData) return;
      if (mat.userData.uSkinFlank) mat.userData.uSkinFlank.value.setHex(skin.flank);
      if (mat.userData.uSkinRidge) mat.userData.uSkinRidge.value.setHex(skin.ridge);
      if (mat.userData.uSkinBevel) mat.userData.uSkinBevel.value.setHex(skin.bevel);
      if (mat.userData.uSkinGlow) mat.userData.uSkinGlow.value.set(skin.glow[0], skin.glow[1], skin.glow[2]);
    };
    applyTo(headMaterial);
    applyTo(segmentMaterial);
    if (coreTube?.mesh?.material?.color) {
      coreTube.mesh.material.color.setHex(skin.core);
    }
    return skin;
  }

  function pushToWormRenderer(wormRenderer) {
    if (!state.alive && !state.dying) return;
    const bodyLen = Math.max(46, state.displayLength * 0.78);
    const dissolve = state.dying ? Math.min(1.0, state.deathTime / 1.75) : 0.0;
    // Subtle warm golden protective pulse along armor seams during the 3s spawn shield (blinks faster in final 0.9s!)
    let shieldGlow = 0.0;
    if (state.spawnShield > 0) {
      const freq = state.spawnShield < 0.9 ? 18.0 : 7.5;
      shieldGlow = 0.42 + 0.24 * Math.sin(performance.now() * 0.001 * freq);
    }
    wormRenderer.pushWorm({
      sampleFn: sampleWormSpine,
      radius: baseRadius,
      bodyLen,
      dissolve,
      seamTint: state.spawnShield > 0 ? [1.25, 0.88, 0.32] : activeSkinVisual.seamTint,
      skinTone: activeSkinVisual.skinTone,
      surgeGlow: Math.max(state.surgeFactor, shieldGlow),
      isHero: true,
    });
  }

  function getTouchPoints() {
    return touchPts;
  }

  return {
    state,
    update,
    addLength,
    setLength,
    setSkin,
    reset,
    setAlive,
    startDeathDissolve,
    triggerDeathBurst,
    getBodySamples,
    getTrailPoints,
    getCarvePoints,
    getDiveWaveNodes,
    stampToCarveMap,
    sampleTrail,
    sampleWormSpine,
    getBodyLength: () => Math.max(46, state.displayLength * 0.78),
    pushToWormRenderer,
    getTouchPoints,
    getHeadForwardWorld: () => {
      const v = new THREE.Vector3(0, 0, -1);
      v.applyQuaternion(headGroup.quaternion);
      return v;
    },
    getRiderForwardWorld: () => {
      const v = new THREE.Vector3(0, 0, -1);
      v.applyQuaternion(riderRoot.quaternion);
      return v;
    },
    getRiderPose: () => {
      const p = new THREE.Vector3();
      riderRoot.getWorldPosition(p);
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(riderRoot.quaternion).normalize();
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(riderRoot.quaternion).normalize();
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(riderRoot.quaternion).normalize();
      return {
        pos: [p.x, p.y, p.z],
        fwd: [fwd.x, fwd.y, fwd.z],
        right: [right.x, right.y, right.z],
        up: [up.x, up.y, up.z],
        bones: Object.keys(riderBones),
        hasMixer: false,
        proceduralRig: true,
        fitScale: riderFitScale,
      };
    },
  };
}
