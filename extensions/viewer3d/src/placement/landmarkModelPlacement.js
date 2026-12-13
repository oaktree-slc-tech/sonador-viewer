// The landmark sets a model view draws: every patient-domain set of the session decided against every
// model of the view (modelEligibility.js), then combined. A set is drawn once, while it is visible
// (set, group and timepoint filter) and at least one model it is placed on is visible; there is no
// copy per model. Reads loaded metadata only.

import { assessModel, modelStatusesOf } from './modelEligibility';
import { modelEvidenceOf, modificationOf } from './modelEvidence';
import { unitsOf } from './modelUnits';
import { sourceGeometryOf } from './placementCheck';

/**
 * A view's model, ready for assessment.
 *
 * @param {object} options
 * @param {string} options.key - the model instance (SOP Instance UID)
 * @param {string} [options.label]
 * @param {object} options.metadata - the instance's naturalized metadata
 * @param {{ min: number[], max: number[] }|null} options.bounds - its bounds, in its own coordinates
 * @param {object} [options.store]
 * @param {object[]} [options.producerContracts]
 */
function describeModel({ key, label, metadata, bounds, store, producerContracts }) {
  const evidence = modelEvidenceOf(metadata, { store, StudyInstanceUID: metadata && metadata.StudyInstanceUID, producerContracts });
  return {
    key,
    label: label || key,
    evidence,
    units: unitsOf(metadata, evidence.producer),
    bounds: bounds || null,
    modification: modificationOf(metadata),
  };
}

/** A memoized geometry lookup over the metadata store */
function geometryLookup(store) {
  const cache = new Map();
  return (StudyInstanceUID, SeriesInstanceUID) => {
    const key = `${StudyInstanceUID}|${SeriesInstanceUID}`;
    if (!cache.has(key)) {
      const series = store && typeof store.getSeries === 'function' && SeriesInstanceUID
        ? store.getSeries(StudyInstanceUID, SeriesInstanceUID) : undefined;
      cache.set(key, series ? sourceGeometryOf(series.instances) : null);
    }
    return cache.get(key);
  };
}

/** The image series of a study, in the metadata store, that lie in a frame */
function frameSeriesLookup(store) {
  return (StudyInstanceUID, frame) => {
    const study = store && typeof store.getStudy === 'function' ? store.getStudy(StudyInstanceUID) : undefined;
    return ((study && study.series) || [])
      .filter(series => (series.instances || []).some(instance => instance && instance.FrameOfReferenceUID === frame
        && instance.ImagePositionPatient && instance.ImageOrientationPatient))
      .map(series => series.SeriesInstanceUID);
  };
}

/**
 * Decide and combine.
 *
 * @param {object} options
 * @param {object[]} options.entries - landmark set store entries
 * @param {object[]} options.models - describeModel() results
 * @param {object} options.landmarks - the core landmarks API (sourceOfSet, isLandmarkSetVisible)
 * @param {object} [options.store]
 * @param {Function} [options.isModelVisible] - (modelKey) => boolean
 * @returns {{ sets: object[], models: object[] }}
 *   sets: { entry, assessments, placedOn: modelKeys, drawn }; models: { model, statuses, assessments }
 */
function placeLandmarkSets({ entries, models, landmarks, store, isModelVisible = () => true }) {
  const geometryOf = geometryLookup(store);
  const seriesOfFrame = frameSeriesLookup(store);
  const byModel = new Map(models.map(model => [model.key, { model, statuses: modelStatusesOf(model), assessments: [] }]));
  const sets = (entries || [])
    .filter(entry => entry && entry.set && entry.set.domain === 'patient')
    .map((entry) => {
      const setSource = landmarks.sourceOfSet(entry.set, entry.document, store);
      const assessments = models.map(model => assessModel(model, entry, { setSource, geometryOf, seriesOfFrame }));
      assessments.forEach(assessment => byModel.get(assessment.modelKey).assessments.push(assessment));
      const placedOn = assessments.filter(assessment => assessment.placed).map(assessment => assessment.modelKey);
      const shownOn = placedOn.filter(isModelVisible);
      return {
        entry,
        assessments,
        placedOn,
        shownOn,
        drawn: shownOn.length > 0 && landmarks.isLandmarkSetVisible(entry.key),
      };
    });
  return { sets, models: [...byModel.values()] };
}

export { describeModel, frameSeriesLookup, geometryLookup, placeLandmarkSets };
