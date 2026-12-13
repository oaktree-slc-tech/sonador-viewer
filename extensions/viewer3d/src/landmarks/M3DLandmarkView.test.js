/**
 * @jest-environment ../../platform/viewer/src/__tests__/jsdomEnvironment.js
 */
// The landmark sets of the session on the models of M3D views, over the core landmark store and a
// Sonador IO landmark document: what each view draws, what it tells the Annotations panel, the
// set, overlay and model visibility, the user's choices, marker selection, following, and release
// across two views.

import { data as dcmjsData } from 'dcmjs';
import fs from 'fs';
import path from 'path';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Scene } from 'three';

jest.mock('@cornerstonejs/adapters', () => ({
  adaptersSR: { Cornerstone3D: { CodeScheme: { CodingSchemeDesignator: 'CORNERSTONEJS', codeValues: { CORNERSTONEFREETEXT: 'CORNERSTONEFREETEXT' } } } },
}), { virtual: true });
jest.mock('@cornerstonejs/core', () => ({ metaData: { get: () => undefined } }), { virtual: true });
jest.mock('../../../../platform/core/src/measurements/classes', () => ({ MeasurementApi: {} }));
jest.mock('../../../../platform/core/src/measurements/enums', () => {
  const Enums = { SREnums: jest.requireActual('../../../../platform/core/src/DICOMSR/enums').Enums, EVENTS: {}, Cornerstone3D: { sr: {} } };
  return { __esModule: true, default: Enums, Enums };
});
jest.mock('../../../../platform/core/src/log', () => ({ __esModule: true, default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));
jest.mock('../../../../platform/core/src/DICOMSR/landmarks/landmarkFollow', () => ({
  getFollowSelectedLandmark: () => false, setFollowSelectedLandmark: () => {}, subscribeFollowSelectedLandmark: () => ({ unsubscribe() {} }),
}));
// The model metadata the view reads per instance, by SOP Instance UID
const mockModels = {};
jest.mock('../m3dCache', () => ({
  getSopInstanceUIDFromGeometryId: id => id.replace('m3d:', ''),
  getM3DInstanceMetadata: (series, uid) => mockModels[uid],
  getM3DInstanceLabel: (metadata, index) => (metadata && metadata.ContentDescription) || `Model ${index}`,
}));
let mockLandmarks;
jest.mock('@ohif/core', () => ({ __esModule: true, get default() { return { DICOMSR: { landmarks: mockLandmarks } }; } }));

import coreLandmarks from '../../../../platform/core/src/DICOMSR/landmarks';
import { clearHydratedReports } from '../../../../platform/core/src/DICOMSR/utils/srDocument';
import { readDicomFile } from '../../../../platform/core/src/utils/dicomCharacterSet';
import * as drawing from '../../../cornerstone/src/utils/landmarkMarkerOverlay';

import { getLandmarkStatus } from './m3dLandmarkStatus';
import { M3DLandmarkView } from './M3DLandmarkView';

const FIXTURES = path.join(__dirname, '../../../../platform/core/src/DICOMSR/__fixtures__');
const fixture = (topic) => {
  const buffer = fs.readFileSync(path.join(FIXTURES, `sonador-io.${topic}.2026-1114.dcm`));
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return dcmjsData.DicomMetaDictionary.naturalizeDataset(readDicomFile(arrayBuffer).dict);
};

// jsdom has no TextEncoder, which dcmjs reads files with
if (typeof global.TextEncoder === 'undefined') {
  const { TextEncoder, TextDecoder } = require('util');
  Object.assign(global, { TextEncoder, TextDecoder });
}
HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, n) => (n in t ? t[n] : () => {}), set: (t, n, v) => { t[n] = v; return true; } });

let follow = false;
mockLandmarks = { ...coreLandmarks, getFollowSelectedLandmark: () => follow, subscribeFollowSelectedLandmark: () => ({ unsubscribe() {} }) };
const landmarks = mockLandmarks;

let store;
let entry;
let source;

/** A source series around the set's points, 2 mm slices, and a store that answers for it */
function sourceStore(StudyInstanceUID, SeriesInstanceUID, frame, points) {
  const centre = [0, 1, 2].map(d => points.reduce((sum, point) => sum + point[d], 0) / points.length);
  const instances = Array.from({ length: 100 }, (_, i) => ({
    StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID: `${SeriesInstanceUID}.${i + 1}`, SOPClassUID: '1.2.840.10008.5.1.4.1.1.2', Modality: 'CT',
    FrameOfReferenceUID: frame, ImagePositionPatient: [centre[0] - 150, centre[1] - 150, centre[2] - 100 + 2 * i],
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0], PixelSpacing: [1, 1], Rows: 300, Columns: 300,
  }));
  const series = [{ StudyInstanceUID, SeriesInstanceUID, instances }];
  return {
    calls: [],
    getStudyInstanceUIDs: () => [StudyInstanceUID],
    getStudy: uid => (uid === StudyInstanceUID ? { StudyInstanceUID, series } : undefined),
    getSeries(studyUid, seriesUid) {
      this.calls.push(seriesUid);
      return studyUid === StudyInstanceUID ? series.find(candidate => candidate.SeriesInstanceUID === seriesUid) : undefined;
    },
  };
}

/** A model: its metadata registered for the view, its mesh around the set's points */
function model(uid, extra = {}) {
  const points = entry.set.landmarks.map(landmark => landmark.point);
  const [min, max] = [0, 1].map(end => [0, 1, 2].map(d => (end ? Math.max : Math.min)(...points.map(point => point[d])) + (end ? 15 : -15)));
  const geometry = new BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  geometry.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  const instance = new Mesh(geometry, new MeshBasicMaterial());
  mockModels[uid] = {
    SOPInstanceUID: uid, StudyInstanceUID: entry.document.StudyInstanceUID, SeriesInstanceUID: '2.25.7000', ContentDescription: uid,
    FrameOfReferenceUID: entry.set.frameOfReferenceUID,
    SourceInstanceSequence: [{ ReferencedSOPInstanceUID: `${source}.1` }],
    ReferencedSeriesSequence: [{ SeriesInstanceUID: source, ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: `${source}.1` }] }],
    MeasurementUnitsCodeSequence: [{ CodeValue: 'mm', CodingSchemeDesignator: 'UCUM' }],
    ...extra,
  };
  return { geometryId: `m3d:${uid}`, instance };
}

/** A view over models, with the M3DModelView API it uses */
function view(models, { viewId = 'view-1', viewportIndex = 0, displaySetInstanceUID = `ds-${viewId}`, active = () => true, displaySetService } = {}) {
  const scene = new Scene();
  const group = new Group();
  models.forEach(({ instance }) => group.add(instance));
  scene.add(group);
  const container = document.createElement('div');
  Object.defineProperty(container, 'clientWidth', { value: 400 });
  Object.defineProperty(container, 'clientHeight', { value: 300 });
  const frameListeners = new Set();
  const api = {
    scene,
    container,
    getModelGroup: () => group,
    getFitReference: () => ({ distance: 400, fov: 35 }),
    addFrameListener: (listener) => { frameListeners.add(listener); return () => frameListeners.delete(listener); },
    getModelPresentation: (geometryId) => {
      const found = models.find(candidate => candidate.geometryId === geometryId);
      return found ? { visible: found.instance.visible } : undefined;
    },
    getCameraLookAt: () => ({ position: [0, 0, 400], target: [0, 0, 0], up: [0, 1, 0] }),
    setCameraLookAt: jest.fn(),
  };
  const landmarkView = new M3DLandmarkView({
    api, viewId, getViewportIndex: () => viewportIndex, displaySet: { displaySetInstanceUID, series: {} },
    getModels: () => models, landmarks, drawing, store, isActive: active, displaySetService,
  });
  landmarkView.start();
  return { landmarkView, api, frameListeners };
}

const drawnKeys = ({ landmarkView }) => landmarkView.overlay.items.map(item => item.key);
const placement = () => landmarks.placementOf(entry.set, store, []);

beforeEach(() => {
  jest.useFakeTimers();
  clearHydratedReports();
  follow = false;
  const dataset = fixture('landmarks-patient');
  const set = coreLandmarks.readLandmarkSets(dataset).sets.find(candidate => candidate.domain === 'patient');
  source = set.sourceSeries || '2.25.7100';
  store = sourceStore(dataset.StudyInstanceUID, source, set.frameOfReferenceUID, set.landmarks.map(landmark => landmark.point));
  landmarks.addLandmarkSetsOf({ ...dataset, CurrentRequestedProcedureEvidenceSequence: [{ ReferencedSeriesSequence: [{ SeriesInstanceUID: source }] }] }, store);
  entry = landmarks.getLandmarkSets().find(candidate => candidate.set.trackingUid === set.trackingUid);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('a declared model', () => {
  it('draws the set and places it for the panel, reading only the metadata store', () => {
    const first = view([model('2.25.8001')]);
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
    expect(placement()).toMatchObject({ placed: true, models: [{ viewId: 'view-1', viewportIndex: 0 }] });
    // The view reads the store's series accessor; no network path is exercised here
    expect(new Set(store.calls)).toEqual(new Set([source]));
    first.landmarkView.dispose();
  });

  it('follows set visibility and the overlay control without resetting set visibility', () => {
    const first = view([model('2.25.8001')]);
    landmarks.setLandmarkSetVisible(entry.key, false);
    jest.runOnlyPendingTimers();
    expect(drawnKeys(first)).toEqual([]);
    landmarks.setLandmarkSetVisible(entry.key, true);
    jest.runOnlyPendingTimers();
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);

    first.landmarkView.setOverlayEnabled(false);
    expect(drawnKeys(first)).toEqual([]);
    expect(landmarks.isLandmarkSetVisible(entry.key)).toBe(true);
    first.landmarkView.setOverlayEnabled(true);
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
    first.landmarkView.dispose();
  });

  it('draws one copy over three models until the last is hidden', () => {
    const models = [model('2.25.8001'), model('2.25.8002'), model('2.25.8003')];
    const first = view(models);
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
    models.forEach(({ instance }, i) => {
      instance.visible = false;
      first.landmarkView.evaluate();
      expect(drawnKeys(first)).toHaveLength(i < 2 ? entry.set.landmarks.length : 0);
    });
    expect(placement().placed).toBe(false);
    first.landmarkView.dispose();
  });
});

describe('placement and statuses', () => {
  it('draws a frame-only model without asking, marked as inferred', () => {
    const first = view([
      model('2.25.8101', { SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined }),
      model('2.25.8102', { SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined }),
    ]);
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
    const { sources } = getLandmarkStatus('ds-view-1');
    // One set, listed once under its imaging, with both models
    expect(sources).toHaveLength(1);
    expect(sources[0].sets.map(set => set.key)).toEqual([entry.key]);
    expect(sources[0].models).toEqual([
      expect.objectContaining({ key: '2.25.8101', placed: true, alignment: 'frame-only', shown: true }),
      expect.objectContaining({ key: '2.25.8102', placed: true, alignment: 'frame-only', shown: true }),
    ]);
    first.landmarkView.dispose();
  });

  it('keeps a failed check on its own model while another model shows the set', () => {
    const good = model('2.25.8201');
    const metres = model('2.25.8202', { MeasurementUnitsCodeSequence: [{ CodeValue: 'm', CodingSchemeDesignator: 'UCUM' }] });
    const first = view([good, metres]);
    const byKey = Object.fromEntries(getLandmarkStatus('ds-view-1').sources[0].models.map(m => [m.key, m]));
    expect(byKey['2.25.8202']).toMatchObject({ placed: false, warnings: expect.arrayContaining(['Placement check failed: outside the source volume']) });
    expect(byKey['2.25.8201']).toMatchObject({ placed: true, alignment: 'declared', warnings: [] });
    expect(placement().models[0].models.map(m => m.sopInstanceUID)).toEqual(['2.25.8201']);
    first.landmarkView.dispose();
  });

  it('never draws a model whose frame differs from the imaging it names, nor lists the set', () => {
    const first = view([model('2.25.8203', { FrameOfReferenceUID: '2.25.999' })]);
    expect(drawnKeys(first)).toEqual([]);
    expect(getLandmarkStatus('ds-view-1').sources).toEqual([]);
    first.landmarkView.dispose();
  });
});

describe('a series the model\'s source item rejects', () => {
  const OTHER = '2.25.7500';
  const OTHER_STUDY = '2.25.7501';
  // The set's source series and another scan in the same frame, in the set's study or another
  const withOtherScan = (study) => {
    const points = entry.set.landmarks.map(landmark => landmark.point);
    const other = sourceStore(study, OTHER, entry.set.frameOfReferenceUID, points);
    const stores = [store, other];
    const studies = [...new Set(stores.flatMap(each => each.getStudyInstanceUIDs()))];
    const seriesOf = uid => stores.flatMap(each => ((each.getStudy(uid) || {}).series || []));
    return {
      getStudyInstanceUIDs: () => studies,
      getStudy: uid => (studies.includes(uid) ? { StudyInstanceUID: uid, series: seriesOf(uid) } : undefined),
      getSeries: (studyUid, seriesUid) => seriesOf(studyUid).find(series => series.SeriesInstanceUID === seriesUid),
    };
  };
  const rejecting = study => ({
    ReferencedSOPInstanceUID: `${OTHER}.1`, SeriesInstanceUID: source, ...(study ? { StudyInstanceUID: study } : {}),
  });

  [['in the set\'s study', null], ['in another study', OTHER_STUDY]].forEach(([name, otherStudy]) => {
    it(`is not drawn by the shared frame, nor listed, ${name}`, () => {
      store = withOtherScan(otherStudy || entry.document.StudyInstanceUID);
      const first = view([model('2.25.8901', { SourceInstanceSequence: [rejecting(otherStudy)], ReferencedSeriesSequence: undefined })]);
      expect(drawnKeys(first)).toEqual([]);
      expect(getLandmarkStatus('ds-view-1').sources).toEqual([]);
      first.landmarkView.dispose();
    });

    it(`is drawn and listed again when another source item names it, ${name}`, () => {
      store = withOtherScan(otherStudy || entry.document.StudyInstanceUID);
      const first = view([model('2.25.8902', {
        SourceInstanceSequence: [rejecting(otherStudy), { ReferencedSOPInstanceUID: `${source}.1` }], ReferencedSeriesSequence: undefined,
      })]);
      expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
      const { sources } = getLandmarkStatus('ds-view-1');
      expect(sources.map(group => group.sets.map(set => [set.key, set.shown]))).toEqual([[[entry.key, true]]]);
      first.landmarkView.dispose();
    });
  });

  it('leaves another model in the frame drawing the set', () => {
    store = withOtherScan(entry.document.StudyInstanceUID);
    const first = view([
      model('2.25.8903', { SourceInstanceSequence: [rejecting(null)], ReferencedSeriesSequence: undefined }),
      model('2.25.8904', { SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined }),
    ]);
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
    expect(first.landmarkView.result.sets[0].placedOn).toEqual(['2.25.8904']);
    expect(getLandmarkStatus('ds-view-1').sources[0].sets.map(set => set.key)).toEqual([entry.key]);
    first.landmarkView.dispose();
  });
});

describe('selection', () => {
  it('a marker click selects its set and point once, without stepping', () => {
    const first = view([model('2.25.8001')]);
    const events = [];
    const subscription = landmarks.subscribe(({ type }) => events.push(type));
    first.landmarkView.selectMarker(`${entry.key}::1`);
    expect(landmarks.getCurrentLandmark()).toMatchObject({ key: entry.key, index: 1 });
    expect(events.filter(type => type === landmarks.EVENTS.SELECTION_CHANGED)).toHaveLength(1);
    expect(first.landmarkView.overlay.items.find(item => item.current).key).toBe(`${entry.key}::1`);
    subscription.unsubscribe();
    first.landmarkView.dispose();
  });

  it('turns the camera to the chosen landmark only while following', () => {
    const first = view([model('2.25.8001')]);
    landmarks.selectLandmark(entry.key, 0);
    expect(first.api.setCameraLookAt).not.toHaveBeenCalled();
    follow = true;
    landmarks.selectLandmark(entry.key, 1);
    expect(first.api.setCameraLookAt).toHaveBeenCalledTimes(1);
    // An orbit about the target: same target, same distance, no change of up or zoom
    const [{ position, target, up, fov, parallelScale }] = first.api.setCameraLookAt.mock.calls[0];
    expect(target).toEqual([0, 0, 0]);
    expect(Math.hypot(...position)).toBeCloseTo(400);
    expect([up, fov, parallelScale]).toEqual([undefined, undefined, undefined]);
    first.landmarkView.dispose();
  });
});

describe('two views', () => {
  it('load, switch and dispose: no stale targets, markers or listeners', () => {
    const first = view([model('2.25.8001')], { viewId: 'view-1', viewportIndex: 0 });
    const second = view([model('2.25.8002')], { viewId: 'view-2', viewportIndex: 1 });
    expect(placement().models.map(target => target.viewportIndex)).toEqual([0, 1]);

    first.landmarkView.dispose();
    expect(placement().models.map(target => target.viewportIndex)).toEqual([1]);
    expect(first.frameListeners.size).toBe(0);
    expect(first.api.container.querySelector('canvas')).toBeNull();
    expect(drawnKeys(second)).toHaveLength(entry.set.landmarks.length);
    expect(getLandmarkStatus('ds-view-1')).toBeNull();

    // A change after disposal reaches only the remaining view
    landmarks.setLandmarkSetVisible(entry.key, false);
    jest.runOnlyPendingTimers();
    expect(drawnKeys(second)).toEqual([]);

    second.landmarkView.dispose();
    expect(placement()).toMatchObject({ placed: false, reason: 'frame-not-loaded' });
  });
});


/** The store, with series added later and the events the view follows */
function liveStore(base) {
  const added = [];
  const listeners = [];
  const live = {
    ...base,
    EVENTS: { SERIES_ADDED: 'series-added' },
    subscribe: (event, listener) => { listeners.push(listener); return { unsubscribe: () => listeners.splice(listeners.indexOf(listener), 1) }; },
    getStudy: (uid) => {
      const study = base.getStudy(uid);
      return study ? { ...study, series: [...study.series, ...added] } : undefined;
    },
    getSeries: (studyUid, uid) => base.getSeries(studyUid, uid) || added.find(series => series.SeriesInstanceUID === uid),
    add: (series) => { added.push(series); listeners.forEach(listener => listener()); },
  };
  return live;
}

describe('metadata arriving after the models', () => {
  it('establishes lineage when the source scan arrives, without replacing the mesh', () => {
    const sourceSeries = store.getSeries(entry.document.StudyInstanceUID, source);
    store = liveStore({ ...store, getStudy: uid => ({ StudyInstanceUID: uid, series: [] }), getSeries: () => undefined });
    const late = model('2.25.8301', { ReferencedSeriesSequence: undefined });
    const first = view([late]);
    // The source series is not loaded yet: frame-only, and with no placement check, not drawn
    expect(drawnKeys(first)).toEqual([]);
    expect(placement().placed).toBe(false);
    store.add(sourceSeries);
    jest.runOnlyPendingTimers();
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
    expect(placement().placed).toBe(true);
    first.landmarkView.dispose();
  });

  it('follows a segmentation that arrives later to its imaging', () => {
    const SEG = '2.25.7300';
    const seg = { SeriesInstanceUID: SEG, StudyInstanceUID: entry.document.StudyInstanceUID, instances: [{
      SOPInstanceUID: `${SEG}.1`, SeriesInstanceUID: SEG, Modality: 'SEG', FrameOfReferenceUID: entry.set.frameOfReferenceUID,
      ReferencedSeriesSequence: [{ SeriesInstanceUID: source, ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: `${source}.1` }] }],
    }] };
    store = liveStore(store);
    const fromSeg = model('2.25.8302', { SourceInstanceSequence: [{ ReferencedSOPInstanceUID: `${SEG}.1` }], ReferencedSeriesSequence: undefined });
    const first = view([fromSeg]);
    const alignment = () => getLandmarkStatus('ds-view-1').sources[0].models[0].alignment;
    // Until then only the frame ties it to the imaging: inferred
    expect(alignment()).toBe('frame-only');
    store.add(seg);
    jest.runOnlyPendingTimers();
    expect(alignment()).toBe('declared');
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
    first.landmarkView.dispose();
  });

  it('withdraws markers, targets and the automatic placement together when a conflicting frame arrives', () => {
    const OTHER = '2.25.7400';
    store = liveStore(store);
    const conflicted = model('2.25.8303', {
      SourceInstanceSequence: [{ ReferencedSOPInstanceUID: `${source}.1` }, { ReferencedSOPInstanceUID: `${OTHER}.1` }],
    });
    const first = view([conflicted]);
    expect(drawnKeys(first)).toHaveLength(entry.set.landmarks.length);
    store.add({ SeriesInstanceUID: OTHER, StudyInstanceUID: entry.document.StudyInstanceUID, instances: [{
      SOPInstanceUID: `${OTHER}.1`, SeriesInstanceUID: OTHER, Modality: 'CT', SOPClassUID: '1.2.840.10008.5.1.4.1.1.2', FrameOfReferenceUID: '2.25.999',
    }] });
    jest.runOnlyPendingTimers();
    expect(drawnKeys(first)).toEqual([]);
    expect(placement().placed).toBe(false);
    expect(getLandmarkStatus('ds-view-1').sources).toEqual([]);
    first.landmarkView.dispose();
  });
});

describe('the status of the active view', () => {
  it('follows the active viewport, its overlay control, and what is drawn now', () => {
    let activeIndex = 1;
    const first = view([model('2.25.8501')], { viewId: 'a', displaySetInstanceUID: 'ds', viewportIndex: 0, active: () => activeIndex === 0 });
    const second = view([model('2.25.8501')], { viewId: 'b', displaySetInstanceUID: 'ds', viewportIndex: 1, active: () => activeIndex === 1 });
    second.landmarkView.setOverlayEnabled(false);
    const group = () => getLandmarkStatus('ds').sources[0];
    expect(getLandmarkStatus('ds')).toMatchObject({ active: true, overlayEnabled: false });
    expect(group().sets[0].shown).toBe(false);

    activeIndex = 0;
    first.landmarkView.publishStatus();
    second.landmarkView.publishStatus();
    expect(getLandmarkStatus('ds')).toMatchObject({ active: true, overlayEnabled: true });
    expect(group().sets[0].shown).toBe(true);

    // The last model hidden: placed, not shown
    first.api.getModelGroup().children[0].visible = false;
    first.landmarkView.evaluate();
    expect(group().sets[0].shown).toBe(false);
    expect(group().models[0]).toMatchObject({ placed: true, shown: false });

    // One view withdrawn: the other answers
    first.landmarkView.dispose();
    expect(getLandmarkStatus('ds')).toMatchObject({ overlayEnabled: false });
    second.landmarkView.dispose();
    expect(getLandmarkStatus('ds')).toBeNull();
  });

  it('a hidden set is placed but not shown', () => {
    const first = view([model('2.25.8502')]);
    landmarks.setLandmarkSetVisible(entry.key, false);
    jest.runOnlyPendingTimers();
    const group = getLandmarkStatus('ds-view-1').sources[0];
    expect(group.sets[0].shown).toBe(false);
    expect(group.models[0]).toMatchObject({ placed: true, shown: true });
    landmarks.setLandmarkSetVisible(entry.key, true);
    first.landmarkView.dispose();
  });
});

describe('a viewport that switches display sets', () => {
  it('leaves nothing of the previous display set behind', () => {
    const before = view([model('2.25.8601')], { viewId: 'vp', displaySetInstanceUID: 'ds-before' });
    expect(placement().models).toHaveLength(1);
    // The viewport releases the view of the old display set, then starts one for the new
    before.landmarkView.dispose();
    const unrelated = model('2.25.8602', { FrameOfReferenceUID: '2.25.999', SourceInstanceSequence: undefined, ReferencedSeriesSequence: undefined });
    const after = view([unrelated], { viewId: 'vp', displaySetInstanceUID: 'ds-after' });
    expect(getLandmarkStatus('ds-before')).toBeNull();
    expect(placement()).toMatchObject({ placed: false });
    expect(before.frameListeners.size).toBe(0);
    expect(drawnKeys(after)).toEqual([]);
    after.landmarkView.dispose();
  });
});


describe('same-named sets of two documents', () => {
  it('keep their own rows when one is hidden', () => {
    const dataset = fixture('landmarks-patient');
    landmarks.addLandmarkSetsOf({
      ...dataset, SOPInstanceUID: `${dataset.SOPInstanceUID}.2`, CurrentRequestedProcedureEvidenceSequence: [{ ReferencedSeriesSequence: [{ SeriesInstanceUID: source }] }],
    }, store);
    const twin = landmarks.getLandmarkSets().find(candidate => candidate.key !== entry.key && candidate.set.trackingUid === entry.set.trackingUid);
    const first = view([model('2.25.8701')]);
    landmarks.setLandmarkSetVisible(twin.key, false);
    jest.runOnlyPendingTimers();
    const { sets } = getLandmarkStatus('ds-view-1').sources[0];
    expect(sets.map(set => [set.key, set.shown])).toEqual([[entry.key, true], [twin.key, false]]);
    expect(new Set(sets.map(set => set.label)).size).toBe(2);
    // Each with its size and the colour its markers are drawn in (none set: the default applies)
    expect(sets[0]).toMatchObject({ count: entry.set.landmarks.length, color: landmarks.setColors(entry.set).Line || null });
    first.landmarkView.dispose();
  });
});
