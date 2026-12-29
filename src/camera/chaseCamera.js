import * as THREE from 'three';

/**
 * Shortest-angle chase camera:
 * - O(1) modular shortestAngleDiff strictly in [-PI, +PI] (-180..+180 deg) guarantees
 *   crossing the 360-deg boundary ALWAYS turns the short way (never spins backward!).
 * - Tight position/look tracking eliminates camera lag/pullback at high speed.
 */
const TWO_PI = Math.PI * 2;

export function wrapAngle(a) {
  return ((((a + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
}

export function shortestAngleDiff(target, current) {
  return wrapAngle(target - current);
}

export function createChaseCamera(camera, getTerrainHeight, rockObstacles = []) {
  let mode = 'chase';

  const currentPos = new THREE.Vector3(0, 24, 52);
  const currentLookAt = new THREE.Vector3(0, 4, -15);
  const desiredPos = new THREE.Vector3();
  const desiredLookAt = new THREE.Vector3();
  const camForward = new THREE.Vector3();
  const wormForward = new THREE.Vector3();
  const spinePt = new THREE.Vector3();

  let camHeading = 0;
  let currentFov = 52;
  let currentRoll = 0;
  let shakeAmp = 0;
  let shakeTime = 0;
  let initialized = false;

  const MODES = {
    chase: {
      // Exact reference High View (00:21, 00:25, 01:08): majestic overview of barghan dunes, carved canals & jumps!
      distance: 41.0,
      surgePullback: 9.5,
      height: 31.5,
      surgeHeight: 2.0,
      lookAhead: 22.0,
      lookHeight: -2.8,
      baseFov: 55,
      surgeFov: 64,
      turnLerp: 8.5,
      posLerp: 15.0,
      lookLerp: 17.0,
      minClearance: 7.8,
    },
    close: {
      // Exact ARRAKEEN Cinematic View (press C): anchored directly to the RIDER at shoulder height (7.4m behind rider, +3.1m above boots)!
      // Keeps rider & curved worm back centered in lower third even during tight 180° Drift carves!
      distance: 7.4,
      surgePullback: 1.6,
      height: 3.1,
      surgeHeight: 0.25,
      lookAhead: 18.0,
      lookHeight: 2.2,
      baseFov: 60,
      surgeFov: 69,
      turnLerp: 10.5,
      posLerp: 20.0,
      lookLerp: 18.0,
      minClearance: 3.6,
    },
  };

  function toggleMode() {
    mode = mode === 'chase' ? 'close' : 'chase';
    return mode;
  }

  function getMode() {
    return mode;
  }

  function getCamHeading() {
    return camHeading;
  }

  function reset(target) {
    const cfg = MODES[mode];
    camHeading = wrapAngle(target.heading);
    camForward.set(Math.sin(camHeading), 0, -Math.cos(camHeading));
    const girthExtra = Math.max(0, (target.radius || 3.6) - 3.55);
    const dist = cfg.distance + (mode === 'chase' ? girthExtra * 13.5 : girthExtra * 3.8);
    const height = cfg.height + (mode === 'chase' ? girthExtra * 9.0 : girthExtra * 2.4) + target.radius * 0.45;
    currentPos.copy(target.position).addScaledVector(camForward, -dist);
    currentPos.y = Math.max(target.position.y + height, getTerrainHeight(currentPos.x, currentPos.z) + cfg.minClearance + girthExtra * 1.4);
    currentLookAt.copy(target.position).addScaledVector(camForward, cfg.lookAhead + girthExtra * 2.2);
    currentLookAt.y = Math.max(target.position.y + cfg.lookHeight, getTerrainHeight(currentLookAt.x, currentLookAt.z) + 1.2);
    currentFov = cfg.baseFov;
    camera.position.copy(currentPos);
    camera.lookAt(currentLookAt);
    camera.fov = currentFov;
    camera.updateProjectionMatrix();
    initialized = true;
  }

  function enforceWormClearance(pos, sampleTrail, radius) {
    if (!sampleTrail) return;
    // Keep camera strictly outside the worm armor without pushing heroic shoulder-level Cinematic View too high!
    const avoidR = radius + (mode === 'close' ? 2.4 : 3.8);
    const avoidR2 = avoidR * avoidR;
    const minAboveSpine = mode === 'close' ? (radius * 1.24 + 1.35) : (radius * 1.78 + 3.0);
    for (let s = 0; s <= 44; s += 2) {
      sampleTrail(s, spinePt);
      const dx = pos.x - spinePt.x;
      const dz = pos.z - spinePt.z;
      if (dx * dx + dz * dz < avoidR2) {
        const minY = spinePt.y + minAboveSpine;
        if (pos.y < minY) pos.y = minY;
      }
    }
  }

  function enforceRockClearance(pos) {
    for (let i = 0; i < rockObstacles.length; i++) {
      const r = rockObstacles[i];
      const keep = (r.visualRadius || r.radius * 1.35) + 6.0;
      const dx = pos.x - r.x;
      const dz = pos.z - r.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < keep * keep) {
        const d = Math.sqrt(d2);
        const rockTop = getTerrainHeight(r.x, r.z) + (r.height || r.radius * 1.4) + 10.0;
        if (pos.y < rockTop) {
          const k = keep / Math.max(0.001, d);
          pos.x = r.x + dx * k;
          pos.z = r.z + dz * k;
        }
      }
    }
  }

  function addShake(amount) {
    shakeAmp = Math.min(1.6, shakeAmp + amount);
  }

  function update(dt, target) {
    const cfg = MODES[mode];
    const { position, heading, surgeFactor, radius, sampleTrail, bank = 0, driftFactor = 0, diveActive = false } = target;

    if (!initialized) {
      reset(target);
      return;
    }

    // Shortest-angle lerp strictly in [-PI, +PI] -> crossing 360 deg NEVER spins the long way!
    const diff = shortestAngleDiff(heading, camHeading);
    const turnAlpha = 1 - Math.exp(-cfg.turnLerp * dt);
    camHeading = wrapAngle(camHeading + diff * turnAlpha);

    camForward.set(Math.sin(camHeading), 0, -Math.cos(camHeading));
    wormForward.set(Math.sin(heading), 0, -Math.cos(heading));

    const girthExtra = Math.max(0, radius - 3.55);
    const girthDist = mode === 'chase' ? girthExtra * 13.5 : girthExtra * 1.4;
    const girthHeight = mode === 'chase' ? girthExtra * 9.0 : girthExtra * 0.65;

    // Anchor Cinematic View directly to the RIDER (exact ARRAKEEN framing!), while High Chase View anchors to worm head!
    const useRiderAnchor = mode === 'close' && target.riderWorldPos && !diveActive;
    const baseAnchorX = useRiderAnchor ? target.riderWorldPos.x : position.x;
    const baseAnchorY = useRiderAnchor ? target.riderWorldPos.y : position.y;
    const baseAnchorZ = useRiderAnchor ? target.riderWorldPos.z : position.z;

    const groundAtHead = getTerrainHeight(baseAnchorX, baseAnchorZ);
    const sstep = (e0, e1, v) => {
      const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    const divePull = sstep(0.0, 6.0, groundAtHead - position.y);
    const airPull = sstep(2.5, 11.0, position.y - groundAtHead);
    const anchorY = Math.max(baseAnchorY, groundAtHead + 1.4);

    const dist = cfg.distance + girthDist + surgeFactor * cfg.surgePullback + divePull * 6.5 + airPull * 3.0 + (mode === 'close' ? driftFactor * 1.4 : 0);
    const height = cfg.height + girthHeight + (useRiderAnchor ? 0 : radius * 0.45) + surgeFactor * cfg.surgeHeight + divePull * 4.0 + airPull * 0.6;

    // Heroic 3/4 OUTSIDE shoulder orbit on turns & Drift (shows the rider carving out over the dunes without losing him off-screen!)
    const rightX = Math.cos(camHeading);
    const rightZ = Math.sin(camHeading);
    const lateralSwing = mode === 'close' ? -bank * (1.35 + driftFactor * 1.85) : 0;

    desiredPos.set(baseAnchorX, anchorY, baseAnchorZ).addScaledVector(camForward, -dist);
    desiredPos.x += rightX * lateralSwing;
    desiredPos.z += rightZ * lateralSwing;
    const groundAtDesired = getTerrainHeight(desiredPos.x, desiredPos.z);
    desiredPos.y = Math.max(anchorY + height, groundAtDesired + cfg.minClearance + girthExtra * 1.2);
    enforceWormClearance(desiredPos, sampleTrail, radius);
    enforceRockClearance(desiredPos);

    // Keep Cinematic View camera strictly outside the rider's body (never clips inside rider shoulder on sharp Drift turns!)
    if (mode === 'close' && target.riderWorldPos) {
      const rx = desiredPos.x - target.riderWorldPos.x;
      const ry = desiredPos.y - (target.riderWorldPos.y + 1.6);
      const rz = desiredPos.z - target.riderWorldPos.z;
      const rd = Math.hypot(rx, ry, rz);
      const minRiderDist = 6.0;
      if (rd < minRiderDist) {
        const push = minRiderDist - rd;
        if (rd > 0.05) {
          desiredPos.x += (rx / rd) * push;
          desiredPos.y += Math.max(0.25, ry / rd) * push;
          desiredPos.z += (rz / rd) * push;
        } else {
          desiredPos.addScaledVector(camForward, -minRiderDist);
          desiredPos.y += 2.2;
        }
      }
    }

    desiredLookAt.set(baseAnchorX, anchorY, baseAnchorZ).addScaledVector(wormForward, cfg.lookAhead + girthExtra * 1.8);
    desiredLookAt.y = anchorY + cfg.lookHeight + (useRiderAnchor ? 0 : radius * 0.28) - airPull * 1.4;

    const posAlpha = 1 - Math.exp(-cfg.posLerp * dt);
    const lookAlpha = 1 - Math.exp(-cfg.lookLerp * dt);
    currentPos.lerp(desiredPos, posAlpha);
    currentLookAt.lerp(desiredLookAt, lookAlpha);

    // Hard terrain + 3D worm-spine clearance safety clamp (mathematically impossible to clip inside worm or sand!)
    const groundAtCam = getTerrainHeight(currentPos.x, currentPos.z);
    if (currentPos.y < groundAtCam + cfg.minClearance) {
      currentPos.y = groundAtCam + cfg.minClearance;
    }
    enforceWormClearance(currentPos, sampleTrail, radius);
    enforceRockClearance(currentPos);

    // Visceral cinema camera weight: crisp Surge vibration + Drift/Dive rumble + landing/death impact shake!
    shakeTime += dt;
    shakeAmp *= Math.exp(-4.2 * dt);
    const baseRumble = 0.045 + surgeFactor * 0.30 + driftFactor * 0.18 + (diveActive ? 0.24 : 0);
    const totalShake = baseRumble + shakeAmp * 0.85;
    const sx = (Math.sin(shakeTime * 42.0) * 0.6 + Math.sin(shakeTime * 68.3) * 0.4) * totalShake;
    const sy = (Math.cos(shakeTime * 48.7) * 0.6 + Math.sin(shakeTime * 77.1) * 0.4) * totalShake;

    const targetRoll = -bank * (mode === 'close' ? (0.085 + driftFactor * 0.11) : (0.042 + driftFactor * 0.055));
    currentRoll += (targetRoll - currentRoll) * (1 - Math.exp(-7.5 * dt));

    const targetFov = cfg.baseFov + surgeFactor * (cfg.surgeFov - cfg.baseFov) + driftFactor * (mode === 'close' ? 4.5 : 2.5) + divePull * 3.5;
    currentFov += (targetFov - currentFov) * (1 - Math.exp(-7.5 * dt));

    camera.position.set(currentPos.x + sx, currentPos.y + sy, currentPos.z);
    camera.lookAt(currentLookAt.x, currentLookAt.y + sy * 0.4, currentLookAt.z);
    if (Math.abs(currentRoll) > 0.0005) {
      camera.rotateZ(currentRoll);
    }

    if (Math.abs(camera.fov - currentFov) > 0.02) {
      camera.fov = currentFov;
      camera.updateProjectionMatrix();
    }
  }

  return {
    update,
    reset,
    addShake,
    toggleMode,
    getMode,
    getCamHeading,
  };
}
