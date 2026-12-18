// CINE state of a viewport slot (ohif-viewers#180, section 3.2)

import reducer from './reducers/viewports.js';
import { setViewportCine, setViewportSpecificData } from './actions.js';
import {
  CINE_DEFAULTS, formatFrameRate, formatSpeed, getViewportCine, nextCine, placesAnotherSeries,
} from './cine.js';

const seriesA = { StudyInstanceUID: 'study', displaySetInstanceUID: 'ds-a', SeriesInstanceUID: 'series-a' };
const seriesB = { StudyInstanceUID: 'study', displaySetInstanceUID: 'ds-b', SeriesInstanceUID: 'series-b' };

function twoSlots() {
  let state = reducer(undefined, { type: '@@INIT' });
  state = reducer(state, setViewportSpecificData(0, seriesA));
  state = reducer(state, setViewportSpecificData(1, seriesA));
  return state;
}

const cineOf = (state, viewportIndex) => getViewportCine({ viewports: state }, viewportIndex);

describe('nextCine', () => {
  it('starts closed and stopped', () => {
    expect(nextCine(undefined, {})).toEqual({ isOpen: false, isPlaying: false });
  });

  it('does not play while the toolbar is closed', () => {
    expect(nextCine({ isOpen: false }, { isPlaying: true }).isPlaying).toBe(false);
  });

  it('stops playback when the toolbar closes and keeps the speed and animation', () => {
    const playing = { isOpen: true, isPlaying: true, cineFrameRate: 30, animationIndex: 1 };
    expect(nextCine(playing, { isOpen: false })).toEqual({
      isOpen: false, isPlaying: false, cineFrameRate: 30, animationIndex: 1,
    });
  });

  it('shows the kept state again when reopened, stopped', () => {
    const closed = nextCine({ isOpen: true, isPlaying: true, cineFrameRate: 30, animationIndex: 1 }, { isOpen: false });
    expect(nextCine(closed, { isOpen: true })).toEqual({
      isOpen: true, isPlaying: false, cineFrameRate: 30, animationIndex: 1,
    });
  });
});

describe('placesAnotherSeries', () => {
  it('is true only for a different display set in a slot that holds one', () => {
    expect(placesAnotherSeries(seriesA, seriesB)).toBe(true);
    expect(placesAnotherSeries(seriesA, { ...seriesA, SOPInstanceUID: 'other image' })).toBe(false);
    expect(placesAnotherSeries({}, seriesA)).toBe(false);
    expect(placesAnotherSeries(seriesA, { cine: { isOpen: true } })).toBe(false);
  });
});

describe('viewports reducer: CINE state of a slot', () => {
  it('opens the toolbar of one slot only', () => {
    const state = reducer(twoSlots(), setViewportCine(0, { isOpen: true }));
    expect(cineOf(state, 0).isOpen).toBe(true);
    expect(cineOf(state, 1)).toBe(CINE_DEFAULTS);
  });

  it('keeps several toolbars open and playing independently', () => {
    let state = twoSlots();
    state = reducer(state, setViewportCine(0, { isOpen: true }));
    state = reducer(state, setViewportCine(1, { isOpen: true }));
    state = reducer(state, setViewportCine(0, { isPlaying: true, cineFrameRate: 12 }));
    state = reducer(state, setViewportCine(1, { cineFrameRate: 40 }));
    expect(cineOf(state, 0)).toEqual({ isOpen: true, isPlaying: true, cineFrameRate: 12 });
    expect(cineOf(state, 1)).toEqual({ isOpen: true, isPlaying: false, cineFrameRate: 40 });
  });

  it('closing a playing slot stops it and keeps its slider value and animation', () => {
    let state = twoSlots();
    state = reducer(state, setViewportCine(0, { isOpen: true, isPlaying: true, cineFrameRate: 30, animationIndex: 1 }));
    state = reducer(state, setViewportCine(0, { isOpen: false }));
    expect(cineOf(state, 0)).toEqual({ isOpen: false, isPlaying: false, cineFrameRate: 30, animationIndex: 1 });
  });

  it('resets a slot that is given another series and leaves the other slot unchanged', () => {
    let state = twoSlots();
    state = reducer(state, setViewportCine(0, { isOpen: true, isPlaying: true, cineFrameRate: 30 }));
    state = reducer(state, setViewportCine(1, { isOpen: true, isPlaying: true, cineFrameRate: 50 }));
    state = reducer(state, setViewportSpecificData(0, { m3d: { animations: true } }));
    state = reducer(state, setViewportSpecificData(0, seriesB));

    expect(cineOf(state, 0)).toBe(CINE_DEFAULTS);
    expect(state.viewportSpecificData[0].m3d).toBeUndefined();
    expect(state.viewportSpecificData[0].displaySetInstanceUID).toBe('ds-b');
    expect(cineOf(state, 1)).toEqual({ isOpen: true, isPlaying: true, cineFrameRate: 50 });
  });

  it('keeps the state when the same series is placed in the slot again', () => {
    let state = twoSlots();
    state = reducer(state, setViewportCine(0, { isOpen: true, isPlaying: true }));
    state = reducer(state, setViewportSpecificData(0, { ...seriesA, SOPInstanceUID: 'another image' }));
    expect(cineOf(state, 0)).toEqual({ isOpen: true, isPlaying: true });
  });

  it('ignores a slot that holds nothing', () => {
    const state = reducer(undefined, { type: '@@INIT' });
    expect(reducer(state, setViewportCine(3, { isOpen: true }))).toEqual(state);
  });
});

describe('readouts', () => {
  it('shows a 2D frame rate in fps', () => {
    expect(formatFrameRate(24)).toBe('24.0 fps');
    expect(formatFrameRate(90)).toBe('90.0 fps');
  });

  it('shows a GLB speed as a multiplier of real time, 60 being real time', () => {
    expect(formatSpeed(60)).toBe('1.0x');
    expect(formatSpeed(30)).toBe('0.5x');
    expect(formatSpeed(90)).toBe('1.5x');
    expect(formatSpeed(1)).toBe('0.02x');
    expect(formatSpeed(51)).toBe('0.85x');
  });
});
