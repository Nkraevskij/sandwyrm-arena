import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9274;
const URL = 'http://127.0.0.1:4173/?v=rideranim_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-ra-'));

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

  // 1) Close View + Hard Drift LEFT (rider swings down left flank, right tether razor-taut!)
  const res1 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(210);
      d.toggleCameraMode();
      d.setSteerOverride(0);
      for (let i = 0; i < 24; i++) d.stepAndRender(1/30);
      d.setDriftOverride(true);
      d.setSteerOverride(-0.92);
      for (let i = 0; i < 36; i++) d.stepAndRender(1/30);
      return JSON.stringify(d.getStats());
    })()`,
  });
  console.log('DRIFT_LEFT:', res1.result.value);
  const sh1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'rider_anim_drift_left.png'), Buffer.from(sh1.data, 'base64'));

  // 2) Close View + Hard Drift RIGHT (rider swings across to right flank, left tether razor-taut!)
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(210);
      d.setDriftOverride(true);
      d.setSteerOverride(0.92);
      for (let i = 0; i < 42; i++) d.stepAndRender(1/30);
    })()`,
  });
  const sh2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'rider_anim_drift_right.png'), Buffer.from(sh2.data, 'base64'));

  // 3) Close View + Full Surge Crouch (low athletic brace, taut V-reins, whipping cloak!)
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(210);
      d.setDriftOverride(false);
      d.setSurgeOverride(true);
      d.setSteerOverride(0.08);
      for (let i = 0; i < 38; i++) d.stepAndRender(1/30);
    })()`,
  });
  const sh3 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'rider_anim_surge_crouch.png'), Buffer.from(sh3.data, 'base64'));

  console.log('ERRORS:', cdp.errors.length, cdp.errors);

  cdp.close();
  chrome.kill();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

run().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
