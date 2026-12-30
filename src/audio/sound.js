/**
 * Adaptive WebAudio Desert Soundscape + Background Soundtrack Engine:
 * - Streams ./assets/music.mp3 through a live WebAudio BiquadFilterNode (low-pass) + GainNode:
 *     * Normal surface riding: crisp full-spectrum soundtrack (18 kHz)
 *     * Underground Dive (S): smoothly muffles down to ~380 Hz deep sub-sand resonance,
 *       then sweeps smoothly back to full clarity upon resurfacing!
 *     * Death / Play Again screen: smoothly muffles down to ~440 Hz atmospheric menu vibe,
 *       reopening to full clarity on Play / Play Again!
 * - Independent Music & SFX volume sliders + mute toggles persisted to localStorage.
 * - Procedural desert wind, plowing sand friction, Surge sub-bass rumble, crystal chime, kill & death SFX.
 */
const AUDIO_STORAGE_KEY = 'sandwyrm_arena_audio_v1';

export function createSoundEngine() {
  let ctx = null;
  let sfxMasterGain = null;
  let windGain = null;
  let windHighGain = null;
  let windHighFilter = null;
  let sandGain = null;
  let sandFilter = null;
  let sandLowpass = null;
  let sandBedGain = null;
  let sandBedFilter = null;
  let sandHissGain = null;
  let sandHissFilter = null;
  let sandHissLp = null;
  let rumbleGain = null;
  let rumbleOsc = null;
  let rumbleSubOsc = null;
  let noiseBuf = null;
  let whiteSandBuf = null;

  // Background soundtrack WebAudio chain
  let musicEl = null;
  let musicSource = null;
  let musicFilter = null;
  let musicDuckGain = null;
  let musicVolGain = null;
  let musicStarted = false;

  // Persisted audio preferences
  let musicVolume = 0.55;
  let sfxVolume = 0.75;
  let musicMuted = false;
  let sfxMuted = false;

  try {
    const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (typeof saved.musicVolume === 'number') musicVolume = Math.max(0, Math.min(1, saved.musicVolume));
      if (typeof saved.sfxVolume === 'number') sfxVolume = Math.max(0, Math.min(1, saved.sfxVolume));
      if (typeof saved.musicMuted === 'boolean') musicMuted = saved.musicMuted;
      if (typeof saved.sfxMuted === 'boolean') sfxMuted = saved.sfxMuted;
    }
  } catch {}

  let unlocked = false;
  let comboCount = 0;
  let lastPickupMs = 0;
  const externalMuteReasons = new Set();

  function isExternallyMuted() {
    return externalMuteReasons.size > 0;
  }

  function setExternalMute(reason, muted) {
    const prev = externalMuteReasons.size > 0;
    if (muted) externalMuteReasons.add(reason);
    else externalMuteReasons.delete(reason);
    const next = externalMuteReasons.size > 0;
    if (prev === next) return;

    if (next) {
      if (ctx) {
        const now = ctx.currentTime;
        if (sfxMasterGain) {
          sfxMasterGain.gain.cancelScheduledValues(now);
          sfxMasterGain.gain.setValueAtTime(0, now);
        }
        if (musicVolGain) {
          musicVolGain.gain.cancelScheduledValues(now);
          musicVolGain.gain.setValueAtTime(0, now);
        }
        if (ctx.state === 'running') ctx.suspend().catch(() => {});
      }
      if (musicEl && !musicEl.paused) {
        try { musicEl.pause(); } catch {}
      }
    } else if (unlocked) {
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      applyVolumes(true);
      ensureMusicPlaying();
    }
  }

  // Mandatory CrazyGames QA auto-mute on tab switch / window blur (zero background audio leakage!)
  const onVisibilityChange = () => {
    setExternalMute('hidden', Boolean(document.hidden));
  };
  const onWindowBlur = () => {
    setExternalMute('blur', true);
  };
  const onWindowFocus = () => {
    setExternalMute('blur', false);
    if (!document.hidden) setExternalMute('hidden', false);
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
  }

  function savePrefs() {
    try {
      localStorage.setItem(
        AUDIO_STORAGE_KEY,
        JSON.stringify({ musicVolume, sfxVolume, musicMuted, sfxMuted })
      );
    } catch {}
  }

  function applyVolumes(immediate = false) {
    if (!ctx) return;
    const now = ctx.currentTime;
    const silenced = isExternallyMuted();
    const targetSfx = silenced || sfxMuted ? 0 : sfxVolume * 0.64;
    const targetMusic = silenced || musicMuted ? 0 : musicVolume * 0.78;
    if (sfxMasterGain) {
      if (immediate) sfxMasterGain.gain.setValueAtTime(targetSfx, now);
      else sfxMasterGain.gain.setTargetAtTime(targetSfx, now, 0.05);
    }
    if (musicVolGain) {
      if (immediate) musicVolGain.gain.setValueAtTime(targetMusic, now);
      else musicVolGain.gain.setTargetAtTime(targetMusic, now, 0.05);
    }
  }

  function createNoiseBuffer(audioCtx) {
    const len = audioCtx.sampleRate * 2;
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.045 * white) / 1.045;
      data[i] = last * 2.8;
    }
    return buf;
  }

  // Organic dry desert sand grain noise (micro-modulated white/pink grain packets -> crisp falling quartz hiss, zero harshness!)
  function createDrySandBuffer(audioCtx) {
    const len = Math.floor(audioCtx.sampleRate * 2.5);
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    let prev = 0;
    let env = 0.55;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      // Gentle random granular envelope so the hiss feels like tumbling individual sand grains, not flat TV static
      env += (Math.random() - 0.5) * 0.012;
      env = Math.max(0.28, Math.min(1.0, env));
      const grit = white - 0.35 * prev;
      prev = white;
      data[i] = grit * 0.65 * env;
    }
    return buf;
  }

  function ensureMusicPlaying() {
    if (!musicEl || isExternallyMuted()) return;
    if (musicEl.paused) {
      musicEl.play().then(() => {
        musicStarted = true;
      }).catch(() => {});
    }
  }

  function unlock() {
    if (unlocked) {
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
      ensureMusicPlaying();
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      ctx = new AudioCtx();

      // ---- SFX Master Bus ----
      sfxMasterGain = ctx.createGain();
      sfxMasterGain.gain.value = sfxMuted ? 0 : sfxVolume * 0.64;
      sfxMasterGain.connect(ctx.destination);

      // ---- Adaptive Background Music Bus ----
      musicEl = new Audio('./assets/music.mp3');
      musicEl.loop = true;
      musicEl.preload = 'auto';
      musicEl.crossOrigin = 'anonymous';

      musicSource = ctx.createMediaElementSource(musicEl);

      musicFilter = ctx.createBiquadFilter();
      musicFilter.type = 'lowpass';
      musicFilter.frequency.value = 18000;
      musicFilter.Q.value = 0.85;

      musicDuckGain = ctx.createGain();
      musicDuckGain.gain.value = 1.0;

      musicVolGain = ctx.createGain();
      musicVolGain.gain.value = musicMuted ? 0 : musicVolume * 0.78;

      musicSource.connect(musicFilter);
      musicFilter.connect(musicDuckGain);
      musicDuckGain.connect(musicVolGain);
      musicVolGain.connect(ctx.destination);

      noiseBuf = createNoiseBuffer(ctx);
      whiteSandBuf = createDrySandBuffer(ctx);

      // 1A) Low desert wind howl with slow organic LFO sweep
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = noiseBuf;
      windSrc.loop = true;

      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 320;
      windFilter.Q.value = 1.8;

      const windLfo = ctx.createOscillator();
      windLfo.frequency.value = 0.16;
      const windLfoGain = ctx.createGain();
      windLfoGain.gain.value = 140;
      windLfo.connect(windLfoGain);
      windLfoGain.connect(windFilter.frequency);

      windGain = ctx.createGain();
      windGain.gain.value = 0.16;
      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(sfxMasterGain);

      windSrc.start();
      windLfo.start();

      // 1B) High rushing air hiss (swells loudly during Surge speed rush & Sandstorm!)
      const windHighSrc = ctx.createBufferSource();
      windHighSrc.buffer = noiseBuf;
      windHighSrc.loop = true;

      windHighFilter = ctx.createBiquadFilter();
      windHighFilter.type = 'highpass';
      windHighFilter.frequency.value = 950;

      windHighGain = ctx.createGain();
      windHighGain.gain.value = 0.03;
      windHighSrc.connect(windHighFilter);
      windHighFilter.connect(windHighGain);
      windHighGain.connect(sfxMasterGain);
      windHighSrc.start();

      // 2A) Low heavy rolling/grinding sand bed beneath the worm's body (scales with speed & girth/length)
      const sandBedSrc = ctx.createBufferSource();
      sandBedSrc.buffer = noiseBuf;
      sandBedSrc.loop = true;

      sandBedFilter = ctx.createBiquadFilter();
      sandBedFilter.type = 'lowpass';
      sandBedFilter.frequency.value = 175;
      sandBedFilter.Q.value = 0.72;

      const bedLfo = ctx.createOscillator();
      bedLfo.frequency.value = 0.35;
      const bedLfoGain = ctx.createGain();
      bedLfoGain.gain.value = 22;
      bedLfo.connect(bedLfoGain);
      bedLfoGain.connect(sandBedFilter.frequency);

      sandBedGain = ctx.createGain();
      sandBedGain.gain.value = 0.0;
      sandBedSrc.connect(sandBedFilter);
      sandBedFilter.connect(sandBedGain);
      sandBedGain.connect(sfxMasterGain);
      sandBedSrc.start();
      bedLfo.start();

      // 2B) Mid granular plowing sand drag (low-passes down smoothly when submerged underground!)
      const sandSrc = ctx.createBufferSource();
      sandSrc.buffer = noiseBuf;
      sandSrc.loop = true;

      sandFilter = ctx.createBiquadFilter();
      sandFilter.type = 'bandpass';
      sandFilter.frequency.value = 620;
      sandFilter.Q.value = 0.75;

      sandLowpass = ctx.createBiquadFilter();
      sandLowpass.type = 'lowpass';
      sandLowpass.frequency.value = 2600;
      sandLowpass.Q.value = 0.6;

      sandGain = ctx.createGain();
      sandGain.gain.value = 0.0;
      sandSrc.connect(sandFilter);
      sandFilter.connect(sandLowpass);
      sandLowpass.connect(sandGain);
      sandGain.connect(sfxMasterGain);
      sandSrc.start();

      // 2C) Dry high-frequency cascading sand hiss (opens wide during Drift rooster-tail & Surge!)
      const sandHissSrc = ctx.createBufferSource();
      sandHissSrc.buffer = whiteSandBuf;
      sandHissSrc.loop = true;

      sandHissFilter = ctx.createBiquadFilter();
      sandHissFilter.type = 'bandpass';
      sandHissFilter.frequency.value = 2700;
      sandHissFilter.Q.value = 0.62;

      sandHissLp = ctx.createBiquadFilter();
      sandHissLp.type = 'lowpass';
      sandHissLp.frequency.value = 6500;
      sandHissLp.Q.value = 0.55;

      sandHissGain = ctx.createGain();
      sandHissGain.gain.value = 0.0;
      sandHissSrc.connect(sandHissFilter);
      sandHissFilter.connect(sandHissLp);
      sandHissLp.connect(sandHissGain);
      sandHissGain.connect(sfxMasterGain);
      sandHissSrc.start();

      // 3) Visceral Surge Boost deep sub-bass rumble (triangle + warm sawtooth octave)
      rumbleOsc = ctx.createOscillator();
      rumbleOsc.type = 'triangle';
      rumbleOsc.frequency.value = 54;

      rumbleSubOsc = ctx.createOscillator();
      rumbleSubOsc.type = 'sawtooth';
      rumbleSubOsc.frequency.value = 82;

      const rumbleFilter = ctx.createBiquadFilter();
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.value = 145;

      rumbleGain = ctx.createGain();
      rumbleGain.gain.value = 0.0;

      rumbleOsc.connect(rumbleFilter);
      rumbleSubOsc.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      rumbleGain.connect(sfxMasterGain);
      rumbleOsc.start();
      rumbleSubOsc.start();

      unlocked = true;
      ensureMusicPlaying();
    } catch {
      // Audio unavailable (e.g., restricted headless context)
    }
  }

  /**
   * Updates desert soundscape & adaptive low-pass music filter every frame.
   * @param {number} speedRatio
   * @param {number} surgeFactor
   * @param {number} stormIntensity
   * @param {boolean} active
   * @param {number} driftFactor
   * @param {boolean} diveActive
   * @param {'playing'|'dive'|'dead'|'start'} musicMode
   * @param {number} diveDepthNorm  0 (surface) -> 1 (fully submerged underground)
   */
  function update(
    speedRatio,
    surgeFactor,
    stormIntensity,
    active,
    driftFactor = 0,
    diveActive = false,
    musicMode = 'playing',
    diveDepthNorm = 0,
    sizeFactor = 1.0
  ) {
    if (!unlocked || !ctx) return;
    const now = ctx.currentTime;
    const submerge = Math.max(diveActive ? 0.85 : 0, Math.min(1, diveDepthNorm));
    const mass = Math.max(0.85, Math.min(1.65, sizeFactor));

    // Wind drops smoothly when buried underground!
    const surfaceAir = 1.0 - submerge * 0.78;
    const targetWind = active ? (0.14 + surgeFactor * 0.14 + stormIntensity * 0.34) * surfaceAir : 0.10;
    const targetHighWind = active ? (0.02 + surgeFactor * 0.15 + stormIntensity * 0.24) * surfaceAir : 0.01;

    // Layer 1: Low heavy rolling/grinding sand bed beneath the worm (mass scales depth & weight!)
    const targetBed = active
      ? (0.10 + speedRatio * 0.20 + surgeFactor * 0.14 + driftFactor * 0.16 + submerge * 0.24) * (0.78 + 0.34 * mass)
      : 0.0;
    const bedFreq = submerge > 0.15
      ? (138 + speedRatio * 48 - submerge * 38)
      : (130 + speedRatio * 90 + driftFactor * 55 + surgeFactor * 50) / Math.pow(mass, 0.28);

    // Layer 2: Mid plowing sand roar (muffles gently underground via low-pass)
    const targetSand = active
      ? (0.07 + speedRatio * 0.16 + surgeFactor * 0.14 + driftFactor * 0.18 + submerge * 0.08) * (0.88 + 0.16 * mass)
      : 0.0;
    const sandFreq = submerge > 0.15
      ? (520 - submerge * 290)
      : (500 + speedRatio * 340 + surgeFactor * 360 + driftFactor * 280);
    const sandLpFreq = 3200 * Math.pow(240 / 3200, submerge);

    // Layer 3: Dry high-frequency cascading sand grains (opens wide in Drift rooster-tail & Surge, mutes underground!)
    const targetHiss = active
      ? (0.03 + speedRatio * 0.08 + surgeFactor * 0.18 + driftFactor * 0.32) * (1.0 - submerge * 0.88)
      : 0.0;
    const hissFreq = 2250 + speedRatio * 650 + surgeFactor * 850 + driftFactor * 1150;
    const hissLpFreq = 7200 * Math.pow(360 / 7200, submerge);

    // Subtle deep sub-earth rumble on Surge / subterranean Dive
    const targetRumble = active ? (surgeFactor * 0.16 + (diveActive || submerge > 0.20 ? 0.18 * Math.max(0.5, submerge) : 0.0)) : 0.0;

    windGain.gain.setTargetAtTime(targetWind, now, 0.14);
    windHighGain.gain.setTargetAtTime(targetHighWind, now, 0.10);
    windHighFilter.frequency.setTargetAtTime(920 + surgeFactor * 680 + stormIntensity * 420, now, 0.12);

    sandBedGain.gain.setTargetAtTime(targetBed, now, 0.10);
    sandBedFilter.frequency.setTargetAtTime(Math.max(85, bedFreq), now, 0.12);

    sandGain.gain.setTargetAtTime(targetSand, now, 0.09);
    sandFilter.frequency.setTargetAtTime(sandFreq, now, 0.10);
    sandLowpass.frequency.setTargetAtTime(sandLpFreq, now, 0.12);

    sandHissGain.gain.setTargetAtTime(targetHiss, now, 0.07);
    sandHissFilter.frequency.setTargetAtTime(hissFreq, now, 0.09);
    sandHissLp.frequency.setTargetAtTime(hissLpFreq, now, 0.10);

    rumbleGain.gain.setTargetAtTime(targetRumble, now, 0.09);
    rumbleOsc.frequency.setTargetAtTime(48 + surgeFactor * 16 - submerge * 12, now, 0.11);
    rumbleSubOsc.frequency.setTargetAtTime(72 + surgeFactor * 24 - submerge * 18, now, 0.11);

    // ---- Adaptive Music Low-Pass Filter & Ducking ----
    if (musicFilter && musicDuckGain) {
      let targetFreq = 18000;
      let targetDuck = 1.0;
      let freqTc = 0.18;

      if (musicMode === 'dead') {
        // Muffled atmospheric low-pass on Death / Play Again screen
        targetFreq = 440;
        targetDuck = 0.66;
        freqTc = 0.24;
      } else if (musicMode === 'start') {
        // Gentle warm menu filter before pressing Play
        targetFreq = 1600;
        targetDuck = 0.78;
        freqTc = 0.22;
      } else if (submerge > 0.05 || musicMode === 'dive') {
        // Smooth logarithmic interpolation from 18 kHz (surface) -> 360 Hz (buried underground!)
        const k = Math.max(submerge, musicMode === 'dive' ? 0.85 : 0);
        targetFreq = 18000 * Math.pow(360 / 18000, k);
        targetDuck = 1.0 - k * 0.24;
        freqTc = k > 0.4 ? 0.11 : 0.16;
      }

      musicFilter.frequency.setTargetAtTime(targetFreq, now, freqTc);
      musicDuckGain.gain.setTargetAtTime(targetDuck, now, 0.16);
    }
  }

  function playPickup() {
    if (!unlocked || !ctx || sfxMuted || sfxVolume <= 0.001) return;
    try {
      const nowMs = performance.now();
      if (nowMs - lastPickupMs < 620) comboCount = Math.min(7, comboCount + 1);
      else comboCount = 0;
      lastPickupMs = nowMs;

      const now = ctx.currentTime;
      // Short, organic acoustic struck-quartz / stone-marimba clink (ZERO digital/arcade synth feel!)
      // Subtle pentatonic pitch lift as you sweep up a crystal line
      const pentatonic = [329.63, 369.99, 440.0, 493.88, 554.37, 659.25, 739.99, 880.0];
      const f0 = pentatonic[comboCount] * (0.99 + Math.random() * 0.02);

      const warmLp = ctx.createBiquadFilter();
      warmLp.type = 'lowpass';
      warmLp.frequency.setValueAtTime(2900, now);
      warmLp.frequency.exponentialRampToValueAtTime(1100, now + 0.16);
      warmLp.connect(sfxMasterGain);

      // 1) Acoustic struck-mineral body resonance (short 145ms natural decay + real quartz 2.756x partial)
      const bodyOsc = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      bodyOsc.type = 'sine';
      bodyOsc.frequency.setValueAtTime(f0, now);
      bodyGain.gain.setValueAtTime(0.0005, now);
      bodyGain.gain.linearRampToValueAtTime(0.078, now + 0.004);
      bodyGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.155);
      bodyOsc.connect(bodyGain);
      bodyGain.connect(warmLp);
      bodyOsc.start(now);
      bodyOsc.stop(now + 0.17);

      const overOsc = ctx.createOscillator();
      const overGain = ctx.createGain();
      overOsc.type = 'sine';
      overOsc.frequency.setValueAtTime(f0 * 2.756, now);
      overGain.gain.setValueAtTime(0.0005, now);
      overGain.gain.linearRampToValueAtTime(0.024, now + 0.003);
      overGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.062);
      overOsc.connect(overGain);
      overGain.connect(warmLp);
      overOsc.start(now);
      overOsc.stop(now + 0.075);

      // 2) Tiny 24ms acoustic pebble/quartz contact transient (filtered natural noise, gives real physical texture!)
      if (noiseBuf) {
        const tap = ctx.createBufferSource();
        tap.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2800 + comboCount * 220, now);
        bp.Q.value = 5.2;
        const tGain = ctx.createGain();
        tGain.gain.setValueAtTime(0.0005, now);
        tGain.gain.linearRampToValueAtTime(0.048, now + 0.003);
        tGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.028);
        tap.connect(bp);
        bp.connect(tGain);
        tGain.connect(sfxMasterGain);
        tap.start(now);
        tap.stop(now + 0.035);
      }
    } catch {}
  }

  function playKill() {
    if (!unlocked || !ctx || sfxMuted || sfxVolume <= 0.001) return;
    try {
      const now = ctx.currentTime;
      const thump = ctx.createOscillator();
      const tGain = ctx.createGain();
      thump.type = 'triangle';
      thump.frequency.setValueAtTime(140, now);
      thump.frequency.exponentialRampToValueAtTime(42, now + 0.28);
      tGain.gain.setValueAtTime(0.001, now);
      tGain.gain.linearRampToValueAtTime(0.24, now + 0.015);
      tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
      thump.connect(tGain);
      tGain.connect(sfxMasterGain);
      thump.start(now);
      thump.stop(now + 0.34);

      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        const t0 = now + idx * 0.055;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0);
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(0.11, t0 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.36);
        osc.connect(g);
        g.connect(sfxMasterGain);
        osc.start(t0);
        osc.stop(t0 + 0.38);
      });
    } catch {}
  }

  function playDeath() {
    if (!unlocked || !ctx || sfxMuted || sfxVolume <= 0.001) return;
    try {
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(128, now);
      osc.frequency.exponentialRampToValueAtTime(26, now + 0.72);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(480, now);
      lp.frequency.exponentialRampToValueAtTime(80, now + 0.72);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.36, now + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.82);

      osc.connect(lp);
      lp.connect(gain);
      gain.connect(sfxMasterGain);
      osc.start(now);
      osc.stop(now + 0.85);

      if (noiseBuf) {
        const burst = ctx.createBufferSource();
        burst.buffer = noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(920, now);
        bp.frequency.exponentialRampToValueAtTime(220, now + 0.9);
        bp.Q.value = 0.7;
        const bGain = ctx.createGain();
        bGain.gain.setValueAtTime(0.001, now);
        bGain.gain.linearRampToValueAtTime(0.34, now + 0.025);
        bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
        burst.connect(bp);
        bp.connect(bGain);
        bGain.connect(sfxMasterGain);
        burst.start(now);
        burst.stop(now + 0.98);
      }

      for (let k = 0; k < 4; k++) {
        const sOsc = ctx.createOscillator();
        const sGain = ctx.createGain();
        const t0 = now + 0.06 + k * 0.07;
        sOsc.type = 'sine';
        sOsc.frequency.setValueAtTime(920 - k * 140, t0);
        sGain.gain.setValueAtTime(0.001, t0);
        sGain.gain.linearRampToValueAtTime(0.07, t0 + 0.015);
        sGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.34);
        sOsc.connect(sGain);
        sGain.connect(sfxMasterGain);
        sOsc.start(t0);
        sOsc.stop(t0 + 0.36);
      }
    } catch {}
  }

  function setMusicVolume(v) {
    musicVolume = Math.max(0, Math.min(1, Number(v) || 0));
    if (musicVolume > 0.001 && musicMuted) musicMuted = false;
    unlock();
    applyVolumes();
    savePrefs();
    return getAudioState();
  }

  function setSfxVolume(v) {
    sfxVolume = Math.max(0, Math.min(1, Number(v) || 0));
    if (sfxVolume > 0.001 && sfxMuted) sfxMuted = false;
    unlock();
    applyVolumes();
    savePrefs();
    return getAudioState();
  }

  function toggleMusicMute() {
    musicMuted = !musicMuted;
    unlock();
    applyVolumes();
    savePrefs();
    return getAudioState();
  }

  function toggleSfxMute() {
    sfxMuted = !sfxMuted;
    unlock();
    applyVolumes();
    savePrefs();
    return getAudioState();
  }

  function toggleMute() {
    const anyOn = !(musicMuted && sfxMuted);
    musicMuted = anyOn;
    sfxMuted = anyOn;
    unlock();
    applyVolumes();
    savePrefs();
    return musicMuted && sfxMuted;
  }

  function getAudioState() {
    return {
      musicVolume,
      sfxVolume,
      musicMuted,
      sfxMuted,
      allMuted: (musicMuted || musicVolume <= 0.001) && (sfxMuted || sfxVolume <= 0.001),
      musicStarted,
      filterFreq: musicFilter ? Math.round(musicFilter.frequency.value) : 18000,
    };
  }

  function playDive() {
    if (!unlocked || !ctx || !noiseBuf || isExternallyMuted() || sfxMuted || sfxVolume <= 0.001) return;
    try {
      const now = ctx.currentTime;
      // 1) Heavy downward dune plunge / muffled sand collapse
      const plunge = ctx.createBufferSource();
      plunge.buffer = noiseBuf;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(520, now);
      lp.frequency.exponentialRampToValueAtTime(92, now + 0.52);
      lp.Q.value = 0.85;
      const pGain = ctx.createGain();
      pGain.gain.setValueAtTime(0.001, now);
      pGain.gain.linearRampToValueAtTime(0.42, now + 0.045);
      pGain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
      plunge.connect(lp);
      lp.connect(pGain);
      pGain.connect(sfxMasterGain);
      plunge.start(now, Math.random() * 0.8, 0.66);

      // 2) Short dry pouring crest as sand closes overhead
      if (whiteSandBuf) {
        const crest = ctx.createBufferSource();
        crest.buffer = whiteSandBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1900, now);
        bp.frequency.exponentialRampToValueAtTime(340, now + 0.36);
        bp.Q.value = 0.8;
        const cGain = ctx.createGain();
        cGain.gain.setValueAtTime(0.001, now);
        cGain.gain.linearRampToValueAtTime(0.24, now + 0.03);
        cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
        crest.connect(bp);
        bp.connect(cGain);
        cGain.connect(sfxMasterGain);
        crest.start(now, Math.random() * 0.8, 0.45);
      }
    } catch {}
  }

  function playBreach() {
    if (!unlocked || !ctx || !noiseBuf || isExternallyMuted() || sfxMuted || sfxVolume <= 0.001) return;
    try {
      const now = ctx.currentTime;
      // 1) Deep heavy subterranean eruption thud (pure shaped low noise -> zero synthetic boom)
      const thud = ctx.createBufferSource();
      thud.buffer = noiseBuf;
      const tLp = ctx.createBiquadFilter();
      tLp.type = 'lowpass';
      tLp.frequency.setValueAtTime(240, now);
      tLp.frequency.exponentialRampToValueAtTime(64, now + 0.40);
      tLp.Q.value = 1.05;
      const tGain = ctx.createGain();
      tGain.gain.setValueAtTime(0.001, now);
      tGain.gain.linearRampToValueAtTime(0.62, now + 0.022);
      tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      thud.connect(tLp);
      tLp.connect(tGain);
      tGain.connect(sfxMasterGain);
      thud.start(now, Math.random() * 0.6, 0.52);

      // 2) Wide explosive sand curtain erupting outward
      const blast = ctx.createBufferSource();
      blast.buffer = noiseBuf;
      const bBp = ctx.createBiquadFilter();
      bBp.type = 'bandpass';
      bBp.frequency.setValueAtTime(1020, now);
      bBp.frequency.exponentialRampToValueAtTime(320, now + 0.65);
      bBp.Q.value = 0.65;
      const bGain = ctx.createGain();
      bGain.gain.setValueAtTime(0.001, now);
      bGain.gain.linearRampToValueAtTime(0.36, now + 0.032);
      bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.72);
      blast.connect(bBp);
      bBp.connect(bGain);
      bGain.connect(sfxMasterGain);
      blast.start(now, Math.random() * 0.6, 0.76);

      // 3) Long cascading tail of fine dry sand pouring back off the worm's armor plates
      if (whiteSandBuf) {
        const cascade = ctx.createBufferSource();
        cascade.buffer = whiteSandBuf;
        const cBp = ctx.createBiquadFilter();
        cBp.type = 'bandpass';
        cBp.frequency.setValueAtTime(3100, now + 0.04);
        cBp.frequency.exponentialRampToValueAtTime(1450, now + 1.45);
        cBp.Q.value = 0.6;
        const cGain = ctx.createGain();
        cGain.gain.setValueAtTime(0.001, now);
        cGain.gain.linearRampToValueAtTime(0.34, now + 0.09);
        cGain.gain.exponentialRampToValueAtTime(0.001, now + 1.55);
        cascade.connect(cBp);
        cBp.connect(cGain);
        cGain.connect(sfxMasterGain);
        cascade.start(now, Math.random() * 0.6, 1.6);
      }
    } catch {}
  }

  function playLand(impactPower = 0.8) {
    if (!unlocked || !ctx || !noiseBuf || isExternallyMuted() || sfxMuted || sfxVolume <= 0.001) return;
    try {
      const p = Math.max(0.25, Math.min(1.5, Number(impactPower) || 0.7));
      const now = ctx.currentTime;

      // 1) Heavy compressed-sand landing thud
      const boom = ctx.createBufferSource();
      boom.buffer = noiseBuf;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(160 + 70 * p, now);
      lp.frequency.exponentialRampToValueAtTime(56, now + 0.30 + 0.08 * p);
      lp.Q.value = 0.9;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.34 * p, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.36 + 0.09 * p);
      boom.connect(lp);
      lp.connect(g);
      g.connect(sfxMasterGain);
      boom.start(now, Math.random() * 0.8, 0.52);

      // 2) Short dry sand splash scatter on impact
      if (whiteSandBuf) {
        const splash = ctx.createBufferSource();
        splash.buffer = whiteSandBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2200 + 600 * p, now);
        bp.frequency.exponentialRampToValueAtTime(950, now + 0.42);
        bp.Q.value = 0.7;
        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.001, now);
        sg.gain.linearRampToValueAtTime(0.18 * p, now + 0.02);
        sg.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
        splash.connect(bp);
        bp.connect(sg);
        sg.connect(sfxMasterGain);
        splash.start(now, Math.random() * 0.8, 0.52);
      }
    } catch {}
  }

  return {
    unlock,
    update,
    playPickup,
    playKill,
    playDeath,
    playDive,
    playBreach,
    playLand,
    setMusicVolume,
    setSfxVolume,
    toggleMusicMute,
    toggleSfxMute,
    toggleMute,
    setExternalMute,
    isExternallyMuted,
    getAudioState,
    isMuted: () => isExternallyMuted() || (musicMuted && sfxMuted),
  };
}
