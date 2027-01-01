/**
 * Playgama Bridge SDK v2 integration for Sandwyrm.io:
 * - Official script (https://bridge.playgama.com/v2/stable/playgama-bridge.js) is injected ONLY in the Playgama build.
 * - Safe no-op / localStorage fallbacks when running locally, offline, or without window.bridge.
 * - Handles:
 *     * bridge.initialize() (with timeout guard so startup never hangs)
 *     * bridge.platform.sendMessage('game_ready' | 'gameplay_started' | 'gameplay_stopped')
 *     * bridge.advertisement.showInterstitial() with INTERSTITIAL_STATE_CHANGED pause/mute lifecycle
 *     * bridge.platform.on(AUDIO_STATE_CHANGED | PAUSE_STATE_CHANGED | VISIBILITY_STATE_CHANGED)
 *       plus safe fallback to bridge.game.* (v1 compatibility) and document.visibilitychange
 *     * bridge.storage.get / set / flush with localStorage fallback
 */

const PLAYGAMA_SAVE_KEY = 'sandwyrm_playgama_save_v1';

const FALLBACK_EVENTS = {
  INTERSTITIAL_STATE_CHANGED: 'interstitial_state_changed',
  AUDIO_STATE_CHANGED: 'audio_state_changed',
  PAUSE_STATE_CHANGED: 'pause_state_changed',
  VISIBILITY_STATE_CHANGED: 'visibility_state_changed',
};

const FALLBACK_INTERSTITIAL_STATE = {
  LOADING: 'loading',
  OPENED: 'opened',
  CLOSED: 'closed',
  FAILED: 'failed',
};

const FALLBACK_VISIBILITY_STATE = {
  VISIBLE: 'visible',
  HIDDEN: 'hidden',
};

const FALLBACK_PLATFORM_MESSAGE = {
  GAME_READY: 'game_ready',
  GAMEPLAY_STARTED: 'gameplay_started',
  GAMEPLAY_STOPPED: 'gameplay_stopped',
};

let initPromise = null;
let sdkReady = false;
let listenersBound = false;
let gameReadySent = false;
let gameplayActive = false;
let hostAudioEnabled = true;
let hostPaused = false;
let adShowing = false;
let activeAdCallbacks = null;
let activeAdFinishFn = null;

const lifecycleLog = {
  initOk: false,
  gameReadyCount: 0,
  gameplayStartedCount: 0,
  gameplayStoppedCount: 0,
  interstitialAttempts: 0,
  interstitialOpenedCount: 0,
  interstitialClosedCount: 0,
  interstitialFailedCount: 0,
  pauseCount: 0,
  resumeCount: 0,
  saveCount: 0,
  loadCount: 0,
  lastInterstitialState: 'idle',
};

function getBridge() {
  if (typeof window === 'undefined') return null;
  return window.bridge || window.playgamaBridge || null;
}

function getEvents(b) {
  return b?.EVENT_NAME || FALLBACK_EVENTS;
}

function getInterstitialStates(b) {
  return b?.INTERSTITIAL_STATE || FALLBACK_INTERSTITIAL_STATE;
}

function getVisibilityStates(b) {
  return b?.VISIBILITY_STATE || FALLBACK_VISIBILITY_STATE;
}

function getPlatformMessages(b) {
  return b?.PLATFORM_MESSAGE || FALLBACK_PLATFORM_MESSAGE;
}

export function isInPlaygamaIframe() {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function isPlaygamaReady() {
  return sdkReady;
}

export function isPlaygamaAudioEnabled() {
  return hostAudioEnabled;
}

function finishActiveAd(reason) {
  if (activeAdFinishFn) {
    const fn = activeAdFinishFn;
    activeAdFinishFn = null;
    fn(reason);
  }
}

function bindBridgeListeners(b, { onHostMuteChange, onPause, onResume }) {
  if (listenersBound) return;
  listenersBound = true;

  const EVENTS = getEvents(b);
  const AD_STATES = getInterstitialStates(b);
  const VIS = getVisibilityStates(b);

  if (b?.platform) {
    try {
      if (typeof b.platform.isAudioEnabled === 'boolean') {
        hostAudioEnabled = b.platform.isAudioEnabled;
        onHostMuteChange?.(!hostAudioEnabled);
      }
    } catch {}

    try {
      if (typeof b.platform.isPaused === 'boolean') {
        hostPaused = b.platform.isPaused;
        if (hostPaused) {
          lifecycleLog.pauseCount++;
          onPause?.('platform-init');
        }
      }
    } catch {}

    if (typeof b.platform.on === 'function') {
      try {
        b.platform.on(EVENTS.AUDIO_STATE_CHANGED, (isEnabled) => {
          hostAudioEnabled = Boolean(isEnabled);
          onHostMuteChange?.(!hostAudioEnabled);
        });
      } catch {}

      try {
        b.platform.on(EVENTS.PAUSE_STATE_CHANGED, (isPaused) => {
          const next = Boolean(isPaused);
          hostPaused = next;
          if (next) {
            lifecycleLog.pauseCount++;
            onPause?.('platform');
          } else {
            lifecycleLog.resumeCount++;
            onResume?.('platform');
          }
        });
      } catch {}

      try {
        b.platform.on(EVENTS.VISIBILITY_STATE_CHANGED, (state) => {
          if (state === VIS.HIDDEN || state === 'hidden') {
            hostPaused = true;
            lifecycleLog.pauseCount++;
            onPause?.('visibility');
          } else if (state === VIS.VISIBLE || state === 'visible') {
            hostPaused = false;
            lifecycleLog.resumeCount++;
            onResume?.('visibility');
          }
        });
      } catch {}
    }
  }

  // Defensive v1 bridge.game compatibility (Bridge v2 keeps visibility on bridge.platform)
  if (b?.game && typeof b.game.on === 'function') {
    try {
      b.game.on(EVENTS.VISIBILITY_STATE_CHANGED, (state) => {
        if (state === VIS.HIDDEN || state === 'hidden') {
          lifecycleLog.pauseCount++;
          onPause?.('game-visibility');
        } else if (state === VIS.VISIBLE || state === 'visible') {
          lifecycleLog.resumeCount++;
          onResume?.('game-visibility');
        }
      });
    } catch {}
  }

  // Always keep a document visibilitychange fallback synced when bridge is absent/offline
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        onHostMuteChange?.(true);
        lifecycleLog.pauseCount++;
        onPause?.('document-hidden');
      } else {
        onHostMuteChange?.(!hostAudioEnabled);
        if (!hostPaused && !adShowing) {
          lifecycleLog.resumeCount++;
          onResume?.('document-visible');
        }
      }
    });
  }

  if (b?.advertisement && typeof b.advertisement.on === 'function') {
    try {
      b.advertisement.on(EVENTS.INTERSTITIAL_STATE_CHANGED, (state) => {
        const s = String(state || '');
        lifecycleLog.lastInterstitialState = s;

        if (s === AD_STATES.LOADING || s === 'loading') {
          adShowing = true;
          activeAdCallbacks?.onAdStart?.('loading');
          onPause?.('interstitial');
          onHostMuteChange?.(true);
        } else if (s === AD_STATES.OPENED || s === 'opened') {
          adShowing = true;
          lifecycleLog.interstitialOpenedCount++;
          activeAdCallbacks?.onAdStart?.('opened');
          onPause?.('interstitial');
          onHostMuteChange?.(true);
        } else if (s === AD_STATES.CLOSED || s === 'closed') {
          adShowing = false;
          lifecycleLog.interstitialClosedCount++;
          onHostMuteChange?.(!hostAudioEnabled);
          if (!hostPaused) onResume?.('interstitial');
          finishActiveAd('closed');
        } else if (s === AD_STATES.FAILED || s === 'failed') {
          adShowing = false;
          lifecycleLog.interstitialFailedCount++;
          onHostMuteChange?.(!hostAudioEnabled);
          if (!hostPaused) onResume?.('interstitial');
          finishActiveAd('failed');
        }
      });
    } catch {}
  }
}

export async function initPlaygamaSDK({ onHostMuteChange, onPause, onResume } = {}) {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const b = getBridge();
    if (!b || typeof b.initialize !== 'function') {
      sdkReady = false;
      bindBridgeListeners(null, { onHostMuteChange, onPause, onResume });
      return false;
    }

    try {
      await Promise.race([
        b.initialize(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Playgama init timeout')), 4500)),
      ]);
      sdkReady = true;
      lifecycleLog.initOk = true;
      bindBridgeListeners(b, { onHostMuteChange, onPause, onResume });
      return true;
    } catch {
      sdkReady = false;
      bindBridgeListeners(null, { onHostMuteChange, onPause, onResume });
      return false;
    }
  })();
  return initPromise;
}

export function onGameReady() {
  if (gameReadySent) return;
  gameReadySent = true;
  lifecycleLog.gameReadyCount++;
  const b = getBridge();
  if (!sdkReady || !b?.platform || typeof b.platform.sendMessage !== 'function') return;
  try {
    const msg = getPlatformMessages(b).GAME_READY;
    const res = b.platform.sendMessage(msg);
    if (res && typeof res.catch === 'function') res.catch(() => {});
  } catch {}
}

export function onGameplayStart() {
  if (gameplayActive) return;
  gameplayActive = true;
  lifecycleLog.gameplayStartedCount++;
  const b = getBridge();
  if (!sdkReady || !b?.platform || typeof b.platform.sendMessage !== 'function') return;
  try {
    const msg = getPlatformMessages(b).GAMEPLAY_STARTED;
    const res = b.platform.sendMessage(msg);
    if (res && typeof res.catch === 'function') res.catch(() => {});
  } catch {}
}

export function onGameplayStop() {
  if (!gameplayActive) return;
  gameplayActive = false;
  lifecycleLog.gameplayStoppedCount++;
  const b = getBridge();
  if (!sdkReady || !b?.platform || typeof b.platform.sendMessage !== 'function') return;
  try {
    const msg = getPlatformMessages(b).GAMEPLAY_STOPPED;
    const res = b.platform.sendMessage(msg);
    if (res && typeof res.catch === 'function') res.catch(() => {});
  } catch {}
}

export function showInterstitial({ placement = 'game_over', onAdStart, onAdFinish, timeoutMs = 20000 } = {}) {
  const b = getBridge();
  if (!sdkReady || !b?.advertisement || typeof b.advertisement.showInterstitial !== 'function') {
    return Promise.resolve(false);
  }
  if (b.advertisement.isInterstitialSupported === false) {
    return Promise.resolve(false);
  }
  if (adShowing) {
    return Promise.resolve(false);
  }

  lifecycleLog.interstitialAttempts++;

  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    let timer = null;

    const notifyStart = () => {
      if (started) return;
      started = true;
      onAdStart?.();
    };

    const done = (shown) => {
      if (settled) return;
      settled = true;
      adShowing = false;
      activeAdCallbacks = null;
      activeAdFinishFn = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (started) {
        onAdFinish?.(shown);
      }
      resolve(Boolean(shown));
    };

    activeAdCallbacks = { onAdStart: notifyStart };
    activeAdFinishFn = (reason) => done(reason === 'closed');

    timer = setTimeout(() => done(false), timeoutMs);

    try {
      notifyStart();
      adShowing = true;
      b.advertisement.showInterstitial(placement);
    } catch {
      lifecycleLog.interstitialFailedCount++;
      done(false);
    }
  });
}

export async function savePlaygamaData(dataObj) {
  lifecycleLog.saveCount++;
  let serialized = '{}';
  try {
    serialized = typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj ?? {});
  } catch {
    return false;
  }

  // Always mirror into localStorage for offline / local testing
  try {
    localStorage.setItem(PLAYGAMA_SAVE_KEY, serialized);
  } catch {}

  const b = getBridge();
  if (!sdkReady || !b?.storage || typeof b.storage.set !== 'function') {
    return false;
  }

  try {
    await b.storage.set(PLAYGAMA_SAVE_KEY, serialized);
    if (typeof b.storage.flush === 'function') {
      await b.storage.flush();
    }
    return true;
  } catch {
    return false;
  }
}

export async function loadPlaygamaData() {
  lifecycleLog.loadCount++;
  let raw = null;
  const b = getBridge();

  if (sdkReady && b?.storage && typeof b.storage.get === 'function') {
    try {
      const res = await b.storage.get(PLAYGAMA_SAVE_KEY);
      if (res !== null && res !== undefined && res !== '') {
        raw = res;
      }
    } catch {}
  }

  if (raw === null) {
    try {
      const local = localStorage.getItem(PLAYGAMA_SAVE_KEY);
      if (local) raw = local;
    } catch {}
  }

  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function getPlaygamaStatus() {
  const b = getBridge();
  return {
    sdkPresent: Boolean(b),
    sdkReady,
    platformId: b?.platform?.id || null,
    gameReadySent,
    gameplayActive,
    hostAudioEnabled,
    hostPaused,
    adShowing,
    interstitialSupported: Boolean(b?.advertisement?.isInterstitialSupported),
    lifecycleLog: { ...lifecycleLog },
  };
}
