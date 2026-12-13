// A synthetic hip scene: a CT volume, a segmentation of it, a series of STL models in the forms the
// known writers produce, and landmark set documents. Every identifier is made up. The writer forms
// (docs: writer inventory) are:
// - `ioModel`: the Python library's encoder: frame copied from the source, a Referenced Series
//   Sequence item listing the source's instances, units declared (mm by default). No equipment tags,
//   no Source Instance Sequence: its lineage is a candidate.
// - `derivedModel`: a model whose Source Instance Sequence names its source instances: derivation.
// - `exporterModel`: a planning exporter: frame copied, series-only references, units declared.
// - `segModel`: a mesh made from a segmentation: no frame, references to the SEG and the CT, each
//   listing instances, units declared.
// - `legacyModel`: series-only reference, no frame, no units.

export const STUDY = '2.25.1000';
export const FRAME = '2.25.2000';
export const OTHER_FRAME = '2.25.2001';
export const CT = '2.25.3000';
export const CT_OBLIQUE = '2.25.3001';
export const SEG = '2.25.3100';
export const M3D_SERIES = '2.25.3200';
export const SR_SERIES = '2.25.3300';

const ROWS = 256;
const SPACING = 1.6; // 409.6 mm across
const SLICES = 120; // 2 mm apart, z from -170 to 68

/** Axial CT instances: the first pixel centre at x -204 mm, y -100 mm (the table side is further from the centre) */
export function axialInstances({ series = CT, frame = FRAME, slices = SLICES, zStart = -170 } = {}) {
  return Array.from({ length: slices }, (_, i) => ({
    StudyInstanceUID: STUDY,
    SeriesInstanceUID: series,
    SOPInstanceUID: `${series}.${i + 1}`,
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
    Modality: 'CT',
    FrameOfReferenceUID: frame,
    ImagePositionPatient: [-204, -100, zStart + 2 * i],
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    PixelSpacing: [SPACING, SPACING],
    Rows: ROWS,
    Columns: ROWS,
  }));
}

/** A CT tilted 30 degrees about x, its volume covering the same region */
export function obliqueInstances({ series = CT_OBLIQUE, frame = FRAME } = {}) {
  const c = Math.cos(Math.PI / 6);
  const s = Math.sin(Math.PI / 6);
  const normal = [0, -s, c];
  return Array.from({ length: 140 }, (_, i) => {
    const depth = -200 + 2 * i;
    return {
      StudyInstanceUID: STUDY,
      SeriesInstanceUID: series,
      SOPInstanceUID: `${series}.${i + 1}`,
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
      Modality: 'CT',
      FrameOfReferenceUID: frame,
      // Row along x; column direction (0, c, s); the corner chosen so that the plane is centred
      ImagePositionPatient: [-204, -204 * c + depth * normal[1], -204 * s + depth * normal[2]],
      ImageOrientationPatient: [1, 0, 0, 0, c, s],
      PixelSpacing: [SPACING, SPACING],
      Rows: ROWS,
      Columns: ROWS,
    };
  });
}

export function segInstance() {
  return {
    StudyInstanceUID: STUDY,
    SeriesInstanceUID: SEG,
    SOPInstanceUID: `${SEG}.1`,
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
    Modality: 'SEG',
    FrameOfReferenceUID: FRAME,
    ReferencedSeriesSequence: [{ SeriesInstanceUID: CT, ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: `${CT}.1` }] }],
  };
}

/** A metadata store over series: { [SeriesInstanceUID]: instances } */
export function storeOf(seriesByUid) {
  const series = Object.entries(seriesByUid).map(([SeriesInstanceUID, instances]) => ({ SeriesInstanceUID, StudyInstanceUID: STUDY, instances }));
  return {
    getStudyInstanceUIDs: () => [STUDY],
    getStudy: uid => (uid === STUDY ? { StudyInstanceUID: STUDY, series } : undefined),
    getSeries: (studyUid, seriesUid) => (studyUid === STUDY ? series.find(candidate => candidate.SeriesInstanceUID === seriesUid) : undefined),
  };
}

export const defaultStore = () => storeOf({ [CT]: axialInstances(), [SEG]: [segInstance()] });

const mm = [{ CodeValue: 'mm', CodingSchemeDesignator: 'UCUM', CodeMeaning: 'mm' }];
const listing = (series, count = 2) => ({
  SeriesInstanceUID: series,
  ReferencedInstanceSequence: Array.from({ length: count }, (_, i) => ({ ReferencedSOPClassUID: '1.2.840.10008.5.1.4.1.1.2', ReferencedSOPInstanceUID: `${series}.${i + 1}` })),
});

let counter = 0;
const model = extra => ({
  StudyInstanceUID: STUDY,
  SeriesInstanceUID: M3D_SERIES,
  SOPInstanceUID: `${M3D_SERIES}.${(counter += 1)}`,
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.104.3',
  Modality: 'M3D',
  ...extra,
});

export const ioModel = (extra = {}) => model({
  FrameOfReferenceUID: FRAME, ReferencedSeriesSequence: [listing(CT)], MeasurementUnitsCodeSequence: mm, ...extra,
});
export const exporterModel = (extra = {}) => model({
  FrameOfReferenceUID: FRAME, ReferencedSeriesSequence: [{ SeriesInstanceUID: CT }], MeasurementUnitsCodeSequence: mm, ...extra,
});
export const segModel = (extra = {}) => model({
  ReferencedSeriesSequence: [listing(SEG, 1), listing(CT)], MeasurementUnitsCodeSequence: mm, ...extra,
});
// A model whose Source Instance Sequence names the CT instances it was derived from (the derivation
// evidence), resolved through the Common Instance Reference that lists them
export const sourceOf = (...series) => ({
  SourceInstanceSequence: series.map(uid => ({ ReferencedSOPClassUID: '1.2.840.10008.5.1.4.1.1.2', ReferencedSOPInstanceUID: `${uid}.1` })),
  ReferencedSeriesSequence: series.map(uid => listing(uid)),
});
export const derivedModel = (extra = {}) => model({
  FrameOfReferenceUID: FRAME, MeasurementUnitsCodeSequence: mm, ...sourceOf(CT), ...extra,
});
export const legacyModel = (extra = {}) => model({ ReferencedSeriesSequence: [{ SeriesInstanceUID: CT }], ...extra });

// Bounds of the models in patient millimetres (LPS)
export const PELVIS = { min: [-130, -60, -60], max: [130, 70, 40] };
export const LEFT_FEMUR = { min: [40, -40, -165], max: [120, 40, -40] };
export const RIGHT_FEMUR = { min: [-120, -40, -165], max: [-40, 40, -40] };
// A mirrored (RAS) left femur lands where the right one is: x and y negated
export const ras = bounds => ({ min: [-bounds.max[0], -bounds.max[1], bounds.min[2]], max: [-bounds.min[0], -bounds.min[1], bounds.max[2]] });
export const inMetres = bounds => ({ min: bounds.min.map(v => v / 1000), max: bounds.max.map(v => v / 1000) });
// A model that is not mirror-symmetric about the patient's mid-sagittal plane, for mirror checks
export const LEFT_ONLY = { min: [60, -20, -120], max: [180, 60, -60] };

/** A landmark set store entry: a hip joint centre (inside the femoral head) and a surface point */
export function landmarkEntry({ sourceSeries = CT, frame = FRAME, document = 'doc1', trackingUid = '2.25.9000', evidence = { [CT]: [`${CT}.1`] } } = {}) {
  const set = {
    trackingUid,
    name: 'Hip landmarks',
    domain: 'patient',
    frameOfReferenceUID: frame,
    sourceSeries,
    landmarks: [
      { ordinal: 1, name: 'Left hip centre', point: [85, 0, -60] },
      { ordinal: 2, name: 'Greater trochanter', point: [118, 10, -80] },
      { ordinal: 3, name: null, point: [60, 5, -150] },
    ],
  };
  return {
    key: `${document}::${trackingUid}`,
    set,
    document: { SOPInstanceUID: document, SeriesInstanceUID: SR_SERIES, StudyInstanceUID: STUDY, evidence, kind: 'exchange' },
  };
}

// A knee scan registered into the hip scan's frame, below it (z -560 to -322)
export const KNEE_CT = '2.25.3002';
export const kneeInstances = () => axialInstances({ series: KNEE_CT, zStart: -560 });
// A whole femur, assembled from both scans
export const WHOLE_FEMUR = { min: [40, -40, -540], max: [120, 40, -40] };
