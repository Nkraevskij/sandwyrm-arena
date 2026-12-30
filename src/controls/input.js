/**
 * Dual Mouse (slither.io style) + Keyboard (PC) & on-screen button-only (Mobile) steering controller:
 * - PC Mouse: horizontal offset from SCREEN CENTER steers smoothly (never flips 180 deg when camera turns!).
 *   Hold LMB for Surge, RMB for Drift.
 * - PC Keyboard: A/D or Arrows override mouse instantly; Space Surge, Shift Drift, S Dive, C Camera.
 * - Mobile: ONLY the dedicated on-screen steer slider & action buttons steer (ZERO canvas drag).
 */
export function createInputController(canvas, onToggleCamera) {
  const keys = {
    left: false,
    right: false,
    surge: false,
    dive: false,
    drift: false,
  };

  let pointerActive = false;
  let screenOffsetX = 0; // [-1, 1] relative to screen center
  let screenOffsetY = 0; // [-1, 1] (+1 top, -1 bottom)
  let leftMouseSurge = false;
  let rightMouseDrift = false;
  let controlMode = 'keyboard'; // 'mouse' | 'keyboard' | 'touch'

  let mobileSteerX = 0;
  let mobileSteerY = 0;
  let mobileSteerActive = false;
  let lastMobileTurnDir = 1; // remembers last steer side for solo DRIFT tap (+1 default right)
  let mobileSurgeHeld = false;
  let mobileDiveHeld = false;
  let mobileDriftHeld = false;
  let enabled = false;

  const DEADZONE = 0.06;

  function triggerHaptic(ms) {
    try {
      if (controlMode !== 'touch') return;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(ms);
      }
    } catch {}
  }

  function onMouseMove(e) {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    screenOffsetX = Math.max(-1, Math.min(1, (e.clientX / w) * 2 - 1));
    screenOffsetY = Math.max(-1, Math.min(1, -(e.clientY / h) * 2 + 1));
    pointerActive = true;
    controlMode = 'mouse';
  }

  function onMouseLeave() {
    pointerActive = false;
    screenOffsetX = 0;
    screenOffsetY = 0;
    leftMouseSurge = false;
    rightMouseDrift = false;
  }

  function onMouseDown(e) {
    if (!enabled) return;
    if (e.target !== canvas) return;
    if (e.button === 0) leftMouseSurge = true;
    else if (e.button === 2) rightMouseDrift = true;
  }

  function onMouseUp(e) {
    if (e.button === 0) leftMouseSurge = false;
    else if (e.button === 2) rightMouseDrift = false;
  }

  function onKeyDown(e) {
    const code = e.code;
    if (code === 'KeyA' || code === 'ArrowLeft') {
      keys.left = true;
      controlMode = 'keyboard';
    } else if (code === 'KeyD' || code === 'ArrowRight') {
      keys.right = true;
      controlMode = 'keyboard';
    } else if (code === 'Space') {
      keys.surge = true;
      controlMode = 'keyboard';
      e.preventDefault();
    } else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'KeyQ') {
      keys.drift = true;
      controlMode = 'keyboard';
    } else if (code === 'KeyS' || code === 'ArrowDown' || code === 'KeyE') {
      keys.dive = true;
      controlMode = 'keyboard';
    } else if (code === 'KeyC' && !e.repeat) {
      if (onToggleCamera) onToggleCamera();
    }
  }

  function onKeyUp(e) {
    const code = e.code;
    if (code === 'KeyA' || code === 'ArrowLeft') {
      keys.left = false;
    } else if (code === 'KeyD' || code === 'ArrowRight') {
      keys.right = false;
    } else if (code === 'Space') {
      keys.surge = false;
    } else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'KeyQ') {
      keys.drift = false;
    } else if (code === 'KeyS' || code === 'ArrowDown' || code === 'KeyE') {
      keys.dive = false;
    }
  }

  function onContextMenu(e) {
    if (enabled) e.preventDefault();
  }

  function onBlur() {
    keys.left = false;
    keys.right = false;
    keys.surge = false;
    keys.dive = false;
    keys.drift = false;
    pointerActive = false;
    screenOffsetX = 0;
    screenOffsetY = 0;
    leftMouseSurge = false;
    rightMouseDrift = false;
    mobileSteerX = 0;
    mobileSteerY = 0;
    mobileSteerActive = false;
    mobileSurgeHeld = false;
    mobileDiveHeld = false;
    mobileDriftHeld = false;
  }

  window.addEventListener('mousemove', onMouseMove, { passive: true });
  window.addEventListener('mouseleave', onMouseLeave, { passive: true });
  window.addEventListener('mousedown', onMouseDown, { passive: true });
  window.addEventListener('mouseup', onMouseUp, { passive: true });
  canvas.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown, { passive: false });
  window.addEventListener('keyup', onKeyUp, { passive: true });
  window.addEventListener('blur', onBlur);

  return {
    /**
     * Returns steering command from keyboard, mobile buttons, or screen-center mouse.
     */
    getSteerCommand() {
      if (!enabled) return { mode: 'rate', value: 0 };

      const kb = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
      if (kb !== 0) {
        controlMode = 'keyboard';
        return { mode: 'rate', value: kb };
      }

      // Floating mobile joystick (supports horizontal steering in close/chase & 360-deg vector in Overhead)
      if (mobileSteerActive) {
        controlMode = 'touch';
        return { mode: 'touchVec', x: mobileSteerX, y: mobileSteerY, drifting: mobileDriftHeld };
      }

      // Solo mobile DRIFT button (no joystick held): carve smoothly along last steering direction (or right)
      if (mobileDriftHeld) {
        controlMode = 'touch';
        return { mode: 'rate', value: lastMobileTurnDir };
      }

      // Smooth slither.io screen-center mouse steering on desktop
      if (pointerActive && controlMode === 'mouse') {
        const absX = Math.abs(screenOffsetX);
        if (absX < DEADZONE) return { mode: 'targetOffset', value: 0 };
        const norm = (absX - DEADZONE) / (1.0 - DEADZONE);
        const curved = Math.sign(screenOffsetX) * norm * (0.65 + 0.35 * norm);
        return { mode: 'targetOffset', value: curved };
      }

      return { mode: 'rate', value: 0 };
    },

    setMouseNdc(x = 0, y = 0) {
      screenOffsetX = Math.max(-1, Math.min(1, x));
      screenOffsetY = Math.max(-1, Math.min(1, y));
      pointerActive = true;
      controlMode = 'mouse';
    },

    clearMouse() {
      pointerActive = false;
      screenOffsetX = 0;
      screenOffsetY = 0;
    },

    isSurging() {
      return keys.surge || leftMouseSurge || mobileSurgeHeld;
    },

    isDiving() {
      return keys.dive || mobileDiveHeld;
    },

    isDrifting() {
      return keys.drift || rightMouseDrift || mobileDriftHeld;
    },

    setMobileSurge(held) {
      mobileSurgeHeld = Boolean(held);
      if (mobileSurgeHeld) controlMode = 'touch';
    },

    setMobileDive(held) {
      mobileDiveHeld = Boolean(held);
      if (mobileDiveHeld) controlMode = 'touch';
    },

    setMobileDrift(held) {
      if (typeof held === 'number') {
        if (held !== 0) {
          lastMobileTurnDir = held > 0 ? 1 : -1;
          mobileDriftHeld = true;
          controlMode = 'touch';
        } else {
          mobileDriftHeld = false;
        }
        return;
      }
      mobileDriftHeld = Boolean(held);
      if (mobileDriftHeld) controlMode = 'touch';
    },

    setMobileSteer(val, active) {
      mobileSteerActive = Boolean(active);
      mobileSteerX = active ? Math.max(-1, Math.min(1, val)) : 0;
      mobileSteerY = 0;
      if (active) {
        controlMode = 'touch';
        if (Math.abs(mobileSteerX) > 0.14) lastMobileTurnDir = mobileSteerX > 0 ? 1 : -1;
      }
    },

    setMobileSteerVec(x, y, active) {
      mobileSteerActive = Boolean(active);
      if (active) {
        controlMode = 'touch';
        mobileSteerX = Math.max(-1, Math.min(1, x));
        mobileSteerY = Math.max(-1, Math.min(1, y));
        if (Math.abs(mobileSteerX) > 0.14) lastMobileTurnDir = mobileSteerX > 0 ? 1 : -1;
      } else {
        mobileSteerX = 0;
        mobileSteerY = 0;
      }
    },

    getTouchSteer() {
      return mobileSteerActive ? mobileSteerX : 0;
    },

    haptic(ms = 10) {
      triggerHaptic(ms);
    },

    isTouchMode() {
      return controlMode === 'touch';
    },

    setEnabled(val) {
      enabled = Boolean(val);
      if (!enabled) {
        keys.left = false;
        keys.right = false;
        keys.surge = false;
        keys.dive = false;
        keys.drift = false;
        leftMouseSurge = false;
        rightMouseDrift = false;
        mobileSurgeHeld = false;
        mobileDiveHeld = false;
        mobileDriftHeld = false;
        mobileSteerX = 0;
        mobileSteerY = 0;
        mobileSteerActive = false;
      }
    },

    isEnabled() {
      return enabled;
    },

    getPointer() {
      return { x: screenOffsetX, y: screenOffsetY, active: pointerActive, mode: controlMode };
    },

    dispose() {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseleave', onMouseLeave);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    },
  };
}
