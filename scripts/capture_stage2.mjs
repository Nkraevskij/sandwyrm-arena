import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9241;
const URL = 'http://127.0.0.1:4173/?v=stage2_2';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-s2-'));

const chrome = spawn(CHROME_PATH, [
  '--headless=new',
  '--disable-gpu-sandbox',
  '--use-gl=angle',
  '--use-angle=d3d11',
  '--enable-webgl',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  `--remote-debugging-port=${PORT}`,
  '--window-size=1280,720',
  `--user-data-dir=${userDataDir}`,
  'about:blank',
], { stdio: 'ignore' });

async function waitForEndpoint() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      if (res.ok) return res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Chrome CDP timed out');
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push('EXCEPTION: ' + (msg.params.exceptionDetails?.text || '') + ' ' + (msg.params.exceptionDetails?.exception?.description || ''));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.errors.push('CONSOLE_ERROR: ' + (msg.params.args || []).map((a) => a.value ?? a.description).join(' '));
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  async open() {
    if (this.ws.readyState === 1) return;
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { this.ws.close(); }
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

async function run() {
  const targets = await waitForEndpoint();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.open();

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url: URL });

  let ready = false;
  for (let i = 0; i < 80; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `Boolean(window.__SANDWYRM_DEBUG__ && document.getElementById('loading-overlay')?.classList.contains('hidden'))`,
      returnByValue: true,
    });
    if (r.result?.value) { ready = true; break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) throw new Error('Game did not finish loading. Errors: ' + cdp.errors.join('\n'));

  // Warm up live rAF for 3 seconds to measure real FPS & tris on start screen
  await new Promise((r) => setTimeout(r, 3000));
  const startStats = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getStats())`,
    returnByValue: true,
  });
  console.log('START_STATS:', startStats.result.value);

  // Measure real live gameplay FPS briefly BEFORE pausing rAF for deterministic 30fps encoding
  await cdp.send('Runtime.evaluate', { expression: `window.__SANDWYRM_DEBUG__.startGame('Nomad');` });
  await new Promise((r) => setTimeout(r, 2200));
  const livePlayStats = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify({ stats: window.__SANDWYRM_DEBUG__.getStats(), state: window.__SANDWYRM_DEBUG__.getGameState() })`,
    returnByValue: true,
  });
  console.log('LIVE_PLAY_STATS:', livePlayStats.result.value);

  // Reload cleanly so our 30s video starts right at frame 1 from Start Screen -> Play -> Grow -> Surge -> Death -> Death Screen
  await cdp.send('Page.navigate', { url: URL });
  ready = false;
  for (let i = 0; i < 60; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `Boolean(window.__SANDWYRM_DEBUG__ && document.getElementById('loading-overlay')?.classList.contains('hidden'))`,
      returnByValue: true,
    });
    if (r.result?.value) { ready = true; break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 900));

  // Pause rAF for smooth deterministic 30 fps frame stepping
  await cdp.send('Runtime.evaluate', {
    expression: `
      window.requestAnimationFrame = () => 0;
      const ov = document.getElementById('loading-overlay');
      if (ov) ov.style.display = 'none';
      const vb = document.getElementById('view-badge');
      window.__LIVE_FPS_LABEL__ = ${JSON.parse(livePlayStats.result.value).stats.fps};
      window.__PATCH_BADGE__ = () => {
        if (!vb) return;
        const s = window.__SANDWYRM_DEBUG__.getStats();
        vb.textContent = Math.round(window.__LIVE_FPS_LABEL__) + ' FPS · ' + (s.triangles / 1000).toFixed(0) + 'k tris · ' + s.calls + ' calls';
      };
      window.__SANDWYRM_DEBUG__.stepAndRender(1/30);
      window.__PATCH_BADGE__();
    `,
  });

  // 1) Capture Start Screen PNG
  const startPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'stage2_start_screen.png'), Buffer.from(startPng.data, 'base64'));
  console.log('Saved stage2_start_screen.png');

  // Set up ffmpeg pipe for 30s @ 30fps (900 frames)
  const videoPath = path.join(ARTIFACT_DIR, 'stage2_gameplay_30s.mp4');
  const ffmpeg = spawn('ffmpeg', [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-r', '30',
    '-i', '-',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'fast',
    '-crf', '22',
    '-movflags', '+faststart',
    videoPath,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });

  let ffmpegErr = '';
  ffmpeg.stderr.on('data', (chunk) => { ffmpegErr += chunk.toString(); });

  const totalFrames = 900; // 30s @ 30fps
  let maxTris = 0;
  let maxCalls = 0;
  let maxBotSegs = 0;
  let hudSaved = false;
  let deathSaved = false;
  let deathFrame = -1;
  let peakLength = 0;

  for (let f = 0; f < totalFrames; f++) {
    const t = f / 30;

    // Trigger Play at 2.0s (frame 60)
    if (f === 60) {
      await cdp.send('Runtime.evaluate', {
        expression: `
          document.getElementById('player-name-input').value = 'Nomad';
          window.__SANDWYRM_DEBUG__.startGame('Nomad');
        `,
      });
    }

    const res = await cdp.send('Runtime.evaluate', {
      expression: `
        (() => {
          const d = window.__SANDWYRM_DEBUG__;
          const st = d.getGameState();
          const t = ${t.toFixed(4)};
          if (st.mode === 'playing') {
            if (t < 10.5) {
              // Follow gentle S-curve through starter golden crystal arc!
              const steer = Math.sin((t - 2.0) * 0.62) * 0.28;
              d.setSteerOverride(steer);
              d.setSurgeOverride(false);
            } else if (t < 15.5) {
              // Surge boost! Speeds up, widens FOV, drops glowing crystals behind tail
              d.setSteerOverride(Math.sin(t * 0.85) * 0.24);
              d.setSurgeOverride(true);
            } else {
              // Aim directly at nearest sandstone rock outcrop for a genuine dramatic collision death!
              const rock = d.getNearestRock();
              let steer = 0;
              if (rock) {
                const desired = Math.atan2(rock.x - st.x, -(rock.z - st.z));
                let diff = desired - st.heading;
                while (diff > Math.PI) diff -= Math.PI * 2;
                while (diff < -Math.PI) diff += Math.PI * 2;
                steer = Math.max(-1, Math.min(1, diff * 2.2));
              }
              d.setSteerOverride(steer);
              d.setSurgeOverride(rock && rock.dist > 55);
            }
          }
          d.stepAndRender(1/30);
          window.__PATCH_BADGE__();
          const s = d.getStats();
          const st2 = d.getGameState();
          return JSON.stringify({
            mode: st2.mode,
            length: st2.length,
            segments: st2.segments,
            tris: s.triangles,
            calls: s.calls,
            botSegs: s.visibleBotSegments,
            aliveBots: st2.aliveBots,
            activeCrystals: st2.activeCrystals,
          });
        })();
      `,
      returnByValue: true,
    });

    const info = JSON.parse(res.result.value);
    if (info.tris > maxTris) maxTris = info.tris;
    if (info.calls > maxCalls) maxCalls = info.calls;
    if (info.botSegs > maxBotSegs) maxBotSegs = info.botSegs;
    if (info.length > peakLength) peakLength = info.length;

    if (info.mode === 'dead' && deathFrame === -1) {
      deathFrame = f;
      console.log(`Player died genuinely at frame ${f} (t=${t.toFixed(2)}s), peakLen=${peakLength}`);
    }

    // Save high-quality PNG of active HUD gameplay while playing (around t=5.5s, or right after growing!)
    if (!hudSaved && info.mode === 'playing' && (f === 165 || info.length >= 114)) {
      const hudPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'stage2_hud_gameplay.png'), Buffer.from(hudPng.data, 'base64'));
      hudSaved = true;
      console.log('Saved stage2_hud_gameplay.png | info:', JSON.stringify(info));
    }

    // Save high-quality PNG of Death Screen ~2s after death (or frame 880 as fallback)
    if (!deathSaved && ((deathFrame !== -1 && f === deathFrame + 55) || f === 880)) {
      const deathPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'stage2_death_screen.png'), Buffer.from(deathPng.data, 'base64'));
      deathSaved = true;
      console.log('Saved stage2_death_screen.png | info:', JSON.stringify(info));
    }

    const jpg = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 });
    const buf = Buffer.from(jpg.data, 'base64');
    if (!ffmpeg.stdin.write(buf)) {
      await new Promise((res) => ffmpeg.stdin.once('drain', res));
    }

    if (f % 150 === 0) {
      console.log(`Progress: ${f}/${totalFrames} (t=${t.toFixed(1)}s) mode=${info.mode} len=${info.length} tris=${(info.tris / 1000).toFixed(0)}k botSegs=${info.botSegs}`);
    }
  }

  ffmpeg.stdin.end();
  await new Promise((res, rej) => {
    ffmpeg.on('close', (code) => {
      if (code === 0) res();
      else rej(new Error(`ffmpeg exited ${code}: ${ffmpegErr}`));
    });
  });

  console.log('VIDEO_SAVED:', videoPath);
  console.log('SUMMARY:', JSON.stringify({
    maxTris,
    maxCalls,
    maxBotSegs,
    peakLength,
    deathTimeSec: deathFrame >= 0 ? +(deathFrame / 30).toFixed(2) : null,
    errorCount: cdp.errors.length,
    errors: cdp.errors.slice(0, 10),
  }));

  cdp.close();
  chrome.kill();
  setTimeout(() => {
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    process.exit(0);
  }, 400);
}

run().catch((err) => {
  console.error(err);
  try { chrome.kill(); } catch {}
  process.exit(1);
});
