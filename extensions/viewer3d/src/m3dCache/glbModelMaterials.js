// Materials of a GLB scene: Sonador models and authored meshes (ohif-viewers#182).
//
// A Sonador model (a mesh of a glTF node that carries `sonador_instance_id` in its extras) is lit as
// an STL model is: by the scene's lights only, with no environment light. An authored mesh keeps
// the material of the file and the environment light.
//
// Since three r163, `envMapIntensity` attenuates only a material's own `envMap`, and every lit
// standard, Lambert or Phong material takes `scene.environment`. A GLB scene therefore has no
// `scene.environment`; each viewport gives its authored materials the environment as `envMap`.
// A PMREM environment belongs to the renderer that generated it, so those materials are clones
// owned by the viewport, not the materials the cached template shares between viewports.

export const SONADOR_INSTANCE_KEY = 'sonador_instance_id';

// The roughness of a Sonador model, as createModelMaterial gives an STL model
export const SONADOR_MODEL_ROUGHNESS = 0.9;

// The materials prepareSonadorModels made, shared by every viewport's instance of the scene. Kept
// here, not in `userData`, which GLTFLoader fills from the extras of the file.
const sonadorModelMaterials = new WeakSet();

const materialsOf = mesh => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean);

function mapMaterials(mesh, fn) {
  mesh.material = Array.isArray(mesh.material) ? mesh.material.map(fn) : fn(mesh.material);
}

/**
 * The index of the glTF node an object of a parsed scene belongs to: that of the nearest object, the
 * object itself or an ancestor, that the parser associates with a node. GLTFLoader puts the meshes
 * of a multi-primitive mesh in a group, and a node with a mesh and a camera in a further group,
 * neither of which is a node itself. A child node stops the search, with or without an ID.
 */
function nodeIndexOf(object, associations) {
  if (!associations) {
    return undefined;
  }
  for (let current = object; current; current = current.parent) {
    const association = associations.get(current);
    if (association && association.nodes !== undefined) {
      return association.nodes;
    }
  }
  return undefined;
}

/**
 * True when `mesh` is a Sonador model: the glTF node it belongs to carries `sonador_instance_id` in
 * its extras. Read from the file's node, since GLTFLoader merges the extras of a node and of its
 * mesh into one `userData`.
 *
 * @param {THREE.Mesh} mesh
 * @param {GLTFParser} parser - the parser of the scene (its `json` and `associations`)
 */
export function isSonadorModelMesh(mesh, parser) {
  const nodes = parser && parser.json && parser.json.nodes;
  const index = nodeIndexOf(mesh, parser && parser.associations);
  const node = nodes && index !== undefined ? nodes[index] : undefined;
  return Boolean(node && node.extras && node.extras[SONADOR_INSTANCE_KEY]);
}

export const isSonadorModelMaterial = material => Boolean(material) && sonadorModelMaterials.has(material);

/**
 * Gives each Sonador model of a parsed GLB scene its own material: the material of the file, with
 * its colour unchanged and the roughness of an STL model. Run once on the cached template, so the
 * materials stay owned by the cache entry. A material the file shares with an authored mesh is
 * left to that mesh.
 *
 * @returns {number} the number of Sonador model meshes
 */
export function prepareSonadorModels(scene, parser) {
  const modelMaterials = new Map();
  let count = 0;
  scene.traverse((object) => {
    if (!object.isMesh || !isSonadorModelMesh(object, parser)) {
      return;
    }
    count += 1;
    mapMaterials(object, (material) => {
      if (!material || isSonadorModelMaterial(material)) {
        return material;
      }
      if (!modelMaterials.has(material)) {
        const model = material.clone();
        if ('roughness' in model) {
          model.roughness = SONADOR_MODEL_ROUGHNESS;
        }
        sonadorModelMaterials.add(model);
        modelMaterials.set(material, model);
      }
      return modelMaterials.get(material);
    });
  });

  // A replaced material still used by an authored mesh stays; the others were never rendered
  const inUse = new Set();
  scene.traverse(object => object.isMesh && materialsOf(object).forEach(m => inUse.add(m)));
  modelMaterials.forEach((model, original) => {
    if (!inUse.has(original)) {
      original.dispose();
    }
  });
  return count;
}

// The materials three lights with `scene.environment` when they have no `envMap` of their own
const takesEnvironment = material =>
  Boolean(material) &&
  !material.envMap &&
  Boolean(material.isMeshStandardMaterial || material.isMeshLambertMaterial || material.isMeshPhongMaterial);

/**
 * Lights the authored meshes of one viewport's GLB instance with `environment`. Each authored
 * material that would take the scene environment is replaced on this instance by a clone with
 * `environment` as its `envMap`. Sonador models are left without environment light.
 *
 * @param {THREE.Object3D} root - the viewport's hydrated GLB scene
 * @param {THREE.Texture} environment - the viewport's PMREM environment
 * @returns {Function} restores the shared materials and disposes the clones
 */
export function lightAuthoredMaterials(root, environment) {
  const replaced = [];
  if (!root || !environment) {
    return () => {};
  }
  const clones = new Map();
  root.traverse((object) => {
    if (!object.isMesh) {
      return;
    }
    const original = object.material;
    let changed = false;
    mapMaterials(object, (material) => {
      if (isSonadorModelMaterial(material) || !takesEnvironment(material)) {
        return material;
      }
      if (!clones.has(material)) {
        const lit = material.clone();
        lit.envMap = environment;
        clones.set(material, lit);
      }
      changed = true;
      return clones.get(material);
    });
    if (changed) {
      replaced.push({ mesh: object, original });
    } else {
      object.material = original;
    }
  });

  return () => {
    replaced.splice(0).forEach(({ mesh, original }) => {
      mesh.material = original;
    });
    clones.forEach(lit => lit.dispose());
    clones.clear();
  };
}
