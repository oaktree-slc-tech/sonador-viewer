// Synthetic GLB for the CINE tests (ohif-viewers#180, acceptance criterion 16): one node,
// "Mover", with a triangle mesh and two named animations that move it to different poses.
//
//   A (1.0 s): translation at 0, 0.5, 1.0 s (x 0 -> 1 -> 2); scale at 0, 0.25, 1.0 s
//              (1 -> 1.5 -> 1). Keyframes 0, 0.25, 0.5, 1.0: staggered, with 0 and 1.0 shared.
//   B (2.0 s): translation at 0, 1.0, 2.0 s (y 1 -> 3 -> 6); rotation about z at 0, 1.5, 2.0 s
//              (0 -> 90 -> 180 degrees). Keyframes 0, 1.0, 1.5, 2.0.
//
// Contains no patient data. Run with node to write the file:
//   node extensions/viewer3d/src/threejs/__fixtures__/cineFixture.js <out.glb>

const HALF_SQRT2 = Math.SQRT1_2;

const CINE_FIXTURE = {
  node: 'Mover',
  animations: {
    A: {
      duration: 1.0,
      keyframes: [0, 0.25, 0.5, 1.0],
      tracks: {
        translation: { times: [0, 0.5, 1.0], values: [0, 0, 0, 1, 0, 0, 2, 0, 0] },
        scale: { times: [0, 0.25, 1.0], values: [1, 1, 1, 1.5, 1.5, 1.5, 1, 1, 1] },
      },
    },
    B: {
      duration: 2.0,
      keyframes: [0, 1.0, 1.5, 2.0],
      tracks: {
        translation: { times: [0, 1.0, 2.0], values: [0, 1, 0, 0, 3, 0, 0, 6, 0] },
        rotation: { times: [0, 1.5, 2.0], values: [0, 0, 0, 1, 0, 0, HALF_SQRT2, HALF_SQRT2, 0, 0, 1, 0] },
      },
    },
  },
};

const COMPONENTS = { translation: 'VEC3', scale: 'VEC3', rotation: 'VEC4' };

/**
 * The fixture as a GLB (glTF 2.0 binary) ArrayBuffer. With `names`, the file holds one animation
 * for each entry, alternately with the tracks of A and B, named by the entry; an undefined entry
 * leaves that animation without a name.
 */
function buildCineFixtureGLB({ names = Object.keys(CINE_FIXTURE.animations) } = {}) {
  const arrays = [];
  const accessors = [];

  const addAccessor = (values, type, withBounds) => {
    const data = Float32Array.from(values);
    const accessor = {
      bufferView: arrays.length,
      componentType: 5126, // FLOAT
      count: data.length / { SCALAR: 1, VEC3: 3, VEC4: 4 }[type],
      type,
    };
    if (withBounds) {
      // Required for POSITION and for sampler inputs
      const size = { SCALAR: 1, VEC3: 3, VEC4: 4 }[type];
      accessor.min = [];
      accessor.max = [];
      for (let c = 0; c < size; c++) {
        const column = Array.from(data).filter((_, i) => i % size === c);
        accessor.min.push(Math.min(...column));
        accessor.max.push(Math.max(...column));
      }
    }
    arrays.push(data);
    accessors.push(accessor);
    return accessors.length - 1;
  };

  const position = addAccessor([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', true);

  const sources = Object.values(CINE_FIXTURE.animations);
  const animations = names.map((name, i) => {
    const { tracks } = sources[i % sources.length];
    const samplers = [];
    const channels = [];
    Object.entries(tracks).forEach(([path, { times, values }]) => {
      const input = addAccessor(times, 'SCALAR', true);
      const output = addAccessor(values, COMPONENTS[path], false);
      samplers.push({ input, output, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: 0, path } });
    });
    return name === undefined ? { samplers, channels } : { name, samplers, channels };
  });

  let byteOffset = 0;
  const bufferViews = arrays.map((data) => {
    const view = { buffer: 0, byteOffset, byteLength: data.byteLength };
    byteOffset += data.byteLength; // float data keeps every view 4-byte aligned
    return view;
  });

  const json = {
    asset: { version: '2.0', generator: 'Sonador Viewer CINE test fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: CINE_FIXTURE.node, mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: position } }] }],
    animations,
    buffers: [{ byteLength: byteOffset }],
    bufferViews,
    accessors,
  };

  const pad = (length) => (4 - (length % 4)) % 4;
  let jsonText = JSON.stringify(json);
  jsonText += ' '.repeat(pad(jsonText.length));
  const jsonBytes = new TextEncoder().encode(jsonText);
  const binLength = byteOffset + pad(byteOffset);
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
  let offset = 20 + jsonBytes.length;
  view.setUint32(offset, binLength, true);
  view.setUint32(offset + 4, 0x004e4942, true); // 'BIN\0'
  offset += 8;
  arrays.forEach((data) => {
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), offset);
    offset += data.byteLength;
  });
  return glb;
}

module.exports = { CINE_FIXTURE, buildCineFixtureGLB };

if (typeof require !== 'undefined' && require.main === module) {
  const out = process.argv[2] || 'cine-two-animations.glb';
  require('fs').writeFileSync(out, Buffer.from(buildCineFixtureGLB()));
  console.log(`Wrote ${out}`);
}
