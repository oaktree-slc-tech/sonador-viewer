// Sets placed on 3D models: views publish the sets they place, placement counts them alongside the
// loaded image series, and the store announces the change; and the source imaging of a set, which
// never falls back to the report's own series.

jest.mock('@cornerstonejs/adapters', () => ({
  adaptersSR: { Cornerstone3D: { CodeScheme: { CodingSchemeDesignator: 'CORNERSTONEJS', codeValues: { CORNERSTONEFREETEXT: 'CORNERSTONEFREETEXT' } } } },
}), { virtual: true });
jest.mock('@cornerstonejs/core', () => ({ metaData: { get: () => undefined } }), { virtual: true });
jest.mock('../../measurements/classes', () => ({ MeasurementApi: {} }));
jest.mock('../../measurements/enums', () => {
  const Enums = { SREnums: jest.requireActual('../enums').Enums, EVENTS: {}, Cornerstone3D: { sr: {} } };
  return { __esModule: true, default: Enums, Enums };
});
jest.mock('../../log', () => ({ __esModule: true, default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));

import { placementOf } from './landmarkPlacement';
import { sourceOfSet, SOURCE_EVIDENCE } from './landmarkSource';
import { EVENTS, clearLandmarkSets, subscribe } from './landmarkSetStore';
import { clearModelTargets, modelTargetsOf, setModelTargets } from './modelTargets';

const STUDY = '2.25.1001';
const FRAME = '2.25.45100';
const MR = '1.2.840.10008.5.1.4.1.1.4';
const P = { SeriesInstanceUID: '2.25.1002', instances: [{ SOPInstanceUID: '2.25.1003', SOPClassUID: MR, FrameOfReferenceUID: FRAME }] };
const OTHER = { SeriesInstanceUID: '2.25.1020', instances: [{ SOPInstanceUID: '2.25.1021', SOPClassUID: MR, FrameOfReferenceUID: '2.25.9' }] };
const store = {
  getStudyInstanceUIDs: () => [STUDY],
  getStudy: () => ({ StudyInstanceUID: STUDY, series: [P, OTHER] }),
  getSeries: (study, uid) => [P, OTHER].find(series => series.SeriesInstanceUID === uid),
};
const set = { domain: 'patient', frameOfReferenceUID: FRAME, trackingUid: '2.25.77', landmarks: [] };
const target = (notes = []) => ({ models: [{ sopInstanceUID: '2.25.8001', label: 'Femur' }], notes });

afterEach(() => {
  clearModelTargets('a');
  clearModelTargets('b');
});

describe('model targets', () => {
  it('place a set no loaded image series shares, with what the view could not check', () => {
    expect(placementOf(set, store, [])).toMatchObject({ placed: false, reason: 'frame-not-loaded' });
    setModelTargets('a', { viewportIndex: 0, targets: new Map([[set, target(['The placement check could not run.'])]]) });
    expect(placementOf(set, store, [])).toEqual({
      placed: true, series: [], note: 'Placed on the 3D models of an M3D view. The placement check could not run.',
      models: [{ viewId: 'a', viewportIndex: 0, models: target().models, notes: ['The placement check could not run.'] }],
    });
  });

  it('leave placement on image series as it was, adding the models', () => {
    setModelTargets('a', { viewportIndex: 0, targets: new Map([[set, target()]]) });
    const placement = placementOf(set, store, [{ SeriesInstanceUID: P.SeriesInstanceUID }]);
    expect(placement.series.map(series => series.SeriesInstanceUID)).toEqual([P.SeriesInstanceUID]);
    expect(placement.models).toHaveLength(1);
    expect(placement.note).toBeUndefined();
  });

  it('are per view and withdrawn with it', () => {
    setModelTargets('a', { viewportIndex: 0, targets: new Map([[set, target()]]) });
    setModelTargets('b', { viewportIndex: 1, targets: new Map([[set, target()]]) });
    expect(modelTargetsOf(set).map(found => found.viewportIndex)).toEqual([0, 1]);
    clearModelTargets('a');
    expect(modelTargetsOf(set).map(found => found.viewportIndex)).toEqual([1]);
    // Another set object with the same content is another set
    expect(modelTargetsOf({ ...set })).toEqual([]);
  });

  it('are announced through the store once per change, and cleared with the session', () => {
    const events = [];
    const subscription = subscribe(({ type }) => events.push(type));
    setModelTargets('a', { viewportIndex: 0, targets: new Map([[set, target()]]) });
    setModelTargets('a', { viewportIndex: 0, targets: new Map([[set, target()]]) });
    expect(events).toEqual([EVENTS.MODEL_TARGETS_CHANGED]);
    clearLandmarkSets();
    expect(modelTargetsOf(set)).toEqual([]);
    subscription.unsubscribe();
  });

  it('do not place an image-domain set', () => {
    const image = { domain: 'image', image: { sopInstanceUID: '2.25.404' }, landmarks: [] };
    setModelTargets('a', { viewportIndex: 0, targets: new Map([[image, target()]]) });
    expect(placementOf(image, store, []).placed).toBe(false);
  });
});

describe('the source imaging of a set', () => {
  const document = { SeriesInstanceUID: '2.25.5000', StudyInstanceUID: STUDY, evidence: { [P.SeriesInstanceUID]: [], [OTHER.SeriesInstanceUID]: [], '2.25.5000': [] } };

  it('is its Source-Series when it names one', () => {
    expect(sourceOfSet({ ...set, sourceSeries: '2.25.1002' }, document, store)).toEqual({ seriesInstanceUIDs: ['2.25.1002'], evidence: SOURCE_EVIDENCE.SOURCE_SERIES });
  });

  it('else the evidence series of its frame', () => {
    expect(sourceOfSet(set, document, store)).toEqual({ seriesInstanceUIDs: [P.SeriesInstanceUID], evidence: SOURCE_EVIDENCE.EVIDENCE_FRAME });
  });

  it("never the report's own series", () => {
    const onlyReport = { ...document, evidence: { '2.25.5000': [] } };
    expect(sourceOfSet(set, onlyReport, store)).toEqual({ seriesInstanceUIDs: [], evidence: null });
    expect(sourceOfSet({ ...set, domain: 'image' }, document, store)).toEqual({ seriesInstanceUIDs: [], evidence: null });
  });
});
