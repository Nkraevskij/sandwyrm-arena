import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9289;
const URL = 'http://127.0.0.1:4173/?v=death_dissolve_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-death-'));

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

  // 1) Start game, curve player worm into a dramatic S-bend, then trigger player death and capture mid-dissolve!
  const r1 = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      window.requestAnimationFrame = () => 0;
      const d = window.__SANDWYRM_DEBUG__;
      d.startGame('Nomad');
      d.setPlayerLength(175);
      d.setSteerOverride(0.42);
      for (let i = 0; i < 45; i++) d.stepAndRender(1/30);
      d.setSteerOverride(-0.35);
      for (let i = 0; i < 30; i++) d.stepAndRender(1/30);
      // Trigger player death via sandstorm exhaustion / death hook
      d.teleportPlayer(0, -830, 0);
      d.stepAndRender(1/30);
      // Advance 0.45s into the head-to-tail molten golden dissolve wave!
      for (let i = 0; i < 14; i++) d.stepAndRender(1/30);
      return JSON.stringify(d.getStats());
    })()`,
  });
  console.log('PLAYER_DISSOLVE_MID:', r1.result.value);
  const sh1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'death_dissolve_player.png'), Buffer.from(sh1.data, 'base64'));

  // 2) Advance another 0.40s to see the rear half dissolving + glowing crystal ribbon behind!
  await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const d = window.__SANDWYRM_DEBUG__;
      for (let i = 0; i < 12; i++) d.stepAndRender(1/30);
    })()`,
  });
  const sh2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'death_dissolve_player_late.png'), Buffer.from(sh2.data, 'base64'));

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
