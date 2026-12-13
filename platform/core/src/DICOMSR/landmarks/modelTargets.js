// Models a landmark set is placed on. A view that draws sets on 3D models (the M3D viewer) publishes,
// for each set it places, the models that qualify; `placementOf` then counts the set as placed for
// that view even when no loaded image series shares its frame. Placement on image series is
// unaffected. A view publishes again whenever its models, documents or decisions change, and
// withdraws when it goes. Sets are matched by identity: the entries of the landmark set store.

const views = new Map();
const listeners = new Set();

function notify() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch (error) {
      // A failing listener must not stop the others
    }
  });
}

/** Listen for changes to the published targets; returns { unsubscribe } */
function subscribeModelTargets(listener) {
  listeners.add(listener);
  return { unsubscribe: () => listeners.delete(listener) };
}

const describe = targets => JSON.stringify([...targets.entries()].map(([set, target]) => [
  set.trackingUid, (target.models || []).map(model => model.sopInstanceUID), target.notes || [],
]));

/**
 * Publish the sets a view places on its models.
 *
 * @param {string} viewId - unique to the view
 * @param {object} view
 * @param {number} [view.viewportIndex] - the viewport the view is in
 * @param {Map<object, { models: object[], notes?: string[] }>} view.targets - by set (store entry `set`):
 *   the models it is placed on ({ sopInstanceUID, label }) and what the view could not check
 */
function setModelTargets(viewId, { viewportIndex, targets }) {
  const next = { viewportIndex, targets: new Map(targets || []) };
  const previous = views.get(viewId);
  if (previous && previous.viewportIndex === viewportIndex && describe(previous.targets) === describe(next.targets)) {
    views.set(viewId, next);
    return;
  }
  views.set(viewId, next);
  notify();
}

/** Withdraw a view's targets */
function clearModelTargets(viewId) {
  if (views.delete(viewId)) {
    notify();
  }
}

/** Withdraw every view's targets */
function clearAllModelTargets() {
  if (views.size) {
    views.clear();
    notify();
  }
}

/**
 * The views a set is placed on models in: [{ viewId, viewportIndex, models, notes }]
 *
 * @param {object} set - a store entry's set
 */
function modelTargetsOf(set) {
  const found = [];
  views.forEach(({ viewportIndex, targets }, viewId) => {
    const target = set && targets.get(set);
    if (target && target.models && target.models.length) {
      found.push({ viewId, viewportIndex, models: target.models, notes: target.notes || [] });
    }
  });
  return found;
}

export { clearAllModelTargets, clearModelTargets, modelTargetsOf, setModelTargets, subscribeModelTargets };
