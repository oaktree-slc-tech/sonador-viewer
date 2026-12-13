/**
 * @jest-environment ../../platform/viewer/src/__tests__/jsdomEnvironment.js
 */
// The landmark overlay of the M3D view against real Three.js geometry: the sphere's size against the
// fitted view, occlusion by visible surfaces (not by camera depth), hover priority, click versus drag,
// the transform shared with the model group, and release of what it owns.

import {
  BoxGeometry, Group, Mesh, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera, Scene,
} from 'three';

jest.mock('@cornerstonejs/adapters', () => ({
  adaptersSR: { Cornerstone3D: { CodeScheme: { CodingSchemeDesignator: 'CORNERSTONEJS', codeValues: { CORNERSTONEFREETEXT: 'CORNERSTONEFREETEXT' } } } },
}), { virtual: true });
jest.mock('@cornerstonejs/core', () => ({ metaData: { get: () => undefined } }), { virtual: true });
jest.mock('../../../../platform/core/src/measurements/classes', () => ({ MeasurementApi: {} }));
jest.mock('../../../../platform/core/src/measurements/enums', () => {
  const Enums = { SREnums: jest.requireActual('../../../../platform/core/src/DICOMSR/enums').Enums, EVENTS: {}, Cornerstone3D: { sr: {} } };
  return { __esModule: true, default: Enums, Enums };
});

import * as drawing from '../../../cornerstone/src/utils/landmarkMarkerOverlay';
import * as markers from '../../../../platform/core/src/DICOMSR/landmarks/landmarkMarkers';
import * as volumeView from '../../../../platform/core/src/DICOMSR/landmarks/landmarkVolumeView';
import { DEFAULT_DIAMETER_MM, LandmarkOverlay, occludes, sphereDiameter } from './landmarkOverlay';

const WIDTH = 400;
const HEIGHT = 300;

function elementOfSize(width = WIDTH, height = HEIGHT) {
  const element = document.createElement('div');
  Object.defineProperty(element, 'clientWidth', { value: width });
  Object.defineProperty(element, 'clientHeight', { value: height });
  document.body.appendChild(element);
  return element;
}

function perspectiveAt(distance) {
  const camera = new PerspectiveCamera(35, WIDTH / HEIGHT, 0.1, 5000);
  camera.position.set(0, 0, distance);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

function setup({ fitDistance = 300, group = new Group() } = {}) {
  const scene = new Scene();
  scene.add(group);
  const element = elementOfSize();
  const selected = [];
  const overlay = new LandmarkOverlay({
    scene,
    getModelGroup: () => group,
    getFitReference: () => ({ distance: fitDistance, fov: 35 }),
    element,
    markers,
    volumeView,
    drawing,
    onSelect: key => selected.push(key),
  });
  return { scene, element, overlay, group, selected };
}

const item = (key, point, extra = {}) => ({
  key, setKey: key.split('::')[0], index: 0, point, shape: 'point', name: key, line: '#ff0000', text: '#ffffff', current: false, ...extra,
});

// Occlusion runs at most every 120 ms
const advance = (ms) => { jest.setSystemTime(Date.now() + ms); };

// jsdom draws nothing: a context that records what the overlay asks of it
let drawn;
beforeAll(() => {
  const record = name => (...args) => drawn.push([name, ...args]);
  HTMLCanvasElement.prototype.getContext = function getContext() {
    return new Proxy({}, {
      get: (target, name) => (name in target ? target[name] : record(name)),
      set: (target, name, value) => { target[name] = value; return true; },
    });
  };
});

beforeEach(() => {
  drawn = [];
  jest.useFakeTimers('modern');
});
afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
});

describe('sphere size', () => {
  it('is the nominal diameter at fit and zoomed out, and shrinks to keep its screen size zoomed in', () => {
    expect(sphereDiameter(2, 5, 5)).toBe(2);
    expect(sphereDiameter(2, 2, 5)).toBe(2);
    expect(sphereDiameter(2, 10, 5)).toBe(1);
    expect(sphereDiameter(2, 20, 5)).toBe(0.5);
  });

  it('keeps the projected diameter of the fitted view at two closer zooms', () => {
    const { overlay } = setup({ fitDistance: 300 });
    overlay.setLandmarks([item('a::0', [0, 0, 0])]);
    const projected = (distance) => {
      overlay.frame(perspectiveAt(distance));
      const { diameter } = overlay.describe()[0];
      const pixelsPerMm = (HEIGHT / 2) / (Math.tan((35 * Math.PI) / 360) * distance);
      return { diameter, pixels: diameter * pixelsPerMm };
    };
    const atFit = projected(300);
    expect(atFit.diameter).toBe(DEFAULT_DIAMETER_MM);
    [150, 60].forEach((distance) => {
      const zoomed = projected(distance);
      expect(zoomed.diameter).toBeLessThan(DEFAULT_DIAMETER_MM);
      expect(zoomed.pixels).toBeCloseTo(atFit.pixels, 5);
    });
    expect(projected(900).diameter).toBe(DEFAULT_DIAMETER_MM);
  });

  it('follows an orthographic zoom', () => {
    const { overlay } = setup();
    overlay.getFitReference = () => ({ halfHeight: 100 });
    overlay.setLandmarks([item('a::0', [0, 0, 0])]);
    const camera = new OrthographicCamera(-133, 133, 100, -100, 0.1, 1000);
    camera.position.set(0, 0, 300);
    camera.updateMatrixWorld();
    overlay.frame(camera);
    expect(overlay.describe()[0].diameter).toBe(2);
    camera.zoom = 4;
    camera.updateProjectionMatrix();
    overlay.frame(camera);
    expect(overlay.describe()[0].diameter).toBeCloseTo(0.5);
  });
});

describe('occlusion', () => {
  it('dims a landmark inside a closed surface from every side and keeps it selectable', () => {
    const { overlay, scene, element, selected } = setup();
    const head = new Mesh(new BoxGeometry(40, 40, 40), new MeshBasicMaterial());
    scene.add(head);
    overlay.setOccluders([head]);
    overlay.setLandmarks([item('set::0', [0, 0, 0])]);
    [[0, 0, 300], [300, 0, 0], [0, -300, 0], [-200, 200, 200]].forEach(([x, y, z]) => {
      advance(200);
      const camera = perspectiveAt(300);
      camera.position.set(x, y, z);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      overlay.frame(camera);
      expect(overlay.describe()[0].occluded).toBe(true);
    });
    // Its marker still answers a click at the centre of the view
    element.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 })));
    element.dispatchEvent(Object.assign(new MouseEvent('pointerup', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 })));
    expect(selected).toEqual(['set::0']);
  });

  it('does not count a point on the surface, hidden or wireframe models, or camera depth', () => {
    const { overlay, scene } = setup();
    const box = new Mesh(new BoxGeometry(40, 40, 40), new MeshBasicMaterial());
    scene.add(box);
    overlay.setLandmarks([item('surface::0', [0, 0, 20]), item('far::0', [0, 0, -400])]);
    overlay.setOccluders([box]);
    advance(200);
    overlay.frame(perspectiveAt(300));
    const occluded = Object.fromEntries(overlay.describe().map(({ key, occluded: value }) => [key, value]));
    // The far landmark is behind the box: occluded. The surface point is not
    expect(occluded).toEqual({ 'surface::0': false, 'far::0': true });

    box.visible = false;
    expect(occludes(box)).toBe(false);
    box.visible = true;
    box.material.wireframe = true;
    expect(occludes(box)).toBe(false);
    overlay.setOccluders([box]);
    advance(200);
    overlay.frame(perspectiveAt(300));
    expect(overlay.describe().every(({ occluded: value }) => value === false)).toBe(true);
  });
});

describe('pointer', () => {
  it('a drag over a marker selects nothing', () => {
    const { overlay, element, selected } = setup();
    overlay.setLandmarks([item('set::0', [0, 0, 0])]);
    overlay.frame(perspectiveAt(300));
    element.dispatchEvent(new MouseEvent('pointerdown', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 }));
    element.dispatchEvent(new MouseEvent('pointerup', { clientX: WIDTH / 2 + 30, clientY: HEIGHT / 2, button: 0 }));
    expect(selected).toEqual([]);
  });

  it('of two overlapping markers the nearer answers', () => {
    const { overlay, element, selected } = setup();
    overlay.setLandmarks([item('back::0', [0, 0, -50]), item('front::0', [0, 0, 50])]);
    overlay.frame(perspectiveAt(300));
    element.dispatchEvent(new MouseEvent('pointerdown', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 }));
    element.dispatchEvent(new MouseEvent('pointerup', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 }));
    expect(selected).toEqual(['front::0']);
  });

  it('no landmarks, no hit targets', () => {
    const { overlay, element, selected } = setup();
    overlay.setLandmarks([item('set::0', [0, 0, 0])]);
    overlay.frame(perspectiveAt(300));
    overlay.setLandmarks([]);
    overlay.frame(perspectiveAt(300));
    element.dispatchEvent(new MouseEvent('pointerdown', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 }));
    element.dispatchEvent(new MouseEvent('pointerup', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 }));
    expect(selected).toEqual([]);
  });
});

describe('transform and lifetime', () => {
  it('applies the model group transform once and leaves the stored coordinate alone', () => {
    const group = new Group();
    group.rotation.set(-Math.PI / 2, 0, 0);
    const { overlay } = setup({ group });
    const point = [0, 30, 0];
    overlay.setLandmarks([item('set::0', point)]);
    overlay.frame(perspectiveAt(300));
    const sphere = overlay.group.children[0];
    sphere.updateWorldMatrix(true, false);
    const world = sphere.getWorldPosition(new (require('three').Vector3)());
    // LPS y (posterior) turned onto -z by the group, once
    expect(world.toArray().map(v => Math.round(v))).toEqual([0, 0, -30]);
    expect(point).toEqual([0, 30, 0]);
    expect(sphere.position.toArray()).toEqual([0, 30, 0]);
  });

  it('a mesh moved after display moves no landmark', () => {
    const { overlay, scene } = setup();
    const mesh = new Mesh(new BoxGeometry(10, 10, 10), new MeshBasicMaterial());
    scene.add(mesh);
    overlay.setLandmarks([item('set::0', [5, 5, 5])]);
    overlay.frame(perspectiveAt(300));
    mesh.position.set(100, 0, 0);
    overlay.frame(perspectiveAt(300));
    expect(overlay.group.children[0].position.toArray()).toEqual([5, 5, 5]);
  });

  it('releases its spheres, canvas and listeners, never the models', () => {
    const { overlay, scene, element, selected } = setup();
    const model = new Mesh(new BoxGeometry(10, 10, 10), new MeshBasicMaterial());
    const disposed = jest.spyOn(model.geometry, 'dispose');
    scene.add(model);
    overlay.setOccluders([model]);
    overlay.setLandmarks([item('set::0', [0, 0, 0])]);
    overlay.frame(perspectiveAt(300));
    expect(element.querySelector('canvas.m3d-landmark-overlay')).not.toBeNull();
    overlay.dispose();
    expect(scene.children).toEqual([expect.any(Group), model]);
    expect(scene.children[0].name).not.toBe('landmark-overlay');
    expect(element.querySelector('canvas.m3d-landmark-overlay')).toBeNull();
    expect(disposed).not.toHaveBeenCalled();
    element.dispatchEvent(new MouseEvent('pointerdown', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 }));
    element.dispatchEvent(new MouseEvent('pointerup', { clientX: WIDTH / 2, clientY: HEIGHT / 2, button: 0 }));
    expect(selected).toEqual([]);
  });
});
