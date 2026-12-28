import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR = 'C:/Users/svkni/.gemini/antigravity/brain/4a0475d1-c078-4a21-9a16-e55c01e84496';
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9263;
const URL = 'http://127.0.0.1:4173/?v=audio_' + Date.now();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandwyrm-aud-'));

const chrome = spawn(CHROME_PATH, [
  '--headless=new',
  '--autoplay-policy=no-user-gesture-required',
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
  // 1) Verify music.mp3 HTTP status & Content-Type
  const mp3Res = await fetch('http://127.0.0.1:4173/assets/music.mp3', { method: 'HEAD' });
  console.log('MP3_HTTP:', mp3Res.status, mp3Res.headers.get('content-type'), mp3Res.headers.get('content-length'));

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

  // Click Play via real button to unlock WebAudio & start music!
  await cdp.send('Runtime.evaluate', { expression: `document.getElementById('play-btn').click();` });
  await new Promise((r) => setTimeout(r, 700));
  const surfaceAudio = await cdp.send('Runtime.evaluate', { expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getAudioState())`, returnByValue: true });
  console.log('SURFACE_AUDIO:', surfaceAudio.result.value);

  // Dive underground -> check filter drops to muffled ~360-600 Hz!
  await cdp.send('Runtime.evaluate', { expression: `window.__SANDWYRM_DEBUG__.setDiveOverride(true);` });
  await new Promise((r) => setTimeout(r, 900));
  const diveAudio = await cdp.send('Runtime.evaluate', { expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getAudioState())`, returnByValue: true });
  console.log('DIVE_AUDIO:', diveAudio.result.value);

  // Resurface -> check filter opens back up!
  await cdp.send('Runtime.evaluate', { expression: `window.__SANDWYRM_DEBUG__.setDiveOverride(false);` });
  await new Promise((r) => setTimeout(r, 1200));
  const resurfAudio = await cdp.send('Runtime.evaluate', { expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getAudioState())`, returnByValue: true });
  console.log('RESURFACE_AUDIO:', resurfAudio.result.value);

  // Open Audio Settings menu & capture screenshot!
  await cdp.send('Runtime.evaluate', {
    expression: `
      document.getElementById('audio-menu-btn').click();
      const s = document.getElementById('music-vol-slider');
      s.value = '70';
      s.dispatchEvent(new Event('input', { bubbles: true }));
    `,
  });
  await new Promise((r) => setTimeout(r, 250));
  const menuShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'audio_menu_check.png'), Buffer.from(menuShot.data, 'base64'));
  console.log('Saved audio_menu_check.png');

  const afterSlider = await cdp.send('Runtime.evaluate', { expression: `JSON.stringify(window.__SANDWYRM_DEBUG__.getAudioState())`, returnByValue: true });
  console.log('AFTER_SLIDER_AUDIO:', afterSlider.result.value);
  console.log('ERRORS:', cdp.errors.length, cdp.errors);

  cdp.close();
  chrome.kill();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

run().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
