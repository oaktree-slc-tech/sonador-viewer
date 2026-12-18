// Playback of GLB animations for the CINE toolbar (ohif-viewers#180, section 3.5)

import { AnimationClip, AnimationMixer, NumberKeyframeTrack, Object3D, VectorKeyframeTrack } from 'three';

import { ClipPlayback, clipKeyframeTimes, describeAnimations, keyframeStepTarget } from './clipPlayback';

// A node moved along x by a clip with keyframes at 0, 0.5 and 1.0 s (x = 0, 1, 2)
function linearClip(name = 'Slide') {
  return new AnimationClip(name, -1, [
    new VectorKeyframeTrack('.position', [0, 0.5, 1.0], [0, 0, 0, 1, 0, 0, 2, 0, 0]),
  ]);
}

// The same node moved along y over 2 s, starting at y = 5
function otherClip(name = 'Lift') {
  return new AnimationClip(name, -1, [
    new VectorKeyframeTrack('.position', [0, 2.0], [0, 5, 0, 0, 9, 0]),
  ]);
}

function setup(clips = [linearClip()]) {
  const node = new Object3D();
  const mixer = new AnimationMixer(node);
  const playback = new ClipPlayback(mixer, clips);
  return { node, mixer, playback };
}

describe('clipKeyframeTimes', () => {
  it('takes the times of all tracks, sorted, each time once', () => {
    const clip = new AnimationClip('Staggered', -1, [
      new VectorKeyframeTrack('.position', [0, 0.5, 1.0], new Array(9).fill(0)),
      new NumberKeyframeTrack('.opacity', [0, 0.25, 1.0], [1, 0.5, 1]),
      new VectorKeyframeTrack('.scale', [0.25, 0.75], new Array(6).fill(1)),
    ]);
    expect(clipKeyframeTimes(clip)).toEqual([0, 0.25, 0.5, 0.75, 1.0]);
  });

  it('keeps distinct times however close, and a time shared by tracks once', () => {
    const close = Float32Array.of(0, 0.5, 0.5000005, 1);
    const clip = new AnimationClip('Close', -1, [
      new NumberKeyframeTrack('.opacity', close, [1, 0.5, 0.4, 1]),
      new NumberKeyframeTrack('.visible', Float32Array.of(0, 0.5, 1), [1, 1, 1]),
    ]);
    const times = clipKeyframeTimes(clip);
    expect(times).toHaveLength(4);
    expect(times[2]).toBe(close[2]);
    expect(times[2]).toBeGreaterThan(0.5);
  });
});

describe('keyframeStepTarget', () => {
  const keyframes = [0, 0.5, 1.0];

  it('moves to the nearest keyframe after or before the current time', () => {
    expect(keyframeStepTarget('next', 0, keyframes, 1)).toBe(0.5);
    expect(keyframeStepTarget('next', 0.2, keyframes, 1)).toBe(0.5);
    expect(keyframeStepTarget('previous', 0.7, keyframes, 1)).toBe(0.5);
    expect(keyframeStepTarget('previous', 0.5, keyframes, 1)).toBe(0);
  });

  it('changes nothing at the first and last keyframes', () => {
    expect(keyframeStepTarget('previous', 0, keyframes, 1)).toBeNull();
    expect(keyframeStepTarget('next', 1.0, keyframes, 1)).toBeNull();
  });

  it('reaches each of two adjacent distinct keyframes once, in both directions', () => {
    const [a, b, c, d] = Float32Array.of(0, 0.5, 0.5000005, 1);
    const times = [a, b, c, d];
    const forward = [a];
    let time = a;
    for (let target; (target = keyframeStepTarget('next', time, times, d)) !== null; time = target) {
      forward.push(target);
    }
    const backward = [d];
    for (let target; (target = keyframeStepTarget('previous', time, times, d)) !== null; time = target) {
      backward.push(target);
    }
    expect(forward).toEqual(times);
    expect(backward).toEqual([...times].reverse());
  });

  it('goes to the start and the end of the clip', () => {
    expect(keyframeStepTarget('first', 0.7, keyframes, 1)).toBe(0);
    expect(keyframeStepTarget('last', 0.2, keyframes, 1)).toBe(1);
  });
});

describe('describeAnimations', () => {
  it('lists the animations by index with their authored names', () => {
    const unnamed = linearClip('');
    expect(describeAnimations([linearClip('Walk'), unnamed, linearClip('Walk')])).toEqual([
      { index: 0, name: 'Walk', duration: 1 },
      { index: 1, name: '', duration: 1 },
      { index: 2, name: 'Walk', duration: 1 },
    ]);
  });
});

describe('ClipPlayback', () => {
  it('steps 0 -> 0.5 -> 1.0 -> 0.5 and first/last, showing each pose (criterion 11)', () => {
    const { node, playback } = setup();
    const visited = [];
    const go = (direction) => {
      playback.step(direction);
      visited.push([playback.time, node.position.x]);
    };
    go('next');
    go('next');
    go('previous');
    go('first');
    go('last');
    expect(visited).toEqual([[0.5, 1], [1, 2], [0.5, 1], [0, 0], [1, 2]]);
  });

  it('leaves the rest pose and the mixer alone on previous before any playback', () => {
    // The rest pose (x = 7) differs from the clip's first key (x = 0)
    const { node, mixer, playback } = setup();
    node.position.set(7, 0, 0);
    const clipAction = jest.spyOn(mixer, 'clipAction');
    const update = jest.spyOn(mixer, 'update');

    expect(playback.step('previous')).toBe(false);
    expect(node.position.x).toBe(7);
    expect(playback.playing).toBe(false);
    expect(clipAction).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();

    expect(playback.step('first')).toBe(true);
    expect(node.position.x).toBe(0);
    expect(playback.playing).toBe(false);
  });

  it('lands on the same times at a speed of 0.5x (criterion 11)', () => {
    const { playback } = setup();
    playback.setSpeed(0.5);
    playback.step('next');
    expect(playback.time).toBe(0.5);
    playback.step('next');
    expect(playback.time).toBe(1.0);
  });

  it('plays at the speed: at 0.5x a clip takes twice as long (criterion 10)', () => {
    const { node, playback } = setup();
    playback.setSpeed(0.5);
    playback.play();
    playback.update(1.0);
    expect(playback.time).toBeCloseTo(0.5);
    expect(node.position.x).toBeCloseTo(1);
  });

  it('repeats from the beginning when a playing clip ends (criterion 12)', () => {
    const { playback } = setup();
    playback.play();
    playback.update(0.75);
    playback.update(0.5);
    expect(playback.time).toBeCloseTo(0.25);
  });

  it('shows the final pose after last while stopped, and wraps only when played (criterion 18)', () => {
    const { node, playback } = setup();
    playback.step('last');
    playback.update(0.3); // stopped: no advance
    expect(playback.time).toBe(1);
    expect(node.position.x).toBe(2);

    playback.play();
    playback.update(0.25);
    expect(playback.time).toBeCloseTo(0.25);
    expect(node.position.x).toBeCloseTo(0.5);
  });

  it('keeps playing from the keyframe a step moves to (criterion 19)', () => {
    const { playback } = setup();
    playback.play();
    playback.update(0.1);
    playback.step('next');
    expect(playback.time).toBe(0.5);
    expect(playback.playing).toBe(true);
    playback.update(0.1);
    expect(playback.time).toBeCloseTo(0.6);
  });

  it('stop pauses in place and play resumes from there', () => {
    const { playback } = setup();
    playback.play();
    playback.update(0.3);
    playback.stop();
    playback.update(0.3);
    expect(playback.time).toBeCloseTo(0.3);
    playback.play();
    playback.update(0.1);
    expect(playback.time).toBeCloseTo(0.4);
  });

  it('starts another animation from its beginning, playing, while one plays (criterion 14)', () => {
    const { node, playback } = setup([linearClip(), otherClip()]);
    playback.play();
    playback.update(0.4);
    playback.select(1);
    expect(playback.selectedIndex).toBe(1);
    expect(playback.time).toBe(0);
    expect(playback.playing).toBe(true);
    expect([node.position.x, node.position.y]).toEqual([0, 5]);
    playback.update(1.0);
    expect(node.position.y).toBeCloseTo(7);
  });

  it('shows the first frame of another animation at once while stopped (criterion 14)', () => {
    const { node, playback } = setup([linearClip(), otherClip()]);
    playback.step('last');
    playback.select(1);
    expect(playback.playing).toBe(false);
    expect(playback.time).toBe(0);
    expect([node.position.x, node.position.y]).toEqual([0, 5]);
  });

  it('starts the previous animation again from its beginning when it is selected again', () => {
    const { node, playback } = setup([linearClip(), otherClip()]);
    playback.step('next');
    playback.select(1);
    playback.select(0);
    expect(playback.time).toBe(0);
    expect(node.position.x).toBe(0);
  });
});
