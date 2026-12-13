/**
 * @jest-environment ../../platform/viewer/src/__tests__/jsdomEnvironment.js
 */
// Models in millimetres, centimetres and metres of the same shape, shown in two views from one shared
// geometry each: every view's mesh lies where the landmarks are, the fit is the same, surfaces hide
// what they enclose, and the cached geometry is never changed.

import {
  Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, Vector3,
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

import * as markers from '../../../../platform/core/src/DICOMSR/landmarks/landmarkMarkers';
import * as volumeView from '../../../../platform/core/src/DICOMSR/landmarks/landmarkVolumeView';
import * as drawing from '../../../cornerstone/src/utils/landmarkMarkerOverlay';
import { LandmarkOverlay } from '../threejs/landmarkOverlay';

import { applyModelUnits } from './modelUnits';

HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, n) => (n in t ? t[n] : () => {}), set: (t, n, v) => { t[n] = v; return true; } });

// A 40 mm cube centred at (100, -50, 20) mm, written in each unit
const UNITS = { mm: 1, cm: 10, m: 1000 };
const metadataIn = unit => ({ MeasurementUnitsCodeSequence: [{ CodeValue: unit, CodingSchemeDesignator: 'UCUM' }] });
function cubeIn(unit) {
  const factor = UNITS[unit];
  const geometry = new BoxGeometry(40 / factor, 40 / factor, 40 / factor);
  geometry.translate(100 / factor, -50 / factor, 20 / factor);
  return geometry;
}

/** A view: the M3D model group (turned as the STL viewer turns it) with a private mesh, and its overlay */
function view(geometry, unit) {
  const scene = new Scene();
  const group = new Group();
  group.rotation.set(-Math.PI / 2, 0, 0);
  const mesh = new Mesh(geometry, new MeshBasicMaterial());
  applyModelUnits(mesh, metadataIn(unit));
  group.add(mesh);
  scene.add(group);
  const element = document.createElement('div');
  Object.defineProperty(element, 'clientWidth', { value: 400 });
  Object.defineProperty(element, 'clientHeight', { value: 300 });
  const overlay = new LandmarkOverlay({
    scene, getModelGroup: () => group, getFitReference: () => null, element, markers, volumeView, drawing,
  });
  return { scene, group, mesh, overlay };
}

const rounded = vector => vector.toArray().map(v => Math.round(v * 1000) / 1000);

describe('a model shown in its declared unit', () => {
  const corner = [120, -30, 40];
  const centre = [100, -50, 20];

  Object.keys(UNITS).forEach((unit) => {
    it(`in ${unit}: vertices and landmarks coincide, the fit matches, and the surface occludes, in two views`, () => {
      const geometry = cubeIn(unit);
      const positions = Float32Array.from(geometry.attributes.position.array);
      const views = [view(geometry, unit), view(geometry, unit)];
      views.forEach(({ group, mesh, overlay }) => {
        overlay.setLandmarks([
          { key: 'set::0', setKey: 'set', index: 0, point: corner, shape: 'point', line: '#f00', text: '#fff' },
          { key: 'set::1', setKey: 'set', index: 1, point: centre, shape: 'point', line: '#f00', text: '#fff' },
        ]);
        overlay.setOccluders([mesh]);
        const camera = new PerspectiveCamera(35, 4 / 3, 0.1, 5000);
        camera.position.set(100, 300, 50);
        camera.lookAt(100, 20, 50);
        camera.updateMatrixWorld();
        overlay.frame(camera);

        // The fit box of the model group, in world space, is the cube in millimetres
        const box = new Box3().setFromObject(group);
        expect(rounded(box.getSize(new Vector3()))).toEqual([40, 40, 40]);
        // The cube's corner vertex and the corner landmark are at one world position
        const vertex = new Vector3(...corner.map(v => v / UNITS[unit]));
        mesh.updateWorldMatrix(true, false);
        const sphere = overlay.group.children.find(child => child.userData.landmarkKey === 'set::0');
        sphere.updateWorldMatrix(true, false);
        expect(rounded(mesh.localToWorld(vertex))).toEqual(rounded(sphere.getWorldPosition(new Vector3())));
        // The centre landmark is inside the surface; the corner one is on it
        expect(Object.fromEntries(overlay.describe().map(({ key, occluded }) => [key, occluded]))).toEqual({ 'set::0': false, 'set::1': true });
        overlay.dispose();
      });
      // The shared geometry is unchanged
      expect(Float32Array.from(geometry.attributes.position.array)).toEqual(positions);
      expect(views[0].mesh.geometry).toBe(views[1].mesh.geometry);
    });
  });

  it('is scaled once: a remounted mesh of the cached geometry, or a second application, gets the same scale', () => {
    const geometry = cubeIn('cm');
    const first = new Mesh(geometry, new MeshBasicMaterial());
    applyModelUnits(first, metadataIn('cm'));
    applyModelUnits(first, metadataIn('cm'));
    const remounted = new Mesh(geometry, new MeshBasicMaterial());
    applyModelUnits(remounted, metadataIn('cm'));
    expect([first.scale.x, remounted.scale.x]).toEqual([10, 10]);
  });

  it('leaves a model of unknown or unreadable unit as read', () => {
    const mesh = new Mesh(cubeIn('mm'), new MeshBasicMaterial());
    expect(applyModelUnits(mesh, {})).toBe(1);
    expect(applyModelUnits(mesh, { MeasurementUnitsCodeSequence: [{ CodeValue: 'mm' }, { CodeValue: 'm' }] })).toBe(1);
    expect(mesh.scale.x).toBe(1);
  });
});
