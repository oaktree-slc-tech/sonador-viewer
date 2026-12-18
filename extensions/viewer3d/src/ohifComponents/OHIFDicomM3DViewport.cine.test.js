/**
 * @jest-environment ../../platform/viewer/src/__tests__/jsdomEnvironment.js
 */
// CINE of a GLB through the path the Viewer uses for an M3D series (ohif-viewers#180, acceptance
// criteria 13, 16, 17 and 20 to 22): the SOP class handler's display set, the instance sources,
// the geometry-cache loader (GLTFLoader), per-viewport hydration, the M3D viewport and its model
// view, with the slot's CINE state in the viewports reducer. Only the WebGL renderer, the camera
// controls and the Cornerstone3D cache store are stand-ins.

import { TextDecoder, TextEncoder } from 'util';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { data as dcmjsData } from 'dcmjs';
import { Scene } from 'three';

import { buildCineFixtureGLB, CINE_FIXTURE } from '../threejs/__fixtures__/cineFixture';

global.TextEncoder = global.TextEncoder || TextEncoder;
global.TextDecoder = global.TextDecoder || TextDecoder;
global.IS_REACT_ACT_ENVIRONMENT = true;
if (typeof global.DOMRect === 'undefined') {
  global.DOMRect = class DOMRect {};
}

// The Cornerstone3D geometry cache: one load object per id, single-flighted, decached on removal
jest.mock('@cornerstonejs/core', () => {
  const loaders = {};
  const objects = new Map();
  return {
    cache: {
      getGeometryLoadObject: id => objects.get(id),
      removeGeometryLoadObject: (id) => {
        const loadObject = objects.get(id);
        objects.delete(id);
        if (loadObject && loadObject.decache) {
          loadObject.decache();
        }
      },
    },
    geometryLoader: {
      registerGeometryLoader: (scheme, loader) => { loaders[scheme] = loader; },
      loadAndCacheGeometry: (id, options) => {
        if (!objects.has(id)) {
          objects.set(id, loaders[id.split(':')[0]](id, options));
        }
        return objects.get(id).promise;
      },
    },
  };
}, { virtual: true });
jest.mock('@cornerstonejs/tools', () => ({ segmentation: { state: {}, segmentLocking: {} } }), { virtual: true });
jest.mock('@cornerstonejs/tools/enums', () => ({ SegmentationRepresentations: {} }), { virtual: true });

const mockFindDicomData = jest.fn();
jest.mock('@ohif/core', () => {
  const cine = jest.requireActual('../../../../platform/core/src/redux/cine.js');
  let uid = 0;
  const guid = () => `guid-${++uid}`;
  return {
    __esModule: true,
    default: {
      classes: {},
      display: { DisplaySetApi: {} },
      utils: {
        guid,
        DicomLoaderService: { findDicomDataPromise: (...args) => mockFindDicomData(...args) },
        color: { rgb2hex: () => '#ffffff' },
      },
      redux: { cine },
    },
    DicomMetadataStore: {},
    MODULE_TYPES: {},
    utils: { guid },
    redux: { cine },
    str2ab: (text) => Uint8Array.from(text, c => c.charCodeAt(0)).buffer,
  };
});

const mockToolbarProps = [];
jest.mock('@ohif/ui-next', () => ({
  Button: () => null,
  Icons: { ByName: () => null },
  ViewportCineToolbar: (props) => {
    mockToolbarProps.push(props);
    return <div data-cy="viewport-cine-toolbar" />;
  },
}), { virtual: true });
jest.mock('@ohif/extension-cornerstone', () => ({ utils: {}, components: {} }), { virtual: true });
jest.mock('@ohif/extension-vtk', () => ({
  LoadingIndicator: () => null, ViewOrientationMenu: () => null, applyViewOrientationToModelView: () => {},
}), { virtual: true });
jest.mock('@ohif/ui', () => ({ eventTypes: { sidebar: { toggle: 'sidebar-toggle' }, viewport: { update: 'viewport-update' } } }), { virtual: true });

/* eslint-disable import/first */
import reducer from '../../../../platform/core/src/redux/reducers/viewports.js';
import { setLayout, setViewportCine, setViewportSpecificData } from '../../../../platform/core/src/redux/actions.js';
import { getViewportCine } from '../../../../platform/core/src/redux/cine.js';
import OHIFDicom3DSopClassHandler, { ENCAPSULATED_OBJ, MIMETYPE_GLB } from '../sopClassHandlers/OHIFDicom3DSopClassHandler.js';
import { getM3DGeometryId, getReferenceCount, registerM3DGeometryLoader } from '../m3dCache';
import M3DModelView from '../threejs/M3DModelView.js';
import M3DCineToolbar from '../components/M3DCineToolbar.js';
import OHIFDicomM3DViewport from './OHIFDicomM3DViewport.js';
/* eslint-enable import/first */

registerM3DGeometryLoader();

const GLB = buildCineFixtureGLB();
const STUDY_UID = '1.2.826.0.1.3680043.8.498.180.1';

// ---------------------------------------------------------------------------------------------
// The series, as the Viewer's metadata gives it to the SOP class handler

function base64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

/** A Part 10 Encapsulated 3D object holding the fixture, as a WADO retrieve delivers it */
function part10(sopInstanceUID) {
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: ENCAPSULATED_OBJ,
    MediaStorageSOPInstanceUID: sopInstanceUID,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.826.0.1.3680043.8.498.180',
    _vrMap: { FileMetaInformationVersion: 'OB' },
  };
  const dataset = {
    SOPClassUID: ENCAPSULATED_OBJ,
    SOPInstanceUID: sopInstanceUID,
    StudyInstanceUID: STUDY_UID,
    Modality: 'M3D',
    MIMETypeOfEncapsulatedDocument: MIMETYPE_GLB,
    EncapsulatedDocument: GLB,
    _vrMap: { EncapsulatedDocument: 'OB' },
  };
  const dict = new dcmjsData.DicomDict(dcmjsData.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjsData.DicomMetaDictionary.denaturalizeDataset(dataset);
  return new Uint8Array(dict.write());
}

/** The display set of a series of one GLB instance; `inline` carries the document in the metadata */
function glbDisplaySet(sopInstanceUID, { inline = true } = {}) {
  const metadata = {
    SOPClassUID: ENCAPSULATED_OBJ,
    SOPInstanceUID: sopInstanceUID,
    Modality: 'M3D',
    MIMETypeOfEncapsulatedDocument: MIMETYPE_GLB,
    SeriesDescription: 'CINE fixture',
    ...(inline ? { EncapsulatedDocument: { InlineBinary: base64(GLB) } } : {}),
  };
  const instance = {
    getData: () => ({ metadata, wadouri: `wadouri:${sopInstanceUID}` }),
    getSOPInstanceUID: () => sopInstanceUID,
  };
  const series = {
    getFirstInstance: () => instance,
    getInstanceCount: () => 1,
    getData: () => ({}),
    getSeriesInstanceUID: () => `${sopInstanceUID}.series`,
    getInstanceByUID: uid => (uid === sopInstanceUID ? instance : undefined),
  };
  const study = { getData: () => ({ wadoRoot: '/dicom-web' }), getStudyInstanceUID: () => STUDY_UID };
  return OHIFDicom3DSopClassHandler.getDisplaySetFromSeries(series, study);
}

// ---------------------------------------------------------------------------------------------
// The viewport grid: the viewports reducer, and M3D viewports connected to their slots

function createGrid() {
  const grid = { state: reducer(undefined, { type: '@@INIT' }), viewports: [] };
  grid.dispatch = (action) => {
    grid.state = reducer(grid.state, action);
    grid.viewports.forEach(viewport => viewport.sync());
  };
  return grid;
}

/** An M3D viewport in slot `viewportIndex` of the grid, connected as react-redux would */
function addViewport(grid, viewportIndex, displaySet) {
  grid.dispatch(setViewportSpecificData(viewportIndex, displaySet));
  const slotProps = () => ({
    viewportData: { displaySet: grid.state.viewportSpecificData[viewportIndex], studies: [] },
    cine: getViewportCine({ viewports: grid.state }, viewportIndex),
    activeViewportIndex: grid.state.activeViewportIndex,
  });
  const viewport = new OHIFDicomM3DViewport({
    viewportIndex,
    setViewportSpecificData: data => grid.dispatch(setViewportSpecificData(viewportIndex, data)),
    setViewportCine: cine => grid.dispatch(setViewportCine(viewportIndex, cine)),
    getStaticUrl: () => undefined,
    servicesManager: {},
    ...slotProps(),
  });
  viewport.setState = (update, callback) => {
    const patch = typeof update === 'function' ? update(viewport.state, viewport.props) : update;
    viewport.state = { ...viewport.state, ...patch };
    if (callback) {
      callback();
    }
  };
  viewport.sync = () => {
    const prevProps = viewport.props;
    viewport.props = { ...prevProps, ...slotProps() };
    if (viewport.mounted) {
      viewport.componentDidUpdate(prevProps, viewport.state);
    }
  };
  viewport.mount = () => {
    viewport.componentDidMount();
    viewport.mounted = true;
  };
  viewport.unmount = () => {
    viewport.mounted = false;
    viewport.componentWillUnmount();
  };
  grid.viewports.push(viewport);
  return viewport;
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

async function waitForModels(viewport) {
  for (let i = 0; i < 50 && viewport.state.percentComplete !== 100; i++) {
    await flush();
  }
  expect(viewport.state.percentComplete).toBe(100);
}

/** Creates the viewport's model view as its render does; WebGL and the camera controls are stand-ins */
async function mountModelView(viewport) {
  const view = new M3DModelView({
    ...M3DModelView.defaultProps,
    modelType: viewport.state.modelType,
    models: viewport.state.models,
    onCreated: viewport.onModelLoaded,
  });
  view.container = { current: { append: () => {}, clientWidth: 400, clientHeight: 300 } };
  view.initRenderer = () => ({ domElement: { remove: () => {} }, render: () => {}, dispose: () => {}, forceContextLoss: () => {} });
  view.initGenerator = () => ({});
  view.initScene = () => new Scene();
  view.initControls = () => ({ update: () => {}, dispose: () => {} });
  view.lightScene = () => {};
  view.resize = () => {};
  view.animate = () => {};
  await view.componentDidMount();
  viewport.view = view;
  return view;
}

async function openViewport(grid, viewportIndex, displaySet) {
  const viewport = addViewport(grid, viewportIndex, displaySet);
  viewport.mount();
  await waitForModels(viewport);
  await mountModelView(viewport);
  return viewport;
}

/** One frame of the model view's render loop, `delta` seconds after the previous one */
const frame = (viewport, delta) => viewport.view.playback.update(delta);

/** The displayed transform of the animated node */
function pose(viewport) {
  const node = viewport.api.model.getObjectByName(CINE_FIXTURE.node);
  const round = values => values.map(v => Math.round(v * 1000) / 1000);
  return {
    position: round(node.position.toArray()),
    scale: round(node.scale.toArray()),
    rotationZ: Math.round(((2 * Math.atan2(node.quaternion.z, node.quaternion.w)) * 180) / Math.PI),
  };
}

function playbackOf(viewport) {
  const { index, time, playing } = viewport.api.getAnimationState();
  return { index, time: Math.round(time * 1000) / 1000, playing };
}

let grid;
const handlers = [];

beforeEach(() => {
  grid = createGrid();
  mockToolbarProps.length = 0;
  mockFindDicomData.mockReset();
});

afterEach(() => {
  grid.viewports.forEach((viewport) => {
    if (viewport.view) {
      viewport.view.componentWillUnmount();
    }
    viewport.unmount();
  });
  handlers.splice(0).forEach(({ root, host }) => {
    act(() => root.unmount());
    host.remove();
  });
});

function renderToolbar(viewport) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(<M3DCineToolbar api={viewport.api} cine={viewport.props.cine} setViewportCine={viewport.props.setViewportCine} />);
  });
  handlers.push({ root, host });
  return mockToolbarProps[mockToolbarProps.length - 1];
}

// ---------------------------------------------------------------------------------------------

describe('the fixture through the M3D loader', () => {
  it('loads from inline metadata and lists A and B, so the CINE button can show', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.1'));

    expect(viewport.api.getAnimations()).toEqual([
      { index: 0, name: 'A', duration: 1 },
      { index: 1, name: 'B', duration: 2 },
    ]);
    expect(grid.state.viewportSpecificData[0].m3d).toEqual({ animations: true });
    expect(viewport.view.playback.keyframes(0)).toEqual(CINE_FIXTURE.animations.A.keyframes);
    expect(viewport.view.playback.keyframes(1)).toEqual(CINE_FIXTURE.animations.B.keyframes);
  });

  it('loads from a Part 10 retrieve of the instance', async () => {
    mockFindDicomData.mockImplementation(displaySet => Promise.resolve(part10(displaySet.SOPInstanceUID)));
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.2', { inline: false }));

    expect(mockFindDicomData).toHaveBeenCalledTimes(1);
    expect(viewport.api.getAnimations().map(({ name }) => name)).toEqual(['A', 'B']);
  });

  it('shows the toolbar only while the slot\'s toolbar is open, with a drop-down of A and B, A selected (criterion 13)', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.3'));

    renderToolbar(viewport);
    expect(mockToolbarProps).toHaveLength(0);

    grid.dispatch(setViewportCine(0, { isOpen: true }));
    const props = renderToolbar(viewport);
    expect(props.animations).toEqual([{ index: 0, label: 'A' }, { index: 1, label: 'B' }]);
    expect(props.animationIndex).toBe(0);
    expect(props.readout).toBe('1.0x');
    expect(props.isPlaying).toBe(false);
  });
});

describe('selecting the animation (criterion 17)', () => {
  it('B after A while stopped, then back to A', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.4'));
    grid.dispatch(setViewportCine(0, { isOpen: true }));

    // A, stopped at its keyframe 0.25 s: scale 1.5
    renderToolbar(viewport).onNext();
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 0.25, playing: false });
    expect(pose(viewport)).toEqual({ position: [0.5, 0, 0], scale: [1.5, 1.5, 1.5], rotationZ: 0 });

    // B: its first frame at once, stopped; A no longer affects the node (scale back to 1)
    renderToolbar(viewport).onAnimationChange(1);
    expect(getViewportCine({ viewports: grid.state }, 0).animationIndex).toBe(1);
    expect(playbackOf(viewport)).toEqual({ index: 1, time: 0, playing: false });
    expect(pose(viewport)).toEqual({ position: [0, 1, 0], scale: [1, 1, 1], rotationZ: 0 });

    // Back to A: from its beginning; B's rotation no longer applies
    renderToolbar(viewport).onLast();
    expect(pose(viewport).rotationZ).toBe(180);
    renderToolbar(viewport).onAnimationChange(0);
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 0, playing: false });
    expect(pose(viewport)).toEqual({ position: [0, 0, 0], scale: [1, 1, 1], rotationZ: 0 });
  });

  it('B after A while playing, then back to A, keeps playing', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.5'));
    grid.dispatch(setViewportCine(0, { isOpen: true }));

    renderToolbar(viewport).onPlayPause();
    frame(viewport, 0.5);
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 0.5, playing: true });
    expect(pose(viewport).position).toEqual([1, 0, 0]);

    renderToolbar(viewport).onAnimationChange(1);
    expect(playbackOf(viewport)).toEqual({ index: 1, time: 0, playing: true });
    expect(pose(viewport)).toEqual({ position: [0, 1, 0], scale: [1, 1, 1], rotationZ: 0 });
    frame(viewport, 0.5);
    expect(playbackOf(viewport)).toEqual({ index: 1, time: 0.5, playing: true });
    expect(pose(viewport).position).toEqual([0, 2, 0]);

    renderToolbar(viewport).onAnimationChange(0);
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 0, playing: true });
    expect(pose(viewport).position).toEqual([0, 0, 0]);
    frame(viewport, 0.25);
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 0.25, playing: true });
    expect(pose(viewport)).toEqual({ position: [0.5, 0, 0], scale: [1.5, 1.5, 1.5], rotationZ: 0 });
  });
});

describe('speed and steps through the toolbar', () => {
  it('shows the speed as a multiplier; at 30 a clip takes twice as long (criterion 10)', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.6'));
    grid.dispatch(setViewportCine(0, { isOpen: true }));
    renderToolbar(viewport).onRateChange(30);
    expect(renderToolbar(viewport).readout).toBe('0.5x');

    renderToolbar(viewport).onPlayPause();
    frame(viewport, 1.0);
    expect(playbackOf(viewport).time).toBe(0.5);
  });

  it('after last, a stopped model shows the final pose and play starts from the beginning (criterion 18)', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.7'));
    grid.dispatch(setViewportCine(0, { isOpen: true }));
    renderToolbar(viewport).onLast();
    frame(viewport, 0.1);
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 1, playing: false });
    expect(pose(viewport).position).toEqual([2, 0, 0]);

    renderToolbar(viewport).onPlayPause();
    frame(viewport, 0.1);
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 0.1, playing: true });
  });

  it('next during playback moves to the next keyframe and keeps playing (criterion 19)', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.8'));
    grid.dispatch(setViewportCine(0, { isOpen: true, isPlaying: true }));
    frame(viewport, 0.1);
    renderToolbar(viewport).onNext();
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 0.25, playing: true });
    frame(viewport, 0.1);
    expect(playbackOf(viewport)).toEqual({ index: 0, time: 0.35, playing: true });
  });
});

describe('the toolbar of a playing viewport (criterion 20)', () => {
  it('closing stops it; reopening shows it stopped at the same position, animation and speed', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.9'));
    grid.dispatch(setViewportCine(0, { isOpen: true, animationIndex: 1, cineFrameRate: 30 }));
    grid.dispatch(setViewportCine(0, { isPlaying: true }));
    frame(viewport, 1.0);
    expect(playbackOf(viewport)).toEqual({ index: 1, time: 0.5, playing: true });

    grid.dispatch(setViewportCine(0, { isOpen: false }));
    expect(playbackOf(viewport)).toEqual({ index: 1, time: 0.5, playing: false });
    frame(viewport, 1.0);
    expect(playbackOf(viewport).time).toBe(0.5);

    grid.dispatch(setViewportCine(0, { isOpen: true }));
    const props = renderToolbar(viewport);
    expect(props.isPlaying).toBe(false);
    expect(props.animationIndex).toBe(1);
    expect(props.readout).toBe('0.5x');
    expect(playbackOf(viewport)).toEqual({ index: 1, time: 0.5, playing: false });
  });
});

describe('the same series in two viewports (criterion 21)', () => {
  it('keeps animation, speed and steps apart; stepping the inactive viewport moves only it', async () => {
    const displaySet = glbDisplaySet('1.2.3.10');
    const first = await openViewport(grid, 0, displaySet);
    const second = await openViewport(grid, 1, displaySet);
    expect(getReferenceCount(getM3DGeometryId('1.2.3.10'))).toBe(2);
    expect(grid.state.activeViewportIndex).toBe(0);

    grid.dispatch(setViewportCine(0, { isOpen: true, cineFrameRate: 60 }));
    grid.dispatch(setViewportCine(1, { isOpen: true, cineFrameRate: 30, animationIndex: 1 }));
    expect(playbackOf(first).index).toBe(0);
    expect(playbackOf(second).index).toBe(1);

    const before = pose(first);
    renderToolbar(second).onNext();
    expect(playbackOf(second)).toEqual({ index: 1, time: 1, playing: false });
    expect(pose(second).position).toEqual([0, 3, 0]);
    expect(pose(first)).toEqual(before);
    expect(playbackOf(first)).toEqual({ index: 0, time: 0, playing: false });

    grid.dispatch(setViewportCine(0, { isPlaying: true }));
    grid.dispatch(setViewportCine(1, { isPlaying: true }));
    frame(first, 0.5);
    frame(second, 0.5);
    expect(playbackOf(first).time).toBe(0.5);
    expect(playbackOf(second).time).toBe(1.25);
  });
});

describe('a series replaced while its model loads (criterion 22)', () => {
  function deferredRetrieve() {
    const pending = {};
    mockFindDicomData.mockImplementation(displaySet => new Promise((resolve) => {
      pending[displaySet.SOPInstanceUID] = () => resolve(part10(displaySet.SOPInstanceUID));
    }));
    return pending;
  }

  it('a late load changes nothing in the slot that holds the new series', async () => {
    const pending = deferredRetrieve();
    const viewport = addViewport(grid, 0, glbDisplaySet('1.2.3.11', { inline: false }));
    viewport.mount();
    await flush();

    // The slot is given another series before the first one's model arrives
    grid.dispatch(setViewportSpecificData(0, glbDisplaySet('1.2.3.12', { inline: false })));
    await flush();
    pending['1.2.3.12']();
    await waitForModels(viewport);
    await mountModelView(viewport);
    grid.dispatch(setViewportCine(0, { isOpen: true, animationIndex: 1 }));

    pending['1.2.3.11']();
    for (let i = 0; i < 10; i++) {
      await flush();
    }

    expect(viewport.state.models.map(({ geometryId }) => geometryId)).toEqual([getM3DGeometryId('1.2.3.12')]);
    expect(viewport.api.model).toBe(viewport.view.model);
    expect(grid.state.viewportSpecificData[0].SOPInstanceUID).toBe('1.2.3.12');
    expect(getViewportCine({ viewports: grid.state }, 0)).toEqual({ isOpen: true, isPlaying: false, animationIndex: 1 });
    expect(playbackOf(viewport).index).toBe(1);
    expect(getReferenceCount(getM3DGeometryId('1.2.3.11'))).toBe(0);
    expect(getReferenceCount(getM3DGeometryId('1.2.3.12'))).toBe(1);
  });

  it('a load that finishes after the viewport is gone keeps no model', async () => {
    const pending = deferredRetrieve();
    const viewport = addViewport(grid, 0, glbDisplaySet('1.2.3.13', { inline: false }));
    viewport.mount();
    await flush();
    viewport.unmount();
    grid.viewports.splice(grid.viewports.indexOf(viewport), 1);

    pending['1.2.3.13']();
    for (let i = 0; i < 10; i++) {
      await flush();
    }
    expect(viewport.state.models).toEqual([]);
    expect(getReferenceCount(getM3DGeometryId('1.2.3.13'))).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe('a series removed from the viewer', () => {
  it('the empty layout of the study reload unmounts the viewport, and the slot is not shown again', async () => {
    const viewport = await openViewport(grid, 0, glbDisplaySet('1.2.3.14'));
    grid.dispatch(setViewportCine(0, { isOpen: true }));

    // Removing a series reloads the study, which empties the layout; the grid then unmounts the viewport
    grid.dispatch(setLayout({ numRows: 1, numColumns: 1, viewports: [] }));
    viewport.view.componentWillUnmount();
    viewport.view = null;
    viewport.unmount();
    grid.viewports.splice(grid.viewports.indexOf(viewport), 1);

    // No layout entry comes back, so nothing mounts the removed series again
    expect(grid.state.layout.viewports).toEqual([]);
    expect(getReferenceCount(getM3DGeometryId('1.2.3.14'))).toBe(0);
  });
});
