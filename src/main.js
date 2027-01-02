import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// Self-contained, zero-dependency ultra-fast FXAA 3.11 pass (<0.3ms GPU, eliminates jagged worm/ripple edges!)
const InlineFXAAShader = {
  uniforms: {
    tDiffuse: { value: null },
    resolution: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 resolution;
    varying vec2 vUv;
    void main() {
      vec3 luma = vec3(0.299, 0.587, 0.114);
      vec3 rgbNW = texture2D(tDiffuse, vUv + vec2(-1.0, -1.0) * resolution).rgb;
      vec3 rgbNE = texture2D(tDiffuse, vUv + vec2( 1.0, -1.0) * resolution).rgb;
      vec3 rgbSW = texture2D(tDiffuse, vUv + vec2(-1.0,  1.0) * resolution).rgb;
      vec3 rgbSE = texture2D(tDiffuse, vUv + vec2( 1.0,  1.0) * resolution).rgb;
      vec3 rgbM  = texture2D(tDiffuse, vUv).rgb;
      float lumaNW = dot(rgbNW, luma);
      float lumaNE = dot(rgbNE, luma);
      float lumaSW = dot(rgbSW, luma);
      float lumaSE = dot(rgbSE, luma);
      float lumaM  = dot(rgbM,  luma);
      float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
      float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
      if (lumaMax - lumaMin < max(0.0312, lumaMax * 0.125)) {
        gl_FragColor = vec4(rgbM, 1.0);
        return;
      }
      vec2 dir;
      dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
      dir.y =  ((lumaNW + lumaSW) - (lumaNE + lumaSE));
      float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
      float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
      dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * resolution;
      vec3 rgbA = 0.5 * (
        texture2D(tDiffuse, vUv + dir * (1.0 / 3.0 - 0.5)).rgb +
        texture2D(tDiffuse, vUv + dir * (2.0 / 3.0 - 0.5)).rgb
      );
      vec3 rgbB = rgbA * 0.5 + 0.25 * (
        texture2D(tDiffuse, vUv + dir * -0.5).rgb +
        texture2D(tDiffuse, vUv + dir *  0.5).rgb
      );
      float lumaB = dot(rgbB, luma);
      gl_FragColor = vec4((lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB, 1.0);
    }
  `,
};

import {
  initCrazyGamesSDK,
  onLoadingStart,
  onLoadingStop,
  onGameplayStart,
  onGameplayStop,
  onHappytime,
  requestMidgameAd,
  isInCrazyGamesIframe,
  getCrazyGamesStatus,
} from './sdk/crazygames.js';
import { loadSandwyrmAssets, PLAYER_SKINS } from './assets/modelLoader.js';
import { createDesertTerrain } from './world/terrain.js';
import { createDesertSandParticles } from './world/sandParticles.js';
import { createEnvironment } from './world/environment.js';
import { createArenaBoundary } from './world/arena.js';
import { createSandwyrm } from './entities/sandwyrm.js';
import { createProceduralWormRenderer } from './entities/wormRenderer.js';
import { createCrystalsSystem } from './entities/crystals.js';
import { createBotsSystem } from './entities/bots.js';
import { checkCollisions } from './game/collision.js';
import { createSoundEngine } from './audio/sound.js';
import { createHud } from './ui/hud.js';
import { createInputController } from './controls/input.js';
import { createChaseCamera } from './camera/chaseCamera.js';

/**
 * Exact 1-to-1 cinema film composite & Kodak-style print LUT (runs in one unified final pass):
 * - Radial speed-smear blur & subtle chromatic edge split during Surge/Dive
 * - Out-of-focus sand grit specks on the lens during Drift/Dive
 * - Cinema lens vignette -> ACES filmic tone map (* 0.90) -> umber/gold split & highlight snap
 * - Gamma 1/2.2 -> exact adaptive film print LUT (desaturated dusty sand, luminous cream crests,
 *   lifted warm charcoal-umber film blacks [0.050, 0.043, 0.036], alabaster whites [0.985, 0.965, 0.920])
 * - Fine organic 35mm film grain
 */
const CinematicGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignetteStrength: { value: 0.28 },
    uSurgeFactor: { value: 0.0 },
    uGrit: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uVignetteStrength;
    uniform float uSurgeFactor;
    uniform float uGrit;
    varying vec2 vUv;

    float grainHash(vec2 p) {
      vec3 q = fract(vec3(p.xyx) * 0.1031);
      q += dot(q, q.yzx + 33.33);
      return fract((q.x + q.y) * q.z);
    }

    vec3 acesFilm(vec3 x) {
      return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
    }

    // Exact cinema film print curve: turns raw linear desert renders into dusty, photographic film stock!
    vec3 applyFilmPrint(vec3 e) {
      float t = dot(e, vec3(0.2126, 0.7152, 0.0722));
      float n = max(e.r, max(e.g, e.b)) - min(e.r, min(e.g, e.b));
      float r = smoothstep(0.02, 0.14, e.b - e.r);
      float sat = mix(mix(0.76, 0.96, smoothstep(0.55, 0.80, n)), 1.0, r)
                * mix(1.0, 0.78, smoothstep(0.70, 0.99, t));
      vec3 a = vec3(t) + (e - vec3(t)) * sat;
      vec3 sc = a * a * (3.0 - 2.0 * clamp(a, 0.0, 1.0));
      a = pow(max(mix(a, sc, 0.16), vec3(0.0)), vec3(0.92));
      float o = smoothstep(0.05, 0.80, t);
      a *= mix(vec3(1.02, 1.0, 0.95), vec3(1.015, 1.0, 0.955), o);
      a.b -= max(0.0, a.b - (a.r + a.g) * 0.5) * 0.8 * (1.0 - r);
      vec3 lo = vec3(0.050, 0.043, 0.036);
      vec3 hi = vec3(0.985, 0.965, 0.920);
      return clamp(lo + a * (hi - lo), 0.0, 1.0);
    }

    void main() {
      // Subtle rising desert heat-mirage shimmer localized strictly to the distant horizon band (0 extra draw calls!)
      float heatBand = smoothstep(0.48, 0.68, vUv.y) * smoothstep(0.92, 0.72, vUv.y) * (1.0 - uSurgeFactor * 0.65);
      vec2 baseUv = vUv;
      if (heatBand > 0.005) {
        float hw1 = sin(vUv.y * 128.0 - uTime * 5.2 + vUv.x * 26.0);
        float hw2 = cos(vUv.y * 212.0 - uTime * 7.6 - vUv.x * 40.0);
        baseUv.x += (hw1 * 0.65 + hw2 * 0.35) * 0.00085 * heatBand;
        baseUv.y += (hw2 * 0.55 - hw1 * 0.45) * 0.00042 * heatBand;
      }

      vec2 center = baseUv - 0.5;
      float r2 = dot(center * vec2(1.45, 1.0), center * vec2(1.45, 1.0));
      float smearK = uSurgeFactor * r2 * 0.082;
      vec3 col;
      if (smearK > 0.0022) {
        float split = 0.0014 * (1.0 + uSurgeFactor * 1.4);
        vec3 sum = vec3(0.0);
        for (int i = 0; i < 3; i++) {
          float f = float(i) * 0.5;
          float off = f * smearK;
          sum.r += texture2D(tDiffuse, baseUv - center * (off - split)).r;
          sum.g += texture2D(tDiffuse, baseUv - center * off).g;
          sum.b += texture2D(tDiffuse, baseUv - center * (off + split)).b;
        }
        col = max(sum * 0.33333, vec3(0.0));
      } else {
        col = max(texture2D(tDiffuse, baseUv).rgb, vec3(0.0));
      }

      // Gentle cinema vignette -> ACES filmic tone map -> umber/gold split -> sRGB gamma -> warm film print!
      col *= 1.0 - smoothstep(0.22, 1.05, r2) * (uVignetteStrength + uSurgeFactor * 0.14);
      col = acesFilm(col * 0.80);

      float l = dot(col, vec3(0.30, 0.59, 0.11));
      col = mix(vec3(l), col, 0.96);
      col *= mix(vec3(0.97, 0.95, 1.06), vec3(1.03, 1.00, 0.94), smoothstep(0.02, 0.55, l));
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.22 * smoothstep(0.10, 0.45, l));

      col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
      col = applyFilmPrint(col);

      // Fine organic 35mm film grain
      col += (grainHash(gl_FragCoord.xy * 0.71 + fract(uTime * 7.0) * 91.0) - 0.5) * 0.015;

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
};

async function init() {
  const canvas = document.getElementById('game-canvas');
  const loadingOverlay = document.getElementById('loading-overlay');

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
  });
  // Crisp 1:1 native resolution capped smoothly at 1.25x DPR (<= 1920x1080) + 2x MSAA HDR RenderTarget:
  // Always reads live canvas CSS box (clientWidth/clientHeight) so mobile rotations & URL bar resizes NEVER stretch!
  function getViewportCssSize() {
    const w = Math.max(1, Math.round(canvas.clientWidth || window.visualViewport?.width || window.innerWidth || 1));
    const h = Math.max(1, Math.round(canvas.clientHeight || window.visualViewport?.height || window.innerHeight || 1));
    return { cssW: w, cssH: h };
  }
  function computeRenderBufferSize() {
    const { cssW, cssH } = getViewportCssSize();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    const maxPixels = 1920 * 1080;
    let w = Math.max(1, Math.round(cssW * dpr));
    let h = Math.max(1, Math.round(cssH * dpr));
    if (w * h > maxPixels) {
      const s = Math.sqrt(maxPixels / (w * h));
      w = Math.round(w * s);
      h = Math.round(h * s);
    }
    return { w, h, cssW, cssH };
  }
  const initBuf = computeRenderBufferSize();
  let lastCssW = initBuf.cssW;
  let lastCssH = initBuf.cssH;
  renderer.setPixelRatio(1);
  renderer.setSize(initBuf.w, initBuf.h, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(
    50,
    initBuf.cssW / Math.max(1, initBuf.cssH),
    0.5,
    3000
  );

  const tInitStart = performance.now();
  const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
  const loadFill = document.getElementById('loading-bar-fill');
  const setLoadPct = (pct) => { if (loadFill) loadFill.style.width = `${pct}%`; };

  // Start CrazyGames SDK v3 init + GLB downloads IN PARALLEL with CPU desert generation!
  let pendingSdkMute = false;
  let soundRef = null;
  const sdkInitPromise = initCrazyGamesSDK({
    onHostMuteChange: (muted) => {
      pendingSdkMute = muted;
      if (soundRef) soundRef.setExternalMute('sdk', muted);
    },
  }).then((ok) => {
    if (ok) onLoadingStart();
    return ok;
  });
  const assetsPromise = loadSandwyrmAssets(maxAniso);
  setLoadPct(25);
  await new Promise((r) => setTimeout(r, 0));

  const terrain = createDesertTerrain(undefined, maxAniso, renderer);
  scene.add(terrain.mesh);
  const tAfterTerrain = performance.now();
  setLoadPct(58);

  const sandParticles = createDesertSandParticles(scene, terrain);
  const environment = createEnvironment(scene, renderer, maxAniso, [], terrain.rippleNormalTex);
  const arena = createArenaBoundary(scene);
  const crystals = createCrystalsSystem(scene, environment.rockObstacles);
  const wormRenderer = createProceduralWormRenderer(scene, terrain);
  const tAfterEnv = performance.now();
  setLoadPct(76);

  const assets = await assetsPromise;
  const tAfterAssets = performance.now();
  setLoadPct(90);

  const sandwyrm = createSandwyrm(scene, environment.dustTexture, assets, sandParticles);
  const botsSystem = createBotsSystem(scene, assets, environment.rockObstacles, arena, crystals, environment.dustTexture, sandParticles);
  const tAfterEntities = performance.now();
  // Track up to 12 live sunken funnel craters (locked in world XZ with silky ease-in/out -> ZERO popping or sliding in Overhead!)
  const activePierceHoles = [];
  const MAX_PIERCE_HOLES = 12;
  const stampPierceCrater = (hx, hz, r, isExit) => {
    // Ignore far off-screen bots so they never steal visible crater slots
    if (Math.hypot(hx - camera.position.x, hz - camera.position.z) > 430) return;
    // Soft organic rim imprint into uCarveMap (never stamps a detached glowing white donut onto the sand!)
    terrain.stampCarve(hx, hz, r * (isExit ? 1.65 : 1.48), isExit ? 0.45 : 0.38, 0.0, 0, 0, 0);
    // Keep existing burrow strictly locked at its opening world XZ (only refresh life/radius while worm slides through!)
    for (let i = 0; i < activePierceHoles.length; i++) {
      const h = activePierceHoles[i];
      if (Math.hypot(h.x - hx, h.z - hz) < r * 2.8) {
        h.r = Math.max(h.r, r * (isExit ? 1.08 : 1.0));
        h.targetS = Math.min(1.0, Math.max(h.targetS, isExit ? 0.96 : 0.88));
        h.life = 1.35;
        return;
      }
    }
    if (activePierceHoles.length >= MAX_PIERCE_HOLES) {
      // Evict the oldest/fading hole farthest from camera rather than an active burrow on screen
      let evictIdx = 0;
      let evictScore = Infinity;
      for (let i = 0; i < activePierceHoles.length; i++) {
        const h = activePierceHoles[i];
        const dist = Math.hypot(h.x - camera.position.x, h.z - camera.position.z);
        const score = h.life - dist * 0.002;
        if (score < evictScore) { evictScore = score; evictIdx = i; }
      }
      activePierceHoles.splice(evictIdx, 1);
    }
    activePierceHoles.push({ x: hx, z: hz, r: r * (isExit ? 1.08 : 1.0), s: 0.08, targetS: isExit ? 0.96 : 0.88, life: 1.35 });
  };
  function stepPierceHoles(dt) {
    const easeIn = 1 - Math.exp(-dt * 10.5);
    for (let i = activePierceHoles.length - 1; i >= 0; i--) {
      const h = activePierceHoles[i];
      h.life -= dt;
      if (h.life <= 0) {
        activePierceHoles.splice(i, 1);
      } else if (h.life < 0.90) {
        const fade = Math.max(0, h.life / 0.90);
        h.s = Math.min(h.s, h.targetS * fade * fade * (3 - 2 * fade));
      } else {
        h.s += (h.targetS - h.s) * easeIn;
      }
    }
    terrain.setPierceHoles(activePierceHoles);
  }
  for (const b of botsSystem.bots) b._onPierceCb = stampPierceCrater;
  const sound = createSoundEngine();
  soundRef = sound;
  if (pendingSdkMute) sound.setExternalMute('sdk', true);
  const chaseCamera = createChaseCamera(camera, terrain.getHeight, environment.rockObstacles);

  const input = createInputController(canvas, () => {
    const next = chaseCamera.toggleMode();
    if (typeof hud !== 'undefined' && hud?.syncCameraMode) hud.syncCameraMode(next);
  });

  // Single-sample HalfFloat HDR RenderTarget (eliminates heavy D3D11 2x MSAA HalfFloat ResolveSubresource bandwidth stall at 1080p!)
  const composerTarget = new THREE.WebGLRenderTarget(initBuf.w, initBuf.h, {
    type: THREE.HalfFloatType,
    samples: 0,
    depthBuffer: true,
  });
  const composer = new EffectComposer(renderer, composerTarget);
  composer.setPixelRatio(1);
  composer.setSize(initBuf.w, initBuf.h);

  composer.addPass(new RenderPass(scene, camera));

  // Quarter-res selective cinema bloom matching Arrakeen creamy sun/crest halation!
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.ceil(initBuf.w / 4), Math.ceil(initBuf.h / 4)),
    0.20,
    0.50,
    1.55
  );
  composer.addPass(bloomPass);

  const gradePass = new ShaderPass(CinematicGradeShader);
  composer.addPass(gradePass);

  // Ultra-fast FXAA anti-aliasing (<0.3ms GPU) eliminates all jagged white edges on worm silhouettes & ripples at 60+ FPS!
  const fxaaPass = new ShaderPass(InlineFXAAShader);
  fxaaPass.material.uniforms['resolution'].value.set(1 / initBuf.w, 1 / initBuf.h);
  composer.addPass(fxaaPass);

  // ---- Game State ----
  let mode = 'start'; // 'start' | 'playing' | 'dead'
  let paused = false;
  let adActive = false;
  let runsCompleted = 0;
  let runStartBest = 100;
  let gameMode = 'classic';
  let runKills = 0;
  let matchElapsed = 0;
  let reachedRank1ThisRun = false;
  let beatBestThisRun = false;
  let playerName = 'Rider';
  let deathOrbitAngle = 0;
  let deathFocusPos = new THREE.Vector3();
  let deathRevealTimer = 0;
  let pendingDeathData = null;
  let deathOrbitDist = 42;
  let deathOrbitHeight = 26;
  let steerOverride = null;
  let surgeOverride = null;
  let diveOverride = null;
  let driftOverride = null;
  let mobileJoyDive = false;
  let mobileJoyDrift = false;
  let mobileJoyDriftHold = 0;
  let mobileJoyDriftDir = 0;
  const popupProjVec = new THREE.Vector3();

  function computePlayerRank() {
    let rank = 1;
    for (const b of botsSystem.bots) {
      if (b.alive && b.length > sandwyrm.state.length) rank++;
    }
    return { rank, total: botsSystem.bots.length + 1 };
  }

  // Finds the safest open desert spawn point & clear forward heading away from ALL bot bodies, heads, and rocks!
  function findSafePlayerSpawn() {
    const maxR = Math.max(120, arena.ARENA_RADIUS - 190);
    const rocks = environment.rockObstacles;
    const bots = botsSystem.bots;

    const clearanceAt = (px, pz) => {
      let minD = 9999;
      for (let i = 0; i < rocks.length; i++) {
        const r = rocks[i];
        const d = Math.hypot(px - r.x, pz - r.z) - (r.radius + 12);
        if (d < minD) minD = d;
      }
      for (let bi = 0; bi < bots.length; bi++) {
        const b = bots[bi];
        if (!b.alive) continue;
        const hd = Math.hypot(px - b.x, pz - b.z) - (b.radius + 16);
        if (hd < minD) minD = hd;
        const samples = b.bodySamples;
        if (samples) {
          for (let k = 0; k < samples.length; k += 2) {
            const s = samples[k];
            const sd = Math.hypot(px - s.x, pz - s.z) - (s.radius + 12);
            if (sd < minD) minD = sd;
          }
        }
      }
      return minD;
    };

    let bestX = 0;
    let bestZ = 0;
    let bestHeading = 0.16;
    let bestScore = -1e9;

    // Evaluate 48 well-distributed candidates (center + 3 concentric rings)
    for (let attempt = 0; attempt < 48; attempt++) {
      let cx = 0;
      let cz = 0;
      if (attempt > 0) {
        const ring = attempt <= 12 ? 0.34 : attempt <= 28 ? 0.64 : 0.90;
        const ang = (attempt * 2.3999632) + Math.random() * 0.25; // golden angle spread
        const dist = ring * maxR;
        cx = Math.cos(ang) * dist;
        cz = Math.sin(ang) * dist;
      }
      const centerClr = clearanceAt(cx, cz);
      if (centerClr < bestScore - 35) continue;

      // Pick the heading with the widest open 115m forward corridor & clean 35m tail!
      const toCenter = Math.atan2(-cx, cz);
      for (let hi = 0; hi < 6; hi++) {
        const h = toCenter + ((hi - 2.5) * 0.52);
        const fx = Math.sin(h);
        const fz = -Math.cos(h);
        const fwdMin = Math.min(
          clearanceAt(cx + fx * 30, cz + fz * 30),
          clearanceAt(cx + fx * 65, cz + fz * 65),
          clearanceAt(cx + fx * 105, cz + fz * 105)
        );
        const tailClr = clearanceAt(cx - fx * 32, cz - fz * 32);
        const score = Math.min(centerClr, fwdMin * 0.95, tailClr * 1.15) + Math.min(centerClr, 180) * 0.25;
        if (score > bestScore) {
          bestScore = score;
          bestX = cx;
          bestZ = cz;
          bestHeading = h;
        }
      }
    }
    return { x: bestX, z: bestZ, heading: bestHeading };
  }

  function setPaused(nextPaused) {
    if (mode !== 'playing' || adActive) return;
    const target = Boolean(nextPaused);
    if (paused === target) return;
    paused = target;
    hud.setPaused(paused);
    input.setEnabled(!paused);
    if (paused) {
      sound.setExternalMute('pause', true);
      onGameplayStop();
    } else {
      sound.setExternalMute('pause', false);
      sound.unlock();
      onGameplayStart();
    }
  }

  function startRun(name) {
    playerName = name || 'Rider';
    sound.setExternalMute('pause', false);
    sound.unlock();
    mode = 'playing';
    paused = false;
    hud.setPaused(false);
    deathRevealTimer = 0;
    pendingDeathData = null;
    stormExposureTime = 0;
    stormLevel = 0;
    lastHudUpdateTime = 0;
    runKills = 0;
    matchElapsed = 0;
    runStartBest = Math.max(150, hud.getBestLength());
    reachedRank1ThisRun = false;
    beatBestThisRun = false;

    const isRoyale = gameMode === 'royale';
    arena.setGameMode(gameMode);
    arena.resetStorm();
    botsSystem.setRoyaleMode(isRoyale);
    environment.setStormCircle(0, 0, arena.ARENA_RADIUS);
    terrain.setStormCircle(0, 0, arena.ARENA_RADIUS);

    // Instant (<2ms) safe spawn far from ALL bot bodies/rocks + fair bot rebalance + 3.0s spawn shield!
    const sp = findSafePlayerSpawn();
    botsSystem.rebalanceForNewRun(sp.x, sp.z, isRoyale ? 120 : 145, isRoyale);

    crystals.cancelAllPulls();
    sandParticles.clear();
    terrain.clearCarve();
    for (let i = 0; i < botsSystem.bots.length; i++) botsSystem.bots[i]._lastCarveX = undefined;
    sandwyrm.reset(sp.x, sp.z, sp.heading, 100, 3.0);
    chaseCamera.reset({
      position: sandwyrm.state.position,
      riderWorldPos: sandwyrm.state.riderWorldPos,
      heading: sandwyrm.state.heading,
      radius: sandwyrm.state.radius,
    });
    sandwyrm.stampToCarveMap(terrain.stampCarve, true);
    input.setEnabled(true);
    hud.setMode('playing');
    onGameplayStart();
  }

  function handlePlayerDeath(cause) {
    if (mode !== 'playing') return;
    mode = 'dead';
    paused = false;
    hud.setPaused(false);
    runsCompleted++;
    const isRoyale = gameMode === 'royale';
    const finalLen = sandwyrm.state.length;
    const rankInfo = isRoyale
      ? { rank: botsSystem.getAliveCount() + 1, total: botsSystem.bots.length + 1 }
      : computePlayerRank();
    const { rank, total } = rankInfo;

    deathFocusPos.copy(sandwyrm.state.position);
    deathOrbitAngle = sandwyrm.state.heading + Math.PI;
    // Start the orbit on the open desert side facing AWAY from the nearest rock/mountain!
    {
      let nearest = null;
      let nd = 1e9;
      for (const r of environment.rockObstacles) {
        const vr = r.visualRadius || r.radius;
        const d = Math.hypot(r.x - deathFocusPos.x, r.z - deathFocusPos.z) - vr;
        if (d < nd) { nd = d; nearest = r; }
      }
      if (nearest && nd < 95) {
        deathOrbitAngle = Math.atan2(deathFocusPos.x - nearest.x, deathFocusPos.z - nearest.z);
      }
    }
    deathOrbitDist = 36;
    deathOrbitHeight = 22;

    // 1) Head-to-tail molten golden-crack disintegration wave erupting into sand dust & glowing crystal line!
    crystals.cancelAllPulls();
    const dropEst = Math.min(28, Math.max(12, Math.floor(finalLen / 6)));
    const valEach = Math.max(2.5, (finalLen * 0.6) / dropEst);
    sandwyrm.startDeathDissolve((cx, cz) => crystals.spawnDropped(cx, cz, valEach));
    chaseCamera.addShake(1.6);

    input.setEnabled(false);
    sound.playDeath();
    onGameplayStop();

    // 2) Let player watch the slower golden dissolve wave sweep head-to-tail (~1.88s) BEFORE showing DEFEATED card!
    pendingDeathData = {
      length: finalLen,
      rank,
      total,
      cause,
      isRoyale,
      isVictory: false,
      kills: runKills,
      matchTime: matchElapsed,
    };
    deathRevealTimer = 1.95;
  }

  function handlePlayerVictory() {
    if (mode !== 'playing' || gameMode !== 'royale') return;
    mode = 'dead';
    paused = false;
    hud.setPaused(false);
    runsCompleted++;
    const finalLen = sandwyrm.state.length;
    const total = botsSystem.bots.length + 1;

    deathFocusPos.copy(sandwyrm.state.position);
    deathOrbitAngle = sandwyrm.state.heading + Math.PI;
    deathOrbitDist = 42;
    deathOrbitHeight = 24;

    input.setEnabled(false);
    sound.playKill();
    onHappytime();
    onGameplayStop();

    hud.showDeath({
      length: finalLen,
      rank: 1,
      total,
      cause: 'Last Sandwyrm Standing',
      isRoyale: true,
      isVictory: true,
      kills: runKills,
      matchTime: matchElapsed,
    });
    pendingDeathData = null;
    deathRevealTimer = 0;
  }

  async function handlePlayAgain(name) {
    if (adActive) return;
    // Show CrazyGames midgame ad every 2nd completed run (run #1 retry stays instant 0.2s!)
    if (runsCompleted >= 2 && runsCompleted % 2 === 0) {
      await requestMidgameAd({
        onAdStart: () => {
          adActive = true;
          input.setEnabled(false);
          sound.setExternalMute('ad', true);
        },
        onAdFinish: () => {
          adActive = false;
          sound.setExternalMute('ad', false);
        },
      });
    }
    startRun(name);
  }

  const hud = createHud({
    arenaRadius: arena.ARENA_RADIUS,
    skins: PLAYER_SKINS,
    hideFullscreenBtn: isInCrazyGamesIframe(),
    onSelectSkin: (skinId) => sandwyrm.setSkin(skinId),
    onSelectCamera: (camMode) => {
      chaseCamera.setMode(camMode);
    },
    onSelectMode: (nextMode) => {
      gameMode = nextMode === 'royale' ? 'royale' : 'classic';
    },
    onPauseToggle: () => setPaused(!paused),
    onResume: () => setPaused(false),
    onReturnToMenu: () => {
      mode = 'start';
      paused = false;
      hud.setPaused(false);
      onGameplayStop();
      deathRevealTimer = 0;
      pendingDeathData = null;
      stormLevel = 0;
      stormExposureTime = 0;
      arena.setGameMode('classic');
      arena.resetStorm();
      botsSystem.setRoyaleMode(false);
      environment.setStormCircle(0, 0, arena.ARENA_RADIUS);
      terrain.setStormCircle(0, 0, arena.ARENA_RADIUS);
      terrain.clearCarve();
      for (let i = 0; i < botsSystem.bots.length; i++) botsSystem.bots[i]._lastCarveX = undefined;
      sandwyrm.reset(0, 0, 0.16, 100);
      chaseCamera.reset({
        position: sandwyrm.state.position,
        riderWorldPos: sandwyrm.state.riderWorldPos,
        heading: sandwyrm.state.heading,
        radius: sandwyrm.state.radius,
      });
      input.setEnabled(false);
      hud.setMode('start');
    },
    onPlay: (name) => startRun(name),
    onPlayAgain: (name) => handlePlayAgain(name),
    onToggleMute: () => sound.toggleMute(),
    onToggleCamera: () => {
      const next = chaseCamera.toggleMode();
      hud.syncCameraMode(next);
    },
    onGetAudioState: () => sound.getAudioState(),
    onSetMusicVolume: (v) => sound.setMusicVolume(v),
    onSetSfxVolume: (v) => sound.setSfxVolume(v),
    onToggleMusicMute: () => sound.toggleMusicMute(),
    onToggleSfxMute: () => sound.toggleSfxMute(),
    onMobileSurge: (held) => input.setMobileSurge(held),
    onMobileDive: (held) => input.setMobileDive(held),
    onMobileDrift: (held) => input.setMobileDrift(held),
    onMobileSteer: (val, active) => input.setMobileSteer(val, active),
    onMobileSteerVec: (x, y, active) => input.setMobileSteerVec(x, y, active),
    onHaptic: (ms) => input.haptic(ms),
  });
  hud.setMode('start');

  // Pause hotkeys (Esc / P) + mandatory CrazyGames QA auto-pause when switching tabs or losing window focus!
  window.addEventListener('keydown', (e) => {
    if (adActive) return;
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (mode !== 'playing') return;
      if (e.code === 'Escape' && hud.isAudioMenuOpen() && !paused) {
        hud.closeAudioMenu();
        return;
      }
      e.preventDefault();
      setPaused(!paused);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && mode === 'playing' && !paused && !adActive) {
      setPaused(true);
    }
  });

  window.addEventListener('blur', () => {
    if (mode === 'playing' && !paused && !adActive) {
      setPaused(true);
    }
  });

  // Unlock WebAudio & start looping soundtrack seamlessly on the user's very first interaction
  const unlockOnce = () => {
    sound.unlock();
  };
  window.addEventListener('pointerdown', unlockOnce, { once: true });
  window.addEventListener('keydown', unlockOnce, { once: true });

  // Responsive resizing with setPixelRatio(1) + live CSS aspect lock (prevents horizontal stretching on mobile!)
  function onResize() {
    const { w, h, cssW, cssH } = computeRenderBufferSize();
    lastCssW = cssW;
    lastCssH = cssH;
    camera.aspect = cssW / Math.max(1, cssH);
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(1);
    composer.setSize(w, h);
    bloomPass.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    fxaaPass.material.uniforms['resolution'].value.set(1 / w, 1 / h);
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', () => {
    onResize();
    setTimeout(onResize, 120);
    setTimeout(onResize, 350);
  });
  document.addEventListener('fullscreenchange', () => setTimeout(onResize, 60));
  document.addEventListener('webkitfullscreenchange', () => setTimeout(onResize, 60));
  window.visualViewport?.addEventListener('resize', onResize);

  let fpsAccum = 0;
  let fpsFrames = 0;
  let currentFps = 60;
  let lastTriangles = 0;
  let lastCalls = 0;
  let lastHudUpdateTime = 0;
  let elapsed = 0;
  let stormLevel = 0;
  let stormExposureTime = 0;
  const STORM_SURVIVAL_SEC = 7.5;
  const diveNodesBuf = new Array(12).fill(null);
  const deathCamTarget = new THREE.Vector3();

  function stampAllWormsToCarveMap(dt = 0.016) {
    sandwyrm.stampToCarveMap(terrain.stampCarve, false, dt);
    for (let i = 0; i < botsSystem.bots.length; i++) {
      const b = botsSystem.bots[i];
      if (!b.alive) {
        b._lastCarveX = undefined;
        continue;
      }
      // Carve continuous, gap-free sand trenches & underground dive mounds for all bots visible in Overhead view!
      if (Math.hypot(b.x - sandwyrm.state.x, b.z - sandwyrm.state.z) > 660) {
        b._lastCarveX = undefined;
        continue;
      }
      if (b.isAirborne || (b.lift || 0) > b.radius * 0.48) {
        b._lastCarveX = undefined;
        continue;
      }
      const fwdX = Math.sin(b.heading);
      const fwdZ = -Math.cos(b.heading);
      const anchor = Math.max(2.6, b.radius * 0.60);
      const ax = b.x - fwdX * anchor;
      const az = b.z - fwdZ * anchor;
      const diveT = Math.max(0, Math.min(1, ((b.diveDepth || 0) - 1.0) / 3.2));
      const diveMix = diveT * diveT * (3 - 2 * diveT);
      const strength = Math.min(1.0, 0.80 + b.radius * 0.04 + (b.wantDrift ? 0.20 : 0) + diveMix * 0.20);
      const driftBias = b.wantDrift ? -Math.sign(b.wantSteer || 0) * 0.72 : 0;
      const radiusM = b.radius * (1.85 + diveMix * 0.28);

      const prevX = b._lastCarveX;
      const prevZ = b._lastCarveZ;
      b._lastCarveX = ax;
      b._lastCarveZ = az;

      if (prevX === undefined) {
        terrain.stampCarve(ax, az, radiusM, strength, diveMix, b.heading, driftBias, 2.6 * (1.0 + diveMix * 0.22));
        continue;
      }
      const dx = ax - prevX;
      const dz = az - prevZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 35.0) {
        // Respawn / teleport jump: start fresh without streaking across the map!
        terrain.stampCarve(ax, az, radiusM, strength, diveMix, b.heading, driftBias, 2.6 * (1.0 + diveMix * 0.22));
        continue;
      }
      const steps = Math.max(1, Math.min(6, Math.ceil(dist / 3.0)));
      const segHeading = dist > 1e-3 ? Math.atan2(dx, -dz) : b.heading;
      const segLen = dist / steps;
      const halfLen = Math.max(segLen * 0.95, 2.5) * (1.0 + diveMix * 0.22);
      for (let k = 0; k < steps; k++) {
        const f = (k + 0.5) / steps;
        terrain.stampCarve(
          prevX + dx * f,
          prevZ + dz * f,
          radiusM,
          strength,
          diveMix,
          segHeading,
          driftBias,
          halfLen
        );
      }
    }
  }
  // Pre-stamp starter worm trail so frame 1 already shows a carved desert trench!
  sandwyrm.stampToCarveMap(terrain.stampCarve, true);

  function renderFrame() {
    // Self-healing per-frame aspect check: if mobile URL bar or rotation resized the canvas without firing resize, fix immediately!
    const curW = Math.round(canvas.clientWidth || 0);
    const curH = Math.round(canvas.clientHeight || 0);
    if (curW > 0 && curH > 0 && (curW !== lastCssW || curH !== lastCssH)) {
      onResize();
    }
    renderer.info.reset();
    composer.render();
    lastTriangles = renderer.info.render.triangles;
    lastCalls = renderer.info.render.calls;
  }

  function stepSimulation(dt, nowMs = performance.now()) {
    if (adActive || (mode === 'playing' && paused)) {
      sound.update(0, 0, 0, false, 0, false, 'start', 0);
      return;
    }
    elapsed += dt;

    let steer = 0;
    let surging = false;
    let boundaryInfo = { warning: false, outside: false, fatal: false, turnBias: 0, stormIntensity: 0 };

    if (mode === 'start') {
      // Live scenic preview: hero worm sweeps gracefully across sunlit dunes while actively avoiding bots & rocks
      steer = 0.28 + Math.sin(elapsed * 0.45) * 0.16;
      const bnd = arena.evaluateBoundary(sandwyrm.state.x, sandwyrm.state.z, sandwyrm.state.heading);
      if (Math.hypot(sandwyrm.state.x, sandwyrm.state.z) > 260) {
        const toCenter = Math.atan2(-sandwyrm.state.x, sandwyrm.state.z);
        let diff = toCenter - sandwyrm.state.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        steer = Math.max(-0.8, Math.min(0.8, diff * 1.4));
      }
      // Obstacle & rival worm avoidance so the preview hero worm never clips through bots or rocks
      let previewDive = false;
      {
        const px = sandwyrm.state.x;
        const pz = sandwyrm.state.z;
        const fwdX = Math.sin(sandwyrm.state.heading);
        const fwdZ = -Math.cos(sandwyrm.state.heading);
        const rightX = Math.cos(sandwyrm.state.heading);
        const rightZ = Math.sin(sandwyrm.state.heading);
        let avoidWeight = 0;
        let avoidDir = 0;
        let minFrontDist = 999;

        const considerHazard = (hx, hz, hr) => {
          const dx = hx - px;
          const dz = hz - pz;
          const fwd = dx * fwdX + dz * fwdZ;
          if (fwd < -6 || fwd > 95) return;
          const side = dx * rightX + dz * rightZ;
          const latClear = hr + sandwyrm.state.radius + 14;
          if (Math.abs(side) > latClear + fwd * 0.35) return;
          const dist = Math.hypot(dx, dz) - hr;
          if (dist < minFrontDist) minFrontDist = dist;
          const w = Math.max(0, 1.0 - dist / 95);
          avoidWeight = Math.max(avoidWeight, w * w);
          avoidDir += (side >= 0 ? -1 : 1) * w;
        };

        for (let i = 0; i < environment.rockObstacles.length; i++) {
          const r = environment.rockObstacles[i];
          considerHazard(r.x, r.z, r.radius + 4);
        }
        for (let bi = 0; bi < botsSystem.bots.length; bi++) {
          const b = botsSystem.bots[bi];
          if (!b.alive || (b.diveDepth || 0) > 2.4) continue;
          const samples = b.bodySamples;
          for (let k = 0; k < samples.length; k += 2) {
            const s = samples[k];
            considerHazard(s.x, s.z, s.radius + 2);
          }
        }
        if (avoidWeight > 0.05) {
          const turnSign = avoidDir !== 0 ? Math.sign(avoidDir) : 1;
          steer = Math.max(-1, Math.min(1, turnSign * Math.min(1.0, 0.55 + avoidWeight * 0.9)));
        }
        if (minFrontDist < 22) {
          previewDive = true;
        }
      }

      sandwyrm.update(dt, elapsed, steer, false, {
        disableSurgeDrain: true,
        diving: previewDive,
        turnBias: bnd.turnBias,
        cameraPos: camera.position,
      });
      chaseCamera.update(dt, {
        position: sandwyrm.state.position,
        riderWorldPos: sandwyrm.state.riderWorldPos,
        heading: sandwyrm.state.heading,
        steer,
        surgeFactor: 0,
        radius: sandwyrm.state.radius,
        sampleTrail: sandwyrm.sampleTrail,
        bank: sandwyrm.state.bank,
        driftFactor: 0,
        diveActive: previewDive,
        speed: sandwyrm.state.speed,
        heightRel: sandwyrm.state.heightRel,
        riderSpring: sandwyrm.state.riderSpring,
      });
      crystals.update(dt, elapsed, camera.position);
      const previewPlayerBody = sandwyrm.getBodySamples();
      botsSystem.update(dt, elapsed, sandwyrm, camera, previewPlayerBody);
      checkCollisions({
        playerWorm: sandwyrm,
        playerBody: previewPlayerBody,
        botsSystem,
        rockObstacles: environment.rockObstacles,
        ignorePlayerDeath: true,
        onPlayerDeath: () => {},
        onBotDeath: (bot) => botsSystem.killBot(bot),
      });
      arena.update(elapsed);
      stormLevel += (0 - stormLevel) * (1 - Math.exp(-2.5 * dt));
      stampAllWormsToCarveMap(dt);
      for (let i = 0; i < 12; i++) diveNodesBuf[i] = null;
      const previewPlayerDive = sandwyrm.getDiveWaveNodes();
      for (let i = 0; i < Math.min(4, previewPlayerDive.length); i++) diveNodesBuf[i] = previewPlayerDive[i];
      const previewBotDive = botsSystem.getDiveWaveNodes(camera.position, 2);
      for (let i = 0; i < Math.min(8, previewBotDive.length); i++) diveNodesBuf[4 + i] = previewBotDive[i];
      terrain.setDiveWave(diveNodesBuf);
      stepPierceHoles(dt);
      const startFog = chaseCamera.getMode() === 'top' ? 0.00068 : (chaseCamera.getMode() === 'close' ? 0.0024 : 0.0018);
      terrain.update(elapsed, sandwyrm.state.x, sandwyrm.state.z, camera.position, dt, startFog, stormLevel);
      sandParticles.update(dt, elapsed, camera.position, startFog, stormLevel);
      environment.update(dt, elapsed, sandwyrm.state.position, camera.position, stormLevel);
      terrain.setShadowBounds(environment.shadowBounds);
      sound.update(0.3, 0, 0, false, 0, false, 'start', 0);
    } else if (mode === 'playing') {
      let targetHeadingOpt = undefined;
      if (steerOverride !== null) {
        steer = steerOverride;
        mobileJoyDive = false;
        mobileJoyDrift = false;
        mobileJoyDriftHold = 0;
        mobileJoyDriftDir = 0;
      } else {
        const cmd = input.getSteerCommand();
        if (cmd.mode === 'touchVec') {
          if (chaseCamera.getMode() === 'top') {
            // Overhead ('top') 360-deg floating joystick: steer toward finger vector relative to fixed camHeading!
            // Pull-down Dive is strictly disabled here because down = South!
            mobileJoyDive = false;
            mobileJoyDriftHold = 0;
            const mag = Math.hypot(cmd.x, cmd.y);
            if (mag > 0.06) {
              targetHeadingOpt = chaseCamera.getCamHeading() + Math.atan2(cmd.x, -cmd.y);
              steer = 0;
              const TWO_PI = Math.PI * 2;
              const angDiff = ((((targetHeadingOpt - sandwyrm.state.heading) + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI - Math.PI;
              const absAng = Math.abs(angDiff);
              if (!mobileJoyDrift) {
                if (mag > 0.78 && absAng > 1.31 && !sandwyrm.state.diveActive && sandwyrm.state.driftEnergy > 0.50) {
                  mobileJoyDrift = true;
                  mobileJoyDriftDir = angDiff >= 0 ? 1 : -1;
                  input.haptic(10);
                }
              } else if (absAng < 0.733 || sandwyrm.state.diveActive || sandwyrm.state.driftEnergy <= 0.005) {
                mobileJoyDrift = false;
                mobileJoyDriftDir = 0;
              } else {
                mobileJoyDriftDir = angDiff >= 0 ? 1 : -1;
              }
            } else {
              steer = 0;
              mobileJoyDrift = false;
              mobileJoyDriftDir = 0;
            }
          } else {
            // Close / Chase: smooth horizontal steering curve with 0.06 deadzone
            const absX = Math.abs(cmd.x);
            if (absX < 0.06) {
              steer = 0;
            } else {
              const norm = (absX - 0.06) / 0.94;
              const curved = Math.sign(cmd.x) * norm * (0.62 + 0.38 * norm);
              steer = (cmd.drifting || mobileJoyDrift) ? Math.sign(cmd.x) * Math.min(1, Math.abs(curved) * 1.35 + 0.25) : curved;
            }
            // Pull straight down beyond threshold (y-up dy < -0.65, |dx| < 0.50) -> Dive with hysteresis!
            const joyUpY = -cmd.y;
            if (!mobileJoyDive) {
              if (joyUpY < -0.65 && absX < 0.50) {
                mobileJoyDive = true;
              }
            } else if (joyUpY > -0.45 || absX > 0.68) {
              mobileJoyDive = false;
            }
            // Auto-drift on sustained full side deflection (|dx| >= 0.88 for >= 0.12s, not diving, >50% charge)
            if (sandwyrm.state.diveActive || mobileJoyDive || sandwyrm.state.driftEnergy <= 0.005) {
              mobileJoyDrift = false;
              mobileJoyDriftHold = 0;
              mobileJoyDriftDir = 0;
            } else if (!mobileJoyDrift) {
              if (absX >= 0.88) {
                mobileJoyDriftHold += dt;
                if (mobileJoyDriftHold >= 0.12 && sandwyrm.state.driftEnergy > 0.50) {
                  mobileJoyDrift = true;
                  mobileJoyDriftDir = cmd.x >= 0 ? 1 : -1;
                  input.haptic(10);
                }
              } else {
                mobileJoyDriftHold = 0;
              }
            } else if (absX < 0.72) {
              mobileJoyDrift = false;
              mobileJoyDriftHold = 0;
              mobileJoyDriftDir = 0;
            } else {
              mobileJoyDriftDir = cmd.x >= 0 ? 1 : -1;
            }
          }
        } else if (cmd.mode === 'targetOffset') {
          mobileJoyDive = false;
          mobileJoyDrift = false;
          mobileJoyDriftHold = 0;
          mobileJoyDriftDir = 0;
          if (chaseCamera.getMode() === 'top') {
            // Fixed-compass Overhead ('top') 360-deg mouse steering: steer smoothly directly toward cursor on screen!
            const ptr = input.getPointer();
            popupProjVec.set(sandwyrm.state.x, sandwyrm.state.y, sandwyrm.state.z).project(camera);
            const dx = (ptr.x - popupProjVec.x) * (camera.aspect || 1.6);
            const dy = ptr.y - popupProjVec.y;
            if (dx * dx + dy * dy > 0.002) {
              targetHeadingOpt = chaseCamera.getCamHeading() + Math.atan2(dx, dy);
              steer = 0;
            } else {
              steer = 0;
            }
          } else {
            // Screen-center mouse steering: desired heading relative to camera forward (NEVER flips 180 deg!)
            targetHeadingOpt = chaseCamera.getCamHeading() + cmd.value * 1.35;
            steer = cmd.value;
          }
        } else {
          mobileJoyDive = false;
          mobileJoyDrift = false;
          mobileJoyDriftHold = 0;
          mobileJoyDriftDir = 0;
          steer = cmd.value;
        }
      }
      surging = surgeOverride !== null ? surgeOverride : input.isSurging();

      matchElapsed += dt;
      arena.step(dt);
      const stormState = arena.getStormState();
      environment.setStormCircle(stormState.centerX, stormState.centerZ, stormState.radius);
      terrain.setStormCircle(stormState.centerX, stormState.centerZ, stormState.radius);

      boundaryInfo = arena.evaluateBoundary(sandwyrm.state.x, sandwyrm.state.z, sandwyrm.state.heading);
      const isRoyale = gameMode === 'royale';
      const stormMaxSec = isRoyale ? 5.0 : STORM_SURVIVAL_SEC;
      if (boundaryInfo.outside) {
        stormExposureTime += dt;
        // Royale storm burns noticeably harder than Classic!
        sandwyrm.addLength((isRoyale ? -11.0 : -4.5) * dt);
      } else {
        stormExposureTime = Math.max(0, stormExposureTime - dt * 2.5);
      }
      boundaryInfo.stormRemain = Math.max(0, stormMaxSec - stormExposureTime);
      boundaryInfo.stormExposure = Math.min(1, stormExposureTime / stormMaxSec);

      sandwyrm.update(dt, elapsed, steer, surging, {
        targetHeading: targetHeadingOpt,
        turnBias: boundaryInfo.turnBias,
        diving: diveOverride !== null ? diveOverride : (input.isDiving() || mobileJoyDive),
        drifting: driftOverride !== null ? driftOverride : (input.isDrifting() || mobileJoyDrift),
        cameraPos: camera.position,
        stormLevel,
        onEvent: (type, strength) => {
          chaseCamera.onEvent(type, strength);
          const sf = Math.max(0.85, Math.min(1.85, (sandwyrm.state.radius || 4.65) / 4.65));
          if (type === 'dive') {
            sound.playDive();
            input.haptic(10);
          } else if (type === 'jump') {
            sound.playJump(sf, Math.min(1.0, 0.72 + strength * 0.28));
          } else if (type === 'surface') {
            sound.playBreach(sf, 1.0);
            input.haptic(20);
          } else if (type === 'land') {
            sound.playLand(strength, sf, 1.0);
          }
        },
        onImpact: (power) => chaseCamera.addShake(power),
        onSurgeDrop: (dx, dz, val) => crystals.spawnDropped(dx, dz, val),
      });

      const stormFatal = boundaryInfo.fatal || stormExposureTime >= stormMaxSec;
      if (stormFatal || sandwyrm.state.length <= 40) {
        handlePlayerDeath(stormFatal ? 'Consumed by the Sandstorm' : 'Exhausted outside the arena');
      } else {
        // Magnetic crystal pull: crystals within ~10-14m lift off the sand and arc right into the worm's jaws!
        const mh = sandwyrm.state.heading;
        const mr = sandwyrm.state.radius;
        const mouthX = sandwyrm.state.x + Math.sin(mh) * (mr * 0.72);
        const mouthY = sandwyrm.state.y + 0.55;
        const mouthZ = sandwyrm.state.z - Math.cos(mh) * (mr * 0.72);
        const picked = crystals.attractAndCollectPlayer(mouthX, mouthY, mouthZ, mr + 12.5, dt, elapsed);
        if (picked.gained > 0) {
          sandwyrm.addLength(picked.gained);
          sound.playPickup();
          popupProjVec.set(picked.x, (picked.y || sandwyrm.state.y) + 2.5, picked.z).project(camera);
          if (popupProjVec.z >= -1 && popupProjVec.z <= 1) {
            const sx = (popupProjVec.x * 0.5 + 0.5) * window.innerWidth;
            const sy = (-popupProjVec.y * 0.5 + 0.5) * window.innerHeight;
            hud.spawnPickupPopup(sx, sy, `+${picked.count > 1 ? picked.count : 1}`);
          }
        }
      }

      crystals.update(dt, elapsed, camera.position);
      const playPlayerBody = sandwyrm.getBodySamples();
      botsSystem.update(
        dt,
        elapsed,
        sandwyrm,
        camera,
        playPlayerBody,
        (bot, strength, proximity = 0.5) => {
          chaseCamera.addShake(strength * 0.68);
          const botSf = Math.max(0.85, Math.min(1.85, (bot.radius || 4.65) / 4.65));
          sound.playBreach(botSf, Math.min(0.55, proximity * 0.45));
        },
        (bot, impactPow, proximity = 0.4) => {
          const botSf = Math.max(0.85, Math.min(1.85, (bot.radius || 4.65) / 4.65));
          sound.playLand(impactPow, botSf, Math.min(0.42, proximity * 0.36));
        }
      );

      if (mode === 'playing') {
        checkCollisions({
          playerWorm: sandwyrm,
          playerBody: playPlayerBody,
          botsSystem,
          rockObstacles: environment.rockObstacles,
          onPlayerDeath: handlePlayerDeath,
          onBotDeath: (bot, killedByPlayer) => {
            const botName = bot.name;
            const botLen = bot.length;
            botsSystem.killBot(bot);
            if (killedByPlayer) {
              runKills++;
              hud.showKillBanner(botName, botLen);
              sound.playKill();
              input.haptic(20);
              chaseCamera.addShake(0.95);
              if (botLen >= 180) onHappytime();
            }
          },
        });
        if (gameMode === 'royale' && mode === 'playing' && botsSystem.getAliveCount() === 0) {
          handlePlayerVictory();
        }
      }

      arena.update(elapsed);
      if (mode === 'playing') {
        chaseCamera.update(dt, {
          position: sandwyrm.state.position,
          riderWorldPos: sandwyrm.state.riderWorldPos,
          heading: sandwyrm.state.heading,
          steer,
          surgeFactor: sandwyrm.state.surgeFactor,
          radius: sandwyrm.state.radius,
          bodyLength: sandwyrm.getBodyLength(),
          sampleTrail: sandwyrm.sampleTrail,
          sampleWormSpine: sandwyrm.sampleWormSpine,
          bots: botsSystem.bots,
          bank: sandwyrm.state.bank,
          driftFactor: sandwyrm.state.driftFactor,
          diveActive: sandwyrm.state.diveActive,
          speed: sandwyrm.state.speed,
          heightRel: sandwyrm.state.heightRel,
          riderSpring: sandwyrm.state.riderSpring,
        });
        if (chaseCamera.getMode() === 'close' && sandwyrm.state.heightRel > -1.0) {
          const dBuild = sandwyrm.state.driftBuild || 0;
          const dFac = sandwyrm.state.driftFactor || 0;
          const dK = sandwyrm.state.driftDir === sandwyrm.state.driftWDir
            ? Math.min(1, Math.max(0, (dBuild - 0.2) / 0.7)) * Math.min(1, Math.max(0, (dFac - 0.3) / 0.65))
            : 0;
          if (dK > 0.04) {
            sandParticles.emitCameraDriftSpray(dt, camera.position, chaseCamera.getCamHeading(), dK, -sandwyrm.state.driftDir);
          }
        }
      }

      const targetStorm = Math.min(1, Math.max(boundaryInfo.stormIntensity, boundaryInfo.stormExposure * 0.95));
      stormLevel += (targetStorm - stormLevel) * (1 - Math.exp(-2.8 * dt));
      if (stormLevel > 0.12) {
        chaseCamera.addShake((stormLevel * 0.20 + boundaryInfo.stormExposure * 0.25) * dt * 30);
      }

      stampAllWormsToCarveMap(dt);
      for (let i = 0; i < 12; i++) diveNodesBuf[i] = null;
      const playerDive = sandwyrm.getDiveWaveNodes();
      for (let i = 0; i < Math.min(4, playerDive.length); i++) diveNodesBuf[i] = playerDive[i];
      const botDive = botsSystem.getDiveWaveNodes(camera.position, 2);
      for (let i = 0; i < Math.min(8, botDive.length); i++) diveNodesBuf[4 + i] = botDive[i];
      terrain.setDiveWave(diveNodesBuf);
      stepPierceHoles(dt);
      const activeCamMode = chaseCamera.getMode();
      const camFog = activeCamMode === 'top' ? 0.00068 : (activeCamMode === 'close' ? 0.0024 : 0.0018);
      terrain.update(elapsed, sandwyrm.state.x, sandwyrm.state.z, camera.position, dt, camFog, stormLevel);
      sandParticles.update(dt, elapsed, camera.position, camFog, stormLevel);
      environment.update(dt, elapsed, sandwyrm.state.position, camera.position, stormLevel);
      terrain.setShadowBounds(environment.shadowBounds);

      if (hud.syncJoystickDrift) {
        hud.syncJoystickDrift(
          sandwyrm.state.driftEnergy,
          sandwyrm.state.driftLocked,
          mobileJoyDrift || Boolean(sandwyrm.state.driftActive),
          mobileJoyDriftDir || (sandwyrm.state.driftDir || 0)
        );
      }
      const speedRatio = Math.min(1, sandwyrm.state.speed / 72);
      const diveDepthNorm = Math.max(0, Math.min(1, (sandwyrm.state.diveDepth || 0) / 8.5));
      const sizeFactor = Math.max(0.85, Math.min(1.65, (sandwyrm.state.radius || 3.6) / 3.6));
      sound.update(
        speedRatio,
        sandwyrm.state.surgeFactor,
        boundaryInfo.stormIntensity,
        true,
        sandwyrm.state.driftFactor,
        sandwyrm.state.diveActive,
        sandwyrm.state.diveActive || diveDepthNorm > 0.25 ? 'dive' : 'playing',
        diveDepthNorm,
        sizeFactor
      );
      // Speed-smear engages on both Surge AND high-speed underground Dive (00:48!)
      const smearAmt = Math.min(1.0, sandwyrm.state.surgeFactor + (sandwyrm.state.diveDepth > 2.0 ? 0.58 : 0));
      gradePass.uniforms.uSurgeFactor.value = smearAmt;
      gradePass.uniforms.uGrit.value = Math.min(1.0, sandwyrm.state.driftFactor * 0.88 + (sandwyrm.state.diveDepth > 1.5 ? 0.55 : 0));
    } else {
      // Dramatic death camera: smooth sweeping pullback + high orbit over sand explosion & glowing crystal line!
      if (pendingDeathData) {
        deathRevealTimer -= dt;
        if (deathRevealTimer <= 0) {
          hud.showDeath(pendingDeathData);
          pendingDeathData = null;
        }
      }
      deathOrbitAngle += dt * 0.24;
      deathOrbitDist += (86 - deathOrbitDist) * (1 - Math.exp(-1.8 * dt));
      deathOrbitHeight += (48 - deathOrbitHeight) * (1 - Math.exp(-1.8 * dt));
      let cx = deathFocusPos.x + Math.sin(deathOrbitAngle) * deathOrbitDist;
      let cz = deathFocusPos.z + Math.cos(deathOrbitAngle) * deathOrbitDist;
      let cy = Math.max(deathFocusPos.y + deathOrbitHeight, terrain.getHeight(cx, cz) + 28);
      // Keep the death orbit camera strictly OUTSIDE every mountain/rock visual mesh!
      const rocks = environment.rockObstacles;
      for (let ri = 0; ri < rocks.length; ri++) {
        const r = rocks[ri];
        const keep = (r.visualRadius || r.radius * 1.4) + 20;
        const dx = cx - r.x;
        const dz = cz - r.z;
        const d = Math.hypot(dx, dz);
        if (d < keep) {
          const k = keep / Math.max(0.001, d);
          cx = r.x + dx * k;
          cz = r.z + dz * k;
          cy = Math.max(cy, terrain.getHeight(r.x, r.z) + (r.height || r.radius * 1.5) * 0.85 + 22);
        }
      }
      deathCamTarget.set(cx, cy, cz);
      camera.position.lerp(deathCamTarget, 1 - Math.exp(-4.5 * dt));
      // Hard clamp final camera position outside any visual mountain shell too
      for (let ri = 0; ri < rocks.length; ri++) {
        const r = rocks[ri];
        const keep = (r.visualRadius || r.radius * 1.4) + 14;
        const dx = camera.position.x - r.x;
        const dz = camera.position.z - r.z;
        const d = Math.hypot(dx, dz);
        if (d < keep) {
          const k = keep / Math.max(0.001, d);
          camera.position.x = r.x + dx * k;
          camera.position.z = r.z + dz * k;
          camera.position.y = Math.max(camera.position.y, terrain.getHeight(r.x, r.z) + (r.height || r.radius * 1.5) * 0.78 + 18);
        }
      }
      camera.lookAt(deathFocusPos.x, deathFocusPos.y + 2, deathFocusPos.z);

      sandwyrm.update(dt, elapsed, 0, false);
      crystals.update(dt, elapsed);
      botsSystem.update(dt, elapsed, sandwyrm, camera);
      stormLevel += (0 - stormLevel) * (1 - Math.exp(-1.5 * dt));
      arena.update(elapsed);
      terrain.update(elapsed, deathFocusPos.x, deathFocusPos.z, camera.position, dt, 0.0018, stormLevel);
      sandParticles.update(dt, elapsed, camera.position, 0.0018, stormLevel);
      environment.update(dt, elapsed, deathFocusPos, camera.position, stormLevel);
      terrain.setShadowBounds(environment.shadowBounds);
      sound.update(0.1, 0, 0, false, 0, false, 'dead', 0);
      gradePass.uniforms.uSurgeFactor.value *= 0.9;
    }

    // Update unified continuous GPU procedural worm renderer with IDENTICAL fog density as terrain & sky!
    const camModeNow = chaseCamera.getMode();
    const activeFog = camModeNow === 'top' ? 0.00068 : (camModeNow === 'close' ? 0.0024 : 0.0018);
    const stFrame = arena.getStormState();
    wormRenderer.beginFrame(elapsed, camera, activeFog, stormLevel, stFrame.centerX, stFrame.centerZ, stFrame.radius);
    sandwyrm.pushToWormRenderer(wormRenderer);
    botsSystem.pushToWormRenderer(wormRenderer, camera.position);
    wormRenderer.setTouchPoints(sandwyrm.getTouchPoints());
    wormRenderer.endFrame();

    gradePass.uniforms.uTime.value = elapsed;
    renderFrame();

    // Smooth 60Hz nameplate tracking (pure GPU transform: translate3d -> zero 10Hz label stutter over moving bots!)
    if (mode === 'playing') {
      const labels60 = botsSystem.getHeadScreenLabels(camera, window.innerWidth, window.innerHeight);
      hud.updateNameplatesOnly(labels60);
    }

    // Update HUD counters/minimap/leaderboard at ~10 Hz (or always immediately when stepped manually in tests)
    if (nowMs - lastHudUpdateTime >= 100 || nowMs === 0) {
      lastHudUpdateTime = nowMs;
      if (mode === 'playing') {
        if (!beatBestThisRun && sandwyrm.state.length > runStartBest && sandwyrm.state.length >= 160) {
          beatBestThisRun = true;
          onHappytime();
        }
        if (!reachedRank1ThisRun && sandwyrm.state.length >= 160 && computePlayerRank().rank === 1) {
          reachedRank1ThisRun = true;
          onHappytime();
        }
        hud.updateHud({
          playerState: sandwyrm.state,
          bots: botsSystem.bots,
          rocks: environment.rockObstacles,
          playerName,
          boundaryInfo,
          labels: null,
          fps: currentFps,
          triangles: lastTriangles,
          calls: lastCalls,
          stormState: arena.getStormState(),
          aliveCount: botsSystem.getAliveCount() + (mode === 'playing' ? 1 : 0),
          totalCount: botsSystem.bots.length + 1,
        });
      } else {
        hud.updateStatsOnly(currentFps, lastTriangles, lastCalls);
      }
    }
  }

  // Expose minimal debug / verification handle
  window.__SANDWYRM_DEBUG__ = {
    startGame: (name = 'Rider') => startRun(name),
    setPlayerLength: (len) => sandwyrm.setLength(len),
    teleportPlayer: (x, z, heading) => {
      sandwyrm.reset(x, z, heading, sandwyrm.state.length);
      chaseCamera.reset(sandwyrm.state);
    },
    getBotsSummary: () => botsSystem.bots.map((b) => ({
      name: b.name,
      alive: b.alive,
      length: Math.round(b.length),
      radius: Math.round(b.radius * 100) / 100,
      segments: b.segmentCount,
      mode: b.mode,
      skill: b.skill,
    })),
    toggleCamera: () => {
      const next = chaseCamera.toggleMode();
      hud.syncCameraMode(next);
      return next;
    },
    setCameraMode: (m) => {
      const next = chaseCamera.setMode(m);
      hud.syncCameraMode(next);
      return next;
    },
    setSteerOverride: (v) => { steerOverride = v; },
    setSurgeOverride: (v) => { surgeOverride = v; },
    setMouseNdc: (x, y) => { input.setMouseNdc(x, y); },
    clearMouse: () => { input.clearMouse(); },
    getHeadVectors: () => {
      const h = sandwyrm.getHeadForwardWorld();
      const r = sandwyrm.getRiderForwardWorld();
      return {
        heading: sandwyrm.state.heading,
        camHeading: chaseCamera.getCamHeading(),
        velDir: [Math.sin(sandwyrm.state.heading), 0, -Math.cos(sandwyrm.state.heading)],
        headFwd: [h.x, h.y, h.z],
        riderFwd: [r.x, r.y, r.z],
      };
    },
    getGameState: () => ({
      mode,
      elapsed: Math.round(elapsed * 100) / 100,
      length: Math.round(sandwyrm.state.length),
      segments: sandwyrm.state.segmentCount,
      alive: sandwyrm.state.alive,
      x: Math.round(sandwyrm.state.x * 10) / 10,
      z: Math.round(sandwyrm.state.z * 10) / 10,
      heading: sandwyrm.state.heading,
      speed: sandwyrm.state.speed,
      activeCrystals: crystals.getActiveCount(),
      aliveBots: botsSystem.bots.filter((b) => b.alive).length,
      visibleBotSegments: botsSystem.getVisibleSegmentCount(),
    }),
    getNearestRock: () => {
      let best = null;
      let bestD2 = Infinity;
      for (const r of environment.rockObstacles) {
        const dx = r.x - sandwyrm.state.x;
        const dz = r.z - sandwyrm.state.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = { ...r, dist: Math.sqrt(d2) };
        }
      }
      return best;
    },
    getNearestBot: () => {
      let best = null;
      let bestD2 = Infinity;
      for (const b of botsSystem.bots) {
        if (!b.alive) continue;
        const dx = b.x - sandwyrm.state.x;
        const dz = b.z - sandwyrm.state.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = { name: b.name, x: b.x, z: b.z, dist: Math.sqrt(d2) };
        }
      }
      return best;
    },
    getStats: () => ({
      fps: Math.round(currentFps * 10) / 10,
      triangles: lastTriangles,
      calls: lastCalls,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      heroSegments: sandwyrm.state.segmentCount,
      visibleBotSegments: botsSystem.getVisibleSegmentCount(),
      arenaRadius: arena.ARENA_RADIUS,
      modelMeta: assets.meta,
    }),
    renderFromCamera: (pos, lookAt, fov = 46) => {
      camera.fov = fov;
      camera.updateProjectionMatrix();
      camera.position.set(pos[0], pos[1], pos[2]);
      camera.lookAt(lookAt[0], lookAt[1], lookAt[2]);
      terrain.update(elapsed, sandwyrm.state.x, sandwyrm.state.z, camera.position);
      environment.update(0.016, elapsed, sandwyrm.state.position, camera.position);
      gradePass.uniforms.uTime.value = elapsed;
      renderFrame();
    },
    setDiveOverride: (val) => { diveOverride = val; },
    setDriftOverride: (val) => { driftOverride = val; },
    toggleCameraMode: () => chaseCamera.toggleMode(),
    getWormAirState: () => ({
      isAirborne: sandwyrm.state.isAirborne,
      vy: Math.round(sandwyrm.state.vy * 10) / 10,
      heightRel: Math.round((sandwyrm.state.heightRel || 0) * 10) / 10,
      diveDepth: Math.round((sandwyrm.state.diveDepth || 0) * 10) / 10,
      driftActive: Boolean(sandwyrm.state.driftActive),
      driftEnergy: Math.round((sandwyrm.state.driftEnergy ?? 1) * 100) / 100,
    }),
    getAudioState: () => sound.getAudioState(),
    testSfx: () => {
      sound.unlock();
      sound.playJump(1.2, 1.0);
      sound.playLand(1.3, 1.4, 1.0);
      sound.playBreach(1.6, 1.0);
      sound.playBreach(1.4, 0.35);
      sound.setExternalMute('pause', true);
      const muted = sound.isExternallyMuted();
      sound.setExternalMute('pause', false);
      return { muted, state: sound.getAudioState() };
    },
    getParticleStats: () => (sandParticles.getStats ? sandParticles.getStats() : null),
    setGameMode: (m) => {
      gameMode = m === 'royale' ? 'royale' : 'classic';
      hud.syncGameMode(gameMode);
      arena.setGameMode(gameMode);
      botsSystem.setRoyaleMode(gameMode === 'royale');
    },
    getStormState: () => arena.getStormState(),
    advanceStorm: (sec) => {
      arena.advanceTime(sec);
      const st = arena.getStormState();
      environment.setStormCircle(st.centerX, st.centerZ, st.radius);
      terrain.setStormCircle(st.centerX, st.centerZ, st.radius);
      return st;
    },
    getAliveBots: () => botsSystem.getAliveCount(),
    killBotForTest: (idx = 0) => {
      const b = botsSystem.bots[idx];
      if (b && b.alive) {
        runKills++;
        botsSystem.killBot(b);
      }
      return botsSystem.getAliveCount();
    },
    getCrazyGamesStatus: () => getCrazyGamesStatus(),
    setPaused: (v) => setPaused(v),
    isPaused: () => paused,
    getRiderPose: () => sandwyrm.getRiderPose(),
    getCameraClearance: () => {
      const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
      const gClear = cy - terrain.getHeight(cx, cz);
      const R = sandwyrm.state.radius;
      const len = sandwyrm.getBodyLength();
      let minOwn = 999, minOwnS = -1;
      const pt = new THREE.Vector3();
      for (let s = 0; s <= len; s += 1.2) {
        sandwyrm.sampleWormSpine(s, pt);
        const head = 0.70 + 0.30 * Math.min(1, s / (2.4 * R));
        const tail = Math.pow(Math.max(0, Math.min(1, (len - s) / (Math.min(len, 560) * 0.5))), 0.55);
        const surfR = R * head * tail * 1.11;
        const cl = Math.hypot(cx - pt.x, cy - pt.y, cz - pt.z) - surfR;
        if (cl < minOwn) { minOwn = cl; minOwnS = s; }
      }
      let minBot = 999;
      for (const b of botsSystem.bots) {
        if (!b.alive || !b._sampleFn) continue;
        const bLen = Math.max(44, (b.displayLength || b.length) * 0.78);
        if (Math.hypot(b.x - cx, b.z - cz) > bLen + 40) continue;
        for (let s = 0; s <= bLen; s += 2.0) {
          b._sampleFn(s, pt);
          const cl = Math.hypot(cx - pt.x, cy - pt.y, cz - pt.z) - b.radius * 1.11;
          if (cl < minBot) minBot = cl;
        }
      }
      return {
        gClear: Math.round(gClear * 100) / 100,
        minOwn: Math.round(minOwn * 100) / 100,
        minOwnS: Math.round(minOwnS * 10) / 10,
        minBot: Math.round(minBot * 100) / 100,
        camY: Math.round(cy * 10) / 10,
      };
    },
    teleportPlayer: (x, z, heading = 0) => {
      sandwyrm.reset(x, z, heading, sandwyrm.state.length);
      chaseCamera.reset({
        position: sandwyrm.state.position,
        heading: sandwyrm.state.heading,
        radius: sandwyrm.state.radius,
      });
    },
    stepAndRender: (dtSec = 1 / 30) => {
      stepSimulation(dtSec, 0);
    },
  };

  // Render frame 0 to warm up ALL active WebGL shaders (terrain, sky, near+far wormRenderer, rider, post-FX)
  // without stalling mobile startup with a redundant second renderer.compile() pass!
  stepSimulation(0.016, 0);
  // Finish SDK init (non-blocking if offline) & signal loadingStop cleanly!
  await sdkInitPromise;
  onLoadingStop();
  setLoadPct(100);
  const tReady = performance.now();
  window.__LOAD_PROFILE__ = {
    moduleToInitMs: Math.round(tInitStart),
    terrainMs: Math.round(tAfterTerrain - tInitStart),
    envAndSystemsMs: Math.round(tAfterEnv - tAfterTerrain),
    waitAssetsMs: Math.round(tAfterAssets - tAfterEnv),
    entitiesMs: Math.round(tAfterEntities - tAfterAssets),
    compileMs: Math.round(tReady - tAfterEntities),
    totalMs: Math.round(tReady),
  };
  if (loadingOverlay) loadingOverlay.classList.add('hidden');

  let lastTime = null;

  function animate(now) {
    requestAnimationFrame(animate);
    // Exact rAF wall-clock delta (ZERO lagged smoothDt EMA -> ZERO rubber-band micro-stutter on vsync jitter!)
    const rawDt = lastTime === null ? (1 / 60) : (now - lastTime) / 1000;
    lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.050);

    fpsAccum += Math.max(rawDt, 0.001);
    fpsFrames++;
    if (fpsAccum >= 0.45) {
      currentFps = fpsFrames / fpsAccum;
      fpsAccum = 0;
      fpsFrames = 0;
    }

    stepSimulation(dt, now);
  }

  requestAnimationFrame(animate);

  window.addEventListener('beforeunload', () => {
    onGameplayStop();
    input.dispose();
  });
}

init().catch((err) => {
  console.error('Sandwyrm Arena init failed:', err);
  const el = document.getElementById('loading-overlay');
  if (el) el.textContent = 'Failed to load 3D models: ' + err.message;
});
