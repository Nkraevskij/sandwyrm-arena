/**
 * YouTube Playables SDK v1 wrapper for Sandwyrm.io:
 * - Official SDK script (https://www.youtube.com/game_api/v1) is injected ONLY in the YouTube build.
 * - Provides safe no-op / localStorage fallbacks when running locally or offline.
 * - Handles:
 *     * ytgame.game.firstFrameReady()  (immediately after first rendered frame)
 *     * ytgame.game.gameReady()        (when start menu is interactive)
 *     * ytgame.system.onPause / onResume (pauses simulation & mutes audio)
 *     * ytgame.system.isAudioEnabled() & onAudioEnabledChange (syncs host mute state)
 *     * ytgame.engagement.sendScore({ value }) (integer best-score reporting)
 *     * ytgame.game.saveData / loadData with localStorage fallback
 */

const YT_SAVE_KEY = 'sandwyrm_yt_save_v1';

let sdkInitialized = false;
let firstFrameSent = false;
let gameReadySent = false;
let hostAudioEnabled = true;
let lastSentScore = 0;

const lifecycleLog = {
  firstFrameReadyCount: 0,
  gameReadyCount: 0,
  pauseCount: 0,
  resumeCount: 0,
  lastScoreSent: 0,
  saveCount: 0,
  loadCount: 0,
};

function getYT() {
  return typeof window !== 'undefined' && window.ytgame ? window.ytgame : null;
}

export function isInYouTubePlayables() {
  const yt = getYT();
  return Boolean(yt && (yt.game || yt.system || yt.engagement));
}

export function isYouTubeAudioEnabled() {
  const yt = getYT();
  try {
    if (yt?.system && typeof yt.system.isAudioEnabled === 'function') {
      return Boolean(yt.system.isAudioEnabled());
    }
  } catch {}
  return hostAudioEnabled;
}

export function initYouTubeSDK({ onHostMuteChange, onPause, onResume } = {}) {
  if (sdkInitialized) return isInYouTubePlayables();
  sdkInitialized = true;

  const yt = getYT();
  if (!yt?.system) {
    hostAudioEnabled = true;
    return false;
  }

  try {
    if (typeof yt.system.isAudioEnabled === 'function') {
      hostAudioEnabled = Boolean(yt.system.isAudioEnabled());
      onHostMuteChange?.(!hostAudioEnabled);
    }
  } catch {}

  try {
    if (typeof yt.system.onAudioEnabledChange === 'function') {
      yt.system.onAudioEnabledChange((enabled) => {
        hostAudioEnabled = Boolean(enabled);
        onHostMuteChange?.(!hostAudioEnabled);
      });
    }
  } catch {}

  try {
    if (typeof yt.system.onPause === 'function') {
      yt.system.onPause(() => {
        lifecycleLog.pauseCount++;
        onPause?.();
      });
    }
  } catch {}

  try {
    if (typeof yt.system.onResume === 'function') {
      yt.system.onResume(() => {
        lifecycleLog.resumeCount++;
        onResume?.();
      });
    }
  } catch {}

  return true;
}

export function signalFirstFrameReady() {
  if (firstFrameSent) return;
  firstFrameSent = true;
  lifecycleLog.firstFrameReadyCount++;
  try {
    const yt = getYT();
    if (yt?.game && typeof yt.game.firstFrameReady === 'function') {
      yt.game.firstFrameReady();
    }
  } catch {}
}

export function signalGameReady() {
  if (gameReadySent) return;
  gameReadySent = true;
  lifecycleLog.gameReadyCount++;
  try {
    const yt = getYT();
    if (yt?.game && typeof yt.game.gameReady === 'function') {
      yt.game.gameReady();
    }
  } catch {}
}

export function sendScore(value, { force = false } = {}) {
  const score = Math.max(0, Math.round(Number(value) || 0));
  if (score <= 0) return false;
  if (!force && score <= lastSentScore) return false;
  lastSentScore = Math.max(lastSentScore, score);
  lifecycleLog.lastScoreSent = lastSentScore;
  try {
    const yt = getYT();
    if (yt?.engagement && typeof yt.engagement.sendScore === 'function') {
      yt.engagement.sendScore({ value: score });
      return true;
    }
  } catch {}
  return false;
}

export async function saveData(dataObj) {
  lifecycleLog.saveCount++;
  let serialized = '{}';
  try {
    serialized = typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj ?? {});
  } catch {
    return false;
  }

  // Always keep localStorage mirror synced for offline / local testing
  try {
    localStorage.setItem(YT_SAVE_KEY, serialized);
  } catch {}

  try {
    const yt = getYT();
    if (yt?.game && typeof yt.game.saveData === 'function') {
      await yt.game.saveData(serialized);
      return true;
    }
  } catch {}
  return false;
}

export async function loadData() {
  lifecycleLog.loadCount++;
  let raw = '';
  try {
    const yt = getYT();
    if (yt?.game && typeof yt.game.loadData === 'function') {
      const res = await yt.game.loadData();
      if (typeof res === 'string' && res.length > 0) raw = res;
    }
  } catch {}

  if (!raw) {
    try {
      raw = localStorage.getItem(YT_SAVE_KEY) || '';
    } catch {}
  }

  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function getYouTubeStatus() {
  return {
    sdkPresent: isInYouTubePlayables(),
    sdkInitialized,
    firstFrameSent,
    gameReadySent,
    hostAudioEnabled,
    lastSentScore,
    lifecycleLog: { ...lifecycleLog },
  };
}
