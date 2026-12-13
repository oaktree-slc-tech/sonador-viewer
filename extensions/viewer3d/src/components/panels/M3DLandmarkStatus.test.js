/**
 * @jest-environment ../../platform/viewer/src/__tests__/jsdomEnvironment.js
 */
// The landmark summary of the M3D side panel's header hover: the sets grouped by the imaging they were
// placed on, in their colour, those not shown now dimmed.

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, values = {}) => key.replace(/{{(\w+)}}/g, (_, name) => values[name]) }),
}));
jest.mock('@ohif/ui-next', () => {
  const mockReact = require('react');
  return {
    Icons: { EyeHidden: props => mockReact.createElement('svg', props) },
  };
});

import { clearLandmarkStatus, getLandmarkStatus, setLandmarkStatus } from '../../landmarks/m3dLandmarkStatus.js';

import { M3DLandmarkSummary } from './M3DLandmarkStatus.jsx';

global.IS_REACT_ACT_ENVIRONMENT = true;

const set = (key, label, color = null, shown = true, count = 3) => ({ key, label, color, count, shown });
const placed = (key, label, alignment = 'declared', shown = true) => ({ key, label, placed: true, alignment, shown, warnings: [] });
const STATE = {
  active: true,
  overlayEnabled: true,
  sources: [
    {
      key: 'F|CT2',
      label: 'CT knee (series 2)',
      // One set, placed on two models: listed once
      sets: [set('docA::1', 'Bone structure of distal femur', '#FF0000')],
      models: [placed('2.25.1', 'Femur, right'), placed('2.25.2', 'Femur, left', 'frame-only', false)],
    },
    {
      key: 'G|CT3',
      label: 'CT pelvis (series 3)',
      sets: [set('docB::1', 'Pelvis', null, false)],
      models: [
        placed('2.25.3', 'Hemipelvis, right', 'candidate'),
        { key: '2.25.1', label: 'Femur, right', placed: false, alignment: 'conflicting', shown: false, warnings: ['Frame of Reference differs from the source imaging'] },
      ],
    },
  ],
};

let container;
let root;
const render = () => {
  act(() => root.render(React.createElement(M3DLandmarkSummary, { state: getLandmarkStatus('ds') })));
};
beforeEach(() => {
  setLandmarkStatus('ds', 'view', STATE);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  render();
});
afterEach(() => {
  act(() => root.unmount());
  clearLandmarkStatus('ds', 'view');
  container.remove();
});

const all = selector => [...container.querySelectorAll(selector)];
const groups = () => all('[data-cy="m3d-landmark-source"]');

it('groups the sets by the imaging they were placed on, each set once', () => {
  expect(groups().map(group => group.querySelector('.font-semibold').textContent)).toEqual(['CT knee (series 2)', 'CT pelvis (series 3)']);
  expect(all('[data-cy="m3d-landmark-set"]').map(row => [row.textContent, row.getAttribute('data-shown')])).toEqual([
    ['Bone structure of distal femur3', 'true'], ['Pelvis3', 'false'],
  ]);
  expect(all('[data-cy="m3d-landmark-set"]')[1].querySelector('[aria-label="Not shown"]')).not.toBeNull();
});

it('draws each set\'s icon in its colour, the default yellow otherwise', () => {
  expect(all('[data-cy="m3d-landmark-set"]').map(row => row.querySelector('svg').getAttribute('stroke'))).toEqual(['#FF0000', '#FFFF00']);
});

it('lists no models', () => {
  expect(container.textContent).not.toContain('Femur');
  expect(container.textContent).not.toContain('Frame of Reference');
});

it('says when the active view hides landmarks', () => {
  act(() => setLandmarkStatus('ds', 'view', { ...STATE, overlayEnabled: false }));
  render();
  expect(container.querySelector('[data-cy="m3d-landmark-overlay-off"]')).not.toBeNull();
});

it('renders nothing without sets', () => {
  act(() => setLandmarkStatus('ds', 'view', { ...STATE, sources: [] }));
  render();
  expect(container.innerHTML).toBe('');
});
