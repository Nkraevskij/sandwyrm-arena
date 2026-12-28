import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9277;
const URL = 'http://127.0.0.1:4173/?v=cam15s_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-cam15-'));
const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-camframes-'));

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
    await new Promise((r) => setTimeout(r, 200));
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
      if (msg.method === 'Runtime.exceptionThrown') this.errors.push(msg.params?.exceptionDetails?.text || 'EXC');
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.errors.push((msg.params.args || []).map((a) => a.value ?? a.description).join(' '));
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
    await new Promise((r) => setTimeout(r, 200));
  }

  // Start in default chase camera (low, close rear-over-shoulder), disable rAF for deterministic 30fps capture
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(210);
      d.setSteerOverride(0);
      d.setSurgeOverride(false);
      d.setDriftOverride(false);
      for (let i = 0; i < 20; i++) d.stepAndRender(1/30);
    })()`,
  });

  const FPS = 30;
  const TOTAL_FRAMES = 450; // 15.0 seconds
  const telemetry = [];

  for (let f = 0; f < TOTAL_FRAMES; f++) {
    const t = f / FPS;
    // Choreographed 15s demo: cruise -> left turn (lag+catchup) -> Surge (+6 FOV) -> right turn -> settle
    let steer = 0.0;
    let surge = false;
    if (t < 2.6) {
      steer = 0.06;
    } else if (t < 5.2) {
      steer = -0.82;
    } else if (t < 6.8) {
      steer = 0.0; // camera catches up smoothly
    } else if (t < 10.6) {
      surge = true;
      steer = t < 8.6 ? 0.35 : -0.18;
    } else if (t < 13.0) {
      steer = 0.80;
    } else {
      steer = 0.0;
    }

    const res = await cdp.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const d = window.__SANDWYRM_DEBUG__;
        const s = d.getGameState();
        if (!s.alive) {
          d.startGame('Nomad');
          d.setPlayerLength(210);
        }
        d.setSteerOverride(${steer});
        d.setSurgeOverride(${surge});
        d.stepAndRender(1/30);
        if (${f % 45 === 0}) {
          const hv = d.getHeadVectors();
          return JSON.stringify({ t: +(${t}).toFixed(1), heading: +hv.heading.toFixed(2), camHeading: +hv.camHeading.toFixed(2), speed: Math.round(d.getGameState().speed), surge: ${surge}, stats: d.getStats() });
        }
        return '';
      })()`,
    });
    if (res.result?.value) telemetry.push(res.result.value);

    const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
    const name = `f_${String(f).padStart(4, '0')}.jpg`;
    fs.writeFileSync(path.join(framesDir, name), Buffer.from(shot.data, 'base64'));
  }

  console.log('TELEMETRY:\n' + telemetry.join('\n'));
  console.log('ERRORS:', cdp.errors.length, cdp.errors);

  cdp.close();
  chrome.kill();

  const outMp4 = path.join(ARTIFACT_DIR, 'camera_15s.mp4');
  execFileSync('ffmpeg', [
    '-y',
    '-framerate', '30',
    '-i', path.join(framesDir, 'f_%04d.jpg'),
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-crf', '21',
    '-movflags', '+faststart',
    outMp4,
  ], { stdio: 'ignore' });

  // Build 2x2 verification grid from cruise (1.5s), left turn lag (4.0s), Surge +6 FOV (8.8s), right turn (12.0s)
  const outGrid = path.join(ARTIFACT_DIR, 'camera_15s_grid.png');
  execFileSync('ffmpeg', [
    '-y',
    '-i', outMp4,
    '-vf', "select='eq(n,45)+eq(n,120)+eq(n,265)+eq(n,360)',scale=640:360,tile=2x2",
    '-frames:v', '1',
    '-update', '1',
    outGrid,
  ], { stdio: 'ignore' });

  console.log('VIDEO_READY:', outMp4, fs.statSync(outMp4).size, 'bytes');
  console.log('GRID_READY:', outGrid);

  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(framesDir, { recursive: true, force: true }); } catch {}
}

run().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
