import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9283;
const URL = 'http://127.0.0.1:4173/?v=rider_anim_' + Date.now();
const VIDEO_MODE = process.argv.includes('--video');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-ranim-'));
const frameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-rframes-'));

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

  const initRes = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      // Hide all HUD overlays cleanly for unobstructed close-up rider video
      document.querySelectorAll('body > *').forEach((el) => {
        if (el.tagName !== 'CANVAS') el.style.display = 'none';
      });
      d.setPlayerLength(140);
      d.setSteerOverride(0.0);
      for (let i = 0; i < 20; i++) d.stepAndRender(1/30);
      return JSON.stringify({ stats: d.getStats(), rider: d.getRiderPose() });
    })()`,
  });
  console.log('INIT:', initRes.result.value);

  if (!VIDEO_MODE) {
    // 1) Close-up SIDE view
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const d = window.__SANDWYRM_DEBUG__;
        const r = d.getRiderPose();
        const p = r.pos, f = r.fwd, rt = r.right, u = r.up;
        const cam = [
          p[0] + rt[0]*5.6 + f[0]*0.3 + u[0]*1.45,
          p[1] + rt[1]*5.6 + f[1]*0.3 + u[1]*1.45,
          p[2] + rt[2]*5.6 + f[2]*0.3 + u[2]*1.45,
        ];
        const look = [
          p[0] + f[0]*0.35 + u[0]*1.15,
          p[1] + f[1]*0.35 + u[1]*1.15,
          p[2] + f[2]*0.35 + u[2]*1.15,
        ];
        d.renderFromCamera(cam, look, 44);
      })()`,
    });
    const shSide = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ARTIFACT_DIR, 'rider_anim_side.png'), Buffer.from(shSide.data, 'base64'));

    // 2) Close-up FRONT view (turning right to verify lean INTO the turn!)
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const d = window.__SANDWYRM_DEBUG__;
        d.setSteerOverride(0.85);
        for (let i = 0; i < 24; i++) d.stepAndRender(1/30);
        const r = d.getRiderPose();
        const p = r.pos, f = r.fwd, rt = r.right, u = r.up;
        const cam = [
          p[0] + f[0]*5.2 + rt[0]*0.7 + u[0]*1.65,
          p[1] + f[1]*5.2 + rt[1]*0.7 + u[1]*1.65,
          p[2] + f[2]*5.2 + rt[2]*0.7 + u[2]*1.65,
        ];
        const look = [
          p[0] + u[0]*1.25,
          p[1] + u[1]*1.25,
          p[2] + u[2]*1.25,
        ];
        d.renderFromCamera(cam, look, 42);
      })()`,
    });
    const shFront = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ARTIFACT_DIR, 'rider_anim_front.png'), Buffer.from(shFront.data, 'base64'));
  } else {
    // Capture 240 frames @ 24 fps = 10 seconds with LEVEL-HORIZON camera (exact gameplay view!):
    // 0..155 (6.5s): Close BEHIND level-horizon view -> straight -> Drift RIGHT (full flank-swing!) -> Drift LEFT -> Surge crouch!
    // 156..239 (3.5s): Close SIDE level-horizon view -> balanced bent-knee athletic stance, breathing, Surge crouch & taut ropes!
    const TOTAL = 240;
    for (let i = 0; i < TOTAL; i++) {
      const isSide = i >= 156;
      let steer = 0;
      let surge = false;
      let drift = false;
      if (!isSide) {
        if (i < 24) { steer = 0.0; }
        else if (i < 74) { steer = 0.95; drift = true; }
        else if (i < 90) { steer = 0.0; }
        else if (i < 136) { steer = -0.95; drift = true; }
        else { steer = 0.0; surge = true; }
      } else {
        const k = i - 156;
        if (k < 42) { steer = 0.0; }
        else { steer = 0.0; surge = true; }
      }
      await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const d = window.__SANDWYRM_DEBUG__;
          const ds = document.getElementById('death-screen');
          if (ds && !ds.classList.contains('hidden')) {
            d.startGame('Nomad');
            d.setPlayerLength(140);
            document.querySelectorAll('body > *').forEach((el) => {
              if (el.tagName !== 'CANVAS') el.style.display = 'none';
            });
          }
          d.setSteerOverride(${steer.toFixed(3)});
          d.setSurgeOverride(${surge});
          d.setDriftOverride(${drift});
          d.stepAndRender(1/24);
          const r = d.getRiderPose();
          const p = r.pos;
          // Level-horizon forward & right vectors so we clearly see the rider swing around the worm's curved cylinder!
          const fx = r.fwd[0], fz = r.fwd[2];
          const fLen = Math.hypot(fx, fz) || 1;
          const hf = [fx / fLen, 0, fz / fLen];
          const hr = [-hf[2], 0, hf[0]];
          const isSide = ${isSide};
          const cam = isSide
            ? [p[0] + hr[0]*5.6 + hf[0]*0.3, p[1] + 1.45, p[2] + hr[2]*5.6 + hf[2]*0.3]
            : [p[0] - hf[0]*6.8, p[1] + 3.25, p[2] - hf[2]*6.8];
          const look = isSide
            ? [p[0] + hf[0]*0.35, p[1] + 1.15, p[2] + hf[2]*0.35]
            : [p[0] + hf[0]*2.4, p[1] + 1.15, p[2] + hf[2]*2.4];
          d.renderFromCamera(cam, look, 46);
        })()`,
      });
      const sh = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
      const buf = Buffer.from(sh.data, 'base64');
      fs.writeFileSync(path.join(frameDir, `f_${String(i).padStart(4, '0')}.jpg`), buf);
      if (i === 14) fs.writeFileSync(path.join(ARTIFACT_DIR, 'rider_carve_straight.jpg'), buf);
      if (i === 56) fs.writeFileSync(path.join(ARTIFACT_DIR, 'rider_carve_drift.jpg'), buf);
      if (i === 178) fs.writeFileSync(path.join(ARTIFACT_DIR, 'rider_carve_side.jpg'), buf);
    }
    const outMp4 = path.join(ARTIFACT_DIR, 'rider_carve_demo.mp4');
    execFileSync('ffmpeg', [
      '-y', '-framerate', '24',
      '-i', path.join(frameDir, 'f_%04d.jpg'),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20',
      outMp4,
    ], { stdio: 'inherit' });
    console.log('VIDEO_OK:', outMp4);
  }

  console.log('ERRORS:', JSON.stringify(cdp.errors));
  cdp.close();
}

run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
}).finally(() => {
  try { chrome.kill(); } catch {}
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(frameDir, { recursive: true, force: true }); } catch {}
});
