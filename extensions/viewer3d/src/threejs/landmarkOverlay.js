// Landmark markers over the models of a Three.js view. Each landmark is drawn twice:
// - a sphere at its stored coordinate, in a group that carries the model group's transform (applied
//   once; moving a single mesh moves no landmark). The sphere is the configured diameter (2 mm by
//   default) at the fitted view and when zoomed out; zoomed in, it shrinks so that its size on screen
//   stays what it was at fit. Only the rendered sphere is scaled: the coordinate is never changed.
// - the camera-facing symbol, brackets, name plate and edge chevron of the other views (@ohif/core
//   DICOMSR landmarks.markers and landmarks.volumeView), drawn on a 2D canvas over the view at a fixed
//   size on screen.
//
// Occlusion is tested against the visible model surfaces, not camera depth: a landmark with a surface
// between it and the camera is drawn dimmed, its sphere seen through the surface, and stays
// selectable. Hidden models, models drawn as wireframe and transparent materials do not occlude.
// Occlusion is recomputed when the camera, the landmarks or the surfaces change, at most every
// OCCLUSION_INTERVAL ms; pointer movement only redraws the 2D layer.
//
// A click (a press and release without movement) on a marker reports its landmark; a drag is left to
// the camera controls. The overlay owns its spheres, materials, canvas and listeners, and releases them
// on dispose; it never disposes the models it reads.

import {
  DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial, Ray, SphereGeometry, Vector3,
} from 'three';
import { MeshBVH } from 'three-mesh-bvh';

const DEFAULT_DIAMETER_MM = 2;
const OCCLUSION_INTERVAL = 120;
const OCCLUDED_STRENGTH = 0.45;
const OCCLUDED_SPHERE_OPACITY = 0.35;
const CLICK_TOLERANCE_PX = 4;
// A surface hit nearer than the landmark by less than this (mm) is the landmark's own surface
const SURFACE_EPSILON_MM = 0.5;

const sphereGeometry = () => new SphereGeometry(0.5, 20, 14);

/** The bounds tree of a geometry, built once and kept on the geometry (shared across views) */
function boundsTreeOf(geometry) {
  if (!geometry.boundsTree) {
    geometry.boundsTree = new MeshBVH(geometry, { indirect: true });
  }
  return geometry.boundsTree;
}

/** Whether a mesh hides what is behind it */
const occludes = mesh => Boolean(mesh && mesh.visible && mesh.geometry && mesh.material
  && !mesh.material.wireframe && !(mesh.material.transparent && mesh.material.opacity < 1));

/**
 * Pixels per world unit at a point, for the camera: perspective at the point's depth, orthographic
 * everywhere the same
 */
function pixelsPerUnit(camera, world, height) {
  if (camera.isOrthographicCamera) {
    return height / ((camera.top - camera.bottom) / (camera.zoom || 1));
  }
  const direction = camera.getWorldDirection(new Vector3());
  const depth = world.clone().sub(camera.position).dot(direction);
  if (!(depth > 0)) {
    return Infinity;
  }
  return (height / 2) / (Math.tan((camera.fov * Math.PI) / 360) * depth) * (camera.zoom || 1);
}

/** Pixels per world unit at the fitted view's focus, or null without a reference */
function fitPixelsPerUnit(reference, height) {
  if (!reference) {
    return null;
  }
  if (reference.halfHeight) {
    return (height / 2) / reference.halfHeight;
  }
  if (reference.distance && reference.fov) {
    return (height / 2) / (Math.tan((reference.fov * Math.PI) / 360) * reference.distance);
  }
  return null;
}

/** The sphere's diameter: nominal, scaled down when magnified past the fitted view */
function sphereDiameter(nominal, pixels, fitPixels) {
  if (!fitPixels || !Number.isFinite(pixels) || pixels <= fitPixels) {
    return nominal;
  }
  return nominal * (fitPixels / pixels);
}

const cameraSignature = (camera, width, height) => `${width}x${height}|${camera.matrixWorld.elements.join(',')}|${camera.projectionMatrix.elements.join(',')}`;


class LandmarkOverlay {
  /**
   * @param {object} options
   * @param {object} options.scene - the Three.js scene
   * @param {Function} options.getModelGroup - the group carrying the models' transform
   * @param {Function} options.getFitReference - the fitted view (M3DModelView.getFitReference)
   * @param {HTMLElement} options.element - the view's container: receives the pointer, holds the canvas
   * @param {object} options.markers - @ohif/core DICOMSR landmarks.markers
   * @param {object} options.volumeView - @ohif/core DICOMSR landmarks.volumeView
   * @param {object} options.drawing - @ohif/extension-cornerstone utils.landmarkMarkers
   * @param {Function} [options.onSelect] - (key) => void, a marker clicked
   * @param {number} [options.diameter] - the sphere's nominal diameter (mm)
   */
  constructor({ scene, getModelGroup, getFitReference, element, markers, volumeView, drawing, onSelect, diameter = DEFAULT_DIAMETER_MM }) {
    Object.assign(this, { scene, getModelGroup, getFitReference, element, markers, volumeView, drawing, onSelect });
    this.diameter = Number(diameter) > 0 ? Number(diameter) : DEFAULT_DIAMETER_MM;
    this.items = [];
    this.spheres = new Map();
    this.occluders = [];
    this.occluded = new Set();
    this.records = [];
    this.dirty = true;
    this.occlusionDirty = true;
    this.lastOcclusion = 0;
    this.signature = null;

    this.group = new Group();
    this.group.name = 'landmark-overlay';
    this.group.matrixAutoUpdate = false;
    this.geometry = sphereGeometry();
    scene.add(this.group);

    this.canvas = document.createElement('canvas');
    Object.assign(this.canvas.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', width: '100%', height: '100%' });
    this.canvas.className = 'm3d-landmark-overlay';
    element.appendChild(this.canvas);

    this.onPointerDown = this.onPointerDown.bind(this);
    this.onPointerUp = this.onPointerUp.bind(this);
    element.addEventListener('pointerdown', this.onPointerDown);
    element.addEventListener('pointerup', this.onPointerUp);
    const frames = markers.subscribeMarkerFrames && markers.subscribeMarkerFrames(() => { this.dirty = true; });
    this.unsubscribeFrames = frames && frames.unsubscribe ? () => frames.unsubscribe() : () => {};
  }

  /**
   * The landmarks to draw: { key, setKey, index, point (patient mm), shape, name, line, text, current }
   */
  setLandmarks(items) {
    const next = items || [];
    const keep = new Set(next.map(item => item.key));
    this.spheres.forEach((sphere, key) => {
      if (!keep.has(key)) {
        this.group.remove(sphere);
        sphere.material.dispose();
        this.spheres.delete(key);
      }
    });
    next.forEach((item) => {
      let sphere = this.spheres.get(item.key);
      if (!sphere) {
        sphere = new Mesh(this.geometry, new MeshBasicMaterial({ color: item.line }));
        sphere.matrixAutoUpdate = true;
        sphere.userData.landmarkKey = item.key;
        this.group.add(sphere);
        this.spheres.set(item.key, sphere);
      } else {
        sphere.material.color.set(item.line);
      }
      sphere.position.set(...item.point.map(Number));
    });
    this.items = next;
    this.dirty = true;
    this.occlusionDirty = true;
  }

  /** The meshes that may hide a landmark; filtered to the visible, opaque, solid ones */
  setOccluders(meshes) {
    this.occluders = (meshes || []).filter(occludes);
    this.dirty = true;
    this.occlusionDirty = true;
  }

  /** Mark the overlay to be drawn again (hover, selection) */
  invalidate() {
    this.dirty = true;
  }

  _syncTransform() {
    const modelGroup = this.getModelGroup && this.getModelGroup();
    if (modelGroup) {
      modelGroup.updateWorldMatrix(true, false);
      this.group.matrix.copy(modelGroup.matrixWorld);
    } else {
      this.group.matrix.identity();
    }
    this.group.matrixWorldNeedsUpdate = true;
    this.group.updateMatrixWorld(true);
  }

  _worldOf(item) {
    return new Vector3(...item.point.map(Number)).applyMatrix4(this.group.matrixWorld);
  }

  /** Whether a visible surface lies between the camera and a world point */
  _isOccluded(camera, world) {
    const direction = camera.isOrthographicCamera
      ? camera.getWorldDirection(new Vector3())
      : world.clone().sub(camera.position).normalize();
    const origin = camera.isOrthographicCamera
      ? world.clone().addScaledVector(direction, -1e5)
      : camera.position.clone();
    const distance = world.distanceTo(origin);
    const inverse = new Matrix4();
    return this.occluders.some((mesh) => {
      mesh.updateWorldMatrix(true, false);
      inverse.copy(mesh.matrixWorld).invert();
      const ray = new Ray(origin.clone().applyMatrix4(inverse), direction.clone().transformDirection(inverse));
      const hit = boundsTreeOf(mesh.geometry).raycastFirst(ray, DoubleSide);
      if (!hit) {
        return false;
      }
      const hitDistance = hit.point.clone().applyMatrix4(mesh.matrixWorld).distanceTo(origin);
      return hitDistance < distance - SURFACE_EPSILON_MM;
    });
  }

  _updateOcclusion(camera, now) {
    this.occluded = new Set(this.items.filter(item => this._isOccluded(camera, this._worldOf(item))).map(item => item.key));
    this.lastOcclusion = now;
    this.occlusionDirty = false;
    this.spheres.forEach((sphere, key) => {
      const occluded = this.occluded.has(key);
      sphere.material.depthTest = !occluded;
      sphere.material.transparent = occluded;
      sphere.material.opacity = occluded ? OCCLUDED_SPHERE_OPACITY : 1;
      sphere.renderOrder = occluded ? 10 : 0;
      sphere.material.needsUpdate = true;
    });
  }

  /** Follow the camera: called on each frame before the scene is drawn */
  frame(camera) {
    if (!camera) {
      return;
    }
    const width = this.element.clientWidth;
    const height = this.element.clientHeight;
    this._syncTransform();
    camera.updateMatrixWorld();
    const signature = cameraSignature(camera, width, height);
    const moved = signature !== this.signature;
    if (moved) {
      this.signature = signature;
      this.dirty = true;
      this.occlusionDirty = true;
    }
    const now = Date.now();
    if (this.occlusionDirty && now - this.lastOcclusion >= OCCLUSION_INTERVAL) {
      this._updateOcclusion(camera, now);
      this.dirty = true;
    }
    if (!this.dirty) {
      return;
    }
    this.dirty = false;

    const fitPixels = fitPixelsPerUnit(this.getFitReference && this.getFitReference(), height);
    const placed = [];
    const outside = [];
    this.items.forEach((item) => {
      const world = this._worldOf(item);
      const sphere = this.spheres.get(item.key);
      if (sphere) {
        sphere.scale.setScalar(sphereDiameter(this.diameter, pixelsPerUnit(camera, world, height), fitPixels));
      }
      const projected = world.clone().project(camera);
      const depth = world.clone().sub(camera.position).dot(camera.getWorldDirection(new Vector3()));
      const behind = !camera.isOrthographicCamera && !(depth > 0);
      const x = ((projected.x + 1) / 2) * width;
      const y = ((1 - projected.y) / 2) * height;
      const inView = !behind && this.volumeView.isInView({ x, y }, width, height);
      if (inView) {
        placed.push({
          landmark: item, x, y, depth, strength: this.occluded.has(item.key) ? OCCLUDED_STRENGTH : 1, slice: { kind: 'full' },
        });
      } else if (item.current) {
        outside.push({ item, world, projected: behind ? null : { x, y } });
      }
    });
    placed.sort((a, b) => b.depth - a.depth);
    this.records = this.drawing.markerRecords(placed);

    const hovered = this.drawing.setLandmarkMarkers(this.element, this.canvas, this.records, {
      markerAt: this.markers.markerAt,
      refresh: () => { this.dirty = true; },
    });
    const bracketSize = this.markers.currentBracketSize();
    const marks = [];
    if (outside.length) {
      const [{ item, world, projected }] = outside;
      const camera3 = {
        position: camera.position.toArray(),
        focalPoint: camera.position.clone().add(camera.getWorldDirection(new Vector3())).toArray(),
        viewUp: new Vector3(0, 1, 0).applyQuaternion(camera.quaternion).toArray(),
      };
      const edge = this.volumeView.edgePlacement({
        projected, direction: this.volumeView.screenDirection(world.toArray(), camera3), width, height,
      });
      if (edge) {
        marks.push([`${item.key}::edge`, [
          ...this.markers.bracketPrimitives(edge, bracketSize),
          ...this.volumeView.chevronPrimitives(edge, edge.angle, item.line),
        ]]);
      }
    }
    const { layers } = this.drawing.landmarkLayers(placed, { markers: this.markers, hovered, bracketSize, marks });
    this._draw(layers, width, height);
  }

  _draw(layers, width, height) {
    const scale = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const pixelWidth = Math.round(width * scale);
    const pixelHeight = Math.round(height * scale);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    const context = this.canvas.getContext && this.canvas.getContext('2d');
    if (!context) {
      return;
    }
    context.clearRect(0, 0, pixelWidth, pixelHeight);
    layers.forEach(([, primitives]) => this.drawing.drawOnCanvas(context, primitives, scale));
  }

  _pointer(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  onPointerDown(event) {
    this.press = event.button === 0 ? { ...this._pointer(event), id: event.pointerId } : null;
  }

  onPointerUp(event) {
    const press = this.press;
    this.press = null;
    if (!press || event.button !== 0 || !this.onSelect) {
      return;
    }
    const { x, y } = this._pointer(event);
    if (Math.hypot(x - press.x, y - press.y) > CLICK_TOLERANCE_PX) {
      return;
    }
    const hit = this.markers.markerAt(this.records, x, y);
    if (hit) {
      this.onSelect(hit.key);
    }
  }

  /** The landmarks drawn and whether each is occluded, for diagnostics and tests */
  describe() {
    return this.items.map(item => ({
      key: item.key, occluded: this.occluded.has(item.key), diameter: this.spheres.get(item.key)?.scale.x,
    }));
  }

  dispose() {
    this.element.removeEventListener('pointerdown', this.onPointerDown);
    this.element.removeEventListener('pointerup', this.onPointerUp);
    this.unsubscribeFrames();
    if (this.drawing.clearLandmarkMarkers) {
      this.drawing.clearLandmarkMarkers(this.element);
    }
    this.spheres.forEach(sphere => sphere.material.dispose());
    this.spheres.clear();
    this.geometry.dispose();
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    this.canvas.remove();
    this.items = [];
    this.records = [];
    this.occluders = [];
  }
}

export {
  DEFAULT_DIAMETER_MM, fitPixelsPerUnit, LandmarkOverlay, occludes, pixelsPerUnit, sphereDiameter,
};
