/**
 * Keyboard-only (PC) & on-screen button-only (Mobile) steering controller:
 * - PC: A/D or ArrowLeft/ArrowRight steer at capped turn speed; Space Surge, Shift Drift, S Dive, C Camera.
 *       If no key is held, the worm drives straight (ZERO mouse steering!).
 * - Mobile: ONLY the dedicated on-screen steer slider & action buttons steer (ZERO canvas touch-drag steering!).
 */
export function createInputController(canvas, onToggleCamera) {
  const keys = {
    left: false,
    right: false,
    surge: false,
    dive: false,
    drift: false,
  };

  let mobileSliderSteer = 0;
  let mobileSliderActive = false;
  let mobileSurgeHeld = false;
  let mobileDiveHeld = false;
  let mobileDriftDir = 0; // -1 = left drift, 0 = off, +1 = right drift
  let enabled = false;

  const DEADZONE = 0.05;

  function onKeyDown(e) {
    const code = e.code;
    if (code === 'KeyA' || code === 'ArrowLeft') {
      keys.left = true;
    } else if (code === 'KeyD' || code === 'ArrowRight') {
      keys.right = true;
    } else if (code === 'Space') {
      keys.surge = true;
      e.preventDefault();
    } else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'KeyQ') {
      keys.drift = true;
    } else if (code === 'KeyS' || code === 'ArrowDown' || code === 'KeyE') {
      keys.dive = true;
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
    mobileSliderSteer = 0;
    mobileSliderActive = false;
    mobileSurgeHeld = false;
    mobileDiveHeld = false;
    mobileDriftDir = 0;
  }

  canvas.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown, { passive: false });
  window.addEventListener('keyup', onKeyUp, { passive: true });
  window.addEventListener('blur', onBlur);

  return {
    /**
     * Returns steering command from keyboard (PC) or dedicated on-screen mobile buttons ONLY.
     * When nothing is pressed, returns 0 so the worm drives straight!
     */
    getSteerCommand() {
      if (!enabled) return { mode: 'rate', value: 0 };

      const kb = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
      if (kb !== 0) {
        return { mode: 'rate', value: kb };
      }

      // Split mobile Drift pill [↶ Drift | ↷ Drift] steers strongly in the chosen carve direction!
      if (mobileDriftDir !== 0) {
        return { mode: 'rate', value: mobileDriftDir };
      }

      // Dedicated mobile horizontal steering slider pill
      if (mobileSliderActive) {
        const v = Math.abs(mobileSliderSteer) < DEADZONE ? 0 : mobileSliderSteer;
        return { mode: 'rate', value: v };
      }

      return { mode: 'rate', value: 0 };
    },

    setMouseNdc() {},
    clearMouse() {},

    isSurging() {
      return keys.surge || mobileSurgeHeld;
    },

    isDiving() {
      return keys.dive || mobileDiveHeld;
    },

    isDrifting() {
      return keys.drift || mobileDriftDir !== 0;
    },

    setMobileSurge(held) {
      mobileSurgeHeld = Boolean(held);
    },

    setMobileDive(held) {
      mobileDiveHeld = Boolean(held);
    },

    setMobileDrift(dir) {
      mobileDriftDir = dir > 0 ? 1 : dir < 0 ? -1 : 0;
    },

    setMobileSteer(val, active) {
      mobileSliderActive = Boolean(active);
      mobileSliderSteer = active ? Math.max(-1, Math.min(1, val)) : 0;
    },

    getTouchSteer() {
      return mobileSliderActive ? mobileSliderSteer : 0;
    },

    setEnabled(val) {
      enabled = Boolean(val);
      if (!enabled) {
        keys.left = false;
        keys.right = false;
        keys.surge = false;
        keys.dive = false;
        keys.drift = false;
        mobileSurgeHeld = false;
        mobileDiveHeld = false;
        mobileDriftDir = 0;
        mobileSliderSteer = 0;
        mobileSliderActive = false;
      }
    },

    isEnabled() {
      return enabled;
    },

    getPointer() {
      return { x: 0, y: 0, active: false };
    },

    dispose() {
      canvas.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    },
  };
}
