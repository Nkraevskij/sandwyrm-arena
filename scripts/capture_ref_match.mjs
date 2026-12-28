import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9249;
const URL = 'http://127.0.0.1:4173/?v=refmatch1';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-refmatch-'));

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
        this.errors.push(msg.params?.exceptionDetails?.text || 'RuntimeException');
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.errors.push(msg.params.args?.map((a) => a.value || a.description).join(' '));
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

async function shot(cdp, filename) {
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, filename), Buffer.from(res.data, 'base64'));
  console.log('Saved', filename);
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

  // Let live FPS settle briefly
  await new Promise((r) => setTimeout(r, 1500));
  await cdp.send('Runtime.evaluate', {
    expression: `
      window.__SANDWYRM_DEBUG__.startGame('Nomad');
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.setPlayerLength(180);
      d.setSteerOverride(0.28);
      for (let i = 0; i < 55; i++) d.stepAndRender(1/30);
      d.setSteerOverride(-0.32);
      for (let i = 0; i < 38; i++) d.stepAndRender(1/30);
    `,
  });
  const s1 = await cdp.send('Runtime.evaluate', { expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getStats())`, returnByValue: true });
  console.log('HIGHVIEW_STATS:', s1.result.value);
  await shot(cdp, 'match_highview.png');

  // 2. Surge across barghan crests to catch a real heroic Dune-Crest Jump!
  const jumpRes = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.setPlayerLength(200);
      d.setSteerOverride(0.0);
      d.setSurgeOverride(true);
      let jumped = false;
      let peakRel = 0;
      let jumpStep = -1;
      for (let i = 0; i < 240; i++) {
        d.stepAndRender(1/30);
        const air = d.getWormAirState();
        if (air.isAirborne && air.heightRel > 5.0 && air.vy < 14) {
          jumped = true;
          peakRel = air.heightRel;
          jumpStep = i;
          break;
        }
        if (d.getGameState().mode === 'dead') {
          d.startGame('Nomad');
          d.setPlayerLength(200);
          d.setSurgeOverride(true);
        }
      }
      d.setSurgeOverride(false);
      return JSON.stringify({ jumped, peakRel, jumpStep, air: d.getWormAirState(), stats: d.getStats() });
    })()`,
    returnByValue: true,
  });
  console.log('JUMP_RESULT:', jumpRes.result.value);
  await shot(cdp, 'match_jump.png');

  // 3. Underground Dive in High View + Cinematic View (proves clean 3D rippled sand wave, ZERO smoke blobs!)
  const diveRes = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(190);
      d.setSteerOverride(0.10);
      for (let i = 0; i < 20; i++) d.stepAndRender(1/30);
      d.setDiveOverride(true);
      for (let i = 0; i < 42; i++) d.stepAndRender(1/30);
      return JSON.stringify({ air: d.getWormAirState(), state: d.getGameState(), stats: d.getStats() });
    })()`,
    returnByValue: true,
  });
  console.log('DIVE_RESULT:', diveRes.result.value);
  await shot(cdp, 'match_dive.png');

  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.toggleCameraMode();
      for (let i = 0; i < 16; i++) d.stepAndRender(1/30);
    })()`,
  });
  await shot(cdp, 'match_dive_cinematic.png');

  // 4. Cinematic Rider View (C) + Drift Rooster-Tail!
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      d.setDiveOverride(false);
      d.startGame('Nomad');
      d.setPlayerLength(180);
      d.setSteerOverride(0.0);
      for (let i = 0; i < 20; i++) d.stepAndRender(1/30);
      d.setDriftOverride(true);
      d.setSteerOverride(0.95);
      for (let i = 0; i < 28; i++) d.stepAndRender(1/30);
      d.setDriftOverride(false);
    })()`,
  });
  await shot(cdp, 'match_cinematic_drift.png');

  // 5. Varied Multi-Biome Desert Panorama with sandstone spire, bone ribs, pebbles & biomes (No HUD)
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      const hud = document.getElementById('hud');
      if (hud) hud.style.display = 'none';
      d.renderFromCamera([-105, 34, -85], [-210, 14, -225], 54);
    })()`,
  });
  await shot(cdp, 'match_scenic_env.png');

  console.log('ERRORS:', JSON.stringify(cdp.errors));
  cdp.close();
  chrome.kill();
  setTimeout(() => {
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    process.exit(0);
  }, 300);
}

run().catch((err) => {
  console.error(err);
  try { chrome.kill(); } catch {}
  process.exit(1);
});
