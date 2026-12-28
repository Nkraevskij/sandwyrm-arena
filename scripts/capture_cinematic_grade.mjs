import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9271;
const URL = 'http://127.0.0.1:4173/?v=cinegrade_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-cg-'));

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

  // Shot 1: High View cruising over sweeping desert dunes (compare directly to user Image 4!)
  const bench = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const c = document.getElementById('game-canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(210);
      d.setSteerOverride(0.10);
      for (let i = 0; i < 60; i++) d.stepAndRender(1/30);
      gl.finish();
      const t0 = performance.now();
      for (let i = 0; i < 40; i++) d.stepAndRender(1/60);
      gl.finish();
      const ms = performance.now() - t0;
      return JSON.stringify({ avgFrameMs: +(ms/40).toFixed(2), gpuFps: Math.round(40000/ms), stats: d.getStats() });
    })()`,
  });
  console.log('HIGH_VIEW_BENCH:', bench.result.value);
  const sh1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'cine_high_view.png'), Buffer.from(sh1.data, 'base64'));

  // Shot 2: Close View looking across horizon, pale atmospheric silhouettes, rider & sleek golden crystals (compare to user Image 1 & 3!)
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.toggleCameraMode();
      d.setSteerOverride(-0.12);
      for (let i = 0; i < 48; i++) d.stepAndRender(1/30);
    })()`,
  });
  const sh2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'cine_close_view.png'), Buffer.from(sh2.data, 'base64'));

  // Shot 3: Approaching the Storm Wall at r = 520m (verify apocalyptic wall still reads powerfully under film LUT!)
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(220);
      d.setSteerOverride(0.0);
      d.teleportPlayer(0, -475, 0.0);
      for (let i = 0; i < 42; i++) d.stepAndRender(1/30);
    })()`,
  });
  const sh3 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'cine_storm_wall.png'), Buffer.from(sh3.data, 'base64'));

  console.log('ERRORS:', cdp.errors.length, cdp.errors);

  cdp.close();
  chrome.kill();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

run().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
