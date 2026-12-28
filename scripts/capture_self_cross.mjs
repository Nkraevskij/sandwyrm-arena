import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9257;
const URL = 'http://127.0.0.1:4173/?v=selfcross_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-sc-'));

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

  // Test gradual girth + coil tightly over own body!
  const info = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      // Go straight briefly, then turn hard right to cross directly over our own body!
      d.setPlayerLength(240);
      d.setSteerOverride(0.0);
      for (let i = 0; i < 45; i++) d.stepAndRender(1/30);
      d.setSteerOverride(1.0);
      d.setDriftOverride(true);
      let maxRelH = -99;
      let peakFrame = -1;
      for (let i = 0; i < 110; i++) {
        if (i === 52) { d.setDriftOverride(false); d.setSteerOverride(0.15); }
        d.stepAndRender(1/30);
        const air = d.getWormAirState();
        if (air && air.heightRel > maxRelH) {
          maxRelH = air.heightRel;
          peakFrame = i;
        }
        // Stop right when worm is arching high right over its own back!
        if (i > 40 && air && air.heightRel > 3.8) {
          // Step 6 more frames so head + neck are clearly arched right over the crossed body!
          for (let j = 0; j < 6; j++) d.stepAndRender(1/30);
          const a2 = d.getWormAirState();
          return JSON.stringify({ caughtAt: i, heightRel: a2.heightRel, maxRelH, stats: d.getStats() });
        }
      }
      return JSON.stringify({ caughtAt: -1, maxRelH, peakFrame, stats: d.getStats() });
    })()`,
  });
  console.log('CROSS_INFO:', info.result.value);

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'self_cross_arch.png'), Buffer.from(shot.data, 'base64'));
  console.log('Saved self_cross_arch.png');
  console.log('ERRORS:', cdp.errors.length, cdp.errors);

  cdp.close();
  chrome.kill();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

run().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
