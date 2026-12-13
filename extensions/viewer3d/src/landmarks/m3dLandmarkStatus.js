// What each M3D view decided about its models and the landmark sets, for the side panel: the sets
// placed, grouped by the imaging they were placed on, with the models they are placed on. Kept per
// display set and view; the panel shows the active viewport's view of its display set, else the first.

const byDisplaySet = new Map();
const listeners = new Set();

function notify(displaySetInstanceUID) {
  listeners.forEach((listener) => {
    try {
      listener(displaySetInstanceUID);
    } catch (error) {
      // A failing listener must not stop the others
    }
  });
}

/**
 * Record a view's state: { active, overlayEnabled,
 *   sources: [{ key, label, sets: [{ key, label, color, count, shown }],
 *     models: [{ key, label, placed, alignment, shown, warnings }] }] }
 */
function setLandmarkStatus(displaySetInstanceUID, viewId, state) {
  if (!displaySetInstanceUID) {
    return;
  }
  const views = byDisplaySet.get(displaySetInstanceUID) || new Map();
  views.set(viewId, state);
  byDisplaySet.set(displaySetInstanceUID, views);
  notify(displaySetInstanceUID);
}

/** Withdraw a view's state */
function clearLandmarkStatus(displaySetInstanceUID, viewId) {
  const views = byDisplaySet.get(displaySetInstanceUID);
  if (views && views.delete(viewId)) {
    if (!views.size) {
      byDisplaySet.delete(displaySetInstanceUID);
    }
    notify(displaySetInstanceUID);
  }
}

/** The state of the active viewport's view of a display set, else of its first view, or null */
function getLandmarkStatus(displaySetInstanceUID) {
  const views = byDisplaySet.get(displaySetInstanceUID);
  if (!views || !views.size) {
    return null;
  }
  const states = [...views.values()];
  return states.find(state => state.active) || states[0];
}

/** Listen for changes; the listener receives the display set; returns { unsubscribe } */
function subscribeLandmarkStatus(listener) {
  listeners.add(listener);
  return { unsubscribe: () => listeners.delete(listener) };
}

export { clearLandmarkStatus, getLandmarkStatus, setLandmarkStatus, subscribeLandmarkStatus };
