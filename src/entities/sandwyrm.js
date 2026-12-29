import * as THREE from 'three';
import { getTerrainHeight, getTerrainNormal, SUN_DIR } from '../world/terrain.js';
import { PLAYER_SKINS } from '../assets/modelLoader.js';

/**
 * Noticeable, logical sandwyrm girth progression:
 * - Starts at the exact base spawn size (100m -> R=3.59m, 1.00x)
 * - Clearly thickens as you eat crystals & grow:
 *     200m -> R=4.02m (+12%)
 *     300m -> R=4.36m (+21%)
 *     400m -> R=4.65m (+30%)
 *     600m -> R=5.14m (+43%)
 * - Smoothly caps around R=5.65m (+57%) at extreme Leviathan length
 */
export function computeWormRadius(len) {
  const base = 4.05 + (Math.sqrt(Math.max(0, len - 40)) - Math.sqrt(60)) * 0.122;
  if (base < 3.55) return 3.55;
  return base > 5.65 ? 5.65 + Math.tanh((base - 5.65) / 1.05) * 0.65 : base;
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

function createSaggingRope(radius = 0.026, segs = 18, radialSegs = 5) {
  const ropeMat = new THREE.MeshStandardMaterial({
    color: 0x4b3624,
    roughness: 0.94,
    metalness: 0.02,
  });
  const vertCount = (segs + 1) * radialSegs;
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
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(indices);
  const mesh = new THREE.Mesh(geo, ropeMat);
  mesh.castShadow = true;
  mesh.frustumCulled = false;

  const pCur = new THREE.Vector3();
  const pPrev = new THREE.Vector3();
  const pNext = new THREE.Vector3();
  const pTan = new THREE.Vector3();
  const pRight = new THREE.Vector3();
  const pUp = new THREE.Vector3();
  const baseRight = new THREE.Vector3();
  const refUp = new THREE.Vector3(0, 1, 0);
  const cosAng = new Float32Array(radialSegs);
  const sinAng = new Float32Array(radialSegs);
  for (let j = 0; j < radialSegs; j++) {
    const ang = (j / radialSegs) * Math.PI * 2;
    cosAng[j] = Math.cos(ang);
    sinAng[j] = Math.sin(ang);
  }

  function evalRopePoint(out, start, end, t, sagDepth, time, speedNorm, tension, sideSign, bank) {
    out.lerpVectors(start, end, t);
    const env = 4.0 * t * (1.0 - t); // strictly 0 at t=0 (hand) and t=1 (armor hook) -> 100% locked endpoints!
    const slack = Math.max(0.08, 1.0 - tension * 0.82);

    // 1) Gravity catenary sag + slight wind lift
    out.y -= env * sagDepth;

    // 2) Living traveling wind-whip wave & high-speed flutter down the rope!
    const phase = sideSign * 1.7;
    const wave1 = Math.sin(t * 9.5 - time * (13.0 + speedNorm * 9.0) + phase);
    const wave2 = Math.sin(t * 17.0 - time * (22.0 + speedNorm * 14.0) - phase * 0.6);
    const flutterAmp = (0.045 + speedNorm * 0.085) * slack * env;
    const tautHum = Math.sin(t * 28.0 - time * 42.0 + phase) * 0.012 * tension * speedNorm * env;

    // 3) Lateral wind bow & centrifugal turn sway
    const latOffset = (wave1 * 0.65 + wave2 * 0.35) * flutterAmp
                    + tautHum
                    + (-bank * 0.24 + sideSign * 0.06 * speedNorm) * slack * env;
    const vertOffset = (wave1 * 0.45 - wave2 * 0.55) * flutterAmp * 0.72 + tautHum * 0.6;

    out.addScaledVector(baseRight, latOffset);
    out.y += vertOffset;
  }

  function setEndpoints(start, end, sagDepth, time = 0, speedNorm = 0.6, tension = 0.4, sideSign = 1, bank = 0) {
    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;

    pTan.subVectors(end, start);
    if (pTan.lengthSq() < 1e-6) pTan.set(0, 0, -1);
    else pTan.normalize();
    baseRight.crossVectors(pTan, refUp);
    if (baseRight.lengthSq() < 1e-4) baseRight.set(1, 0, 0);
    else baseRight.normalize();

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      evalRopePoint(pCur, start, end, t, sagDepth, time, speedNorm, tension, sideSign, bank);
      evalRopePoint(pPrev, start, end, Math.max(0, t - 0.04), sagDepth, time, speedNorm, tension, sideSign, bank);
      evalRopePoint(pNext, start, end, Math.min(1, t + 0.04), sagDepth, time, speedNorm, tension, sideSign, bank);

      pTan.subVectors(pNext, pPrev);
      if (pTan.lengthSq() < 1e-6) pTan.set(0, 0, -1);
      else pTan.normalize();

      pRight.crossVectors(pTan, refUp);
      if (pRight.lengthSq() < 1e-4) pRight.set(1, 0, 0);
      else pRight.normalize();
      pUp.crossVectors(pRight, pTan).normalize();

      for (let j = 0; j < radialSegs; j++) {
        const nx = pRight.x * cosAng[j] + pUp.x * sinAng[j];
        const ny = pRight.y * cosAng[j] + pUp.y * sinAng[j];
        const nz = pRight.z * cosAng[j] + pUp.z * sinAng[j];
        const vi = i * radialSegs + j;
        pos.setXYZ(vi, pCur.x + nx * radius, pCur.y + ny * radius, pCur.z + nz * radius);
        norm.setXYZ(vi, nx, ny, nz);
      }
    }
    pos.needsUpdate = true;
    norm.needsUpdate = true;
  }

  return { mesh, setEndpoints };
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
  const HERO_MAX_SEGS = 10;
  const TAIL_LOD_MAX_SEGS = 126;
  const MAX_SEGMENTS = HERO_MAX_SEGS + TAIL_LOD_MAX_SEGS;
  const MIN_SEGMENTS = 30;

  // Dynamic girth & spacing that grow continuously with length!
  let baseRadius = computeWormRadius(100);
  let wormScale = baseRadius * 2.0;
  let segSpacing = wormScale * 0.215;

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
  bodyInstanced.castShadow = true;
  bodyInstanced.receiveShadow = true;
  bodyInstanced.frustumCulled = false;
  bodyInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(bodyInstanced);

  const tailSegGeo = (segmentLodGeometry || segmentGeometry).clone();
  const tailDissolveArr = new Float32Array(TAIL_LOD_MAX_SEGS);
  const tailDissolveAttr = new THREE.InstancedBufferAttribute(tailDissolveArr, 1).setUsage(THREE.DynamicDrawUsage);
  tailSegGeo.setAttribute('aDissolve', tailDissolveAttr);

  const tailLodInstanced = new THREE.InstancedMesh(tailSegGeo, segmentMaterial, TAIL_LOD_MAX_SEGS);
  tailLodInstanced.castShadow = true;
  tailLodInstanced.receiveShadow = true;
  tailLodInstanced.frustumCulled = false;
  tailLodInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(tailLodInstanced);

  // Inner core tube closes inter-segment gaps (no longer casts a skinny mismatched shadow!)
  const coreTube = createSolidCoreTube(64, 10);
  coreTube.mesh.castShadow = false;
  scene.add(coreTube.mesh);

  // Symmetrical 6-petal jaw crown matching round body cross-section seamlessly (zero overhang!)
  const headGroup = new THREE.Group();
  const headMesh = new THREE.Mesh(headGeometry, headMaterial);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headGroup.add(headMesh);

  // Surface footing & forward brow anchor markers (re-scaled dynamically as worm girth grows!)
  const riderFootAnchor = new THREE.Object3D();
  headGroup.add(riderFootAnchor);

  const headAnchorLeftObj = new THREE.Object3D();
  headGroup.add(headAnchorLeftObj);

  const headAnchorRightObj = new THREE.Object3D();
  headGroup.add(headAnchorRightObj);

  const hookGeo = new THREE.TorusGeometry(0.10, 0.03, 6, 10);
  const hookMat = new THREE.MeshStandardMaterial({ color: 0x4b3b2a, roughness: 0.78, metalness: 0.35 });
  const leftHook = new THREE.Mesh(hookGeo, hookMat);
  leftHook.rotation.y = Math.PI / 2;
  const rightHook = new THREE.Mesh(hookGeo, hookMat);
  rightHook.rotation.y = Math.PI / 2;
  headGroup.add(leftHook);
  headGroup.add(rightHook);

  function applyScaleFromLength(len) {
    baseRadius = computeWormRadius(len);
    wormScale = baseRadius * 2.0;
    segSpacing = wormScale * 0.215;
    headMesh.scale.set(wormScale * 1.12, wormScale * 1.10, wormScale * 1.12);
    const headTopLocalY = headMaxLocalY * wormScale * 1.10;
    riderFootAnchor.position.set(0, headTopLocalY * 0.90, -wormScale * 0.18);
    // Anchor grappling hooks embedded SOLIDLY into the worm's thick upper-shoulder armor plates (ZERO floating hooks!)
    headAnchorLeftObj.position.set(-baseRadius * 0.34, headTopLocalY * 0.68, -wormScale * 0.12);
    headAnchorRightObj.position.set(baseRadius * 0.34, headTopLocalY * 0.68, -wormScale * 0.12);
    leftHook.position.copy(headAnchorLeftObj.position);
    rightHook.position.copy(headAnchorRightObj.position);
  }
  applyScaleFromLength(100);

  scene.add(headGroup);

  // Hero Rider: 100% custom procedural skeletal animation on the 41-bone rigged character
  // Matching the reference wide A-frame power stance, dynamic turn weight-shift & rein hauling,
  // deep Surge crouch, Drift carve lean, jump tuck, landing knee-absorption & zero foot sliding!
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

  if (riderAnimatedScene) {
    // Mixamo character faces +Z in rest pose -> rotate 180 deg so rider faces strictly -Z (forward toward worm head!)
    riderModelPivot.rotation.y = Math.PI;
    riderModelPivot.add(riderAnimatedScene);

    // Collect skeleton bones & exact T-pose rest quaternions/positions (NO Mixamo clip needed!)
    riderAnimatedScene.traverse((obj) => {
      if (obj.isBone) {
        const clean = obj.name.replace(/^mixamorig:?/i, '');
        riderBones[clean] = obj;
        riderBoneRestQuat[clean] = obj.quaternion.clone();
        riderBoneRestPos[clean] = obj.position.clone();
      }
    });

    // Normalize skinned character height cleanly to riderHeight (2.45m) with feet at y = 0
    riderAnimatedScene.updateMatrixWorld(true);
    const rBox = new THREE.Box3().setFromObject(riderAnimatedScene);
    const rawH = Math.max(0.001, rBox.max.y - rBox.min.y);
    riderFitScale = riderHeight / rawH;
    riderFootOffsetY = -rBox.min.y * riderFitScale;
    riderAnimatedScene.scale.multiplyScalar(riderFitScale);
    riderAnimatedScene.position.set(0, riderFootOffsetY, 0);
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

  // Exact 2-bone analytic IK scratch vectors (keeps BOTH boots 100% planted & flat on the worm armor!)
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
  const ikPoleL = new THREE.Vector3(-0.22, 0.05, -0.97).normalize();
  const ikPoleR = new THREE.Vector3(0.22, 0.05, -0.97).normalize();

  // Measure exact thigh (L1), shin (L2), rest ankle Y & Hips-parent-to-riderRoot scale once at init
  let legL1 = 0.56;
  let legL2 = 0.52;
  let restAnkleY = 0.16;
  let hipsLocalPerMeter = 1.0;
  if (riderAnimatedScene && riderBones.LeftUpLeg && riderBones.LeftLeg && riderBones.LeftFoot) {
    riderRoot.updateMatrixWorld(true);
    tmpInvRootMat.copy(riderRoot.matrixWorld).invert();
    riderBones.LeftUpLeg.getWorldPosition(ikHipR).applyMatrix4(tmpInvRootMat);
    riderBones.LeftLeg.getWorldPosition(ikKneeR).applyMatrix4(tmpInvRootMat);
    riderBones.LeftFoot.getWorldPosition(ikFootR).applyMatrix4(tmpInvRootMat);
    legL1 = Math.max(0.1, ikHipR.distanceTo(ikKneeR));
    legL2 = Math.max(0.1, ikKneeR.distanceTo(ikFootR));
    restAnkleY = Math.max(0.08, ikFootR.y);
    if (riderBones.Hips && riderBones.Hips.parent) {
      const ws = new THREE.Vector3();
      riderBones.Hips.parent.getWorldScale(ws);
      hipsLocalPerMeter = 1.0 / Math.max(1e-4, ws.y);
    }
  }

  function solveLegIK(upLegName, legName, footName, toeName, footTargetInRoot, kneePoleInRoot, footDirInRoot) {
    const upBone = riderBones[upLegName];
    const legBone = riderBones[legName];
    const footBone = riderBones[footName];
    if (!upBone || !legBone || !footBone) return;

    riderRoot.updateMatrixWorld(true);
    tmpInvRootMat.copy(riderRoot.matrixWorld).invert();
    upBone.getWorldPosition(ikHipR).applyMatrix4(tmpInvRootMat);

    // Vector from hip to planted ankle target (clamped safely inside reachable [|L1-L2|+0.04, L1+L2-0.02])
    ikToFoot.subVectors(footTargetInRoot, ikHipR);
    const rawD = ikToFoot.length();
    const minD = Math.abs(legL1 - legL2) + 0.05;
    const maxD = legL1 + legL2 - 0.025;
    const d = Math.max(minD, Math.min(maxD, rawD));
    ikAxisU.copy(ikToFoot).multiplyScalar(1.0 / Math.max(1e-5, rawD));

    // Law of cosines for exact knee position in the hip-foot-pole plane
    const cosA = Math.max(-1, Math.min(1, (legL1 * legL1 + d * d - legL2 * legL2) / (2 * legL1 * d)));
    const a = legL1 * cosA;
    const h = legL1 * Math.sqrt(Math.max(0, 1 - cosA * cosA));

    // Orthogonalize forward knee pole vector against hip->foot axis
    const poleDot = kneePoleInRoot.dot(ikAxisU);
    ikPoleProj.copy(kneePoleInRoot).addScaledVector(ikAxisU, -poleDot);
    if (ikPoleProj.lengthSq() < 1e-5) ikPoleProj.set(0, 0, -1);
    else ikPoleProj.normalize();

    ikKneeTarget.copy(ikHipR).addScaledVector(ikAxisU, a).addScaledVector(ikPoleProj, h);
    ikThighDir.subVectors(ikKneeTarget, ikHipR).normalize();
    ikShinDir.subVectors(footTargetInRoot, ikKneeTarget).normalize();

    aimBoneShortestArc(upLegName, legName, ikThighDir);
    aimBoneShortestArc(legName, footName, ikShinDir);
    // Mixamo Foot->ToeBase naturally slopes DOWN at ~-39 deg (y = -0.62) when boot sole is 100% FLAT!
    aimBoneShortestArc(footName, toeName, footDirInRoot);
  }

  function pinRiderBootsToArmor() {
    if (!riderAnimatedScene) return;
    riderRoot.updateMatrixWorld(true);
    tmpInvRootMat.copy(riderRoot.matrixWorld).invert();
    let minFootY = Infinity;
    for (let i = 0; i < FOOT_BONE_NAMES.length; i++) {
      const b = riderBones[FOOT_BONE_NAMES[i]];
      if (!b) continue;
      b.getWorldPosition(tmpFootPos).applyMatrix4(tmpInvRootMat);
      if (tmpFootPos.y < minFootY) minFootY = tmpFootPos.y;
    }
    if (Number.isFinite(minFootY)) {
      // Press boot soles firmly onto the armor surface (eliminates the 15-18cm air gap under the boots!)
      riderModelPivot.position.y -= (minFootY + 0.02);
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
   * 100% custom procedural skeletal animation:
   * - Natural, upright-athletic snowboard/surfer power stance (straight back, chest forward, NEVER hunched!)
   * - BOTH boots stay planted firmly on the worm armor at all times (ZERO floating outside foot on Drift!)
   * - Clear front-to-back + left-to-right stance width so both side and behind silhouettes look 100% natural
   * - Dynamic weight-shift & torso lean into turns/Drift while outside leg reaches DOWN to brace on the spine!
   * - Arms reaching cleanly FORWARD (never T-posed!) with slightly bent elbows gripping both taut ropes
   */
  function poseCustomRiderSkeleton(time, bank, surgeF, driftF, flankAmt, tuckAmt, giveAmt, isAir, speed) {
    if (!riderAnimatedScene) return;

    const rush = Math.min(1.0, speed / 46.0);
    // Expressive, fluid full-body surfing kinematics synced to the worm's muscular wave (3.4 rad/s) & slither (3.1 rad/s)!
    const wavePump = Math.sin(time * 3.4 - 0.68);
    const waveDeriv = Math.cos(time * 3.4 - 0.68);
    const slitherSway = Math.sin(time * 3.1 - 0.60);
    const breath = Math.sin(time * 2.4) * 0.045;
    const rumble = rush * (Math.sin(time * 11.4) * 0.55 + Math.sin(time * 17.8 + 0.8) * 0.45) * 0.025;
    const landSquat = Math.max(0, Math.min(0.48, -giveAmt * 1.6));

    // Unified turn/carve signal: > 0 turning RIGHT, < 0 turning LEFT
    const turn = Math.max(-1.25, Math.min(1.25, bank * 0.88 + flankAmt * 0.72));
    const absTurn = Math.abs(turn);
    // Live rhythmic knee-pump & crouch: visibly absorbs every worm undulation, dune bump, Surge & landing!
    const pumpCrouch = (0.5 + 0.5 * wavePump) * (0.14 + surgeF * 0.08);
    const crouch = Math.max(0, Math.min(1.0,
      0.26 + pumpCrouch + surgeF * 0.40 + driftF * 0.28 + absTurn * 0.18 + tuckAmt * 0.28 + landSquat + (isAir ? 0.24 : 0)
    ));

    // 1) Hips: move riderModelPivot directly in riderRoot space (100% guaranteed Y=up, X=right, Z=back!)
    //    Scaled proportionally with riderScaleRatio so larger rider keeps identical athletic knee-pump & stance!
    const foreAftShift = Math.sin(time * 2.8) * 0.10 * riderScaleRatio;
    const kneePumpDrop = (0.5 + 0.5 * wavePump) * 0.18 * riderScaleRatio;
    const hipDrop = Math.min(0.46 * riderScaleRatio, (0.16 + surgeF * 0.16 + driftF * 0.12 + landSquat * 0.16 + (isAir ? 0.10 : 0)) * riderScaleRatio + kneePumpDrop);
    const hipShiftX = (turn * 0.22 + slitherSway * 0.12) * riderScaleRatio;
    const hipShiftZ = -foreAftShift + surgeF * 0.05 * riderScaleRatio;

    if (riderBones.Hips && riderBoneRestPos.Hips) {
      riderBones.Hips.position.copy(riderBoneRestPos.Hips);
    }
    riderModelPivot.position.set(hipShiftX, -hipDrop, hipShiftZ);
    riderAnimatedScene.position.set(0, riderFootOffsetY, 0);
    riderRoot.updateMatrixWorld(true);
    const hipPitch = 0.15 + crouch * 0.16 + waveDeriv * 0.06 + rumble;
    const hipYaw = -turn * 0.18 + slitherSway * 0.09;
    const hipRoll = turn * 0.14 + slitherSway * 0.08;
    applyBoneLocalDelta('Hips', hipPitch, hipYaw, hipRoll);

    // 2) Spine chain: fluid counter-balancing upper body (straight athletic back, lively shoulder rock & breathing!)
    const spinePitch = 0.03 + surgeF * 0.065 + waveDeriv * 0.04 + breath * 0.55;
    const spineYaw = -turn * 0.12 - slitherSway * 0.06;
    const spineRoll = turn * 0.08 - slitherSway * 0.045;
    applyBoneLocalDelta('Spine', spinePitch, spineYaw, spineRoll);
    applyBoneLocalDelta('Spine1', spinePitch * 0.95, spineYaw * 1.05, spineRoll * 1.05);
    applyBoneLocalDelta('Spine2', spinePitch * 0.8 + breath, spineYaw * 1.15, spineRoll * 0.9);

    // 3) Neck & Head: gyro-stabilized looking ahead over the dunes + active look-into-turn!
    const headCounterPitch = -(0.18 + crouch * 0.20 + surgeF * 0.12 + waveDeriv * 0.09);
    const headLookYaw = -turn * 0.34 - slitherSway * 0.08;
    const headCounterRoll = -turn * 0.18 - slitherSway * 0.07;
    applyBoneLocalDelta('Neck', headCounterPitch * 0.45, headLookYaw * 0.45, headCounterRoll * 0.45);
    applyBoneLocalDelta('Head', headCounterPitch * 0.55, headLookYaw * 0.55, headCounterRoll * 0.55);

    // 4) EXACT 2-BONE ANALYTIC LEG IK:
    //    - Wider dynamic athletic stance (widens visibly on Surge & turns so both legs read clearly from behind!)
    //    - BOTH flat boots stay locked on segment[2]'s exact armor surface while knees visibly pump & shift weight!
    const stanceW = (0.34 + absTurn * 0.06 + surgeF * 0.05) * riderScaleRatio;
    const stepShift = Math.sin(time * 2.8) * 0.04 * riderScaleRatio;
    ikTargetL.set(-stanceW, restAnkleY, -0.18 * riderScaleRatio + stepShift);
    ikTargetR.set(stanceW, restAnkleY, 0.16 * riderScaleRatio - stepShift);
    // Boot sole 100% flat horizontal (Mixamo ankle->toe slopes down at y = -0.62 when sole is flat!)
    vFootL.set(-0.14, -0.62, -0.77).normalize();
    vFootR.set(0.18, -0.62, -0.76).normalize();
    solveLegIK('LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', ikTargetL, ikPoleL, vFootL);
    solveLegIK('RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase', ikTargetR, ikPoleR, vFootR);

    // 5) Shoulders & Arms: actively work the reins with rhythmic tug/flex + hauling back into turns!
    if (riderBones.LeftShoulder && riderBoneRestQuat.LeftShoulder) {
      riderBones.LeftShoulder.quaternion.copy(riderBoneRestQuat.LeftShoulder);
      riderBones.LeftShoulder.updateMatrixWorld(true);
    }
    if (riderBones.RightShoulder && riderBoneRestQuat.RightShoulder) {
      riderBones.RightShoulder.quaternion.copy(riderBoneRestQuat.RightShoulder);
      riderBones.RightShoulder.updateMatrixWorld(true);
    }

    const reinPump = wavePump * 0.06;
    const haulL = Math.max(0, -turn) * 0.36 + surgeF * 0.10 + Math.max(0, -slitherSway) * 0.07;
    const haulR = Math.max(0, turn) * 0.36 + surgeF * 0.10 + Math.max(0, slitherSway) * 0.07;

    vArmL.set(-0.24 - haulL * 0.10, -0.56 - crouch * 0.06 + reinPump, -0.78 + haulL * 0.30).normalize();
    vForeL.set(-0.10, -0.18 - crouch * 0.05 - reinPump * 0.6, -0.97).normalize();
    vArmR.set(0.24 + haulR * 0.10, -0.56 - crouch * 0.06 + reinPump, -0.78 + haulR * 0.30).normalize();
    vForeR.set(0.10, -0.18 - crouch * 0.05 - reinPump * 0.6, -0.97).normalize();

    aimBoneShortestArc('LeftArm', 'LeftForeArm', vArmL);
    aimBoneShortestArc('LeftForeArm', 'LeftHand', vForeL);
    aimBoneShortestArc('RightArm', 'RightForeArm', vArmR);
    aimBoneShortestArc('RightForeArm', 'RightHand', vForeR);

    if (riderBones.LeftHand && riderBoneRestQuat.LeftHand) {
      riderBones.LeftHand.quaternion.copy(riderBoneRestQuat.LeftHand);
      riderBones.LeftHand.updateMatrixWorld(true);
    }
    if (riderBones.RightHand && riderBoneRestQuat.RightHand) {
      riderBones.RightHand.quaternion.copy(riderBoneRestQuat.RightHand);
      riderBones.RightHand.updateMatrixWorld(true);
    }
  }

  // Exact reference xF 2nd-order spring-damper surfer rider kinematics (flank-hang + whip tug + held + give + tuck!)
  const riderAnim = {
    dir: 1,
    at: 0,
    atVel: 0,
    tug: 0,
    tugVel: 0,
    held: 0,
    tuck: 0,
    crouch: 0,
    give: 0,
    smoothY: null,
    wind: 0.4,
    driftProgress: 0,
  };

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

  // World-space living wind-whipped sagging ropes (18 segs for smooth dynamic waves & taut snap!)
  const leftRope = createSaggingRope(0.026, 18, 5);
  const rightRope = createSaggingRope(0.026, 18, 5);
  scene.add(leftRope.mesh);
  scene.add(rightRope.mesh);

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

  // Exact 1.000m-spaced O(1) Ring-Buffer 3D Spine (1-to-1 Ep architecture!):
  // Every ring entry is interpolated to EXACTLY 1.000m arc-length spacing -> O(1) direct index lookup,
  // zero binary search, zero irregular step spacing jitter, zero GC!
  const TRAIL_CAP = 512;
  const TRAIL_MASK = TRAIL_CAP - 1;
  const trX = new Float32Array(TRAIL_CAP);
  const trY = new Float32Array(TRAIL_CAP);
  const trZ = new Float32Array(TRAIL_CAP);
  let trHead = 0;   // index of newest 1m spine point
  let trCount = 0;  // number of valid points (<= TRAIL_CAP)
  let trAcc = 0;    // distance traveled since last 1.000m push, in [0..1)

  function pushExactTrailPoint(x, y, z) {
    const nextIdx = trCount === 0 ? 0 : (trHead + 1) & TRAIL_MASK;
    trX[nextIdx] = x;
    trY[nextIdx] = y;
    trZ[nextIdx] = z;
    trHead = nextIdx;
    if (trCount < TRAIL_CAP) trCount++;
  }

  function seedTrail(startX, startZ, startHeading, forLen = startLength) {
    const neededMeters = Math.max(260, Math.ceil(forLen * 0.95 + 70));
    const seedSteps = Math.min(TRAIL_CAP - 2, neededMeters);
    const xs = new Float32Array(seedSteps);
    const ys = new Float32Array(seedSteps);
    const zs = new Float32Array(seedSteps);
    let sx = startX;
    let sz = startZ;
    let sh = startHeading;
    for (let i = 0; i < seedSteps; i++) {
      xs[i] = sx;
      ys[i] = sampleRideHeight(sx, sz, sh);
      zs[i] = sz;
      sh += Math.sin(i * 0.048) * 0.045;
      sx -= Math.sin(sh) * 1.0;
      sz += Math.cos(sh) * 1.0;
    }
    trHead = 0;
    trCount = 0;
    trAcc = 0;
    for (let i = seedSteps - 1; i >= 0; i--) {
      pushExactTrailPoint(xs[i], ys[i], zs[i]);
    }
  }
  seedTrail(state.x, state.z, state.heading, startLength);

  function sampleTrail(dist, outVec) {
    if (trCount === 0) return outVec.set(state.x, state.surfaceY, state.z);
    if (dist <= 0) return outVec.set(state.x, state.surfaceY, state.z);
    if (dist <= trAcc && trAcc > 1e-6) {
      const f = dist / trAcc;
      return outVec.set(
        state.x + (trX[trHead] - state.x) * f,
        state.surfaceY + (trY[trHead] - state.surfaceY) * f,
        state.z + (trZ[trHead] - state.z) * f
      );
    }
    const u = dist - trAcc;
    const maxK = trCount - 1;
    if (u >= maxK) {
      const oldIdx = (trHead - maxK) & TRAIL_MASK;
      return outVec.set(trX[oldIdx], trY[oldIdx], trZ[oldIdx]);
    }
    const k = Math.floor(u);
    const f = u - k;
    const idxA = (trHead - k) & TRAIL_MASK;
    const idxB = (trHead - k - 1) & TRAIL_MASK;
    return outVec.set(
      trX[idxA] + (trX[idxB] - trX[idxA]) * f,
      trY[idxA] + (trY[idxB] - trY[idxA]) * f,
      trZ[idxA] + (trZ[idxB] - trZ[idxA]) * f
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

  function updateVisuals(time, steer, dt = 0) {
    if (!state.alive) {
      headGroup.visible = false;
      bodyInstanced.visible = false;
      tailLodInstanced.visible = false;
      coreTube.mesh.visible = false;
      riderRoot.visible = false;
      leftRope.mesh.visible = false;
      rightRope.mesh.visible = false;
      wake.mesh.visible = false;
      return;
    }
    headGroup.visible = true;
    bodyInstanced.visible = true;
    tailLodInstanced.visible = true;
    coreTube.mesh.visible = true;
    riderRoot.visible = true;
    leftRope.mesh.visible = true;
    rightRope.mesh.visible = true;
    // Replaced flat floating wake ribbon with real 3D physical sand carving in terrain.js!
    wake.mesh.visible = false;

    const activeSegCount = state.segmentCount;
    const heroCount = Math.min(HERO_MAX_SEGS, activeSegCount);
    const lodCount = Math.max(0, activeSegCount - HERO_MAX_SEGS);
    bodyInstanced.count = heroCount;
    tailLodInstanced.count = lodCount;
    const activeBodyLen = activeSegCount * segSpacing;

    const headGround = getTerrainHeight(state.x, state.z);
    const vx = Math.sin(state.heading);
    const vz = -Math.cos(state.heading);
    const aheadProbe = 3.8;
    const aheadGround = getTerrainHeight(state.x + vx * aheadProbe, state.z + vz * aheadProbe);
    const terrainSlope = (aheadGround - headGround) / aheadProbe;
    // Identical Y offset as segment[0] + subtle rhythmic muscular plowing nod!
    const plowWave = Math.sin(time * 3.8) * (0.20 + state.surgeFactor * 0.14);
    state.y = state.surfaceY + wormScale * 0.35 + plowWave;
    state.position.set(state.x, state.y, state.z);

    // Orient head strictly along 3D instantaneous velocity vector + smooth arch pitch when climbing over own body!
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
      pitchSlope = terrainSlope * 0.72 + state.surgeFactor * 0.08 + Math.cos(time * 3.8) * 0.035;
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

    // Instanced body segments FIRST so we capture segment[2]'s EXACT 3D world transform (wave, pulse, slither, slope, roll)
    // and weld the rider directly onto segment[2]'s armor surface -> ZERO floating above or sinking into the worm!
    seg2Scale.set(1, 1, 1);
    let curDist = segSpacing * 0.18;
    const denomSeg = Math.max(1, activeSegCount - 1);
    for (let i = 0; i < activeSegCount; i++) {
      const t = i / denomSeg;
      const { scale: tailScale, sinkExtra } = computeProfileByT(t);
      const stepNow = segSpacing * (0.28 + 0.72 * tailScale);
      if (i > 0) curDist += stepNow;

      const tangentHalfSpan = Math.max(1.0, stepNow * 0.95);
      sampleTrail(curDist, tmpPos);
      sampleTrail(Math.max(0, curDist - tangentHalfSpan), tmpPrev);
      sampleTrail(curDist + tangentHalfSpan, tmpNext);

      const waveAmp = (0.30 + state.surgeFactor * 0.20) * (0.45 + 0.55 * tailScale);
      const wave = Math.sin(time * 3.4 - i * 0.34) * waveAmp;
      const yCur = tmpPos.y + wormScale * tailScale * 0.35 - sinkExtra + wave;
      const yPrev = tmpPrev.y + wormScale * tailScale * 0.35 - sinkExtra;
      const yNext = tmpNext.y + wormScale * tailScale * 0.35 - sinkExtra;

      tmpForward.set(tmpPrev.x - tmpNext.x, yPrev - yNext, tmpPrev.z - tmpNext.z);
      if (tmpForward.lengthSq() < 1e-6) tmpForward.set(0, 0, -1);
      else tmpForward.normalize();

      getTerrainNormal(tmpPos.x, tmpPos.z, tmpNormal);
      tmpUp.copy(tmpNormal).lerp(upVec, 0.58).normalize();
      tmpSide.crossVectors(tmpForward, tmpUp).normalize();
      tmpUp.crossVectors(tmpSide, tmpForward).normalize();

      // Subtle living serpentine lateral slither (zero at i=0 so head weld stays 100% locked!)
      const slitherEnv = Math.min(1, i / 5.0) * (1.0 - t * 0.55);
      const latSway = Math.sin(time * 3.1 - i * 0.30) * (0.34 + state.surgeFactor * 0.22) * slitherEnv;
      tmpPos.x += tmpSide.x * latSway;
      tmpPos.z += tmpSide.z * latSway;

      tmpNegForward.copy(tmpForward).negate();
      tmpLookMat.makeBasis(tmpSide, tmpUp, tmpNegForward);
      tmpQuat.setFromRotationMatrix(tmpLookMat);
      // Progressive muscular bank rolling down the body during turns & Drift!
      const segRoll = state.bank * (0.24 + state.driftFactor * 0.24) * Math.exp(-i * 0.065);
      rollQuat.setFromAxisAngle(zAxis, segRoll);
      tmpQuat.multiply(rollQuat);

      tmpPos.y = yCur;
      // Traveling peristaltic muscular pulse down the armor rings!
      const pulse = 1.0 + Math.sin(time * 5.2 - i * 0.45) * (0.042 + state.surgeFactor * 0.032);
      const s = wormScale * tailScale;
      tmpScale.set(s * 1.12 * pulse, s * 1.06 * pulse, s * 1.16);
      if (i === 2) {
        seg2Pos.copy(tmpPos);
        seg2Quat.copy(tmpQuat);
        seg2Scale.copy(tmpScale);
      }
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      if (i < HERO_MAX_SEGS) {
        bodyInstanced.setMatrixAt(i, tmpMat);
      } else {
        tailLodInstanced.setMatrixAt(i - HERO_MAX_SEGS, tmpMat);
      }
    }
    bodyInstanced.instanceMatrix.needsUpdate = true;
    tailLodInstanced.instanceMatrix.needsUpdate = true;

    coreTube.update(sampleTrail, curDist, baseRadius, time, computeProfileByT);

    // Hide rider & ropes cleanly whenever the worm is buried underground so the rider NEVER pokes through the sand!
    const riderVisible = state.diveDepth < 2.8;
    riderRoot.visible = riderVisible;
    leftRope.mesh.visible = riderVisible;
    rightRope.mesh.visible = riderVisible;

    if (riderVisible) {
      // Weld riderRoot DIRECTLY onto segment[2]'s exact 3D armor ring surface (same wave, pulse, slither, slope & roll!)
      // Guarantees ZERO floating above armor and ZERO sinking into armor on hills, jumps, Drift & Surge!
      const flankAmt = riderAnim.dir * Math.min(1.05, riderAnim.at);
      const flankRad = flankAmt * (15.0 * Math.PI / 180.0)
                     + state.bank * (1.0 - Math.min(1, riderAnim.at) * 0.85) * (5.0 * Math.PI / 180.0);
      const cosPhi = Math.cos(flankRad);
      const sinPhi = Math.sin(flankRad);

      const seg2TopY = segTopLocalY * seg2Scale.y * 0.93;
      const seg2LatR = seg2Scale.x * 0.45;
      tmpPos.set(
        sinPhi * seg2LatR,
        seg2TopY * (0.50 + 0.50 * cosPhi),
        0
      ).applyQuaternion(seg2Quat).add(seg2Pos);

      riderRoot.position.copy(tmpPos);
      // Align riderRoot directly to segment[2]'s exact surface normal rotated by flankRad around spine forward axis!
      rollQuat.setFromAxisAngle(zAxis, -flankRad);
      riderRoot.quaternion.copy(seg2Quat).multiply(rollQuat);

      // 100% custom procedural skeletal animation with exact 2-bone leg IK
      riderRoot.updateMatrixWorld(true);
      poseCustomRiderSkeleton(
        time,
        state.bank,
        state.surgeFactor,
        state.driftFactor,
        flankAmt,
        riderAnim.tuck,
        riderAnim.give,
        state.isAirborne,
        state.speed
      );

      // Pin lowest boot sole flush onto segment[2]'s exact armor surface (+0.02m -> zero clipping, zero floating!)
      pinRiderBootsToArmor();

      // Independent per-side rope tension & living wind-whip physics:
      const speedNorm = Math.min(1.4, state.speed / 42.0);
      const baseSag = Math.max(0.05, 0.32 - state.surgeFactor * 0.22 - Math.abs(flankAmt) * 0.14 - (state.isAirborne ? 0.12 : 0));
      const pullDir = flankAmt * 0.95 + riderAnim.tug * 0.45;
      const leftSag = Math.max(0.02, baseSag - Math.max(0, pullDir) * 0.24 + Math.max(0, -pullDir) * 0.18);
      const rightSag = Math.max(0.02, baseSag - Math.max(0, -pullDir) * 0.24 + Math.max(0, pullDir) * 0.18);
      const leftTension = Math.max(0.15, Math.min(1.0, 0.35 + state.surgeFactor * 0.45 + Math.max(0, pullDir) * 0.55));
      const rightTension = Math.max(0.15, Math.min(1.0, 0.35 + state.surgeFactor * 0.45 + Math.max(0, -pullDir) * 0.55));

      riderRoot.getWorldQuaternion(tmpRootWorldQuat);
      tmpHandTip.set(0, -0.02, -0.07).applyQuaternion(tmpRootWorldQuat);

      if (riderBones.LeftHand) {
        riderBones.LeftHand.getWorldPosition(tmpHandW).add(tmpHandTip);
      } else {
        leftHandAnchor.getWorldPosition(tmpHandW);
      }
      headAnchorLeftObj.getWorldPosition(tmpAnchorW);
      leftRope.setEndpoints(tmpHandW, tmpAnchorW, leftSag, time, speedNorm, leftTension, -1, state.bank);

      if (riderBones.RightHand) {
        riderBones.RightHand.getWorldPosition(tmpHandW).add(tmpHandTip);
      } else {
        rightHandAnchor.getWorldPosition(tmpHandW);
      }
      headAnchorRightObj.getWorldPosition(tmpAnchorW);
      rightRope.setEndpoints(tmpHandW, tmpAnchorW, rightSag, time, speedNorm, rightTension, 1, state.bank);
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
    // Ensure exact-1m ring buffer has enough trail arc length for the full colossal body
    const neededLen = state.segmentCount * segSpacing + 45;
    const currentLen = Math.max(0, trCount - 1) + trAcc;
    if (currentLen < neededLen) {
      seedTrail(state.x, state.z, state.heading, clamped);
    }
    updateVisuals(0, 0);
  }

  function reset(x = 0, z = 0, heading = 0.16, len = 100) {
    applyScaleFromLength(len);
    state.x = x;
    state.z = z;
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
    // Hide rider, ropes & dark inner core immediately so glowing molten-cracking plates crumble cleanly!
    riderRoot.visible = false;
    leftRope.mesh.visible = false;
    rightRope.mesh.visible = false;
    coreTube.mesh.visible = false;
    wake.mesh.visible = false;
    headGroup.visible = true;
    bodyInstanced.visible = true;
    tailLodInstanced.visible = true;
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

  function getBodySamples(outArr = []) {
    outArr.length = 0;
    if (!state.alive) return outArr;
    const activeSegCount = state.segmentCount;
    const step = 2;
    for (let i = 2; i < activeSegCount - 2; i += step) {
      const t = i / Math.max(1, activeSegCount - 1);
      const { scale: tailScale } = computeProfileByT(t);
      const dist = (i + 0.38) * segSpacing + wormScale * 0.05;
      sampleTrail(dist, tmpSamplePt);
      // Skip segments physically buried beneath the desert sand!
      if (tmpSamplePt.y < getTerrainHeight(tmpSamplePt.x, tmpSamplePt.z) - 1.6) continue;
      outArr.push({ x: tmpSamplePt.x, z: tmpSamplePt.z, radius: baseRadius * tailScale * 0.90 });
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
    // Drift (Shift): lasts 5.0s at full charge, recharges in 5.0s (locks out on empty until 20% recharged!)
    const wantDrift = Boolean(options.drifting);
    if (wantDrift && !state.driftLocked && state.driftEnergy > 0.02) {
      state.driftActive = true;
      state.driftEnergy = Math.max(0, state.driftEnergy - dt / 5.0);
      if (state.driftEnergy <= 0.005) state.driftLocked = true;
    } else {
      state.driftActive = false;
      state.driftEnergy = Math.min(1, state.driftEnergy + dt / 5.0);
      if (state.driftLocked && state.driftEnergy >= 0.20) state.driftLocked = false;
    }
    state.driftFactor += ((state.driftActive ? 1 : 0) - state.driftFactor) * (1 - Math.exp(-10.0 * dt));

    // Surge charge: lasts 4.5s at full charge, recharges in 10.0s (locks out on empty until 25% recharged!)
    if (state.surgeLocked && state.surgeCharge >= 0.25) state.surgeLocked = false;
    const canSurge = surging && !state.driftActive && !state.surgeLocked && state.length > 52 && state.surgeCharge > 0.01 && !options.disableSurgeDrain;
    const effectiveSurge = options.disableSurgeDrain ? surging : canSurge;
    state.isSurgingActive = effectiveSurge;
    if (effectiveSurge) {
      state.surgeCharge = Math.max(0, state.surgeCharge - dt / 4.5);
      if (state.surgeCharge <= 0.005) state.surgeLocked = true;
    } else {
      state.surgeCharge = Math.min(1, state.surgeCharge + dt / 10.0);
    }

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
          options.onSurgeDrop(tailPt.x, tailPt.z, 4.0);
        }
      }
    } else {
      surgeDropAccum = 0;
    }

    const baseSpeed = 36;
    const surgeSpeed = 62;

    // Dive energy: lasts 5.0s underground, recharges in 5.0s (min 20% to re-engage, 0.4s min hold)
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
      if (state.diveEnergy <= 0 || (!wantDive && state.diveTimer > 0.4)) {
        state.diveActive = false;
      }
    } else {
      state.diveEnergy = Math.min(1, state.diveEnergy + dt / 5.0);
      if (wantDive && !state.diveLatch && !state.isAirborne && state.sink <= 0.08 && state.diveEnergy >= 0.20) {
        state.diveActive = true;
        state.diveLatch = true;
        state.diveTimer = 0;
      }
    }
    state.diveLocked = !state.diveActive && state.diveEnergy < 0.20;
    // 1-shot dramatic twin-curtain plunge splash on Dive entry (ref_dive_seq Frame 4!)
    if (state.diveActive && !wasDiving) {
      const gNow = getTerrainHeight(state.x, state.z);
      const rs = Math.max(1.0, baseRadius / 3.6);
      if (sandParticles) {
        sandParticles.spawnBurst(state.x, gNow, state.z, 1.15, rs, 24);
      } else {
        sandSpray.spawnSideSpray(state.x, gNow, state.z, state.heading, state.speed * 0.9, baseRadius, 18, 1.35, 0);
        dustPlume.spawnBurst(state.x, gNow, state.z, 22, 1.15 * rs);
      }
      if (options.onImpact) options.onImpact(0.55);
    }

    // Exact 1-to-1 Ep smooth speed & angular turn inertia (damp = 2.6 for speed, 9/20 for turn!)
    const targetSpeed = baseSpeed + (surgeSpeed - baseSpeed) * state.surgeFactor + (state.diveActive ? 7.5 : 0) - state.driftFactor * 3.5;
    state.speed += (targetSpeed - state.speed) * (1 - Math.exp(-2.6 * dt));

    const TWO_PI = Math.PI * 2;
    const wrapA = (a) => ((((a + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
    const sstep = (e0, e1, v) => {
      const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    const sizeTurnScale = 1.0 - 0.14 * sstep(4.0, 8.0, baseRadius);
    // Smooth, weighty normal steering (1.48 rad/s), while Shift (Drift) still carves sharp turns (~3.33 rad/s)!
    const maxTurnRate = (1.48 - state.surgeFactor * 0.18) * (1.0 + state.driftFactor * 1.25) * sizeTurnScale;

    let desiredTurn = 0;
    if (typeof options.targetHeading === 'number') {
      const diff = wrapA(options.targetHeading - state.heading);
      desiredTurn = Math.max(-maxTurnRate, Math.min(maxTurnRate, diff * 4.2));
    } else {
      desiredTurn = Math.max(-1, Math.min(1, steer)) * maxTurnRate;
    }

    // Smooth responsive turn inertia (normal = 11.5 for fluid weight; Drift = 9.0 for sweeping carves)
    const turnDamp = state.driftActive ? 9.0 : 11.5;
    state.turnRate += (desiredTurn - state.turnRate) * (1 - Math.exp(-turnDamp * dt));
    if (state.isAirborne) {
      state.turnRate *= Math.pow(0.92, Math.min(1, dt * 20));
    }
    state.heading = wrapA(state.heading + state.turnRate * dt);

    // Gentle optional external steering bias (e.g. sandstorm arena turn-back)
    if (options.turnBias) {
      state.heading = wrapA(state.heading + options.turnBias * dt);
    }

    const appliedTurnNorm = Math.max(-1, Math.min(1, state.turnRate / Math.max(0.5, maxTurnRate)));
    state.bank += (appliedTurnNorm - state.bank) * (1 - Math.exp(-8.5 * dt));

    // Exact reference xF 2nd-order spring-damper surfer kinematics (120 Hz sub-stepped for crisp spring snap!)
    const wantSlide = state.driftActive && Math.abs(state.bank) > 0.14;
    const steerDir = state.bank >= 0 ? 1 : -1;
    if (wantSlide) {
      riderAnim.driftProgress = Math.min(1, riderAnim.driftProgress + dt * 2.2);
    } else {
      riderAnim.driftProgress = Math.max(0, riderAnim.driftProgress - dt * 3.0);
    }
    if (riderAnim.dir !== steerDir && riderAnim.at < 0.02) {
      riderAnim.dir = steerDir;
      riderAnim.at = 0;
      riderAnim.atVel = 0;
    }
    const targetAt = (riderAnim.dir === steerDir)
      ? (wantSlide ? sstep(0, 0.86, Math.min(1, state.driftFactor * 1.15)) : sstep(0.22, 1.0, state.driftFactor))
      : 0;
    const entryKick = (wantSlide && riderAnim.dir === steerDir)
      ? 1.9 * sstep(0, 0.06, riderAnim.driftProgress) * (1 - sstep(0.12, 0.30, riderAnim.driftProgress))
      : 0;
    const targetTug = state.bank - riderAnim.dir * entryKick;

    const pF = 12.5;
    const mF = 0.70;
    const hF = 10.5;
    const gF = 0.42;
    const subStep = 1 / 120;
    for (let rem = Math.min(dt, 0.08); rem > 1e-6; rem -= subStep) {
      const hDt = Math.min(rem, subStep);
      riderAnim.atVel += (pF * pF * (targetAt - riderAnim.at) - 2 * mF * pF * riderAnim.atVel) * hDt;
      riderAnim.at += riderAnim.atVel * hDt;
      if (riderAnim.at < 0) {
        riderAnim.tugVel += riderAnim.dir * riderAnim.atVel * 2.0;
        riderAnim.at = 0;
        riderAnim.atVel = 0;
      }
      riderAnim.tugVel += (hF * hF * (targetTug - riderAnim.tug) - 2 * gF * hF * riderAnim.tugVel) * hDt;
      riderAnim.tug = Math.max(-1.25, Math.min(1.25, riderAnim.tug + riderAnim.tugVel * hDt));
    }

    riderAnim.held = (wantSlide && riderAnim.at > 0.82)
      ? riderAnim.held + dt
      : riderAnim.held * Math.exp(-6.0 * dt);

    const targetCrouch = Math.min(1.0, state.surgeFactor * 0.78 + riderAnim.at * 0.55 + Math.abs(riderAnim.tug) * 0.25);
    riderAnim.crouch += (targetCrouch - riderAnim.crouch) * (1 - Math.exp(-8.5 * dt));

    const targetTuck = Math.max(sstep(0, 0.6, state.sink), state.isAirborne ? 0.50 * (1 - sstep(0, 0.5, state.surgeFactor)) : 0);
    riderAnim.tuck += (targetTuck - riderAnim.tuck) * (1 - Math.exp(-8.0 * dt));

    if (riderAnim.smoothY === null || Math.abs(riderAnim.smoothY - state.surfaceY) > 6) {
      riderAnim.smoothY = state.surfaceY;
    } else {
      riderAnim.smoothY += (state.surfaceY - riderAnim.smoothY) * (1 - Math.exp(-7.0 * dt));
    }
    const targetGive = Math.max(-0.18, Math.min(0.14, (riderAnim.smoothY - state.surfaceY) * 0.35));
    riderAnim.give += (targetGive - riderAnim.give) * (1 - Math.exp(-14.0 * dt));

    const stormW = options.stormLevel || 0;
    const targetWind = Math.min(2.4, (state.speed / 34) * 0.72 + state.surgeFactor * 0.85 + riderAnim.at * 0.55 + stormW * 1.25);
    riderAnim.wind += (targetWind - riderAnim.wind) * (1 - Math.exp(-6.0 * dt));

    // Smooth critically-damped 2nd-order spring-damper vertical physics + trajectory-checked dune-crest jumps + exact 1.000m spine!
    const fwdX = Math.sin(state.heading);
    const fwdZ = -Math.cos(state.heading);

    // Smooth dive sink ramp [0..1] (0.45s down, 0.50s up)
    state.sink = Math.max(0, Math.min(1, state.sink + (state.diveActive ? dt / 0.45 : -dt / 0.50)));
    const smoothSink = state.sink * state.sink * (3 - 2 * state.sink);
    const sinkTargetDepth = smoothSink * (baseRadius + 10.5);
    state.diveDepth = sinkTargetDepth;

    // Exact Arrakeen Ep.climb() + solid lateral self-push when circling parallel alongside own flank:
    // - Crossing at an angle -> smoothly arches UP 1.75*R and climbs right OVER own back
    // - Circling parallel into own flank -> gently pushes head outward along own side (NEVER clips texture-into-texture!)
    let targetLift = 0;
    let pushX = 0;
    let pushZ = 0;
    if (!state.isAirborne && state.sink <= 0.04) {
      const probeX = state.x + fwdX * baseRadius;
      const probeZ = state.z + fwdZ * baseRadius;
      const minSelfDist = baseRadius * 5.2;
      const activeBodyLen = state.segmentCount * segSpacing;
      const maxCheckGap = baseRadius * 1.45;
      let minGap = maxCheckGap;
      let bestFound = false;
      let bestCrossCos = 1.0;

      // Also track deepest parallel flank overlap right at the head so circling slides smoothly along the outside!
      let maxPen = 0;
      let penNx = 0;
      let penNz = 0;

      for (let s = minSelfDist; s <= activeBodyLen; s += 2.0) {
        sampleTrail(s, tmpPos);
        const segGround = getTerrainHeight(tmpPos.x, tmpPos.z);
        if (tmpPos.y < segGround - 1.5) continue;
        const tSeg = s / Math.max(1, activeBodyLen);
        const { scale: tailScale } = computeProfileByT(tSeg);
        const segR = baseRadius * tailScale;

        // Tangent along own body at s
        sampleTrail(Math.max(0, s - 2.0), tmpPrev);
        sampleTrail(s + 2.0, tmpNext);
        const tx = tmpPrev.x - tmpNext.x;
        const tz = tmpPrev.z - tmpNext.z;
        const tLen = Math.hypot(tx, tz) || 1;
        const cosCross = Math.abs((fwdX * tx + fwdZ * tz) / tLen);

        // 1) Climb-over check (only over grounded segments!)
        if (s >= baseRadius * 6.5 && tmpPos.y <= segGround + baseRadius * 0.70) {
          const gap = Math.hypot(probeX - tmpPos.x, probeZ - tmpPos.z) - segR;
          if (gap < minGap) {
            minGap = gap;
            bestCrossCos = cosCross;
            bestFound = true;
          }
        }

        // 2) Solid lateral flank slide-off when circling parallel into own side (prevents texture-in-texture merging!)
        const minSep = segR + baseRadius * 1.04;
        const dxH = state.x - tmpPos.x;
        const dzH = state.z - tmpPos.z;
        const distH = Math.hypot(dxH, dzH);
        const dyH = Math.abs(state.surfaceY - tmpPos.y);
        if (distH < minSep && dyH < baseRadius * 1.25 && (cosCross >= 0.55 || state.liftTime > 0.90)) {
          const pen = minSep - distH;
          if (pen > maxPen) {
            maxPen = pen;
            if (distH > 0.05) {
              penNx = dxH / distH;
              penNz = dzH / distH;
            } else {
              // Fallback outward right normal
              penNx = Math.cos(state.heading);
              penNz = Math.sin(state.heading);
            }
          }
        }
      }

      if (bestFound && minGap < maxCheckGap) {
        const crossMask = 1.0 - sstep(0.56, 0.84, bestCrossCos);
        if (crossMask > 0.05) {
          const gFrac = Math.max(0, Math.min(1, minGap / maxCheckGap));
          const gSmooth = gFrac * gFrac * (3 - 2 * gFrac);
          const holdFade = 1.0 - sstep(0.95, 1.45, state.liftTime);
          targetLift = 1.75 * baseRadius * (1.0 - gSmooth) * crossMask * holdFade;
        }
      }

      if (maxPen > 0.01 && targetLift < baseRadius * 0.65) {
        const stepPush = Math.min(maxPen * 0.85, 34.0 * dt);
        pushX = penNx * stepPush;
        pushZ = penNz * stepPush;
        // Gently nudge heading away from the penetrated flank so the worm spirals smoothly outside its own coil!
        const intoWall = -(fwdX * penNx + fwdZ * penNz);
        if (intoWall > 0.02) {
          const crossSide = fwdX * penNz - fwdZ * penNx;
          const steerSign = crossSide >= 0 ? -1 : 1;
          state.heading = wrapA(state.heading + steerSign * intoWall * 1.65 * dt);
        }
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
          const massScale = 1.0 - 0.10 * sstep(3.6, 6.2, baseRadius);
          state.vy = launchVy * massScale;
          const rScale = Math.max(1.0, baseRadius / 3.6);
          if (sandParticles) {
            sandParticles.spawnBurst(state.x, getTerrainHeight(state.x, state.z), state.z, 1.4, rScale, 34);
          } else {
            dustPlume.spawnBurst(state.x, getTerrainHeight(state.x, state.z), state.z, 36, 1.45 * rScale);
            sandSpray.spawnFountain(state.x, getTerrainHeight(state.x, state.z), state.z, 54, 1.45, rScale);
          }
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
      const prevY = state.surfaceY;

      if (state.isAirborne) {
        state.vy -= 30.0 * subDt;
        state.surfaceY += state.vy * subDt;
        const landRide = sampleRideHeight(state.x, state.z, state.heading);
        if (state.vy < 0 && state.surfaceY <= landRide) {
          const impactPower = Math.min(1.6, Math.abs(state.vy) / 14.0);
          state.surfaceY = landRide;
          state.isAirborne = false;
          // Exact Ep.land(): cushioned spring slam retains gentle downward compression!
          state.vy = Math.max(state.vy, -8.0);
          const gH = getTerrainHeight(state.x, state.z);
          const rScale = Math.max(1.0, baseRadius / 3.6);
          if (sandParticles) {
            sandParticles.spawnBurst(state.x, gH, state.z, 1.05 + impactPower * 0.45, rScale, Math.round(32 * impactPower));
          } else {
            dustPlume.spawnBurst(state.x, gH, state.z, Math.round(34 * impactPower), (1.05 + impactPower * 0.45) * rScale);
            sandSpray.spawnFountain(state.x, gH, state.z, Math.round(46 * impactPower), 1.15 + impactPower * 0.4, rScale);
          }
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
    if (heightRel < -2.6) {
      if (!state.belowSand) {
        // Plunge sand-collar burst as the nose pierces cleanly into the dune!
        const rScale = Math.max(1.0, baseRadius / 3.6);
        if (sandParticles) {
          sandParticles.spawnBurst(state.x, newGround, state.z, 1.35, rScale, 32);
        }
      }
      state.belowSand = true;
    } else if (state.belowSand && heightRel > -1.2) {
      // Dramatic vertical breach explosion when emerging back out from under the sand!
      state.belowSand = false;
      state.isAirborne = true;
      state.vy = Math.max(state.vy, 23.0 + state.surgeFactor * 5.0);
      const rScale = Math.max(1.0, baseRadius / 3.6);
      if (sandParticles) {
        sandParticles.spawnBurst(state.x, newGround, state.z, 1.85, rScale, 56);
      } else {
        dustPlume.spawnBurst(state.x, newGround, state.z, 48, 1.65 * rScale);
        sandSpray.spawnFountain(state.x, newGround, state.z, 68, 1.65, rScale);
      }
      if (options.onImpact) options.onImpact(1.35);
    }

    // Track clinging sand layer on dorsal armor after underground Dive (sheds over ~2.6s in the desert wind!)
    if (state.diveDepth > 2.2) {
      state.sandCling = Math.min(1.0, state.sandCling + dt * 2.5);
    } else if (state.sandCling > 0) {
      const shedRate = 0.34 + state.surgeFactor * 0.26 + state.driftFactor * 0.22;
      state.sandCling = Math.max(0.0, state.sandCling - dt * shedRate);
    }
    if (headMaterial?.userData?.uSandCling) headMaterial.userData.uSandCling.value = state.sandCling;
    if (segmentMaterial?.userData?.uSandCling) segmentMaterial.userData.uSandCling.value = state.sandCling;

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
          bank: state.bank,
          isAirborne: state.isAirborne,
          diveDepth: state.diveDepth,
          lift: state.lift,
          sampleTrail,
          activeBodyLen,
          onPierce: options.onPierce,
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
    if (seedFullTrail) {
      const p0 = new THREE.Vector3();
      const p1 = new THREE.Vector3();
      for (let s = 0; s < 170; s += 5.0) {
        sampleTrail(s, p0);
        sampleTrail(s + 5.0, p1);
        const h = Math.atan2(p0.x - p1.x, -(p0.z - p1.z));
        stampFn(p0.x, p0.z, baseRadius * 2.0, 0.92, false, h, 0, 5.5);
      }
      return;
    }
    const fwdX = Math.sin(state.heading);
    const fwdZ = -Math.cos(state.heading);
    const driftBias = state.driftFactor > 0.08 ? -Math.sign(state.bank || 0) * state.driftFactor * 0.75 : 0;
    const halfLen = Math.max(state.speed * dt * 2.6, 4.4);
    const strength = Math.min(1.0, 0.68 + baseRadius * 0.05 + state.driftFactor * 0.28 + state.surgeFactor * 0.14);
    const relH = state.heightRel ?? 0;
    // Exact reference smoothstep(1.5, 5.0, -e) transitions smoothly from open trench -> huge +2.4m rolling sand mound on Dive!
    const diveT = Math.max(0, Math.min(1, (-relH - 1.2) / 3.4));
    const diveMix = diveT * diveT * (3 - 2 * diveT);
    if (relH < 1.2 && state.lift < 0.8) {
      stampFn(
        state.x - fwdX * (baseRadius * 0.45),
        state.z - fwdZ * (baseRadius * 0.45),
        baseRadius * 2.0,
        strength,
        diveMix,
        state.heading,
        driftBias,
        halfLen * (1.0 + diveMix * 0.22)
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

  function setSkin(skinId) {
    const skin = PLAYER_SKINS.find((s) => s.id === skinId) || PLAYER_SKINS[0];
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
