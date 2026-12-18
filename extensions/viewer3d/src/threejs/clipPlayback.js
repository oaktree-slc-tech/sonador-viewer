// Playback of the animations of a GLB scene for the CINE toolbar of an M3D viewport.
//
// One animation is selected at a time, by its index in the file (glTF names are optional and can
// repeat). Stop pauses in place; a clip repeats from its beginning while it plays. Times are those
// of the clip as it was authored: the speed scales only how fast playback advances.

/** The keyframe times of a clip: the times of all its tracks, sorted, each time once */
export function clipKeyframeTimes(clip) {
  const times = [];
  ((clip && clip.tracks) || []).forEach((track) => {
    Array.prototype.forEach.call(track.times || [], (time) => times.push(time));
  });
  times.sort((a, b) => a - b);
  return times.filter((time, i) => i === 0 || time !== times[i - 1]);
}

/**
 * The time a step button moves a clip to, or null to leave it in place. First and last go to the
 * start and end of the clip; previous and next to the nearest keyframe before or after `time`.
 */
export function keyframeStepTarget(direction, time, keyframes, duration) {
  if (direction === 'first') {
    return 0;
  }
  if (direction === 'last') {
    return duration;
  }
  if (direction === 'next') {
    const next = keyframes.find((keyframe) => keyframe > time);
    return next === undefined ? null : next;
  }
  if (direction === 'previous') {
    const before = keyframes.filter((keyframe) => keyframe < time);
    return before.length ? before[before.length - 1] : null;
  }
  return null;
}

// The name each clip has in its file, '' when the file gives none. GLTFLoader names an unnamed
// animation "animation_<index>", which a file may also use as a name.
const authoredNames = new WeakMap();

/**
 * Records the names the file gives the clips GLTFLoader parsed from it: `animationDefs` are the
 * file's animations (parser.json.animations), in the order of the clips.
 */
export function recordAuthoredAnimationNames(clips, animationDefs) {
  (clips || []).forEach((clip, index) => {
    const def = animationDefs && animationDefs[index];
    if (clip && def) {
      authoredNames.set(clip, typeof def.name === 'string' ? def.name : '');
    }
  });
}

const authoredName = clip => (authoredNames.has(clip) ? authoredNames.get(clip) : clip.name || '');

/** The animations of a scene for the drop-down: index, authored name ('' when unnamed), duration */
export function describeAnimations(clips) {
  return (clips || []).map((clip, index) => ({
    index,
    name: clip ? authoredName(clip) : '',
    duration: clip ? clip.duration : 0,
  }));
}

export class ClipPlayback {
  constructor(mixer, clips) {
    this.mixer = mixer;
    this.clips = clips || [];
    this._index = 0;
    this._action = null;
    this._playing = false;
    this._keyframes = new Map();
  }

  get animations() {
    return describeAnimations(this.clips);
  }

  get selectedIndex() {
    return this._index;
  }

  get playing() {
    return this._playing;
  }

  /** Elapsed time of the selected animation, in authored clip time */
  get time() {
    return this._action ? this._action.time : 0;
  }

  get duration() {
    const clip = this.clips[this._index];
    return clip ? clip.duration : 0;
  }

  keyframes(index = this._index) {
    if (!this._keyframes.has(index)) {
      this._keyframes.set(index, clipKeyframeTimes(this.clips[index]));
    }
    return this._keyframes.get(index);
  }

  /**
   * Selects an animation. Another animation starts from its beginning and shows its first frame at
   * once; playback continues if it was playing. The previous animation no longer affects the model.
   */
  select(index) {
    if (!this.clips[index]) {
      return false;
    }
    if (index === this._index && this._action) {
      return false;
    }
    if (this._action) {
      // Stopping first gives the model back its own pose for what only the old animation moved
      this._action.stop();
      this._action = null;
    }
    this._index = index;
    this._activate();
    return true;
  }

  play() {
    this._ensureAction();
    this._playing = true;
  }

  stop() {
    this._playing = false;
  }

  /** Speed as a multiple of real time */
  setSpeed(timeScale) {
    if (this.mixer && Number.isFinite(timeScale)) {
      this.mixer.timeScale = timeScale;
    }
  }

  /** Moves the selected animation to `time` (authored clip time) and shows that pose */
  seek(time) {
    this._ensureAction();
    this._action.time = Math.min(Math.max(time, 0), this.duration);
    this.mixer.update(0);
  }

  /**
   * 'first' | 'previous' | 'next' | 'last': playback continues from the new time if playing. Before
   * any playback the clip is at 0, so previous changes nothing.
   */
  step(direction) {
    // A step that goes nowhere leaves the model as it is: the action is activated only to seek
    const target = keyframeStepTarget(direction, this.time, this.keyframes(), this.duration);
    if (target === null) {
      return false;
    }
    this.seek(target);
    return true;
  }

  /** Advances playback by `delta` seconds of real time */
  update(delta) {
    if (this._playing && this._action) {
      this.mixer.update(delta);
    }
  }

  _ensureAction() {
    if (!this._action) {
      this._activate();
    }
  }

  _activate() {
    const clip = this.clips[this._index];
    if (!clip) {
      return;
    }
    this._action = this.mixer.clipAction(clip);
    this._action.reset();
    this._action.play();
    this.mixer.update(0);
  }
}

export default ClipPlayback;
