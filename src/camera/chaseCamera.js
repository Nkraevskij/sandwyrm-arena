import * as THREE from 'three';

/**
 * 1-to-1 Reference Cinema Camera (Bs + Zr + nI + Ps/Fs 120 Hz spring punches):
 * - Close Heroic View (default, press C to smoothly crane-swoop to High Overview):
 *     * Anchored directly to the rider's exact 3D saddle (s = 2.31 * R)
 *     * Close shoulder framing: back = 4.0 + (R-2.7)*0.315 (~4.4m), up = 1.75 + (R-2.7)*0.16 (~1.9m)
 *     * Dynamic outside-flank swing, carved sink drop, horizon roll & Surge/Drift FOV opening
 *     * 120 Hz second-order spring punches on Jump (+60 FOV), Breach (+75 FOV) & Landing (-55 FOV, -5.5 height)
 * - Smooth crane-lift blend (`liftBlend`) between Close Cinema View (0) and High Tactical Overview (1)!
 */
const TWO_PI = Math.PI * 2;

export function wrapAngle(a) {
  return ((((a + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
}

export function shortestAngleDiff(target, current) {
  return wrapAngle(target - current);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0, e1, v) {
  const t = clamp((v - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function damp(cur, target, rate, dt) {
  return lerp(target, cur, Math.exp(-rate * dt));
}

// Critically damped 1st-order target tracker (reference tI)
function createTracker() {
  return {
    at: 0,
    speed: 0,
    draw(target, dt, rate = 6.5) {
      const r = this.at - target;
      const i = (this.speed + rate * r) * dt;
      const a = Math.exp(-rate * dt);
      this.speed = (this.speed - rate * i) * a;
      this.at = target + (r + i) * a;
      return this.at;
    },
    reset() {
      this.at = 0;
      this.speed = 0;
    },
  };
}

// 120 Hz 2nd-order spring impulse (reference Ps / Fs for Jump, Breach & Landing punches!)
function createSpringImpulse(stiff, give) {
  return {
    at: 0,
    speed: 0,
    stiff,
    give,
    step(dt) {
      let rem = Math.min(dt, 0.1);
      while (rem > 1e-6) {
        const h = Math.min(rem, 1 / 120);
        rem -= h;
        this.speed += (-this.stiff * this.stiff * this.at - 2 * this.give * this.stiff * this.speed) * h;
        this.at += this.speed * h;
      }
    },
    reset() {
      this.at = 0;
      this.speed = 0;
    },
  };
}

function waveNoise(t, freq, phase) {
  return (
    Math.sin(t * freq + phase) * 0.5 +
    Math.sin(t * freq * 1.71 + phase * 3.1) * 0.3 +
    Math.sin(t * freq * 2.93 + phase) * 0.2
  );
}

export function createChaseCamera(camera, getTerrainHeight, rockObstacles = []) {
  // 3 Camera Styles: 'close' (Cinematic), 'chase' (Elevated), 'top' (Overhead Bird's-Eye); press C to cycle!
  const MODES = ['close', 'chase', 'top'];
  let mode = 'close';
  let liftBlend = 0.0; // 0 = Close Heroic View, 1 = Elevated / Overhead
  let topBlend = 0.0;  // 0 = Close / Elevated,  1 = High Overhead Bird's-Eye

  const anchorPos = new THREE.Vector3();
  const currentPos = new THREE.Vector3(0, 12, 24);
  const currentLookAt = new THREE.Vector3(0, 4, -15);
  const currentPosOff = new THREE.Vector3(0, 8, 12);
  const currentLookOff = new THREE.Vector3(0, 2, -10);
  const desiredPos = new THREE.Vector3();
  const desiredLookAt = new THREE.Vector3();
  const desiredPosOff = new THREE.Vector3();
  const desiredLookOff = new THREE.Vector3();
  const spinePt = new THREE.Vector3();
  const spineFwdPrev = new THREE.Vector3();
  const spineFwdNext = new THREE.Vector3();

  const rollTracker = createTracker();
  const reinTracker = createTracker();
  const fovSpring = createSpringImpulse(9, 0.62);    // Ps
  const heightSpring = createSpringImpulse(11, 0.72); // Fs

  let camHeading = 0;
  let driftLag = 0;
  let currentFov = 56;
  let wormClearLift = 0;
  let shakeAmp = 0;
  let shakeTime = 0;
  let initialized = false;

  function setMode(newMode) {
    if (MODES.includes(newMode)) mode = newMode;
    return mode;
  }

  function toggleMode() {
    const idx = MODES.indexOf(mode);
    mode = MODES[(idx + 1) % MODES.length];
    return mode;
  }

  function getMode() {
    return mode;
  }

  function getCamHeading() {
    return camHeading;
  }

  function addShake(amount) {
    shakeAmp = Math.min(1.6, shakeAmp + amount);
  }

  function onEvent(type, strength = 1.0) {
    const n = clamp(strength, 0.1, 1.4);
    if (type === 'surface') {
      fovSpring.speed += 72 * n;
    } else if (type === 'jump') {
      fovSpring.speed += 56 * n;
    } else if (type === 'land') {
      fovSpring.speed -= 52 * n;
      heightSpring.speed -= 5.0 * n;
    } else if (type === 'dive') {
      fovSpring.speed -= 28 * n;
      heightSpring.speed -= 2.2 * n;
    } else if (type === 'impact') {
      fovSpring.speed -= 42 * n;
      heightSpring.speed -= 3.8 * n;
    }
  }

  function reset(target) {
    liftBlend = mode === 'close' ? 0.0 : 1.0;
    topBlend = mode === 'top' ? 1.0 : 0.0;
    camHeading = wrapAngle(target.heading || 0);
    driftLag = 0;
    wormClearLift = 0;
    rollTracker.reset();
    reinTracker.reset();
    fovSpring.reset();
    heightSpring.reset();

    const basePt = target.riderWorldPos || target.position;
    anchorPos.copy(basePt);
    const R = target.radius || 3.6;
    const gScale = (R - 2.7) * 0.45;
    let back = lerp(6.2 + gScale * 1.05, 40 + gScale * 3.0, liftBlend);
    let up = lerp(3.05 + gScale * 0.48, 31 + gScale * 2.0, liftBlend);
    let ahead = lerp(9.0, 22.0, liftBlend);
    let high = lerp(2.15, -3.0, liftBlend);

    back = lerp(back, 44 + gScale * 3.5, topBlend);
    up = lerp(up, 225 + gScale * 18.0, topBlend);
    ahead = lerp(ahead, 14.0, topBlend);
    high = lerp(high, -4.0, topBlend);

    const fx = Math.sin(camHeading);
    const fz = -Math.cos(camHeading);
    currentPos.set(anchorPos.x - fx * back, Math.max(anchorPos.y + up, getTerrainHeight(anchorPos.x - fx * back, anchorPos.z - fz * back) + 1.8), anchorPos.z - fz * back);
    currentLookAt.set(anchorPos.x + fx * ahead, anchorPos.y + high, anchorPos.z + fz * ahead);
    currentPosOff.subVectors(currentPos, anchorPos);
    currentLookOff.subVectors(currentLookAt, anchorPos);
    currentFov = lerp(lerp(56, 55, liftBlend), 64, topBlend);

    camera.position.copy(currentPos);
    camera.lookAt(currentLookAt);
    camera.fov = currentFov;
    camera.updateProjectionMatrix();
    initialized = true;
  }

  function computeWormClearance(pos, sampleTrail, radius, includeNearSpine = false) {
    if (!sampleTrail) return 0;
    // During Dive / high-lift crane transitions, check immediately behind the saddle so the camera NEVER clips
    // into the worm's arched back as it plunges into the sand!
    const avoidStart = includeNearSpine ? (2.31 * radius + 3.0) : (2.31 * radius + 12.0);
    const pad = includeNearSpine ? 1.65 : 0.65;
    let maxNeed = 0;
    for (let s = avoidStart; s <= 120; s += 2.2) {
      sampleTrail(s, spinePt);
      const dx = pos.x - spinePt.x;
      const dz = pos.z - spinePt.z;
      const dist2D = Math.hypot(dx, dz);
      const u = radius * 1.38 + pad;
      if (dist2D < u && pos.y > spinePt.y - u) {
        const capY = spinePt.y + Math.sqrt(Math.max(0, u * u - dist2D * dist2D));
        if (capY > pos.y) {
          maxNeed = Math.max(maxNeed, capY - pos.y);
        }
      }
    }
    return maxNeed;
  }

  function enforceRockClearance(pos) {
    for (let i = 0; i < rockObstacles.length; i++) {
      const r = rockObstacles[i];
      const keep = (r.visualRadius || r.radius * 1.35) + 5.5;
      const dx = pos.x - r.x;
      const dz = pos.z - r.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < keep * keep) {
        const d = Math.sqrt(d2);
        const rockTop = getTerrainHeight(r.x, r.z) + (r.height || r.radius * 1.4) + 8.0;
        if (pos.y < rockTop) {
          const k = keep / Math.max(0.001, d);
          pos.x = r.x + dx * k;
          pos.z = r.z + dz * k;
        }
      }
    }
  }

  function update(dt, target) {
    if (!initialized) {
      reset(target);
      return;
    }

    const {
      position,
      riderWorldPos,
      heading,
      surgeFactor = 0,
      radius = 3.6,
      sampleTrail,
      bank = 0,
      driftFactor = 0,
      diveActive = false,
      speed = 30,
      heightRel = 0,
      riderSpring = null,
    } = target;

    // Smooth crane transition between Close Cinematic (0), Elevated (lift=1, top=0), and High Overhead (lift=1, top=1)!
    const targetLift = mode === 'close' ? 0.0 : 1.0;
    const targetTop = mode === 'top' ? 1.0 : 0.0;
    liftBlend = damp(liftBlend, targetLift, 3.2, dt);
    topBlend = damp(topBlend, targetTop, 3.0, dt);

    // Portrait aspect helper (widens FOV & backs up slightly on narrow mobile screens, reference r)
    const portrait = clamp((1.2 - camera.aspect) / 0.7, 0, 1);

    // Asymmetric drift lag (fast in 12, graceful release 2.6)
    driftLag = damp(driftLag, driftFactor, driftFactor > driftLag ? 12 : 2.6, dt);

    // Rider spring signals (exact reference TF, wF, nI!)
    const rsAt = riderSpring ? riderSpring.at : Math.abs(bank);
    const rsDir = riderSpring ? riderSpring.dir : (bank >= 0 ? 1 : -1);
    const rsRein = riderSpring ? riderSpring.rein : bank * 0.5;
    const flankNorm = clamp(rsDir * (smoothstep(0, 1, rsAt) + Math.max(0, rsAt - 1)), -1.12, 1.12);
    const carveSignal = rsDir * smoothstep(0.1, 1.0, rsAt);

    const rollVal = rollTracker.draw(carveSignal, dt, 6.5);
    const reinVal = reinTracker.draw(rsRein, dt, 6.5);
    const absRoll = clamp(Math.abs(rollVal), 0, 1);

    const camRoll = -(rollVal * (7.0 * Math.PI / 180) + reinVal * 0.28) * (1 - liftBlend * 0.8);
    const camSink = absRoll * 1.4;
    const camOpenFov = absRoll * 6.0;
    const camRumble = absRoll * (1 - liftBlend * 0.7);

    // ALWAYS anchor continuously to riderWorldPos (even while diving!) -> ZERO 1-frame teleport on Dive start or exit!
    const baseAnchor = riderWorldPos || position;
    const groundAtAnchor = getTerrainHeight(baseAnchor.x, baseAnchor.z);
    const divePull = smoothstep(0, 6.5, groundAtAnchor - position.y);
    const airPull = smoothstep(2.0, 9.0, heightRel);
    const safeAnchorY = Math.max(baseAnchor.y, groundAtAnchor + 1.15);

    // Spine tangent yaw right at the rider's saddle (reference p = atan2(c.t.x, -c.t.z))
    let spineYaw = heading;
    if (sampleTrail) {
      const sRide = 2.31 * radius;
      sampleTrail(Math.max(0, sRide - 0.8), spineFwdPrev);
      sampleTrail(sRide + 0.8, spineFwdNext);
      const tx = spineFwdPrev.x - spineFwdNext.x;
      const tz = spineFwdPrev.z - spineFwdNext.z;
      if (tx * tx + tz * tz > 1e-4) {
        spineYaw = Math.atan2(tx, -tz);
      }
    }

    // Exact reference Bs() yaw blending: tightly follows spine yaw with capped 20° drift lead!
    const ks = (20 * Math.PI) / 180;
    const hDiff = shortestAngleDiff(heading, spineYaw);
    const goalYaw = spineYaw + lerp(hDiff * 0.95, clamp(hDiff * 0.5, -ks, ks) * lerp(1, 0.6, portrait), smoothstep(0, 0.35, driftLag));
    camHeading = wrapAngle(camHeading + shortestAngleDiff(goalYaw, camHeading) * (1 - Math.exp(-dt * 17)));

    anchorPos.x = baseAnchor.x;
    anchorPos.z = baseAnchor.z;
    anchorPos.y = damp(anchorPos.y, safeAnchorY, 12, dt);

    const fx = Math.sin(camHeading);
    const fz = -Math.cos(camHeading);
    const rx = -fz; // right vector = (cos, 0, sin)
    const rz = fx;

    // Exact reference Zr(R, portrait) Heroic Close View calibrated proportionally for 3.25m hero rider!
    const xSurge = smoothstep(0.3, 1.0, surgeFactor);
    const gScale = (radius - 2.7) * 0.45;
    const absFlank = Math.abs(flankNorm);

    let back = lerp(6.2, 7.2, portrait) + gScale * 1.05 - absFlank * 0.65 + xSurge * 1.35;
    let up = 3.05 + gScale * 0.48 - camSink * 1.15;
    // Gentle 3/4 camera slide on normal turns too so the rider's hauling silhouette, knees & taut cable shine!
    const normalTurnSlide = clamp(reinVal * 2.8, -1.0, 1.0);
    let sideOff = flankNorm * (lerp(2.15, 1.35, portrait) + 1.1 * Math.max(0, camSink - 1))
                + normalTurnSlide * lerp(0.95, 0.55, portrait);
    let lookSide = flankNorm * lerp(1.85, 0.95, portrait)
                 + normalTurnSlide * lerp(1.35, 0.70, portrait);
    let high = lerp(2.15, 1.75, portrait) - absFlank * 1.05 - 0.16 * xSurge;
    let ahead = 9.0 - 2.6 * xSurge * (1 - driftFactor);
    let baseFov = lerp(58, 74, portrait);

    // Subtle heroic 3/4 Surge angle swing (exact reference re = -0.5 * x * (1-drift) * (1-lift))
    const surgeOrbit = -0.32 * xSurge * (1 - driftFactor) * (1 - liftBlend) * lerp(1, 0.6, portrait);

    // Dive & Airborne framing boost: smoothly cranes UP & BACK during underground Dive so the player
    // has a wide, crystal-clear tactical view over the rolling sand wave (never blocked by the mound!)
    back += divePull * 12.5 + airPull * 1.8;
    up += divePull * 10.5 + airPull * 0.5;
    ahead += divePull * 10.0;
    high -= divePull * 1.5 + airPull * 0.8;

    // Smoothly crane-blend to Elevated ('chase') and High Overhead Bird's-Eye ('top')!
    back = lerp(back, 40 + gScale * 3.0, liftBlend);
    up = lerp(up, 31 + gScale * 2.0, liftBlend);
    ahead = lerp(ahead, 22, liftBlend);
    high = lerp(high, -3.0, liftBlend);
    sideOff *= 1 - liftBlend;
    lookSide *= 1 - liftBlend;
    baseFov = lerp(baseFov, lerp(55, 70, portrait), liftBlend);

    // 3rd Camera Style ('top' / Overhead): 225m+ aerial view covering almost the entire desert arena!
    back = lerp(back, 44 + gScale * 3.5, topBlend);
    up = lerp(up, 225 + gScale * 18.0, topBlend);
    ahead = lerp(ahead, 14.0, topBlend);
    high = lerp(high, -4.0, topBlend);
    baseFov = lerp(baseFov, lerp(64, 78, portrait), topBlend);

    const orbYaw = camHeading + surgeOrbit;
    const ox = Math.sin(orbYaw);
    const oz = -Math.cos(orbYaw);

    desiredPos.set(
      anchorPos.x - ox * back + rx * sideOff,
      anchorPos.y + up,
      anchorPos.z - oz * back + rz * sideOff
    );
    const groundAtDesired = getTerrainHeight(desiredPos.x, desiredPos.z);
    desiredPos.y = Math.max(desiredPos.y, groundAtDesired + lerp(1.7, 7.2, liftBlend));
    enforceRockClearance(desiredPos);

    desiredLookAt.set(
      anchorPos.x + fx * ahead + rx * lookSide,
      anchorPos.y + high,
      anchorPos.z + fz * ahead + rz * lookSide
    );

    // Smooth RELATIVE offsets around anchorPos instead of lagging world position behind the fast-moving worm!
    // Eliminates 100% of fore-and-aft rubber-band vibration at Surge & high speed while keeping silky camera swing!
    desiredPosOff.subVectors(desiredPos, anchorPos);
    desiredLookOff.subVectors(desiredLookAt, anchorPos);
    const yAlpha = 1 - Math.exp(-dt * 12);
    const xzAlpha = 1 - Math.exp(-dt * 18);
    currentPosOff.x += (desiredPosOff.x - currentPosOff.x) * xzAlpha;
    currentPosOff.z += (desiredPosOff.z - currentPosOff.z) * xzAlpha;
    currentPosOff.y += (desiredPosOff.y - currentPosOff.y) * yAlpha;
    currentLookOff.x += (desiredLookOff.x - currentLookOff.x) * xzAlpha;
    currentLookOff.z += (desiredLookOff.z - currentLookOff.z) * xzAlpha;
    currentLookOff.y += (desiredLookOff.y - currentLookOff.y) * yAlpha;

    currentPos.copy(anchorPos).add(currentPosOff);
    currentLookAt.copy(anchorPos).add(currentLookOff);

    // Keep camera strictly outside worm body & terrain (tight near-spine clearance during Dive plunge!)
    const wormNeed = computeWormClearance(currentPos, sampleTrail, radius, diveActive || divePull > 0.04);
    wormClearLift = Math.max(wormNeed, damp(wormClearLift, wormNeed, 5, dt));

    // Step 120 Hz event spring punches (Jump, Breach, Land!) & multi-harmonic cinema shake
    shakeTime += dt;
    shakeAmp = damp(shakeAmp, 0, 2.2, dt);
    fovSpring.step(dt);
    heightSpring.step(dt);

    const kShake =
      (0.016 + 0.012 * (speed / 27) + 0.035 * driftFactor + xSurge * 0.035 + shakeAmp * shakeAmp * 0.34) *
      (1 - liftBlend * 0.7) * (1 - topBlend * 0.9);
    const pe = camRumble * Math.min(1.2, speed / 27) * (1 - topBlend);

    const finalX = currentPos.x + waveNoise(shakeTime, 17, 1) * kShake;
    const finalY =
      Math.max(
        currentPos.y + wormClearLift + waveNoise(shakeTime, 21, 4) * kShake * 1.2 + waveNoise(shakeTime, 47, 2) * pe * 0.012 + heightSpring.at * (1 - liftBlend * 0.85),
        getTerrainHeight(finalX, currentPos.z) + lerp(1.6, 6.8, liftBlend)
      );
    const finalZ = currentPos.z + waveNoise(shakeTime, 19, 2) * kShake;

    camera.position.set(finalX, finalY, finalZ);
    camera.up.set(0, 1, 0);
    camera.lookAt(
      currentLookAt.x + waveNoise(shakeTime, 13, 7) * kShake * 1.6,
      currentLookAt.y + waveNoise(shakeTime, 15, 9) * kShake * 1.6,
      currentLookAt.z
    );
    const finalRoll = (camRoll + waveNoise(shakeTime, 9, 5) * kShake * 0.25 + waveNoise(shakeTime, 39, 3) * pe * 0.0022) * (1 - topBlend);
    if (Math.abs(finalRoll) > 0.0004) {
      camera.rotateZ(finalRoll);
    }

    // Dynamic cinema FOV (speed + Surge + Drift carve + 120 Hz Jump/Breach/Land spring impulse!)
    const speedFov = clamp((speed - 27) / 22, -0.2, 1.0) * 5.5;
    currentFov = damp(currentFov, baseFov + (xSurge * 8.0 + speedFov) * (1 - liftBlend * 0.45), 3.4, dt);
    const finalFov = clamp(currentFov + camOpenFov * (1 - liftBlend * 0.45) + fovSpring.at * (1 - liftBlend * 0.7), 44, 88);
    if (Math.abs(camera.fov - finalFov) > 0.02) {
      camera.fov = finalFov;
      camera.updateProjectionMatrix();
    }
  }

  return {
    update,
    reset,
    addShake,
    onEvent,
    setMode,
    toggleMode,
    getMode,
    getCamHeading,
  };
}
