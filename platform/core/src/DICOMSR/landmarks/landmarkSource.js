// The imaging a patient-domain landmark set was taken on, as its document states it, for the
// eligibility of 3D models: the set's Source-Series when it names one, else the series of the
// document's evidence that hold the set's Frame of Reference. Unlike the panel's attribution
// (landmarkPlacement.js `attributionOf`), the document's own series never stands in: a report is not
// imaging lineage.

import { asArray } from '../utils/codedConcept';

import { frameOfReferenceOf } from './landmarkPlacement';

const SOURCE_EVIDENCE = Object.freeze({
  SOURCE_SERIES: 'source-series',
  EVIDENCE_FRAME: 'evidence-frame',
});

/**
 * The source imaging of a set.
 *
 * @param {object} set - a set of readLandmarkSets
 * @param {object} document - { SeriesInstanceUID, StudyInstanceUID, evidence } of the set's document
 * @param {object} [store] - the metadata store (DicomMetadataStore)
 * @returns {{ seriesInstanceUIDs: string[], evidence: string|null }}
 */
function sourceOfSet(set, document, store) {
  if (!set || set.domain !== 'patient') {
    return { seriesInstanceUIDs: [], evidence: null };
  }
  if (set.sourceSeries) {
    return { seriesInstanceUIDs: [set.sourceSeries], evidence: SOURCE_EVIDENCE.SOURCE_SERIES };
  }
  const getSeries = uid => (store && typeof store.getSeries === 'function'
    ? store.getSeries(document && document.StudyInstanceUID, uid) : undefined);
  const referenced = Object.keys((document && document.evidence) || {})
    .filter(uid => uid !== (document && document.SeriesInstanceUID));
  const ofFrame = set.frameOfReferenceUID
    ? referenced.filter(uid => frameOfReferenceOf(getSeries(uid)) === set.frameOfReferenceUID) : [];
  return ofFrame.length
    ? { seriesInstanceUIDs: asArray(ofFrame), evidence: SOURCE_EVIDENCE.EVIDENCE_FRAME }
    : { seriesInstanceUIDs: [], evidence: null };
}

export { SOURCE_EVIDENCE, sourceOfSet };
