/**
 * @jest-environment ../../platform/viewer/src/__tests__/jsdomEnvironment.js
 */
// Sonador models and authored meshes in a GLB scene (ohif-viewers#182): the GLB goes through the
// M3D geometry loader (GLTFLoader), the per-viewport hydration and the model view's mount.

jest.mock('@cornerstonejs/core', () => ({ geometryLoader: { registerGeometryLoader: () => {} } }), { virtual: true });
jest.mock('@ohif/core', () => ({
  __esModule: true,
  default: { classes: {} },
  MODULE_TYPES: {},
  utils: {},
  redux: {},
}));

/* eslint-disable import/first */
import { BufferGeometry, Color, MeshStandardMaterial, Scene, Texture } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import { MIMETYPE_GLB } from '../sopClassHandlers/OHIFDicom3DSopClassHandler.js';
import M3DModelView from '../threejs/M3DModelView.js';
import { disposeM3DInstance, hydrateM3DInstance } from './hydrateM3DInstance.js';
import { M3D_GEOMETRY_TYPE, m3dGeometryLoader } from './m3dGeometryLoader.js';
import {
  SONADOR_MODEL_ROUGHNESS,
  isSonadorModelMaterial,
  lightAuthoredMaterials,
} from './glbModelMaterials.js';
/* eslint-enable import/first */

const { PRESENTATION_FIXTURE, buildPresentationFixtureGLB } = require('./__fixtures__/presentationFixture.js');

if (typeof global.TextDecoder === 'undefined') {
  global.TextDecoder = require('util').TextDecoder; // GLTFLoader reads the JSON chunk
}
if (typeof global.DOMRect === 'undefined') {
  global.DOMRect = class DOMRect {};
}

/** A GLB through the M3D geometry loader, as the cache loads it */
function loadPayload(options) {
  const glb = buildPresentationFixtureGLB(options);
  return m3dGeometryLoader('m3d:test', {
    fetchRawData: () => Promise.resolve(new Uint8Array(glb)),
    mimeType: MIMETYPE_GLB,
    sopInstanceUID: '1.2.826.0.1.3680043.8.498.182.9',
  }).promise;
}

/** Each mesh of a scene by name; GLTFLoader names the primitives of a mesh <node>_1, <node>_2 */
function meshes(root) {
  const found = {};
  root.traverse((object) => {
    if (object.isMesh) {
      found[object.name] = object;
    }
  });
  return found;
}

const linear = ([r, g, b]) => new Color().setRGB(r, g, b);

function expectColor(material, factor) {
  const expected = linear(factor);
  expect(material.color.r).toBeCloseTo(expected.r, 6);
  expect(material.color.g).toBeCloseTo(expected.g, 6);
  expect(material.color.b).toBeCloseTo(expected.b, 6);
}

function environment() {
  const texture = new Texture();
  texture.dispose = jest.fn();
  return texture;
}

describe('which meshes are Sonador models', () => {
  it('a node with the identity, each primitive of such a node; not a child node or an authored node', async () => {
    const { parsed } = await loadPayload();
    const all = meshes(parsed.scene);
    const model = name => isSonadorModelMaterial(all[name].material);

    expect(Object.keys(all).sort()).toEqual(['Femur', 'Implant', 'Marker', 'Pelvis_1', 'Pelvis_2'].sort());
    expect(model('Femur')).toBe(true);
    expect(model('Pelvis_1')).toBe(true);
    expect(model('Pelvis_2')).toBe(true);
    expect(model('Marker')).toBe(false);
    expect(model('Implant')).toBe(false);
  });
});

describe('extras that are not the identity of a node', () => {
  const MESH_ID = '1.2.826.0.1.3680043.8.498.182.7';

  it('on a mesh leave its material authored and lit; a node with the identity still opts in, its authored child lit', async () => {
    const meshOnly = await loadPayload({
      sonador: false,
      edit: (json) => { json.meshes[0].extras = { sonador_instance_id: MESH_ID }; },
    });
    const template = meshes(meshOnly.parsed.scene);
    // GLTFLoader merges the mesh's extras into the object of its node
    expect(template.Femur.userData.sonador_instance_id).toBe(MESH_ID);
    expect(isSonadorModelMaterial(template.Femur.material)).toBe(false);
    expect(template.Femur.material.roughness).toBeCloseTo(0.5, 6);

    const instance = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed: meshOnly.parsed });
    const env = environment();
    lightAuthoredMaterials(instance.scene, env);
    expect(meshes(instance.scene).Femur.material.envMap).toBe(env);

    // The same mesh extras with the identity on the nodes
    const withNodes = await loadPayload({
      edit: (json) => { json.meshes[0].extras = { sonador_instance_id: MESH_ID }; },
    });
    const lit = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed: withNodes.parsed });
    const litEnv = environment();
    lightAuthoredMaterials(lit.scene, litEnv);
    const shown = meshes(lit.scene);
    expect(isSonadorModelMaterial(shown.Femur.material)).toBe(true);
    expect(shown.Femur.material.envMap).toBeNull();
    expect(shown.Femur.material.roughness).toBe(SONADOR_MODEL_ROUGHNESS);
    expect(shown.Marker.material.envMap).toBe(litEnv);
  });

  it('on a primitive mesh of several primitives leave them authored', async () => {
    const { parsed } = await loadPayload({
      sonador: false,
      edit: (json) => { json.meshes[2].extras = { sonador_instance_id: MESH_ID }; },
    });
    const { Pelvis_1: Pelvis, Pelvis_2: pelvisMetal } = meshes(parsed.scene);
    expect(isSonadorModelMaterial(Pelvis.material)).toBe(false);
    expect(isSonadorModelMaterial(pelvisMetal.material)).toBe(false);
  });

  it('on a material of the file do not keep the environment from an authored mesh', async () => {
    const { parsed } = await loadPayload({
      sonador: false,
      edit: (json) => { json.materials[0].extras = { m3dSonadorModel: true }; },
    });
    const template = meshes(parsed.scene);
    expect(template.Femur.material.userData.m3dSonadorModel).toBe(true);
    expect(isSonadorModelMaterial(template.Femur.material)).toBe(false);

    const instance = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed });
    const env = environment();
    lightAuthoredMaterials(instance.scene, env);
    expect(meshes(instance.scene).Femur.material.envMap).toBe(env);
  });
});

describe('a tagged node with a camera', () => {
  // Implant is an untagged child of Pelvis here
  const implantUnderPelvis = (json) => {
    json.scenes[0].nodes = [0, 2];
    json.nodes[2].children = [3];
  };
  const withCamera = (json) => {
    implantUnderPelvis(json);
    json.cameras = [{ type: 'perspective', perspective: { yfov: 0.7, znear: 0.01 } }];
    json.nodes[2].camera = 0;
  };

  it.each([
    ['without a camera', implantUnderPelvis],
    ['with a camera', withCamera],
  ])('%s keeps both primitives lit as a Sonador model, its untagged child authored and lit', async (_, edit) => {
    const { parsed } = await loadPayload({ edit });
    const instance = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed });
    const env = environment();
    lightAuthoredMaterials(instance.scene, env);
    const shown = meshes(instance.scene);

    ['Pelvis_1', 'Pelvis_2'].forEach((name) => {
      expect(isSonadorModelMaterial(shown[name].material)).toBe(true);
      expect(shown[name].material.roughness).toBe(SONADOR_MODEL_ROUGHNESS);
      expect(shown[name].material.envMap).toBeNull();
    });
    expect(isSonadorModelMaterial(shown.Implant.material)).toBe(false);
    expect(shown.Implant.material.roughness).toBeCloseTo(0.3, 6);
    expect(shown.Implant.material.envMap).toBe(env);
  });

  it('puts the primitives in a group that is not the node, under the node', async () => {
    const glb = new Uint8Array(buildPresentationFixtureGLB({ edit: withCamera })).slice().buffer;
    const { scene, parser } = await new GLTFLoader().parseAsync(glb, '');
    const primitive = meshes(scene).Pelvis_1;
    const { associations } = parser;
    expect(associations.get(primitive.parent).nodes).toBeUndefined();
    expect(associations.get(primitive.parent.parent).nodes).toBe(2);
  });
});

describe('the material of a Sonador model', () => {
  it('has the base colour of the file and the roughness of an STL model (criterion 3)', async () => {
    const { parsed } = await loadPayload();
    const { Femur, Pelvis_1: Pelvis, Pelvis_2: pelvisMetal } = meshes(parsed.scene);

    expectColor(Femur.material, PRESENTATION_FIXTURE.BONE.baseColorFactor);
    expect(Femur.material.roughness).toBe(SONADOR_MODEL_ROUGHNESS);
    expect(Femur.material.metalness).toBe(0);
    expect(Femur.material.envMap).toBeNull();
    // One material of the file, one material for the models that use it
    expect(Pelvis.material).toBe(Femur.material);
    expectColor(pelvisMetal.material, PRESENTATION_FIXTURE.METAL.baseColorFactor);
  });

  it('gets no environment light in a viewport', async () => {
    const { parsed } = await loadPayload();
    const instance = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed });
    lightAuthoredMaterials(instance.scene, environment());
    const { Femur, Pelvis_1: Pelvis, Pelvis_2: pelvisMetal } = meshes(instance.scene);
    [Femur, Pelvis, pelvisMetal].forEach(mesh => expect(mesh.material.envMap).toBeNull());
  });
});

describe('authored meshes', () => {
  it('in a GLB without Sonador models keep the materials of the file, lit by the environment (criterion 4)', async () => {
    const { parsed } = await loadPayload({ sonador: false });
    const shared = meshes(parsed.scene);
    Object.values(shared).forEach(mesh => expect(isSonadorModelMaterial(mesh.material)).toBe(false));
    expect(shared.Implant.material.metalness).toBe(1);
    expect(shared.Implant.material.roughness).toBeCloseTo(0.3, 6);
    expect(shared.Femur.material.roughness).toBeCloseTo(0.5, 6);

    const instance = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed });
    const env = environment();
    lightAuthoredMaterials(instance.scene, env);
    Object.entries(meshes(instance.scene)).forEach(([name, mesh]) => {
      const original = shared[name].material;
      expect(mesh.material).not.toBe(original);
      expect(mesh.material.envMap).toBe(env);
      expect(mesh.material.color.equals(original.color)).toBe(true);
      expect(mesh.material.metalness).toBe(original.metalness);
      expect(mesh.material.roughness).toBe(original.roughness);
      expect(mesh.material.envMapIntensity).toBe(original.envMapIntensity);
    });
  });

  it('next to Sonador models keep their material and environment light (criterion 5)', async () => {
    const { parsed } = await loadPayload();
    const { Implant, Marker, Pelvis_2: pelvisMetal } = meshes(parsed.scene);

    // The file's Metal material stays with the authored Implant; the Pelvis primitive has its own
    expect(Implant.material).not.toBe(pelvisMetal.material);
    expect(Implant.material.metalness).toBe(1);
    expect(Implant.material.roughness).toBeCloseTo(0.3, 6);
    expectColor(Marker.material, PRESENTATION_FIXTURE.MARKER.baseColorFactor);

    const instance = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed });
    const env = environment();
    lightAuthoredMaterials(instance.scene, env);
    const lit = meshes(instance.scene);
    expect(lit.Implant.material.envMap).toBe(env);
    expect(lit.Marker.material.envMap).toBe(env);
    expect(lit.Femur.material.envMap).toBeNull();
  });
});

describe('two viewports of one GLB (criterion 7)', () => {
  it('light their own instances; releasing one restores its shared materials and leaves the other lit', async () => {
    const { parsed } = await loadPayload();
    const template = meshes(parsed.scene);
    const first = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed });
    const second = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed });
    const firstEnv = environment();
    const secondEnv = environment();
    const restoreFirst = lightAuthoredMaterials(first.scene, firstEnv);
    lightAuthoredMaterials(second.scene, secondEnv);

    const firstImplant = meshes(first.scene).Implant;
    const secondImplant = meshes(second.scene).Implant;
    expect(firstImplant.material).not.toBe(secondImplant.material);
    expect(firstImplant.material.envMap).toBe(firstEnv);
    expect(secondImplant.material.envMap).toBe(secondEnv);
    expect(template.Implant.material.envMap).toBeNull();
    [first, second].forEach(({ scene }) => {
      const { Femur, Pelvis_1: Pelvis, Pelvis_2: pelvisMetal } = meshes(scene);
      [Femur, Pelvis, pelvisMetal].forEach(mesh => expect(mesh.material.envMap).toBeNull());
    });

    const firstClone = firstImplant.material;
    const disposed = jest.fn();
    firstClone.addEventListener('dispose', disposed);
    restoreFirst();
    disposeM3DInstance(first, M3D_GEOMETRY_TYPE.GLB);

    expect(disposed).toHaveBeenCalledTimes(1);
    expect(firstImplant.material).toBe(template.Implant.material);
    expect(secondImplant.material.envMap).toBe(secondEnv);
    expect(meshes(first.scene).Femur.material).toBe(template.Femur.material);
    expect(meshes(second.scene).Femur.material.envMap).toBeNull();
  });
});

describe('an STL model (criterion 6)', () => {
  it('keeps the material createModelMaterial builds', () => {
    const mesh = hydrateM3DInstance({
      type: M3D_GEOMETRY_TYPE.STL,
      parsed: new BufferGeometry(),
      meta: { color: '#ffeeaa' },
    });
    expect(mesh.material).toBeInstanceOf(MeshStandardMaterial);
    expect(mesh.material.color.getHexString()).toBe('ffeeaa');
    expect(mesh.material.roughness).toBe(0.9);
    expect(mesh.material.envMapIntensity).toBe(0);
    expect(mesh.material.envMap).toBeNull();
  });
});

describe('the model view of a GLB', () => {
  async function mountView(models, modelType = MIMETYPE_GLB) {
    const env = environment();
    const view = new M3DModelView({ ...M3DModelView.defaultProps, modelType, models });
    view.container = { current: { append: () => {}, clientWidth: 400, clientHeight: 300 } };
    view.initRenderer = () => ({ domElement: { remove: () => {} }, render: () => {}, dispose: () => {}, forceContextLoss: () => {} });
    view.initGenerator = () => ({ fromScene: () => ({ texture: env }), dispose: jest.fn() });
    view.initControls = () => ({ update: () => {}, dispose: () => {} });
    view.lightScene = () => {};
    view.resize = () => {};
    view.animate = () => {};
    await view.componentDidMount();
    return { view, env };
  }

  it('gives the environment to the authored materials, not to the scene; unmounting restores and disposes', async () => {
    const { parsed } = await loadPayload();
    const instance = hydrateM3DInstance({ type: M3D_GEOMETRY_TYPE.GLB, parsed });
    const template = meshes(parsed.scene);
    const { view, env } = await mountView([{ geometryId: 'm3d:test', instance, modelType: MIMETYPE_GLB }]);

    expect(view.scene).toBeInstanceOf(Scene);
    expect(view.scene.environment).toBeNull();
    const shown = meshes(view.model);
    expect(shown.Implant.material.envMap).toBe(env);
    expect(shown.Femur.material.envMap).toBeNull();

    const generator = view.generator;
    view.componentWillUnmount();
    expect(meshes(instance.scene).Implant.material).toBe(template.Implant.material);
    expect(env.dispose).toHaveBeenCalled();
    expect(generator.dispose).toHaveBeenCalled();
  });
});
