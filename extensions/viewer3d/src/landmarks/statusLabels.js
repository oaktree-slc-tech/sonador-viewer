// Readable names for the side panel that stay distinct: landmark sets of the same name are told apart
// by their timepoint, then their document's series, then their order; a source by the series it names,
// else its Frame of Reference. Identity stays with the set keys and source keys; these are labels only.

const asArray = value => (Array.isArray(value) ? value : value ? [value] : []);

/** "Description (series N)" for a series in the metadata store, or null */
function seriesLabelOf(store, StudyInstanceUID, SeriesInstanceUID) {
  const series = store && typeof store.getSeries === 'function' && SeriesInstanceUID
    ? store.getSeries(StudyInstanceUID, SeriesInstanceUID) : undefined;
  const instance = asArray(series && series.instances).find(Boolean) || {};
  const description = instance.SeriesDescription || (series && series.SeriesDescription);
  const number = instance.SeriesNumber !== undefined ? instance.SeriesNumber : series && series.SeriesNumber;
  if (description && number !== undefined && number !== null && number !== '') {
    return `${description} (series ${number})`;
  }
  if (description) {
    return description;
  }
  return number !== undefined && number !== null && number !== '' ? `series ${number}` : null;
}

const timepointLabelOf = (timepoint) => {
  if (!timepoint) {
    return null;
  }
  return timepoint.description || timepoint.id || timepoint.date || null;
};

/**
 * Labels for landmark set entries, unique among them.
 *
 * @param {object[]} entries - landmark set store entries
 * @param {object} options - { setNameOf(set), store }
 * @returns {Map<string, string>} by entry key
 */
function setLabelsOf(entries, { setNameOf, store }) {
  const named = entries.map(entry => ({ entry, name: setNameOf(entry.set) || 'Unnamed set' }));
  const labels = new Map(named.map(({ entry, name }) => [entry.key, name]));
  const qualifiers = [
    ({ entry }) => timepointLabelOf(entry.document && entry.document.timepoint),
    ({ entry }) => entry.document && seriesLabelOf(store, entry.document.StudyInstanceUID, entry.document.SeriesInstanceUID),
  ];
  const duplicates = () => {
    const byLabel = new Map();
    named.forEach(item => byLabel.set(labels.get(item.entry.key), [...(byLabel.get(labels.get(item.entry.key)) || []), item]));
    return [...byLabel.values()].filter(group => group.length > 1);
  };
  qualifiers.forEach((qualify) => {
    duplicates().forEach((group) => {
      const values = group.map(qualify);
      if (values.every(Boolean) && new Set(values).size > 1) {
        group.forEach((item, i) => labels.set(item.entry.key, `${labels.get(item.entry.key)}, ${values[i]}`));
      }
    });
  });
  duplicates().forEach(group => group.forEach((item, i) => labels.set(item.entry.key, `${labels.get(item.entry.key)} (${i + 1} of ${group.length})`)));
  return labels;
}

/** A source of landmark sets: the series it names, else its Frame of Reference */
function sourceLabelOf(entry, setSource, store) {
  const study = entry.document && entry.document.StudyInstanceUID;
  const series = ((setSource && setSource.seriesInstanceUIDs) || [])
    .map(uid => seriesLabelOf(store, study, uid) || `series …${String(uid).slice(-8)}`);
  if (series.length) {
    return series.join(', ');
  }
  const frame = entry.set && entry.set.frameOfReferenceUID;
  return frame ? `Frame of Reference …${String(frame).slice(-8)}` : 'unknown source';
}

/** Number the items that share a source label: "label (source i of n)", counted over the original labels */
function numberSourceTwins(items) {
  const byLabel = new Map();
  items.forEach(item => byLabel.set(item.sourceLabel, [...(byLabel.get(item.sourceLabel) || []), item]));
  byLabel.forEach((twins, label) => {
    if (twins.length > 1) {
      twins.forEach((item, i) => { item.sourceLabel = `${label} (source ${i + 1} of ${twins.length})`; });
    }
  });
  return items;
}

export { numberSourceTwins, seriesLabelOf, setLabelsOf, sourceLabelOf };
