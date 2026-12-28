import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9285;
const URL = 'http://127.0.0.1:4173/?v=storm_entry_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-storm-'));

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

  // 1) Approach soft billowing storm from r ~ 530m
  const r1 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(160);
      d.teleportPlayer(0, -525, 0);
      d.setSteerOverride(0);
      for (let i = 0; i < 35; i++) d.stepAndRender(1/30);
      return JSON.stringify({ stats: d.getStats(), warn: document.getElementById('storm-warning')?.textContent });
    })()`,
  });
  console.log('APPROACH:', r1.result.value);
  const sh1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'storm_approach_soft.png'), Buffer.from(sh1.data, 'base64'));

  // 1b) Rider-shoulder horizon view looking directly at the 3D raymarched volumetric storm!
  await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC', key: 'c', bubbles: true }));
      const d = window.__SANDWYRM_DEBUG__;
      for (let i = 0; i < 18; i++) d.stepAndRender(1/30);
    })()`,
  });
  const sh1b = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'storm_horizon_rider.png'), Buffer.from(sh1b.data, 'base64'));
  await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC', key: 'c', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC', key: 'c', bubbles: true }));
    })()`,
  });

  // 2) Drive straight INTO the sandstorm for ~4s (blinding flying dust + countdown!)
  const r2 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      for (let i = 0; i < 120; i++) d.stepAndRender(1/30);
      return JSON.stringify({ warn: document.getElementById('storm-warning')?.textContent, stats: d.getStats() });
    })()`,
  });
  console.log('INSIDE_STORM:', r2.result.value);
  const sh2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'storm_inside_dust.png'), Buffer.from(sh2.data, 'base64'));

  // 3) Stay inside the storm past 7.5s -> verify storm death triggers cleanly!
  const r3 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      for (let i = 0; i < 210; i++) d.stepAndRender(1/30);
      const cause = document.getElementById('death-cause')?.textContent || '';
      const hidden = document.getElementById('death-screen')?.classList.contains('hidden');
      return JSON.stringify({ deathScreenShown: !hidden, cause });
    })()`,
  });
  console.log('STORM_DEATH:', r3.result.value);
  console.log('ERRORS:', JSON.stringify(cdp.errors));
  cdp.close();
}

run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
}).finally(() => {
  try { chrome.kill(); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
});
