// CINE state of a viewport slot, kept as the `cine` entry of viewportSpecificData[viewportIndex].
//
//   isOpen          whether the slot's CINE toolbar is shown
//   isPlaying       whether the slot plays; never true while the toolbar is closed
//   cineFrameRate   the slider value (2D: frames per second; GLB: speed x 60)
//   animationIndex  GLB only: the selected animation, by its index in the file
//
// Each slot has its own entry. Placing another series in a slot removes it (viewports reducer).

export const CINE_DEFAULTS = Object.freeze({ isOpen: false, isPlaying: false });

// The slider of the toolbar: frame rate (2D) or speed x 60 (GLB)
export const CINE_RATE_RANGE = Object.freeze({ min: 1, max: 90, step: 1 });

export const DEFAULT_FRAME_RATE = 24;

// Slider value at which a GLB animation plays in real time
export const REAL_TIME_RATE = 60;

/** The slot's CINE state after `patch`: a closed toolbar does not play */
export function nextCine(current, patch) {
  const next = { ...CINE_DEFAULTS, ...(current || {}), ...(patch || {}) };
  if (!next.isOpen) {
    next.isPlaying = false;
  }
  return next;
}

/** Whether `data` places another series in a slot holding `slot` */
export function placesAnotherSeries(slot, data) {
  return Boolean(
    slot && data && data.displaySetInstanceUID && slot.displaySetInstanceUID
    && data.displaySetInstanceUID !== slot.displaySetInstanceUID
  );
}

/** The CINE state of a slot (the defaults when it has none) */
export function getViewportCine(state, viewportIndex) {
  const slot = state && state.viewports && state.viewports.viewportSpecificData
    ? state.viewports.viewportSpecificData[viewportIndex] : undefined;
  return (slot && slot.cine) || CINE_DEFAULTS;
}

/** Readout of a 2D frame rate: '24.0 fps', or with the unit of the user's language */
export function formatFrameRate(frameRate, unit = 'fps') {
  return `${Number(frameRate).toFixed(1)} ${unit}`;
}

/**
 * Readout of a GLB speed as a multiplier of real time: the slider value divided by 60, with two
 * decimals and one trailing zero dropped ('0.5x', '1.0x', '0.02x', '0.85x').
 */
export function formatSpeed(rate, realTimeRate = REAL_TIME_RATE) {
  let text = (Number(rate) / realTimeRate).toFixed(2);
  if (text.endsWith('0')) {
    text = text.slice(0, -1);
  }
  return `${text}x`;
}
