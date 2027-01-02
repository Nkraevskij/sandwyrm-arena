import * as THREE from 'three';

/**
 * Exact 1-to-1 procedural rider animation & physical waist-wrap rope solver:
 * - Puppet skeleton (lB): identity-space 2-bone IK for both legs & arms, foot flatness,
 *   pelvis/spine/neck orientation, forearm grip twist, and bone-track copy (r$/a$)
 * - Pose generator (wX): wide A-frame base stance (_Y/vz), asymmetric rein hauling (SX),
 *   Surge lean-back & step (wY/TY/EY), Dive/Air crouch (eX), Drift 360° spin (dX/lF),
 *   37°+ pivot lean around outer boot (cX/aX), cylindrical worm-back grounding (xX),
 *   and 12-iteration pelvis reach clamp (iZ)
 * - 120 Hz 2nd-order spring-damper state machine (xF/cF/lF/dF/wF)
 * - Exact waist-wrapping polyline (xZ) + upper convex-hull armor clearance (eQ)
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (e0, e1, v) => {
  const t = clamp((v - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const wrapAngle = (a) => ((((a + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;

const TWO_PI = Math.PI * 2;
const DEG2RAD = Math.PI / 180;

// Exact cF spring & carve parameters
export const RIDER_CFG = Object.freeze({
  roll: 7,
  late: 0,
  flank: 32,
  sink: 1.4,
  fov: 6,
  wake: 1,
  lean: 37,
  whip: 0,
});

function lF(e, { late = RIDER_CFG.late, whip = RIDER_CFG.whip } = RIDER_CFG) {
  const r = 0.42 * Math.max(0, -late);
  const i = clamp((e - r) / (1 - r), 0, 1);
  return TWO_PI * lerp(sstep(0, 1, i), 0.75 * sstep(0, 0.78, i) + 0.25 * sstep(0.72, 0.92, i), whip);
}

function uF(targetFrac, cfg = RIDER_CFG) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (lF(mid, cfg) < targetFrac * TWO_PI) lo = mid;
    else hi = mid;
  }
  return hi;
}

function dF(e, { late = RIDER_CFG.late } = RIDER_CFG) {
  return sstep(0.5 * Math.max(0, late), 1 - 0.45 * Math.max(0, -late), e);
}

const pF = 9.2;
const mF = 0.82;
const hF = 8.2;
const gF = 0.76;
const SUB_DT = 1 / 120;

export function createRiderSpringState() {
  return {
    dir: 1,
    at: 0,
    speed: 0,
    rein: 0,
    tug: 0,
    tugSpeed: 0,
    tuck: 0,
    held: 0,
    y: null,
    give: 0,
    dA: 0,
  };
}

export function stepRiderSpring(n, dt, { slide, steerDir, lean, surgeA, air, y }) {
  // Crisp responsive poseDrift timing (0.76s spin-in, 0.34s/0.54s out)
  if (n.dA <= 0) n.wdir = steerDir;
  const want = slide && n.dir === steerDir;
  n.dA = clamp(n.dA + (want ? dt / 0.76 : -dt / (slide ? 0.34 : 0.54)), 0, 1);

  if (n.dir !== steerDir && n.at < 0.01) {
    n.dir = steerDir;
    n.at = 0;
    n.speed = 0;
  }

  const targetAt = n.dir === steerDir
    ? (slide ? sstep(0, 0.86, n.dA) : sstep(0.22, 1, n.dA))
    : 0;
  const entryWhip = (slide && n.dir === steerDir)
    ? 1.9 * sstep(0, 0.06, n.dA) * (1 - sstep(0.12, 0.30, n.dA))
    : 0;
  const targetTug = lean - n.dir * entryWhip;

  for (let rem = Math.min(dt, 0.1); rem > 1e-6; rem -= SUB_DT) {
    const h = Math.min(rem, SUB_DT);
    n.speed += (pF * pF * (targetAt - n.at) - 2 * mF * pF * n.speed) * h;
    n.at += n.speed * h;
    if (n.at < 0) {
      n.tugSpeed += n.dir * n.speed * 2;
      n.at = 0;
      n.speed = 0;
    }
    n.tugSpeed += (hF * hF * (targetTug - n.tug) - 2 * gF * hF * n.tugSpeed) * h;
    n.tug = clamp(n.tug + n.tugSpeed * h, -1.25, 1.25);
  }

  n.held = (slide && n.at > 0.85) ? n.held + dt : damp(n.held, 0, 5.0, dt);
  n.y = (n.y === null || Math.abs(n.y - y) > 6) ? y : damp(n.y, y, 5.5, dt);
  n.give = damp(n.give, clamp((n.y - y) * 0.28, -0.10, 0.09), 6.0, dt);
  const cVal = dF(n.at) + Math.max(0, n.at - 1);
  n.rein = damp(n.rein, slide ? 0 : lean * 0.3 * (1 - cVal), 7.5, dt);
  n.tuck = damp(n.tuck, air ? 0.42 * (1 - sstep(0, 0.5, surgeA)) : 0, 5.5, dt);
}

export function getFlankFactor(n) {
  return clamp(n.dir * (dF(n.at) + Math.max(0, n.at - 1)), -1.12, 1.12);
}

// ---------- Scratch math helpers for puppet & pose solver ----------
// Large 128-slot pools reset every applyInputs() call so nested IK/pose vectors & quaternions NEVER alias/overwrite!
const _vPool = Array.from({ length: 128 }, () => new THREE.Vector3());
let _vIdx = 0;
const tmpV = () => _vPool[(_vIdx++) & 127];
const tmpVFrom = (arr) => tmpV().set(arr[0], arr[1], arr[2]);
const _qPool = Array.from({ length: 128 }, () => new THREE.Quaternion());
let _qIdx = 0;
const tmpQ = () => _qPool[(_qIdx++) & 127];
const worldPos = (obj) => tmpV().setFromMatrixPosition(obj.matrixWorld);

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

function eB(pose) {
  return tmpQ()
    .setFromAxisAngle(AXIS_Z, pose.bank ?? 0)
    .multiply(tmpQ().setFromAxisAngle(AXIS_Y, pose.turn[0] + (pose.spin ?? 0)))
    .multiply(tmpQ().setFromAxisAngle(AXIS_X, pose.turn[1]))
    .multiply(tmpQ().setFromAxisAngle(AXIS_Z, pose.turn[2]));
}

function projPerp(v, axis) {
  return v.addScaledVector(axis, -v.dot(axis));
}

function localDirWorld(dir, bone) {
  return tmpV().copy(dir).applyQuaternion(bone.getWorldQuaternion(tmpQ()));
}

// ---------- Exact Pose Constants (vz, _Y, wY, TY, eX, tX, iX) ----------
const BASE_POSE = {
  hip: [0, -0.12, -0.08],
  turn: [0, 0.2, 0],
  bend: -0.04,
  arch: -0.15,
  twist: 0.22,
  nod: -0.2,
  bank: 0,
  spin: 0,
  // Natural braced forward-pulling rein stance: hands at waist/lower-chest height with clean V-line down to brow seams!
  hand: [-0.31, 0.94, 0.46],
  blade: [0, -0.18, 1],
  other: [0.32, 0.96, 0.48],
  blade2: [0, -0.18, 1],
  elbow: [-0.54, -0.58, -0.34],
  elbow2: [0.55, -0.55, -0.36],
  firm: 1,
  grip: 0.78,
  splay: 0.8,
  left: [0.42, 0, 0.23, 0.45, 0, 0],
  right: [-0.43, 0, -0.23, -0.6, 0, 0],
};

const vY = { back: 0.34, down: 0.12 };
const yY = { back: 0.38, down: 0.14 };
const bY = [-0.60, -0.78, -0.68];
const xY = 0.28;
const SY = 0.16;
const CY = [0, 1, 2].map((i) => ((i ? 1 : -1) * BASE_POSE.hand[i] + BASE_POSE.other[i]) * 0.5);
const lY = 0.53;
const uY = 0.09;
const dY = 0.985;
const fY = 0.34;

const wY = {
  ...BASE_POSE,
  hip: [0, 0.128, 0],
  turn: [0, 0, 0],
  bend: -0.32,
  arch: 0,
  twist: 0.2,
  nod: -0.06,
  splay: 0,
  hand: [-0.25, 1.24, 0.4],
  other: [0.25, 1.24, 0.4],
  elbow: [-0.55, -0.22, -0.8],
  elbow2: [0.55, -0.22, -0.8],
  left: [0.09, 0, 0.01, 0.1, 0, 0],
  right: [-0.09, 0, -0.01, -0.1, 0, 0],
};

const TY = {
  ...wY,
  hip: [0, 0, 0],
  turn: [0, -0.53, 0],
  bend: -0.28,
  nod: 0.34,
  hand: [-0.21, 1.16, -0.23],
  other: [0.21, 1.16, -0.23],
  elbow: [-0.55, -0.6, -0.6],
  elbow2: [0.55, -0.6, -0.6],
};

// Deep aerodynamic sand-plunge crouch (rider presses chest low against armor & braces cables as worm dives!)
const eX = {
  ...BASE_POSE,
  hip: [0, -0.48, -0.16],
  turn: [0.06, 0.72, 0],
  bend: 0.46,
  arch: 0,
  nod: -0.58,
  hand: [-0.30, 0.48, 0.56],
  other: [0.30, 0.48, 0.58],
  elbow: [-0.46, -0.68, -0.24],
  elbow2: [0.46, -0.68, -0.24],
};

const tX = {
  ...BASE_POSE,
  hip: [0, 0.075, 0],
  turn: [0, 0, 0],
  bend: -0.28,
  arch: 0,
  twist: 0.2,
  nod: 0,
  splay: 0,
  hand: [-0.4, 0.99, 0.36],
  other: [0.4, 0.99, 0.36],
  elbow: [-0.55, -0.22, -0.8],
  elbow2: [0.55, -0.22, -0.8],
  left: [0.12, 0, 0.03, 0.2, 0.15, 0],
  right: [-0.11, 0, -0.02, -0.2, 0.05, 0],
};

const nX = new THREE.Vector3(-0.07, 0.08, 0.24);
const rX = new THREE.Vector3(-0.22, 0.07, 0.20);
const EX = new THREE.Vector3(-0.78, -0.45, -0.42);
const eZ = new THREE.Vector3(-0.56, -0.36, -0.82);
// Anatomically downward-and-back elbow pole during Drift wrap (prevents upward elbow inversion!)
const tZ = new THREE.Vector3(0.72, -0.45, -0.52);
const DEFAULT_LINES = [new THREE.Vector3(1.7, -0.7, 4.1), new THREE.Vector3(-1.7, -0.7, 4.1)];

// Heavy counterweight Drift carve pose: deep torso lean-back (-0.34 rad), braced chest (-0.20 bend),
// low power-pull hand & anatomically grounded downward elbows!
const iX = {
  ...BASE_POSE,
  hip: [0, -0.06, -0.18],
  turn: [0.12, -0.34, -0.22],
  arch: -0.14,
  bend: -0.20,
  twist: -0.28,
  nod: 0.14,
  splay: 0,
  hand: [-0.28, 0.92, 0.22],
  other: [0.46, 1.06, 0.24],
  elbow: [-0.52, -0.64, -0.68],
  elbow2: [0.62, -0.68, -0.55],
  right: [-0.06, 0, 0.12, -0.12, 0, 0],
  left: [0.02, 0, -0.18, 0.30, 0, 0],
};

const VEC_KEYS = ['hip', 'turn', 'hand', 'other', 'blade', 'blade2', 'elbow', 'elbow2'];
const FOOT_KEYS = ['left', 'right'];

function makePoseBuf() {
  return {
    ...BASE_POSE,
    hip: [0, 0, 0],
    turn: [0, 0, 0],
    hand: [0, 0, 0],
    other: [0, 0, 0],
    blade: [0, 1, 0],
    blade2: [0, 1, 0],
    elbow: [0, 0, 0],
    elbow2: [0, 0, 0],
    left: [0, 0, 0, 0, 0, 0],
    right: [0, 0, 0, 0, 0, 0],
    haul: { k: 0, to: [0, 0, 0] },
    haul2: { k: 0, to: [0, 0, 0] },
    full: 0,
    full2: 0,
    wound: { round: 0, belt: 0, hand: 0, at: [0, 0, 0], turn: new THREE.Quaternion() },
  };
}

function blendPose(a, b, t, out) {
  for (const k of VEC_KEYS) {
    for (let i = 0; i < 3; i++) out[k][i] = lerp(a[k][i], b[k][i], t);
  }
  for (const k of FOOT_KEYS) {
    for (let i = 0; i < 5; i++) out[k][i] = lerp(a[k][i], b[k][i], t);
    out[k][5] = 0;
  }
  out.bank = lerp(a.bank ?? 0, b.bank ?? 0, t);
  out.spin = lerp(a.spin ?? 0, b.spin ?? 0, t);
  out.bend = lerp(a.bend, b.bend, t);
  out.arch = lerp(a.arch ?? 0, b.arch ?? 0, t);
  out.twist = lerp(a.twist, b.twist, t);
  out.nod = lerp(a.nod, b.nod, t);
  out.splay = lerp(a.splay, b.splay, t);
  out.grip = lerp(a.grip, b.grip, t);
  return out;
}

function mirrorVec3(src, dst) {
  dst[0] = -src[0];
  dst[1] = src[1];
  dst[2] = src[2];
}
function mirrorFoot(src, dst) {
  mirrorVec3(src, dst);
  dst[3] = -src[3];
  dst[4] = src[4];
}
function mirrorPose(src, dst) {
  dst.bank = -src.bank;
  dst.spin = -src.spin;
  dst.bend = src.bend;
  dst.arch = -src.arch;
  dst.twist = -src.twist;
  dst.nod = src.nod;
  dst.splay = src.splay;
  dst.grip = src.grip;
  mirrorVec3(src.hip, dst.hip);
  dst.turn[0] = -src.turn[0];
  dst.turn[1] = src.turn[1];
  dst.turn[2] = -src.turn[2];
  mirrorVec3(src.other, dst.hand);
  mirrorVec3(src.hand, dst.other);
  mirrorVec3(src.blade2, dst.blade);
  mirrorVec3(src.blade, dst.blade2);
  mirrorVec3(src.elbow2, dst.elbow);
  mirrorVec3(src.elbow, dst.elbow2);
  mirrorFoot(src.right, dst.left);
  mirrorFoot(src.left, dst.right);
  return dst;
}

const _mirrorScratch = makePoseBuf();
const _oX = [0, 0, 0];
const _aZ = [new THREE.Vector3(), new THREE.Vector3()];
const _oZ = [new THREE.Vector3(), new THREE.Vector3()];
const _sZ = new THREE.Vector3();
const _mirroredPuppetCache = new WeakMap();

function getMirroredPuppet(puppet) {
  if (!_mirroredPuppetCache.has(puppet)) {
    const { home, soles, long, sockets } = puppet;
    _mirroredPuppetCache.set(puppet, {
      home,
      soles: [soles[1], soles[0]],
      long: [long[1], long[0]],
      sockets: [sockets[1], sockets[0]].map((v) => new THREE.Vector3(-v.x, v.y, v.z)),
    });
  }
  return _mirroredPuppetCache.get(puppet);
}

const xX = (x, z, R, slope) => -(x * x) / (2 * R) + z * slope;

function SX(handArr, lineTarget, extend, pull, w, backAmt, downAmt) {
  const dir = tmpV().copy(lineTarget).sub(tmpVFrom(handArr)).normalize();
  handArr[0] = handArr[0] - Math.sign(w) * (0.14 * pull + 0.10 * extend) + dir.x * fY * extend;
  handArr[1] = handArr[1] - downAmt * pull + dir.y * fY * extend;
  handArr[2] = Math.max(0.06, handArr[2] - backAmt * pull + dir.z * fY * extend);
}

function CX(handArr, targetVec, wrapK, wrapDir, gripK, outArr) {
  tmpV()
    .subVectors(targetVec, tmpVFrom(handArr))
    .normalize()
    .lerp(wrapDir, wrapK)
    .lerp(AXIS_Y, gripK)
    .normalize()
    .toArray(outArr);
}

function EY(puppet, R, slope) {
  const r = TY;
  const legVec = tmpV().set(0, Math.cos(lY), -Math.sin(lY)).multiplyScalar(puppet.long[0] * dY);
  const midSock = tmpV().addVectors(puppet.sockets[0], puppet.sockets[1]).multiplyScalar(0.5).applyQuaternion(eB(r));
  r.hip[1] = puppet.soles[0] + xX(r.left[0], 0, R, slope) + legVec.y - midSock.y - puppet.home.y;
  r.hip[2] = legVec.z - midSock.z;
  return r;
}

function rotXYAround(arr, ang, pivX, pivY, homeY = 0) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const x = arr[0];
  const y = arr[1];
  arr[0] = pivX + (x - pivX) * c - (y + homeY - pivY) * s;
  arr[1] = pivY + (x - pivX) * s + (y + homeY - pivY) * c - homeY;
  return arr;
}

function rotXYVec(arr, ang) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const x = arr[0];
  const y = arr[1];
  arr[0] = x * c - y * s;
  arr[1] = x * s + y * c;
}

function rotXZVec(arr, ang) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const x = arr[0];
  const z = arr[2];
  arr[0] = x * c - z * s;
  arr[2] = x * s + z * c;
}

function aX(puppet, leanRad) {
  const n = iX;
  const legV = tmpV().set(0, 1, -0.16).setLength(puppet.long[1] * dY);
  const hipV = tmpV()
    .set(n.right[0], puppet.soles[1], n.right[2])
    .add(legV)
    .sub(tmpV().copy(puppet.sockets[1]).applyQuaternion(eB(n)));
  n.hip[0] = hipV.x;
  n.hip[1] = hipV.y - puppet.home.y;
  n.hip[2] = hipV.z;
  n.bank = leanRad;
  const qBank = eB(n);
  n.bank = 0;
  const hipRot = rotXYAround(tmpVFrom(n.hip).toArray(_oX), leanRad, n.right[0], puppet.soles[1], puppet.home.y);
  const leftSock = tmpV().copy(puppet.sockets[0]).applyQuaternion(qBank);
  leftSock.x += hipRot[0];
  leftSock.y += hipRot[1] + puppet.home.y;
  leftSock.z += hipRot[2];
  const maxL = puppet.long[0] * 0.97;
  const dx = Math.sqrt(Math.max(0, maxL * maxL - (leftSock.y - puppet.soles[0]) ** 2 - (leftSock.z - n.left[2]) ** 2));
  n.left[0] = clamp(leftSock.x + dx, n.right[0] - 0.14, n.right[0] + 0.14);
  return n;
}

function cX(pose, leanRad, pivX, pivY, puppet) {
  pose.bank += leanRad;
  rotXYAround(pose.hip, leanRad, pivX, pivY, puppet.home.y);
  rotXYAround(pose.hand, leanRad, pivX, pivY);
  rotXYAround(pose.other, leanRad, pivX, pivY);
  rotXYVec(pose.elbow, leanRad);
  rotXYVec(pose.elbow2, leanRad);
}

function dX(pose, spinRad) {
  pose.spin = -spinRad;
  rotXZVec(pose.hip, spinRad);
  rotXZVec(pose.hand, spinRad);
  rotXZVec(pose.elbow, spinRad);
  rotXZVec(pose.elbow2, spinRad);
  rotXZVec(pose.left, spinRad);
  rotXZVec(pose.right, spinRad);
  pose.left[3] -= spinRad;
  pose.right[3] -= spinRad;
}

function uX(handPos, pinPos, R) {
  const cy = -R * 1.02;
  const out = tmpV().copy(pinPos);
  const probe = tmpV();
  let best = 0;
  for (let i = 1; i < 24; i++) {
    const t = i / 24;
    probe.lerpVectors(handPos, pinPos, t);
    const rad = Math.hypot(probe.x, probe.y - cy);
    const need = R * 1.02 - rad;
    if (need / t > best) {
      best = need / t;
      out.set(probe.x * (rad + need) / Math.max(1e-4, rad), cy + (probe.y - cy) * (rad + need) / Math.max(1e-4, rad), probe.z);
    }
  }
  return out;
}

function iZ(pose, puppet) {
  const q = eB(pose);
  const hip = tmpV().set(pose.hip[0], puppet.home.y + pose.hip[1], pose.hip[2]);
  for (let s = 0; s < 2; s++) {
    const f = pose[FOOT_KEYS[s]];
    _aZ[s].copy(puppet.sockets[s]).applyQuaternion(q);
    _oZ[s].set(f[0], f[1] + puppet.soles[s] + Math.max(0, f[4]) * 0.12, f[2]);
  }
  for (let it = 0; it < 12; it++) {
    let maxOver = 0;
    for (let s = 0; s < 2; s++) {
      _sZ.subVectors(_oZ[s], hip).sub(_aZ[s]);
      const over = _sZ.length() - puppet.long[s] * 0.99;
      if (over > 0) {
        hip.addScaledVector(_sZ.normalize(), over);
        if (over > maxOver) maxOver = over;
      }
    }
    if (maxOver < 1e-4) break;
  }
  pose.hip[0] = hip.x;
  pose.hip[1] = hip.y - puppet.home.y;
  pose.hip[2] = hip.z;
}

/**
 * Exact 1-to-1 wX() pose generator!
 */
export function computeRiderPose(
  {
    at = 0,
    dir = 1,
    held = 0,
    tug = 0,
    tugSpeed = 0,
    surge = 0,
    tuck = 0,
    give = 0,
    rush = 0,
    t = 0,
    R = 3,
    slope = 0,
    lines = null,
  },
  puppet,
  out = makePoseBuf()
) {
  const m = dir < 0 ? -1 : 1;
  const h = m > 0 ? puppet : getMirroredPuppet(puppet);
  const g = clamp(at, 0, 1);
  const notDrift = 1 - sstep(0, 0.5, g);
  const spinRad = lF(g);
  const spinFrac = spinRad / TWO_PI;
  const lineL = tmpV().copy(lines ? lines[0] : DEFAULT_LINES[0]);
  const lineR = tmpV().copy(lines ? lines[1] : DEFAULT_LINES[1]);

  let S = blendPose(BASE_POSE, BASE_POSE, 0, out);
  S.haul.k = 0;
  S.haul2.k = 0;
  S.full = 0;
  S.full2 = 0;
  S.haul.to.fill(0);
  S.haul2.to.fill(0);

  if (surge > 0) {
    const e = sstep(0, 0.5, surge);
    blendPose(S, wY, e, S);
    blendPose(S, EY(puppet, R, slope), sstep(0.42, 1, surge), S);
    S.left[1] += 0.05 * Math.sin(Math.PI * sstep(0, 0.6, e));
    S.right[1] += 0.05 * Math.sin(Math.PI * sstep(0.4, 1, e));
  }

  // Dive/Air tuck ALWAYS overrides idle & residual drift so pressing Dive (S) immediately crouches the rider cleanly!
  const C = sstep(0, 1, tuck);
  if (tuck > 0) blendPose(S, eX, C, S);

  const w = tug * notDrift * (1 - 0.5 * surge) * (1 - 0.6 * C);
  const T = Math.max(0, w);
  const E = Math.max(0, -w);
  const D = T + E;
  const O = (1 - surge) * (1 - C);
  const ee = Math.min(1, D) * O;

  if (surge > 0) {
    const k = 0.68 * sstep(0.05, 0.7, surge) * notDrift * (1 - C);
    S.haul.k = k * (1 - 0.6 * T);
    S.haul2.k = k * (1 - 0.6 * E);
    lineR.toArray(S.haul.to);
    lineL.toArray(S.haul2.to);
  } else if (D > 0.04 && O > 0.05) {
    // Gently align extended guiding arm forward along its cable without pulling across chest!
    S.haul.k = clamp(E * 0.22 * O, 0, 0.24);
    S.haul2.k = clamp(T * 0.22 * O, 0, 0.24);
    lineR.toArray(S.haul.to);
    lineL.toArray(S.haul2.to);
  }

  // 100% Symmetric heavy counterweight cable haul for BOTH left (w < 0) and right (w > 0) turns!
  // Cancels out the asymmetric surfer-stance rest twist/arch as turn builds so left turns NEVER over-twist +90°!
  const turnVel = clamp(tugSpeed * 0.14, -0.40, 0.40) * notDrift * O;
  const shiftBounce = Math.min(0.08, Math.abs(turnVel) * 0.18);
  const struggleWave = (Math.sin(t * 2.35) * 0.72 + Math.sin(t * 4.4 + 0.9) * 0.28) * Math.min(1, D) * O;
  const liveHaul = 1.0 + struggleWave * 0.16 + Math.abs(turnVel) * 0.22;

  S.hip[0] -= 0.34 * w + turnVel * 0.10;
  S.hip[1] -= 0.165 * D + shiftBounce + struggleWave * 0.024;
  S.hip[2] -= 0.20 * D + struggleWave * 0.030;
  S.turn[0] -= 0.30 * w + turnVel * 0.12;
  S.turn[1] -= 0.30 * D + struggleWave * 0.050;
  S.bank += 0.34 * w + turnVel * 0.12;
  S.bend -= 0.18 * D - struggleWave * 0.045;
  // Blend rest arch/twist smoothly to neutral during turn so left & right turns are mirror-clean!
  S.arch = S.arch * (1 - 0.65 * ee) + 0.24 * w + struggleWave * 0.03 * Math.sign(w || 1);
  S.twist = S.twist * (1 - 0.72 * ee) - 0.38 * w - turnVel * 0.14;
  S.nod += 0.20 * D;
  S.lookYaw = -0.32 * w * O;
  S.shoulderPull = clamp(w * 0.85 + turnVel * 0.30, -0.95, 0.95) * O;

  // Dynamic boot edge-brace & weight transfer during normal steering turns
  if (D > 0.01 && O > 0.05) {
    S.left[0] += (0.065 * T - 0.035 * E) * O;
    S.left[3] += (0.16 * E - 0.12 * T) * O;
    S.left[4] += 0.15 * T * O; // outer boot presses toe / lifts heel into carve
    S.right[0] -= (0.065 * E - 0.035 * T) * O;
    S.right[3] += (-0.16 * T + 0.12 * E) * O;
    S.right[4] += 0.15 * E * O;
  }

  for (let i = 0; i < 3; i++) {
    const sgn = i ? 1 : -1;
    S.hand[i] += (sgn * CY[i] - BASE_POSE.hand[i]) * ee;
    S.other[i] += (CY[i] - BASE_POSE.other[i]) * ee;
    S.elbow[i] = lerp(S.elbow[i], bY[i], Math.min(1, T) * O);
    S.elbow2[i] = lerp(S.elbow2[i], sgn * bY[i], Math.min(1, E) * O);
  }

  const backAmt = lerp(yY.back, vY.back, O) * liveHaul;
  const downAmt = lerp(yY.down, vY.down, O) * liveHaul;
  SX(S.hand, lineR, E, T, w, backAmt, downAmt);
  SX(S.other, lineL, T, E, w, backAmt, downAmt);

  let re = 0;
  let ie = null;
  if (g > 0 && C < 0.85) {
    if (m < 0) S = mirrorPose(out, _mirrorScratch);
    const activeLine = m > 0 ? tmpV().copy(lineL) : tmpV().set(-lineR.x, lineR.y, lineR.z);
    const r = sstep(0.03, 0.26, g);
    const i = sstep(0.5, 1, spinFrac);
    const leanRad = (RIDER_CFG.lean * DEG2RAD + uY * (1 - Math.exp(-held / 2.2))) * dF(g) + Math.max(0, at - 1) * 0.7;
    const prevOther = tmpVFrom(S.other);
    const carvePose = aX(h, leanRad);

    blendPose(S, tX, r, S);
    blendPose(S, carvePose, i, S);
    if (m < 0) {
      S.arch += lerp(0.3 * r, 0.42, i);
      S.twist -= 0.3 * sstep(0.85, 1, spinFrac);
    }
    dX(S, spinRad);
    S.hip[1] -= 0.09 * Math.sin(Math.PI * sstep(0, 0.2, g));
    S.left[1] += 0.05 * Math.sin(Math.PI * sstep(0.05, 0.8, g));

    const c = sstep(uF(0.87), 1, g);
    const d = sstep(0.02, 0.24, g) * (1 - c);
    const flatDir = tmpV().set(activeLine.x, 0, activeLine.z).normalize();
    const chestPt = tmpV().set(S.hip[0], puppet.home.y + S.hip[1] + 0.99, S.hip[2]).addScaledVector(flatDir, 0.1);
    const kick = 0.42 * (m > 0 ? E : T) * Math.sin(Math.PI * sstep(0, 0.2, g));
    prevOther
      .lerp(tmpVFrom(carvePose.other), sstep(0.4, 0.75, spinFrac))
      .lerp(chestPt, d)
      .addScaledVector(flatDir, kick)
      .toArray(S.other);

    const pivX = S.right[0] * i;
    cX(S, leanRad, pivX, h.soles[1] + xX(pivX, 0, R, slope), puppet);
    re = sstep(0.02, 0.22, g);

    // Heavy rhythmic tug-of-war counterweight heave while holding a big Drift carve (feel the 50-ton pull!)
    const carveHold = sstep(0.55, 0.95, g);
    if (carveHold > 0.01) {
      const heave = (Math.sin(t * 2.6) * 0.65 + Math.sin(t * 5.2 + 0.7) * 0.35) * carveHold;
      S.turn[1] -= 0.075 * carveHold + heave * 0.045;
      S.bend -= 0.065 * carveHold + heave * 0.04;
      S.hip[2] -= 0.08 * carveHold + heave * 0.03;
      S.hip[1] -= 0.04 * carveHold + heave * 0.02;
      S.shoulderPull = -m * (0.95 * carveHold + heave * 0.20);
    }

    const qHip = eB(S);
    const hipW = tmpV().set(S.hip[0], puppet.home.y + S.hip[1], S.hip[2]);
    const wrapPhase = sstep(0.57, 0.99, spinFrac);
    const wrapHand = tmpV().copy(nX).lerp(rX, wrapPhase).applyQuaternion(qHip).add(hipW);
    tmpVFrom(S.hand).lerp(wrapHand, re).toArray(S.hand);
    tmpVFrom(S.elbow).lerp(tmpV().copy(EX).lerp(eZ, wrapPhase).applyQuaternion(qHip), re).toArray(S.elbow);
    tmpVFrom(S.elbow2).lerp(tmpV().copy(tZ).applyQuaternion(qHip), d).toArray(S.elbow2);

    ie = uX(tmpVFrom(S.other), activeLine, R);
    ie.x *= m;
    if (m < 0) S = mirrorPose(_mirrorScratch, out);

    if (m > 0) S.full2 = d;
    else S.full = d;

    const ae = 1 - sstep(0, 0.22, g);
    S.haul.k = S.haul.k * ae + (m < 0 ? c * 0.58 : 0);
    S.haul2.k = S.haul2.k * ae + (m > 0 ? c * 0.58 : 0);
    (m < 0 ? ie : lineR).toArray(S.haul.to);
    (m > 0 ? ie : lineL).toArray(S.haul2.to);
  }

  // Fluid, weighty human breathing & dune-wave knee absorption (zero high-frequency jitter!)
  const wavePump = Math.sin(t * 2.15) * 0.026 * notDrift * (1 - 0.45 * surge);
  const breath = Math.sin(t * 1.45) * 0.018;
  S.hip[0] += (Math.sin(t * 1.35) * 0.020 + Math.sin(t * 2.7) * 0.006) * notDrift * (1 - surge);
  S.hip[1] += (give * 0.95 + wavePump + breath * 0.4) * lerp(0.25, 1, notDrift) * (1 - 0.60 * surge);
  S.bend += (-give * 0.72 - wavePump * 0.65 + breath * 0.9) * notDrift;
  S.arch += Math.sin(t * 1.15 + 1.0) * 0.024;

  const ae = rush * notDrift;
  const oe = Math.sin(t * 3.1) * 0.65 + Math.sin(t * 4.8 + 1.2) * 0.35;
  S.hip[1] += ae * (oe * 0.010 - 0.026) * (1 - surge);
  S.hip[2] -= ae * oe * 0.004 * (1 - surge);
  S.turn[1] += ae * (0.045 - oe * 0.014) * (1 - surge);
  S.bend += ae * (Math.sin(t * 2.2) * 0.018 + Math.sin(t * 3.6 + 1.7) * 0.010);
  S.nod += give * 0.45 * notDrift;

  const se = Math.sin(t * 2.8) * 0.008;
  S.hand[1] += (se - give * 0.18) * notDrift;
  S.other[1] -= (se + give * 0.18) * notDrift;

  for (const fk of FOOT_KEYS) {
    const f = S[fk];
    f[1] += xX(f[0], f[2], R, slope);
    f[4] -= Math.atan(slope) * Math.cos(f[3]);
    f[5] = -f[0] / R;
  }

  iZ(S, puppet);
  // Keep wrists firmly aligned straight along forearms (0.82 -> zero upward "hands-up" wrist bend!)
  S.grip = 0.82 * (1 - re) + 0.55 * re;

  const ce = tmpV().set(0.62 * m, 0.7, 0.35).applyQuaternion(eB(S));
  CX(S.hand, m < 0 && ie ? ie : lineR, m > 0 ? re : 0, ce, 0.08 * (1 - re), S.blade);
  CX(S.other, m > 0 && ie ? ie : lineL, m > 0 ? 0 : re, ce, 0.08 * (1 - re), S.blade2);

  S.wound.round = spinRad;
  S.wound.belt = re;
  S.wound.hand = m > 0 ? 1 : 0; // 1 = right hand (arms[0]), 0 = left hand (arms[1])
  S.wound.at[0] = S.hip[0];
  S.wound.at[1] = puppet.home.y + S.hip[1];
  S.wound.at[2] = S.hip[2];
  S.wound.turn.copy(eB(S));
  return S;
}

// ---------- Exact 1-to-1 Puppet IK Class (lB) ----------
const rB = 0.28;
const iB = [0.86, 0.96];
const aB = 0.6;

/**
 * Clones ONLY the lightweight Bone hierarchy (no meshes!) from a Mixamo SkinnedMesh scene,
 * normalizes it to 1.80m human height standing at y = 0 facing +Z at identity world transform,
 * solves exact lB IK every frame, and copies the solved bone quaternions & Hips position
 * directly onto the rendered Mixamo SkinnedMesh!
 */
export class ReferenceRiderPuppet {
  constructor(renderedScene) {
    renderedScene.updateMatrixWorld(true);

    // Measure raw height & foot floor of renderedScene in its rest T-pose
    const rawBox = new THREE.Box3().setFromObject(renderedScene);
    const rawH = Math.max(0.001, rawBox.max.y - rawBox.min.y);
    const normScale = 1.80 / rawH;
    const normFloorY = -rawBox.min.y * normScale;

    // Build a clean detached bone-only clone hierarchy at identity world transform (1.80m tall, feet at y=0, facing +Z)
    const root = new THREE.Group();
    const bonePairs = [];
    const byCleanName = new Map();

    // Find the Armature / Hips ancestor
    let hipsOrig = null;
    renderedScene.traverse((o) => {
      if (!hipsOrig && o.isBone && /hips$/i.test(o.name)) hipsOrig = o;
    });
    if (!hipsOrig) {
      throw new Error('ReferenceRiderPuppet: no Hips bone found in riderAnimatedScene');
    }

    // Clone the chain from renderedScene down to all bones so parent transforms (e.g. 0.01 FBX cm scale) are 100% identical!
    const cloneMap = new Map();
    function cloneBoneTree(src) {
      const dst = src.isBone ? new THREE.Bone() : new THREE.Object3D();
      dst.name = src.name;
      dst.position.copy(src.position);
      dst.quaternion.copy(src.quaternion);
      dst.scale.copy(src.scale);
      cloneMap.set(src, dst);
      if (src.isBone) {
        const clean = src.name.replace(/^mixamorig:?/i, '');
        byCleanName.set(clean, dst);
        // Synchronized smooth rates so arms NEVER lag behind Hips during turns or 360° Drift spins (zero rubber-arm twist!)
        let smoothRate = 15.0;
        if (/^(Hips|(Left|Right)(UpLeg|Leg|Foot|Toe))/i.test(clean)) smoothRate = 16.0;
        else if (/^(Spine|LeftShoulder|RightShoulder)/i.test(clean)) smoothRate = 15.0;
        else if (/^((Left|Right)(Arm|ForeArm|Hand)|Neck|Head)$/i.test(clean)) smoothRate = 15.0;
        else if (/Hand(Thumb|Index|Middle|Ring|Pinky)/i.test(clean)) smoothRate = 40.0;
        bonePairs.push({
          puppetBone: dst,
          renderBone: src,
          restQuat: src.quaternion.clone(),
          restPos: src.position.clone(),
          isHips: /^hips$/i.test(clean),
          smoothRate,
        });
      }
      for (const ch of src.children) {
        if (ch.isBone || hasBoneDescendant(ch)) {
          dst.add(cloneBoneTree(ch));
        }
      }
      return dst;
    }
    function hasBoneDescendant(node) {
      if (node.isBone) return true;
      for (const ch of node.children) if (hasBoneDescendant(ch)) return true;
      return false;
    }

    const clonedTop = cloneBoneTree(renderedScene);
    clonedTop.scale.multiplyScalar(normScale);
    clonedTop.position.set(0, normFloorY, 0);
    root.add(clonedTop);
    root.updateMatrixWorld(true);

    const getBone = (name) => byCleanName.get(name) || null;

    this.root = root;
    this.normScale = normScale;
    this.normFloorY = normFloorY;
    this.bonePairs = bonePairs;
    // Verified from rider_animated.glb rest axes: +Y = fingers, +Z = palm normal,
    // RightHand +X = thumb edge, LeftHand -X = thumb edge! Using (+1,0,0) (mirrored to (-1,0,0) for Left in arm())
    // aligns BOTH closed fists into a true thumb-forward/up hammer rope grip instead of palm-out!
    this.tip = new THREE.Vector3(1, 0, 0);
    this.hips = getBone('Hips');
    this.back = ['Spine', 'Spine1', 'Spine2'].map(getBone).filter(Boolean);
    this.neck = getBone('Neck') || getBone('Head');
    this.shoulders = ['Right', 'Left'].map((s) => getBone(s + 'Shoulder'));
    // Note: in lB, arms[0] = Right (hand), arms[1] = Left (other); legs[0] = Left, legs[1] = Right!
    this.arms = ['Right', 'Left'].map((s) => [getBone(s + 'Arm'), getBone(s + 'ForeArm'), getBone(s + 'Hand')]);
    this.legs = ['Left', 'Right'].map((s) => [getBone(s + 'UpLeg'), getBone(s + 'Leg'), getBone(s + 'Foot')]);

    // Relax T-pose clavicles slightly down so arms hang naturally like ARRAKEEN's idle rest frame!
    this.stand();
    this.home = this.hips.getWorldPosition(new THREE.Vector3());
    this.sockets = this.legs.map(([up]) => up.getWorldPosition(new THREE.Vector3()).sub(this.home));
    this.long = this.legs.map(([up, lo, ft]) => {
      const a = up.getWorldPosition(new THREE.Vector3());
      const b = lo.getWorldPosition(new THREE.Vector3());
      const c = ft.getWorldPosition(new THREE.Vector3());
      return a.distanceTo(b) + b.distanceTo(c);
    });
    this.armLens = this.arms.map(([up, lo, hd]) => {
      if (!up || !lo || !hd) return 0.56;
      const a = up.getWorldPosition(new THREE.Vector3());
      const b = lo.getWorldPosition(new THREE.Vector3());
      const c = hd.getWorldPosition(new THREE.Vector3());
      return a.distanceTo(b) + b.distanceTo(c);
    });
    this.armReachScale = clamp(((this.armLens[0] + this.armLens[1]) * 0.5) / 0.56, 0.65, 1.15);
    this.soles = this.legs.map(([, , ft]) => ft.getWorldPosition(new THREE.Vector3()).y);
    this.flat = this.legs.map(([, , ft]) => ft.getWorldQuaternion(new THREE.Quaternion()));
    this.legs.forEach(([, , ft], idx) => {
      const toe = ft.children[0];
      const toeDir = (toe ? toe.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, 0, 1))
        .sub(ft.getWorldPosition(new THREE.Vector3()));
      this.flat[idx].premultiply(new THREE.Quaternion().setFromAxisAngle(AXIS_Y, -Math.atan2(toeDir.x, toeDir.z)));
    });

    // Precompute tight closed-fist finger grip quaternions so both hands firmly wrap around the ropes!
    this.fingerCurls = [];
    const fingerSpecs = [
      { re: /^(Left|Right)Hand(Index|Middle|Ring|Pinky)1$/i, rx: 1.15 },
      { re: /^(Left|Right)Hand(Index|Middle|Ring|Pinky)2$/i, rx: 1.35 },
      { re: /^(Left|Right)Hand(Index|Middle|Ring|Pinky)3$/i, rx: 0.95 },
      { re: /^(Left|Right)HandThumb1$/i, rx: 0.55, rz: 0.45 },
      { re: /^(Left|Right)HandThumb2$/i, rx: 0.75 },
      { re: /^(Left|Right)HandThumb3$/i, rx: 0.65 },
    ];
    for (const p of this.bonePairs) {
      const clean = p.puppetBone.name.replace(/^mixamorig:?/i, '');
      for (const spec of fingerSpecs) {
        if (spec.re.test(clean)) {
          const isLeft = /^Left/i.test(clean);
          const qCurl = new THREE.Quaternion().setFromEuler(
            new THREE.Euler(spec.rx || 0, 0, (spec.rz || 0) * (isLeft ? -1 : 1), 'XYZ')
          );
          this.fingerCurls.push({
            bone: p.puppetBone,
            curledQuat: p.restQuat.clone().multiply(qCurl).normalize(),
          });
          break;
        }
      }
    }

    this.hasSmoothed = false;
    this.poseBuf = makePoseBuf();
  }

  stand() {
    for (const p of this.bonePairs) {
      p.puppetBone.quaternion.copy(p.restQuat);
      if (p.isHips) p.puppetBone.position.copy(p.restPos);
    }
    if (this.fingerCurls) {
      for (const fc of this.fingerCurls) {
        fc.bone.quaternion.copy(fc.curledQuat);
      }
    }
    this.root.updateMatrixWorld(true);
    // Gently drop T-pose shoulders into a natural athletic rider stance
    if (this.shoulders[0]) this.turn(this.shoulders[0], tmpQ().setFromAxisAngle(AXIS_Z, 0.14));
    if (this.shoulders[1]) this.turn(this.shoulders[1], tmpQ().setFromAxisAngle(AXIS_Z, -0.14));
  }

  turn(bone, deltaWorldQuat) {
    if (!bone || !bone.parent) return;
    const parentQ = bone.parent.getWorldQuaternion(tmpQ());
    bone.quaternion
      .premultiply(tmpQ().copy(parentQ).invert().multiply(deltaWorldQuat).multiply(parentQ))
      .normalize();
    bone.updateMatrixWorld(true);
  }

  swing(bone, curDir, targetDir) {
    const a = tmpV().copy(curDir);
    const b = tmpV().copy(targetDir);
    if (a.lengthSq() < 1e-8 || b.lengthSq() < 1e-8) return;
    this.turn(bone, tmpQ().setFromUnitVectors(a.normalize(), b.normalize()));
  }

  reach(chain, targetPos, poleDir) {
    const [upper, lower, end] = chain;
    if (!upper || !lower || !end) return;
    const o = worldPos(upper);
    const s = o.distanceTo(worldPos(lower));
    const c = worldPos(lower).distanceTo(worldPos(end));
    const l = tmpV().subVectors(targetPos, o);
    const u = clamp(l.length(), Math.abs(s - c) + 0.02, (s + c) * 0.995);
    if (l.lengthSq() < 1e-8) l.set(0, -1, 0);
    else l.normalize();
    const d = tmpV().copy(poleDir).addScaledVector(l, -poleDir.dot(l));
    if (d.lengthSq() < 1e-6) d.set(0, 0, 1);
    else d.normalize();
    const f = (s * s - c * c + u * u) / (2 * u);
    const p = tmpV().copy(o).addScaledVector(l, f).addScaledVector(d, Math.sqrt(Math.max(0, s * s - f * f)));
    this.swing(upper, worldPos(lower).sub(o), p.sub(o));
    this.swing(lower, worldPos(end).sub(worldPos(lower)), tmpV().copy(o).addScaledVector(l, u).sub(worldPos(lower)));
  }

  step(idx, footArr, pose, kneePoleBase) {
    const chain = this.legs[idx];
    const yaw = footArr[3];
    const pitch = footArr[4];
    const roll = footArr[5] ?? 0;
    const pole = pose.splay
      ? tmpV().copy(kneePoleBase).applyAxisAngle(AXIS_Y, (yaw - pose.turn[0] - (pose.spin ?? 0)) * pose.splay)
      : kneePoleBase;
    this.reach(
      chain,
      tmpV().set(footArr[0], footArr[1] + this.soles[idx] + Math.max(0, pitch) * 0.12, footArr[2]),
      pole
    );
    const targetFootQ = tmpQ()
      .setFromAxisAngle(AXIS_Z, roll)
      .multiply(tmpQ().setFromAxisAngle(AXIS_Y, yaw))
      .multiply(tmpQ().setFromAxisAngle(AXIS_X, pitch))
      .multiply(this.flat[idx]);
    this.turn(chain[2], targetFootQ.multiply(chain[2].getWorldQuaternion(tmpQ()).invert()));
  }

  hauled(chain, handArr, haul, own, full) {
    const a = worldPos(chain[0]);
    const o = a.distanceTo(worldPos(chain[1])) + worldPos(chain[1]).distanceTo(worldPos(chain[2]));
    const s = own ? tmpVFrom(handArr).multiplyScalar(o) : tmpVFrom(handArr).sub(a).multiplyScalar(this.armReachScale);
    const c = lerp(iB[0], 0.94, full) * o;
    const l = lerp(iB[1], 0.985, full) * o;
    const u = s.length();
    if (u > c) s.setLength(c + (l - c) * (1 - Math.exp((c - u) / (l - c))));
    const d = s.add(a);
    if (!haul || haul.k <= 0) return d;
    return d.lerp(tmpVFrom(haul.to).sub(a).setLength(o * 0.88).add(a), haul.k);
  }

  hold(chain, tipDir, targetDir, grip = 0) {
    const [, fore, hand] = chain;
    if (!fore || !hand) return;
    const o = worldPos(hand).sub(worldPos(fore)).normalize();
    if (grip > 0) {
      const qAlign = tmpQ().setFromUnitVectors(localDirWorld(AXIS_Y, hand), o);
      this.turn(hand, tmpQ().slerp(qAlign, grip));
    }
    const s = projPerp(localDirWorld(tipDir, hand), o);
    const c = projPerp(tmpV().copy(targetDir).normalize(), o).multiplyScalar(aB).add(projPerp(tmpV().copy(AXIS_Y), o));
    if (s.length() > 0.1 && c.length() > 0.02) {
      // Anatomical forearm pronation/supination clamp (±92° -> full natural vertical-thumb rope grip, ZERO 180° twist!)
      const rawAng = Math.atan2(tmpV().crossVectors(s, c).dot(o), s.dot(c));
      const ang = clamp(rawAng, -1.60, 1.60);
      const t = lerp(0.55, 0.72, grip);
      this.turn(fore, tmpQ().setFromAxisAngle(o, ang * t));
      this.turn(hand, tmpQ().setFromAxisAngle(o, ang * (1 - t)));
    }
    if (grip >= 1) return;
    const lim = rB * (1 - grip);
    const u = tmpQ().setFromUnitVectors(localDirWorld(tipDir, hand), tmpV().copy(targetDir).normalize());
    const d = localDirWorld(AXIS_Y, hand);
    const evalAng = (t) => tmpV().copy(d).applyQuaternion(tmpQ().slerp(u, t)).angleTo(o);
    let p = 1;
    if (evalAng(1) > lim) {
      let hi = 1;
      p = 0;
      for (let i = 0; i < 12; i++) {
        const mid = (p + hi) * 0.5;
        if (evalAng(mid) > lim && evalAng(mid) > evalAng(p)) hi = mid;
        else p = mid;
      }
    }
    this.turn(hand, tmpQ().slerp(u, p));
  }

  arm(pose, elbow2 = pose.elbow2) {
    const { blade, blade2, own, grip = 0 } = pose;
    const tip = this.tip;
    const rightArm = this.arms[0];
    const leftArm = this.arms[1];
    this.reach(rightArm, this.hauled(rightArm, pose.hand, pose.haul, own, pose.full ?? 0), tmpVFrom(pose.elbow));
    this.reach(leftArm, this.hauled(leftArm, pose.other, pose.haul2, own, pose.full2 ?? 0), tmpVFrom(elbow2));
    if (pose.firm) this.hold(rightArm, tip, tmpVFrom(blade), grip);
    else this.swing(rightArm[2], localDirWorld(tip, rightArm[2]), tmpVFrom(blade));
    if (blade2) this.hold(leftArm, tmpV().set(-tip.x, tip.y, tip.z), tmpVFrom(blade2), grip);
  }

  pose(S) {
    this.stand();
    const hips = this.hips;
    const qYaw = tmpQ().setFromAxisAngle(AXIS_Y, S.turn[0] + (S.spin ?? 0));
    const qHip = eB(S);
    this.turn(hips, qHip);
    hips.position.copy(hips.parent.worldToLocal(tmpV().set(S.hip[0], this.home.y + S.hip[1], S.hip[2])));
    hips.updateMatrixWorld(true);

    const axisRight = tmpV().copy(AXIS_X).applyQuaternion(qHip);
    const axisUp = tmpV().copy(AXIS_Y).applyQuaternion(qHip);
    const backN = Math.max(1, this.back.length);
    for (const sp of this.back) {
      this.turn(
        sp,
        tmpQ()
          .setFromAxisAngle(AXIS_Z, (S.arch ?? 0) / backN)
          .multiply(tmpQ().setFromAxisAngle(axisUp, S.twist / backN))
          .multiply(tmpQ().setFromAxisAngle(axisRight, S.bend / backN))
      );
    }
    if (this.neck) {
      this.turn(
        this.neck,
        tmpQ()
          .setFromAxisAngle(axisUp, -(S.twist + S.turn[0]) * 0.8 + (S.lookYaw ?? 0))
          .multiply(tmpQ().setFromAxisAngle(axisRight, S.nod - S.bend * 0.6))
      );
    }

    // Dynamic clavicle/shoulder scapular retraction: pulling shoulder hauls BACK & DOWN, guiding shoulder reaches FORWARD!
    const shPull = S.shoulderPull || 0;
    if (Math.abs(shPull) > 0.01) {
      const rSh = this.shoulders[0];
      const lSh = this.shoulders[1];
      if (rSh) {
        // Right shoulder: shPull > 0 retracts back (-axisUp) & depresses; shPull < 0 protracts forward along cable
        this.turn(
          rSh,
          tmpQ()
            .setFromAxisAngle(axisUp, -shPull * 0.15)
            .multiply(tmpQ().setFromAxisAngle(AXIS_Z, Math.max(0, shPull) * 0.08))
        );
      }
      if (lSh) {
        // Left shoulder: shPull < 0 retracts back (+axisUp) & depresses; shPull > 0 protracts forward along cable
        this.turn(
          lSh,
          tmpQ()
            .setFromAxisAngle(axisUp, -shPull * 0.15)
            .multiply(tmpQ().setFromAxisAngle(AXIS_Z, -Math.max(0, -shPull) * 0.08))
        );
      }
    }

    const kneePole = tmpV()
      .set(0, 0.15, 1)
      .applyQuaternion(Math.abs(S.turn[1]) > 0.8 ? tmpQ().setFromAxisAngle(AXIS_X, -0.9) : qYaw);
    this.step(0, S.left, S, kneePole);
    this.step(1, S.right, S, kneePole);
    this.arm(S, S.elbow2);
  }

  /**
   * Computes pose from exact wX() inputs, solves puppet IK, and copies all solved bone transforms
   * directly onto the rendered SkinnedMesh (1-to-1 r$/a$ pattern). Returns S.wound!
   */
  applyInputs(inputs, dt = 0) {
    _vIdx = 0;
    _qIdx = 0;
    const S = computeRiderPose(inputs, this, this.poseBuf);
    this.pose(S);
    const useSmooth = this.hasSmoothed && dt > 0 && dt < 0.12;
    // Keep limbs 100% locked to Hips during active 360° Drift spin (prevents local-space arm twist lag!)
    const inSpin = inputs.at > 0.02 && inputs.at < 0.96;
    const rateBoost = inSpin ? 2.2 : 1.0;
    for (const p of this.bonePairs) {
      const rate = (p.smoothRate || 15.0) * rateBoost;
      const alpha = useSmooth ? (1 - Math.exp(-rate * dt)) : 1;
      if (alpha >= 0.999) {
        p.renderBone.quaternion.copy(p.puppetBone.quaternion);
        if (p.isHips) p.renderBone.position.copy(p.puppetBone.position);
      } else {
        p.renderBone.quaternion.slerp(p.puppetBone.quaternion, alpha);
        if (p.isHips) p.renderBone.position.lerp(p.puppetBone.position, alpha);
      }
    }
    this.hasSmoothed = true;
    return S.wound;
  }
}

// ---------- Exact 1-to-1 Waist-Wrap Rope Solver (xZ) ----------
// Calibrated directly to rider_animated.glb vertex cross-section at dy=+0.10m above Hips
// (mesh rx=0.204m, rz=0.140m, midZ=+0.008m) + snug rope half-radius -> flush cinch, ZERO air gap & ZERO clipping!
const WAIST_ELLIPSE = { wide: 0.216, deep: 0.152, high: 0.10, fwd: 0.008 };
const ellipseRad = (a) =>
  (WAIST_ELLIPSE.wide * WAIST_ELLIPSE.deep) /
  Math.max(1e-4, Math.hypot(WAIST_ELLIPSE.deep * Math.sin(a), WAIST_ELLIPSE.wide * Math.cos(a)));

const _hZ = new THREE.Vector3();
const _gZ = new THREE.Vector3();
const _Z = new THREE.Vector3();
const _vZ = new THREE.Vector3();
const _yZ = new THREE.Vector3();
const _bZ = new THREE.Vector3();
const _SZ = { a: 0, r: 0, h: 0 };
const _CZ = { a: 0, r: 0, h: 0 };

function toWaistPolar(pt, out) {
  _yZ.subVectors(pt, _hZ);
  const n = _yZ.dot(_vZ);
  const r = _yZ.dot(_Z);
  out.a = Math.atan2(n, r);
  out.r = Math.hypot(n, r);
  out.h = _yZ.dot(_gZ);
}

function fillStraight(places, startIdx, count, pA, pB) {
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    places[startIdx + i].set(lerp(pA.x, pB.x, t), lerp(pA.y, pB.y, t), lerp(pA.z, pB.z, t));
  }
  return count;
}

/**
 * Exact 1-to-1 xZ() waist-wrap polyline solver (44 nodes: [0..18] straight + [18..43] 26-node waist wrap).
 * `standMatrix` is the world matrix of `puppetMount` (where puppet +Z = forward, 1.80m scale).
 */
export function buildWrappedRopePlaces(places, pinWorld, handWorld, wound, standMatrix, hipsMatrix = null) {
  if (!wound || wound.belt <= 0 || wound.round <= 0 || !standMatrix) {
    return fillStraight(places, 0, 44, pinWorld, handWorld);
  }
  _bZ.copy(handWorld);
  const i = wound.hand ? 1 : -1;
  // Account for world scale of puppetMount so waist ellipse scales cleanly with riderHeight
  const sc = _yZ.setFromMatrixScale(standMatrix).x;
  if (hipsMatrix) {
    // Lock waist wrap directly to the ACTUAL smoothed rendered Hips bone (zero lag/desync during 360° Drift spin!)
    _gZ.set(0, 1, 0).transformDirection(hipsMatrix);
    _Z.set(0, 0, 1).transformDirection(hipsMatrix);
    _vZ.set(-i, 0, 0).transformDirection(hipsMatrix);
    _hZ.setFromMatrixPosition(hipsMatrix)
      .addScaledVector(_gZ, WAIST_ELLIPSE.high * sc)
      .addScaledVector(_Z, WAIST_ELLIPSE.fwd * sc);
  } else {
    _hZ.set(0, WAIST_ELLIPSE.high, WAIST_ELLIPSE.fwd).applyQuaternion(wound.turn).add(_yZ.fromArray(wound.at)).applyMatrix4(standMatrix);
    _gZ.set(0, 1, 0).applyQuaternion(wound.turn).transformDirection(standMatrix);
    _Z.set(0, 0, 1).applyQuaternion(wound.turn).transformDirection(standMatrix);
    _vZ.set(-i, 0, 0).applyQuaternion(wound.turn).transformDirection(standMatrix);
  }
  const eRad = (ang) => ellipseRad(ang) * sc;

  toWaistPolar(_bZ, _SZ);
  toWaistPolar(pinWorld, _CZ);
  const { a, r: o, h: s } = _SZ;
  const { a: c, r: l, h: u } = _CZ;

  const d = 0.6 - wound.round;
  const f = d + wrapAngle(c - d);
  let p = a - (f + Math.acos(clamp(o / Math.max(1e-4, l), 0, 1)));
  if (p <= 0) return fillStraight(places, 0, 44, pinWorld, _bZ);

  let m = sstep(0, 0.7, p);
  let h = f + Math.acos(clamp(lerp(o, eRad(f + Math.acos(clamp(o / Math.max(1e-4, l), 0, 1))), m) / Math.max(1e-4, l), 0, 1));
  h = f + Math.acos(clamp(lerp(o, eRad(h), m) / Math.max(1e-4, l), 0, 1));
  p = Math.max(0, a - h);
  m = sstep(0, 0.7, p);

  const g = p * 0.2;
  const dh = clamp(((u - s) * g) / (g + l), -0.04 * sc, 0.04 * sc);
  const beltH = clamp(s, -0.035 * sc, 0.035 * sc);
  for (let k = 0; k < 26; k++) {
    const t = k / 25;
    const ang = h + p * t;
    // Stay cinched flush against the waist ellipse for 82% of the wrap, then pull taut straight to the fist!
    const handRelease = sstep(0.82, 1.0, t);
    const rad = lerp(lerp(o, eRad(ang), m), o, handRelease);
    const localH = lerp(beltH + dh * (1 - t), s, handRelease);
    places[18 + k]
      .copy(_hZ)
      .addScaledVector(_vZ, Math.sin(ang) * rad)
      .addScaledVector(_Z, Math.cos(ang) * rad)
      .addScaledVector(_gZ, localH);
  }
  return fillStraight(places, 0, 19, pinWorld, _yZ.copy(places[18]));
}
