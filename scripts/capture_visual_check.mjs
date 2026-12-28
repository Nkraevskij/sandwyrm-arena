import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9251;
const URL = 'http://127.0.0.1:4173/?v=visual8pt_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-vis8-'));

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
        this.errors.push('EXCEPTION: ' + (msg.params?.exceptionDetails?.text || '') + ' ' + (msg.params?.exceptionDetails?.exception?.description || ''));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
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

function startFfmpeg(outPath) {
  const proc = spawn('ffmpeg', [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-r', '30',
    '-i', '-',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'fast',
    '-crf', '21',
    '-movflags', '+faststart',
    outPath,
  ], { stdio: ['pipe', 'ignore', 'ignore'] });
  return proc;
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

  for (let i = 0; i < 60; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `Boolean(window.__SANDWYRM_DEBUG__ && document.getElementById('loading-overlay')?.classList.contains('hidden'))`,
      returnByValue: true,
    });
    if (r.result?.value) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  // 1) Measure BOTH real live rAF FPS AND true unthrottled GPU FPS (gl.finish over 60 frames) + GPU name!
  await cdp.send('Runtime.evaluate', {
    expression: `
      window.__SANDWYRM_DEBUG__.startGame('Nomad');
      window.__SANDWYRM_DEBUG__.setSteerOverride(0.12);
    `,
  });

  const liveMetrics = await cdp.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `new Promise((resolve) => {
      const start = performance.now();
      let frames = 0;
      function tick() {
        frames++;
        const dtMs = performance.now() - start;
        if (dtMs >= 2000) {
          const st = window.__SANDWYRM_DEBUG__.getStats();
          const c = document.getElementById('game-canvas');
          const gl = c.getContext('webgl2') || c.getContext('webgl');
          const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
          const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER);
          resolve({
            gpu,
            rafFps: Math.round((frames * 1000) / dtMs),
            reportedFps: st.fps,
            triangles: st.triangles,
            calls: st.calls,
          });
        } else {
          requestAnimationFrame(tick);
        }
      }
      requestAnimationFrame(tick);
    })`,
  });
  console.log('LIVE_METRICS:', JSON.stringify(liveMetrics.result.value));

  // Unthrottled GPU frame time benchmark (eliminates headless Chrome rAF timer throttle!)
  const gpuBench = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const c = document.getElementById('game-canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      const d = window.__SANDWYRM_DEBUG__;
      for (let i = 0; i < 15; i++) d.stepAndRender(1/60);
      gl.finish();
      const t0 = performance.now();
      const N = 60;
      for (let i = 0; i < N; i++) d.stepAndRender(1/60);
      gl.finish();
      const ms = performance.now() - t0;
      const st = d.getStats();
      return { avgFrameMs: +(ms / N).toFixed(2), gpuFps: Math.round((N * 1000) / ms), triangles: st.triangles, calls: st.calls };
    })()`,
  });
  console.log('GPU_BENCH:', JSON.stringify(gpuBench.result.value));

  // 2) Deterministic clean NO-HUD screenshot right on a golden spark cluster & sweeping sunlit dunes!
  await cdp.send('Runtime.evaluate', {
    expression: `
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(160);
      const style = document.createElement('style');
      style.id = 'nohud-style';
      style.textContent = 'body > :not(#game-canvas) { display: none !important; opacity: 0 !important; visibility: hidden !important; }';
      document.head.appendChild(style);
      // Drive ~1.4 seconds so starter golden spark cluster lies directly ahead on sunlit dunes
      d.setSteerOverride(0.18);
      for (let i = 0; i < 24; i++) d.stepAndRender(1/30);
      d.setSteerOverride(-0.22);
      for (let i = 0; i < 18; i++) d.stepAndRender(1/30);
    `,
  });
  const nohudShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'visual_nohud.png'), Buffer.from(nohudShot.data, 'base64'));
  console.log('Saved visual_nohud.png');

  const nohudStats = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getStats())`,
    returnByValue: true,
  });
  console.log('NOHUD_STATS:', nohudStats.result.value);

  // 3) Record 15-second (450 frames @ 30fps) gameplay video (with HUD visible)
  await cdp.send('Runtime.evaluate', {
    expression: `
      document.getElementById('nohud-style')?.remove();
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(150);
      d.setSteerOverride(0.0);
      d.setSurgeOverride(false);
      d.setDriftOverride(false);
      d.setDiveOverride(false);
    `,
  });

  const videoPath = path.join(ARTIFACT_DIR, 'visual_15s.mp4');
  const ffmpeg = startFfmpeg(videoPath);
  const TOTAL_FRAMES = 450; // 15 seconds @ 30fps

  for (let f = 0; f < TOTAL_FRAMES; f++) {
    const t = f / 30;
    let steer = 0.0;
    let surge = false;
    let drift = false;
    let dive = false;

    if (t < 2.2) {
      // Glide smoothly through the first golden spark cluster
      steer = -0.10;
    } else if (t < 4.8) {
      // Sweeping left curve over sunlit barghan dune crest (avoids right-flank bot)
      steer = -0.42;
    } else if (t < 8.0) {
      // Surge boost across sweeping dunes & crests (crisp sharp picture, zero blur)
      steer = 0.14;
      surge = true;
    } else if (t < 10.2) {
      // Smooth Drift turn carving across sunlit/shadowed slopes
      steer = -0.58;
      drift = true;
    } else if (t < 12.6) {
      // Dive under the sand & breach back out
      steer = 0.18;
      dive = t < 11.8;
    } else {
      // Scenic finish gliding toward pale horizon & dunes
      steer = -0.12;
    }

    await cdp.send('Runtime.evaluate', {
      expression: `
        (() => {
          const d = window.__SANDWYRM_DEBUG__;
          d.setSteerOverride(${steer});
          d.setSurgeOverride(${surge});
          d.setDriftOverride(${drift});
          d.setDiveOverride(${dive});
          d.stepAndRender(1/30);
        })();
      `,
    });

    const frame = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
    const buf = Buffer.from(frame.data, 'base64');
    if (!ffmpeg.stdin.write(buf)) {
      await new Promise((res) => ffmpeg.stdin.once('drain', res));
    }
  }

  ffmpeg.stdin.end();
  await new Promise((res) => ffmpeg.on('close', res));
  console.log('Saved visual_15s.mp4');

  // Extract 2x2 verification frame grid at 1.5s, 6.0s, 9.5s, 13.5s
  const gridPath = path.join(ARTIFACT_DIR, 'visual_15s_grid.png');
  execFileSync('ffmpeg', [
    '-y',
    '-i', videoPath,
    '-vf', "select='eq(n,45)+eq(n,180)+eq(n,285)+eq(n,405)',scale=640:360,tile=2x2",
    '-frames:v', '1',
    gridPath,
  ], { stdio: 'ignore' });
  console.log('Saved visual_15s_grid.png');

  console.log('ERRORS_COUNT:', cdp.errors.length);
  if (cdp.errors.length) console.log('ERRORS:', cdp.errors);

  cdp.close();
  chrome.kill();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

run().catch((err) => {
  console.error(err);
  chrome.kill();
  process.exit(1);
});
