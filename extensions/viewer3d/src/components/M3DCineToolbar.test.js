/**
 * @jest-environment ../../platform/viewer/src/__tests__/jsdomEnvironment.js
 */
// Text of the GLB CINE toolbar (ohif-viewers#180): translated controls, English for strings a
// language does not have yet, the speed announced on the slider, and the drop-down labels.

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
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

jest.mock('@ohif/core', () => ({
  __esModule: true,
  default: { classes: {} },
  MODULE_TYPES: {},
  utils: {},
  redux: { cine: jest.requireActual('../../../../platform/core/src/redux/cine.js') },
}));
jest.mock('@cornerstonejs/core', () => ({ geometryLoader: { registerGeometryLoader: () => {} } }), { virtual: true });
jest.mock('@ohif/ui-next', () => ({
  ViewportCineToolbar: jest.requireActual('../../../../platform/ui-next/src/components/ViewportCineToolbar/ViewportCineToolbar.tsx').ViewportCineToolbar,
}), { virtual: true });

/* eslint-disable import/first */
import M3DCineToolbar, { animationLabels } from './M3DCineToolbar';
import { MIMETYPE_GLB } from '../sopClassHandlers/OHIFDicom3DSopClassHandler.js';
import { m3dGeometryLoader } from '../m3dCache/m3dGeometryLoader.js';
import { describeAnimations } from '../threejs/clipPlayback.js';
/* eslint-enable import/first */

const { buildCineFixtureGLB } = require('../threejs/__fixtures__/cineFixture.js');

if (typeof global.TextDecoder === 'undefined') {
  global.TextDecoder = require('util').TextDecoder; // GLTFLoader reads the JSON chunk
}
// The drop-down's list scrolls its selected option into view and captures the pointer
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {});
Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture || (() => false);
Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture || (() => {});
if (typeof global.TextEncoder === 'undefined') {
  global.TextEncoder = require('util').TextEncoder;
}

const locale = (lng, ns) => jest.requireActual(`../../../../platform/i18n/src/locales/${lng}/${ns}.json`);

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

const api = (animations) => ({ getAnimations: () => animations, stepAnimation: () => {} });

let mounted;
function render(element, lng = 'en-US') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<I18nextProvider i18n={createI18n(lng)}>{element}</I18nextProvider>));
  mounted = { root, host };
  return host;
}

afterEach(() => {
  act(() => mounted.root.unmount());
  mounted.host.remove();
});

const A_AND_B = [{ index: 0, name: 'A', duration: 1 }, { index: 1, name: 'B', duration: 2 }];

describe('the GLB CINE toolbar', () => {
  it.each([[30, '0.5x'], [60, '1.0x'], [90, '1.5x']])(
    'announces a speed of %i on the slider as %s',
    (cineFrameRate, text) => {
      const host = render(
        <M3DCineToolbar api={api(A_AND_B)} cine={{ isOpen: true, cineFrameRate }} setViewportCine={() => {}} />
      );
      const thumb = host.querySelector('[role="slider"]');
      expect(thumb.getAttribute('aria-label')).toBe('Speed');
      expect(thumb.getAttribute('aria-valuenow')).toBe(String(cineFrameRate));
      expect(thumb.getAttribute('aria-valuetext')).toBe(text);
      expect(host.querySelector('[data-cy="viewport-cine-readout"]').textContent).toBe(text);
    }
  );

  it('shows English for the GLB labels a language does not have yet, and play turns into stop', () => {
    let cine = { isOpen: true, isPlaying: false };
    const element = () => (
      <M3DCineToolbar api={api(A_AND_B)} cine={cine} setViewportCine={(patch) => { cine = { ...cine, ...patch }; }} />
    );
    const host = render(element(), 'fr');
    const group = host.querySelector('[role="group"]');
    const labels = () => Array.from(group.querySelectorAll('button')).map(button => button.getAttribute('aria-label'));
    expect(labels()).toEqual(['Go to the start', 'Previous keyframe', 'Play', 'Next keyframe', 'Go to the end']);
    expect(host.querySelector('[role="slider"]').getAttribute('aria-label')).toBe('Speed');

    act(() => group.querySelector('[aria-label="Play"]').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(cine.isPlaying).toBe(true);
    act(() => mounted.root.render(<I18nextProvider i18n={createI18n('fr')}>{element()}</I18nextProvider>));
    expect(labels()[2]).toBe('Stop');
  });
});

describe('animationLabels', () => {
  const t = createI18n('en-US').getFixedT(null, 'CineDialog');

  it('keeps authored names, numbers unnamed animations and repeated names by position', () => {
    expect(animationLabels([
      { index: 0, name: 'Walk' },
      { index: 1, name: '' },
      { index: 2, name: 'Walk' },
      { index: 3, name: 'Run' },
    ], t)).toEqual([
      { index: 0, label: 'Walk (1)' },
      { index: 1, label: 'Animation 2' },
      { index: 2, label: 'Walk (2)' },
      { index: 3, label: 'Run' },
    ]);
  });
});

describe('the animations of a GLB, through the M3D geometry loader', () => {
  /** The animations the model view lists for a GLB whose animations have `names` */
  async function loadAnimations(names) {
    const glb = buildCineFixtureGLB({ names });
    const { parsed } = await m3dGeometryLoader('m3d:cine-names', {
      fetchRawData: () => Promise.resolve(new Uint8Array(glb)),
      mimeType: MIMETYPE_GLB,
      sopInstanceUID: '1.2.826.0.1.3680043.8.498.180.9',
    }).promise;
    return describeAnimations(parsed.animations);
  }

  /**
   * Picks each option of the drop-down in turn, from the keyboard: the options listed, then for each
   * pick the animation index the slot receives and the text the drop-down then shows.
   */
  function selectEach(animations) {
    let cine = { isOpen: true, animationIndex: 0 };
    const element = () => (
      <M3DCineToolbar api={api(animations)} cine={cine} setViewportCine={(patch) => { cine = { ...cine, ...patch }; }} />
    );
    const host = render(element());
    const rerender = () => act(() => mounted.root.render(<I18nextProvider i18n={createI18n('en-US')}>{element()}</I18nextProvider>));
    const trigger = () => host.querySelector('[data-cy="viewport-cine-animation"] [role="combobox"]');
    const key = (target, name) => act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })));

    let listed;
    const picks = animations.map((animation, position) => {
      act(() => trigger().focus());
      key(trigger(), 'Enter');
      const options = Array.from(document.querySelectorAll('[role="option"]'));
      listed = options.map(option => option.textContent);
      act(() => options[position].focus());
      key(options[position], 'Enter');
      rerender();
      return { index: cine.animationIndex, text: trigger().textContent };
    });
    return { listed, picks };
  }

  it('numbers an unnamed animation, not taking the name the loader gives it, next to one named animation_0', async () => {
    const animations = await loadAnimations([undefined, 'animation_0']);
    expect(animations.map(({ index, name }) => ({ index, name }))).toEqual([
      { index: 0, name: '' },
      { index: 1, name: 'animation_0' },
    ]);
    const t = createI18n('en-US').getFixedT(null, 'CineDialog');
    expect(animationLabels(animations, t)).toEqual([
      { index: 0, label: 'Animation 1' },
      { index: 1, label: 'animation_0' },
    ]);
    expect(selectEach(animations)).toEqual({
      listed: ['Animation 1', 'animation_0'],
      picks: [{ index: 0, text: 'Animation 1' }, { index: 1, text: 'animation_0' }],
    });
  });

  it('keeps every option distinct for Walk, Walk, Walk (1)', async () => {
    const animations = await loadAnimations(['Walk', 'Walk', 'Walk (1)']);
    const labels = ['1. Walk', '2. Walk', '3. Walk (1)'];
    const t = createI18n('en-US').getFixedT(null, 'CineDialog');
    expect(animationLabels(animations, t).map(({ label }) => label)).toEqual(labels);
    expect(selectEach(animations)).toEqual({ listed: labels, picks: labels.map((text, index) => ({ index, text })) });
  });

  it('keeps every option distinct for two animations named constructor', async () => {
    const animations = await loadAnimations(['constructor', 'constructor']);
    const labels = ['constructor (1)', 'constructor (2)'];
    const t = createI18n('en-US').getFixedT(null, 'CineDialog');
    expect(animationLabels(animations, t).map(({ label }) => label)).toEqual(labels);
    expect(selectEach(animations)).toEqual({ listed: labels, picks: labels.map((text, index) => ({ index, text })) });
  });

  /** The options as listed: distinct, not blank, and each pick selecting its animation's index */
  function expectDistinctPicks(animations, labels) {
    const { listed, picks } = selectEach(animations);
    expect(listed).toEqual(labels);
    expect(listed.every(text => text.trim() === text && text.length > 0)).toBe(true);
    expect(new Set(listed).size).toBe(listed.length);
    expect(picks).toEqual(labels.map((text, position) => ({ index: animations[position].index, text })));
  }

  it('numbers a blank name and keeps names that differ only in spaces apart', async () => {
    const animations = await loadAnimations(['   ', 'Walk', 'Walk ']);
    // The source names stay as written in the file
    expect(animations.map(({ name }) => name)).toEqual(['   ', 'Walk', 'Walk ']);
    expectDistinctPicks(animations, ['Animation 1', 'Walk (1)', 'Walk (2)']);
  });

  it('collapses whitespace inside a name before comparing', async () => {
    const animations = await loadAnimations(['Slow  walk', 'Slow walk', '\tRun\n']);
    expectDistinctPicks(animations, ['Slow walk (1)', 'Slow walk (2)', 'Run']);
  });

  it('keeps a blank name apart from an authored name equal to its fallback', async () => {
    const animations = await loadAnimations([' ', 'Animation 1']);
    expectDistinctPicks(animations, ['Animation 1 (1)', 'Animation 1 (2)']);
  });

  it('leaves unique authored names as they are', async () => {
    const animations = await loadAnimations(['A', 'B']);
    expect(selectEach(animations)).toEqual({
      listed: ['A', 'B'],
      picks: [{ index: 0, text: 'A' }, { index: 1, text: 'B' }],
    });
  });
});
