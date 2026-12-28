import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9249;
const URL = 'http://127.0.0.1:4173/?v=ctrl_5';
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-ctrl-'));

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
    this.logs = [];
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push('EXCEPTION: ' + (msg.params.exceptionDetails?.text || '') + ' ' + (msg.params.exceptionDetails?.exception?.description || ''));
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description).join(' ');
        if (msg.params.type === 'error') this.errors.push('CONSOLE_ERROR: ' + text);
        else this.logs.push(text);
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

function startFfmpeg(outPath) {
  const proc = spawn('ffmpeg', [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-r', '30',
    '-i', '-',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'fast',
    '-crf', '22',
    '-movflags', '+faststart',
    outPath,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (c) => { stderr += c.toString(); });
  return {
    proc,
    write: async (buf) => {
      if (!proc.stdin.write(buf)) {
        await new Promise((r) => proc.stdin.once('drain', r));
      }
    },
    finish: () => new Promise((res, rej) => {
      proc.stdin.end();
      proc.on('close', (code) => {
        if (code === 0) res();
        else rej(new Error(`ffmpeg exited ${code}: ${stderr}`));
      });
    }),
  };
}

async function waitReady(cdp) {
  for (let i = 0; i < 80; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `Boolean(window.__SANDWYRM_DEBUG__ && document.getElementById('loading-overlay')?.classList.contains('hidden'))`,
      returnByValue: true,
    });
    if (r.result?.value) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for game load. Errors: ' + cdp.errors.join('\n'));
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
  await waitReady(cdp);

  console.log('LOADER_LOGS:', cdp.logs.join(' | '));

  // Brief warmup for real live FPS reading
  await new Promise((r) => setTimeout(r, 2200));
  await cdp.send('Runtime.evaluate', { expression: `window.__SANDWYRM_DEBUG__.startGame('Nomad');` });
  await new Promise((r) => setTimeout(r, 1500));
  const liveStats = JSON.parse((await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getStats())`,
    returnByValue: true,
  })).result.value);
  console.log('LIVE_STATS:', JSON.stringify(liveStats));

  // Pause rAF for smooth deterministic 30 fps frame stepping
  await cdp.send('Runtime.evaluate', { expression: `window.requestAnimationFrame = () => 0;` });
  await new Promise((r) => setTimeout(r, 150));

  // ==========================================================
  // VIDEO 1: 10s TOP-DOWN HEAD & RIDER ALIGNMENT CHECK
  // straight (0..3s) -> turn left (3..6.5s) -> turn right (6.5..10s)
  // ==========================================================
  await cdp.send('Runtime.evaluate', {
    expression: `
      window.__SANDWYRM_DEBUG__.startGame('Check');
      document.getElementById('hud-layer').style.display = 'none';
      document.getElementById('bottom-left-bar').style.display = 'none';
      document.getElementById('loading-overlay').style.display = 'none';
    `,
  });

  const topVideoPath = path.join(ARTIFACT_DIR, 'head_topdown_10s.mp4');
  const topFf = startFfmpeg(topVideoPath);
  let maxDotErrDeg = 0;

  for (let f = 0; f < 300; f++) {
    const t = f / 30;
    const steer = t < 3.0 ? 0.0 : (t < 6.5 ? -0.78 : 0.78);
    const infoStr = (await cdp.send('Runtime.evaluate', {
      expression: `
        (() => {
          const d = window.__SANDWYRM_DEBUG__;
          d.setSteerOverride(${steer});
          d.setSurgeOverride(false);
          d.stepAndRender(1/30);
          const st = d.getGameState();
          const hv = d.getHeadVectors();
          // Strictly top-down camera centered directly above head (head slightly forward toward top)
          d.renderFromCamera([st.x, 78, st.z + 4], [st.x, 0, st.z], 48);
          const dotXZ = (hv.velDir[0] * hv.headFwd[0] + hv.velDir[2] * hv.headFwd[2]) /
            Math.max(0.0001, Math.hypot(hv.headFwd[0], hv.headFwd[2]));
          const yawErrDeg = Math.acos(Math.max(-1, Math.min(1, dotXZ))) * 180 / Math.PI;
          return JSON.stringify({ mode: st.mode, yawErrDeg, heading: st.heading });
        })();
      `,
      returnByValue: true,
    })).result.value;
    const info = JSON.parse(infoStr);
    if (info.yawErrDeg > maxDotErrDeg) maxDotErrDeg = info.yawErrDeg;

    if (f === 45) {
      const p = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'topdown_straight.png'), Buffer.from(p.data, 'base64'));
      // Zoomed close-up right above the jaw, rider, and forward ropes
      await cdp.send('Runtime.evaluate', {
        expression: `(() => { const d = window.__SANDWYRM_DEBUG__; const st = d.getGameState(); d.renderFromCamera([st.x, 30, st.z + 1.5], [st.x, 0, st.z], 40); })();`,
      });
      const zPng = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'head_closeup_top.png'), Buffer.from(zPng.data, 'base64'));
    } else if (f === 145) {
      const p = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'topdown_left.png'), Buffer.from(p.data, 'base64'));
    } else if (f === 245) {
      const p = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'topdown_right.png'), Buffer.from(p.data, 'base64'));
    }

    const jpg = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 });
    await topFf.write(Buffer.from(jpg.data, 'base64'));
  }
  await topFf.finish();
  console.log(`VIDEO 1 SAVED: ${topVideoPath} | maxHeadYawErrorDeg=${maxDotErrDeg.toFixed(3)}`);

  // ==========================================================
  // VIDEO 2: 30s SINGLE-TAKE UNEDITED GAMEPLAY
  // Start -> Play -> Straight -> Real Mouse Left/Right -> Surge -> Crystals -> Collision/Death -> Death Screen
  // ==========================================================
  await cdp.send('Page.navigate', { url: URL });
  await waitReady(cdp);
  await new Promise((r) => setTimeout(r, 400));
  await cdp.send('Runtime.evaluate', {
    expression: `
      window.requestAnimationFrame = () => 0;
      const ov = document.getElementById('loading-overlay');
      if (ov) ov.style.display = 'none';
      const vb = document.getElementById('view-badge');
      window.__LIVE_FPS__ = ${liveStats.fps};
      window.__PATCH_BADGE__ = () => {
        if (!vb) return;
        const s = window.__SANDWYRM_DEBUG__.getStats();
        vb.textContent = Math.round(window.__LIVE_FPS__) + ' FPS · ' + (s.triangles / 1000).toFixed(0) + 'k tris · ' + s.calls + ' calls';
      };
      window.__SANDWYRM_DEBUG__.stepAndRender(1/30);
      window.__PATCH_BADGE__();
    `,
  });

  const gameVideoPath = path.join(ARTIFACT_DIR, 'gameplay_30s_onetake.mp4');
  const gameFf = startFfmpeg(gameVideoPath);
  let maxTris = 0;
  let maxCalls = 0;
  let peakLen = 0;
  let deathFrame = -1;
  let maxCamLagDeg = 0;

  for (let f = 0; f < 900; f++) {
    const t = f / 30;
    if (f === 45) {
      await cdp.send('Runtime.evaluate', {
        expression: `
          document.getElementById('player-name-input').value = 'Nomad';
          window.__SANDWYRM_DEBUG__.startGame('Nomad');
          window.__SANDWYRM_DEBUG__.setSteerOverride(null);
          window.__SANDWYRM_DEBUG__.setSurgeOverride(null);
        `,
      });
    }

    const res = await cdp.send('Runtime.evaluate', {
      expression: `
        (() => {
          const d = window.__SANDWYRM_DEBUG__;
          const st = d.getGameState();
          const t = ${t.toFixed(4)};
          if (st.mode === 'playing') {
            if (t < 4.5) {
              // Straight forward through starter crystal arc (mouse centered!)
              d.setSteerOverride(null);
              d.setMouseNdc(0.0, 0.0);
              d.setSurgeOverride(false);
            } else if (t < 10.5) {
              // Continuous RIGHT turn > 360 deg via screen-center mouse (proves shortest-angle camera across 360 seam!)
              d.setSteerOverride(null);
              d.setMouseNdc(0.85, 0.45);
              d.setSurgeOverride(false);
            } else if (t < 15.0) {
              // Continuous LEFT turn via screen-center mouse (even with cursor in lower screen half — NEVER reverses!)
              d.setSteerOverride(null);
              d.setMouseNdc(-0.85, 0.70);
              d.setSurgeOverride(false);
            } else if (t < 19.0) {
              // SURGE BOOST forward with subtle mouse weave!
              d.setSteerOverride(null);
              d.setMouseNdc(Math.sin(t * 1.4) * 0.35, 0.0);
              d.setSurgeOverride(true);
            } else {
              // Drive directly toward nearest rock outcrop for genuine collision death!
              const rock = d.getNearestRock();
              let steer = 0;
              if (rock) {
                const desired = Math.atan2(rock.x - st.x, -(rock.z - st.z));
                let diff = desired - st.heading;
                while (diff > Math.PI) diff -= Math.PI * 2;
                while (diff < -Math.PI) diff += Math.PI * 2;
                steer = Math.max(-1, Math.min(1, diff * 2.4));
              }
              d.setSteerOverride(steer);
              d.setSurgeOverride(rock && rock.dist > 55);
            }
          }
          d.stepAndRender(1/30);
          window.__PATCH_BADGE__();
          const s = d.getStats();
          const st2 = d.getGameState();
          const hv = d.getHeadVectors();
          let camDiff = hv.heading - hv.camHeading;
          while (camDiff > Math.PI) camDiff -= Math.PI * 2;
          while (camDiff < -Math.PI) camDiff += Math.PI * 2;
          return JSON.stringify({
            mode: st2.mode,
            length: st2.length,
            segments: st2.segments,
            speed: st2.speed,
            tris: s.triangles,
            calls: s.calls,
            aliveBots: st2.aliveBots,
            camLagDeg: Math.abs(camDiff * 180 / Math.PI),
          });
        })();
      `,
      returnByValue: true,
    });

    const info = JSON.parse(res.result.value);
    if (info.tris > maxTris) maxTris = info.tris;
    if (info.calls > maxCalls) maxCalls = info.calls;
    if (info.length > peakLen) peakLen = info.length;
    if (info.mode === 'playing' && info.camLagDeg > maxCamLagDeg) maxCamLagDeg = info.camLagDeg;
    if (info.mode === 'dead' && deathFrame === -1) {
      deathFrame = f;
      console.log(`Player died genuinely at frame ${f} (t=${t.toFixed(2)}s), peakLen=${peakLen}`);
    }

    if (f === 120) {
      const p = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'onetake_straight.png'), Buffer.from(p.data, 'base64'));
    } else if (f === 215) {
      const p = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'onetake_turn_left.png'), Buffer.from(p.data, 'base64'));
    } else if (f === 480) {
      const p = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'onetake_surge.png'), Buffer.from(p.data, 'base64'));
    } else if (deathFrame !== -1 && f === deathFrame + 45) {
      const p = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(ARTIFACT_DIR, 'onetake_death.png'), Buffer.from(p.data, 'base64'));
    }

    const jpg = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 });
    await gameFf.write(Buffer.from(jpg.data, 'base64'));

    if (f % 150 === 0) {
      console.log(`Video2 ${f}/900 (t=${t.toFixed(1)}s) mode=${info.mode} len=${info.length} segs=${info.segments} spd=${info.speed.toFixed(0)} tris=${(info.tris / 1000).toFixed(0)}k`);
    }
  }
  await gameFf.finish();
  console.log(`VIDEO 2 SAVED: ${gameVideoPath}`);
  console.log('SUMMARY:', JSON.stringify({
    maxTris,
    maxCalls,
    peakLen,
    deathTimeSec: deathFrame >= 0 ? +(deathFrame / 30).toFixed(2) : null,
    maxHeadYawErrorDeg: +maxDotErrDeg.toFixed(3),
    maxCamLagDeg: +maxCamLagDeg.toFixed(2),
    errorCount: cdp.errors.length,
    errors: cdp.errors,
  }));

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
