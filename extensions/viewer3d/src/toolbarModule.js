import { TOOLBAR_BUTTON_BEHAVIORS, TOOLBAR_BUTTON_TYPES } from '@ohif/ui';
import { components as cextComponents } from '@ohif/extension-cornerstone';

// M3D viewports support CINE when their loaded GLB has at least one animation
export const isM3DCineSupported = (slot) => Boolean(slot && slot.Modality === 'M3D' && slot.m3d && slot.m3d.animations);

const definitions = [
  {
    // Opens and closes the CINE toolbar docked below the active M3D viewport
    id: 'M3DAnimationControl',
    label: 'CINE',
    icon: 'youtube',
    CustomComponent: cextComponents.createCineToolbarButton(isM3DCineSupported),
    type: TOOLBAR_BUTTON_TYPES.BUILT_IN,
    options: {
      behavior: TOOLBAR_BUTTON_BEHAVIORS.CINE,
    },
    context: 'VIEWER',
  },
];

export default {
  definitions,
};
