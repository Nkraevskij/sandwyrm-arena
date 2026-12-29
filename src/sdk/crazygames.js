/**
 * CrazyGames SDK v3 integration for Sandwyrm Arena:
 * - Safe async initialization with timeout fallback (works seamlessly on CrazyGames, Netlify & localhost)
 * - Deduplicated loadingStart/loadingStop & gameplayStart/gameplayStop lifecycle signals
 * - happytime() celebration hook for giant kills, #1 rank & personal best records
 * - Midgame ads via requestAd('midgame') with mandatory audio mute + simulation pause callbacks
 * - Host settings muteAudio listener + iframe environment detection (for Fullscreen button handling)
 */

let sdkReady = false;
let initPromise = null;
let gameplayActive = false;
let loadingActive = false;
let lastHappytimeMs = 0;

function getSDK() {
  return typeof window !== 'undefined' ? window.CrazyGames?.SDK || null : null;
}

export function isInCrazyGamesIframe() {
  if (typeof window === 'undefined') return false;
  try {
    const sdk = getSDK();
    if (sdk?.environment === 'crazygames') return true;
    const inFrame = window.self !== window.top;
    if (!inFrame) return false;
    const ref = (document.referrer || '').toLowerCase();
    if (ref.includes('crazygames')) return true;
    if (window.location.ancestorOrigins) {
      for (let i = 0; i < window.location.ancestorOrigins.length; i++) {
        if ((window.location.ancestorOrigins[i] || '').toLowerCase().includes('crazygames')) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export async function initCrazyGamesSDK({ onHostMuteChange } = {}) {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const sdk = getSDK();
    if (!sdk || typeof sdk.init !== 'function') {
      sdkReady = false;
      return false;
    }
    try {
      await Promise.race([
        sdk.init(),
        new Promise((resolve) => setTimeout(resolve, 3500)),
      ]);
      sdkReady = true;

      if (onHostMuteChange && sdk.game) {
        try {
          if (sdk.game.settings && typeof sdk.game.settings.muteAudio === 'boolean') {
            onHostMuteChange(Boolean(sdk.game.settings.muteAudio));
          }
          if (typeof sdk.game.addSettingsChangeListener === 'function') {
            sdk.game.addSettingsChangeListener((newSettings) => {
              if (newSettings && typeof newSettings.muteAudio === 'boolean') {
                onHostMuteChange(Boolean(newSettings.muteAudio));
              }
            });
          }
        } catch {}
      }
      return true;
    } catch {
      sdkReady = false;
      return false;
    }
  })();
  return initPromise;
}

export function onLoadingStart() {
  if (loadingActive) return;
  loadingActive = true;
  try {
    const sdk = getSDK();
    if (sdkReady && sdk?.game?.loadingStart) sdk.game.loadingStart();
  } catch {}
}

export function onLoadingStop() {
  if (!loadingActive) return;
  loadingActive = false;
  try {
    const sdk = getSDK();
    if (sdkReady && sdk?.game?.loadingStop) sdk.game.loadingStop();
  } catch {}
}

export function onGameplayStart() {
  if (gameplayActive) return;
  gameplayActive = true;
  try {
    const sdk = getSDK();
    if (sdkReady && sdk?.game?.gameplayStart) sdk.game.gameplayStart();
  } catch {}
}

export function onGameplayStop() {
  if (!gameplayActive) return;
  gameplayActive = false;
  try {
    const sdk = getSDK();
    if (sdkReady && sdk?.game?.gameplayStop) sdk.game.gameplayStop();
  } catch {}
}

export function onHappytime() {
  const now = performance.now();
  if (now - lastHappytimeMs < 4000) return;
  lastHappytimeMs = now;
  try {
    const sdk = getSDK();
    if (sdkReady && sdk?.game?.happytime) sdk.game.happytime();
  } catch {}
}

/**
 * Requests a CrazyGames midgame ad with mandatory mute & pause lifecycle guarantees.
 * Resolves cleanly whether an ad plays, errors, or SDK is running outside CrazyGames.
 */
export function requestMidgameAd({ onAdStart, onAdFinish } = {}) {
  return new Promise((resolve) => {
    const sdk = getSDK();
    if (!sdkReady || !sdk?.ad?.requestAd) {
      resolve(false);
      return;
    }
    let finished = false;
    let started = false;
    const finishOnce = (shown) => {
      if (finished) return;
      finished = true;
      clearTimeout(safetyTimer);
      if (started) {
        try { onAdFinish?.(); } catch {}
      }
      resolve(shown);
    };
    const safetyTimer = setTimeout(() => finishOnce(false), 8000);
    try {
      sdk.ad.requestAd('midgame', {
        adStarted: () => {
          if (finished) return;
          started = true;
          clearTimeout(safetyTimer);
          onGameplayStop();
          try { onAdStart?.(); } catch {}
        },
        adFinished: () => finishOnce(true),
        adError: () => finishOnce(false),
      });
    } catch {
      finishOnce(false);
    }
  });
}

export function getCrazyGamesStatus() {
  const sdk = getSDK();
  return {
    sdkPresent: Boolean(sdk),
    sdkReady,
    environment: sdk?.environment || 'local',
    inCrazyGamesIframe: isInCrazyGamesIframe(),
    gameplayActive,
    loadingActive,
  };
}
