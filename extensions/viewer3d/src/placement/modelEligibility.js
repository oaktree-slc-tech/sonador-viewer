// Whether a landmark set may be drawn on a model, decided once for each model instance and set.
//
// The model's lineage (modelEvidence.js) rests on its strongest evidence: derivation (Source Instance
// Sequence) or a recognised producer contract when there is any, else candidate references. Weaker
// references never extend or contradict stronger ones silently.
//
// Alignment, from the model's own frame, the set's frame, and whether that lineage names the set's
// source imaging (an association):
// - declared: same frame, the association rests on derivation or contract evidence.
// - candidate: same frame, the association rests only on candidate references. Inferred.
// - frame-only: same frame, no association. Inferred.
// - assumed: the model declares no frame, an association exists. Inferred.
// - conflicting: another frame, an association exists. Never drawn.
// - unplaceable: no association and no matching frame, or an association only weaker evidence makes
//   while stronger evidence names other imaging. Never drawn.
// Lineage whose weaker references name other imaging, or whose sources lie in more than one frame, is
// never drawn; nor is imaging the model's own source item lists beside an instance of other imaging,
// unless another source item names it. A set drawn on a model is shown or hidden with the set itself
// (the Annotations panel).
//
// Then the units (declared, guaranteed by the producer, or assumed millimetres after a passing check)
// and the placement check against the source volumes. A failed check withholds the model. When the
// check cannot run, or ran without every source volume and did not pass, the model is placed only
// when its lineage, frame and units establish placement on their own (the declared case with known
// units); an inferred alignment never does.

import { assumedMillimetres, UNIT_PROBLEMS } from './modelUnits';
import { CHECK_CAUSES, CHECK_STATUS, checkPlacement } from './placementCheck';

const ALIGNMENT = Object.freeze({
  DECLARED: 'declared',
  CANDIDATE: 'candidate',
  FRAME_ONLY: 'frame-only',
  ASSUMED: 'assumed',
  CONFLICTING: 'conflicting',
  UNPLACEABLE: 'unplaceable',
});

const DECISION = Object.freeze({
  DECLARED: 'declared', INFERRED: 'inferred', NOT_PLACED: 'not-placed',
});

const STATUS = Object.freeze({
  ASSUMED: 'Alignment assumed from source imaging',
  FRAME_ONLY: 'Frame of Reference matches; no source association',
  CONFLICTING: 'Frame of Reference differs from the source imaging',
  AMBIGUOUS: "The model's source references are in different frames of reference",
  DISAGREEMENT: "The model's references disagree: weaker references name other imaging than its source",
  UNRESOLVED_CONFLICT: 'Not placed: only weaker references name the source imaging of these landmarks, and stronger evidence names other imaging',
  MODIFIED: 'Model modified; measurement applicability not assessed',
  UNKNOWN_HISTORY: 'Modification history unknown',
  OUTSIDE: 'Placement check failed: outside the source volume',
  MIRRORED: 'Placement check failed: appears mirrored (RAS)',
  METRES: 'Placement check failed: appears to be in metres',
  INCONCLUSIVE_AXES: 'Placement check inconclusive: a mirrored (RAS) reading also fits',
  INCONCLUSIVE_UNITS: 'Placement check inconclusive: a metre-scale reading also fits',
  NOT_RUN: 'Placement check not run: the source image geometry is not loaded',
  NOT_RUN_BOUNDS: "Placement check not run: the model's geometry is not available",
  INCOMPLETE: 'Placement check incomplete: not every source scan of the model is loaded',
  STANDALONE_INSUFFICIENT: 'Not placed: without the placement check, lineage, frame and units do not establish placement on their own',
  UNITS_ASSUMED: "Units unspecified. Millimetres assumed from the model's fit.",
  UNITS_PRODUCER: 'Units from the producer',
  UNITS_INSUFFICIENT: 'Not placed: insufficient evidence, units are not declared and the placement check could not establish them',
  UNITS_INVALID: 'Not placed: the model declares a unit this viewer does not read',
  UNITS_CONFLICTING: 'Not placed: the model declares conflicting units',
  NO_SOURCE: 'Not placed: the model declares no Frame of Reference and names no source imaging of these landmarks',
  OTHER_FRAME: 'Not placed: the model is in another Frame of Reference and names no source imaging of these landmarks',
  REJECTED_SOURCE: "Not placed: the model's source item lists this imaging beside an instance of other imaging",
  SOURCE_SERIES_MISMATCH: "The model's source fields disagree: the series of its named source instance was used, not the series listed beside it",
});

const CAUSE_STATUS = {
  [CHECK_CAUSES.OUTSIDE]: STATUS.OUTSIDE,
  [CHECK_CAUSES.MIRRORED]: STATUS.MIRRORED,
  [CHECK_CAUSES.METRES]: STATUS.METRES,
};

const info = text => ({ level: 'info', text });
const warning = text => ({ level: 'warning', text });

/** The source of a set: its frame and source imaging */
function sourceKeyOf(set, setSource) {
  return `${set.frameOfReferenceUID || ''}|${[...((setSource && setSource.seriesInstanceUIDs) || [])].sort().join(',')}`;
}

/** The statuses of a model that do not depend on a set */
function modelStatusesOf(model) {
  const statuses = [];
  if (((model.evidence && model.evidence.sourceConflicts) || []).length) {
    statuses.push(warning(STATUS.SOURCE_SERIES_MISMATCH));
  }
  const modification = model.modification || { known: false };
  if (!modification.known) {
    statuses.push(info(STATUS.UNKNOWN_HISTORY));
  } else if (modification.modified) {
    statuses.push(info(STATUS.MODIFIED));
  }
  return statuses;
}

/** The lineage's association with the set's imaging: { strong, weakOnly } */
function associationOf(evidence, setSource) {
  const wanted = new Set((setSource && setSource.seriesInstanceUIDs) || []);
  const named = list => (list || []).filter(source => wanted.has(source.seriesInstanceUID));
  // A series the model's own source item lists beside an instance of another series: rejected
  return { strong: named(evidence.verifiedSources), weak: named(evidence.candidateSources), rejected: named(evidence.sourceConflicts) };
}

function alignmentOf(model, set, { strong, weak }) {
  const { evidence } = model;
  const modelFrame = evidence.frame.uid;
  // Association through the evidence the lineage rests on
  const associated = evidence.verifiedSources.length ? strong : weak;
  if (modelFrame && modelFrame === set.frameOfReferenceUID) {
    if (strong.length) {
      return ALIGNMENT.DECLARED;
    }
    return associated.length ? ALIGNMENT.CANDIDATE : ALIGNMENT.FRAME_ONLY;
  }
  if (!associated.length) {
    return ALIGNMENT.UNPLACEABLE;
  }
  return modelFrame ? ALIGNMENT.CONFLICTING : ALIGNMENT.ASSUMED;
}

/** The volumes to check against: [studyUID, seriesUID] pairs, the model's own when it has lineage */
function volumesFor(model, set, { study, setSource, seriesOfFrame }) {
  const frame = model.evidence.frame.uid || set.frameOfReferenceUID;
  const sources = (model.evidence.sources || []).filter(source => !source.frameOfReferenceUID || source.frameOfReferenceUID === frame);
  if (sources.length) {
    return sources.map(source => [source.StudyInstanceUID || study, source.seriesInstanceUID]);
  }
  const ofFrame = seriesOfFrame ? seriesOfFrame(study, frame) : [];
  return (ofFrame.length ? ofFrame : (setSource && setSource.seriesInstanceUIDs) || []).map(uid => [study, uid]);
}

/**
 * Decide one model for one set.
 *
 * @param {object} model - { key, evidence (modelEvidenceOf), units (unitsOf), bounds, modification }
 * @param {object} entry - a landmark set store entry { key, set, document }
 * @param {object} context
 * @param {object} context.setSource - landmarks.sourceOfSet() of the entry
 * @param {Function} context.geometryOf - (StudyInstanceUID, SeriesInstanceUID) => sourceGeometryOf() or null
 * @param {Function} [context.seriesOfFrame] - (StudyInstanceUID, FrameOfReferenceUID) => image series UIDs in the store
 * @returns {object} { modelKey, setKey, sourceKey, alignment, decision, placed, inferred, units, check,
 *   statuses: [{ level, text }], notRun: string[] }
 */
function assessModel(model, entry, { setSource, geometryOf, seriesOfFrame }) {
  const { set, document } = entry;
  const sourceKey = sourceKeyOf(set, setSource);
  const result = {
    modelKey: model.key, setKey: entry.key, sourceKey, statuses: [], notRun: [], placed: false, inferred: false,
  };
  const notPlaced = (alignment, statuses, extra = {}) => ({ ...result, alignment, decision: DECISION.NOT_PLACED, statuses, ...extra });

  if (!set || set.domain !== 'patient' || !set.frameOfReferenceUID) {
    return notPlaced(ALIGNMENT.UNPLACEABLE, []);
  }
  const { evidence } = model;
  const association = associationOf(evidence, setSource);
  if (evidence.verifiedSources.length && !association.strong.length && association.weak.length) {
    return notPlaced(ALIGNMENT.UNPLACEABLE, [warning(STATUS.UNRESOLVED_CONFLICT)]);
  }
  // The model's lineage rejected the set's imaging: no frame match brings it back, only a source
  // item that names it validly
  if (association.rejected.length && !association.strong.length) {
    return notPlaced(ALIGNMENT.UNPLACEABLE, [warning(STATUS.REJECTED_SOURCE)]);
  }
  const alignment = alignmentOf(model, set, association);
  if (alignment === ALIGNMENT.UNPLACEABLE) {
    return notPlaced(alignment, [warning(evidence.frame.uid ? STATUS.OTHER_FRAME : STATUS.NO_SOURCE)]);
  }

  const statuses = [];
  if (alignment === ALIGNMENT.ASSUMED || alignment === ALIGNMENT.CANDIDATE) {
    statuses.push(info(STATUS.ASSUMED));
  } else if (alignment === ALIGNMENT.FRAME_ONLY) {
    statuses.push(info(STATUS.FRAME_ONLY));
  } else if (alignment === ALIGNMENT.CONFLICTING) {
    statuses.push(warning(STATUS.CONFLICTING));
  }
  if (evidence.disagreement.length) {
    statuses.push(warning(STATUS.DISAGREEMENT));
  }
  if (evidence.ambiguous) {
    statuses.push(warning(STATUS.AMBIGUOUS));
  }
  if (alignment === ALIGNMENT.CONFLICTING || evidence.disagreement.length || evidence.ambiguous) {
    return notPlaced(alignment, statuses);
  }
  const declared = alignment === ALIGNMENT.DECLARED;

  const units = model.units || {};
  if (units.problem === UNIT_PROBLEMS.INVALID || units.problem === UNIT_PROBLEMS.CONFLICTING) {
    return notPlaced(alignment, [...statuses, warning(units.problem === UNIT_PROBLEMS.INVALID ? STATUS.UNITS_INVALID : STATUS.UNITS_CONFLICTING)]);
  }

  // The check, against every volume the model needs; a volume not loaded leaves it incomplete
  const study = document && document.StudyInstanceUID;
  const required = volumesFor(model, set, { study, setSource, seriesOfFrame });
  const available = required.map(([studyUID, seriesUID]) => geometryOf(studyUID, seriesUID)).filter(Boolean);
  let check = model.bounds ? checkPlacement(model.bounds, units.factor, available) : { status: CHECK_STATUS.UNAVAILABLE, reason: 'bounds' };
  if (check.status === CHECK_STATUS.UNAVAILABLE && !check.reason) {
    check = { ...check, reason: 'geometry' };
  }
  if (check.status === CHECK_STATUS.FAIL && available.length < required.length) {
    // A scan not loaded could turn the failure into a pass
    check = { status: CHECK_STATUS.INCOMPLETE, partial: check.status, cause: check.cause };
  }
  const notRun = [];
  if (check.status === CHECK_STATUS.FAIL) {
    return notPlaced(alignment, [...statuses, warning(CAUSE_STATUS[check.cause] || STATUS.OUTSIDE)], { check });
  }
  if (check.status === CHECK_STATUS.UNAVAILABLE) {
    statuses.push(info(check.reason === 'bounds' ? STATUS.NOT_RUN_BOUNDS : STATUS.NOT_RUN));
    notRun.push(check.reason === 'bounds' ? 'model-bounds' : 'bounds');
  } else if (check.status === CHECK_STATUS.INCOMPLETE) {
    statuses.push(info(STATUS.INCOMPLETE));
    notRun.push('incomplete');
  } else if (check.status === CHECK_STATUS.INCONCLUSIVE) {
    // A declared frame fixes the axes (DICOM patient coordinates): a mirrored fit then says nothing
    (check.ambiguity || [])
      .filter(kind => kind === 'units' || !evidence.frame.uid)
      .forEach(kind => statuses.push(info(kind === 'units' ? STATUS.INCONCLUSIVE_UNITS : STATUS.INCONCLUSIVE_AXES)));
  }

  let resolvedUnits = units;
  if (units.problem === UNIT_PROBLEMS.MISSING) {
    const established = check.status === CHECK_STATUS.PASS
      || (check.status === CHECK_STATUS.INCONCLUSIVE && !(check.ambiguity || []).includes('units'));
    if (!established) {
      return notPlaced(alignment, [...statuses, warning(STATUS.UNITS_INSUFFICIENT)], { check, notRun });
    }
    resolvedUnits = assumedMillimetres();
    statuses.push(info(STATUS.UNITS_ASSUMED));
  } else if (units.origin === 'producer') {
    statuses.push(info(`${STATUS.UNITS_PRODUCER}: ${units.name}`));
  }

  // Without a complete check, only independent lineage, frame and units place the model
  if (notRun.length && !declared) {
    return notPlaced(alignment, [...statuses, warning(STATUS.STANDALONE_INSUFFICIENT)], { check, notRun, units: resolvedUnits });
  }

  return {
    ...result,
    alignment,
    units: resolvedUnits,
    check,
    statuses,
    notRun,
    inferred: !declared,
    decision: declared ? DECISION.DECLARED : DECISION.INFERRED,
    placed: true,
  };
}

export { ALIGNMENT, assessModel, DECISION, modelStatusesOf, sourceKeyOf, STATUS };
