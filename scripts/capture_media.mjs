import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9237;
const URL = 'http://127.0.0.1:4173/?v=match_1';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-match-'));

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
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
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
  for (let i = 0; i < 60; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `Boolean(window.__SANDWYRM_DEBUG__ && document.getElementById('loading-overlay')?.classList.contains('hidden'))`,
      returnByValue: true,
    });
    if (r.result?.value) { ready = true; break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) throw new Error('Scene did not finish loading');

  await new Promise((r) => setTimeout(r, 3200));
  const statsRes = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getStats())`,
    returnByValue: true,
  });
  console.log('LIVE_STATS:', statsRes.result.value);

  await cdp.send('Runtime.evaluate', {
    expression: `
      window.requestAnimationFrame = () => 0;
      const ov = document.getElementById('loading-overlay');
      if (ov) ov.style.display = 'none';
      const d = window.__SANDWYRM_DEBUG__;
      for (let i = 0; i < 42; i++) d.stepAndRender(1/30, Math.sin((i/30)*0.85)*0.40);
      const vb = document.getElementById('view-badge');
      const s = d.getStats();
      if (vb) vb.textContent = 'Stage 1 · 1:1 Uniform Scale · ' + Math.round(s.fps) + ' FPS · ' + (s.triangles / 1000).toFixed(0) + 'k tris · ' + s.calls + ' calls';
    `,
  });

  // 1. Gameplay Chase View
  const chasePng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'stage1_match_chase.png'), Buffer.from(chasePng.data, 'base64'));
  console.log('Saved stage1_match_chase.png');

  // 2. Pure unobstructed Side Profile matching diag_worm_side.png scale!
  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const d = window.__SANDWYRM_DEBUG__;
        for (let i = 0; i < 16; i++) d.stepAndRender(1/30, 0);
        const w2 = d.getWormState();
        const fx = Math.sin(w2.heading), fz = -Math.cos(w2.heading);
        const rx = Math.cos(w2.heading), rz = Math.sin(w2.heading);
        // Pick whichever side (+right or -right) has lower terrain so zero dune blocks the side view!
        const lx = w2.x - fx * 14.0, lz = w2.z - fz * 14.0;
        const cPosR = [lx + rx * 42, 0, lz + rz * 42];
        const cPosL = [lx - rx * 42, 0, lz - rz * 42];
        const hR = d.getTerrainHeight(cPosR[0], cPosR[2]);
        const hL = d.getTerrainHeight(cPosL[0], cPosL[2]);
        const chosen = hL < hR ? cPosL : cPosR;
        const cy = Math.max(w2.y + 1.8, d.getTerrainHeight(chosen[0], chosen[2]) + 3.6);
        d.renderFromCamera([chosen[0], cy, chosen[2]], [lx, w2.y + 0.6, lz], 36);
      })();
    `,
  });
  const sidePath = path.join(ARTIFACT_DIR, 'stage1_match_side.png');
  const sidePng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(sidePath, Buffer.from(sidePng.data, 'base64'));
  console.log('Saved stage1_match_side.png');

  // 3. Top-down view checking dense overlapping rings with ZERO dark gaps
  await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const d = window.__SANDWYRM_DEBUG__;
        const w = d.getWormState();
        const fx = Math.sin(w.heading), fz = -Math.cos(w.heading);
        const lx = w.x - fx * 12;
        const lz = w.z - fz * 12;
        d.renderFromCamera([lx + 0.4, w.y + 34, lz + 0.4], [lx, w.y, lz], 44);
      })();
    `,
  });
  const topPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'stage1_match_top.png'), Buffer.from(topPng.data, 'base64'));
  console.log('Saved stage1_match_top.png');

  cdp.close();
  chrome.kill();

  // Build stacked same-width comparison image: raw diag_worm_side.png (top) vs in-scene stage1_match_side.png (bottom)
  const rawSidePath = path.join(ARTIFACT_DIR, 'diag_worm_side.png');
  if (fs.existsSync(rawSidePath)) {
    const topBuf = await sharp(rawSidePath).resize(1280, 560, { fit: 'cover', position: 'center' }).toBuffer();
    const botBuf = await sharp(sidePath).resize(1280, 560, { fit: 'cover', position: 'center' }).toBuffer();
    const labelSvg = (txt) => Buffer.from(
      `<svg width="420" height="36"><rect width="420" height="36" rx="4" fill="rgba(20,16,12,0.75)"/><text x="14" y="23" font-family="sans-serif" font-size="16" font-weight="bold" fill="#fff">${txt}</text></svg>`
    );
    await sharp({
      create: { width: 1280, height: 1126, channels: 4, background: { r: 24, g: 20, b: 16, alpha: 1 } },
    })
      .composite([
        { input: topBuf, top: 0, left: 0 },
        { input: labelSvg('RAW worm.glb (50K, side profile)'), top: 12, left: 12 },
        { input: botBuf, top: 566, left: 0 },
        { input: labelSvg('IN SCENE (uniform 1:1 scale, clean flat seam)'), top: 578, left: 12 },
      ])
      .png()
      .toFile(path.join(ARTIFACT_DIR, 'stage1_side_comparison.png'));
    console.log('Saved stage1_side_comparison.png');
  }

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
