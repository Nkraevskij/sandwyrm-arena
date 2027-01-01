/**
 * Standalone Playgama Bridge bundler (does NOT touch dist/, dist-youtube/, scripts/build_crazygames.mjs, or Netlify files!):
 * - Outputs clean folder ./dist-playgama/ and archive ./sandwyrm-io-playgama.zip.
 * - Replaces CrazyGames SDK with official Playgama Bridge v2 script (https://bridge.playgama.com/v2/stable/playgama-bridge.js).
 * - Generates ./dist-playgama/playgama-bridge-config.json (interstitial placement + minimum delay).
 * - Wires ./dist-playgama/src/main.js to ./sdk/playgama.js:
 *     initialize, game_ready, gameplay_started/stopped, interstitial ad every 2nd death (with pause & mute),
 *     platform pause/visibility/audio events, and bridge.storage persistence with localStorage fallback.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist-playgama');
const ZIP_OUT = path.join(ROOT, 'sandwyrm-io-playgama.zip');

const RUNTIME_FILES = [
  'index.html',
  'manifest.webmanifest',
  'assets/music.mp3',
  'assets/models/rider.glb',
  'assets/models/rider_animated.glb',
];

const RUNTIME_DIRS = [
  'src',
  'vendor',
];

const SKIP_FILES = new Set([
  'src/sdk/crazygames.js',
  'src/sdk/youtube.js',
]);

const PLAYGAMA_BRIDGE_CONFIG = {
  advertisement: {
    minimumDelayBetweenInterstitial: 60,
    interstitial: {
      disable: false,
      placements: [
        {
          id: 'game_over',
        },
      ],
    },
  },
};

function collectFilesInDir(dirAbs, relPrefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const abs = path.join(dirAbs, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFilesInDir(abs, rel));
    } else if (entry.isFile()) {
      if (!SKIP_FILES.has(rel)) out.push(rel);
    }
  }
  return out;
}

function replaceExact(src, target, replacement, label) {
  if (!src.includes(target)) {
    throw new Error(`Playgama build transform failed: missing marker [${label}]`);
  }
  return src.replace(target, replacement);
}

function transformIndexHtml(html) {
  const cgScriptRe = /^[ \t]*<script[^>]*sdk\.crazygames\.com[^>]*><\/script>\r?\n?/m;
  if (!cgScriptRe.test(html)) {
    throw new Error('Playgama build transform failed: CrazyGames SDK script tag not found in index.html');
  }
  let out = html.replace(
    cgScriptRe,
    '  <script src="https://bridge.playgama.com/v2/stable/playgama-bridge.js"></script>\n'
  );
  // Prevent Cinzel title right-edge clip ("SANDWYRM.IO") & keep header spacing crisp
  const pgPolishCss = `
    .start-column {
      max-width: 380px;
    }
    .game-title {
      white-space: nowrap;
      padding-right: 4px;
    }
  </style>`;
  out = replaceExact(out, '  </style>', pgPolishCss, '</style>');
  return out;
}

function transformMainJs(src) {
  let out = src;

  // 1. Replace CrazyGames SDK import with Playgama Bridge SDK wrapper
  out = replaceExact(
    out,
    `import {\n  initCrazyGamesSDK,\n  onLoadingStart,\n  onLoadingStop,\n  onGameplayStart,\n  onGameplayStop,\n  onHappytime,\n  requestMidgameAd,\n  isInCrazyGamesIframe,\n  getCrazyGamesStatus,\n} from './sdk/crazygames.js';`,
    `import {\n  initPlaygamaSDK,\n  onGameReady,\n  onGameplayStart,\n  onGameplayStop,\n  showInterstitial,\n  savePlaygamaData,\n  loadPlaygamaData,\n  isInPlaygamaIframe,\n  getPlaygamaStatus,\n} from './sdk/playgama.js';\nconst onLoadingStop = () => {};\nconst onHappytime = () => {};`,
    'sdk import block'
  );

  // 2. Replace SDK initialization block with Playgama init + cloud storage hydrate
  out = replaceExact(
    out,
    `  // Start CrazyGames SDK v3 init + GLB downloads IN PARALLEL with CPU desert generation!\n  let pendingSdkMute = false;\n  let soundRef = null;\n  const sdkInitPromise = initCrazyGamesSDK({\n    onHostMuteChange: (muted) => {\n      pendingSdkMute = muted;\n      if (soundRef) soundRef.setExternalMute('sdk', muted);\n    },\n  }).then((ok) => {\n    if (ok) onLoadingStart();\n    return ok;\n  });`,
    `  // Start Playgama Bridge v2 init + storage hydrate IN PARALLEL with CPU desert generation!\n  let pendingSdkMute = false;\n  let pgHostPaused = false;\n  let pgPauseFn = null;\n  let soundRef = null;\n  const sdkInitPromise = initPlaygamaSDK({\n    onHostMuteChange: (muted) => {\n      pendingSdkMute = muted;\n      if (soundRef) soundRef.setExternalMute('sdk', muted);\n    },\n    onPause: (reason) => {\n      if (reason === 'interstitial') {\n        pgPauseFn?.(true);\n        adActive = true;\n        if (soundRef) soundRef.setExternalMute('ad', true);\n        return;\n      }\n      pgHostPaused = true;\n      if (soundRef) soundRef.setExternalMute('pg-pause', true);\n      pgPauseFn?.(true);\n    },\n    onResume: (reason) => {\n      if (reason === 'interstitial') {\n        adActive = false;\n        if (soundRef) soundRef.setExternalMute('ad', false);\n        if (!pgHostPaused) pgPauseFn?.(false);\n        return;\n      }\n      if (soundRef) soundRef.setExternalMute('pg-pause', false);\n      if (pgHostPaused) {\n        pgHostPaused = false;\n        if (!adActive) pgPauseFn?.(false);\n      }\n    },\n  }).then(async () => {\n    const saved = await loadPlaygamaData();\n    if (saved && typeof saved === 'object') {\n      try {\n        if (Number(saved.bestLength) > (Number(localStorage.getItem('sandwyrm_arena_best_length')) || 0)) {\n          localStorage.setItem('sandwyrm_arena_best_length', String(Math.round(Number(saved.bestLength))));\n        }\n        if (Number(saved.royaleWins) > (Number(localStorage.getItem('sandwyrm_arena_royale_wins')) || 0)) {\n          localStorage.setItem('sandwyrm_arena_royale_wins', String(Math.floor(Number(saved.royaleWins))));\n        }\n        if (typeof saved.playerName === 'string' && saved.playerName.trim()) {\n          localStorage.setItem('sandwyrm_arena_player_name', saved.playerName.trim().slice(0, 16));\n        }\n        if (typeof saved.skinId === 'string') localStorage.setItem('sandwyrm_arena_skin_id', saved.skinId);\n        if (typeof saved.cameraMode === 'string') localStorage.setItem('sandwyrm_arena_camera_mode', saved.cameraMode);\n        if (typeof saved.gameMode === 'string') localStorage.setItem('sandwyrm_arena_game_mode', saved.gameMode);\n      } catch {}\n    }\n    return true;\n  }).catch(() => false);`,
    'sdk init block'
  );

  // 3. Await storage hydrate before createHud reads localStorage
  out = replaceExact(
    out,
    `  const assets = await assetsPromise;`,
    `  await sdkInitPromise;\n  const assets = await assetsPromise;`,
    'await storage hydrate before hud'
  );

  // 4. Wire pgPauseFn & persistPlaygamaProgress helper
  out = replaceExact(
    out,
    `  function startRun(name) {`,
    `  pgPauseFn = (p) => setPaused(p);\n  function persistPlaygamaProgress(scoreOverride = 0) {\n    const best = Math.max(Math.round(hud.getBestLength?.() || 100), Math.round(scoreOverride || 0));\n    savePlaygamaData({\n      bestLength: best,\n      royaleWins: hud.getRoyaleWins?.() || 0,\n      playerName,\n      gameMode,\n      skinId: (() => { try { return localStorage.getItem('sandwyrm_arena_skin_id') || 'obsidian'; } catch { return 'obsidian'; } })(),\n      cameraMode: chaseCamera.getMode(),\n    });\n  }\n\n  function startRun(name) {`,
    'pgPauseFn and persist helper'
  );

  // 5. Persist record on player death
  out = replaceExact(
    out,
    `    input.setEnabled(false);\n    sound.playDeath();\n    onGameplayStop();`,
    `    input.setEnabled(false);\n    sound.playDeath();\n    persistPlaygamaProgress(finalLen);\n    onGameplayStop();`,
    'persist on death'
  );

  // 6. Persist record on Royale Victory
  out = replaceExact(
    out,
    `    input.setEnabled(false);\n    sound.playKill();\n    onHappytime();\n    onGameplayStop();`,
    `    input.setEnabled(false);\n    sound.playKill();\n    persistPlaygamaProgress(finalLen);\n    onHappytime();\n    onGameplayStop();`,
    'persist on victory'
  );

  // 7. Show Playgama interstitial every 2nd completed run (run #1 retry stays instant)
  out = replaceExact(
    out,
    `  async function handlePlayAgain(name) {\n    if (adActive) return;\n    // Show CrazyGames midgame ad every 2nd completed run (run #1 retry stays instant 0.2s!)\n    if (runsCompleted >= 2 && runsCompleted % 2 === 0) {\n      await requestMidgameAd({\n        onAdStart: () => {\n          adActive = true;\n          input.setEnabled(false);\n          sound.setExternalMute('ad', true);\n        },\n        onAdFinish: () => {\n          adActive = false;\n          sound.setExternalMute('ad', false);\n        },\n      });\n    }\n    startRun(name);\n  }`,
    `  async function handlePlayAgain(name) {\n    if (adActive) return;\n    // Show Playgama interstitial ad every 2nd completed run (run #1 retry stays instant)\n    if (runsCompleted >= 2 && runsCompleted % 2 === 0) {\n      await showInterstitial({\n        placement: 'game_over',\n        onAdStart: () => {\n          adActive = true;\n          input.setEnabled(false);\n          sound.setExternalMute('ad', true);\n        },\n        onAdFinish: () => {\n          adActive = false;\n          sound.setExternalMute('ad', false);\n        },\n      });\n    }\n    startRun(name);\n  }`,
    'handlePlayAgain interstitial'
  );

  // 8. Persist record when beating personal best mid-run
  out = replaceExact(
    out,
    `        if (!beatBestThisRun && sandwyrm.state.length > runStartBest && sandwyrm.state.length >= 160) {\n          beatBestThisRun = true;\n          onHappytime();\n        }`,
    `        if (!beatBestThisRun && sandwyrm.state.length > runStartBest && sandwyrm.state.length >= 160) {\n          beatBestThisRun = true;\n          persistPlaygamaProgress(sandwyrm.state.length);\n          onHappytime();\n        }`,
    'mid-run personal best persist'
  );

  // 9. Hide fullscreen button inside iframe
  out = replaceExact(
    out,
    `hideFullscreenBtn: isInCrazyGamesIframe(),`,
    `hideFullscreenBtn: isInPlaygamaIframe(),`,
    'hideFullscreenBtn'
  );

  // 10. Expose Playgama status debug helper
  out = replaceExact(
    out,
    `getCrazyGamesStatus: () => getCrazyGamesStatus(),`,
    `getPlaygamaStatus: () => getPlaygamaStatus(),`,
    'debug status'
  );

  // 11. Emit game_ready when menu becomes interactive
  out = replaceExact(
    out,
    `  if (loadingOverlay) loadingOverlay.classList.add('hidden');`,
    `  if (loadingOverlay) loadingOverlay.classList.add('hidden');\n  onGameReady();`,
    'game_ready'
  );

  return out;
}

// Pure Node ZIP writer (POSIX forward-slash paths for Linux/portal extraction)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name.replace(/\\/g, '/'), 'utf8');
    const crc = crc32(data);
    const isCompressedMedia = /\.(mp3|png|jpg|webp|ogg|woff2)$/i.test(name);
    const compData = isCompressedMedia ? data : zlib.deflateRawSync(data, { level: 9 });
    const method = isCompressedMedia ? 0 : 8;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compData.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, nameBuf, compData);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compData.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, nameBuf);
    offset += local.length + nameBuf.length + compData.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

// 1. Clean ./dist-playgama
if (fs.existsSync(DIST)) fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 2. Collect runtime file list (excludes crazygames.js, youtube.js, and raw assets/)
const allRel = [...RUNTIME_FILES];
for (const dir of RUNTIME_DIRS) {
  const dirAbs = path.join(ROOT, dir);
  if (!fs.existsSync(dirAbs)) throw new Error(`Missing required runtime directory: ${dir}`);
  allRel.push(...collectFilesInDir(dirAbs, dir));
}

// 3. Copy + transform for Playgama Bridge & run hygiene checks
let totalRawBytes = 0;
const zipEntries = [];
const FORBIDDEN_PATTERNS = [
  /sdk\.crazygames\.com/i,
  /youtube\.com\/game_api/i,
];

for (const rel of allRel) {
  const srcAbs = path.join(ROOT, rel);
  if (!fs.existsSync(srcAbs)) throw new Error(`Missing required runtime file: ${rel}`);
  const dstAbs = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true });

  let data = fs.readFileSync(srcAbs);
  if (rel === 'index.html') {
    data = Buffer.from(transformIndexHtml(data.toString('utf8')), 'utf8');
  } else if (rel === 'src/main.js') {
    data = Buffer.from(transformMainJs(data.toString('utf8')), 'utf8');
  }

  if (/\.(html|js|mjs|css|webmanifest)$/i.test(rel)) {
    const txt = data.toString('utf8');
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.test(txt)) {
        throw new Error(`Forbidden SDK reference (${pat}) found in dist-playgama/${rel}`);
      }
    }
  }

  fs.writeFileSync(dstAbs, data);
  totalRawBytes += data.length;
  zipEntries.push({ name: rel, data });
}

// 4. Write playgama-bridge-config.json into dist-playgama/ and ZIP
const configData = Buffer.from(JSON.stringify(PLAYGAMA_BRIDGE_CONFIG, null, 2) + '\n', 'utf8');
fs.writeFileSync(path.join(DIST, 'playgama-bridge-config.json'), configData);
totalRawBytes += configData.length;
zipEntries.push({ name: 'playgama-bridge-config.json', data: configData });

// 5. Write ./sandwyrm-io-playgama.zip
const zipBuf = buildZip(zipEntries);
fs.writeFileSync(ZIP_OUT, zipBuf);

console.log(`Built Playgama Bridge bundle in dist-playgama/: ${zipEntries.length} files`);
console.log(`  Uncompressed dist-playgama/ size : ${(totalRawBytes / (1024 * 1024)).toFixed(2)} MB`);
console.log(`  Final ZIP size                   : ${(zipBuf.length / (1024 * 1024)).toFixed(2)} MB -> ${ZIP_OUT}`);
