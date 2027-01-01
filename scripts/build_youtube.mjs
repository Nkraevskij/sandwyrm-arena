/**
 * Standalone YouTube Playables bundler (does NOT touch dist/, scripts/build_crazygames.mjs, or Netlify files!):
 * - Outputs clean folder ./dist-youtube/ and archive ./sandwyrm-io-youtube.zip (< 30 MB limit).
 * - Strips CrazyGames SDK & Google Fonts CDN (system fallback fonts only, local vendored Three.js).
 * - Injects official https://www.youtube.com/game_api/v1 ONLY in dist-youtube/index.html.
 * - Wires dist-youtube/src/main.js to ./sdk/youtube.js:
 *     firstFrameReady, gameReady, onPause/onResume, onAudioEnabledChange/isAudioEnabled, sendScore, saveData/loadData.
 * - Adds crisp 9:16 portrait mobile layout polish without modifying source CrazyGames/Netlify index.html.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist-youtube');
const ZIP_OUT = path.join(ROOT, 'sandwyrm-io-youtube.zip');
const MAX_ZIP_BYTES = 30 * 1024 * 1024;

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
]);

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
    throw new Error(`YouTube build transform failed: missing marker [${label}]`);
  }
  return src.replace(target, replacement);
}

function transformIndexHtml(html) {
  let out = html;

  // 1. Remove Google Fonts CDN preconnect/stylesheets completely (100% offline/system fonts)
  out = out.replace(/^[ \t]*<link[^>]*fonts\.googleapis\.com[^>]*>\r?\n?/gm, '');
  out = out.replace(/^[ \t]*<link[^>]*fonts\.gstatic\.com[^>]*>\r?\n?/gm, '');
  out = out.replace(/^[ \t]*<noscript>[\s\S]*?fonts\.googleapis\.com[\s\S]*?<\/noscript>\r?\n?/gm, '');

  // 2. Replace CrazyGames SDK with official YouTube Playables SDK v1
  const cgScriptRe = /^[ \t]*<script[^>]*sdk\.crazygames\.com[^>]*><\/script>\r?\n?/m;
  if (!cgScriptRe.test(out)) {
    throw new Error('YouTube build transform failed: CrazyGames SDK script tag not found in index.html');
  }
  out = out.replace(
    cgScriptRe,
    '  <script src="https://www.youtube.com/game_api/v1"></script>\n'
  );

  // 3. Replace external webfont names with zero-network system fallbacks in CSS font-family rules
  out = out.replace(/'Barlow Condensed',\s*/g, '');
  out = out.replace(/'Cinzel',\s*/g, '');

  // 4. Add responsive 9:16 portrait + 16:9 landscape polish (also accommodates wider system fallback fonts!)
  const ytResponsiveCss = `
    /* YouTube Playables fallback-font sizing + 9:16 portrait / 16:9 landscape polish */
    .start-column {
      max-width: 380px;
    }
    .game-title {
      font-size: clamp(24px, 2.7vw, 32px);
      letter-spacing: 0.06em;
      white-space: nowrap;
    }
    .hud-tac-head {
      gap: 10px;
      white-space: nowrap;
    }
    @media (max-width: 520px) and (orientation: portrait) {
      #start-screen {
        justify-content: center;
        align-items: center;
        padding: max(20px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom));
        background: linear-gradient(180deg, rgba(14, 11, 8, 0.72) 0%, rgba(14, 11, 8, 0.42) 55%, rgba(14, 11, 8, 0.76) 100%);
      }
      .start-column {
        align-items: center;
        text-align: center;
        max-width: 332px;
        gap: 11px;
      }
      .game-title {
        font-size: 26px;
        letter-spacing: 0.06em;
      }
      #player-name-input {
        text-align: center;
      }
      #skin-picker {
        justify-content: center;
      }
      .skin-swatch {
        width: 44px;
        height: 44px;
        flex: 0 0 44px;
      }
      #camera-picker,
      #mode-picker {
        margin: 0 auto;
        justify-content: center;
      }
      .menu-controls-foot {
        display: none;
      }
      #hud-top-left {
        min-width: 132px;
        max-width: 168px;
      }
      #royale-status {
        max-width: 170px;
      }
      #top-quick-bar {
        top: calc(148px + env(safe-area-inset-top, 0px));
        gap: 6px;
      }
      .quick-icon-btn {
        width: 32px;
        height: 32px;
      }
      #death-card,
      #pause-screen .overlay-card {
        min-width: 0;
        width: min(320px, 90vw);
        padding: 22px 20px 20px;
      }
      #mobile-actions {
        right: calc(14px + env(safe-area-inset-right, 0px));
        bottom: calc(20px + env(safe-area-inset-bottom, 0px));
      }
      #touch-steer-zone {
        top: calc(192px + env(safe-area-inset-top, 0px));
      }
    }
    @media (max-height: 460px) and (orientation: landscape) {
      .start-column {
        gap: 8px;
      }
      .skin-swatch {
        width: 40px;
        height: 40px;
        flex: 0 0 40px;
      }
      .primary-btn {
        padding: 10px 20px;
        font-size: 16px;
      }
    }
  </style>`;
  out = replaceExact(out, '  </style>', ytResponsiveCss, '</style>');

  return out;
}

function transformMainJs(src) {
  let out = src;

  // 1. Replace CrazyGames SDK import with YouTube Playables SDK wrapper
  out = replaceExact(
    out,
    `import {\n  initCrazyGamesSDK,\n  onLoadingStart,\n  onLoadingStop,\n  onGameplayStart,\n  onGameplayStop,\n  onHappytime,\n  requestMidgameAd,\n  isInCrazyGamesIframe,\n  getCrazyGamesStatus,\n} from './sdk/crazygames.js';`,
    `import {\n  initYouTubeSDK,\n  signalFirstFrameReady,\n  signalGameReady,\n  sendScore as ytSendScore,\n  saveData as ytSaveData,\n  loadData as ytLoadData,\n  isInYouTubePlayables,\n  getYouTubeStatus,\n} from './sdk/youtube.js';\nconst onLoadingStart = () => {};\nconst onLoadingStop = () => {};\nconst onGameplayStart = () => {};\nconst onGameplayStop = () => {};\nconst onHappytime = () => {};`,
    'sdk import block'
  );

  // 2. Replace SDK initialization block with YouTube init (audioEnabled, onPause, onResume, cloud save hydrate)
  out = replaceExact(
    out,
    `  // Start CrazyGames SDK v3 init + GLB downloads IN PARALLEL with CPU desert generation!\n  let pendingSdkMute = false;\n  let soundRef = null;\n  const sdkInitPromise = initCrazyGamesSDK({\n    onHostMuteChange: (muted) => {\n      pendingSdkMute = muted;\n      if (soundRef) soundRef.setExternalMute('sdk', muted);\n    },\n  }).then((ok) => {\n    if (ok) onLoadingStart();\n    return ok;\n  });`,
    `  // Initialize YouTube Playables SDK v1 + hydrate saved best/wins from ytgame.game.loadData()\n  let pendingSdkMute = false;\n  let ytHostPaused = false;\n  let ytPauseFn = null;\n  let soundRef = null;\n  initYouTubeSDK({\n    onHostMuteChange: (muted) => {\n      pendingSdkMute = muted;\n      if (soundRef) soundRef.setExternalMute('sdk', muted);\n    },\n    onPause: () => {\n      ytHostPaused = true;\n      if (soundRef) soundRef.setExternalMute('yt-pause', true);\n      ytPauseFn?.(true);\n    },\n    onResume: () => {\n      if (soundRef) soundRef.setExternalMute('yt-pause', false);\n      if (ytHostPaused) {\n        ytHostPaused = false;\n        ytPauseFn?.(false);\n      }\n    },\n  });\n  const sdkInitPromise = ytLoadData().then((saved) => {\n    if (saved && typeof saved === 'object') {\n      try {\n        if (Number(saved.bestLength) > (Number(localStorage.getItem('sandwyrm_arena_best_length')) || 0)) {\n          localStorage.setItem('sandwyrm_arena_best_length', String(Math.round(Number(saved.bestLength))));\n        }\n        if (Number(saved.royaleWins) > (Number(localStorage.getItem('sandwyrm_arena_royale_wins')) || 0)) {\n          localStorage.setItem('sandwyrm_arena_royale_wins', String(Math.floor(Number(saved.royaleWins))));\n        }\n        if (typeof saved.playerName === 'string' && saved.playerName.trim()) {\n          localStorage.setItem('sandwyrm_arena_player_name', saved.playerName.trim().slice(0, 16));\n        }\n        if (typeof saved.skinId === 'string') localStorage.setItem('sandwyrm_arena_skin_id', saved.skinId);\n        if (typeof saved.cameraMode === 'string') localStorage.setItem('sandwyrm_arena_camera_mode', saved.cameraMode);\n        if (typeof saved.gameMode === 'string') localStorage.setItem('sandwyrm_arena_game_mode', saved.gameMode);\n      } catch {}\n    }\n    return true;\n  }).catch(() => false);`,
    'sdk init block'
  );

  // 3. Ensure saved cloud data is awaited BEFORE createHud reads localStorage
  out = replaceExact(
    out,
    `  const assets = await assetsPromise;`,
    `  await sdkInitPromise;\n  const assets = await assetsPromise;`,
    'await cloud save before hud'
  );

  // 4. Wire ytPauseFn right after setPaused definition
  out = replaceExact(
    out,
    `  function startRun(name) {`,
    `  ytPauseFn = (p) => setPaused(p);\n  function persistYouTubeProgress(scoreOverride = 0) {\n    const best = Math.max(Math.round(hud.getBestLength?.() || 100), Math.round(scoreOverride || 0));\n    ytSendScore(best);\n    ytSaveData({\n      bestLength: best,\n      royaleWins: hud.getRoyaleWins?.() || 0,\n      playerName,\n      gameMode,\n      skinId: (() => { try { return localStorage.getItem('sandwyrm_arena_skin_id') || 'obsidian'; } catch { return 'obsidian'; } })(),\n      cameraMode: chaseCamera.getMode(),\n    });\n  }\n\n  function startRun(name) {`,
    'ytPauseFn and persist helper'
  );

  // 5. Send score & persist progress on player death
  out = replaceExact(
    out,
    `    input.setEnabled(false);\n    sound.playDeath();\n    onGameplayStop();`,
    `    input.setEnabled(false);\n    sound.playDeath();\n    persistYouTubeProgress(finalLen);\n    onGameplayStop();`,
    'persist on death'
  );

  // 6. Send score & persist progress on Royale Victory
  out = replaceExact(
    out,
    `    input.setEnabled(false);\n    sound.playKill();\n    onHappytime();\n    onGameplayStop();`,
    `    input.setEnabled(false);\n    sound.playKill();\n    persistYouTubeProgress(finalLen);\n    onHappytime();\n    onGameplayStop();`,
    'persist on victory'
  );

  // 7. Strip CrazyGames midgame ad call in handlePlayAgain (YouTube Playables runs instant restart)
  out = replaceExact(
    out,
    `  async function handlePlayAgain(name) {\n    if (adActive) return;\n    // Show CrazyGames midgame ad every 2nd completed run (run #1 retry stays instant 0.2s!)\n    if (runsCompleted >= 2 && runsCompleted % 2 === 0) {\n      await requestMidgameAd({\n        onAdStart: () => {\n          adActive = true;\n          input.setEnabled(false);\n          sound.setExternalMute('ad', true);\n        },\n        onAdFinish: () => {\n          adActive = false;\n          sound.setExternalMute('ad', false);\n        },\n      });\n    }\n    startRun(name);\n  }`,
    `  function handlePlayAgain(name) {\n    if (adActive) return;\n    startRun(name);\n  }`,
    'handlePlayAgain'
  );

  // 8. Hide fullscreen button inside YouTube Playables iframe
  out = replaceExact(
    out,
    `hideFullscreenBtn: isInCrazyGamesIframe(),`,
    `hideFullscreenBtn: isInYouTubePlayables() || window.self !== window.top,`,
    'hideFullscreenBtn'
  );

  // 9. Expose YouTube status debug helper
  out = replaceExact(
    out,
    `getCrazyGamesStatus: () => getCrazyGamesStatus(),`,
    `getYouTubeStatus: () => getYouTubeStatus(),`,
    'debug status'
  );

  // 10. Report score when beating personal best mid-run
  out = replaceExact(
    out,
    `        if (!beatBestThisRun && sandwyrm.state.length > runStartBest && sandwyrm.state.length >= 160) {\n          beatBestThisRun = true;\n          onHappytime();\n        }`,
    `        if (!beatBestThisRun && sandwyrm.state.length > runStartBest && sandwyrm.state.length >= 160) {\n          beatBestThisRun = true;\n          persistYouTubeProgress(sandwyrm.state.length);\n          onHappytime();\n        }`,
    'mid-run personal best score'
  );

  // 11. Emit firstFrameReady() right after frame 0 & gameReady() right when start menu shows!
  out = replaceExact(
    out,
    `  stepSimulation(0.016, 0);\n  // Finish SDK init (non-blocking if offline) & signal loadingStop cleanly!\n  await sdkInitPromise;\n  onLoadingStop();`,
    `  stepSimulation(0.016, 0);\n  signalFirstFrameReady();\n  // Finish SDK init (non-blocking if offline) & signal gameReady cleanly!\n  await sdkInitPromise;\n  onLoadingStop();`,
    'firstFrameReady'
  );
  out = replaceExact(
    out,
    `  if (loadingOverlay) loadingOverlay.classList.add('hidden');`,
    `  if (loadingOverlay) loadingOverlay.classList.add('hidden');\n  signalGameReady();`,
    'gameReady'
  );

  return out;
}

// Pure Node ZIP writer (POSIX forward-slash paths for Linux/YouTube Playables extraction)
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

// 1. Clean ./dist-youtube
if (fs.existsSync(DIST)) fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 2. Collect runtime file list (excludes src/sdk/crazygames.js and raw assets/)
const allRel = [...RUNTIME_FILES];
for (const dir of RUNTIME_DIRS) {
  const dirAbs = path.join(ROOT, dir);
  if (!fs.existsSync(dirAbs)) throw new Error(`Missing required runtime directory: ${dir}`);
  allRel.push(...collectFilesInDir(dirAbs, dir));
}

// 3. Copy + transform for YouTube Playables & run offline hygiene checks
let totalRawBytes = 0;
const zipEntries = [];
const FORBIDDEN_PATTERNS = [
  /sdk\.crazygames\.com/i,
  /fonts\.googleapis\.com/i,
  /fonts\.gstatic\.com/i,
  /cdn\.jsdelivr\.net/i,
  /unpkg\.com/i,
];

for (const rel of allRel) {
  const srcAbs = path.join(ROOT, rel);
  if (!fs.existsSync(srcAbs)) throw new Error(`Missing required runtime file: ${rel}`);
  const dstAbs = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true });

  let data = fs.readFileSync(srcAbs);
  if (rel === 'index.html') {
    const html = transformIndexHtml(data.toString('utf8'));
    data = Buffer.from(html, 'utf8');
  } else if (rel === 'src/main.js') {
    const js = transformMainJs(data.toString('utf8'));
    data = Buffer.from(js, 'utf8');
  }

  // Verify zero forbidden external CDN/SDK references remain in shipped HTML/JS
  if (/\.(html|js|mjs|css|webmanifest)$/i.test(rel)) {
    const txt = data.toString('utf8');
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.test(txt)) {
        throw new Error(`Forbidden external reference (${pat}) found in dist-youtube/${rel}`);
      }
    }
  }

  fs.writeFileSync(dstAbs, data);
  totalRawBytes += data.length;
  zipEntries.push({ name: rel, data });
}

// 4. Write ./sandwyrm-io-youtube.zip and enforce < 30 MB limit
const zipBuf = buildZip(zipEntries);
if (zipBuf.length >= MAX_ZIP_BYTES) {
  throw new Error(`YouTube Playables ZIP exceeds 30 MB limit: ${(zipBuf.length / (1024 * 1024)).toFixed(2)} MB`);
}
fs.writeFileSync(ZIP_OUT, zipBuf);

console.log(`Built YouTube Playables bundle in dist-youtube/: ${zipEntries.length} files`);
console.log(`  Uncompressed dist-youtube/ size : ${(totalRawBytes / (1024 * 1024)).toFixed(2)} MB`);
console.log(`  Final ZIP size                  : ${(zipBuf.length / (1024 * 1024)).toFixed(2)} MB -> ${ZIP_OUT} (limit 30 MB)`);
