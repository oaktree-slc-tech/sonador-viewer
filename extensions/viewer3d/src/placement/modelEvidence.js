// What one model instance says about where it lies: its own Frame of Reference, its producer, and the
// imaging it was made from, each with the path the evidence came by and its strength. Read per
// instance, from naturalized metadata already loaded; nothing is fetched.
//
// Strength of a source:
// - `derivation`: a SOP instance named by the Source Instance Sequence (0042,0013), resolved to its
//   series through the metadata store or through the instance lists of the model's own references
//   (Common Instance Reference). A SOP instance found nowhere stays unresolved. By a Sonador
//   convention that deviates from the standard, an item may instead name a whole series by its
//   Series Instance UID, and its study by Study Instance UID when another. When an item names both,
//   an instance that resolves (in the item's study) decides and a differing series is recorded as a
//   conflict; an instance that does not resolve falls back to the series.
// - `contract`: a Referenced Series Sequence item of a producer whose recognised contract says its
//   series references name the source imaging.
// - `candidate`: any other reference, an instance list included: a reference is not proof of derivation.
// A source that is a segmentation is followed, by its exact instance, to the imaging it references,
// with the strength of the link to it; an earlier model by its own evidence, each source at the
// weaker of the two links. An intermediate instance the store does not hold leaves the ancestry
// unresolved.
//
// A model's frame is the Frame of Reference UID of its own headers: a frame found on a referenced
// series is never taken as the model's.

const DERIVED_MODALITIES = ['SEG', 'SR', 'M3D', 'DOC', 'PR', 'KO', 'RTSTRUCT'];
const INTERMEDIATE_MODALITIES = ['SEG', 'M3D'];
const MAX_ANCESTRY = 3;

const EVIDENCE_PATHS = Object.freeze({
  SOURCE_INSTANCE: 'source-instance',
  SOURCE_SERIES: 'source-series',
  COMMON_INSTANCE: 'common-instance',
  REFERENCED_SERIES: 'referenced-series',
  OTHER_STUDY: 'other-study',
  SEG_ANCESTRY: 'seg-ancestry',
  MODEL_ANCESTRY: 'model-ancestry',
});

const SOURCE_SERIES_MISMATCH = 'source-series-mismatch';

const STRENGTH = Object.freeze({ DERIVATION: 'derivation', CONTRACT: 'contract', CANDIDATE: 'candidate' });
const isVerified = strength => strength === STRENGTH.DERIVATION || strength === STRENGTH.CONTRACT;

const asArray = value => (Array.isArray(value) ? value : value ? [value] : []);
const trimmed = value => (value === undefined || value === null ? '' : String(Array.isArray(value) ? value.join('\\') : value).trim());

/** The series of a study in the metadata store, or undefined */
function storeSeries(store, StudyInstanceUID, SeriesInstanceUID) {
  return store && typeof store.getSeries === 'function' && SeriesInstanceUID
    ? store.getSeries(StudyInstanceUID, SeriesInstanceUID) : undefined;
}

/** Every series of a study in the metadata store */
function studySeries(store, StudyInstanceUID) {
  const study = store && typeof store.getStudy === 'function' ? store.getStudy(StudyInstanceUID) : undefined;
  return (study && study.series) || [];
}

/** A series' modality and Frame of Reference, from its first instance that names them */
function seriesFacts(series) {
  const instances = asArray(series && series.instances);
  const modality = (instances.find(instance => instance && instance.Modality) || {}).Modality || (series && series.Modality);
  const framed = instances.find(instance => instance && instance.FrameOfReferenceUID);
  return { modality: modality || undefined, frameOfReferenceUID: framed ? framed.FrameOfReferenceUID : undefined };
}

/** The producer of an instance and the contract it is recognised by, if any */
function producerOf(metadata, contracts = []) {
  const producer = {
    manufacturer: trimmed(metadata && metadata.Manufacturer) || null,
    modelName: trimmed(metadata && metadata.ManufacturerModelName) || null,
    softwareVersions: trimmed(metadata && metadata.SoftwareVersions) || null,
  };
  const contract = producer.manufacturer && asArray(contracts).find(candidate => candidate
    && candidate.manufacturer === producer.manufacturer
    && (!candidate.modelName || candidate.modelName === producer.modelName)
    && (typeof candidate.softwareVersions !== 'function' || candidate.softwareVersions(producer.softwareVersions)));
  return { ...producer, contract: contract || null };
}

/**
 * The series a SOP instance belongs to: from the store, searched in the study the source item names
 * and then the model's, else from the model's own reference lists
 */
function seriesOfInstance(sopInstanceUID, metadata, { store, StudyInstanceUID, sourceStudy = StudyInstanceUID }) {
  const holds = series => asArray(series.instances).some(instance => instance && instance.SOPInstanceUID === sopInstanceUID);
  const studies = sourceStudy && sourceStudy !== StudyInstanceUID ? [sourceStudy, StudyInstanceUID] : [StudyInstanceUID];
  const cached = studies
    .map(study => ({ study, series: studySeries(store, study).find(holds) }))
    .find(({ series }) => series);
  if (cached) {
    return { StudyInstanceUID: cached.study, seriesInstanceUID: cached.series.SeriesInstanceUID };
  }
  const lists = [
    ...asArray(metadata && metadata.ReferencedSeriesSequence).map(item => ({ StudyInstanceUID, item })),
    ...asArray(metadata && metadata.StudiesContainingOtherReferencedInstancesSequence)
      .flatMap(study => asArray(study && study.ReferencedSeriesSequence).map(item => ({ StudyInstanceUID: study.StudyInstanceUID, item }))),
  ];
  const listed = lists.find(({ item }) => item && item.SeriesInstanceUID
    && asArray(item.ReferencedInstanceSequence).some(instance => instance && instance.ReferencedSOPInstanceUID === sopInstanceUID));
  return listed ? { StudyInstanceUID: listed.StudyInstanceUID, seriesInstanceUID: listed.item.SeriesInstanceUID } : undefined;
}

/**
 * The references an instance makes: { seriesInstanceUID, StudyInstanceUID, sopInstanceUID?, path,
 * strength, unresolved? }
 */
function referencesOf(metadata, { StudyInstanceUID, store, contract } = {}) {
  const references = [];
  const seriesStrength = contract && contract.seriesReferencesAreSources ? STRENGTH.CONTRACT : STRENGTH.CANDIDATE;

  asArray(metadata && metadata.SourceInstanceSequence).forEach((item) => {
    const uid = trimmed(item && item.ReferencedSOPInstanceUID);
    // Sonador convention, a deviation from the standard: an item may name a whole source series
    // (Series Instance UID, and Study Instance UID when another study's) instead of its instances
    const series = trimmed(item && item.SeriesInstanceUID);
    const study = trimmed(item && item.StudyInstanceUID) || StudyInstanceUID;
    if (!uid && !series) {
      return;
    }
    const found = uid ? seriesOfInstance(uid, metadata, { store, StudyInstanceUID, sourceStudy: study }) : undefined;
    if (found) {
      references.push({
        StudyInstanceUID: found.StudyInstanceUID, seriesInstanceUID: found.seriesInstanceUID, sopInstanceUID: uid, path: EVIDENCE_PATHS.SOURCE_INSTANCE, strength: STRENGTH.DERIVATION,
      });
      if (series && series !== found.seriesInstanceUID) {
        references.push({
          StudyInstanceUID: study, seriesInstanceUID: series, sopInstanceUID: uid, path: EVIDENCE_PATHS.SOURCE_SERIES, unresolved: SOURCE_SERIES_MISMATCH, usedSeriesInstanceUID: found.seriesInstanceUID,
        });
      }
      return;
    }
    if (series) {
      references.push({
        StudyInstanceUID: study, seriesInstanceUID: series, ...(uid ? { sopInstanceUID: uid } : {}), path: EVIDENCE_PATHS.SOURCE_SERIES, strength: STRENGTH.DERIVATION,
      });
      return;
    }
    references.push({
      StudyInstanceUID, seriesInstanceUID: undefined, sopInstanceUID: uid, path: EVIDENCE_PATHS.SOURCE_INSTANCE, strength: STRENGTH.DERIVATION, unresolved: 'source-instance-not-found',
    });
  });

  asArray(metadata && metadata.ReferencedSeriesSequence).forEach((item) => {
    if (item && item.SeriesInstanceUID) {
      const listsInstances = asArray(item.ReferencedInstanceSequence).some(instance => instance && instance.ReferencedSOPInstanceUID);
      references.push({
        StudyInstanceUID,
        seriesInstanceUID: item.SeriesInstanceUID,
        sopInstanceUIDs: listsInstances
          ? asArray(item.ReferencedInstanceSequence).map(instance => instance && instance.ReferencedSOPInstanceUID).filter(Boolean) : undefined,
        path: listsInstances ? EVIDENCE_PATHS.COMMON_INSTANCE : EVIDENCE_PATHS.REFERENCED_SERIES,
        strength: seriesStrength,
      });
    }
  });

  asArray(metadata && metadata.StudiesContainingOtherReferencedInstancesSequence).forEach((study) => {
    asArray(study && study.ReferencedSeriesSequence).forEach((item) => {
      if (item && item.SeriesInstanceUID) {
        references.push({
          StudyInstanceUID: study.StudyInstanceUID, seriesInstanceUID: item.SeriesInstanceUID, path: EVIDENCE_PATHS.OTHER_STUDY, strength: STRENGTH.CANDIDATE,
        });
      }
    });
  });
  return references;
}

const STRENGTH_ORDER = [STRENGTH.DERIVATION, STRENGTH.CONTRACT, STRENGTH.CANDIDATE];
const stronger = (a, b) => (STRENGTH_ORDER.indexOf(a) <= STRENGTH_ORDER.indexOf(b) ? a : b);
const weaker = (a, b) => (STRENGTH_ORDER.indexOf(a) >= STRENGTH_ORDER.indexOf(b) ? a : b);

/**
 * The intermediate instances a reference names: the exact SOP instance of a source link, those an
 * instance list names, else (an unqualified series reference) every instance of the series, or only
 * those the exact references name when there are any. An unqualified reference keeps its own strength
 * for the instances it is narrowed to. An instance the store does not hold is reported missing by the
 * reference that names it; no sibling stands in for it.
 */
function intermediatesOf(reference, series, exactlyNamed) {
  const instances = asArray(series && series.instances).filter(Boolean);
  const byUid = uid => instances.find(instance => instance.SOPInstanceUID === uid);
  const named = reference.sopInstanceUID ? [reference.sopInstanceUID] : reference.sopInstanceUIDs;
  if (named && named.length) {
    return { found: named.map(byUid).filter(Boolean), missing: named.filter(uid => !byUid(uid)) };
  }
  const exact = exactlyNamed.get(reference.seriesInstanceUID);
  if (exact) {
    return { found: [...exact].map(byUid).filter(Boolean), missing: [] };
  }
  return { found: instances, missing: [] };
}

/** The instances of each series that resolved references name exactly; a rejected reference selects nothing */
function exactlyNamedOf(references) {
  const named = new Map();
  references
    .filter(reference => !reference.unresolved && reference.seriesInstanceUID)
    .forEach((reference) => {
      const uids = reference.sopInstanceUID ? [reference.sopInstanceUID] : reference.sopInstanceUIDs || [];
      if (uids.length) {
        named.set(reference.seriesInstanceUID, new Set([...(named.get(reference.seriesInstanceUID) || []), ...uids]));
      }
    });
  return named;
}

const unresolvedKey = item => [item.unresolved, item.StudyInstanceUID, item.seriesInstanceUID, item.sopInstanceUID].join('|');
const distinctUnresolved = items => [...new Map(items.map(item => [unresolvedKey(item), item])).values()];

/**
 * The image series a model was made from: its resolved references, a segmentation or earlier model
 * followed to the imaging it references. A segmentation's references name its source images (SEG
 * IOD), so its imaging takes the strength of the link to the segmentation. An earlier model is
 * evaluated by its own evidence, and each of its sources takes the weaker of the two links. Returns
 * { sources, unresolved }.
 */
function sourcesOf(references, store, { depth = 0, producerContracts } = {}) {
  const sources = new Map();
  const unresolved = [];
  const keep = (source) => {
    const known = sources.get(source.seriesInstanceUID);
    if (!known) {
      sources.set(source.seriesInstanceUID, { ...source, paths: [source.path] });
      return;
    }
    known.strength = stronger(known.strength, source.strength);
    if (!known.paths.includes(source.path)) {
      known.paths.push(source.path);
    }
  };
  const exactlyNamed = exactlyNamedOf(references);

  references.forEach((reference) => {
    if (reference.unresolved || !reference.seriesInstanceUID) {
      unresolved.push(reference);
      return;
    }
    const series = storeSeries(store, reference.StudyInstanceUID, reference.seriesInstanceUID);
    const { modality, frameOfReferenceUID } = seriesFacts(series);
    if (!INTERMEDIATE_MODALITIES.includes(modality)) {
      if (!(modality && DERIVED_MODALITIES.includes(modality))) {
        keep({ ...reference, modality, frameOfReferenceUID });
      }
      return;
    }
    const { found, missing } = intermediatesOf(reference, series, exactlyNamed);
    missing.forEach(uid => unresolved.push({ ...reference, sopInstanceUID: uid, unresolved: 'intermediate-not-loaded' }));
    if (depth >= MAX_ANCESTRY) {
      found.forEach(instance => unresolved.push({ ...reference, sopInstanceUID: instance.SOPInstanceUID, unresolved: 'ancestry-too-deep' }));
      return;
    }
    found.forEach((instance) => {
      const upstream = modality === 'SEG'
        ? sourcesOf(referencesOf(instance, { StudyInstanceUID: reference.StudyInstanceUID, store, contract: { seriesReferencesAreSources: true } })
          .map(upstreamReference => ({ ...upstreamReference, strength: reference.strength })), store, { depth: depth + 1, producerContracts })
        : (() => {
          const parent = modelEvidenceOf(instance, { store, StudyInstanceUID: reference.StudyInstanceUID, producerContracts, depth: depth + 1 });
          return {
            sources: [...parent.verifiedSources, ...parent.candidateSources]
              .map(source => ({ ...source, strength: weaker(reference.strength, source.strength) })),
            unresolved: parent.unresolved,
          };
        })();
      if (!upstream.sources.length) {
        unresolved.push({ ...reference, sopInstanceUID: instance.SOPInstanceUID, unresolved: 'ancestry-not-resolved' });
      }
      upstream.sources.forEach(source => keep({
        ...source,
        path: modality === 'SEG' ? EVIDENCE_PATHS.SEG_ANCESTRY : EVIDENCE_PATHS.MODEL_ANCESTRY,
        via: instance.SOPInstanceUID,
      }));
      unresolved.push(...upstream.unresolved);
    });
  });
  return { sources: [...sources.values()].map(source => ({ ...source, verified: isVerified(source.strength) })), unresolved: distinctUnresolved(unresolved) };
}

/**
 * The evidence of one model instance.
 *
 * @param {object} metadata - the instance's naturalized metadata
 * @param {object} options
 * @param {object} [options.store] - the metadata store (DicomMetadataStore)
 * @param {string} [options.StudyInstanceUID] - the model's study
 * @param {object[]} [options.producerContracts] - { manufacturer, modelName?, softwareVersions?(v),
 *   units?, seriesReferencesAreSources? }
 * @returns {object} { sopInstanceUID, frame: { uid, origin }, producer, references, sources,
 *   unresolved, verifiedSources, candidateSources, disagreement, ambiguous, sourceConflicts }
 *   `sources`: the sources the evidence rests on (the verified ones when there are any, else the
 *   candidates); `disagreement`: image series only weaker evidence names while stronger evidence
 *   names others; `ambiguous`: sources in more than one frame; `sourceConflicts`: source items whose
 *   resolved instance lies in another series than the one named beside it
 */
function modelEvidenceOf(metadata, { store, StudyInstanceUID, producerContracts, depth = 0 } = {}) {
  const study = StudyInstanceUID || (metadata && metadata.StudyInstanceUID);
  const producer = producerOf(metadata, producerContracts);
  const references = referencesOf(metadata, { StudyInstanceUID: study, store, contract: producer.contract });
  const { sources: all, unresolved } = sourcesOf(references, store, { depth, producerContracts });
  const verifiedSources = all.filter(source => source.verified);
  const candidateSources = all.filter(source => !source.verified);
  const sources = verifiedSources.length ? verifiedSources : candidateSources;
  const frames = new Set(sources.map(source => source.frameOfReferenceUID).filter(Boolean));
  const uid = trimmed(metadata && metadata.FrameOfReferenceUID) || null;
  return {
    sopInstanceUID: metadata && metadata.SOPInstanceUID,
    seriesInstanceUID: metadata && metadata.SeriesInstanceUID,
    StudyInstanceUID: study,
    frame: { uid, origin: uid ? 'declared' : null },
    producer,
    references,
    sources,
    verifiedSources,
    candidateSources,
    unresolved,
    disagreement: verifiedSources.length ? candidateSources.map(source => source.seriesInstanceUID) : [],
    ambiguous: frames.size > 1,
    sourceConflicts: references.filter(reference => reference.unresolved === SOURCE_SERIES_MISMATCH),
  };
}

/**
 * Whether a model's history is known: no writer this Viewer recognises records an edit, so a model
 * is never taken as unmodified. Returns { known: false } or { known: true, modified }.
 */
function modificationOf() {
  return { known: false };
}

export {
  DERIVED_MODALITIES, EVIDENCE_PATHS, SOURCE_SERIES_MISMATCH, isVerified, modelEvidenceOf, modificationOf, producerOf, referencesOf, seriesFacts, sourcesOf, storeSeries,
  STRENGTH,
};
