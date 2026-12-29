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
  const clearWorms = [];
  const lookTargetVec = new THREE.Vector3();

  // Exact 1-to-1 worm girth profile matching wormRenderer.js (wormProfile)
  function evalWormGirth(s, R, len) {
    const head = 0.70 + 0.30 * smoothstep(0, 2.4 * R, s);
    const tail = Math.pow(clamp((len - s) / (Math.min(len, 560) * 0.5), 0, 1), 0.55);
    return R * head * tail;
  }

  // Multi-point dune + carved-bank footprint height around the camera so sharp dune crests
  // and +2.4m carved wake/dive sand ridges NEVER slice through the camera near plane!
  function sampleSafeGroundY(x, z, fx, fz, rx, rz, anchorX, anchorZ) {
    let maxH = getTerrainHeight(x, z);
    const r = 1.75;
    maxH = Math.max(maxH, getTerrainHeight(x + fx * r, z + fz * r));
    maxH = Math.max(maxH, getTerrainHeight(x - fx * r, z - fz * r));
    maxH = Math.max(maxH, getTerrainHeight(x + rx * r, z + rz * r));
    maxH = Math.max(maxH, getTerrainHeight(x - rx * r, z - rz * r));
    // Also check 38% of the sightline toward the rider so a razor dune crest directly in front can't clip!
    const midX = x + (anchorX - x) * 0.38;
    const midZ = z + (anchorZ - z) * 0.38;
    maxH = Math.max(maxH, getTerrainHeight(midX, midZ) - 0.65);
    return maxH;
  }

  const rollTracker = createTracker();
  const reinTracker = createTracker();
  const fovSpring = createSpringImpulse(9, 0.62);    // Ps
  const heightSpring = createSpringImpulse(11, 0.72); // Fs

  let camHeading = 0;
  let topYaw = 0; // Fixed compass heading while in Overhead ('top') mode -> ZERO dizzying camera spin!
  const topPanPos = new THREE.Vector3();
  let topPanReady = false;
  let driftLag = 0;
  let currentFov = 56;
  let wormClearLift = 0;
  let shakeAmp = 0;
  let shakeTime = 0;
  let initialized = false;

  function enterTopMode() {
    // Lock current compass yaw cleanly (0 = North-Up when starting directly in Overhead) and center lazy pan
    topYaw = initialized ? camHeading : 0;
    topPanPos.copy(anchorPos);
    topPanReady = initialized;
  }

  function setMode(newMode) {
    if (MODES.includes(newMode)) {
      const prev = mode;
      mode = newMode;
      if (mode === 'top' && prev !== 'top') enterTopMode();
    }
    return mode;
  }

  function toggleMode() {
    const prev = mode;
    const idx = MODES.indexOf(mode);
    mode = MODES[(idx + 1) % MODES.length];
    if (mode === 'top' && prev !== 'top') enterTopMode();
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
    topYaw = 0;
    camHeading = mode === 'top' ? topYaw : wrapAngle(target.heading || 0);
    driftLag = 0;
    wormClearLift = 0;
    rollTracker.reset();
    reinTracker.reset();
    fovSpring.reset();
    heightSpring.reset();

    const basePt = target.riderWorldPos || target.position;
    anchorPos.copy(basePt);
    topPanPos.copy(anchorPos);
    topPanReady = true;
    const R = target.radius || 3.6;
    const gScale = (R - 2.7) * 0.45;
    let back = lerp(6.2 + gScale * 1.05, 40 + gScale * 3.0, liftBlend);
    let up = lerp(3.05 + gScale * 0.48, 31 + gScale * 2.0, liftBlend);
    let ahead = lerp(9.0, 22.0, liftBlend);
    let high = lerp(2.15, -3.0, liftBlend);

    back = lerp(back, 24 + gScale * 1.8, topBlend);
    up = lerp(up, 228 + gScale * 16.0, topBlend);
    ahead = lerp(ahead, 0.0, topBlend);
    high = lerp(high, -2.0, topBlend);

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

  // Exact 1-to-1 reference 6-iteration cI/lI worm clearance solver across player's FULL spine (s = 0..len)
  // AND all nearby live/dying bots! Eliminates camera clipping on jumps, steep dune crests, and crossing worms.
  function solveWormClearancePass(camX, camY, camZ, hardPass) {
    let outY = camY;
    const RAMP_MULT = 3.0;
    const STEP = 1.25;
    for (let wi = 0; wi < clearWorms.length; wi++) {
      const w = clearWorms[wi];
      const maxReach = w.R * 1.45 * RAMP_MULT + 2.4;
      for (let s = 0; s <= w.len; ) {
        w.sampleFn(s, spinePt);
        const sy = spinePt.y + w.yPad;
        const c = Math.hypot(spinePt.x - camX, spinePt.z - camZ);
        if (c > maxReach) {
          s += Math.max(STEP, c - maxReach);
          continue;
        }
        const isOwnNear = s < w.own;
        const girth = evalWormGirth(s, w.R, w.len);
        // Own near body: covers armor plates (+0.11*R), dorsal crest ridge (+0.11*R), and near-plane pad (0.72m)
        const u = girth + (isOwnNear ? 0.22 : 0.34) * w.R + 0.72;
        s += STEP;

        if (isOwnNear) {
          // NEVER let the camera slip inside OR underneath the player's own worm body when cresting/jumping!
          if (c < u) {
            const capY = sy + Math.sqrt(Math.max(0, u * u - c * c));
            if (capY > outY) outY = capY;
          } else if (!hardPass && sy + u > outY) {
            // Gentle pre-lift right next to own spine crest so transitions over steep dunes feel silky
            const blend = 1.0 - smoothstep(u * 0.9, u * 1.55, c);
            const liftY = outY + (sy + u - outY) * blend;
            if (liftY > outY) outY = liftY;
          }
        } else {
          // Far own tail & all bot worms: allow riding cleanly UNDER high airborne arches (camY < sy - u),
          // otherwise smoothly ramp UP & OVER before contact (pass 0) and hard-clamp outside tube (passes 1..5)!
          if (camY < sy - u) continue;
          if (hardPass) {
            if (c < u) {
              const capY = sy + Math.sqrt(Math.max(0, u * u - c * c));
              if (capY > outY) outY = capY;
            }
          } else if (sy + u > outY) {
            const blend = 1.0 - smoothstep(u * 0.75, u * RAMP_MULT, c);
            const liftY = outY + (sy + u - outY) * blend;
            if (liftY > outY) outY = liftY;
          }
        }
      }
    }
    return outY;
  }

  function solveWormClearance(camX, camY, camZ) {
    if (clearWorms.length === 0) return camY;
    let y = camY;
    for (let iter = 0; iter < 6; iter++) {
      const nextY = solveWormClearancePass(camX, y, camZ, iter > 0);
      if (nextY - y < 0.001) break;
      y = nextY;
    }
    return y;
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
      bodyLength = 120,
      sampleTrail,
      sampleWormSpine = null,
      bots = null,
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

    // Exact reference Bs() yaw blending in Close/Elevated; LOCKED fixed compass yaw in Overhead ('top')!
    // Never spins the world around the player in Overhead mode -> zero motion sickness!
    const ks = (20 * Math.PI) / 180;
    const hDiff = shortestAngleDiff(heading, spineYaw);
    const chaseGoalYaw = spineYaw + lerp(hDiff * 0.95, clamp(hDiff * 0.5, -ks, ks) * lerp(1, 0.6, portrait), smoothstep(0, 0.35, driftLag));
    if (mode === 'top') {
      // Smoothly hold fixed topYaw (zero spin as the worm turns in any direction!)
      camHeading = wrapAngle(camHeading + shortestAngleDiff(topYaw, camHeading) * (1 - Math.exp(-dt * 8)));
    } else {
      camHeading = wrapAngle(camHeading + shortestAngleDiff(chaseGoalYaw, camHeading) * (1 - Math.exp(-dt * 17)));
    }

    anchorPos.x = baseAnchor.x;
    anchorPos.z = baseAnchor.z;
    anchorPos.y = damp(anchorPos.y, safeAnchorY, 12, dt);

    const fx = Math.sin(camHeading);
    const fz = -Math.cos(camHeading);
    const rx = -fz; // right vector = (cos, 0, sin)
    const rz = fx;

    // Soft Deadzone Lazy Pan for Overhead ('top') mode:
    // While the worm stays inside the central comfort zone (~30% of screen), the camera stays rock-steady;
    // once the worm drifts past the zone edge, the camera smoothly glides left/right/up/down without rotating!
    if (!topPanReady || mode !== 'top') {
      topPanPos.x = damp(topPanPos.x, anchorPos.x, 8.0, dt);
      topPanPos.z = damp(topPanPos.z, anchorPos.z, 8.0, dt);
      topPanPos.y = damp(topPanPos.y, anchorPos.y, 8.0, dt);
      topPanReady = true;
    } else {
      const relX = anchorPos.x - topPanPos.x;
      const relZ = anchorPos.z - topPanPos.z;
      // Project player offset onto Overhead camera's screen Right (rx, rz) and Up/Forward (fx, fz) axes
      const screenRightOff = relX * rx + relZ * rz;
      const screenUpOff = relX * fx + relZ * fz;

      const aspect = clamp(camera.aspect || 1.6, 0.55, 2.2);
      const deadUp = 44.0;
      const deadRight = deadUp * aspect * 0.92;
      const maxUp = 92.0;
      const maxRight = maxUp * aspect * 0.92;

      const normEllip = Math.hypot(screenRightOff / deadRight, screenUpOff / deadUp);
      if (normEllip > 1.0) {
        // Target pan sits on the edge of the deadzone so the camera glides gently behind the worm
        const excess = 1.0 - 1.0 / normEllip;
        const targetPanX = topPanPos.x + relX * excess;
        const targetPanZ = topPanPos.z + relZ * excess;
        const panAlpha = 1 - Math.exp(-dt * 2.6);
        topPanPos.x += (targetPanX - topPanPos.x) * panAlpha;
        topPanPos.z += (targetPanZ - topPanPos.z) * panAlpha;
      }

      // Safety leash: even at full Surge speed, worm never drifts past ~60% of half-screen
      const postRelX = anchorPos.x - topPanPos.x;
      const postRelZ = anchorPos.z - topPanPos.z;
      const postRight = postRelX * rx + postRelZ * rz;
      const postUp = postRelX * fx + postRelZ * fz;
      const maxNorm = Math.hypot(postRight / maxRight, postUp / maxUp);
      if (maxNorm > 1.0) {
        const pull = 1.0 - 1.0 / maxNorm;
        topPanPos.x += postRelX * pull;
        topPanPos.z += postRelZ * pull;
      }
      topPanPos.y = damp(topPanPos.y, anchorPos.y, 3.0, dt);
    }

    // Active focus point blends smoothly between rider saddle (Close/Elevated) and lazy-pan center (Overhead)
    const focusX = lerp(anchorPos.x, topPanPos.x, topBlend);
    const focusY = lerp(anchorPos.y, topPanPos.y, topBlend);
    const focusZ = lerp(anchorPos.z, topPanPos.z, topBlend);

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

    // 3rd Camera Style ('top' / Overhead): fixed-angle non-rotating 228m aerial view with soft deadzone pan!
    back = lerp(back, 24 + gScale * 1.8, topBlend);
    up = lerp(up, 228 + gScale * 16.0, topBlend);
    ahead = lerp(ahead, 0.0, topBlend);
    high = lerp(high, -2.0, topBlend);
    baseFov = lerp(baseFov, lerp(64, 78, portrait), topBlend);

    const orbYaw = camHeading + surgeOrbit * (1 - topBlend);
    const ox = Math.sin(orbYaw);
    const oz = -Math.cos(orbYaw);

    desiredPos.set(
      focusX - ox * back + rx * sideOff,
      focusY + up,
      focusZ - oz * back + rz * sideOff
    );
    const groundAtDesired = sampleSafeGroundY(desiredPos.x, desiredPos.z, fx, fz, rx, rz, anchorPos.x, anchorPos.z);
    const minGroundClear = lerp(2.85 + divePull * 0.65, 7.2, liftBlend);
    desiredPos.y = Math.max(desiredPos.y, groundAtDesired + minGroundClear);
    enforceRockClearance(desiredPos);

    desiredLookAt.set(
      focusX + fx * ahead + rx * lookSide,
      focusY + high,
      focusZ + fz * ahead + rz * lookSide
    );

    // Smooth RELATIVE offsets around focus point (rider saddle in Close/Elevated, lazy-pan center in Overhead!)
    desiredPosOff.set(desiredPos.x - focusX, desiredPos.y - focusY, desiredPos.z - focusZ);
    desiredLookOff.set(desiredLookAt.x - focusX, desiredLookAt.y - focusY, desiredLookAt.z - focusZ);
    const yAlpha = 1 - Math.exp(-dt * 12);
    const xzAlpha = 1 - Math.exp(-dt * 18);
    currentPosOff.x += (desiredPosOff.x - currentPosOff.x) * xzAlpha;
    currentPosOff.z += (desiredPosOff.z - currentPosOff.z) * xzAlpha;
    currentPosOff.y += (desiredPosOff.y - currentPosOff.y) * yAlpha;
    currentLookOff.x += (desiredLookOff.x - currentLookOff.x) * xzAlpha;
    currentLookOff.z += (desiredLookOff.z - currentLookOff.z) * xzAlpha;
    currentLookOff.y += (desiredLookOff.y - currentLookOff.y) * yAlpha;

    currentPos.set(focusX + currentPosOff.x, focusY + currentPosOff.y, focusZ + currentPosOff.z);
    currentLookAt.set(focusX + currentLookOff.x, focusY + currentLookOff.y, focusZ + currentLookOff.z);

    // Step 120 Hz event spring punches (Jump, Breach, Land!) & multi-harmonic cinema shake BEFORE clearance
    // so landing dips (heightSpring.at < 0) can NEVER shove the camera downward into the worm or sand!
    shakeTime += dt;
    shakeAmp = damp(shakeAmp, 0, 2.2, dt);
    fovSpring.step(dt);
    heightSpring.step(dt);

    const kShake =
      (0.016 + 0.012 * (speed / 27) + 0.035 * driftFactor + xSurge * 0.035 + shakeAmp * shakeAmp * 0.34) *
      (1 - liftBlend * 0.7) * (1 - topBlend * 0.9);
    const pe = camRumble * Math.min(1.2, speed / 27) * (1 - topBlend);

    const finalX = currentPos.x + waveNoise(shakeTime, 17, 1) * kShake;
    const finalZ = currentPos.z + waveNoise(shakeTime, 19, 2) * kShake;
    const groundAtFinal = sampleSafeGroundY(finalX, finalZ, fx, fz, rx, rz, anchorPos.x, anchorPos.z);
    const preClearY = Math.max(
      currentPos.y +
        waveNoise(shakeTime, 21, 4) * kShake * 1.2 +
        waveNoise(shakeTime, 47, 2) * pe * 0.012 +
        heightSpring.at * (1 - liftBlend * 0.85),
      groundAtFinal + minGroundClear
    );

    // Populate zero-GC active worm clearance list (player full body + nearby live bots)
    clearWorms.length = 0;
    const playerSampler = sampleWormSpine || sampleTrail;
    if (playerSampler && topBlend < 0.75) {
      clearWorms.push({
        sampleFn: playerSampler,
        R: radius,
        len: Math.max(46, bodyLength),
        own: 2.31 * radius + 24,
        yPad: sampleWormSpine ? 0 : radius * 0.24,
      });
    }
    if (bots && topBlend < 0.75) {
      for (let bi = 0; bi < bots.length; bi++) {
        const b = bots[bi];
        if (!b || (!b.alive && !b.dying) || !b._sampleFn) continue;
        if (b.dying && b.deathTime > 1.2) continue;
        const bLen = Math.max(44, (b.displayLength || b.length || 100) * 0.78);
        const reach = bLen + 38;
        const dx = b.x - finalX;
        const dz = b.z - finalZ;
        if (dx * dx + dz * dz > reach * reach) continue;
        clearWorms.push({
          sampleFn: b._sampleFn,
          R: b.radius || 3.6,
          len: bLen,
          own: 0,
          yPad: 0,
        });
      }
    }

    // Instant upward push-out on approach/contact, smooth return back down (reference Zs + Qs!)
    const clearedY = solveWormClearance(finalX, preClearY, finalZ);
    const wormNeed = Math.max(0, clearedY - preClearY);
    wormClearLift = Math.max(wormNeed, damp(wormClearLift, wormNeed, 5.0, dt));
    const finalY = preClearY + wormClearLift;

    camera.position.set(finalX, finalY, finalZ);
    camera.up.set(0, 1, 0);

    // Reference Us() look-pitch guard: whenever worm clearance or a steep dune lifts the camera up,
    // tilt lookAt.y gently downward so the rider ALWAYS stays comfortably framed inside the viewport!
    lookTargetVec.set(
      currentLookAt.x + waveNoise(shakeTime, 13, 7) * kShake * 1.6,
      currentLookAt.y + waveNoise(shakeTime, 15, 9) * kShake * 1.6,
      currentLookAt.z
    );
    if (topBlend < 0.5) {
      const lookDist2D = Math.hypot(lookTargetVec.x - finalX, lookTargetVec.z - finalZ);
      const anchorDist2D = Math.hypot(anchorPos.x - finalX, anchorPos.z - finalZ);
      if (lookDist2D > 0.5 && anchorDist2D > 0.5) {
        const riderFloorY = Math.min(anchorPos.y, safeAnchorY) - 0.15;
        const minPitchDown =
          Math.atan2(finalY - riderFloorY, anchorDist2D) - (currentFov * Math.PI * 0.62) / 360;
        if (Math.atan2(finalY - lookTargetVec.y, lookDist2D) < minPitchDown) {
          lookTargetVec.y = finalY - Math.tan(Math.min(minPitchDown, 1.3)) * lookDist2D;
        }
      }
    }
    camera.lookAt(lookTargetVec);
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
