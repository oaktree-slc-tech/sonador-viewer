// The CINE button of M3D viewports: shown only for a GLB with animations (ohif-viewers#180, 3.3)

jest.mock('@ohif/ui', () => ({ TOOLBAR_BUTTON_TYPES: { BUILT_IN: 'builtIn' }, TOOLBAR_BUTTON_BEHAVIORS: { CINE: 'CINE' } }), { virtual: true });
jest.mock('@ohif/extension-cornerstone', () => ({
  components: { createCineToolbarButton: isSupported => Object.assign(() => null, { isSupported }) },
}), { virtual: true });

import toolbarModule, { isM3DCineSupported } from './toolbarModule';

describe('the M3D CINE button', () => {
  it('opens the viewport CINE toolbar through the shared CINE button', () => {
    const [cine] = toolbarModule.definitions;
    expect(cine.label).toBe('CINE');
    expect(cine.CustomComponent.isSupported).toBe(isM3DCineSupported);
  });

  it('is shown for an M3D viewport whose GLB has animations', () => {
    expect(isM3DCineSupported({ Modality: 'M3D', m3d: { animations: true } })).toBe(true);
  });

  it('is hidden for an STL series, a GLB without animations, and other viewports (criterion 7)', () => {
    expect(isM3DCineSupported({ Modality: 'M3D', m3dModelType: 'model/stl', m3d: {} })).toBe(false);
    expect(isM3DCineSupported({ Modality: 'M3D', m3d: {} })).toBe(false);
    expect(isM3DCineSupported({ Modality: 'M3D' })).toBe(false);
    expect(isM3DCineSupported({ Modality: 'CT', plugin: 'cornerstone' })).toBe(false);
    expect(isM3DCineSupported(undefined)).toBe(false);
  });
});
