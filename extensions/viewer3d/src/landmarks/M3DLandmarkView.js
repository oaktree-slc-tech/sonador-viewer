// The landmark sets of the session on the models of one M3D view. It decides each set against each
// model (placement/), draws the sets that qualify (threejs/landmarkOverlay.js), tells the Annotations
// panel which sets this view places (core landmarks.setModelTargets), and records the sets placed,
// by the imaging they were placed on, for the side panel (m3dLandmarkStatus.js). It decides again when
// the sets, their visibility, the models, their presentation or the loaded metadata change, and
// follows the current landmark ("Follow selected landmark").
//
// Reads loaded documents and metadata only: no request is made to show a set.

import { Vector3 } from 'three';

import { getM3DInstanceLabel, getM3DInstanceMetadata, getSopInstanceUIDFromGeometryId } from '../m3dCache';
import { describeModel, placeLandmarkSets } from '../placement/landmarkModelPlacement';
import { ALIGNMENT, STATUS } from '../placement/modelEligibility';
import { LandmarkOverlay } from '../threejs/landmarkOverlay';

import { clearLandmarkStatus, setLandmarkStatus } from './m3dLandmarkStatus';
import { numberSourceTwins, setLabelsOf, sourceLabelOf } from './statusLabels';

const REEVALUATE_DELAY = 50;

const NOT_RUN_NOTES = {
  bounds: 'The placement check could not run: the source image geometry is not loaded.',
  incomplete: 'The placement check is incomplete: not every source scan of the model is loaded.',
  'model-bounds': "The placement check could not run: the model's geometry is not available.",
};

/** A geometry's bounds in its own coordinates: { min, max }, or null */
function boundsOf(instance) {
  const geometry = instance && instance.geometry;
  if (!geometry) {
    return null;
  }
  if (!geometry.boundingBox && geometry.computeBoundingBox) {
    geometry.computeBoundingBox();
  }
  const box = geometry.boundingBox;
  return box && !box.isEmpty() ? { min: box.min.toArray(), max: box.max.toArray() } : null;
}

/** Split a marker key `${setKey}::${index}` */
function parseMarkerKey(key) {
  const at = String(key).lastIndexOf('::');
  return at > 0 ? { setKey: key.slice(0, at), index: Number(key.slice(at + 2)) } : null;
}

class M3DLandmarkView {
  /**
   * @param {object} options
   * @param {object} options.api - the M3DModelView API (onCreated)
   * @param {string} options.viewId - unique to the view
   * @param {Function} options.getViewportIndex
   * @param {object} options.displaySet - the M3D display set
   * @param {Function} options.getModels - the view's models: [{ geometryId, instance }]
   * @param {object} options.landmarks - @ohif/core DICOMSR.landmarks
   * @param {object} options.drawing - @ohif/extension-cornerstone utils.landmarkMarkers
   * @param {object} [options.store] - DicomMetadataStore
   * @param {object[]} [options.producerContracts]
   * @param {object} [options.displaySetService] - followed for display sets added and removed
   * @param {Function} [options.isActive] - whether the view's viewport is the active one
   * @param {number} [options.diameter] - the sphere's nominal diameter (mm)
   */
  constructor(options) {
    Object.assign(this, options);
    this.overlayEnabled = true;
    this.modelCache = new Map();
    this.subscriptions = [];
    this.timer = null;
    this.result = { sets: [], models: [] };
  }

  start() {
    const { api, landmarks } = this;
    this.overlay = new LandmarkOverlay({
      scene: api.scene,
      getModelGroup: api.getModelGroup,
      getFitReference: api.getFitReference,
      element: api.container,
      markers: landmarks.markers,
      volumeView: landmarks.volumeView,
      drawing: this.drawing,
      diameter: this.diameter,
      onSelect: key => this.selectMarker(key),
    });
    this.removeFrameListener = api.addFrameListener(camera => this.overlay && this.overlay.frame(camera));

    const later = () => this.schedule();
    this.subscriptions.push(landmarks.subscribe(({ type } = {}) => {
      if (type === landmarks.EVENTS.MODEL_TARGETS_CHANGED) {
        return;
      }
      if (type === landmarks.EVENTS.SELECTION_CHANGED) {
        this.refreshCurrent();
        if (landmarks.getFollowSelectedLandmark && landmarks.getFollowSelectedLandmark()) {
          this.turnToCurrent();
        }
        return;
      }
      later();
    }));
    if (landmarks.subscribeFollowSelectedLandmark) {
      const unsubscribe = landmarks.subscribeFollowSelectedLandmark((on, { hydrated } = {}) => {
        if (on && !hydrated) {
          this.turnToCurrent();
        }
      });
      this.subscriptions.push(typeof unsubscribe === 'function' ? { unsubscribe } : unsubscribe);
    }
    // Metadata arriving, and display sets added or removed, can change a model's lineage and the
    // volumes its check reads
    const subscribeAll = (service, names) => {
      if (service && service.EVENTS && typeof service.subscribe === 'function') {
        names.map(name => service.EVENTS[name]).filter(Boolean)
          .forEach(event => this.subscriptions.push(service.subscribe(event, later)));
      }
    };
    subscribeAll(this.store, ['STUDY_ADDED', 'STUDY_UPDATED', 'SERIES_ADDED', 'SERIES_UPDATED', 'INSTANCES_ADDED', 'INSTANCE_ADDED']);
    subscribeAll(this.displaySetService, ['DISPLAY_SETS_ADDED', 'DISPLAY_SETS_REMOVED', 'DISPLAY_SETS_CHANGED']);
    this.evaluate();
  }

  schedule() {
    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.evaluate();
      }, REEVALUATE_DELAY);
    }
  }

  /**
   * The view's models. The geometry's bounds are kept per mesh; the lineage is read again on every
   * evaluation, since it depends on the metadata the store holds now.
   */
  describeModels() {
    const { series } = this.displaySet;
    return this.getModels().map((model, index) => {
      const key = getSopInstanceUIDFromGeometryId(model.geometryId);
      let cached = this.modelCache.get(model.geometryId);
      if (!cached || cached.instance !== model.instance) {
        cached = { instance: model.instance, bounds: boundsOf(model.instance) };
        this.modelCache.set(model.geometryId, cached);
      }
      const metadata = getM3DInstanceMetadata(series, key) || {};
      return {
        instance: model.instance,
        geometryId: model.geometryId,
        model: describeModel({
          key,
          label: getM3DInstanceLabel(metadata, index + 1),
          metadata,
          bounds: cached.bounds,
          store: this.store,
          producerContracts: this.producerContracts,
        }),
      };
    });
  }

  evaluate() {
    if (!this.overlay) {
      return;
    }
    const { landmarks } = this;
    const described = this.describeModels();
    const geometryIdOf = new Map(described.map(({ model, geometryId }) => [model.key, geometryId]));
    const isModelVisible = (key) => {
      const presentation = this.api.getModelPresentation(geometryIdOf.get(key));
      return Boolean(presentation && presentation.visible);
    };
    this.result = placeLandmarkSets({
      entries: landmarks.getLandmarkSets(),
      models: described.map(({ model }) => model),
      landmarks,
      store: this.store,
      isModelVisible,
    });

    this.overlay.setOccluders(described.filter(({ model }) => isModelVisible(model.key)).map(({ instance }) => instance));
    this.refreshCurrent();
    this.publish(described);
  }

  /** The landmarks to draw, with the current one marked */
  refreshCurrent() {
    if (!this.overlay) {
      return;
    }
    const { landmarks } = this;
    const current = landmarks.getCurrentLandmark();
    const items = [];
    if (this.overlayEnabled) {
      this.result.sets.filter(placed => placed.drawn).forEach(({ entry }) => {
        const { key, set } = entry;
        set.landmarks.forEach((landmark, index) => {
          const colors = landmarks.landmarkColors(set, landmark);
          items.push({
            key: `${key}::${index}`,
            setKey: key,
            index,
            point: landmark.point,
            shape: landmarks.markerShapeOf(landmark),
            name: landmark.name || null,
            line: colors.Line || landmarks.markers.DEFAULT_COLOR,
            text: colors.Text || landmarks.markers.DEFAULT_COLOR,
            current: Boolean(current && current.key === key && current.index === index),
          });
        });
      });
    }
    this.overlay.setLandmarks(items);
  }

  publish(described) {
    const { landmarks } = this;
    const labels = new Map(described.map(({ model }) => [model.key, model.label]));
    const targets = new Map();
    this.result.sets.forEach(({ entry, shownOn, assessments }) => {
      if (!shownOn.length) {
        return;
      }
      const notRun = new Set(assessments.filter(assessment => shownOn.includes(assessment.modelKey)).flatMap(assessment => assessment.notRun));
      targets.set(entry.set, {
        models: shownOn.map(key => ({ sopInstanceUID: key, label: labels.get(key) })),
        notes: [...notRun].map(check => NOT_RUN_NOTES[check]).filter(Boolean),
      });
    });
    landmarks.setModelTargets(this.viewId, { viewportIndex: this.getViewportIndex(), targets });
    this.publishStatus(described);
  }

  /**
   * Record, for the side panel, the sets placed on the models grouped by the imaging they were placed
   * on (their source): each source's sets and the models they are placed on, with the basis of each
   * placement, and the models refused one with the reason. Sets and sources are identified by key;
   * their labels are made distinct for display.
   */
  publishStatus(described = this.describeModels()) {
    const { landmarks, store } = this;
    const entries = new Map(this.result.sets.map(({ entry }) => [entry.key, entry]));
    const labels = setLabelsOf([...entries.values()], { setNameOf: set => landmarks.setNameOf(set), store });
    const visible = new Set(described.filter(({ geometryId }) => {
      const presentation = this.api.getModelPresentation(geometryId);
      return Boolean(presentation && presentation.visible);
    }).map(({ model }) => model.key));
    const drawn = new Set(this.overlayEnabled ? this.result.sets.filter(placed => placed.drawn).map(placed => placed.entry.key) : []);
    const warningsOf = statuses => statuses.filter(status => status.level === 'warning').map(status => status.text);
    const modelWarnings = new Map(this.result.models.map(({ model, statuses }) => [model.key, warningsOf(statuses)]));
    const modelLabels = new Map(this.result.models.map(({ model }) => [model.key, model.label]));

    // A set as the panel lists it: its label, the Line colour its markers are drawn in, and its size
    const setOf = (key) => {
      const { set } = entries.get(key);
      const colors = typeof landmarks.setColors === 'function' ? landmarks.setColors(set) : {};
      return {
        key,
        label: labels.get(key),
        color: (colors && colors.Line) || null,
        count: Array.isArray(set.landmarks) ? set.landmarks.length : null,
        shown: drawn.has(key),
      };
    };
    const sources = new Map();
    this.result.sets.forEach(({ entry, assessments }) => {
      // Sets placed on no model are not listed; nor are models with no tie to the set's imaging
      if (!assessments.some(assessment => assessment.placed)) {
        return;
      }
      const related = assessments.filter(assessment => assessment.placed || assessment.alignment !== ALIGNMENT.UNPLACEABLE
        || assessment.statuses.some(status => status.text === STATUS.UNRESOLVED_CONFLICT));
      const { sourceKey } = related[0];
      if (!sources.has(sourceKey)) {
        sources.set(sourceKey, {
          key: sourceKey,
          sourceLabel: sourceLabelOf(entry, landmarks.sourceOfSet(entry.set, entry.document, store), store),
          sets: [],
          models: new Map(),
        });
      }
      const source = sources.get(sourceKey);
      source.sets.push(setOf(entry.key));
      related.forEach((assessment) => {
        const known = source.models.get(assessment.modelKey);
        if (known && known.placed) {
          return;
        }
        source.models.set(assessment.modelKey, {
          key: assessment.modelKey,
          label: modelLabels.get(assessment.modelKey),
          placed: assessment.placed,
          alignment: assessment.alignment,
          shown: assessment.placed && visible.has(assessment.modelKey),
          warnings: [...new Set([...modelWarnings.get(assessment.modelKey), ...warningsOf(assessment.statuses)])],
        });
      });
    });
    // Two sources with the same label are numbered
    const sourceList = numberSourceTwins([...sources.values()]).map(({ sourceLabel, models, ...source }) => ({
      ...source, label: sourceLabel, models: [...models.values()],
    }));
    setLandmarkStatus(this.displaySet.displaySetInstanceUID, this.viewId, {
      active: Boolean(this.isActive && this.isActive()),
      overlayEnabled: this.overlayEnabled,
      sources: sourceList,
    });
  }

  setOverlayEnabled(enabled) {
    this.overlayEnabled = Boolean(enabled);
    this.refreshCurrent();
    this.publish(this.describeModels());
  }

  /** A marker clicked: its set and landmark become the current ones, without stepping */
  selectMarker(key) {
    const parsed = parseMarkerKey(key);
    if (parsed && Number.isInteger(parsed.index)) {
      this.landmarks.selectLandmark(parsed.setKey, parsed.index);
    }
  }

  /** Orbit the camera about its target to face the current landmark, zoom kept */
  turnToCurrent() {
    const { landmarks, api } = this;
    const current = landmarks.getCurrentLandmark();
    if (!current || !this.overlayEnabled || !this.result.sets.some(placed => placed.drawn && placed.entry.key === current.key)) {
      return false;
    }
    const group = api.getModelGroup();
    const lookAt = api.getCameraLookAt();
    if (!group || !lookAt) {
      return false;
    }
    group.updateWorldMatrix(true, false);
    const world = current.landmark.point.map(Number);
    const point = group.localToWorld(new Vector3(...world));
    const next = landmarks.volumeView.orbitToward({ position: lookAt.position, focalPoint: lookAt.target, viewUp: lookAt.up }, [point.x, point.y, point.z]);
    if (!next) {
      return false;
    }
    api.setCameraLookAt({ position: next.position, target: next.focalPoint });
    return true;
  }

  dispose() {
    clearTimeout(this.timer);
    this.timer = null;
    this.subscriptions.forEach(subscription => subscription && subscription.unsubscribe && subscription.unsubscribe());
    this.subscriptions = [];
    if (this.removeFrameListener) {
      this.removeFrameListener();
    }
    if (this.overlay) {
      this.overlay.dispose();
      this.overlay = null;
    }
    this.landmarks.clearModelTargets(this.viewId);
    clearLandmarkStatus(this.displaySet.displaySetInstanceUID, this.viewId);
    this.modelCache.clear();
  }
}

export { boundsOf, M3DLandmarkView, parseMarkerKey };
