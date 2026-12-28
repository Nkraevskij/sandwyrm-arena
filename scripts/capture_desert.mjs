import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9245;
const URL = 'http://127.0.0.1:4173/?v=visual_3';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-desert-'));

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
        this.errors.push('EXCEPTION: ' + (msg.params.exceptionDetails?.text || '') + ' ' + (msg.params.exceptionDetails?.exception?.description || ''));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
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

async function run() {
  const targets = await waitForEndpoint();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.open();

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url: URL });

  let ready = false;
  for (let i = 0; i < 80; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `Boolean(window.__SANDWYRM_DEBUG__ && document.getElementById('loading-overlay')?.classList.contains('hidden'))`,
      returnByValue: true,
    });
    if (r.result?.value) { ready = true; break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) throw new Error('Game did not finish loading. Errors: ' + cdp.errors.join('\n'));

  // Warm up live rAF for 2.5s on start screen then start gameplay & warm up 2s to get real live FPS
  await new Promise((r) => setTimeout(r, 2500));
  await cdp.send('Runtime.evaluate', { expression: `window.__SANDWYRM_DEBUG__.startGame('Nomad');` });
  await new Promise((r) => setTimeout(r, 2200));

  const liveStatsRes = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify({ stats: window.__SANDWYRM_DEBUG__.getStats(), state: window.__SANDWYRM_DEBUG__.getGameState() })`,
    returnByValue: true,
  });
  console.log('LIVE_STATS:', liveStatsRes.result.value);
  const liveFps = JSON.parse(liveStatsRes.result.value).stats.fps;

  // Pause rAF cleanly, step a few frames for lush dust/wake & crystal framing
  await cdp.send('Runtime.evaluate', {
    expression: `window.requestAnimationFrame = () => 0;`,
  });
  await new Promise((r) => setTimeout(r, 140));

  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const d = window.__SANDWYRM_DEBUG__;
        const ov = document.getElementById('loading-overlay');
        if (ov) ov.style.display = 'none';
        if (!d.getGameState().alive) d.startGame('Nomad');
        d.setSteerOverride(-0.22);
        for (let i = 0; i < 28; i++) d.stepAndRender(1/30);
        const s = d.getStats();
        const vb = document.getElementById('view-badge');
        if (vb) vb.textContent = Math.round(${liveFps}) + ' FPS · ' + (s.triangles / 1000).toFixed(0) + 'k tris · ' + s.calls + ' calls';
        return JSON.stringify({ stats: s, state: d.getGameState() });
      })();
    `,
    returnByValue: true,
  }).then((r) => console.log('GAMEPLAY_SHOT_STATS:', r.result.value));

  // 1) Active Gameplay Shot (with HUD, hero worm, bots + dust/wake, faceted crystals, varied sand, rocks)
  const gamePng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'desert_gameplay.png'), Buffer.from(gamePng.data, 'base64'));
  console.log('Saved desert_gameplay.png');

  // 2) Colossal 300m Worm Growth + Real 3D GeoClipmap Canyon + Velocity-Stretched Sand Spray!
  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const d = window.__SANDWYRM_DEBUG__;
        if (!d.getGameState().alive) d.startGame('Nomad');
        const beforeBots = d.getBotsSummary();
        d.setPlayerLength(300);
        d.setSurgeOverride(false);
        d.setSteerOverride(-0.48);
        for (let i = 0; i < 48; i++) d.stepAndRender(1/30);
        d.setSteerOverride(0.45);
        for (let i = 0; i < 36; i++) d.stepAndRender(1/30);
        const s = d.getStats();
        const vb = document.getElementById('view-badge');
        if (vb) vb.textContent = Math.round(${liveFps}) + ' FPS · ' + (s.triangles / 1000).toFixed(0) + 'k tris · ' + s.calls + ' calls';
        return JSON.stringify({
          stats300m: s,
          state300m: d.getGameState(),
          botsBefore: beforeBots.slice(0, 5),
          botsAfter: d.getBotsSummary().slice(0, 5),
        });
      })();
    `,
    returnByValue: true,
  }).then((r) => console.log('GIANT_300M_STATS:', r.result.value));

  const giantPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'desert_giant_300m.png'), Buffer.from(giantPng.data, 'base64'));
  console.log('Saved desert_giant_300m.png');

  // 3) Clean Scenic View of sculpted rocks + talus scree + dunes + warm haze + pale-to-soft-blue sky (NO HUD!)
  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        document.getElementById('hud-layer').style.display = 'none';
        document.getElementById('start-screen').style.display = 'none';
        document.getElementById('death-screen').style.display = 'none';
        document.getElementById('bottom-left-bar').style.display = 'none';
        const d = window.__SANDWYRM_DEBUG__;
        // Side-lit dramatic vantage showing rock outcrops anchored cleanly in sand + warm haze ridges + blue-tinted desert sky
        d.renderFromCamera([108, 22, -148], [255, 22, -310], 50);
      })();
    `,
  });

  const scenicPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'desert_scenic_nohud.png'), Buffer.from(scenicPng.data, 'base64'));
  console.log('Saved desert_scenic_nohud.png');

  // 3) Bonus close-up of a crystal + sand grain + second rock outcrop (no HUD) to verify crisp faceted crystals & zero cake stripes!
  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const d = window.__SANDWYRM_DEBUG__;
        d.renderFromCamera([115, 22, -165], [255, 14, -310], 48);
      })();
    `,
  });
  const rocks2Png = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'desert_rocks_ridge_nohud.png'), Buffer.from(rocks2Png.data, 'base64'));
  console.log('Saved desert_rocks_ridge_nohud.png');

  console.log('ERRORS:', JSON.stringify(cdp.errors));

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
