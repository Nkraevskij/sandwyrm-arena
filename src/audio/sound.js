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
  let rumbleGain = null;
  let rumbleOsc = null;
  let rumbleSubOsc = null;
  let noiseBuf = null;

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

      // 2) Granular plowing sand friction
      const sandSrc = ctx.createBufferSource();
      sandSrc.buffer = noiseBuf;
      sandSrc.loop = true;

      sandFilter = ctx.createBiquadFilter();
      sandFilter.type = 'bandpass';
      sandFilter.frequency.value = 680;
      sandFilter.Q.value = 0.85;

      sandGain = ctx.createGain();
      sandGain.gain.value = 0.0;
      sandSrc.connect(sandFilter);
      sandFilter.connect(sandGain);
      sandGain.connect(sfxMasterGain);
      sandSrc.start();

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
    diveDepthNorm = 0
  ) {
    if (!unlocked || !ctx) return;
    const now = ctx.currentTime;
    const submerge = Math.max(diveActive ? 0.85 : 0, Math.min(1, diveDepthNorm));

    // Wind & sand SFX (wind drops smoothly when buried underground!)
    const surfaceAir = 1.0 - submerge * 0.72;
    const targetWind = active ? (0.15 + surgeFactor * 0.16 + stormIntensity * 0.34) * surfaceAir : 0.10;
    const targetHighWind = active ? (0.02 + surgeFactor * 0.18 + stormIntensity * 0.24) * surfaceAir : 0.01;
    const targetSand = active ? (0.06 + speedRatio * 0.14 + surgeFactor * 0.12 + driftFactor * 0.10) : 0.0;
    const targetRumble = active ? (surgeFactor * 0.22 + (diveActive || submerge > 0.25 ? 0.16 : 0.0)) : 0.0;

    windGain.gain.setTargetAtTime(targetWind, now, 0.14);
    windHighGain.gain.setTargetAtTime(targetHighWind, now, 0.10);
    windHighFilter.frequency.setTargetAtTime(920 + surgeFactor * 680 + stormIntensity * 420, now, 0.12);

    sandGain.gain.setTargetAtTime(targetSand, now, 0.10);
    const sandFreq = (diveActive || submerge > 0.25) ? 260 : (560 + speedRatio * 420 + surgeFactor * 440 + driftFactor * 260);
    sandFilter.frequency.setTargetAtTime(sandFreq, now, 0.10);

    rumbleGain.gain.setTargetAtTime(targetRumble, now, 0.08);
    rumbleOsc.frequency.setTargetAtTime(52 + surgeFactor * 20 - submerge * 14, now, 0.10);
    rumbleSubOsc.frequency.setTargetAtTime(78 + surgeFactor * 30 - submerge * 20, now, 0.10);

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

  return {
    unlock,
    update,
    playPickup,
    playKill,
    playDeath,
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
