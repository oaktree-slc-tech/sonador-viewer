import _ from 'lodash';

import React, { Component } from 'react';
import PropTypes from 'prop-types';

import OHIF, { utils, redux } from '@ohif/core';

const { TypedArrayProp } = OHIF.classes;

import * as THREE from 'three';
import {
  Timer,
  BoxBufferGeometry,
  AnimationMixer,
  Color,
  Mesh,
  Group,
  MeshBasicMaterial,
  MeshPhongMaterial,
  MeshStandardMaterial,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  WireFrame,
  PerspectiveCamera,
  HemisphereLight,
  DirectionalLight,
  AmbientLight,
  PointLight,
  Scene,
  WebGLRenderer,
  PMREMGenerator,
  Box3,
  Quaternion,
  Vector3,
  ACESFilmicToneMapping,
  SRGBColorSpace,
  LinearSRGBColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PCFSoftShadowMap,
} from 'three';

import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';


import CameraControls from 'camera-controls';
CameraControls.install({ THREE });

import { MIMETYPE_GLB, MIMETYPE_STL } from '../sopClassHandlers/OHIFDicom3DSopClassHandler.js';
import { lightAuthoredMaterials } from '../m3dCache/glbModelMaterials.js';
import { accumulateOrthographicZoom } from './cameraControlsFixes.js';
import { POINTER_BUTTONS, TrackballRotation, trackballRotate } from './trackballRotation.js';
import { ClipPlayback } from './clipPlayback.js';

// Fitted views keep this much room around the models (Cornerstone3D's inset multiplier)
const FIT_MARGIN = 1.1;

// Camera actions a mouse button can be bound to (setMouseActions) -> camera-controls ACTION names
export const MOUSE_ACTIONS = {
  none: 'NONE',
  rotate: 'ROTATE',
  pan: 'TRUCK',
  dolly: 'DOLLY',
  zoom: 'ZOOM',
};

export default class M3DModelView extends Component {
  // OHIF model view class (wraps a Three.js scene). Models are loaded from the modelFileUrl

  constructor(props) {
    super(props);

    this.container = React.createRef();
  }

  static propTypes = {
    modelType: PropTypes.string.isRequired,
    models: PropTypes.array.isRequired,
    onCreated: PropTypes.func,
    onDestroyed: PropTypes.func,
    cameraOptions: PropTypes.object.isRequired,
    dollyToCursor : PropTypes.bool.isRequired,
    cameraStart: PropTypes.array.isRequired,
    renderOptions: PropTypes.object.isRequired,
    defaultGeometryColor: PropTypes.node.isRequired,
    coordinateTransform: PropTypes.object.isRequired,
    interactionControlOptions: PropTypes.object.isRequired,
    lightOptions: PropTypes.object.isRequired,
    env: PropTypes.object.isRequired,
    deviceRenderDefault: PropTypes.number.isRequired,
    getStaticUrl: PropTypes.func.isRequired,
    onInteractionChange: PropTypes.func,
    onInteractionStart: PropTypes.func,
    onInteractionEnd: PropTypes.func,
    // 'perspective' (M3D default) or 'orthographic' (parallel projection, as Cornerstone3D's 3D
    // viewports use)
    projection: PropTypes.oneOf(['perspective', 'orthographic']),
    // 'm3d': the M3D viewer's lighting (tone mapping, shadows, hemisphere + directional lights).
    // 'vtk': VTK's default look, so the view can stand in for a Cornerstone3D 3D viewport: a
    // single headlight, Lambertian shading in display colour space, no tone mapping or shadows.
    lightingModel: PropTypes.oneOf(['m3d', 'vtk']),
    // Follow the container's size (ResizeObserver): needed where the view's container can change
    // size without a window or sidebar event, e.g. a flexlayout tab being resized
    observeResize: PropTypes.bool,
    // 'orbit': camera-controls' orbit about a fixed up axis (M3D default). 'trackball': the rotate
    // button turns the camera about its own up and right axes with no clamp, as Cornerstone3D's
    // TrackballRotateTool does, so the view handles like the VTK 3D viewports.
    rotation: PropTypes.oneOf(['orbit', 'trackball']),
  };

  static defaultProps = {
    cameraOptions: {
      fov: 35,
      near: 0.1,
      far: 100,
      offset: 0,
      farEdgeBuffer: 3,
    },
    dollyToCursor: true,
    cameraStart: [0, 0, 10],
    renderOptions: { antialias: true, alpha: true, },
    defaultGeometryColor: 0x049ef4,
    coordinateTransform: {},
    env: { sigma: 0.0 },
    interactionControlOptions: {
      target: [0, 0.5, 0],
      enableDamping: true,
    },
    lightOptions: {
      ambient: { color: 0x000000, intensity: 0.35, },
      hemisphere: { sky: 0xbfc7d1, ground: 0x202020, intensity: 0.35 },
      directional: [
        // Directional ights to be added to the scene. The unitPos vector will
        // be multipled by the spatial dimensions of the model for scaling.
        { color: 0xffffff, intensity: 2.6, unitPos: [1.8, 2.2, 2.2] },
        { color: 0xaabbd6, intensity: 0.7, unitPos: [-2.0, 1.0, 1.0] },
        { color: 0xffffff, intensity: 1.1, unitPos: [-1.2, 2.0, -2.0] },
      ],
      lights: [
        // Point lights to be added to the scene. The unitPos vector will be multipled
        // by the spatial dimensions of the model for scaling.
      ],
    },
    cine: {},
    deviceRenderDefault: 60,
    projection: 'perspective',
    lightingModel: 'm3d',
    observeResize: false,
    rotation: 'orbit',
  };

  initRenderer() {
    // Initialize renderer
    // @returns render instance
    const { renderOptions: roptions } = this.props;

    const renderer = new WebGLRenderer(roptions);
    renderer.setClearColor(0x000000, 1);

    if (this.props.lightingModel === 'vtk') {
      // VTK shades in display colour space: no output encoding, tone mapping or shadows
      renderer.outputColorSpace = LinearSRGBColorSpace;
      renderer.toneMapping = NoToneMapping;
      renderer.toneMappingExposure = 1;
      renderer.shadowMap.enabled = false;
      return renderer;
    }

    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.25;

    renderer.setClearColor(0x000000, 1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFSoftShadowMap;

    return renderer;
  }

  initClock() {
    // Frame timer for the render loop and animation playback (three's Timer; the delta is the
    // time between two update() calls)
    return new Timer();
  }

  initCamera(model, options) {
    // Initialize camera instance
    // @returns camera instance
    options = options || {};
    const {
      cameraOptions: defaultCameraOptions,
      cameraStart: defaultCameraStart,
    } = this.props;
    _.defaults(options, _.pick(defaultCameraOptions, 'fov', 'near', 'far', 'offset', 'farEdgeBuffer'));

    // Camera aspect ratio
    const aspect = this.container.current.clientWidth / this.container.current.clientHeight;

    if (this.props.projection === 'orthographic') {
      return this.initOrthographicCamera(model, aspect, options);
    }

    // Placeholder variables for calculating the camera settings based on
    const camera = new PerspectiveCamera(options.fov, aspect, options.near, options.far);
    if (!model) {
      camera.position.set(...defaultCameraStart);
      return camera;
    }

    const fit = this.getModelFit(model);
    const { size, center, radius } = fit;

    const fov = camera.fov * (Math.PI / 180);
    const fitHeightDistance = size.y / (2 * Math.tan(fov / 2));
    const fitWidthDistance =
      size.x / (2 * Math.tan(Math.atan(Math.tan(fov / 2) * aspect)));

    let distance = Math.max(fitHeightDistance, fitWidthDistance);
    distance += size.z * 0.75;

    if (_.isNumber(options.offset) && options.offset > 0) {
      distance *= options.offset;
    } else {
      distance *= 1.2;
    }

    camera.position.set(center.x, center.y, center.z + distance);
    camera.near = Math.max(0.01, radius / 100);
    camera.far = Math.max(100, distance + radius * options.farEdgeBuffer * 4);
    camera.updateProjectionMatrix();
    camera.lookAt(center);

    return camera;
  }

  initOrthographicCamera(model, aspect, options) {
    // Parallel-projection camera framing the model (the frustum's half height is the equivalent
    // of Cornerstone3D's parallelScale)
    const fit = this.getModelFit(model);
    const halfHeight = fit ? Math.max(fit.size.y, fit.size.x / aspect) * 0.6 : 1;
    const camera = new OrthographicCamera(
      -halfHeight * aspect, halfHeight * aspect, halfHeight, -halfHeight, options.near, options.far);

    if (!fit) {
      camera.position.set(...this.props.cameraStart);
      return camera;
    }

    const distance = fit.radius * 3;
    camera.position.set(fit.center.x, fit.center.y, fit.center.z + distance);
    this._setClippingPlanes(camera, distance, fit.radius);
    camera.lookAt(fit.center);
    return camera;
  }

  _setClippingPlanes(camera, distance, radius) {
    // Keep the whole model between the clipping planes wherever the camera is placed
    camera.near = Math.max(0.01, distance - radius * 2);
    camera.far = distance + radius * 2;
    camera.updateProjectionMatrix();
  }

  lightScene(model, scene) {
    // Add lignts to the scene
    const { lightOptions } = this.props;

    if (this.props.lightingModel === 'vtk') {
      // VTK's automatic light: a white headlight at the camera, shining at the focal point.
      // three's Lambert BRDF divides by pi, so intensity pi gives VTK's colour * max(N.L, 0).
      const headlight = new DirectionalLight(0xffffff, Math.PI);
      headlight.position.set(0, 0, 0);
      headlight.target.position.set(0, 0, -1);
      this.camera.add(headlight);
      this.camera.add(headlight.target);
      scene.add(this.camera);
      return;
    }

    // Create ambient light to provide some degree of lighting in case of no model.
    if (lightOptions.ambient) {
      const ambientLight = new AmbientLight(
        lightOptions.ambient.color,
        lightOptions.ambient.intensity
      );
      scene.add(ambientLight);
    }

    // Create hemisphere light
    if (lightOptions.hemisphere) {
      const hemisphereLight = new HemisphereLight(
        lightOptions.hemisphere.sky,
        lightOptions.hemisphere.ground,
        lightOptions.hemisphere.intensity
      );
      scene.add(hemisphereLight);
    }

    if (model) {
      // Calculate the size of the model
      const box = new Box3().setFromObject(model);
      const size = box.getSize(new Vector3());

      if (lightOptions.directional && lightOptions.directional.length) {
        
        // Add directional lights to scene
        _.each(lightOptions.directional, function (dl) {
          const dlight = new DirectionalLight(dl.color, dl.intensity);
          dlight.position.set(
            dl.unitPos[0] * size.x,
            dl.unitPos[1] * size.y,
            dl.unitPos[2] * size.z
          );
          scene.add(dlight);
        });
      }

      if (lightOptions.lights && lightOptions.lights.length) {
        
        // Add points lights to the scene
        _.each(lightOptions.lights, function (l) {
          const light = new PointLight(l.color, l.intensity, 0);
          light.position.set(
            l.unitPos[0] * size.x,
            l.unitPos[1] * size.y,
            l.unitPos[2] * size.y
          );
          scene.add(light);
        });
      }
    }
  }

  initGenerator(renderer) {
    // Initialize "Prefiltered, Mipmapped Radiance Environment Map (PMREM)" instance
    const generator = new PMREMGenerator(renderer);
    return generator;
  }

  initScene(renderer, generator) {
    // Initialize scene instance
    const { env } = this.props;

    // The environment light of a GLB scene. It is not the scene's environment: it is given to the
    // authored materials only, and Sonador models are lit as STL models are (glbModelMaterials.js).
    const scene = new Scene();
    if (generator && this.props.modelType === MIMETYPE_GLB) {
      this.environment = generator.fromScene(
        new RoomEnvironment(),
        env.sigma || 0
      ).texture;
    }

    return scene;
  }

  getModelFit(model) {
    // Retrieve the mdoel bounding box, size, center, maximum dimensions and 
    // interaction radius.

    if (!model) {
      return null;
    }

    const box = new Box3().setFromObject(model);
    const size = box.getSize(new Vector3());
    const center = box.getCenter(new Vector3());

    const maxDim = Math.max(size.x, size.y, size.z);
    const radius = size.length() * 0.5;

    return {
      box,
      size,
      center,
      maxDim,
      radius,
    };
  }

  initControls(renderer, camera, model) {
    // Initialize interactive controls for the scene
    const {
      interactionControlOptions: coptions,
      onInteractionChange,
      onInteractionStart,
      onInteractionEnd,
      dollyToCursor,
    } = this.props;

    // Initialize controls
    const controls = new CameraControls(camera, renderer.domElement);
    controls.dollyToCursor = dollyToCursor

    // Orthographic wheel zoom must accumulate like perspective dolly does (see cameraControlsFixes)
    if (camera.isOrthographicCamera) {
      accumulateOrthographicZoom(controls);
    }

    // Set controls orbit preferentially from the model center
    if (model) {
      const fit = this.getModelFit(model);
      controls.fitToBox(fit.box, false);
    } else if (coptions.target) {
      controls.setTarget(...coptions.target);
    }

    // Add interaction event handlers
    if (_.isFunction(onInteractionStart)) {
      controls.addEventListener('start', onInteractionStart);
    }
    if (_.isFunction(onInteractionEnd)) {
      controls.addEventListener('end', onInteractionEnd);
    }
    if (_.isFunction(onInteractionChange)) {
      controls.addEventListener('change', onInteractionChange);
    }

    // Smoothing: camera-controls smooths over `smoothTime` seconds (its default when unset);
    // `enableDamping: false` turns it off
    if (coptions.enableDamping === false) {
      controls.smoothTime = 0;
    } else if (_.isNumber(coptions.smoothTime)) {
      controls.smoothTime = coptions.smoothTime;
    }

    // Trackball rotation takes the rotate button (left, camera-controls' default) away from the
    // orbit; pan, dolly and zoom stay with camera-controls
    this._rotateButton = null;
    if (this.props.rotation === 'trackball') {
      controls.mouseButtons.left = CameraControls.ACTION.NONE;
      this._rotateButton = 'left';
      this._trackball = new TrackballRotation(renderer.domElement, {
        getButton: () => (this._rotateButton ? POINTER_BUTTONS[this._rotateButton] : -1),
        onRotate: (previous, current) => this._applyTrackballRotation(previous, current),
      });
    }

    controls.update()
    return controls;
  }

  _applyTrackballRotation(previous, current) {
    // One trackball drag step: turn the camera about the orbit target and hand the result to
    // camera-controls, keeping the screen-up (so roll is preserved)
    if (!this.camera || !this.controls) {
      return;
    }
    const rotated = trackballRotate({
      position: this.controls.getPosition(new Vector3()).toArray(),
      target: this.controls.getTarget(new Vector3()).toArray(),
      up: new Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion).toArray(),
      previous,
      current,
    });
    if (!rotated) {
      return;
    }
    this.camera.up.set(...rotated.up);
    this.controls.updateCameraUp();
    this.controls.setLookAt(...rotated.position, ...this.controls.getTarget(new Vector3()).toArray(), false);
    this.controls.update(0);
  }

  initMixer(model) {
    // Initialize mixer for animations
    const mixer = new AnimationMixer(model);
    return mixer;
  }

  loadModelData() {
    // Assemble the scene from the per-viewport instances hydrated from the M3D geometry cache.
    // Each model carries an already-hydrated Three.js instance (see hydrateM3DInstance):
    //   GLB -> { scene, animations }   STL -> Mesh (shared cached geometry, per-instance material)
    const { modelType, models, coordinateTransform } = this.props;

    // For GLB scenes, ensure that only a single model is defined.
    if (modelType == MIMETYPE_GLB && models && models.length > 1) {
      throw new Error(
        'Unable to create scene, only a single GLB file is supported per series by the viewer'
      );
    }

    // Models by geometryId: the props' models, plus any added later through addModel()
    this._models = new Map();
    _.each(models, (m) => {
      if (m && m.geometryId) {
        this._models.set(m.geometryId, m);
      }
    });

    let sceneData;
    _.each(models, function (m) {
      const inst = m.instance;
      if (!inst) {
        return;
      }

      if (inst.scene) {
        // GLB: a hydrated { scene, animations }
        sceneData = inst;
      } else {
        // STL: a hydrated Mesh
        if (!sceneData) {
          sceneData = {};
        }
        if (!sceneData.geometries) {
          sceneData.geometries = [];
        }
        sceneData.geometries.push(inst);
      }
    });

    this.sceneData = sceneData;
    this.model = sceneData ? sceneData.scene : undefined;

    // Add full model (GLB scene) to the scene
    if (this.model) {
      this.scene.add(this.model);
    }

    // Add STL geometries to the scene
    if (this.sceneData && this.sceneData.geometries && this.sceneData.geometries.length) {

      //  Create a group for the geometries and add all meshes to the group
      const mgroup = new Group();
      _.each(this.sceneData.geometries, function (g) { mgroup.add(g); });

      // Apply coordinate transformations
      if (coordinateTransform && coordinateTransform.rotation) {
        mgroup.rotation.setFromVector3(
          new Vector3(...coordinateTransform.rotation)
        );
      }

      // If no scene object under scene data, add the group as the scene.
      if (!this.sceneData.scene) {
        this.sceneData.scene = mgroup;
      }

      // If no model specified as part of an existing scene, make the group the model.
      if (!this.model) {
        this.model = mgroup;
      }
      this.modelGroup = mgroup;

      // Add the group to the scene
      this.scene.add(mgroup);
    }
  }

  getModelInstance(geometryId) {
    // Resolve the per-viewport Three.js instance (STL: Mesh) for an M3D geometry-cache id
    const model = this._models
      ? this._models.get(geometryId)
      : _.find(this.props.models, (m) => m.geometryId == geometryId);
    return model ? model.instance : undefined;
  }

  addModel(model) {
    // Add a single-mesh model to the scene after creation (e.g. a segment surface computed after
    // the view opened). The camera is not re-fitted.
    if (!model || !model.geometryId || !model.instance || !this.modelGroup) {
      return false;
    }
    this.removeModel(model.geometryId);
    this._models.set(model.geometryId, model);
    this.modelGroup.add(model.instance);
    return true;
  }

  removeModel(geometryId) {
    // Remove a model from the scene. Disposing its resources is the caller's responsibility.
    const model = this._models && this._models.get(geometryId);
    if (!model) {
      return undefined;
    }
    if (model.instance && model.instance.parent) {
      model.instance.parent.remove(model.instance);
    }
    this._models.delete(geometryId);
    return model;
  }

  getModels() {
    return this._models ? [...this._models.values()] : [];
  }

  setCameraLookAt({ position, target, up, fov, parallelScale }) {
    // Place the camera explicitly (e.g. to match another 3D view of the same world coordinates).
    // `parallelScale` (half the visible height, in world units) sets an orthographic camera's
    // zoom; `fov` (degrees) a perspective camera's.
    if (!this.camera || !this.controls || !position || !target) {
      return;
    }

    if (this.camera.isOrthographicCamera && _.isNumber(parallelScale) && parallelScale > 0) {
      const aspect = (this.camera.right - this.camera.left) / (this.camera.top - this.camera.bottom);
      this.camera.top = parallelScale;
      this.camera.bottom = -parallelScale;
      this.camera.left = -parallelScale * aspect;
      this.camera.right = parallelScale * aspect;
      this.controls.zoomTo(1, false);
    } else if (!this.camera.isOrthographicCamera && _.isNumber(fov) && fov > 0) {
      this.camera.fov = fov;
    }

    const fit = this.getModelFit(this.model);
    if (fit) {
      const distance = new Vector3(...position).distanceTo(fit.center);
      this._setClippingPlanes(this.camera, distance, fit.radius);
    }
    this.camera.updateProjectionMatrix();

    if (up) {
      this.camera.up.set(...up);
      this.controls.updateCameraUp();
    }
    this.controls.setLookAt(...position, ...target, false);
    this.controls.update(0);
  }

  getCameraLookAt() {
    // The camera as { position, target, up, fov | parallelScale }. `up` is the camera's screen
    // up in world space (orthogonal to the view direction), not the orbit axis.
    if (!this.camera || !this.controls) {
      return undefined;
    }
    const position = this.controls.getPosition(new Vector3()).toArray();
    const target = this.controls.getTarget(new Vector3()).toArray();
    const up = new Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize().toArray();

    if (this.camera.isOrthographicCamera) {
      return { position, target, up, parallelScale: (this.camera.top - this.camera.bottom) / 2 / this.camera.zoom };
    }
    return { position, target, up, fov: this.camera.fov };
  }

  setCameraOrientation({ viewPlaneNormal, viewUp }) {
    // Look at the models from a preset direction, with the whole model group fitted to the view.
    // `viewPlaneNormal` points from the models toward the camera; `viewUp` is screen up. Both are
    // given in the models' own coordinates (patient LPS for STL models) and turned with the model
    // group, so a view's coordinate transform (the STL viewer's, see OHIFDicomM3DViewport) does
    // not change which side of the patient a preset looks from. Returns false when there is
    // nothing to frame.
    const fit = this.getModelFit(this.model);
    if (!fit || !this.camera || !this.controls || !viewPlaneNormal || !viewUp) {
      return false;
    }

    this.model.updateWorldMatrix?.(true, false);
    const modelRotation = this.model.getWorldQuaternion
      ? this.model.getWorldQuaternion(new Quaternion())
      : new Quaternion();
    const normal = new Vector3(...viewPlaneNormal).applyQuaternion(modelRotation).normalize();
    const up = new Vector3(...viewUp).applyQuaternion(modelRotation).normalize();
    const right = new Vector3().crossVectors(up, normal);
    if (normal.lengthSq() === 0 || up.lengthSq() === 0 || right.lengthSq() === 0) {
      return false;
    }
    right.normalize();

    // Extent of the bounding box along a screen axis
    const { min, max } = fit.box;
    const corners = [min.x, max.x].flatMap(x => [min.y, max.y].flatMap(y => [min.z, max.z].map(z => new Vector3(x, y, z))));
    const extent = (axis) => {
      const projected = corners.map(corner => corner.dot(axis));
      return Math.max(...projected) - Math.min(...projected);
    };

    const aspect = this.camera.isOrthographicCamera
      ? (this.camera.right - this.camera.left) / (this.camera.top - this.camera.bottom)
      : this.camera.aspect;
    const halfHeight = (Math.max(extent(up), extent(right) / (aspect || 1)) / 2) * FIT_MARGIN;

    const distance = this.camera.isOrthographicCamera
      ? fit.radius * 3
      : halfHeight / Math.tan((this.camera.fov * Math.PI) / 360) + fit.radius;
    const position = fit.center.clone().addScaledVector(normal, distance);

    this.setCameraLookAt({
      position: position.toArray(),
      target: fit.center.toArray(),
      up: up.toArray(),
      parallelScale: halfHeight,
    });
    this._recordFitReference();
    return true;
  }

  setMouseActions(actions) {
    // Rebind the camera controls' mouse buttons, e.g. to free the left button for an editing tool.
    // `actions` maps left / middle / right / wheel to a camera action name (MOUSE_ACTIONS); a
    // button left out keeps its binding. Pass null to restore the bindings the view started with.
    if (!this.controls) {
      return;
    }
    if (!this._defaultMouseButtons) {
      this._defaultMouseButtons = { ...this.controls.mouseButtons };
      this._defaultRotateButton = this._rotateButton;
    }
    if (!actions) {
      Object.assign(this.controls.mouseButtons, this._defaultMouseButtons);
      this._rotateButton = this._defaultRotateButton;
      return;
    }
    const trackball = !!this._trackball;
    _.each(_.pick(actions, 'left', 'middle', 'right', 'wheel'), (name, button) => {
      const action = CameraControls.ACTION[MOUSE_ACTIONS[name]];
      if (_.isUndefined(action)) {
        return;
      }
      // Under trackball rotation the rotate button belongs to the trackball, not to the orbit
      if (trackball && name === 'rotate' && button !== 'wheel') {
        this.controls.mouseButtons[button] = CameraControls.ACTION.NONE;
        this._rotateButton = button;
        return;
      }
      this.controls.mouseButtons[button] = action;
      if (trackball && button === this._rotateButton) {
        this._rotateButton = null;
      }
    });
  }

  getCamera() {
    return this.camera;
  }

  setRenderingPaused(paused) {
    // Stop the render loop while the view is hidden, and restart it when shown
    const wasPaused = !!this._renderingPaused;
    this._renderingPaused = !!paused;
    if (wasPaused && !paused) {
      // The pause must not count as one frame
      this.clock.update();
      this.animate();
    }
  }

  setModelVisibility(geometryId, visible) {
    // Toggle the display of a single model within the scene
    const instance = this.getModelInstance(geometryId);
    if (instance) {
      instance.visible = !!visible;
    }
  }

  setModelWireframe(geometryId, wireframe) {
    // Toggle wireframe rendering for a single model. STL instances own their material
    // (hydrateM3DInstance), so the mutation stays local to this viewport.
    const instance = this.getModelInstance(geometryId);
    if (instance && instance.material) {
      instance.material.wireframe = !!wireframe;
    }
  }

  setModelColor(geometryId, color) {
    // Set the material colour of a single model (accepts hex strings or numeric colours)
    const instance = this.getModelInstance(geometryId);
    if (instance && instance.material && instance.material.color) {
      if (this.props.lightingModel === 'vtk') {
        // Display-space colours, as VTK uses them (no sRGB -> linear conversion)
        typeof color === 'number'
          ? instance.material.color.setHex(color, LinearSRGBColorSpace)
          : instance.material.color.setStyle(color, LinearSRGBColorSpace);
      } else {
        instance.material.color.set(color);
      }
    }
  }

  getModelPresentation(geometryId) {
    // Retrieve the current presentation state for a single model
    const instance = this.getModelInstance(geometryId);
    if (!instance) {
      return undefined;
    }
    return {
      visible: instance.visible,
      wireframe: instance.material ? !!instance.material.wireframe : false,
      color: instance.material && instance.material.color
        ? '#' + instance.material.color.getHexString() : undefined,
    };
  }

  resize() {
    // Set the scene aspect, size, and pixel ratios of the camera and renderer
    if (!this.container || !this.camera || !this.renderer) {
      throw new Error(
        'Unable to resize scene, invalid renderer or camera settings'
      );
    }

    // A hidden container (display: none) measures 0 x 0; sizing to it would leave the camera with
    // an invalid aspect. Keep the last size until the container is shown again.
    const { clientWidth, clientHeight } = this.container.current;
    if (!clientWidth || !clientHeight) {
      return false;
    }
    this._lastSize = { width: clientWidth, height: clientHeight };

    // Set camera's apsect ratio and update the viewing frustrum
    const aspect = clientWidth / clientHeight;
    if (this.camera.isOrthographicCamera) {
      // Keep the visible height; widen or narrow the frustum to the new aspect
      const halfHeight = (this.camera.top - this.camera.bottom) / 2;
      this.camera.left = -halfHeight * aspect;
      this.camera.right = halfHeight * aspect;
    } else {
      this.camera.aspect = aspect;
    }
    this.camera.updateProjectionMatrix();

    // Set renderer size and ratio
    this.renderer.setSize(
      this.container.current.clientWidth,
      this.container.current.clientHeight
    );
    this.renderer.setPixelRatio(window.devicePixelRatio);
    return true;
  }

  observeContainerResize() {
    // Resize (and redraw at once, since resizing clears the canvas) whenever the container changes
    // size, at most once per animation frame
    if (typeof ResizeObserver === 'undefined' || !this.container.current) {
      return;
    }

    this._resizeObserver = new ResizeObserver(() => {
      if (this._resizeFrame) {
        return;
      }
      this._resizeFrame = window.requestAnimationFrame(() => {
        this._resizeFrame = null;
        if (this._unmounted || !this.renderer) {
          return;
        }
        const { clientWidth, clientHeight } = this.container.current;
        if (this._lastSize && this._lastSize.width === clientWidth && this._lastSize.height === clientHeight) {
          return;
        }
        if (this.resize()) {
          this.renderScene();
        }
      });
    });
    this._resizeObserver.observe(this.container.current);
  }

  addFrameListener(listener) {
    // Called on every frame, after the camera is updated and before the scene is drawn: overlays
    // that follow the camera update here. Returns a function that removes the listener.
    if (!this._frameListeners) {
      this._frameListeners = new Set();
    }
    this._frameListeners.add(listener);
    return () => this._frameListeners && this._frameListeners.delete(listener);
  }

  _notifyFrame() {
    if (!this._frameListeners || !this._frameListeners.size) {
      return;
    }
    this._frameListeners.forEach((listener) => {
      try {
        listener(this.camera);
      } catch (error) {
        console.error('[M3DModelView] frame listener failed', error);
      }
    });
  }

  getModelGroup() {
    // The group that holds the STL models and carries the scene's coordinate transform
    return this.modelGroup;
  }

  getFitReference() {
    // The fitted view, as overlays measure magnification against it: the camera's distance to the
    // models' centre (perspective) or its visible half height (orthographic), at fit
    return this._fitReference;
  }

  _recordFitReference() {
    const fit = this.getModelFit(this.model);
    if (!fit || !this.camera) {
      this._fitReference = null;
      return;
    }
    this._fitReference = this.camera.isOrthographicCamera
      ? { halfHeight: (this.camera.top - this.camera.bottom) / 2 / (this.camera.zoom || 1) }
      : { distance: this.camera.position.distanceTo(fit.center), fov: this.camera.fov };
  }

  renderScene() {
    // Render scene contents
    if (!this.renderer || !this.scene || !this.camera) {
      throw new Error(
        'Unable to render scene, invalid renderer, camera, or scene settings'
      );
    }

    this.renderer.render(this.scene, this.camera);
  }

  // Animation playback (CINE toolbar): the animations of a GLB scene, selected by their index in
  // the file (clipPlayback.js). Times are in authored clip time; the speed scales playback only.

  getAnimations() {
    return this.playback ? this.playback.animations : [];
  }

  getAnimationState() {
    // { index, time, duration, playing } of the selected animation, or null without animations
    if (!this.playback) {
      return null;
    }
    const { selectedIndex, time, duration, playing } = this.playback;
    return { index: selectedIndex, time, duration, playing };
  }

  selectAnimation(index) {
    return this.playback ? this.playback.select(index) : false;
  }

  startAnimationPlayback() {
    if (!this.playback) {
      throw new Error('Unable to begin animation playback. No animations are defined in the scene.');
    }
    if (!this.playback.playing) {
      // The time stopped must not count as one frame
      this.clock.update();
      this.playback.play();
    }
  }

  stopAnimationPlayback() {
    if (this.playback) {
      this.playback.stop();
    }
  }

  setAnimationFrameRate(frate) {
    // The slider value over the device's frame rate: 60 is real time
    if (this.playback) {
      this.playback.setSpeed(frate / this.props.deviceRenderDefault);
    }
  }

  stepAnimation(direction) {
    // 'first' | 'previous' | 'next' | 'last' (keyframes of the selected animation)
    return this.playback ? this.playback.step(direction) : false;
  }

  animate() {
    // Begin scene playback: animation, interaction, and render loop
    if (this.model && !this._renderingPaused && !this._unmounted) {
      // Animate the model
      window.requestAnimationFrame(this.animate.bind(this));

      // The timer advances once per frame; CameraControls.update() needs the delta (seconds)
      // for its smoothing, and a missing delta corrupts its state (jitter, black frames on zoom).
      this.clock.update();
      const delta = this.clock.getDelta();

      if (this.playback) {
        this.playback.update(delta);
      }

      // Update navigation, let overlays follow the camera, and re-render
      this.controls.update(delta);
      this._notifyFrame();
      this.renderScene();
    }
  }

  async componentDidMount() {
    // Initialize Three.js container and components
    const { modelType } = this.props;

    // Create clock and renderer, add canvas element to the component, set initial size
    this.clock = this.initClock();
    this.renderer = this.initRenderer();
    this.container.current.append(this.renderer.domElement);

    //  Create scene and camera
    this.generator = this.initGenerator(this.renderer);
    this.scene = this.initScene(this.renderer, this.generator);

    // Load model data from file
    await this.loadModelData();
    if (this._unmounted) {
      return;
    }
    this._restoreMaterials = lightAuthoredMaterials(this.model, this.environment);

    // Initialize mixer and the playback of the scene's animations
    if (
      this.sceneData &&
      this.sceneData.animations &&
      this.sceneData.animations.length
    ) {
      this.mixer = this.initMixer(this.model);
      this.playback = new ClipPlayback(this.mixer, this.sceneData.animations);
    }

    // Create scene and controls
    this.camera = this.initCamera(this.model);
    this.controls = this.initControls(this.renderer, this.camera, this.model);
    this._recordFitReference();

    // Add lights to scene
    this.lightScene(this.model, this.scene);

    // Render scene
    this.resize();
    this.renderScene();

    // Trigger component callback and pass API reference
    const _component = this;
    if (this.props.onCreated) {
      const api = {
        container: this.container.current,
        renderer: this.renderer,
        scene: this.scene,
        model: this.model,
        sceneData: this.sceneData,
        resize: this.resize.bind(this),
        render: this.renderScene.bind(this),
        startAnimationPlayback: this.startAnimationPlayback.bind(this),
        stopAnimationPlayback: this.stopAnimationPlayback.bind(this),
        setAnimationFrameRate: this.setAnimationFrameRate.bind(this),
        getAnimations: this.getAnimations.bind(this),
        getAnimationState: this.getAnimationState.bind(this),
        selectAnimation: this.selectAnimation.bind(this),
        stepAnimation: this.stepAnimation.bind(this),
        getModelInstance: this.getModelInstance.bind(this),
        setModelVisibility: this.setModelVisibility.bind(this),
        setModelWireframe: this.setModelWireframe.bind(this),
        setModelColor: this.setModelColor.bind(this),
        getModelPresentation: this.getModelPresentation.bind(this),
        addModel: this.addModel.bind(this),
        removeModel: this.removeModel.bind(this),
        getModels: this.getModels.bind(this),
        setCameraLookAt: this.setCameraLookAt.bind(this),
        getCameraLookAt: this.getCameraLookAt.bind(this),
        setCameraOrientation: this.setCameraOrientation.bind(this),
        setRenderingPaused: this.setRenderingPaused.bind(this),
        setMouseActions: this.setMouseActions.bind(this),
        getCamera: this.getCamera.bind(this),
        getControls: () => this.controls,
        getModelGroup: this.getModelGroup.bind(this),
        getFitReference: this.getFitReference.bind(this),
        addFrameListener: this.addFrameListener.bind(this),
        _component: _component,
      };

      this.props.onCreated(api);

      // Begin interaction loop
      this.animate();
    }

    if (this.props.observeResize) {
      this.observeContainerResize();
    }
  }

  componentWillUnmount() {
    // Component is set to unmount: stop the animation loop, then release the controls and the
    // WebGL context (browsers cap the number of live contexts, so views that come and go must not
    // leak them). Models are released by their owners.
    this._unmounted = true;
    if (this._restoreMaterials) {
      this._restoreMaterials();
      this._restoreMaterials = null;
    }
    if (this.environment) {
      this.environment.dispose();
      this.environment = null;
    }
    if (this.generator && this.generator.dispose) {
      this.generator.dispose();
    }
    this.model = undefined;
    if (this.mixer) {
      this.mixer.stopAllAction();
    }
    this.playback = null;
    this._frameListeners = null;
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._resizeFrame) {
      window.cancelAnimationFrame(this._resizeFrame);
      this._resizeFrame = null;
    }
    if (this._trackball) {
      this._trackball.dispose();
      this._trackball = null;
    }
    if (this.controls) {
      this.controls.dispose();
    }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer.domElement?.remove();
    }
  }

  render() {
    const style = { width: '100%', height: '100%', position: 'relative' };
    const { getStaticUrl } = this.props;

    return (
      <div style={style}>
        <div ref={this.container} style={{ ...style, overflow: 'hidden' }} />
      </div>
    );
  }
}
