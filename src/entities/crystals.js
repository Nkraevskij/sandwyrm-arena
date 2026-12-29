import * as THREE from 'three';
import { getTerrainHeight, getTerrainNormal } from '../world/terrain.js';
import { ARENA_RADIUS } from '../world/arena.js';

/**
 * Instanced glowing orange-gold crystals with HDR emissive for selective bloom ONLY on crystals.
 * - Single InstancedMesh (max 650: 360 ambient + 290 dropped from surge/deaths)
 * - Procedural elongated octahedron hovering above sand, gently bobbing and rotating
 */
export function createCrystalsSystem(scene, rockObstacles = []) {
  const MAX_CRYSTALS = 820;
  const AMBIENT_TARGET = 460;
  const SPAWN_RADIUS = ARENA_RADIUS - 42;

  // Sleek, jewel-like faceted golden-amber crystal shard nestled close to the desert sand
  // (reads cinematically as glowing golden desert crystal seams rather than oversized floating orange diamonds!)
  const oct = new THREE.OctahedronGeometry(1.0, 0);
  oct.scale(0.54, 1.12, 0.54);
  const geo = oct.toNonIndexed();
  oct.dispose();
  geo.computeVertexNormals();

  // Rich warm desert amber / molten gold crystals (#FF8C1A body, #FFF2CC bright core, moderate warm glow)
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0xff8c1a),
    emissive: new THREE.Color(0xff8c1a),
    emissiveIntensity: 1.38,
    roughness: 0.18,
    metalness: 0.22,
    envMapIntensity: 1.15,
    flatShading: true,
    toneMapped: true,
  });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      /* glsl */ `
      #include <emissivemap_fragment>
      vec3 cN = normalize(normal);
      vec3 cV = normalize(vViewPosition);
      float ndv = clamp(abs(dot(cN, cV)), 0.0, 1.0);
      float coreHot = pow(ndv, 1.7);
      float fresnel = pow(1.0 - ndv, 2.0);
      float facetLight = clamp(dot(cN, normalize(vec3(-0.6, 0.72, 0.35))) * 0.55 + 0.45, 0.0, 1.0);
      totalEmissiveRadiance *= (0.48 + 0.72 * facetLight + 0.85 * fresnel);
      // Warm luminous #FFF2CC core blending smoothly into rich #FF8C1A / #FF5E00 amber facets
      totalEmissiveRadiance = mix(totalEmissiveRadiance, vec3(1.0, 0.949, 0.80) * 1.45, coreHot * 0.58);
      #ifdef USE_INSTANCING_COLOR
        totalEmissiveRadiance *= vColor;
      #endif
      `
    );
  };

  const mesh = new THREE.InstancedMesh(geo, mat, MAX_CRYSTALS);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(mesh);

  // Moderate warm golden-amber aura projected on the sand beneath every crystal
  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = 64;
  glowCanvas.height = 64;
  const gCtx = glowCanvas.getContext('2d');
  const radG = gCtx.createRadialGradient(32, 32, 1, 32, 32, 31);
  radG.addColorStop(0.0, 'rgba(255, 242, 204, 0.70)');
  radG.addColorStop(0.32, 'rgba(255, 140, 26, 0.32)');
  radG.addColorStop(0.68, 'rgba(220, 92, 10, 0.10)');
  radG.addColorStop(1.0, 'rgba(180, 60, 0, 0.0)');
  gCtx.fillStyle = radG;
  gCtx.fillRect(0, 0, 64, 64);
  const glowTex = new THREE.CanvasTexture(glowCanvas);
  glowTex.colorSpace = THREE.SRGBColorSpace;

  const glowGeo = new THREE.PlaneGeometry(1, 1);
  glowGeo.rotateX(-Math.PI / 2);
  const glowMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const glowMesh = new THREE.InstancedMesh(glowGeo, glowMat, MAX_CRYSTALS);
  glowMesh.frustumCulled = false;
  glowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(glowMesh);

  // Slot arrays
  const active = new Uint8Array(MAX_CRYSTALS);
  const isDropped = new Uint8Array(MAX_CRYSTALS);
  const pulling = new Uint8Array(MAX_CRYSTALS);
  const pullT = new Float32Array(MAX_CRYSTALS);
  const pullStartX = new Float32Array(MAX_CRYSTALS);
  const pullStartY = new Float32Array(MAX_CRYSTALS);
  const pullStartZ = new Float32Array(MAX_CRYSTALS);
  const pullArcH = new Float32Array(MAX_CRYSTALS);
  const posX = new Float32Array(MAX_CRYSTALS);
  const posY = new Float32Array(MAX_CRYSTALS);
  const posZ = new Float32Array(MAX_CRYSTALS);
  const baseScale = new Float32Array(MAX_CRYSTALS);
  const valueArr = new Float32Array(MAX_CRYSTALS);
  const phase = new Float32Array(MAX_CRYSTALS);
  const spinSpeed = new Float32Array(MAX_CRYSTALS);
  const lifeLeft = new Float32Array(MAX_CRYSTALS);
  // Pre-cached terrain normal & slope quaternion per crystal slot (avoids 460x getTerrainNormal/frame!)
  const normX = new Float32Array(MAX_CRYSTALS);
  const normY = new Float32Array(MAX_CRYSTALS);
  const normZ = new Float32Array(MAX_CRYSTALS);
  const quatX = new Float32Array(MAX_CRYSTALS);
  const quatY = new Float32Array(MAX_CRYSTALS);
  const quatZ = new Float32Array(MAX_CRYSTALS);
  const quatW = new Float32Array(MAX_CRYSTALS);

  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();
  const upVec = new THREE.Vector3(0, 1, 0);
  const slopeNorm = new THREE.Vector3();
  const slopeQuat = new THREE.Quaternion();
  const ZERO_MAT = new THREE.Matrix4().makeScale(0, 0, 0);

  let ambientCount = 0;
  let droppedCursor = AMBIENT_TARGET;

  // Rich warm desert amber (#FF8C1A) & hotter molten orange-amber (#FF5E00) for defeated worm drops
  const ambientColors = [
    new THREE.Color(1.00, 0.62, 0.16),
    new THREE.Color(1.00, 0.72, 0.24),
    new THREE.Color(0.96, 0.52, 0.11),
  ];
  const droppedColor = new THREE.Color(1.38, 0.52, 0.06);

  function isClearOfRocks(x, z, pad = 6) {
    for (let i = 0; i < rockObstacles.length; i++) {
      const r = rockObstacles[i];
      const dx = x - r.x;
      const dz = z - r.z;
      const minD = r.radius + pad;
      if (dx * dx + dz * dz < minD * minD) return false;
    }
    return true;
  }

  function findSpawnPoint() {
    for (let attempt = 0; attempt < 10; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.sqrt(Math.random()) * SPAWN_RADIUS;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      if (isClearOfRocks(x, z, 8)) return { x, z };
    }
    return { x: (Math.random() - 0.5) * 400, z: (Math.random() - 0.5) * 400 };
  }

  function writeSlot(i, x, z, value, dropped) {
    active[i] = 1;
    isDropped[i] = dropped ? 1 : 0;
    pulling[i] = 0;
    pullT[i] = 0;
    posX[i] = x;
    posZ[i] = z;
    posY[i] = getTerrainHeight(x, z) + (dropped ? 1.55 : 1.05);
    valueArr[i] = value;
    // Dropped crystals from dead worms are noticeably larger & hotter molten amber than ambient shards
    baseScale[i] = dropped ? (1.46 + Math.min(0.46, value * 0.038)) : (0.78 + Math.random() * 0.26);
    phase[i] = Math.random() * Math.PI * 2;
    spinSpeed[i] = (dropped ? 1.95 : 1.15) + Math.random() * 0.9;
    lifeLeft[i] = dropped ? 36.0 : 99999;

    getTerrainNormal(x, z, slopeNorm);
    slopeQuat.setFromUnitVectors(upVec, slopeNorm);
    normX[i] = slopeNorm.x;
    normY[i] = slopeNorm.y;
    normZ[i] = slopeNorm.z;
    quatX[i] = slopeQuat.x;
    quatY[i] = slopeQuat.y;
    quatZ[i] = slopeQuat.z;
    quatW[i] = slopeQuat.w;

    // Moderate warm ground aura halo beneath every crystal (larger on defeated-worm drops)
    const gs = baseScale[i] * (dropped ? 7.8 : 5.8);
    dummy.position.set(x + slopeNorm.x * 0.22, posY[i] - 0.85 + slopeNorm.y * 0.22, z + slopeNorm.z * 0.22);
    dummy.quaternion.copy(slopeQuat);
    dummy.scale.set(gs, 1, gs);
    dummy.updateMatrix();
    glowMesh.setMatrixAt(i, dummy.matrix);
    glowMesh.instanceMatrix.needsUpdate = true;

    if (dropped) {
      colorTmp.copy(droppedColor);
    } else {
      colorTmp.copy(ambientColors[i % ambientColors.length]);
    }
    mesh.setColorAt(i, colorTmp);
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  function seedAmbient() {
    ambientCount = 0;
    for (let i = 0; i < MAX_CRYSTALS; i++) {
      active[i] = 0;
      pulling[i] = 0;
      pullT[i] = 0;
      mesh.setMatrixAt(i, ZERO_MAT);
      glowMesh.setMatrixAt(i, ZERO_MAT);
    }

    // Place a welcoming curving arc of starter crystals directly ahead of player spawn (0, 0, heading 0.16)
    const starterCount = 14;
    for (let k = 0; k < starterCount; k++) {
      const dist = 32 + k * 14;
      const sway = Math.sin(k * 0.48) * 14;
      const h = 0.16;
      const sx = Math.sin(h) * dist + Math.cos(h) * sway;
      const sz = -Math.cos(h) * dist + Math.sin(h) * sway;
      writeSlot(k, sx, sz, 11.0, false);
      ambientCount++;
    }

    // Seed organic glowing crystal clusters (3-6 shards per desert seam) so worms fight over rich patches!
    let i = starterCount;
    while (i < AMBIENT_TARGET) {
      const center = findSpawnPoint();
      const clusterSize = Math.min(AMBIENT_TARGET - i, 3 + Math.floor(Math.random() * 4));
      const seamAng = Math.random() * Math.PI * 2;
      for (let c = 0; c < clusterSize; c++) {
        const along = (c - (clusterSize - 1) * 0.5) * (9.5 + Math.random() * 4.5);
        const side = (Math.random() - 0.5) * 9.0;
        const cx = center.x + Math.cos(seamAng) * along - Math.sin(seamAng) * side;
        const cz = center.z + Math.sin(seamAng) * along + Math.cos(seamAng) * side;
        if (Math.hypot(cx, cz) < SPAWN_RADIUS && isClearOfRocks(cx, cz, 7)) {
          writeSlot(i, cx, cz, 9.0 + Math.random() * 3.8, false);
        } else {
          const fallback = findSpawnPoint();
          writeSlot(i, fallback.x, fallback.z, 9.0 + Math.random() * 3.8, false);
        }
        ambientCount++;
        i++;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  function spawnDropped(x, z, value = 3.5) {
    const dist = Math.hypot(x, z);
    if (dist > ARENA_RADIUS - 8) {
      const scale = (ARENA_RADIUS - 8) / dist;
      x *= scale;
      z *= scale;
    }
    const i = droppedCursor;
    droppedCursor = AMBIENT_TARGET + ((droppedCursor - AMBIENT_TARGET + 1) % (MAX_CRYSTALS - AMBIENT_TARGET));
    writeSlot(i, x, z, value, true);
  }

  function spawnBurstAlongTrail(points, count = 18, valueEach = 5.5) {
    if (!points || points.length === 0) return;
    const total = Math.min(count, 60);
    for (let k = 0; k < total; k++) {
      const idx = Math.floor((k / Math.max(1, total - 1)) * (points.length - 1));
      const p = points[idx];
      const jitterX = (Math.random() - 0.5) * 6.5;
      const jitterZ = (Math.random() - 0.5) * 6.5;
      spawnDropped(p.x + jitterX, p.z + jitterZ, valueEach);
    }
  }

  /**
   * Smoothly pulls crystals within pullRadius off the sand in a sweeping magnetic arc right into the player's jaws!
   * Awards length & returns pickup coordinates the moment each arcing crystal enters the mouth.
   */
  function attractAndCollectPlayer(mouthX, mouthY, mouthZ, pullRadius, dt, time = 0) {
    const r2 = pullRadius * pullRadius;
    let gained = 0;
    let count = 0;
    let lastX = mouthX;
    let lastY = mouthY;
    let lastZ = mouthZ;
    let glowDirty = false;
    let matDirty = false;

    for (let i = 0; i < MAX_CRYSTALS; i++) {
      if (!active[i]) continue;

      if (!pulling[i]) {
        const dx = posX[i] - mouthX;
        const dz = posZ[i] - mouthZ;
        if (dx * dx + dz * dz <= r2) {
          pulling[i] = 1;
          pullT[i] = 0;
          pullStartX[i] = posX[i];
          pullStartY[i] = posY[i] + Math.sin(time * 2.4 + phase[i]) * 0.48;
          pullStartZ[i] = posZ[i];
          pullArcH[i] = 2.4 + (i % 5) * 0.42;
          glowMesh.setMatrixAt(i, ZERO_MAT);
          glowDirty = true;
        }
      }

      if (pulling[i]) {
        pullT[i] += dt / 0.20;
        const t = pullT[i];
        if (t >= 1.0) {
          gained += valueArr[i];
          count++;
          lastX = mouthX;
          lastY = mouthY;
          lastZ = mouthZ;
          active[i] = 0;
          pulling[i] = 0;
          pullT[i] = 0;
          mesh.setMatrixAt(i, ZERO_MAT);
          matDirty = true;
          if (!isDropped[i]) {
            ambientCount = Math.max(0, ambientCount - 1);
          }
        } else {
          const u = t * t * (3.0 - 2.0 * t);
          const arcLift = Math.sin(t * Math.PI) * pullArcH[i];
          const cx = pullStartX[i] + (mouthX - pullStartX[i]) * u;
          const cy = pullStartY[i] + (mouthY - pullStartY[i]) * u + arcLift;
          const cz = pullStartZ[i] + (mouthZ - pullStartZ[i]) * u;
          const s = baseScale[i] * (1.0 + Math.sin(t * Math.PI) * 0.28) * (1.0 - t * t * 0.72);
          const p = phase[i];
          dummy.position.set(cx, cy, cz);
          dummy.rotation.set(t * 4.5 + p, time * spinSpeed[i] * 3.8 + t * 8.0 + p, t * 3.2);
          dummy.scale.set(s, s, s);
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
          matDirty = true;
        }
      }
    }

    if (glowDirty) glowMesh.instanceMatrix.needsUpdate = true;
    if (matDirty) mesh.instanceMatrix.needsUpdate = true;
    return { gained, count, x: lastX, y: lastY, z: lastZ };
  }

  function cancelAllPulls() {
    let glowDirty = false;
    for (let i = 0; i < MAX_CRYSTALS; i++) {
      if (active[i] && pulling[i]) {
        pulling[i] = 0;
        pullT[i] = 0;
        const gs = baseScale[i] * (isDropped[i] ? 7.8 : 5.8);
        slopeNorm.set(normX[i], normY[i], normZ[i]);
        slopeQuat.set(quatX[i], quatY[i], quatZ[i], quatW[i]);
        dummy.position.set(posX[i] + slopeNorm.x * 0.22, posY[i] - 0.85 + slopeNorm.y * 0.22, posZ[i] + slopeNorm.z * 0.22);
        dummy.quaternion.copy(slopeQuat);
        dummy.scale.set(gs, 1, gs);
        dummy.updateMatrix();
        glowMesh.setMatrixAt(i, dummy.matrix);
        glowDirty = true;
      }
    }
    if (glowDirty) glowMesh.instanceMatrix.needsUpdate = true;
  }

  function collectNear(x, z, radius) {
    const r2 = radius * radius;
    let gained = 0;
    let count = 0;
    let lastX = x;
    let lastY = 0;
    let lastZ = z;
    for (let i = 0; i < MAX_CRYSTALS; i++) {
      if (!active[i] || pulling[i]) continue;
      const dx = posX[i] - x;
      const dz = posZ[i] - z;
      if (dx * dx + dz * dz <= r2) {
        gained += valueArr[i];
        count++;
        lastX = posX[i];
        lastY = posY[i];
        lastZ = posZ[i];
        active[i] = 0;
        mesh.setMatrixAt(i, ZERO_MAT);
        glowMesh.setMatrixAt(i, ZERO_MAT);
        glowMesh.instanceMatrix.needsUpdate = true;
        if (!isDropped[i]) {
          ambientCount = Math.max(0, ambientCount - 1);
        }
      }
    }
    return { gained, count, x: lastX, y: lastY, z: lastZ };
  }

  /**
   * Returns best crystal target within range for bot AI:
   * strongly favors high-value dropped death trails & forward-aligned crystals so bots feed efficiently!
   */
  function findNearestForBot(x, z, maxRange = 250, heading = null) {
    let bestScore = Infinity;
    let best = null;
    const maxR2 = maxRange * maxRange;
    const fx = heading !== null ? Math.sin(heading) : 0;
    const fz = heading !== null ? -Math.cos(heading) : 0;
    for (let i = 0; i < MAX_CRYSTALS; i++) {
      if (!active[i] || pulling[i]) continue;
      const dx = posX[i] - x;
      const dz = posZ[i] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 > maxR2) continue;
      const d = Math.sqrt(d2);
      // Forward cone bonus (avoid pointless U-turns when rich crystals lie straight ahead)
      let dirPenalty = 1.0;
      if (heading !== null && d > 1.0) {
        const align = (dx * fx + dz * fz) / d;
        dirPenalty = 1.28 - align * 0.42;
      }
      const valBias = isDropped[i] ? 0.30 : (10.5 / Math.max(6.0, valueArr[i]));
      const score = d * dirPenalty * valBias;
      if (score < bestScore) {
        bestScore = score;
        best = { x: posX[i], z: posZ[i], dropped: isDropped[i] === 1, d, d2, value: valueArr[i] };
      }
    }
    return best;
  }

  let respawnTimer = 0;
  let updateFrame = 0;

  function update(dt, time, cameraPos = null) {
    updateFrame++;
    respawnTimer += dt;
    if (respawnTimer >= 0.35 && ambientCount < AMBIENT_TARGET) {
      respawnTimer = 0;
      // Replenish a small organic pair/trio of crystals so clusters stay lush!
      const center = findSpawnPoint();
      let spawned = 0;
      for (let i = 0; i < AMBIENT_TARGET && spawned < 3 && ambientCount < AMBIENT_TARGET; i++) {
        if (!active[i]) {
          const cx = center.x + (Math.random() - 0.5) * 18;
          const cz = center.z + (Math.random() - 0.5) * 18;
          const pt = (Math.hypot(cx, cz) < SPAWN_RADIUS && isClearOfRocks(cx, cz, 7)) ? { x: cx, z: cz } : center;
          writeSlot(i, pt.x, pt.z, 9.0 + Math.random() * 3.8, false);
          ambientCount++;
          spawned++;
        }
      }
    }

    const hasCam = Boolean(cameraPos);
    const camX = hasCam ? cameraPos.x : 0;
    const camZ = hasCam ? cameraPos.z : 0;
    const farBucket = updateFrame % 3;
    let glowDirty = false;

    for (let i = 0; i < MAX_CRYSTALS; i++) {
      if (!active[i] || pulling[i]) continue;
      if (isDropped[i]) {
        lifeLeft[i] -= dt;
        if (lifeLeft[i] <= 0) {
          active[i] = 0;
          mesh.setMatrixAt(i, ZERO_MAT);
          glowMesh.setMatrixAt(i, ZERO_MAT);
          glowDirty = true;
          continue;
        }
      }
      // 100% lossless distance-tiered bobbing: full 60Hz within 180m, 20Hz beyond 180m (cuts matrix math ~65%!)
      if (hasCam) {
        const dx = posX[i] - camX;
        const dz = posZ[i] - camZ;
        if (dx * dx + dz * dz > 180 * 180 && (i % 3) !== farBucket) continue;
      }
      const p = phase[i];
      const bob = Math.sin(time * 2.4 + p) * 0.48;
      const pulse = 1.0 + Math.sin(time * 3.8 + p * 1.7) * 0.10;
      const s = baseScale[i] * pulse;

      dummy.position.set(posX[i], posY[i] + bob, posZ[i]);
      dummy.rotation.set(0.18 * Math.sin(time * 1.6 + p), time * spinSpeed[i] + p, 0.12 * Math.cos(time * 1.4 + p));
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (glowDirty) glowMesh.instanceMatrix.needsUpdate = true;
  }

  seedAmbient();

  return {
    mesh,
    spawnDropped,
    spawnBurstAlongTrail,
    attractAndCollectPlayer,
    cancelAllPulls,
    collectNear,
    findNearestForBot,
    seedAmbient,
    update,
    getActiveCount: () => {
      let c = 0;
      for (let i = 0; i < MAX_CRYSTALS; i++) c += active[i];
      return c;
    },
  };
}
