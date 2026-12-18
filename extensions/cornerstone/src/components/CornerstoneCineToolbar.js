import React, { useLayoutEffect } from 'react';
import cornerstone from 'cornerstone-core';
import { useDispatch, useSelector } from 'react-redux';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import csTools from 'cornerstone-tools';

import { redux } from '@ohif/core';
import { ViewportCineToolbar } from '@ohif/ui-next';

import { getEnabledElement } from '../state';

/** The image a step button moves a stack of `count` images to from `current`, or null */
export function stackStepTarget(direction, current, count) {
  if (!count) {
    return null;
  }
  const targets = {
    first: 0,
    previous: current > 0 ? current - 1 : null,
    next: current < count - 1 ? current + 1 : null,
    last: count - 1,
  };
  return targets[direction] === undefined ? null : targets[direction];
}

/** Moves the stack of the viewport at `viewportIndex` (its own enabled element, not the active one) */
export function stepStack(viewportIndex, direction) {
  const element = getEnabledElement(viewportIndex);
  if (!element) {
    return;
  }
  const stackData = csTools.getToolState(element, 'stack');
  if (!stackData || !stackData.data || !stackData.data.length) {
    return;
  }
  const { currentImageIdIndex, imageIds } = stackData.data[0];
  const target = stackStepTarget(direction, currentImageIdIndex, imageIds.length);
  if (target !== null && target !== currentImageIdIndex) {
    csTools.import('util/scrollToIndex')(element, target);
  }
}

/**
 * Resizes the canvas of the viewport at `viewportIndex` to its element, as the viewport's resize
 * detector does after its debounce: the image keeps its zoom, pan and slice. False when the
 * viewport has no enabled element.
 */
export function resizeViewportCanvas(viewportIndex) {
  const element = getEnabledElement(viewportIndex);
  if (!element || !element.isConnected || !cornerstone.getEnabledElements().some(e => e.element === element)) {
    return false;
  }
  cornerstone.resize(element);
  return true;
}

/**
 * Opening or closing the CINE toolbar changes the height of the viewport's canvas area. The
 * canvas is resized in the same commit, before the browser paints, so the image never sits under
 * the toolbar or above an empty strip while the resize detector waits.
 */
export function useCineToolbarResize(viewportIndex) {
  const isOpen = useSelector(state => Boolean(redux.cine.getViewportCine(state, viewportIndex).isOpen));
  useLayoutEffect(() => {
    resizeViewportCanvas(viewportIndex);
  }, [isOpen, viewportIndex]);
}

/** CINE toolbar of a 2D image viewport, docked below its canvas while the slot's toolbar is open */
function CornerstoneCineToolbar({ viewportIndex }) {
  const { getViewportCine, formatFrameRate, CINE_RATE_RANGE, DEFAULT_FRAME_RATE } = redux.cine;
  const { t } = useTranslation('CineDialog');
  const dispatch = useDispatch();
  const cine = useSelector(state => getViewportCine(state, viewportIndex));

  if (!cine.isOpen) {
    return null;
  }

  const frameRate = cine.cineFrameRate || DEFAULT_FRAME_RATE;
  const setCine = patch => dispatch(redux.actions.setViewportCine(viewportIndex, patch));

  return (
    <ViewportCineToolbar
      isPlaying={Boolean(cine.isPlaying)}
      rate={frameRate}
      rateRange={CINE_RATE_RANGE}
      readout={formatFrameRate(frameRate, t('fps'))}
      onPlayPause={() => setCine({ isPlaying: !cine.isPlaying })}
      onFirst={() => stepStack(viewportIndex, 'first')}
      onPrevious={() => stepStack(viewportIndex, 'previous')}
      onNext={() => stepStack(viewportIndex, 'next')}
      onLast={() => stepStack(viewportIndex, 'last')}
      onRateChange={rate => setCine({ cineFrameRate: rate })}
    />
  );
}

CornerstoneCineToolbar.propTypes = {
  viewportIndex: PropTypes.number.isRequired,
};

export default CornerstoneCineToolbar;
