import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/e5f489a2-cfe7-4ac5-9dde-088dd5c788b7';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9291;
const URL = 'http://127.0.0.1:4173/?v=p0_budget_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-p0-'));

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

async function connectCDP(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 1;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('EXCEPTION: ' + (msg.params.exceptionDetails?.text || '') + ' ' + (msg.params.exceptionDetails?.exception?.description || ''));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('CONSOLE_ERR: ' + msg.params.args.map((a) => a.value || a.description).join(' '));
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const reqId = id++;
      pending.set(reqId, { resolve, reject });
      ws.send(JSON.stringify({ id: reqId, method, params }));
    });
  return { send, errors, close: () => ws.close() };
}

async function run() {
  const targets = await waitForEndpoint();
  const page = targets.find((t) => t.type === 'page') || targets[0];
  const cdp = await connectCDP(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url: URL });

  for (let i = 0; i < 60; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      returnByValue: true,
      expression: 'Boolean(window.__SANDWYRM_DEBUG__)',
    });
    if (r.result?.value) break;
    await new Promise((r) => setTimeout(r, 200));
  }

  // 1) Gameplay with 260m giant player + 11 active bots
  const r1 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(260);
      d.setSteerOverride(0.28);
      let maxTris = 0, minTris = 1e9;
      for (let i = 0; i < 90; i++) {
        d.stepAndRender(1/30);
        const s = d.getStats();
        if (s.triangles > maxTris) maxTris = s.triangles;
        if (s.triangles < minTris) minTris = s.triangles;
      }
      const finalStats = d.getStats();
      return JSON.stringify({
        fps: finalStats.fps,
        triangles: finalStats.triangles,
        minTris,
        maxTris,
        calls: finalStats.calls,
        heroSegments: finalStats.heroSegments,
        visibleBotSegments: finalStats.visibleBotSegments,
      });
    })()`,
  });
  console.log('GAMEPLAY_BUDGET:', r1.result?.value || JSON.stringify(r1));
  const sh1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'p0_gameplay.png'), Buffer.from(sh1.data, 'base64'));

  // 2) Close rider-shoulder view to verify visual fidelity of decimated head, armor & rider
  const r2 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC', key: 'c', bubbles: true }));
      const d = window.__SANDWYRM_DEBUG__;
      d.setSteerOverride(-0.22);
      for (let i = 0; i < 24; i++) d.stepAndRender(1/30);
      const s = d.getStats();
      return JSON.stringify({ fps: s.fps, triangles: s.triangles, calls: s.calls, heroSegments: s.heroSegments, visibleBotSegments: s.visibleBotSegments });
    })()`,
  });
  console.log('CLOSEUP_BUDGET:', r2.result?.value || JSON.stringify(r2));
  const sh2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'p0_closeup.png'), Buffer.from(sh2.data, 'base64'));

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
