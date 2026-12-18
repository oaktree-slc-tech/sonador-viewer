import React, { Component } from 'react';
import _ from 'lodash';
import PropTypes from 'prop-types';

import OHIF, { DicomMetadataStore } from '@ohif/core';
import { Button, Icons } from '@ohif/ui-next';
import { utils as cextUtils } from '@ohif/extension-cornerstone';
import { LoadingIndicator, ViewOrientationMenu, applyViewOrientationToModelView } from '@ohif/extension-vtk';
import { eventTypes as uiEvents } from '@ohif/ui';

import {
  // Segmentations
  segmentation as c3dSegmentations,
} from '@cornerstonejs/tools';

import M3DModelView from '../threejs/M3DModelView.js';
import M3DCineToolbar, { applyCineToModelView } from '../components/M3DCineToolbar.js';
import { getActionStatus, subscribeActionStatus } from '../actionStatus.js';
import { MIMETYPE_STL } from '../sopClassHandlers/OHIFDicom3DSopClassHandler.js';
import {
  getM3DGeometryId,
  acquireGeometry,
  releaseGeometry,
  hydrateM3DInstance,
  disposeM3DInstance,
  registerM3DSegmentation,
  releaseM3DSegmentation,
  getM3DInstanceColor,
  getM3DInstanceMetadata,
  listM3DInstanceSources,
} from '../m3dCache';

import { M3DLandmarkView } from '../landmarks/M3DLandmarkView.js';
import { producerOf } from '../placement/modelEvidence.js';
import { applyModelUnits } from '../placement/modelUnits.js';
import { PRODUCER_CONTRACTS } from '../placement/producerContracts.js';
import '../styles/LoadingIndicator.css';

// -90deg X transform so the STL major axis points up and the model faces the viewer; without it
// the orbit controls have an extremely limited range.
const STL_COORDINATE_TRANSFORM = { rotation: [-Math.PI / 2, 0, 0] };

class OHIFDicomM3DViewport extends Component {
  // OHIF viewport with support for displaying 3D models and scenes. Supports STL and GLB.
  // STL files may be part of a series with multiple models.
  // TODO: Implement support for USDZ files.

  static propTypes = {
    studies: PropTypes.object,
    displaySet: PropTypes.object,
    viewportIndex: PropTypes.number,
    viewportData: PropTypes.object,
    activeViewportIndex: PropTypes.number,
    setViewportActive: PropTypes.func,
    setViewportSpecificData: PropTypes.func,
    setViewportCine: PropTypes.func,
    cine: PropTypes.object,
    getStaticUrl: PropTypes.func,
    servicesManager: PropTypes.object,
  };

  state = {
    byteArray: null,
    models: [],
    modelType: '',
    modelCount: 0,
    error: null,
    isLoaded: false,
    percentComplete: 0,
  };

  static id = 'OHIFDicomM3dViewport';

  constructor(props) {
    super(props);
    this.onModelLoaded       = this.onModelLoaded.bind(this);
    this.onInteractionStart  = this.onInteractionStart.bind(this);
    this.onInteractionChange = this.onInteractionChange.bind(this);
    this.onInteractionEnd    = this.onInteractionEnd.bind(this);

    // Stable identity for this viewport's references into the M3D geometry cache. Used to
    // reference-count cache entries so a model stays resident while this (or any other) viewport
    // holds it, and is freed only when the last viewport releases it. This is a cache-refcount
    // identity ONLY — it is never registered as a Cornerstone3D viewport ID.
    this._viewportId = OHIF.utils.guid();
    this._acquiredModels = [];

    // Each load of a display set has its own generation; a load that finishes after the slot was
    // given another series (or the viewport unmounted) changes nothing
    this._loadGeneration = 0;
    this._loadGeometryIds = new Set();

    // Presentation-state segmentation for STL series (m3dSegmentationState.js)
    this._segmentationId = null;
    this._segmentationSeriesUID = null;
    this._segmentationSubscriptions = [];
  }

  onModelLoaded(api) {
    // Set API reference for the Three.js viewport, mark the model as loaded, and remove overlay.
    this.api = api;
    this.setState({ isLoaded: true });

    // Reconcile the freshly-created scene against any existing presentation state (a second
    // viewport on the same series consumes state initialized — and possibly modified — elsewhere).
    this.syncModelPresentation();
    this.startLandmarks();

    // A GLB with animations supports CINE (the button reads m3d.animations); the slot's CINE state
    // is applied to the new scene
    if (
      this.api.sceneData &&
      this.api.sceneData.animations &&
      this.api.sceneData.animations.length &&
      _.isFunction(this.props.setViewportSpecificData)
    ) {
      this.props.setViewportSpecificData({ m3d: { animations: true } });
      applyCineToModelView(this.api, this.props.cine);
    }

    // Bind DOM events
    this.bindDomEvents();
  }

  resizeViewport() {
    // Resize Three.js render window

    if (this.api) {
      this.api.resize();
      this.api.render();
    }
  }

  isCurrentLoad(generation) {
    return !this._unmounted && generation === this._loadGeneration;
  }

  acquireModel({ sopInstanceUID, series, fetchRawData, generation = this._loadGeneration }) {
    // Acquire a model from the M3D geometry cache (cache-first; `fetchRawData` runs only on a miss)
    // and hydrate a private per-viewport Three.js instance from the shared cached payload. The
    // display colour comes from the series metadata, so it is usable on a cache hit.
    const geometryId = getM3DGeometryId(sopInstanceUID);
    const color = getM3DInstanceColor(series, sopInstanceUID);

    return acquireGeometry(geometryId, this._viewportId, {
      fetchRawData,
      color,
      getStaticUrl: this.props.getStaticUrl,
      // Hints for raw-document payloads (InlineBinary shortcut) that carry no DICOM headers.
      sopInstanceUID,
      mimeType: this.props.viewportData?.displaySet?.m3dModelType,
    }).then((payload) => {
      if (!this.isCurrentLoad(generation)) {
        // A late load: drop its reference, unless the current load holds the same model
        if (this._unmounted || !this._loadGeometryIds.has(geometryId)) {
          releaseGeometry(geometryId, this._viewportId);
        }
        return null;
      }
      const instance = hydrateM3DInstance(payload);
      // Patient millimetres in the scene: the private mesh is scaled to its declared unit
      const metadata = getM3DInstanceMetadata(series, sopInstanceUID);
      applyModelUnits(instance, metadata, producerOf(metadata, PRODUCER_CONTRACTS));
      const model = {
        geometryId,
        m3dType: payload.type,
        modelType: payload.mimeType,
        modelColor: color,
        instance,
      };
      this._acquiredModels.push(model);
      return model;
    });
  }

  releaseAcquiredModels() {
    // Dispose each per-viewport instance and drop its cache reference. The shared cached payload is
    // freed (and its parsed geometry/source disposed) only once the last viewport releases it.
    (this._acquiredModels || []).forEach((model) => {
      disposeM3DInstance(model.instance, model.m3dType);
      releaseGeometry(model.geometryId, this._viewportId);
    });
    this._acquiredModels = [];
  }

  getSegmentationService() {
    const { servicesManager } = this.props;
    return servicesManager && servicesManager.services
      ? servicesManager.services.segmentationService : undefined;
  }

  initM3DSegmentationState() {
    // Register the presentation-state segmentation once all STL models are acquired (the first
    // viewport for a series initializes; later viewports consume the existing state) and
    // subscribe for presentation updates. GLB scenes are out of scope.
    const component = this;
    const { displaySet } = this.props.viewportData;

    if (this.state.modelType !== MIMETYPE_STL || this._segmentationId) {
      return;
    }

    registerM3DSegmentation({ displaySet, models: this.state.models }).then(({ segmentationId }) => {
      component._segmentationId = segmentationId;
      component._segmentationSeriesUID = displaySet.SeriesInstanceUID;
      component.subscribeSegmentationEvents();
      component.syncModelPresentation();
    }, (err) => {
      console.error('[OHIFDicomM3DViewport] Unable to register M3D segmentation state', err);
    });
  }

  subscribeSegmentationEvents() {
    // Subscribe to SegmentationService presentation events. Events signal THAT something changed;
    // the Cornerstone3D segmentation metadata is the source of truth for WHAT the state is, so
    // every event triggers a pull-based reconcile (same discipline as SegmentationEditorLayout).
    const component = this;
    const segmentationService = this.getSegmentationService();

    if (!segmentationService) {
      console.warn('[OHIFDicomM3DViewport] segmentationService unavailable, model presentation state disabled');
      return;
    }

    this.unsubscribeSegmentationEvents();

    const _onSegmentationChange = ({ segmentationId }) => {
      if (segmentationId && segmentationId == component._segmentationId) {
        component.syncModelPresentation();
      }
    };

    this._segmentationSubscriptions = [
      segmentationService.subscribe(segmentationService.EVENTS.SEGMENTATION_MODIFIED, _onSegmentationChange),
      segmentationService.subscribe(segmentationService.EVENTS.SEGMENT_LOCK, _onSegmentationChange),
      segmentationService.subscribe(segmentationService.EVENTS.SEGMENT_ACTIVE, _onSegmentationChange),
    ];
  }

  unsubscribeSegmentationEvents() {
    // Clear OHIF service subscriptions (all handles expose .unsubscribe())
    (this._segmentationSubscriptions || []).forEach((subscription) => subscription?.unsubscribe());
    this._segmentationSubscriptions = [];
  }

  syncModelPresentation() {
    // Reconcile every model against the segmentation metadata: mesh visibility from
    // segments[].visible, wireframe from the segment lock state (locked renders wireframe),
    // material colour from segments[].color. Safe to call repeatedly; no-ops until both the
    // Three.js api and the segmentation are available.
    if (!this.api || !this._segmentationId) {
      return;
    }

    const _seg = c3dSegmentations.state.getSegmentation(this._segmentationId);
    if (!_seg || !_seg.segments) {
      return;
    }

    _.each(_seg.segments, (segment, idx) => {
      if (!segment || !segment.geometryId) {
        return;
      }

      this.api.setModelVisibility(segment.geometryId, segment.visible !== false);
      this.api.setModelWireframe(segment.geometryId,
        c3dSegmentations.segmentLocking.isSegmentIndexLocked(this._segmentationId, Number(idx)));
      if (segment.color) {
        this.api.setModelColor(segment.geometryId, segment.color);
      }
    });
    if (this._landmarks) {
      this._landmarks.schedule();
    }
  }

  startLandmarks() {
    // Landmark sets on the models: STL series only, once the scene exists
    const landmarks = OHIF.DICOMSR && OHIF.DICOMSR.landmarks;
    if (this._landmarks || !this.api || this.state.modelType !== MIMETYPE_STL || !landmarks || !this.api.addFrameListener) {
      return;
    }
    this._landmarks = new M3DLandmarkView({
      api: this.api,
      viewId: this._viewportId,
      getViewportIndex: () => this.props.viewportIndex,
      displaySet: this.props.viewportData.displaySet,
      getModels: () => this.state.models || [],
      landmarks,
      drawing: cextUtils.landmarkMarkers,
      store: DicomMetadataStore,
      producerContracts: PRODUCER_CONTRACTS,
      displaySetService: this.props.servicesManager?.services?.displaySetService,
      isActive: () => this.props.viewportIndex === this.props.activeViewportIndex,
    });
    this._landmarks.start();
    this._landmarks.setOverlayEnabled(this.state.landmarksShown !== false);
  }

  stopLandmarks() {
    if (this._landmarks) {
      this._landmarks.dispose();
      this._landmarks = null;
    }
  }

  toggleLandmarks() {
    const shown = this.state.landmarksShown === false;
    this.setState({ landmarksShown: shown });
    if (this._landmarks) {
      this._landmarks.setOverlayEnabled(shown);
    }
  }

  releaseM3DSegmentationState() {
    // Unsubscribe presentation events and remove the series segmentation when this was the last
    // M3D viewport holding its models. Must run AFTER releaseAcquiredModels() so the geometry
    // reference counts the release check consults are already decremented.
    this.unsubscribeSegmentationEvents();

    if (this._segmentationSeriesUID) {
      releaseM3DSegmentation(this._segmentationSeriesUID);
    }
    this._segmentationId = null;
    this._segmentationSeriesUID = null;
  }

  fetchModel() {
    // Retrieve DICOM model instances and stage them through the M3D geometry cache.

    const { displaySet, studies } = this.props.viewportData;
    const { series } = displaySet;
    const _component = this;
    const generation = ++this._loadGeneration;

    const applyModel = (model, extra) => {
      if (!model || !_component.isCurrentLoad(generation)) {
        return;
      }
      _component.setState({
        models: [model],
        modelType: model.modelType,
        percentComplete: 100,
        coordinateTransform:
          model.modelType === MIMETYPE_STL ? STL_COORDINATE_TRANSFORM : undefined,
        ...extra,
      }, () => _component.initM3DSegmentationState());
    };

    const onError = (error) => {
      if (!_component.isCurrentLoad(generation)) {
        return;
      }
      _component.setState({ error });
      throw new Error(error);
    };

    // One source per instance: inline binary or a single fetch for a single-instance series, one
    // fetch per instance otherwise (m3dInstanceSources)
    const sources = listM3DInstanceSources(displaySet, studies);
    this._loadGeometryIds = new Set(sources.map(({ sopInstanceUID }) => getM3DGeometryId(sopInstanceUID)));
    if (!sources.length) {
      return;
    }
    this.setState({ modelCount: sources.length });

    if (sources.length === 1) {
      // Retrieve the single model file (from the remote server only on a cache miss)
      const [{ sopInstanceUID, fetchRawData }] = sources;
      this.acquireModel({ sopInstanceUID, series, fetchRawData, generation })
        .then((model) => applyModel(model), onError);
      return;
    }

    sources.forEach(({ sopInstanceUID, fetchRawData }) => {
      _component.acquireModel({ sopInstanceUID, series, fetchRawData, generation }).then((model) => {
        if (!model || !_component.isCurrentLoad(generation)) {
          return;
        }
        // Use functional setState to avoid stale state reads when multiple
        // acquire promises resolve within the same React 18 batch.
        _component.setState(prevState => {
          const updatedModels = [...prevState.models, model];
          const newState = {
            models: updatedModels,
            percentComplete: updatedModels.length === sources.length
              ? 100
              : Math.round((updatedModels.length / sources.length) * 100),
          };

          if (!prevState.modelType) {
            newState.modelType = model.modelType;
          }

          if (model.modelType === MIMETYPE_STL) {
            newState.coordinateTransform = STL_COORDINATE_TRANSFORM;
          }

          return newState;
        }, () => {
          // Register the presentation-state segmentation once the full series is acquired
          if (_component.state.percentComplete === 100) {
            _component.initM3DSegmentationState();
          }
        });
      }, onError);
    });
  }

  onInteractionStart() {
    const { viewportIndex, activeViewportIndex, setViewportActive } = this.props;
    if (viewportIndex != activeViewportIndex && _.isFunction(setViewportActive)) {
      setViewportActive();
    }
  }

  onInteractionChange() {
    // Placeholder — fired every frame during orbit/pan/zoom and inertial damping.
    // Use this to sync camera state to Redux or drive multi-viewport linking.
  }

  onInteractionEnd() {
    // Placeholder — fired when the user releases the mouse/touch and damping settles.
    // Use this to persist camera position to viewportSpecificData.
  }

  componentDidMount() {
    // Retrieve 3D model and initialize component
    const component = this;
    this.fetchModel();

    // Status of an action on the series started from the side panel
    this.unsubscribeStatus = subscribeActionStatus((displaySetInstanceUID, message) => {
      if (displaySetInstanceUID === this.props.viewportData?.displaySet?.displaySetInstanceUID) {
        this.setState({ statusMessage: message });
      }
    });
    const statusMessage = getActionStatus(this.props.viewportData?.displaySet?.displaySetInstanceUID);
    if (statusMessage) {
      this.setState({ statusMessage });
    }
  }

  bindDomEvents() {
    // Bind to DOM events to respond to changes in UI
    const component = this;

    // Subscribe to OHIF tab event in order to update component after UI changes
    this.boundResizeViewport = this.resizeViewport.bind(this);
    document.addEventListener(uiEvents.sidebar.toggle, this.boundResizeViewport);
    document.addEventListener(uiEvents.viewport.update, this.boundResizeViewport);
    window.addEventListener('resize', this.boundResizeViewport);
  }

  removeDomEvents() {
    // Unbind DOM events

    document.removeEventListener(uiEvents.sidebar.toggle, this.boundResizeViewport);
    document.removeEventListener(uiEvents.viewport.update, this.boundResizeViewport);
    window.removeEventListener('resize', this.boundResizeViewport);
  }

  componentDidUpdate(prevProps, prevState) {
    // The side panel reports the active viewport's view
    if (this._landmarks && prevProps.activeViewportIndex !== this.props.activeViewportIndex) {
      this._landmarks.publishStatus();
    }

    // Update m3D view
    const { viewportData } = this.props;
    const { displaySet } = viewportData;
    const prevDisplaySet = (prevProps.viewportData || {}).displaySet;

    // Determine if the active display set changed, if so load the new dataset
    if (
      displaySet.displaySetInstanceUID !== prevDisplaySet.displaySetInstanceUID ||
      displaySet.SOPInstanceUID !== prevDisplaySet.SOPInstanceUID ||
      displaySet.frameIndex !== prevDisplaySet.frameIndex
    ) {
      // Remove DOM events and reference to previous API object
      this.removeDomEvents();
      this.stopLandmarks();
      this.api = null;

      // Release the previous display set's cache references and dispose its per-viewport instances
      // before loading the new model, then drop the presentation-state segmentation if this was
      // the last viewport for the previous series.
      this.releaseAcquiredModels();
      this.releaseM3DSegmentationState();

      // Clear the loaded model. The slot's CINE state was reset with the new series (viewports
      // reducer); the new scene says whether it has animations once it is loaded.
      this.setState({
        isLoaded: false,
        byteArray: null,
        models: [],
        modelType: '',
        error: null,
        percentComplete: 0,
      });
      if (this.props.setViewportSpecificData && _.isFunction(this.props.setViewportSpecificData)) {
        this.props.setViewportSpecificData({ m3d: {} });
      }

      // Load new model instance
      this.fetchModel();
    }

    // Same display set: apply the slot's CINE state to the scene
    else if (this.api && prevProps.cine !== this.props.cine) {
      applyCineToModelView(this.api, this.props.cine);
    }
  }

  componentWillUnmount() {
    // Remove event handlers and reactive logic for viewport

    // Loads still pending change nothing
    this._unmounted = true;

    // The slot is not written: SET_VIEWPORT would add a layout entry for a slot the layout has
    // dropped (a study reload empties it) and mount the series again. Placing another series
    // resets the slot's CINE and M3D state (viewports reducer).

    // Release cache references and dispose per-viewport instances, then drop the
    // presentation-state segmentation if this was the last viewport for the series
    this.stopLandmarks();
    this.releaseAcquiredModels();
    this.releaseM3DSegmentationState();

    // Remove event hnadlers
    this.removeDomEvents();
    this.unsubscribeStatus?.();
    this.api = null;
  }

  setViewOrientation(orientationId) {
    // Turn the view to a preset direction (extension-vtk viewOrientations) with the models fitted
    // to the view. The presets are patient directions, which STL models are in; the model view
    // turns them with the STL coordinate transform.
    return applyViewOrientationToModelView(this.api, orientationId);
  }

  render() {
    const { percentComplete, modelCount, isLoaded, modelType } = this.state;
    // The CINE toolbar docks below the canvas: while it is open the canvas is shorter by its height
    const style = { width: '100%', flex: '1 1 0', minHeight: 0, position: 'relative' };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%' }}>
        <div className="ohif-m3d-model-container" style={style} onClick={this.onInteractionStart}>
          {!isLoaded && (
            <LoadingIndicator percentComplete={modelCount && modelCount > 1 ? percentComplete : undefined} />
          )}
          {/* Orientation menu upper-left, as in the 3D volume viewer and the Segmentation Editor.
              STL models only: they are in patient coordinates, which the presets name; a GLB scene
              has axes of its own. */}
          {isLoaded && modelType === MIMETYPE_STL && (
            <div className="absolute top-2 left-2 z-10 flex items-center gap-1">
              <ViewOrientationMenu onSelect={(orientationId) => this.setViewOrientation(orientationId)} />
              <Button
                variant="ghost"
                size="icon"
                className={'appearance-none border-0 bg-transparent cursor-pointer hover:bg-accent text-primary h-8 w-8 rounded p-0'
                  + (this.state.landmarksShown === false ? ' opacity-50' : '')}
                aria-pressed={this.state.landmarksShown !== false}
                aria-label="Landmarks on models"
                title={this.state.landmarksShown === false ? 'Show landmarks on models' : 'Hide landmarks on models'}
                onClick={(event) => { event.stopPropagation(); this.toggleLandmarks(); }}
              >
                <Icons.ByName name="tool-probe" className="h-6 w-6" />
              </Button>
            </div>
          )}
          {this.state.isLoaded && this.state.statusMessage && (
            <LoadingIndicator loadingMessage={this.state.statusMessage} />
          )}
          {this.state.modelType && this.state.percentComplete == 100 && (
            <M3DModelView
              modelType={this.state.modelType}
              models={this.state.models}
              coordinateTransform={this.state.coordinateTransform}
              // A layout change resizes the viewport without a window or sidebar event
              observeResize
              onCreated={this.onModelLoaded}
              onInteractionStart={this.onInteractionStart}
              onInteractionChange={this.onInteractionChange}
              onInteractionEnd={this.onInteractionEnd}
              getStaticUrl={this.props.getStaticUrl}
            />
          )}
        </div>
        {isLoaded && this.api && (
          <M3DCineToolbar api={this.api} cine={this.props.cine} setViewportCine={this.props.setViewportCine} />
        )}
      </div>
    );
  }
}

export default OHIFDicomM3DViewport;
