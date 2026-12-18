import React from 'react';
import { useDispatch, useSelector } from 'react-redux';
import PropTypes from 'prop-types';

import { redux } from '@ohif/core';
import { ToolbarButton } from '@ohif/ui';

const { setViewportCine } = redux.actions;

/**
 * The CINE button of the toolbar row: it opens and closes the CINE toolbar of the active viewport,
 * is highlighted while that toolbar is open, and is absent when the active viewport does not
 * support CINE (`isSupported(slot)`, given the slot's viewportSpecificData).
 */
export function createCineToolbarButton(isSupported = () => true) {
  function CineToolbarButton({ button, className }) {
    const { id, label, icon } = button;
    const dispatch = useDispatch();
    const { viewportSpecificData, activeViewportIndex } = useSelector(redux.selectors.getActiveViewportData);
    const slot = (viewportSpecificData || {})[activeViewportIndex];

    if (!slot || !isSupported(slot)) {
      return null;
    }

    const isOpen = Boolean(slot.cine && slot.cine.isOpen);
    return (
      <ToolbarButton
        key={id}
        id={id}
        className={className}
        label={label}
        icon={icon}
        onClick={() => dispatch(setViewportCine(activeViewportIndex, { isOpen: !isOpen }))}
        isActive={isOpen}
      />
    );
  }

  CineToolbarButton.propTypes = {
    button: PropTypes.object.isRequired,
    className: PropTypes.string,
  };

  return CineToolbarButton;
}

// 2D image stack viewports: the button's context (ACTIVE_VIEWPORT::CORNERSTONE) selects them
export const CineToolbarButton = createCineToolbarButton();

export default CineToolbarButton;
