/**
 * Clean English HUD & Screens for Sandwyrm Arena:
 * - Start screen: title, name input (localStorage), one-click PLAY
 * - In-game HUD: Length + Surge bar, Top-10 Leaderboard, circular Minimap,
 *   floating bot nameplates, sandstorm warning & edge vignette, control hint,
 *   mobile SURGE button, mute toggle, live FPS/tris/calls badge
 * - Death screen: length, rank, cause, one-click PLAY AGAIN
 */
const STORAGE_KEY = 'sandwyrm_arena_player_name';
const SKIN_STORAGE_KEY = 'sandwyrm_arena_skin_id';
const CAMERA_STORAGE_KEY = 'sandwyrm_arena_camera_mode';
const MODE_STORAGE_KEY = 'sandwyrm_arena_game_mode';
const BEST_STORAGE_KEY = 'sandwyrm_arena_best_length';
const ROYALE_WINS_KEY = 'sandwyrm_arena_royale_wins';

export function createHud({
  onPlay,
  onPlayAgain,
  onReturnToMenu,
  onPauseToggle,
  onResume,
  onSelectSkin,
  onSelectCamera,
  onSelectMode,
  skins = [],
  hideFullscreenBtn = false,
  onToggleMute,
  onToggleCamera,
  onGetAudioState,
  onSetMusicVolume,
  onSetSfxVolume,
  onToggleMusicMute,
  onToggleSfxMute,
  onMobileSurge,
  onMobileDive,
  onMobileDrift,
  onMobileSteer,
  onMobileSteerVec,
  onHaptic,
  arenaRadius,
}) {
  const startScreen = document.getElementById('start-screen');
  const deathScreen = document.getElementById('death-screen');
  const pauseScreen = document.getElementById('pause-screen');
  const pauseResumeBtn = document.getElementById('pause-resume-btn');
  const pauseAudioBtn = document.getElementById('pause-audio-btn');
  const pauseMenuBtn = document.getElementById('pause-menu-btn');
  const quickPauseBtn = document.getElementById('quick-pause-btn');
  const hudLayer = document.getElementById('hud-layer');
  const nameInput = document.getElementById('player-name-input');
  const playBtn = document.getElementById('play-btn');
  const playAgainBtn = document.getElementById('play-again-btn');
  const deathMenuBtn = document.getElementById('death-menu-btn');
  const skinPickerEl = document.getElementById('skin-picker');
  const skinActiveNameEl = document.getElementById('skin-active-name');
  const cameraPickerEl = document.getElementById('camera-picker');
  const cameraActiveNameEl = document.getElementById('camera-active-name');
  const modePickerEl = document.getElementById('mode-picker');
  const modeActiveNameEl = document.getElementById('mode-active-name');
  const royaleAliveEl = document.getElementById('royale-alive-text');
  const royaleStormEl = document.getElementById('royale-storm-text');
  const bestLengthPill = document.getElementById('best-length-pill');
  const startAudioBtn = document.getElementById('start-audio-btn');

  const lengthValEl = document.getElementById('hud-length-value');
  const surgeFillEl = document.getElementById('hud-surge-fill');
  const hudDiveFill = document.getElementById('hud-dive-fill');
  const hudDiveSec = document.getElementById('hud-dive-sec');
  const hudDiveRow = document.getElementById('hud-dive-row');
  const hudDriftFill = document.getElementById('hud-drift-fill');
  const hudDriftRow = document.getElementById('hud-drift-row');
  const hudShieldRow = document.getElementById('hud-shield-row');
  const hudShieldFill = document.getElementById('hud-shield-fill');
  const hudShieldSec = document.getElementById('hud-shield-sec');
  const leaderboardBody = document.getElementById('leaderboard-list');
  const controlHint = document.getElementById('control-hint');
  const stormWarning = document.getElementById('storm-warning');
  const stormEdge = document.getElementById('storm-edge');
  const nameplatesLayer = document.getElementById('nameplates-layer');
  const popupsLayer = document.getElementById('popups-layer');
  const killBanner = document.getElementById('kill-banner');
  const mobileSurgeBtn = document.getElementById('mobile-surge-btn');
  const mobileDiveBtn = document.getElementById('mobile-dive-btn');
  const touchSteerZone = document.getElementById('touch-steer-zone');
  const touchJoystick = document.getElementById('touch-joystick');
  const touchJoystickKnob = document.getElementById('touch-joystick-knob');
  const quickAudioBtn = document.getElementById('quick-audio-btn');
  const quickCamBtn = document.getElementById('quick-cam-btn');
  const quickFsBtn = document.getElementById('quick-fs-btn');
  const startFsBtn = document.getElementById('start-fs-btn');
  const fsToast = document.getElementById('fs-toast');
  const muteBtn = document.getElementById('mute-btn');
  const audioMenuBtn = document.getElementById('audio-menu-btn');
  const audioMenuPanel = document.getElementById('audio-menu-panel');
  const audioCloseBtn = document.getElementById('audio-close-btn');
  const musicVolSlider = document.getElementById('music-vol-slider');
  const musicVolPct = document.getElementById('music-vol-pct');
  const musicToggleBtn = document.getElementById('music-toggle-btn');
  const sfxVolSlider = document.getElementById('sfx-vol-slider');
  const sfxVolPct = document.getElementById('sfx-vol-pct');
  const sfxToggleBtn = document.getElementById('sfx-toggle-btn');
  const statsBadge = document.getElementById('view-badge');
  const abDive = document.getElementById('ab-dive');
  const abDrift = document.getElementById('ab-drift');
  const abSurge = document.getElementById('ab-surge');
  const abDiveFill = abDive?.querySelector('.ability-fill');
  const abDriftFill = abDrift?.querySelector('.ability-fill');
  const abSurgeFill = abSurge?.querySelector('.ability-fill');

  const deathCardEl = document.getElementById('death-card');
  const deathTitleEl = document.getElementById('death-title');
  const deathStatsEl = document.getElementById('death-stats');
  const deathLengthEl = document.getElementById('death-length');
  const deathRankEl = document.getElementById('death-rank');
  const deathCauseEl = document.getElementById('death-cause');
  const deathKillsWrap = document.getElementById('death-kills-wrap');
  const deathKillsEl = document.getElementById('death-kills');
  const deathTimeWrap = document.getElementById('death-time-wrap');
  const deathTimeEl = document.getElementById('death-time');

  const minimapCanvas = document.getElementById('minimap-canvas');
  const minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;

  // Restore saved name, best length, Royale wins, Wyrm skin, preferred Camera style & Game Mode
  let bestLength = 100;
  let royaleWins = 0;
  let selectedSkinId = skins[0]?.id || 'obsidian';
  let selectedCamMode = 'close';
  let selectedMode = 'classic';
  const CAM_LABELS = { close: 'CINEMATIC', chase: 'ELEVATED', top: 'OVERHEAD' };
  const MODE_LABELS = { classic: 'CLASSIC', royale: 'ROYALE' };
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && nameInput) nameInput.value = saved;
    const savedBest = Number(localStorage.getItem(BEST_STORAGE_KEY));
    if (Number.isFinite(savedBest) && savedBest > bestLength) bestLength = Math.round(savedBest);
    const savedWins = Number(localStorage.getItem(ROYALE_WINS_KEY));
    if (Number.isFinite(savedWins) && savedWins > 0) royaleWins = Math.floor(savedWins);
    const savedSkin = localStorage.getItem(SKIN_STORAGE_KEY);
    if (savedSkin && skins.some((s) => s.id === savedSkin)) selectedSkinId = savedSkin;
    const savedCam = localStorage.getItem(CAMERA_STORAGE_KEY);
    if (savedCam && CAM_LABELS[savedCam]) selectedCamMode = savedCam;
    const savedMode = localStorage.getItem(MODE_STORAGE_KEY);
    if (savedMode && MODE_LABELS[savedMode]) selectedMode = savedMode;
  } catch {}

  function formatMatchTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${String(rem).padStart(2, '0')}`;
  }

  function syncBestLength(len) {
    if (len > bestLength) {
      bestLength = Math.round(len);
      try { localStorage.setItem(BEST_STORAGE_KEY, String(bestLength)); } catch {}
    }
    if (bestLengthPill) {
      bestLengthPill.textContent = (selectedMode === 'royale' || royaleWins > 0)
        ? `BEST  ${bestLength} M  ·  ROYALE WINS  ${royaleWins}`
        : `BEST  ${bestLength} M`;
    }
  }
  syncBestLength(bestLength);

  // Build interactive 5-skin square swatch picker with live 3D background preview (zero text inside squares!)
  const skinButtons = [];
  function applySkinSelection(skinId, notify = true) {
    const skin = skins.find((s) => s.id === skinId) || skins[0];
    if (!skin) return;
    selectedSkinId = skin.id;
    try { localStorage.setItem(SKIN_STORAGE_KEY, skin.id); } catch {}
    if (skinActiveNameEl) skinActiveNameEl.textContent = skin.name.toUpperCase();
    for (const { id, btn } of skinButtons) {
      btn.classList.toggle('selected', id === skin.id);
      btn.setAttribute('aria-checked', id === skin.id ? 'true' : 'false');
    }
    if (notify) onSelectSkin?.(skin.id);
  }

  if (skinPickerEl && skins.length > 0) {
    skinPickerEl.innerHTML = '';
    for (const skin of skins) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skin-swatch';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-label', skin.name);
      btn.title = skin.name;
      btn.style.setProperty('--skin-bg', skin.swatchBg);
      btn.style.setProperty('--skin-glow', skin.swatchGlow);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        applySkinSelection(skin.id, true);
      });
      skinPickerEl.appendChild(btn);
      skinButtons.push({ id: skin.id, btn });
    }
    applySkinSelection(selectedSkinId, true);
  }

  // Interactive 3-camera style selector (Cinematic / Elevated / Overhead) with instant live 3D background preview!
  const camButtons = cameraPickerEl ? Array.from(cameraPickerEl.querySelectorAll('.cam-opt-btn')) : [];
  function applyCameraSelection(camMode, notify = true) {
    if (!CAM_LABELS[camMode]) return;
    selectedCamMode = camMode;
    try { localStorage.setItem(CAMERA_STORAGE_KEY, camMode); } catch {}
    if (cameraActiveNameEl) cameraActiveNameEl.textContent = CAM_LABELS[camMode];
    for (const btn of camButtons) {
      const isSel = btn.dataset.cam === camMode;
      btn.classList.toggle('selected', isSel);
      btn.setAttribute('aria-checked', isSel ? 'true' : 'false');
    }
    if (notify) onSelectCamera?.(camMode);
  }
  for (const btn of camButtons) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyCameraSelection(btn.dataset.cam, true);
    });
  }
  applyCameraSelection(selectedCamMode, true);

  // Interactive 2-mode selector (Classic / Storm Royale) persisted in localStorage
  const modeButtons = modePickerEl ? Array.from(modePickerEl.querySelectorAll('.cam-opt-btn')) : [];
  function applyModeSelection(nextMode, notify = true) {
    if (!MODE_LABELS[nextMode]) return;
    selectedMode = nextMode;
    try { localStorage.setItem(MODE_STORAGE_KEY, nextMode); } catch {}
    if (modeActiveNameEl) modeActiveNameEl.textContent = MODE_LABELS[nextMode];
    document.body.classList.toggle('mode-royale', nextMode === 'royale');
    for (const btn of modeButtons) {
      const isSel = btn.dataset.mode === nextMode;
      btn.classList.toggle('selected', isSel);
      btn.setAttribute('aria-checked', isSel ? 'true' : 'false');
    }
    syncBestLength(bestLength);
    if (notify) onSelectMode?.(nextMode);
  }
  for (const btn of modeButtons) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyModeSelection(btn.dataset.mode, true);
    });
  }
  applyModeSelection(selectedMode, true);

  deathMenuBtn?.addEventListener('click', () => {
    onReturnToMenu?.();
  });

  startAudioBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = audioMenuPanel?.classList.contains('hidden');
    setAudioMenuOpen(Boolean(isHidden));
  });

  function getPlayerName() {
    const raw = (nameInput?.value || '').trim().slice(0, 16);
    return raw || 'Rider';
  }

  function savePlayerName(name) {
    try {
      localStorage.setItem(STORAGE_KEY, name);
    } catch {}
  }

  playBtn?.addEventListener('click', () => {
    const name = getPlayerName();
    savePlayerName(name);
    onPlay?.(name);
  });

  nameInput?.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      const name = getPlayerName();
      savePlayerName(name);
      onPlay?.(name);
    }
  });

  let deathShownAt = 0;
  playAgainBtn?.addEventListener('click', () => {
    const name = getPlayerName();
    savePlayerName(name);
    onPlayAgain?.(name);
  });

  window.addEventListener('keydown', (e) => {
    if (!deathScreen || deathScreen.classList.contains('hidden')) return;
    if (e.code === 'Space' || e.code === 'Enter') {
      if (performance.now() - deathShownAt < 280) return;
      e.preventDefault();
      const name = getPlayerName();
      savePlayerName(name);
      onPlayAgain?.(name);
    }
  });

  function syncAudioUi(st) {
    if (!st) return;
    const mPct = Math.round(st.musicVolume * 100);
    const sPct = Math.round(st.sfxVolume * 100);
    if (musicVolSlider) musicVolSlider.value = String(mPct);
    if (musicVolPct) musicVolPct.textContent = st.musicMuted ? 'OFF' : `${mPct}%`;
    if (musicToggleBtn) {
      musicToggleBtn.textContent = st.musicMuted ? 'OFF' : 'ON';
      musicToggleBtn.classList.toggle('muted', st.musicMuted);
    }
    if (sfxVolSlider) sfxVolSlider.value = String(sPct);
    if (sfxVolPct) sfxVolPct.textContent = st.sfxMuted ? 'OFF' : `${sPct}%`;
    if (sfxToggleBtn) {
      sfxToggleBtn.textContent = st.sfxMuted ? 'OFF' : 'ON';
      sfxToggleBtn.classList.toggle('muted', st.sfxMuted);
    }
    if (muteBtn) muteBtn.textContent = st.allMuted ? 'SOUND OFF' : 'SOUND ON';
  }

  function setAudioMenuOpen(open) {
    if (!audioMenuPanel) return;
    audioMenuPanel.classList.toggle('hidden', !open);
    audioMenuBtn?.classList.toggle('open', open);
    startAudioBtn?.classList.toggle('active', open);
    quickAudioBtn?.classList.toggle('active', open);
    if (open) syncAudioUi(onGetAudioState?.());
  }

  muteBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    onToggleMute?.();
    syncAudioUi(onGetAudioState?.());
  });

  audioMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = audioMenuPanel?.classList.contains('hidden');
    setAudioMenuOpen(Boolean(isHidden));
  });

  quickPauseBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    onPauseToggle?.();
  });

  pauseResumeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setAudioMenuOpen(false);
    onResume?.();
  });

  pauseAudioBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = audioMenuPanel?.classList.contains('hidden');
    setAudioMenuOpen(Boolean(isHidden));
  });

  pauseMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setAudioMenuOpen(false);
    onReturnToMenu?.();
  });

  quickAudioBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = audioMenuPanel?.classList.contains('hidden');
    setAudioMenuOpen(Boolean(isHidden));
  });

  quickCamBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const mode = onToggleCamera?.();
    quickCamBtn.classList.toggle('active', mode === 'close');
  });

  // Cross-browser mobile & desktop Fullscreen toggle (Android Chrome/Edge + landscape lock + iOS guidance)
  let fsToastTimer = null;
  function showFsToast(msg) {
    if (!fsToast) return;
    fsToast.textContent = msg;
    fsToast.classList.add('show');
    if (fsToastTimer) clearTimeout(fsToastTimer);
    fsToastTimer = setTimeout(() => fsToast.classList.remove('show'), 3600);
  }

  function isFullscreenActive() {
    return Boolean(
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement
    );
  }

  function syncFsUi() {
    const active = isFullscreenActive();
    quickFsBtn?.classList.toggle('active', active);
    startFsBtn?.classList.toggle('active', active);
  }

  const isIOS = /iPad|iPhone|iPod/i.test(navigator.userAgent || '');
  const fsUnavailableInFrame =
    hideFullscreenBtn ||
    (window.self !== window.top && document.fullscreenEnabled === false && !document.webkitFullscreenEnabled);

  if (fsUnavailableInFrame) {
    quickFsBtn?.classList.add('hidden');
    startFsBtn?.classList.add('hidden');
  }

  async function toggleFullscreen(e) {
    if (e) e.stopPropagation();
    if (fsUnavailableInFrame) return;
    const root = document.documentElement;
    try {
      if (isFullscreenActive()) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        else if (document.mozCancelFullScreen) document.mozCancelFullScreen();
        else if (document.msExitFullscreen) document.msExitFullscreen();
      } else if (root.requestFullscreen) {
        await root.requestFullscreen({ navigationUI: 'hide' });
        if (screen.orientation?.lock) {
          screen.orientation.lock('landscape').catch(() => {});
        }
      } else if (root.webkitRequestFullscreen) {
        root.webkitRequestFullscreen();
      } else if (root.mozRequestFullScreen) {
        root.mozRequestFullScreen();
      } else if (root.msRequestFullscreen) {
        root.msRequestFullscreen();
      } else if (isIOS) {
        window.scrollTo(0, 1);
        showFsToast('iOS Safari: Share → Add to Home Screen for true fullscreen');
      }
    } catch {
      if (isIOS) {
        showFsToast('iOS Safari: Share → Add to Home Screen for true fullscreen');
      }
    }
    syncFsUi();
    setTimeout(() => window.dispatchEvent(new Event('resize')), 120);
  }

  quickFsBtn?.addEventListener('click', toggleFullscreen);
  startFsBtn?.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', syncFsUi);
  document.addEventListener('webkitfullscreenchange', syncFsUi);
  syncFsUi();

  audioCloseBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setAudioMenuOpen(false);
  });

  if (audioMenuPanel) {
    const stopProp = (e) => e.stopPropagation();
    audioMenuPanel.addEventListener('pointerdown', stopProp);
    audioMenuPanel.addEventListener('mousedown', stopProp);
    audioMenuPanel.addEventListener('touchstart', stopProp, { passive: true });
    audioMenuPanel.addEventListener('click', stopProp);
  }

  musicVolSlider?.addEventListener('input', (e) => {
    e.stopPropagation();
    const v = Number(e.target.value) / 100;
    syncAudioUi(onSetMusicVolume?.(v));
  });

  sfxVolSlider?.addEventListener('input', (e) => {
    e.stopPropagation();
    const v = Number(e.target.value) / 100;
    syncAudioUi(onSetSfxVolume?.(v));
  });

  musicToggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    syncAudioUi(onToggleMusicMute?.());
  });

  sfxToggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    syncAudioUi(onToggleSfxMute?.());
  });

  window.addEventListener('pointerdown', (e) => {
    if (!audioMenuPanel || audioMenuPanel.classList.contains('hidden')) return;
    if (audioMenuPanel.contains(e.target) || audioMenuBtn?.contains(e.target) || quickAudioBtn?.contains(e.target) || startAudioBtn?.contains(e.target) || pauseAudioBtn?.contains(e.target)) return;
    setAudioMenuOpen(false);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && audioMenuPanel && !audioMenuPanel.classList.contains('hidden')) {
      setAudioMenuOpen(false);
    }
  });

  syncAudioUi(onGetAudioState?.());

  // Prevent mobile long-press text selection, blue highlight & context menu on ALL touch controls
  function preventTouchCallout(el) {
    if (!el) return;
    const block = (e) => e.preventDefault();
    el.addEventListener('contextmenu', block);
    el.addEventListener('selectstart', block);
    el.addEventListener('dragstart', block);
    el.addEventListener('touchstart', block, { passive: false });
  }
  preventTouchCallout(mobileSurgeBtn);
  preventTouchCallout(mobileDiveBtn);
  preventTouchCallout(touchSteerZone);

  // Multi-touch ergonomic mobile controls (independent pointerId per control so Steer + Surge/Dive/Drift work simultaneously!)
  function bindHoldButton(btn, onHold, hapticMs = 0) {
    if (!btn) return;
    let activePtr = null;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      activePtr = e.pointerId;
      try { btn.setPointerCapture?.(e.pointerId); } catch {}
      btn.classList.add('active');
      if (hapticMs > 0 && !btn.classList.contains('locked')) {
        onHaptic?.(hapticMs);
      }
      onHold?.(true);
    });
    const end = (e) => {
      if (activePtr !== null && e.pointerId !== activePtr) return;
      activePtr = null;
      btn.classList.remove('active');
      onHold?.(false);
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
    btn.addEventListener('lostpointercapture', end);
  }

  bindHoldButton(mobileSurgeBtn, onMobileSurge, 0);
  bindHoldButton(mobileDiveBtn, onMobileDive, 0); // Dive haptic fires on actual Dive entry in main.js

  // Floating invisible joystick across the entire left half of the screen (dynamic follow-limiter)
  if (touchSteerZone && touchJoystick && touchJoystickKnob) {
    let steerPtr = null;
    let originX = 0;
    let originY = 0;
    const JOY_RADIUS = 50;

    const placeJoystick = (ox, oy, dx, dy) => {
      touchJoystick.style.transform = `translate3d(${ox.toFixed(1)}px, ${oy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      touchJoystickKnob.style.transform = `translate3d(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px), 0)`;
    };

    const updateJoy = (clientX, clientY) => {
      let dx = clientX - originX;
      let dy = clientY - originY;
      const dist = Math.hypot(dx, dy);
      if (dist > JOY_RADIUS) {
        // Softly pull joystick origin along with the finger for zero reversal lag!
        const pull = dist - JOY_RADIUS;
        originX += (dx / dist) * pull;
        originY += (dy / dist) * pull;
        dx = clientX - originX;
        dy = clientY - originY;
      }
      placeJoystick(originX, originY, dx, dy);
      const nx = Math.max(-1, Math.min(1, dx / JOY_RADIUS));
      const ny = Math.max(-1, Math.min(1, dy / JOY_RADIUS));
      if (onMobileSteerVec) onMobileSteerVec(nx, ny, true);
      else onMobileSteer?.(nx, true);
    };

    touchSteerZone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (steerPtr !== null) return;
      steerPtr = e.pointerId;
      originX = e.clientX;
      originY = e.clientY;
      try { touchSteerZone.setPointerCapture?.(e.pointerId); } catch {}
      touchJoystick.classList.add('visible');
      placeJoystick(originX, originY, 0, 0);
      if (onMobileSteerVec) onMobileSteerVec(0, 0, true);
      else onMobileSteer?.(0, true);
    });

    touchSteerZone.addEventListener('pointermove', (e) => {
      if (steerPtr === null || e.pointerId !== steerPtr) return;
      e.preventDefault();
      updateJoy(e.clientX, e.clientY);
    });

    const endSteer = (e) => {
      if (steerPtr !== null && e.pointerId !== steerPtr) return;
      steerPtr = null;
      touchJoystick.classList.remove('visible');
      touchJoystickKnob.style.transform = 'translate3d(-50%, -50%, 0)';
      if (onMobileSteerVec) onMobileSteerVec(0, 0, false);
      else onMobileSteer?.(0, false);
    };

    touchSteerZone.addEventListener('pointerup', endSteer);
    touchSteerZone.addEventListener('pointercancel', endSteer);
    touchSteerZone.addEventListener('lostpointercapture', endSteer);
  }

  // Reusable floating nameplate pool + floating +1 crystal pickup popups & kill banner
  const nameplatePool = new Map();
  let hintTimer = null;
  let killBannerTimer = null;

  function spawnPickupPopup(screenX, screenY, text = '+1') {
    if (!popupsLayer) return;
    const el = document.createElement('div');
    el.className = 'pickup-popup';
    el.textContent = text;
    const jx = (Math.random() - 0.5) * 26;
    el.style.left = `${(screenX + jx).toFixed(0)}px`;
    el.style.top = `${screenY.toFixed(0)}px`;
    popupsLayer.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 880);
  }

  function showKillBanner(botName, botLength) {
    if (!killBanner) return;
    killBanner.textContent = `Eliminated ${botName} · ${Math.round(botLength)} m`;
    killBanner.classList.remove('hidden-fade');
    if (killBannerTimer) clearTimeout(killBannerTimer);
    killBannerTimer = setTimeout(() => {
      killBanner.classList.add('hidden-fade');
    }, 2400);
  }

  function setPaused(isPaused) {
    if (pauseScreen) pauseScreen.classList.toggle('hidden', !isPaused);
    quickPauseBtn?.classList.toggle('active', Boolean(isPaused));
    if (!isPaused) setAudioMenuOpen(false);
  }

  function setMode(mode) {
    if (startScreen) startScreen.classList.toggle('hidden', mode !== 'start');
    if (hudLayer) hudLayer.classList.toggle('hidden', mode !== 'playing');
    if (deathScreen) deathScreen.classList.toggle('hidden', mode !== 'dead');
    if (mode !== 'playing' && pauseScreen) pauseScreen.classList.add('hidden');

    if (mode === 'playing' && controlHint) {
      controlHint.classList.remove('fade-out');
      if (hintTimer) clearTimeout(hintTimer);
      hintTimer = setTimeout(() => {
        controlHint.classList.add('fade-out');
      }, 7000);
    }

    if (mode !== 'playing') {
      if (stormWarning) stormWarning.classList.add('hidden');
      if (stormEdge) stormEdge.style.opacity = '0';
      clearNameplates();
    }
  }

  function clearNameplates() {
    for (const el of nameplatePool.values()) {
      el.style.display = 'none';
    }
  }

  function showDeath({ length, rank, total, cause, isRoyale = false, isVictory = false, kills = 0, matchTime = 0 }) {
    deathShownAt = performance.now();
    if (isVictory) {
      royaleWins++;
      try { localStorage.setItem(ROYALE_WINS_KEY, String(royaleWins)); } catch {}
    }
    syncBestLength(length);
    if (deathCardEl) deathCardEl.classList.toggle('victory', Boolean(isVictory));
    if (deathTitleEl) deathTitleEl.textContent = isVictory ? 'Victory' : 'Defeated';
    if (deathStatsEl) deathStatsEl.classList.toggle('royale-grid', Boolean(isRoyale));
    if (deathLengthEl) deathLengthEl.textContent = `${Math.round(length)} m`;
    if (deathRankEl) deathRankEl.textContent = `#${rank} / ${total}`;
    if (deathCauseEl) {
      deathCauseEl.textContent = isVictory
        ? `Last Sandwyrm Standing · Wins: ${royaleWins}`
        : (cause || 'Eliminated');
    }
    if (deathKillsWrap && deathKillsEl) {
      deathKillsWrap.classList.toggle('hidden', !isRoyale);
      deathKillsEl.textContent = String(kills);
    }
    if (deathTimeWrap && deathTimeEl) {
      deathTimeWrap.classList.toggle('hidden', !isRoyale);
      deathTimeEl.textContent = formatMatchTime(matchTime);
    }
    setMode('dead');
  }

  function updateLeaderboard(entries, playerName) {
    if (!leaderboardBody) return;
    const sorted = [...entries].sort((a, b) => b.length - a.length);
    const top10 = sorted.slice(0, 10);
    const playerIdx = sorted.findIndex((e) => e.isPlayer);

    let html = '';
    for (let i = 0; i < top10.length; i++) {
      const e = top10[i];
      const cls = e.isPlayer ? 'lb-row player' : 'lb-row';
      const displayName = e.isPlayer ? playerName : e.name;
      html += `<div class="${cls}"><span class="lb-rank">${i + 1}</span><span class="lb-name">${escapeHtml(displayName)}</span><span class="lb-len">${Math.round(e.length)}</span></div>`;
    }
    if (playerIdx >= 10) {
      const p = sorted[playerIdx];
      html += `<div class="lb-row player lb-sep"><span class="lb-rank">${playerIdx + 1}</span><span class="lb-name">${escapeHtml(playerName)}</span><span class="lb-len">${Math.round(p.length)}</span></div>`;
    }
    leaderboardBody.innerHTML = html;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function updateNameplates(labels) {
    if (!nameplatesLayer) return;
    const seen = new Set();
    for (const lb of labels) {
      seen.add(lb.id);
      let el = nameplatePool.get(lb.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'bot-nameplate';
        nameplatesLayer.appendChild(el);
        nameplatePool.set(lb.id, el);
      }
      el.style.display = 'block';
      el.style.transform = `translate3d(${lb.x.toFixed(1)}px, ${lb.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      el.style.opacity = lb.alpha.toFixed(2);
      el.textContent = `${lb.name} · ${lb.length}m`;
    }
    for (const [id, el] of nameplatePool.entries()) {
      if (!seen.has(id)) el.style.display = 'none';
    }
  }

  function drawMinimap(playerState, bots, rocks, stormState = null) {
    if (!minimapCtx || !minimapCanvas) return;
    const w = minimapCanvas.width;
    const h = minimapCanvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const rMap = cx - 8;
    const scale = rMap / arenaRadius;

    minimapCtx.clearRect(0, 0, w, h);

    // Circular radar background
    minimapCtx.save();
    minimapCtx.beginPath();
    minimapCtx.arc(cx, cy, rMap + 2, 0, Math.PI * 2);
    minimapCtx.fillStyle = 'rgba(26, 18, 12, 0.56)';
    minimapCtx.fill();
    minimapCtx.lineWidth = 1.5;
    minimapCtx.strokeStyle = 'rgba(235, 190, 120, 0.45)';
    minimapCtx.stroke();
    minimapCtx.clip();

    // Inner grid ring
    minimapCtx.beginPath();
    minimapCtx.arc(cx, cy, rMap * 0.5, 0, Math.PI * 2);
    minimapCtx.strokeStyle = 'rgba(255, 224, 175, 0.12)';
    minimapCtx.lineWidth = 1;
    minimapCtx.stroke();

    // Storm Royale shrinking ring + dashed next safe zone
    if (stormState && stormState.mode === 'royale') {
      const scx = cx + stormState.centerX * scale;
      const scz = cy + stormState.centerZ * scale;
      const sr = Math.max(2, stormState.radius * scale);

      // Tint area outside current safe circle with amber-crimson storm wash
      minimapCtx.save();
      minimapCtx.beginPath();
      minimapCtx.rect(0, 0, w, h);
      minimapCtx.arc(scx, scz, sr, 0, Math.PI * 2, true);
      minimapCtx.fillStyle = 'rgba(180, 62, 28, 0.28)';
      minimapCtx.fill();
      minimapCtx.restore();

      // Current shrinking storm ring
      minimapCtx.beginPath();
      minimapCtx.arc(scx, scz, sr, 0, Math.PI * 2);
      minimapCtx.strokeStyle = 'rgba(235, 112, 68, 0.92)';
      minimapCtx.lineWidth = 1.8;
      minimapCtx.stroke();

      // Next safe circle (dashed cream-gold)
      if (stormState.nextRadius > 1 && Math.abs(stormState.nextRadius - stormState.radius) > 1.5) {
        const ncx = cx + stormState.nextCenterX * scale;
        const ncz = cy + stormState.nextCenterZ * scale;
        const nr = Math.max(2, stormState.nextRadius * scale);
        minimapCtx.save();
        minimapCtx.setLineDash([4, 4]);
        minimapCtx.beginPath();
        minimapCtx.arc(ncx, ncz, nr, 0, Math.PI * 2);
        minimapCtx.strokeStyle = 'rgba(245, 232, 206, 0.78)';
        minimapCtx.lineWidth = 1.2;
        minimapCtx.stroke();
        minimapCtx.restore();
      }
    }

    // Rocks
    minimapCtx.fillStyle = 'rgba(190, 160, 125, 0.35)';
    for (let i = 0; i < rocks.length; i++) {
      const rock = rocks[i];
      const rx = cx + rock.x * scale;
      const rz = cy + rock.z * scale;
      const rr = Math.max(1.8, rock.radius * scale);
      minimapCtx.beginPath();
      minimapCtx.arc(rx, rz, rr, 0, Math.PI * 2);
      minimapCtx.fill();
    }

    // Bots
    for (let i = 0; i < bots.length; i++) {
      const b = bots[i];
      if (!b.alive) continue;
      const bx = cx + b.x * scale;
      const bz = cy + b.z * scale;
      const br = Math.min(4.2, 2.0 + (b.length - 80) / 180);
      minimapCtx.beginPath();
      minimapCtx.arc(bx, bz, br, 0, Math.PI * 2);
      minimapCtx.fillStyle = 'rgba(235, 145, 72, 0.85)';
      minimapCtx.fill();
    }

    // Player chevron
    if (playerState.alive) {
      const px = cx + playerState.x * scale;
      const pz = cy + playerState.z * scale;
      minimapCtx.save();
      minimapCtx.translate(px, pz);
      minimapCtx.rotate(playerState.heading);
      minimapCtx.beginPath();
      minimapCtx.moveTo(0, -5.5);
      minimapCtx.lineTo(4.0, 4.2);
      minimapCtx.lineTo(0, 1.8);
      minimapCtx.lineTo(-4.0, 4.2);
      minimapCtx.closePath();
      minimapCtx.fillStyle = '#ffe39a';
      minimapCtx.fill();
      minimapCtx.strokeStyle = '#38220d';
      minimapCtx.lineWidth = 1;
      minimapCtx.stroke();
      minimapCtx.restore();
    }

    minimapCtx.restore();
  }

  function updateHud({ playerState, bots, rocks, playerName, boundaryInfo, labels, fps, triangles, calls, stormState = null, aliveCount = null, totalCount = 16 }) {
    if (lengthValEl) lengthValEl.textContent = Math.round(playerState.length);
    if (surgeFillEl) {
      const canRatio = Math.max(0, Math.min(1, (playerState.length - 55) / 45));
      surgeFillEl.style.width = `${(playerState.isSurgingActive ? canRatio * 100 : canRatio * 100).toFixed(1)}%`;
      const surgePct = Math.max(0, Math.min(1, playerState.surgeCharge ?? canRatio));
      surgeFillEl.style.width = `${(surgePct * 100).toFixed(0)}%`;
      surgeFillEl.classList.toggle('surging', playerState.isSurgingActive);
      surgeFillEl.classList.toggle('low', Boolean(playerState.surgeLocked) || playerState.length <= 58);
      if (abSurge && abSurgeFill) {
        abSurgeFill.style.height = `${(surgePct * 100).toFixed(0)}%`;
        abSurge.classList.toggle('active', Boolean(playerState.isSurgingActive));
        abSurge.classList.toggle('locked', Boolean(playerState.surgeLocked) || playerState.length <= 54);
      }
      if (mobileSurgeBtn) {
        const sLocked = Boolean(playerState.surgeLocked) || playerState.length <= 54 || surgePct <= 0.50;
        mobileSurgeBtn.style.setProperty('--charge', `${Math.round(surgePct * 100)}%`);
        mobileSurgeBtn.classList.toggle('locked', sLocked && !playerState.isSurgingActive);
        mobileSurgeBtn.classList.toggle('ready', !sLocked || Boolean(playerState.isSurgingActive));
      }
    }
    if (abDive && abDiveFill) {
      abDiveFill.style.height = `${Math.round((playerState.diveEnergy ?? 1) * 100)}%`;
      abDive.classList.toggle('active', Boolean(playerState.diveActive));
      abDive.classList.toggle('locked', Boolean(playerState.diveLocked));
    }
    if (hudDiveFill) {
      const dE = Math.max(0, Math.min(1, playerState.diveEnergy ?? 1));
      hudDiveFill.style.width = `${Math.round(dE * 100)}%`;
      hudDiveRow?.classList.toggle('active', Boolean(playerState.diveActive));
      hudDiveRow?.classList.toggle('locked', Boolean(playerState.diveLocked));
      if (hudDiveSec) {
        if (playerState.diveActive) hudDiveSec.textContent = `${(dE * 5.0).toFixed(1)}s`;
        else if (dE >= 0.99) hudDiveSec.textContent = 'READY';
        else hudDiveSec.textContent = `${((1 - dE) * 5.0).toFixed(1)}s`;
      }
    }
    if (mobileDiveBtn) {
      const dE = Math.max(0, Math.min(1, playerState.diveEnergy ?? 1));
      const dLocked = Boolean(playerState.diveLocked) || dE <= 0.50;
      mobileDiveBtn.style.setProperty('--charge', `${Math.round(dE * 100)}%`);
      mobileDiveBtn.classList.toggle('locked', dLocked && !playerState.diveActive);
      mobileDiveBtn.classList.toggle('ready', !dLocked || Boolean(playerState.diveActive));
    }
    if (abDrift && abDriftFill) {
      abDriftFill.style.height = `${Math.round((playerState.driftEnergy ?? 1) * 100)}%`;
      abDrift.classList.toggle('active', Boolean(playerState.driftActive));
      abDrift.classList.toggle('locked', Boolean(playerState.driftLocked));
    }
    if (hudDriftFill) {
      const drE = Math.max(0, Math.min(1, playerState.driftEnergy ?? 1));
      hudDriftFill.style.width = `${Math.round(drE * 100)}%`;
      hudDriftRow?.classList.toggle('active', Boolean(playerState.driftActive));
      hudDriftRow?.classList.toggle('locked', Boolean(playerState.driftLocked));
    }
    if (hudShieldRow) {
      const shRem = Math.max(0, playerState.spawnShield || 0);
      const shMax = Math.max(0.01, playerState.spawnShieldMax || 3.0);
      hudShieldRow.classList.toggle('hidden', shRem <= 0.06);
      if (shRem > 0.06) {
        if (hudShieldFill) hudShieldFill.style.width = `${Math.round((shRem / shMax) * 100)}%`;
        if (hudShieldSec) hudShieldSec.textContent = `${shRem.toFixed(1)}s`;
      }
    }
    if (touchJoystick) {
      const drE = Math.max(0, Math.min(1, playerState.driftEnergy ?? 1));
      const drLocked = Boolean(playerState.driftLocked) || drE <= 0.50;
      touchJoystick.style.setProperty('--drift-charge', `${Math.round(drE * 100)}%`);
      touchJoystick.classList.toggle('drift-locked', drLocked && !playerState.driftActive);
    }

    if (stormWarning) {
      stormWarning.classList.toggle('hidden', !boundaryInfo.warning);
      if (boundaryInfo.warning) {
        const distLeft = Math.max(0, Math.round(arenaRadius - boundaryInfo.dist));
        if (boundaryInfo.outside) {
          const secLeft = Math.max(0, boundaryInfo.stormRemain ?? 7.5).toFixed(1);
          stormWarning.textContent = `SANDSTORM — TURN BACK (${secLeft}s)`;
        } else {
          stormWarning.textContent = `SANDSTORM AHEAD (${distLeft}m) — TURN BACK`;
        }
      }
    }
    if (stormEdge) stormEdge.style.opacity = (boundaryInfo.stormIntensity * 0.88).toFixed(2);

    if (stormState && stormState.mode === 'royale') {
      if (royaleAliveEl) {
        const alive = aliveCount !== null ? aliveCount : (bots.filter((b) => b.alive).length + (playerState.alive ? 1 : 0));
        royaleAliveEl.textContent = `ALIVE ${alive} / ${totalCount}`;
      }
      if (royaleStormEl) {
        royaleStormEl.textContent = stormState.label || 'STORM';
        royaleStormEl.classList.toggle('closing', Boolean(stormState.closing));
      }
    }

    const lbEntries = [{ name: playerName, length: playerState.length, isPlayer: true }];
    for (const b of bots) {
      if (b.alive) lbEntries.push({ name: b.name, length: b.length, isPlayer: false });
    }
    updateLeaderboard(lbEntries, playerName);
    if (labels) updateNameplates(labels);
    drawMinimap(playerState, bots, rocks, stormState);

    if (statsBadge) {
      statsBadge.textContent = `${Math.round(fps)} FPS · ${(triangles / 1000).toFixed(0)}k tris · ${calls} calls`;
    }
  }

  function updateStatsOnly(fps, triangles, calls) {
    if (statsBadge) {
      statsBadge.textContent = `${Math.round(fps)} FPS · ${(triangles / 1000).toFixed(0)}k tris · ${calls} calls`;
    }
  }

  return {
    setMode,
    setPaused,
    showDeath,
    spawnPickupPopup,
    showKillBanner,
    updateHud,
    updateNameplatesOnly: updateNameplates,
    updateStatsOnly,
    getPlayerName,
    getBestLength: () => bestLength,
    getRoyaleWins: () => royaleWins,
    getSelectedMode: () => selectedMode,
    syncGameMode: (m) => applyModeSelection(m, false),
    isAudioMenuOpen: () => Boolean(audioMenuPanel && !audioMenuPanel.classList.contains('hidden')),
    closeAudioMenu: () => setAudioMenuOpen(false),
    syncCameraMode: (camMode) => applyCameraSelection(camMode, false),
    syncJoystickDrift: (energy, locked, active, dir) => {
      if (!touchJoystick) return;
      const drE = Math.max(0, Math.min(1, energy ?? 1));
      touchJoystick.style.setProperty('--drift-charge', `${Math.round(drE * 100)}%`);
      touchJoystick.classList.toggle('drift-locked', Boolean(locked) && !active);
      touchJoystick.classList.toggle('drift-active', Boolean(active));
      touchJoystick.classList.toggle('drift-left', Boolean(active) && dir < 0);
      touchJoystick.classList.toggle('drift-right', Boolean(active) && dir > 0);
    },
  };
}
