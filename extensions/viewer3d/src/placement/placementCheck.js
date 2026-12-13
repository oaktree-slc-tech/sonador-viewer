// The placement check of a model against its source imaging: whether its bounds lie in the source
// volumes (every scan in the model's frame that its lineage names, taken together), read in the model's unit and the patient (LPS) axes, and whether only a mirrored (RAS) or a
// metre-scale reading would. The volume is taken from the image geometry in the metadata (orientation,
// position, spacing and size of each image), so oblique volumes are checked in their own axes and no
// pixel data is needed. Nothing is corrected: the result only describes what fits.

const asArray = value => (Array.isArray(value) ? value : value ? [value] : []);

// A model lies in the volume when at least this fraction of its bounding box is inside it, at a
// plausible size: at least this many millimetres across, at most this many times the volume's size
const MIN_OVERLAP = 0.5;
const MIN_EXTENT_MM = 1;
const MAX_EXTENT_RATIO = 2;

const CHECK_STATUS = Object.freeze({
  PASS: 'pass', FAIL: 'fail', INCONCLUSIVE: 'inconclusive', UNAVAILABLE: 'unavailable', INCOMPLETE: 'incomplete',
});
const CHECK_CAUSES = Object.freeze({ OUTSIDE: 'outside', MIRRORED: 'mirrored', METRES: 'metres' });

const numbers = (values, length) => {
  const list = Array.isArray(values) ? values : String(values === undefined || values === null ? '' : values).split('\\');
  if (list.length < length) {
    return undefined;
  }
  const parsed = list.slice(0, length).map(Number);
  return parsed.every(Number.isFinite) ? parsed : undefined;
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The planes of an instance: [{ position, orientation, spacing, rows, columns }] (single or multi-frame) */
function planesOf(instance) {
  if (!instance) {
    return [];
  }
  const rows = Number(instance.Rows);
  const columns = Number(instance.Columns);
  const shared = asArray(instance.SharedFunctionalGroupsSequence)[0] || {};
  const sharedOrientation = numbers(asArray(shared.PlaneOrientationSequence)[0]?.ImageOrientationPatient, 6);
  const sharedSpacing = numbers(asArray(shared.PixelMeasuresSequence)[0]?.PixelSpacing, 2);
  const frames = asArray(instance.PerFrameFunctionalGroupsSequence);
  if (frames.length) {
    return frames.map(frame => ({
      position: numbers(asArray(frame.PlanePositionSequence)[0]?.ImagePositionPatient, 3),
      orientation: numbers(asArray(frame.PlaneOrientationSequence)[0]?.ImageOrientationPatient, 6) || sharedOrientation,
      spacing: numbers(asArray(frame.PixelMeasuresSequence)[0]?.PixelSpacing, 2) || sharedSpacing,
      rows,
      columns,
    }));
  }
  return [{
    position: numbers(instance.ImagePositionPatient, 3),
    orientation: numbers(instance.ImageOrientationPatient, 6) || sharedOrientation,
    spacing: numbers(instance.PixelSpacing, 2) || sharedSpacing,
    rows,
    columns,
  }];
}

/**
 * The box a series' images span, in the axes of its first image: { axes: [row, column, normal],
 * min: [3], max: [3] } in millimetres along each axis, or null when the geometry is incomplete.
 *
 * @param {object[]} instances - the series' naturalized instance metadata
 */
function sourceGeometryOf(instances) {
  const planes = asArray(instances).flatMap(planesOf)
    .filter(plane => plane.position && plane.orientation && plane.spacing && plane.rows > 0 && plane.columns > 0);
  if (!planes.length) {
    return null;
  }
  const [first] = planes;
  const row = first.orientation.slice(0, 3);
  const column = first.orientation.slice(3, 6);
  const normal = cross(row, column);
  if (Math.hypot(...normal) < 1e-6) {
    return null;
  }
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const depths = [];
  planes.forEach(({ position, spacing, rows, columns }) => {
    // The position is the centre of the first pixel; spacing is [between rows, between columns]
    const u = dot(position, row);
    const v = dot(position, column);
    min[0] = Math.min(min[0], u - spacing[1] / 2);
    max[0] = Math.max(max[0], u + (columns - 0.5) * spacing[1]);
    min[1] = Math.min(min[1], v - spacing[0] / 2);
    max[1] = Math.max(max[1], v + (rows - 0.5) * spacing[0]);
    depths.push(dot(position, normal));
  });
  depths.sort((a, b) => a - b);
  const gaps = depths.slice(1).map((depth, i) => depth - depths[i]).filter(gap => gap > 1e-6);
  const half = gaps.length ? gaps[Math.floor(gaps.length / 2)] / 2 : Math.max(0.5, Number(asArray(instances)[0]?.SliceThickness) / 2 || 0.5);
  min[2] = depths[0] - half;
  max[2] = depths[depths.length - 1] + half;
  return { axes: [row, column, normal], min, max };
}

const extentOf = box => Math.max(...[0, 1, 2].map(d => box.max[d] - box.min[d]));

// Points of the model's box tested against the volumes, per axis
const SAMPLES = 8;

/** The model's box read with a scale (mm per unit) and axis signs, in patient coordinates */
function readingOf(bounds, scale, signs) {
  const ends = [0, 1, 2].map(d => [bounds.min[d], bounds.max[d]].map(v => v * scale * signs[d]).sort((a, b) => a - b));
  return { min: ends.map(([low]) => low), max: ends.map(([, high]) => high) };
}

/** The patient-axis extent of the volumes together */
function unionExtentOf(volumes) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  volumes.forEach((volume) => {
    for (let corner = 0; corner < 8; corner++) {
      const local = [0, 1, 2].map(d => ((corner >> d) & 1 ? volume.max[d] : volume.min[d]));
      for (let axis = 0; axis < 3; axis++) {
        const value = volume.axes.reduce((sum, direction, d) => sum + direction[axis] * local[d], 0);
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  });
  return Math.max(...[0, 1, 2].map(axis => max[axis] - min[axis]));
}

const inside = (point, volume) => volume.axes.every((axis, d) => {
  const value = dot(point, axis);
  return value >= volume.min[d] - 1e-6 && value <= volume.max[d] + 1e-6;
});

/** The fraction of a box (patient coordinates) inside any of the volumes, sampled on a grid */
function coveredFraction(box, volumes) {
  const at = (d, i) => (box.max[d] === box.min[d] ? box.min[d] : box.min[d] + ((i + 0.5) / SAMPLES) * (box.max[d] - box.min[d]));
  let covered = 0;
  for (let i = 0; i < SAMPLES; i++) {
    for (let j = 0; j < SAMPLES; j++) {
      for (let k = 0; k < SAMPLES; k++) {
        const point = [at(0, i), at(1, j), at(2, k)];
        if (volumes.some(volume => inside(point, volume))) {
          covered += 1;
        }
      }
    }
  }
  return covered / (SAMPLES * SAMPLES * SAMPLES);
}

function fits(bounds, scale, signs, volumes) {
  const box = readingOf(bounds, scale, signs);
  const extent = extentOf(box);
  return coveredFraction(box, volumes) >= MIN_OVERLAP && extent >= MIN_EXTENT_MM && extent <= MAX_EXTENT_RATIO * unionExtentOf(volumes);
}

/**
 * Check a model against its source volumes: a model made from several scans in one frame is checked
 * against them together.
 *
 * @param {{ min: number[], max: number[] }} bounds - the model's bounds in its own coordinates
 * @param {number|null} factor - millimetres per model unit; null when the unit is unknown (read as mm)
 * @param {object|object[]|null} geometry - sourceGeometryOf(), or several
 * @returns {{ status: string, cause?: string, ambiguity?: string[] }}
 *   pass: it fits as read, and no other reading does; inconclusive: it fits as read, and so does a
 *   mirrored (`axes`) or metre-scale (`units`) reading; fail: it does not fit as read (`cause`:
 *   mirrored or metres when only that reading fits, else outside); unavailable: no bounds or geometry
 */
function checkPlacement(bounds, factor, geometry) {
  const volumes = asArray(geometry).filter(Boolean);
  if (!bounds || !volumes.length || !bounds.min || !bounds.max) {
    return { status: CHECK_STATUS.UNAVAILABLE };
  }
  const scale = Number(factor) > 0 ? Number(factor) : 1;
  const asRead = fits(bounds, scale, [1, 1, 1], volumes);
  const mirrored = fits(bounds, scale, [-1, -1, 1], volumes);
  const metres = fits(bounds, scale * 1000, [1, 1, 1], volumes);
  if (asRead) {
    const ambiguity = [mirrored && 'axes', metres && 'units'].filter(Boolean);
    return ambiguity.length ? { status: CHECK_STATUS.INCONCLUSIVE, ambiguity } : { status: CHECK_STATUS.PASS };
  }
  const only = [mirrored && CHECK_CAUSES.MIRRORED, metres && CHECK_CAUSES.METRES].filter(Boolean);
  return { status: CHECK_STATUS.FAIL, cause: only.length === 1 ? only[0] : CHECK_CAUSES.OUTSIDE };
}

export { CHECK_CAUSES, CHECK_STATUS, checkPlacement, coveredFraction, planesOf, sourceGeometryOf };
