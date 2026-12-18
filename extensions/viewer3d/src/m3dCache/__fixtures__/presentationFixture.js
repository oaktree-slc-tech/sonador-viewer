// Synthetic GLB for the presentation tests (ohif-viewers#182): Sonador models next to authored
// meshes. Contains no patient data.
//
//   Femur    node 0, mesh of one primitive, Sonador identity, material "Bone"
//   Marker   node 1, child of Femur, no identity, material "Marker"
//   Pelvis   node 2, mesh of two primitives, Sonador identity, materials "Bone" and "Metal"
//   Implant  node 3, no identity, material "Metal", which it shares with a primitive of Pelvis
//
// With { sonador: false } no node carries an identity (an authored GLB); `edit` may change the
// glTF JSON before it is written (extras on a mesh or a material). Run with node to write
// the file:  node extensions/viewer3d/src/m3dCache/__fixtures__/presentationFixture.js <out.glb>

const BONE = { baseColorFactor: [1.0, 0.855, 0.402, 1.0], metallicFactor: 0.0, roughnessFactor: 0.5 };
const METAL = { baseColorFactor: [0.6, 0.6, 0.62, 1.0], metallicFactor: 1.0, roughnessFactor: 0.3 };
const MARKER = { baseColorFactor: [0.1, 0.4, 0.9, 1.0], metallicFactor: 0.0, roughnessFactor: 0.6 };

const PRESENTATION_FIXTURE = { BONE, METAL, MARKER };

function buildPresentationFixtureGLB({ sonador = true, edit } = {}) {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const extras = uid => (sonador ? { extras: { sonador_instance_id: uid } } : {});
  const primitive = material => ({ attributes: { POSITION: 0 }, material });

  const json = {
    asset: { version: '2.0', generator: 'Sonador Viewer presentation test fixture' },
    scene: 0,
    scenes: [{ nodes: [0, 2, 3] }],
    nodes: [
      { name: 'Femur', mesh: 0, children: [1], ...extras('1.2.826.0.1.3680043.8.498.182.1') },
      { name: 'Marker', mesh: 1, translation: [0, 0, 1] },
      { name: 'Pelvis', mesh: 2, translation: [2, 0, 0], ...extras('1.2.826.0.1.3680043.8.498.182.2') },
      { name: 'Implant', mesh: 3, translation: [4, 0, 0] },
    ],
    meshes: [
      { name: 'Femur', primitives: [primitive(0)] },
      { name: 'Marker', primitives: [primitive(2)] },
      { name: 'Pelvis', primitives: [primitive(0), primitive(1)] },
      { name: 'Implant', primitives: [primitive(1)] },
    ],
    materials: [
      { name: 'Bone', pbrMetallicRoughness: BONE },
      { name: 'Metal', pbrMetallicRoughness: METAL },
      { name: 'Marker', pbrMetallicRoughness: MARKER },
    ],
    buffers: [{ byteLength: positions.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  };

  if (edit) {
    edit(json);
  }

  const pad = length => (4 - (length % 4)) % 4;
  let jsonText = JSON.stringify(json);
  jsonText += ' '.repeat(pad(jsonText.length));
  const jsonBytes = Uint8Array.from(jsonText, c => c.charCodeAt(0)); // ASCII
  const binLength = positions.byteLength + pad(positions.byteLength);
  const total = 12 + 8 + jsonBytes.length + 8 + binLength;

  const glb = new ArrayBuffer(total);
  const view = new DataView(glb);
  const bytes = new Uint8Array(glb);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  bytes.set(jsonBytes, 20);
  const offset = 20 + jsonBytes.length;
  view.setUint32(offset, binLength, true);
  view.setUint32(offset + 4, 0x004e4942, true); // 'BIN\0'
  bytes.set(new Uint8Array(positions.buffer), offset + 8);
  return glb;
}

module.exports = { PRESENTATION_FIXTURE, buildPresentationFixtureGLB };

if (typeof require !== 'undefined' && require.main === module) {
  const out = process.argv[2] || 'presentation-sonador-and-authored.glb';
  require('fs').writeFileSync(out, Buffer.from(buildPresentationFixtureGLB()));
  console.log(`Wrote ${out}`);
}
