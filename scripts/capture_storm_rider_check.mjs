import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9268;
const URL = 'http://127.0.0.1:4173/?v=stormrider_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-sr-'));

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

  // 1) Close View + Hard Drift turn: inspect animated hooded rider lean/surf/cloak/ropes + silky Drift sand cascade
  const benchRes = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const c = document.getElementById('game-canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(210);
      d.toggleCameraMode(); // switch to Close View so rider & close sand are large in frame
      d.setSteerOverride(0.0);
      d.setSurgeOverride(false);
      d.setDriftOverride(false);
      for (let i = 0; i < 45; i++) d.stepAndRender(1/30);
      // Enter hard Drift carving left
      d.setDriftOverride(true);
      d.setSteerOverride(-0.92);
      for (let i = 0; i < 28; i++) d.stepAndRender(1/30);
      gl.finish();
      const t0 = performance.now();
      for (let i = 0; i < 36; i++) d.stepAndRender(1/60);
      gl.finish();
      const ms = performance.now() - t0;
      return JSON.stringify({ avgFrameMs: +(ms/36).toFixed(2), gpuFps: Math.round(36000/ms), stats: d.getStats(), state: d.getGameState() });
    })()`,
  });
  console.log('RIDER_DRIFT_BENCH:', benchRes.result.value);
  const sh1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'check_rider_close_drift.png'), Buffer.from(sh1.data, 'base64'));

  // 2) Close View normal cruise + Dive transition sand cascade
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.setDriftOverride(false);
      d.setSteerOverride(0.15);
      for (let i = 0; i < 50; i++) d.stepAndRender(1/30);
    })()`,
  });
  const sh2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'check_sand_close_cruise.png'), Buffer.from(sh2.data, 'base64'));

  // 3) Position player alive at r = 465m facing straight outward (+X, heading = PI/2) and drive to ~505m to inspect the towering boiling Storm Wall swallowing the mountains!
  const wallState = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(240);
      d.setSteerOverride(0.0);
      d.setDriftOverride(false);
      d.setDiveOverride(false);
      d.setSurgeOverride(false);
      d.teleportPlayer(0, -475, 0.0);
      for (let i = 0; i < 42; i++) d.stepAndRender(1/30);
      const s = d.getGameState();
      return JSON.stringify({ alive: s.alive, r: Math.round(Math.hypot(s.x, s.z)), x: s.x, z: s.z, stats: d.getStats() });
    })()`,
  });
  console.log('STORM_WALL_STATE:', wallState.result.value);
  const sh3 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'check_storm_wall.png'), Buffer.from(sh3.data, 'base64'));

  // 4) Drive straight into the Sandstorm Wall (r = 578 -> ~622m) to verify blinding storm murk + howling horizontal sand gusts!
  const insideState = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(240);
      d.setSteerOverride(0.0);
      d.setSurgeOverride(false);
      d.teleportPlayer(0, -578, 0.0);
      for (let i = 0; i < 48; i++) d.stepAndRender(1/30);
      const s = d.getGameState();
      return JSON.stringify({ alive: s.alive, r: Math.round(Math.hypot(s.x, s.z)), x: s.x, z: s.z, stats: d.getStats() });
    })()`,
  });
  console.log('STORM_INSIDE_STATE:', insideState.result.value);
  const sh4 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'check_storm_inside.png'), Buffer.from(sh4.data, 'base64'));

  console.log('ERRORS:', cdp.errors.length, cdp.errors);

  cdp.close();
  chrome.kill();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

run().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
