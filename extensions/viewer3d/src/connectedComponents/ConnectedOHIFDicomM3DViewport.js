import { connect } from 'react-redux';

import OHIF from '@ohif/core';

import OHIFDicomM3DViewport from '../ohifComponents/OHIFDicomM3DViewport.js';

const { setViewportActive, setViewportSpecificData, setViewportCine } = OHIF.redux.actions;
const { getViewportCine } = OHIF.redux.cine;

const mapStateToProps = (state, ownProps) => {
  // Retrieve global viewport properties for volume rendering viewport

  // Determine if viewport is active
  const { viewportIndex } = ownProps;
  const isActive = viewportIndex == state.viewports.activeViewportIndex;

  return {
    activeViewportIndex: state.viewports.activeViewportIndex,
    isActive,
    // The slot's CINE state (toolbar, playback, speed, selected animation)
    cine: getViewportCine(state, viewportIndex),
  };
};

const mapDispatchToProps = (dispatch, ownProps) => {
  // Create actions to modify global state from component
  const { viewportIndex } = ownProps;
  return {
    setViewportActive: () => {
      dispatch(setViewportActive(viewportIndex));
    },
    setViewportSpecificData: (data) => {
      dispatch(setViewportSpecificData(viewportIndex, data));
    },
    setViewportCine: (cine) => {
      dispatch(setViewportCine(viewportIndex, cine));
    },
  };
};

const mergeProps = (propsFromState, propsFromDispatch, ownProps) => {
  // Merge properties sources to prevent collissions
  return {
    ...propsFromState,
    ...propsFromDispatch,
    ...ownProps,
  };
};

const ConnectedOHIFDicomM3DViewport = connect(mapStateToProps, mapDispatchToProps, mergeProps)(OHIFDicomM3DViewport);

export default ConnectedOHIFDicomM3DViewport;
