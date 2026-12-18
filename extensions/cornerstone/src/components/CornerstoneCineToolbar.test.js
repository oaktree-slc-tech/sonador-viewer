/**
 * @jest-environment ../../platform/viewer/src/__tests__/jsdomEnvironment.js
 */
// The CINE toolbar of 2D image viewports and the CINE button (ohif-viewers#180): one toolbar per
// slot, docked in the viewport, a button that follows the active viewport, and step buttons that
// move the stack of their own viewport.

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { combineReducers, createStore } from 'redux';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';

global.IS_REACT_ACT_ENVIRONMENT = true;
if (typeof global.ResizeObserver === 'undefined') {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

jest.mock('@ohif/core', () => {
  const cine = jest.requireActual('../../../../platform/core/src/redux/cine.js');
  const actions = jest.requireActual('../../../../platform/core/src/redux/actions.js').default;
  const { getActiveViewportData } = jest.requireActual('../../../../platform/core/src/redux/selectors.js');
  return { __esModule: true, redux: { cine, actions, selectors: { getActiveViewportData } } };
}, { virtual: true });
jest.mock('../../../../platform/core/src/api/sonador.js', () => ({ getActiveServer: () => undefined }));
jest.mock('@ohif/ui-next', () => ({
  ViewportCineToolbar: jest.requireActual('../../../../platform/ui-next/src/components/ViewportCineToolbar/ViewportCineToolbar.tsx').ViewportCineToolbar,
}), { virtual: true });
jest.mock('@ohif/ui', () => ({
  ToolbarButton: ({ id, label, onClick, isActive }) => (
    <button type="button" data-cy={id} data-active={String(isActive)} onClick={onClick}>{label}</button>
  ),
}), { virtual: true });

const mockScrollToIndex = jest.fn();
const mockStacks = new Map();
jest.mock('cornerstone-tools', () => ({
  getToolState: (element, toolName) => (toolName === 'stack' ? { data: [mockStacks.get(element)] } : undefined),
  import: name => (name === 'util/scrollToIndex' ? mockScrollToIndex : undefined),
}), { virtual: true });

// The canvas of each viewport, resized by the toolbar's layout effect; at each resize the call
// records whether that viewport's toolbar is in the document
const mockResized = [];
const mockEnabled = new Set();
jest.mock('cornerstone-core', () => ({
  getEnabledElements: () => Array.from(mockEnabled).map(element => ({ element })),
  resize: (element) => mockResized.push({
    viewport: element.dataset.viewport,
    toolbar: Boolean(global.document.querySelector(`[data-cy="viewport-${element.dataset.viewport}"] [data-cy="viewport-cine-toolbar"]`)),
  }),
}), { virtual: true });

/* eslint-disable import/first */
import viewports from '../../../../platform/core/src/redux/reducers/viewports.js';
import actions from '../../../../platform/core/src/redux/actions.js';
import { setEnabledElement } from '../state';
import CornerstoneCineToolbar, { resizeViewportCanvas, stackStepTarget, useCineToolbarResize } from './CornerstoneCineToolbar';
import { CineToolbarButton, createCineToolbarButton } from '../toolbarComponents/CineToolbarButton';
/* eslint-enable import/first */

const { setLayout, setViewportActive, setViewportCine, setViewportSpecificData } = actions;

const series = name => ({ StudyInstanceUID: 'study', displaySetInstanceUID: `ds-${name}`, plugin: 'cornerstone' });
const cineButton = { id: 'Cine', label: 'CINE', icon: 'youtube' };

let mounted;
let store;

function createGrid() {
  store = createStore(combineReducers({ viewports }));
  store.dispatch(setLayout({ numRows: 1, numColumns: 2, viewports: [{}, {}] }));
  store.dispatch(setViewportSpecificData(0, series('a')));
  store.dispatch(setViewportSpecificData(1, series('b')));
}

const locale = (lng, ns) => jest.requireActual(`../../../../platform/i18n/src/locales/${lng}/${ns}.json`);

/** The Viewer's translations of the CINE controls, in `lng` with English as the fallback */
function createI18n(lng) {
  const i18n = i18next.createInstance();
  i18n.init({
    lng,
    fallbackLng: 'en-US',
    keySeparator: false,
    interpolation: { escapeValue: false },
    initImmediate: false,
    resources: Object.fromEntries(['en-US', 'fr'].map(code => [
      code, { Common: locale(code, 'Common'), CineDialog: locale(code, 'CineDialog') },
    ])),
  });
  return i18n;
}

/** A viewport as OHIFCornerstoneViewport lays it out: canvas resized on toggle, toolbar docked */
function Slot({ viewportIndex }) {
  useCineToolbarResize(viewportIndex);
  return <div data-cy={`viewport-${viewportIndex}`}><CornerstoneCineToolbar viewportIndex={viewportIndex} /></div>;
}

/** The toolbar row's CINE button and the two viewports' docked toolbars */
function render(Button = CineToolbarButton, i18n = createI18n('en-US')) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <Provider store={store}>
          <div data-cy="toolbar-row"><Button button={cineButton} /></div>
          <Slot viewportIndex={0} />
          <Slot viewportIndex={1} />
        </Provider>
      </I18nextProvider>
    );
  });
  mounted = { root, host };
  return host;
}

const $ = selector => mounted.host.querySelector(selector);
const toolbarOf = viewportIndex => $(`[data-cy="viewport-${viewportIndex}"] [data-cy="viewport-cine-toolbar"]`);
const click = element => act(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true })));
const cineOf = viewportIndex => store.getState().viewports.viewportSpecificData[viewportIndex].cine || {};

/** An enabled element for each viewport, as the viewports register them */
function enableElements() {
  [0, 1].forEach((viewportIndex) => {
    const element = document.createElement('div');
    element.dataset.viewport = String(viewportIndex);
    document.body.appendChild(element);
    setEnabledElement(viewportIndex, element);
    mockEnabled.add(element);
  });
}

beforeEach(() => {
  createGrid();
  mockResized.length = 0;
  mockEnabled.forEach(element => element.remove());
  mockEnabled.clear();
  setEnabledElement(0, undefined);
  setEnabledElement(1, undefined);
  mockScrollToIndex.mockReset();
  mockStacks.clear();
});

afterEach(() => {
  if (mounted) {
    act(() => mounted.root.unmount());
    mounted.host.remove();
    mounted = null;
  }
});

describe('stackStepTarget', () => {
  it('moves one image, stops at the ends, and goes to the first and last image', () => {
    expect(stackStepTarget('next', 3, 10)).toBe(4);
    expect(stackStepTarget('next', 9, 10)).toBeNull();
    expect(stackStepTarget('previous', 0, 10)).toBeNull();
    expect(stackStepTarget('previous', 3, 10)).toBe(2);
    expect(stackStepTarget('first', 3, 10)).toBe(0);
    expect(stackStepTarget('last', 3, 10)).toBe(9);
  });
});

describe('the canvas when the toolbar opens or closes', () => {
  it('is resized in the commit that docks or removes the toolbar, for that viewport only', () => {
    enableElements();
    render();
    mockResized.length = 0;

    click($('[data-cy="Cine"]'));
    expect(mockResized).toEqual([{ viewport: '0', toolbar: true }]);

    click($('[data-cy="Cine"]'));
    expect(mockResized).toEqual([{ viewport: '0', toolbar: true }, { viewport: '0', toolbar: false }]);
  });

  it('follows rapid toggles in two viewports, each resize after its own toolbar changed', () => {
    enableElements();
    render();
    mockResized.length = 0;

    act(() => {
      store.dispatch(setViewportCine(0, { isOpen: true }));
      store.dispatch(setViewportCine(1, { isOpen: true }));
    });
    act(() => store.dispatch(setViewportCine(0, { isOpen: false })));
    act(() => store.dispatch(setViewportCine(0, { isOpen: true })));
    act(() => store.dispatch(setViewportCine(1, { isOpen: false })));

    const of = viewport => mockResized.filter(call => call.viewport === viewport).map(call => call.toolbar);
    expect(of('0')).toEqual([true, false, true]);
    expect(of('1')).toEqual([true, false]);
  });

  it('is left alone while the viewport has no enabled element', () => {
    render();
    expect(() => click($('[data-cy="Cine"]'))).not.toThrow();
    expect(mockResized).toEqual([]);

    const detached = document.createElement('div');
    setEnabledElement(0, detached);
    mockEnabled.add(detached);
    expect(resizeViewportCanvas(0)).toBe(false);
    const notEnabled = document.body.appendChild(document.createElement('div'));
    setEnabledElement(0, notEnabled);
    mockEnabled.delete(detached);
    expect(resizeViewportCanvas(0)).toBe(false);
    notEnabled.remove();
    expect(mockResized).toEqual([]);
  });
});

describe('the CINE button', () => {
  it('opens the toolbar of the active viewport only, and is highlighted while it is open (criteria 4, 6)', () => {
    render();
    expect(toolbarOf(0)).toBeNull();
    expect($('[data-cy="Cine"]').dataset.active).toBe('false');

    click($('[data-cy="Cine"]'));
    expect(toolbarOf(0)).not.toBeNull();
    expect(toolbarOf(1)).toBeNull();
    expect($('[data-cy="Cine"]').dataset.active).toBe('true');

    // The second viewport active: not highlighted; a click opens a second toolbar, both stay open
    act(() => store.dispatch(setViewportActive(1)));
    expect($('[data-cy="Cine"]').dataset.active).toBe('false');
    click($('[data-cy="Cine"]'));
    expect(toolbarOf(0)).not.toBeNull();
    expect(toolbarOf(1)).not.toBeNull();
    expect($('[data-cy="Cine"]').dataset.active).toBe('true');

    // Clicking again closes the active viewport's toolbar
    click($('[data-cy="Cine"]'));
    expect(toolbarOf(1)).toBeNull();
    expect(toolbarOf(0)).not.toBeNull();
    act(() => store.dispatch(setViewportActive(0)));
    expect($('[data-cy="Cine"]').dataset.active).toBe('true');
  });

  it('is absent when the active viewport does not support CINE (criterion 7)', () => {
    render(createCineToolbarButton(slot => slot.displaySetInstanceUID === 'ds-a'));
    expect($('[data-cy="Cine"]')).not.toBeNull();
    act(() => store.dispatch(setViewportActive(1)));
    expect($('[data-cy="Cine"]')).toBeNull();
  });

  it('a series placed in a slot with an open, playing toolbar closes it; the other slot is unchanged (criterion 8)', () => {
    store.dispatch(setViewportCine(0, { isOpen: true, isPlaying: true }));
    store.dispatch(setViewportCine(1, { isOpen: true, isPlaying: true, cineFrameRate: 12 }));
    render();
    act(() => store.dispatch(setViewportSpecificData(0, series('c'))));
    expect(toolbarOf(0)).toBeNull();
    expect(cineOf(0)).toEqual({});
    expect(toolbarOf(1)).not.toBeNull();
    expect(cineOf(1)).toEqual({ isOpen: true, isPlaying: true, cineFrameRate: 12 });
  });
});

describe('the 2D toolbar', () => {
  it('holds, on one row and in order, the five buttons, the slider and its readout (criterion 3)', () => {
    store.dispatch(setViewportCine(0, { isOpen: true }));
    render();
    const toolbar = toolbarOf(0);
    const labels = Array.from(toolbar.querySelectorAll('button')).map(button => button.getAttribute('aria-label'));
    expect(labels).toEqual(['Skip to first Image', 'Previous Image', 'Play', 'Next Image', 'Skip to last Image']);

    const parts = Array.from(toolbar.children).map(child =>
      (child.getAttribute('role') === 'group' && 'buttons')
      || (child.querySelector('[role="slider"]') && 'slider')
      || child.dataset.cy);
    expect(parts).toEqual(['buttons', 'slider', 'viewport-cine-readout']);
    expect(toolbar.className).toContain('flex-row');
    expect(toolbar.className).toContain('flex-nowrap');
    expect($('[data-cy="viewport-0"] [data-cy="viewport-cine-readout"]').textContent).toBe('24.0 fps');
    // A 2D viewport has no animations
    expect(toolbar.querySelector('[data-cy="viewport-cine-animation"]')).toBeNull();
  });

  it('plays, stops and sets the frame rate of its own slot only (criteria 5, 9)', () => {
    store.dispatch(setViewportCine(0, { isOpen: true }));
    store.dispatch(setViewportCine(1, { isOpen: true, cineFrameRate: 40 }));
    render();

    click(toolbarOf(0).querySelector('[aria-label="Play"]'));
    expect(cineOf(0).isPlaying).toBe(true);
    expect(cineOf(1).isPlaying).toBe(false);
    expect(toolbarOf(0).querySelector('[aria-label="Stop"]')).not.toBeNull();

    const thumb = toolbarOf(0).querySelector('[role="slider"]');
    expect(thumb.getAttribute('aria-valuemin')).toBe('1');
    expect(thumb.getAttribute('aria-valuemax')).toBe('90');
    act(() => thumb.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(cineOf(0).cineFrameRate).toBe(25);
    expect(cineOf(1).cineFrameRate).toBe(40);
    expect($('[data-cy="viewport-0"] [data-cy="viewport-cine-readout"]').textContent).toBe('25.0 fps');
    expect($('[data-cy="viewport-1"] [data-cy="viewport-cine-readout"]').textContent).toBe('40.0 fps');

    click(toolbarOf(0).querySelector('[aria-label="Stop"]'));
    expect(cineOf(0).isPlaying).toBe(false);
  });

  it('steps the stack of its own viewport, whichever viewport is active (criterion 23)', () => {
    const elements = [document.createElement('div'), document.createElement('div')];
    elements.forEach((element, viewportIndex) => setEnabledElement(viewportIndex, element));
    mockStacks.set(elements[0], { currentImageIdIndex: 2, imageIds: new Array(10).fill('img') });
    mockStacks.set(elements[1], { currentImageIdIndex: 5, imageIds: new Array(8).fill('img') });
    store.dispatch(setViewportCine(0, { isOpen: true }));
    store.dispatch(setViewportCine(1, { isOpen: true }));
    render();
    expect(store.getState().viewports.activeViewportIndex).toBe(0);

    click(toolbarOf(1).querySelector('[aria-label="Next Image"]'));
    click(toolbarOf(1).querySelector('[aria-label="Skip to first Image"]'));
    click(toolbarOf(0).querySelector('[aria-label="Previous Image"]'));
    click(toolbarOf(0).querySelector('[aria-label="Skip to last Image"]'));
    expect(mockScrollToIndex.mock.calls).toEqual([
      [elements[1], 6],
      [elements[1], 0],
      [elements[0], 1],
      [elements[0], 9],
    ]);
  });

  it('announces the frame rate on the slider in the user\'s language', () => {
    store.dispatch(setViewportCine(0, { isOpen: true }));
    render();
    const thumb = toolbarOf(0).querySelector('[role="slider"]');
    expect(thumb.getAttribute('aria-label')).toBe('Frame rate');
    expect(thumb.getAttribute('aria-valuenow')).toBe('24');
    expect(thumb.getAttribute('aria-valuetext')).toBe('24.0 fps');
  });

  it('shows its controls and the rate unit in French, the play button turning into stop', () => {
    store.dispatch(setViewportCine(0, { isOpen: true }));
    render(CineToolbarButton, createI18n('fr'));
    const toolbar = toolbarOf(0);
    const labels = () => Array.from(toolbar.querySelectorAll('button')).map(button => button.getAttribute('aria-label'));
    expect(labels()).toEqual([
      'Retour à la première Image', 'Image précédente', 'Play', 'Image suivante', 'Aller à la dernière Image',
    ]);
    expect($('[data-cy="viewport-0"] [data-cy="viewport-cine-readout"]').textContent).toBe('24.0 ips');
    expect(toolbar.querySelector('[role="slider"]').getAttribute('aria-valuetext')).toBe('24.0 ips');

    click(toolbar.querySelector('[aria-label="Play"]'));
    expect(labels()[2]).toBe('Stop');
    // No French yet for the slider's name: English
    expect(toolbar.querySelector('[role="slider"]').getAttribute('aria-label')).toBe('Frame rate');
  });

  it('does not render while the slot\'s toolbar is closed (criterion 1)', () => {
    render();
    expect(toolbarOf(0)).toBeNull();
    expect(toolbarOf(1)).toBeNull();
  });
});

describe('the toolbar with animations (GLB)', () => {
  const { ViewportCineToolbar } = jest.requireActual('../../../../platform/ui-next/src/components/ViewportCineToolbar/ViewportCineToolbar.tsx');

  function renderToolbar(animations) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const noop = () => {};
    act(() => {
      root.render(
        <ViewportCineToolbar
          isPlaying={false} rate={60} readout="1.0x" onPlayPause={noop} onFirst={noop} onPrevious={noop}
          onNext={noop} onLast={noop} onRateChange={noop} animations={animations} animationIndex={0} onAnimationChange={noop}
        />
      );
    });
    mounted = { root, host };
    return host.querySelector('[data-cy="viewport-cine-toolbar"]');
  }

  it('puts the animation drop-down last on the row, the first animation selected (criteria 3, 13)', () => {
    const toolbar = renderToolbar([{ index: 0, label: 'A' }, { index: 1, label: 'B' }]);
    const parts = Array.from(toolbar.children).map(child =>
      (child.getAttribute('role') === 'group' && 'buttons')
      || (child.querySelector('[role="slider"]') && 'slider')
      || child.dataset.cy);
    expect(parts).toEqual(['buttons', 'slider', 'viewport-cine-readout', 'viewport-cine-animation']);
    expect(toolbar.querySelector('[data-cy="viewport-cine-animation"] [role="combobox"]').textContent).toBe('A');
  });

  it('shows no drop-down for a single animation (criterion 13)', () => {
    const toolbar = renderToolbar([{ index: 0, label: 'A' }]);
    expect(toolbar.querySelector('[data-cy="viewport-cine-animation"]')).toBeNull();
  });
});
