import { unitFromMeasurementUnits } from '../../../seg-editor/src/importers/stlScale';

import {
  axialInstances, CT, CT_OBLIQUE, defaultStore, derivedModel, exporterModel, FRAME, inMetres, ioModel, KNEE_CT, kneeInstances, landmarkEntry,
  LEFT_FEMUR, LEFT_ONLY, legacyModel, obliqueInstances, OTHER_FRAME, PELVIS, ras, SEG, segModel, sourceOf, storeOf, STUDY, WHOLE_FEMUR,
} from './__fixtures__/hipScene';
import { describeModel, frameSeriesLookup, geometryLookup, placeLandmarkSets } from './landmarkModelPlacement';
import { ALIGNMENT, assessModel, DECISION, sourceKeyOf, STATUS } from './modelEligibility';
import { EVIDENCE_PATHS, modelEvidenceOf, STRENGTH } from './modelEvidence';
import { UNIT_ORIGINS, UNIT_PROBLEMS, unitsOf } from './modelUnits';
import { CHECK_CAUSES, CHECK_STATUS, checkPlacement, sourceGeometryOf } from './placementCheck';

// The core landmarks API the combination reads, without the store's module state
const landmarks = {
  sourceOfSet: set => (set.sourceSeries ? { seriesInstanceUIDs: [set.sourceSeries], evidence: 'source-series' } : { seriesInstanceUIDs: [], evidence: null }),
  isLandmarkSetVisible: () => true,
};

const assess = (metadata, { bounds = LEFT_FEMUR, store = defaultStore(), entry = landmarkEntry(), producerContracts } = {}) => {
  const model = describeModel({ key: metadata.SOPInstanceUID, metadata, bounds, store, producerContracts });
  return assessModel(model, entry, {
    setSource: landmarks.sourceOfSet(entry.set), geometryOf: geometryLookup(store), seriesOfFrame: frameSeriesLookup(store),
  });
};
const texts = result => result.statuses.map(status => status.text);
const kneeSet = () => landmarkEntry({ sourceSeries: KNEE_CT, trackingUid: '2.25.9001', evidence: { [CT]: [], [KNEE_CT]: [] } });
const bothScans = () => storeOf({ [CT]: axialInstances(), [KNEE_CT]: kneeInstances() });
const genericKnee = { SeriesInstanceUID: KNEE_CT };

describe('model evidence', () => {
  it('reads every Referenced Series Sequence item, each with its path; an instance list is not derivation', () => {
    const evidence = modelEvidenceOf(ioModel({ ReferencedSeriesSequence: [{ SeriesInstanceUID: '2.25.404' }, { SeriesInstanceUID: CT, ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: `${CT}.1` }] }] }), { store: defaultStore() });
    expect(evidence.references.map(({ seriesInstanceUID, path, strength }) => [seriesInstanceUID, path, strength])).toEqual([
      ['2.25.404', EVIDENCE_PATHS.REFERENCED_SERIES, STRENGTH.CANDIDATE], [CT, EVIDENCE_PATHS.COMMON_INSTANCE, STRENGTH.CANDIDATE],
    ]);
    expect(evidence.verifiedSources).toEqual([]);
    expect(evidence.sources.find(source => source.seriesInstanceUID === CT)).toMatchObject({ verified: false });
  });

  it('resolves the Source Instance Sequence through the store, or through the model\'s own instance lists', () => {
    const fromStore = modelEvidenceOf(derivedModel({ ReferencedSeriesSequence: undefined }), { store: defaultStore() });
    expect(fromStore.verifiedSources).toEqual([expect.objectContaining({ seriesInstanceUID: CT, strength: STRENGTH.DERIVATION, paths: [EVIDENCE_PATHS.SOURCE_INSTANCE] })]);
    const fromLists = modelEvidenceOf(derivedModel(), { store: storeOf({}) });
    expect(fromLists.verifiedSources.map(source => source.seriesInstanceUID)).toEqual([CT]);
  });

  it('leaves a source instance found nowhere unresolved: no source', () => {
    const evidence = modelEvidenceOf(derivedModel({ SourceInstanceSequence: [{ ReferencedSOPInstanceUID: '2.25.404.1' }], ReferencedSeriesSequence: undefined }), { store: defaultStore() });
    expect(evidence.sources).toEqual([]);
    expect(evidence.unresolved).toEqual([expect.objectContaining({ sopInstanceUID: '2.25.404.1', unresolved: 'source-instance-not-found' })]);
  });

  it('tells two producers with identical references apart only by a recognised contract', () => {
    const contract = { manufacturer: 'Example', modelName: 'Planner', seriesReferencesAreSources: true };
    const known = modelEvidenceOf(exporterModel({ Manufacturer: 'Example', ManufacturerModelName: 'Planner' }), { store: defaultStore(), producerContracts: [contract] });
    const other = modelEvidenceOf(exporterModel({ Manufacturer: 'Example', ManufacturerModelName: 'Other' }), { store: defaultStore(), producerContracts: [contract] });
    expect(known.producer.contract).toBe(contract);
    expect(known.verifiedSources[0]).toMatchObject({ seriesInstanceUID: CT, strength: STRENGTH.CONTRACT });
    expect(other.verifiedSources).toEqual([]);
  });

  it('follows a segmentation source to its imaging, with the strength of the link to it', () => {
    const derived = modelEvidenceOf(segModel({ SourceInstanceSequence: [{ ReferencedSOPInstanceUID: `${SEG}.1` }], ReferencedSeriesSequence: undefined }), { store: defaultStore() });
    expect(derived.verifiedSources).toEqual([expect.objectContaining({ seriesInstanceUID: CT, path: EVIDENCE_PATHS.SEG_ANCESTRY, via: `${SEG}.1` })]);
    const referenced = modelEvidenceOf(segModel({ ReferencedSeriesSequence: [{ SeriesInstanceUID: SEG }] }), { store: defaultStore() });
    expect(referenced.verifiedSources).toEqual([]);
    expect(referenced.candidateSources[0]).toMatchObject({ seriesInstanceUID: CT, path: EVIDENCE_PATHS.SEG_ANCESTRY });
  });

  it('leaves the ancestry unresolved when the segmentation is not in the store', () => {
    const evidence = modelEvidenceOf(segModel({ SourceInstanceSequence: [{ ReferencedSOPInstanceUID: `${SEG}.1` }] }), { store: storeOf({ [CT]: axialInstances() }) });
    // The SEG instance is listed by the model's own references, so the source resolves to the SEG
    // series; with no SEG metadata it cannot be followed, and the SEG is not imaging
    expect(evidence.verifiedSources.map(source => source.seriesInstanceUID)).not.toContain(CT);
  });

  it('records a weaker reference to other imaging as a disagreement', () => {
    const evidence = modelEvidenceOf(derivedModel({ ReferencedSeriesSequence: [...sourceOf(CT).ReferencedSeriesSequence, genericKnee] }), { store: bothScans() });
    expect(evidence.verifiedSources.map(source => source.seriesInstanceUID)).toEqual([CT]);
    expect(evidence.disagreement).toEqual([KNEE_CT]);
    expect(evidence.sources.map(source => source.seriesInstanceUID)).toEqual([CT]);
    // Both are in one frame: not ambiguous, still a disagreement
    expect(evidence.ambiguous).toBe(false);
  });

  it('never takes a referenced series frame as the model frame', () => {
    expect(modelEvidenceOf(segModel(), { store: defaultStore() }).frame).toEqual({ uid: null, origin: null });
    expect(modelEvidenceOf(derivedModel(), { store: defaultStore() }).frame).toEqual({ uid: FRAME, origin: 'declared' });
  });

  it('marks sources in two frames as ambiguous', () => {
    const store = storeOf({ [CT]: axialInstances(), '2.25.3999': axialInstances({ series: '2.25.3999', frame: OTHER_FRAME }) });
    const evidence = modelEvidenceOf(derivedModel({ ...sourceOf(CT, '2.25.3999') }), { store });
    expect(evidence.ambiguous).toBe(true);
  });
});

describe('model units', () => {
  it('reads declared units and normalises them to millimetres', () => {
    expect(unitsOf(ioModel())).toMatchObject({ unit: 'mm', factor: 1, origin: UNIT_ORIGINS.DECLARED });
    expect(unitsOf({ MeasurementUnitsCodeSequence: [{ CodeValue: 'cm', CodingSchemeDesignator: 'UCUM' }] })).toMatchObject({ unit: 'cm', factor: 10 });
    expect(unitsOf({ MeasurementUnitsCodeSequence: [{ CodeValue: '[in_i]', CodingSchemeDesignator: 'UCUM' }] })).toMatchObject({ factor: 25.4 });
  });

  it('reads the units the Segmentation Editor import reads', () => {
    const factors = { mm: 1, um: 0.001, cm: 10, m: 1000, '[in_i]': 25.4 };
    Object.entries(factors).forEach(([code, factor]) => {
      const metadata = { MeasurementUnitsCodeSequence: [{ CodeValue: code, CodingSchemeDesignator: 'UCUM' }] };
      expect(unitsOf(metadata).factor).toBe(factor);
      expect(unitFromMeasurementUnits(metadata).factor).toBe(factor);
    });
  });

  it('never turns an invalid code or a conflict into a known unit', () => {
    expect(unitsOf({ MeasurementUnitsCodeSequence: [{ CodeValue: 'mm', CodingSchemeDesignator: 'DCM' }] })).toMatchObject({ unit: null, problem: UNIT_PROBLEMS.INVALID });
    expect(unitsOf({ MeasurementUnitsCodeSequence: [{ CodeValue: 'furlong', CodingSchemeDesignator: 'UCUM' }] })).toMatchObject({ problem: UNIT_PROBLEMS.INVALID });
    expect(unitsOf({
      MeasurementUnitsCodeSequence: [{ CodeValue: 'mm', CodingSchemeDesignator: 'UCUM' }, { CodeValue: 'm', CodingSchemeDesignator: 'UCUM' }],
    })).toMatchObject({ unit: null, problem: UNIT_PROBLEMS.CONFLICTING });
  });

  it('uses producer-guaranteed units only when none are declared', () => {
    const producer = { contract: { units: 'mm' } };
    expect(unitsOf(legacyModel(), producer)).toMatchObject({ unit: 'mm', origin: UNIT_ORIGINS.PRODUCER });
    expect(unitsOf(legacyModel())).toMatchObject({ unit: null, problem: UNIT_PROBLEMS.MISSING });
    expect(unitsOf({ MeasurementUnitsCodeSequence: [{ CodeValue: 'cm', CodingSchemeDesignator: 'UCUM' }] }, producer).origin).toBe(UNIT_ORIGINS.DECLARED);
  });
});

describe('placement check', () => {
  const axial = sourceGeometryOf(axialInstances());

  it('spans the images of an axial series', () => {
    expect(axial.min.map(v => Math.round(v * 10) / 10)).toEqual([-204.8, -100.8, -171]);
    expect(axial.max.map(v => Math.round(v * 10) / 10)).toEqual([204.8, 308.8, 69]);
  });

  it('passes a model in the volume and names the cause of a failure', () => {
    const high = { min: [60, 150, -60], max: [180, 230, 0] };
    expect(checkPlacement(high, 1, axial)).toEqual({ status: CHECK_STATUS.PASS });
    expect(checkPlacement({ min: [300, 300, 300], max: [400, 400, 400] }, 1, axial)).toEqual({ status: CHECK_STATUS.FAIL, cause: CHECK_CAUSES.OUTSIDE });
    expect(checkPlacement(inMetres(high), 1, axial)).toEqual({ status: CHECK_STATUS.FAIL, cause: CHECK_CAUSES.METRES });
    // Stored mirrored, the model falls off the volume as read and fits only mirrored back
    expect(checkPlacement(ras(high), 1, axial)).toMatchObject({ status: CHECK_STATUS.FAIL, cause: CHECK_CAUSES.MIRRORED });
  });

  it('reports a mirrored reading that also fits as inconclusive', () => {
    expect(checkPlacement(LEFT_FEMUR, 1, axial)).toEqual({ status: CHECK_STATUS.INCONCLUSIVE, ambiguity: ['axes'] });
  });

  it('checks an oblique volume in its own axes', () => {
    const oblique = sourceGeometryOf(obliqueInstances());
    expect(oblique.axes[2].map(v => Math.round(v * 1000) / 1000)).toEqual([0, -0.5, 0.866]);
    expect(checkPlacement(PELVIS, 1, oblique).status).not.toBe(CHECK_STATUS.FAIL);
    expect(checkPlacement({ min: [-50, 250, 150], max: [50, 300, 200] }, 1, oblique)).toMatchObject({ status: CHECK_STATUS.FAIL });
  });

  it('cannot run without geometry or bounds', () => {
    expect(checkPlacement(PELVIS, 1, null).status).toBe(CHECK_STATUS.UNAVAILABLE);
    expect(checkPlacement(null, 1, axial).status).toBe(CHECK_STATUS.UNAVAILABLE);
    expect(sourceGeometryOf([{ Modality: 'CT' }])).toBeNull();
  });

  it('reads multi-frame geometry from the functional groups', () => {
    const frames = axialInstances().slice(0, 10).map(instance => ({
      PlanePositionSequence: [{ ImagePositionPatient: instance.ImagePositionPatient }],
    }));
    const geometry = sourceGeometryOf([{
      Rows: 256, Columns: 256,
      SharedFunctionalGroupsSequence: [{ PlaneOrientationSequence: [{ ImageOrientationPatient: [1, 0, 0, 0, 1, 0] }], PixelMeasuresSequence: [{ PixelSpacing: [1.6, 1.6] }] }],
      PerFrameFunctionalGroupsSequence: frames,
    }]);
    expect(geometry.max[2]).toBeCloseTo(-151);
  });
});


describe('eligibility of one model for one set', () => {
  it('draws a model whose derivation names the set\'s imaging, as declared', () => {
    const result = assess(derivedModel(), { bounds: LEFT_ONLY });
    expect(result).toMatchObject({ alignment: ALIGNMENT.DECLARED, decision: DECISION.DECLARED, placed: true, inferred: false });
    // A mirrored reading also fits, but a declared frame fixes the axes: no status
    expect(result.check).toEqual({ status: CHECK_STATUS.INCONCLUSIVE, ambiguity: ['axes'] });
    expect(result.statuses).toEqual([]);
  });

  it('draws a model whose lineage is an instance list as inferred', () => {
    const result = assess(ioModel(), { bounds: LEFT_ONLY });
    expect(result).toMatchObject({ alignment: ALIGNMENT.CANDIDATE, decision: DECISION.INFERRED, placed: true, inferred: true });
    expect(texts(result)).toContain(STATUS.ASSUMED);
  });

  it('declares a series reference of a producer whose contract establishes it', () => {
    const contract = { manufacturer: 'Example', seriesReferencesAreSources: true };
    expect(assess(exporterModel({ Manufacturer: 'Example' }), { bounds: LEFT_ONLY, producerContracts: [contract] }).decision).toBe(DECISION.DECLARED);
    expect(assess(exporterModel({ Manufacturer: 'Elsewhere' }), { bounds: LEFT_ONLY, producerContracts: [contract] }).decision).toBe(DECISION.INFERRED);
  });

  it('declares a model derived through a resolved segmentation', () => {
    const metadata = segModel({ FrameOfReferenceUID: FRAME, SourceInstanceSequence: [{ ReferencedSOPInstanceUID: `${SEG}.1` }] });
    expect(assess(metadata, { bounds: LEFT_ONLY })).toMatchObject({ alignment: ALIGNMENT.DECLARED, decision: DECISION.DECLARED });
  });

  it('draws a matching frame without lineage as inferred, with its status', () => {
    const result = assess(derivedModel({ SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined }), { bounds: LEFT_ONLY });
    expect(result).toMatchObject({ alignment: ALIGNMENT.FRAME_ONLY, decision: DECISION.INFERRED, placed: true });
    expect(texts(result)).toContain(STATUS.FRAME_ONLY);
  });

  it('draws lineage without a frame as assumed alignment, inferred', () => {
    const result = assess(segModel(), { bounds: LEFT_ONLY });
    expect(result).toMatchObject({ alignment: ALIGNMENT.ASSUMED, decision: DECISION.INFERRED, placed: true });
    expect(texts(result)).toContain(STATUS.ASSUMED);
    // Without a declared frame, a mirrored reading that also fits is worth saying
    expect(texts(result)).toContain(STATUS.INCONCLUSIVE_AXES);
  });

  it('never draws a model whose frame differs from the imaging it names, and says why', () => {
    const result = assess(derivedModel({ FrameOfReferenceUID: OTHER_FRAME }), { bounds: LEFT_ONLY });
    expect(result).toMatchObject({ alignment: ALIGNMENT.CONFLICTING, decision: DECISION.NOT_PLACED, placed: false });
    expect(texts(result)).toContain(STATUS.CONFLICTING);
  });

  it('never places a model in another frame with no lineage', () => {
    const result = assess(derivedModel({ FrameOfReferenceUID: OTHER_FRAME, SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined }));
    expect(result).toMatchObject({ alignment: ALIGNMENT.UNPLACEABLE, decision: DECISION.NOT_PLACED, placed: false });
    expect(texts(result)).toEqual([STATUS.OTHER_FRAME]);
  });

  it('never draws ambiguous lineage', () => {
    const store = storeOf({ [CT]: axialInstances(), '2.25.3999': axialInstances({ series: '2.25.3999', frame: OTHER_FRAME }) });
    const result = assess(derivedModel({ ...sourceOf(CT, '2.25.3999') }), { bounds: LEFT_ONLY, store });
    expect(result).toMatchObject({ decision: DECISION.NOT_PLACED, placed: false });
    expect(texts(result)).toContain(STATUS.AMBIGUOUS);
  });

  describe('when derivation and weaker references disagree within one frame', () => {
    const disagreeing = () => derivedModel({ ReferencedSeriesSequence: [...sourceOf(CT).ReferencedSeriesSequence, genericKnee] });

    it('never draws the source derivation names, and shows the disagreement', () => {
      const result = assess(disagreeing(), { bounds: LEFT_ONLY, store: bothScans() });
      expect(result).toMatchObject({ alignment: ALIGNMENT.DECLARED, decision: DECISION.NOT_PLACED, placed: false });
      expect(texts(result)).toContain(STATUS.DISAGREEMENT);
    });

    it('withholds the sets of the imaging only the weaker reference names', () => {
      const result = assess(disagreeing(), { bounds: LEFT_ONLY, store: bothScans(), entry: kneeSet() });
      expect(result).toMatchObject({ decision: DECISION.NOT_PLACED, placed: false });
      expect(texts(result)).toEqual([STATUS.UNRESOLVED_CONFLICT]);
    });
  });

  it('withholds a model that fails its check', () => {
    const mirrored = assess(derivedModel(), { bounds: ras({ min: [60, 150, -60], max: [180, 230, 0] }) });
    expect(mirrored).toMatchObject({ decision: DECISION.NOT_PLACED, placed: false });
    expect(texts(mirrored)).toContain(STATUS.MIRRORED);
    const metres = assess(segModel({ MeasurementUnitsCodeSequence: undefined }), { bounds: inMetres(LEFT_ONLY) });
    expect(texts(metres)).toContain(STATUS.METRES);
    expect(metres.placed).toBe(false);
  });

  it('assumes millimetres only after a passing check, and says so', () => {
    const result = assess(legacyModel(), { bounds: LEFT_ONLY });
    expect(result).toMatchObject({ placed: true, units: { unit: 'mm', origin: UNIT_ORIGINS.ASSUMED } });
    expect(texts(result)).toContain(STATUS.UNITS_ASSUMED);
  });

  it('reports insufficient evidence, not a failed check, when no check can establish the units', () => {
    const result = assess(legacyModel(), { bounds: LEFT_ONLY, store: storeOf({}) });
    expect(result).toMatchObject({ placed: false, decision: DECISION.NOT_PLACED, notRun: ['bounds'] });
    expect(texts(result)).toEqual(expect.arrayContaining([STATUS.NOT_RUN, STATUS.UNITS_INSUFFICIENT]));
    expect(texts(result)).not.toContain(STATUS.OUTSIDE);
  });

  describe('without the source images', () => {
    it('places a model whose derivation, frame and units establish placement on their own', () => {
      const result = assess(derivedModel(), { bounds: LEFT_ONLY, store: storeOf({}) });
      expect(result).toMatchObject({ decision: DECISION.DECLARED, placed: true, notRun: ['bounds'] });
      expect(texts(result)).toEqual([STATUS.NOT_RUN]);
    });

    it('withholds an instance-list lineage', () => {
      const result = assess(ioModel(), { bounds: LEFT_ONLY, store: storeOf({}) });
      expect(result).toMatchObject({ decision: DECISION.NOT_PLACED, placed: false });
      expect(texts(result)).toContain(STATUS.STANDALONE_INSUFFICIENT);
    });

    it('withholds a matching frame with no lineage', () => {
      const result = assess(derivedModel({ SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined }), { bounds: LEFT_ONLY, store: storeOf({}) });
      expect(result).toMatchObject({ decision: DECISION.NOT_PLACED, placed: false });
      expect(texts(result)).toContain(STATUS.STANDALONE_INSUFFICIENT);
    });
  });

  it('blames the missing model geometry, not the loaded scan, when the bounds are unknown', () => {
    const result = assess(derivedModel(), { bounds: null });
    expect(result.notRun).toEqual(['model-bounds']);
    expect(texts(result)).toContain(STATUS.NOT_RUN_BOUNDS);
    expect(texts(result)).not.toContain(STATUS.NOT_RUN);
  });

  it('withholds invalid and conflicting unit declarations', () => {
    const invalid = assess(derivedModel({ MeasurementUnitsCodeSequence: [{ CodeValue: 'xx', CodingSchemeDesignator: 'UCUM' }] }));
    expect(texts(invalid)).toContain(STATUS.UNITS_INVALID);
    const conflicting = assess(derivedModel({ MeasurementUnitsCodeSequence: [{ CodeValue: 'mm', CodingSchemeDesignator: 'UCUM' }, { CodeValue: 'cm', CodingSchemeDesignator: 'UCUM' }] }));
    expect(texts(conflicting)).toContain(STATUS.UNITS_CONFLICTING);
    expect([invalid.placed, conflicting.placed]).toEqual([false, false]);
  });

  it('reads a declared non-mm unit before checking', () => {
    const cm = { min: LEFT_ONLY.min.map(v => v / 10), max: LEFT_ONLY.max.map(v => v / 10) };
    const result = assess(derivedModel({ MeasurementUnitsCodeSequence: [{ CodeValue: 'cm', CodingSchemeDesignator: 'UCUM' }] }), { bounds: cm });
    expect(result).toMatchObject({ placed: true, check: { status: CHECK_STATUS.INCONCLUSIVE, ambiguity: ['axes'] } });
  });

  it('checks against an oblique source', () => {
    const store = storeOf({ [CT_OBLIQUE]: obliqueInstances() });
    const entry = landmarkEntry({ sourceSeries: CT_OBLIQUE, evidence: { [CT_OBLIQUE]: [] } });
    expect(assess(derivedModel({ ...sourceOf(CT_OBLIQUE) }), { bounds: PELVIS, store, entry })).toMatchObject({ placed: true });
  });

  it('ties a choice to the set source: another source has its own key', () => {
    const a = landmarkEntry();
    const b = landmarkEntry({ sourceSeries: SEG });
    expect(sourceKeyOf(a.set, landmarks.sourceOfSet(a.set))).not.toBe(sourceKeyOf(b.set, landmarks.sourceOfSet(b.set)));
  });

  it('does not place image-domain sets on models', () => {
    const entry = landmarkEntry();
    entry.set = { ...entry.set, domain: 'image', frameOfReferenceUID: null };
    expect(assess(derivedModel(), { entry })).toMatchObject({ placed: false, statuses: [] });
  });
});

describe('combining the models of a view', () => {
  const store = defaultStore();
  const models = [
    describeModel({ key: 'pelvis', metadata: derivedModel(), bounds: PELVIS, store }),
    describeModel({ key: 'femur', metadata: derivedModel(), bounds: LEFT_FEMUR, store }),
    describeModel({ key: 'implant', metadata: derivedModel(), bounds: LEFT_ONLY, store }),
  ];
  const entries = [landmarkEntry()];

  it('draws a set once while any eligible model is visible', () => {
    const visible = new Set(['pelvis', 'femur', 'implant']);
    const run = () => placeLandmarkSets({ entries, models, landmarks, store, isModelVisible: key => visible.has(key) }).sets[0];
    expect(run()).toMatchObject({ placedOn: ['pelvis', 'femur', 'implant'], drawn: true });
    visible.delete('pelvis');
    expect(run().drawn).toBe(true);
    visible.delete('femur');
    expect(run().drawn).toBe(true);
    visible.delete('implant');
    expect(run()).toMatchObject({ shownOn: [], drawn: false });
  });

  it('keeps separate documents with the same tracking UID apart', () => {
    const twins = [landmarkEntry({ document: 'docA' }), landmarkEntry({ document: 'docB' })];
    const { sets } = placeLandmarkSets({ entries: twins, models, landmarks, store });
    expect(sets.map(set => set.entry.key)).toEqual(['docA::2.25.9000', 'docB::2.25.9000']);
  });

  it('keeps each model its own result', () => {
    const mixed = [
      describeModel({ key: 'declared', metadata: derivedModel(), bounds: LEFT_ONLY, store }),
      describeModel({ key: 'assumed', metadata: segModel(), bounds: LEFT_ONLY, store }),
      describeModel({ key: 'candidate', metadata: ioModel(), bounds: LEFT_ONLY, store }),
      describeModel({ key: 'conflicting', metadata: derivedModel({ FrameOfReferenceUID: OTHER_FRAME }), bounds: LEFT_ONLY, store }),
      describeModel({ key: 'rejected', metadata: derivedModel(), bounds: inMetres(LEFT_ONLY), store }),
    ];
    const { sets, models: results } = placeLandmarkSets({ entries, models: mixed, landmarks, store });
    expect(sets[0].placedOn).toEqual(['declared', 'assumed', 'candidate']);
    const byKey = Object.fromEntries(results.map(result => [result.model.key, result]));
    expect(byKey.assumed.assessments[0]).toMatchObject({ decision: DECISION.INFERRED });
    expect(byKey.candidate.assessments[0]).toMatchObject({ decision: DECISION.INFERRED });
    expect(byKey.conflicting.assessments[0]).toMatchObject({ decision: DECISION.NOT_PLACED });
    expect(byKey.rejected.assessments[0].statuses.map(status => status.text)).toContain(STATUS.METRES);
    // A model's own warnings stay with it: the viable models carry none
    expect(byKey.declared.assessments[0].statuses).toEqual([]);
    expect(byKey.declared.statuses.map(status => status.text)).toEqual([STATUS.UNKNOWN_HISTORY]);
  });
});

describe('a model made from two registered scans', () => {
  const both = () => derivedModel({ ...sourceOf(CT, KNEE_CT) });

  it('is checked against both volumes together', () => {
    const volumes = [sourceGeometryOf(axialInstances()), sourceGeometryOf(kneeInstances())];
    expect(checkPlacement(WHOLE_FEMUR, 1, volumes[0]).status).toBe(CHECK_STATUS.FAIL);
    expect(checkPlacement(WHOLE_FEMUR, 1, volumes).status).not.toBe(CHECK_STATUS.FAIL);
  });

  it('shows the sets of both scans when its derivation names both', () => {
    expect(assess(both(), { bounds: WHOLE_FEMUR, store: bothScans() })).toMatchObject({ decision: DECISION.DECLARED, placed: true });
    expect(assess(both(), { bounds: WHOLE_FEMUR, store: bothScans(), entry: kneeSet() })).toMatchObject({ decision: DECISION.DECLARED, placed: true });
  });

  it('reports an incomplete check, not a failure, while one of its scans is not loaded', () => {
    const hipOnly = storeOf({ [CT]: axialInstances() });
    const partial = assess(both(), { bounds: WHOLE_FEMUR, store: hipOnly });
    expect(partial.check).toMatchObject({ status: CHECK_STATUS.INCOMPLETE });
    expect(texts(partial)).toContain(STATUS.INCOMPLETE);
    expect(texts(partial)).not.toContain(STATUS.OUTSIDE);
    // Declared, with known units: placed on its own, the check listed as not run
    expect(partial).toMatchObject({ placed: true, notRun: ['incomplete'] });
    // Once both are loaded, it passes
    expect(assess(both(), { bounds: WHOLE_FEMUR, store: bothScans() }).check.status).not.toBe(CHECK_STATUS.INCOMPLETE);
    // A model truly outside, with every scan present, fails
    const outside = { min: [300, 300, 300], max: [400, 400, 400] };
    expect(assess(both(), { bounds: outside, store: bothScans() })).toMatchObject({ check: { status: CHECK_STATUS.FAIL }, placed: false });
  });

  it('only offers the sets of the scan its lineage leaves out', () => {
    const result = assess(derivedModel(), { bounds: WHOLE_FEMUR, store: bothScans(), entry: kneeSet() });
    expect(result).toMatchObject({ alignment: ALIGNMENT.FRAME_ONLY, decision: DECISION.NOT_PLACED });
    // Checked against its own source (the hip scan) it does not fit there
    expect(result.check.status).toBe(CHECK_STATUS.FAIL);
  });

  it('is checked against the volumes of its frame, not the set\'s alone, when it has no lineage', () => {
    const noLineage = derivedModel({ SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined });
    const result = assess(noLineage, { bounds: LEFT_ONLY, store: bothScans(), entry: kneeSet() });
    expect(result).toMatchObject({ alignment: ALIGNMENT.FRAME_ONLY, decision: DECISION.INFERRED, placed: true });
    expect(texts(result)).not.toContain(STATUS.OUTSIDE);
  });
});


describe('ancestry through an intermediate', () => {
  const STUDY_UID = '2.25.1000';
  const SEGS = '2.25.3150';
  const segOf = (n, series) => ({
    StudyInstanceUID: STUDY_UID, SeriesInstanceUID: SEGS, SOPInstanceUID: `${SEGS}.${n}`, Modality: 'SEG', FrameOfReferenceUID: FRAME,
    ReferencedSeriesSequence: [{ SeriesInstanceUID: series, ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: `${series}.1` }] }],
  });
  const segA = segOf(1, CT);
  const segB = segOf(2, KNEE_CT);
  const storeWith = segInstances => storeOf({ [CT]: axialInstances(), [KNEE_CT]: kneeInstances(), [SEGS]: segInstances });
  const fromSegB = (extra = {}) => derivedModel({
    SourceInstanceSequence: [{ ReferencedSOPInstanceUID: `${SEGS}.2` }],
    ReferencedSeriesSequence: [{ SeriesInstanceUID: SEGS, ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: `${SEGS}.2` }] }],
    ...extra,
  });
  const verified = evidence => evidence.verifiedSources.map(source => source.seriesInstanceUID);

  it('follows the exact segmentation instance, whatever the order of its siblings', () => {
    [[segA, segB], [segB, segA]].forEach((order) => {
      const evidence = modelEvidenceOf(fromSegB(), { store: storeWith(order) });
      expect(verified(evidence)).toEqual([KNEE_CT]);
      expect(evidence.candidateSources).toEqual([]);
    });
  });

  it('never substitutes a sibling for a named instance that is not loaded, and resolves it once it arrives', () => {
    const missing = modelEvidenceOf(fromSegB(), { store: storeWith([segA]) });
    expect(missing.sources).toEqual([]);
    expect(missing.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ sopInstanceUID: `${SEGS}.2`, unresolved: 'intermediate-not-loaded' })]));
    expect(verified(modelEvidenceOf(fromSegB(), { store: storeWith([segA, segB]) }))).toEqual([KNEE_CT]);
  });

  it('lets an unqualified series reference add no sibling when the exact instance is named', () => {
    const metadata = fromSegB({ ReferencedSeriesSequence: [{ SeriesInstanceUID: SEGS }] });
    const evidence = modelEvidenceOf(metadata, { store: storeWith([segA, segB]) });
    expect(verified(evidence)).toEqual([KNEE_CT]);
    expect(evidence.disagreement).toEqual([]);
  });

  describe('an earlier model', () => {
    const PARENTS = '2.25.3250';
    const parentStore = parent => storeOf({ [CT]: axialInstances(), [PARENTS]: [{ ...parent, SeriesInstanceUID: PARENTS, SOPInstanceUID: `${PARENTS}.1`, Modality: 'M3D' }] });
    const child = () => derivedModel({
      SourceInstanceSequence: [{ ReferencedSOPInstanceUID: `${PARENTS}.1` }],
      ReferencedSeriesSequence: [{ SeriesInstanceUID: PARENTS, ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: `${PARENTS}.1` }] }],
    });

    it('whose own lineage is an instance list passes on only a candidate link', () => {
      const store = parentStore(ioModel());
      const evidence = modelEvidenceOf(child(), { store });
      expect(evidence.verifiedSources).toEqual([]);
      expect(evidence.candidateSources).toEqual([expect.objectContaining({ seriesInstanceUID: CT, path: EVIDENCE_PATHS.MODEL_ANCESTRY })]);
      expect(assess(child(), { bounds: LEFT_ONLY, store })).toMatchObject({ decision: DECISION.INFERRED });
      // The same as the parent itself
      expect(assess(ioModel(), { bounds: LEFT_ONLY, store })).toMatchObject({ decision: DECISION.INFERRED });
    });

    it('whose own lineage is a derivation passes it on', () => {
      const store = parentStore(derivedModel());
      expect(verified(modelEvidenceOf(child(), { store }))).toEqual([CT]);
      expect(assess(child(), { bounds: LEFT_ONLY, store })).toMatchObject({ decision: DECISION.DECLARED });
    });
  });
});


describe('the unit assumption', () => {
  it('claims only what the fit shows about scale when the axes stay ambiguous', () => {
    const result = assess(ioModel({ FrameOfReferenceUID: undefined, MeasurementUnitsCodeSequence: undefined }), { bounds: PELVIS });
    expect(result.units).toMatchObject({ unit: 'mm', origin: UNIT_ORIGINS.ASSUMED });
    expect(texts(result)).toEqual(expect.arrayContaining([STATUS.INCONCLUSIVE_AXES, STATUS.UNITS_ASSUMED]));
    expect(texts(result).some(text => /passed|passes/.test(text))).toBe(false);
  });
});


describe('a Source Instance Sequence item naming a series (Sonador convention)', () => {
  const seriesItem = (series, extra = {}) => ({ SeriesInstanceUID: series, ...extra });
  const bySeries = (...items) => derivedModel({ SourceInstanceSequence: items, ReferencedSeriesSequence: undefined });

  it('is derivation evidence for that series', () => {
    const evidence = modelEvidenceOf(bySeries(seriesItem(CT)), { store: defaultStore() });
    expect(evidence.verifiedSources).toEqual([expect.objectContaining({ seriesInstanceUID: CT, strength: STRENGTH.DERIVATION, paths: [EVIDENCE_PATHS.SOURCE_SERIES] })]);
    expect(assess(bySeries(seriesItem(CT)), { bounds: LEFT_ONLY })).toMatchObject({ decision: DECISION.DECLARED });
  });

  it('names each scan of a combined model with one item, and the model passes against both', () => {
    const metadata = bySeries(seriesItem(CT), seriesItem(KNEE_CT));
    expect(assess(metadata, { bounds: WHOLE_FEMUR, store: bothScans() })).toMatchObject({ decision: DECISION.DECLARED, placed: true });
    expect(assess(metadata, { bounds: WHOLE_FEMUR, store: bothScans(), entry: kneeSet() })).toMatchObject({ decision: DECISION.DECLARED, placed: true });
  });

  it('places a declared model by series alone without the scan loaded', () => {
    expect(assess(bySeries(seriesItem(CT)), { bounds: LEFT_ONLY, store: storeOf({}) })).toMatchObject({ decision: DECISION.DECLARED, notRun: ['bounds'] });
  });

  it('lets a resolvable instance decide over the series named beside it', () => {
    const evidence = modelEvidenceOf(bySeries({ ReferencedSOPInstanceUID: `${CT}.1`, SeriesInstanceUID: KNEE_CT }), { store: bothScans() });
    expect(evidence.verifiedSources.map(source => source.seriesInstanceUID)).toEqual([CT]);
    expect(evidence.unresolved).toEqual([expect.objectContaining({ seriesInstanceUID: KNEE_CT, unresolved: 'source-series-mismatch' })]);
  });

  it('falls back to the series named beside an instance found nowhere', () => {
    const evidence = modelEvidenceOf(bySeries({ ReferencedSOPInstanceUID: '2.25.404.1', SeriesInstanceUID: CT }), { store: defaultStore() });
    expect(evidence.verifiedSources.map(source => source.seriesInstanceUID)).toEqual([CT]);
  });

  it('follows a segmentation named by series to every instance of it', () => {
    const evidence = modelEvidenceOf(segModel({ SourceInstanceSequence: [seriesItem(SEG)], ReferencedSeriesSequence: undefined }), { store: defaultStore() });
    expect(evidence.verifiedSources).toEqual([expect.objectContaining({ seriesInstanceUID: CT, path: EVIDENCE_PATHS.SEG_ANCESTRY })]);
  });

  it('reads another study named in the item', () => {
    const evidence = modelEvidenceOf(bySeries(seriesItem('2.25.7777', { StudyInstanceUID: '2.25.8888' })), { store: defaultStore() });
    expect(evidence.verifiedSources).toEqual([expect.objectContaining({ seriesInstanceUID: '2.25.7777', StudyInstanceUID: '2.25.8888' })]);
  });

  it('leaves a series-only Referenced Series Sequence item a candidate', () => {
    expect(assess(exporterModel(), { bounds: LEFT_ONLY })).toMatchObject({ decision: DECISION.INFERRED });
  });
});


describe('source items: their study, conflicting fields and segmentation lists', () => {
  const OTHER_STUDY = '2.25.1001';
  const SEGS = '2.25.3150';
  const verified = evidence => evidence.verifiedSources.map(source => source.seriesInstanceUID).sort();
  const bySource = (...items) => derivedModel({ SourceInstanceSequence: items, ReferencedSeriesSequence: undefined });
  // A store over studies: { [StudyInstanceUID]: { [SeriesInstanceUID]: instances } }
  const storeOfStudies = (byStudy) => {
    const studies = Object.fromEntries(Object.entries(byStudy).map(([StudyInstanceUID, seriesByUid]) => [StudyInstanceUID, {
      StudyInstanceUID,
      series: Object.entries(seriesByUid).map(([SeriesInstanceUID, instances]) => ({
        SeriesInstanceUID, StudyInstanceUID, instances: instances.map(instance => ({ ...instance, StudyInstanceUID })),
      })),
    }]));
    return {
      getStudyInstanceUIDs: () => Object.keys(studies),
      getStudy: uid => studies[uid],
      getSeries: (studyUid, seriesUid) => (studies[studyUid] ? studies[studyUid].series.find(series => series.SeriesInstanceUID === seriesUid) : undefined),
    };
  };
  const place = (metadata, store, bounds = LEFT_ONLY) => {
    const model = describeModel({ key: 'model', metadata, bounds, store });
    const result = placeLandmarkSets({ entries: [landmarkEntry(), kneeSet()], models: [model], landmarks, store });
    const [hip, knee] = result.sets;
    return { hip, knee, statuses: result.models[0].statuses, evidence: model.evidence };
  };
  const conflictWarning = statuses => statuses.filter(status => status.text === STATUS.SOURCE_SERIES_MISMATCH);

  describe('an item naming another study', () => {
    const otherStudy = () => storeOfStudies({ [OTHER_STUDY]: { [CT]: axialInstances(), [KNEE_CT]: kneeInstances() } });

    it('resolves its instance in that study before the series beside it', () => {
      const { hip, knee, statuses, evidence } = place(bySource({ ReferencedSOPInstanceUID: `${CT}.1`, SeriesInstanceUID: KNEE_CT, StudyInstanceUID: OTHER_STUDY }), otherStudy());
      expect(evidence.verifiedSources).toEqual([expect.objectContaining({ seriesInstanceUID: CT, StudyInstanceUID: OTHER_STUDY })]);
      expect(evidence.sourceConflicts).toEqual([expect.objectContaining({ seriesInstanceUID: KNEE_CT, usedSeriesInstanceUID: CT })]);
      expect(hip.assessments[0]).toMatchObject({ decision: DECISION.DECLARED, placed: true });
      // The rejected knee series does not return through the shared frame
      expect(knee.assessments[0]).toMatchObject({ decision: DECISION.NOT_PLACED, placed: false });
      expect(knee.assessments[0].statuses.map(status => status.text)).toEqual([STATUS.REJECTED_SOURCE]);
      expect(knee.placedOn).toEqual([]);
      expect(conflictWarning(statuses)).toEqual([{ level: 'warning', text: STATUS.SOURCE_SERIES_MISMATCH }]);
    });

    it('falls back to the series when the instance is found in neither study', () => {
      const { evidence, hip } = place(bySource({ ReferencedSOPInstanceUID: '2.25.404.1', SeriesInstanceUID: CT, StudyInstanceUID: OTHER_STUDY }), otherStudy());
      expect(evidence.verifiedSources).toEqual([expect.objectContaining({ seriesInstanceUID: CT, StudyInstanceUID: OTHER_STUDY, paths: [EVIDENCE_PATHS.SOURCE_SERIES] })]);
      expect(evidence.sourceConflicts).toEqual([]);
      expect(hip.assessments[0]).toMatchObject({ decision: DECISION.DECLARED });
    });
  });

  describe('an instance and a series that disagree in one study', () => {
    it('draws from the instance\'s series, records the conflict once, and keeps the rejected series off the model', () => {
      const { hip, knee, statuses } = place(bySource({ ReferencedSOPInstanceUID: `${CT}.1`, SeriesInstanceUID: KNEE_CT }), bothScans());
      expect(hip.assessments[0]).toMatchObject({ decision: DECISION.DECLARED, placed: true });
      expect(knee.assessments[0]).toMatchObject({ decision: DECISION.NOT_PLACED, placed: false });
      expect(knee.placedOn).toEqual([]);
      expect(conflictWarning(statuses)).toHaveLength(1);
    });

    it('places the rejected series again when another source item names it', () => {
      const items = [{ ReferencedSOPInstanceUID: `${CT}.1`, SeriesInstanceUID: KNEE_CT }, { ReferencedSOPInstanceUID: `${KNEE_CT}.1` }];
      const { hip, knee } = place(bySource(...items), bothScans(), WHOLE_FEMUR);
      expect(hip.assessments[0]).toMatchObject({ decision: DECISION.DECLARED, placed: true });
      expect(knee.assessments[0]).toMatchObject({ decision: DECISION.DECLARED, placed: true });
    });

    it('keeps an ordinary frame-only model, and another model, placing the knee set', () => {
      const store = bothScans();
      const models = [
        describeModel({ key: 'rejecting', metadata: bySource({ ReferencedSOPInstanceUID: `${CT}.1`, SeriesInstanceUID: KNEE_CT }), bounds: LEFT_ONLY, store }),
        describeModel({ key: 'frame-only', metadata: derivedModel({ SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined }), bounds: LEFT_ONLY, store }),
      ];
      const { sets } = placeLandmarkSets({ entries: [landmarkEntry(), kneeSet()], models, landmarks, store });
      expect(sets[1].placedOn).toEqual(['frame-only']);
      expect(sets[1].assessments[1]).toMatchObject({ alignment: ALIGNMENT.FRAME_ONLY, decision: DECISION.INFERRED });
    });

    it('raises no warning when the fields agree', () => {
      const { hip, statuses } = place(bySource({ ReferencedSOPInstanceUID: `${CT}.1`, SeriesInstanceUID: CT }), bothScans());
      expect(hip.assessments[0]).toMatchObject({ decision: DECISION.DECLARED });
      expect(conflictWarning(statuses)).toEqual([]);
    });
  });

  describe('a segmentation series', () => {
    const segOf = (n, series) => ({
      StudyInstanceUID: STUDY, SeriesInstanceUID: SEGS, SOPInstanceUID: `${SEGS}.${n}`, Modality: 'SEG', FrameOfReferenceUID: FRAME,
      ReferencedSeriesSequence: [{ SeriesInstanceUID: series, ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: `${series}.1` }] }],
    });
    const segA = segOf(1, CT);
    const segB = segOf(2, KNEE_CT);
    const storeWith = segInstances => storeOf({ [CT]: axialInstances(), [KNEE_CT]: kneeInstances(), [SEGS]: segInstances });
    const listing = (...ns) => [{ SeriesInstanceUID: SEGS, ReferencedInstanceSequence: ns.map(n => ({ ReferencedSOPInstanceUID: `${SEGS}.${n}` })) }];

    it('is not suppressed by a rejected series named beside another instance, in either order', () => {
      const rejected = { ReferencedSOPInstanceUID: `${CT}.1`, SeriesInstanceUID: SEGS };
      const independent = { SeriesInstanceUID: SEGS };
      [[rejected, independent], [independent, rejected]].forEach((items) => {
        const evidence = modelEvidenceOf(bySource(...items), { store: storeWith([segB]) });
        expect(verified(evidence)).toEqual([CT, KNEE_CT].sort());
        expect(evidence.sourceConflicts).toEqual([expect.objectContaining({ seriesInstanceUID: SEGS })]);
      });
      expect(verified(modelEvidenceOf(bySource(rejected), { store: storeWith([segB]) }))).toEqual([CT]);
    });

    it('keeps derivation strength when an instance list names the same segmentation instances', () => {
      const evidence = modelEvidenceOf(derivedModel({ SourceInstanceSequence: [{ SeriesInstanceUID: SEGS }], ReferencedSeriesSequence: listing(1, 2) }), { store: storeWith([segA, segB]) });
      expect(verified(evidence)).toEqual([CT, KNEE_CT].sort());
      expect(evidence.candidateSources).toEqual([]);
    });

    it('is narrowed by a list naming a subset, and imports no unlisted sibling', () => {
      const evidence = modelEvidenceOf(derivedModel({ SourceInstanceSequence: [{ SeriesInstanceUID: SEGS }], ReferencedSeriesSequence: listing(2) }), { store: storeWith([segA, segB]) });
      expect(verified(evidence)).toEqual([KNEE_CT]);
      expect(evidence.sources.map(source => source.seriesInstanceUID)).not.toContain(CT);
    });

    it('stays candidate-only when named by the list alone', () => {
      const evidence = modelEvidenceOf(derivedModel({ SourceInstanceSequence: undefined, ReferencedSeriesSequence: listing(1, 2) }), { store: storeWith([segA, segB]) });
      expect(evidence.verifiedSources).toEqual([]);
      expect(evidence.candidateSources.map(source => source.seriesInstanceUID).sort()).toEqual([CT, KNEE_CT].sort());
    });

    it('substitutes no sibling for a listed instance that is not loaded', () => {
      const evidence = modelEvidenceOf(derivedModel({ SourceInstanceSequence: [{ SeriesInstanceUID: SEGS }], ReferencedSeriesSequence: listing(2) }), { store: storeWith([segA]) });
      expect(evidence.sources).toEqual([]);
      expect(evidence.unresolved).toEqual([expect.objectContaining({ sopInstanceUID: `${SEGS}.2`, unresolved: 'intermediate-not-loaded' })]);
    });
  });
});
