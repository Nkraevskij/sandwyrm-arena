import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9253;
const URL = 'http://127.0.0.1:4173/?v=headfix_1';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-headfix-'));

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
    this.logs = [];
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.consoleAPICalled') {
        this.logs.push((msg.params.args || []).map((a) => a.value ?? a.description).join(' '));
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

  for (let i = 0; i < 80; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `Boolean(window.__SANDWYRM_DEBUG__ && document.getElementById('loading-overlay')?.classList.contains('hidden'))`,
      returnByValue: true,
    });
    if (r.result?.value) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 1400));
  console.log('LOGS:', cdp.logs.join(' | '));

  await cdp.send('Runtime.evaluate', { expression: `window.requestAnimationFrame = () => 0;` });
  await new Promise((r) => setTimeout(r, 120));

  // Start game, step 20 frames straight so worm is straight & clean
  await cdp.send('Runtime.evaluate', {
    expression: `
      const d = window.__SANDWYRM_DEBUG__;
      document.getElementById('loading-overlay').style.display = 'none';
      d.startGame('Nomad');
      d.setSteerOverride(0);
      for (let i = 0; i < 24; i++) d.stepAndRender(1/30);
    `,
  });

  // 1) Gameplay Chase View (with HUD)
  const chasePng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'head_check_chase.png'), Buffer.from(chasePng.data, 'base64'));

  // Hide HUD for close-up inspection views
  await cdp.send('Runtime.evaluate', {
    expression: `
      document.getElementById('hud-layer').style.display = 'none';
      document.getElementById('bottom-left-bar').style.display = 'none';
    `,
  });

  // 2) Top-Down Close-Up aligned with worm heading so worm runs strictly vertically up the frame!
  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const d = window.__SANDWYRM_DEBUG__;
        const st = d.getGameState();
        const fx = Math.sin(st.heading), fz = -Math.cos(st.heading);
        d.renderFromCamera([st.x - fx * 3.5, 30, st.z - fz * 3.5], [st.x + fx * 0.5, 0, st.z + fz * 0.5], 40);
      })();
    `,
  });
  const topPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'head_check_top.png'), Buffer.from(topPng.data, 'base64'));

  // 3) Front 3/4 Jaw View
  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const d = window.__SANDWYRM_DEBUG__;
        const st = d.getGameState();
        const fx = Math.sin(st.heading), fz = -Math.cos(st.heading);
        const rx = Math.cos(st.heading), rz = Math.sin(st.heading);
        d.renderFromCamera([st.x + fx * 18 + rx * 4, 8, st.z + fz * 18 + rz * 4], [st.x, 3, st.z], 42);
      })();
    `,
  });
  const frontPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'head_check_front.png'), Buffer.from(frontPng.data, 'base64'));

  // 4) Side Profile View
  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const d = window.__SANDWYRM_DEBUG__;
        const st = d.getGameState();
        const fx = Math.sin(st.heading), fz = -Math.cos(st.heading);
        const rx = Math.cos(st.heading), rz = Math.sin(st.heading);
        const lx = st.x - fx * 6, lz = st.z - fz * 6;
        d.renderFromCamera([lx + rx * 22, 8, lz + rz * 22], [lx, 3, lz], 40);
      })();
    `,
  });
  const sidePng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'head_check_side.png'), Buffer.from(sidePng.data, 'base64'));

  console.log('Saved all 4 head check PNGs!');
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
