import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9281;
const URL = 'http://127.0.0.1:4173/?v=bots_alive_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-bots-'));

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

  // Step 150 frames so bots carve trails, spray sand, and some dive
  const res1 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(180);
      d.setSteerOverride(0.08);
      for (let i = 0; i < 150; i++) d.stepAndRender(1/30);
      const nb = d.getNearestBot();
      return JSON.stringify({ stats: d.getStats(), nearestBot: nb });
    })()`,
  });
  console.log('GAMEPLAY_STATS:', res1.result.value);
  const sh1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'bots_alive_gameplay.png'), Buffer.from(sh1.data, 'base64'));

  // 2) Close-up elevated 3/4 view of the nearest bot (to inspect grounding, trench trail, and sand spray)
  const res2 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      const nb = d.getNearestBot();
      if (!nb) return 'NO_BOT';
      // Step a few more frames while looking at the nearest bot so carve map + particles are right around it
      d.renderFromCamera([nb.x + 34, 24, nb.z + 34], [nb.x, 4, nb.z], 48);
      return JSON.stringify(nb);
    })()`,
  });
  console.log('BOT_CLOSEUP:', res2.result.value);
  const sh2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'bots_alive_closeup.png'), Buffer.from(sh2.data, 'base64'));

  // 3) Wide elevated overview over the player + nearby bots to see multiple trails & diving activity
  await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      for (let i = 0; i < 45; i++) d.stepAndRender(1/30);
      const nb = d.getNearestBot();
      if (nb) {
        d.renderFromCamera([nb.x - 52, 42, nb.z + 48], [nb.x, 2, nb.z], 50);
      }
      return 'OK';
    })()`,
  });
  const sh3 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'bots_alive_overview.png'), Buffer.from(sh3.data, 'base64'));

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
