// Distinct labels for same-named landmark sets and for sources

import { numberSourceTwins, seriesLabelOf, setLabelsOf, sourceLabelOf } from './statusLabels';

const STUDY = '2.25.1';
const series = { '2.25.10': { SeriesDescription: 'Plan', SeriesNumber: 300 }, '2.25.11': { SeriesDescription: 'Plan', SeriesNumber: 301 }, '2.25.20': { SeriesDescription: 'CT knee', SeriesNumber: 2 } };
const store = { getSeries: (study, uid) => (series[uid] ? { instances: [series[uid]] } : undefined) };
const entry = (key, name, document = {}) => ({ key, set: { name, frameOfReferenceUID: '2.25.987654321' }, document: { StudyInstanceUID: STUDY, ...document } });
const setNameOf = set => set.name;

it('leaves unique names alone', () => {
  const labels = setLabelsOf([entry('a', 'Hip'), entry('b', 'Knee')], { setNameOf, store });
  expect([...labels.values()]).toEqual(['Hip', 'Knee']);
});

it('tells same-named sets apart by timepoint, then document series, then order', () => {
  const byTimepoint = setLabelsOf([
    entry('a', 'Hip', { timepoint: { description: 'Baseline' } }), entry('b', 'Hip', { timepoint: { description: 'Follow-up' } }),
  ], { setNameOf, store });
  expect([...byTimepoint.values()]).toEqual(['Hip, Baseline', 'Hip, Follow-up']);

  const bySeries = setLabelsOf([entry('a', 'Hip', { SeriesInstanceUID: '2.25.10' }), entry('b', 'Hip', { SeriesInstanceUID: '2.25.11' })], { setNameOf, store });
  expect([...bySeries.values()]).toEqual(['Hip, Plan (series 300)', 'Hip, Plan (series 301)']);

  const byOrder = setLabelsOf([entry('a', null), entry('b', null)], { setNameOf, store });
  expect([...byOrder.values()]).toEqual(['Unnamed set (1 of 2)', 'Unnamed set (2 of 2)']);
});

it('names a source by its series, else its frame', () => {
  expect(seriesLabelOf(store, STUDY, '2.25.20')).toBe('CT knee (series 2)');
  expect(sourceLabelOf(entry('a', 'Hip'), { seriesInstanceUIDs: ['2.25.20'] }, store)).toBe('CT knee (series 2)');
  expect(sourceLabelOf(entry('a', 'Hip'), { seriesInstanceUIDs: [] }, store)).toBe('Frame of Reference …87654321');
});

it('numbers three offers of one source label consistently', () => {
  const offers = numberSourceTwins([{ sourceLabel: 'CT' }, { sourceLabel: 'CT' }, { sourceLabel: 'MR' }, { sourceLabel: 'CT' }]);
  expect(offers.map(offer => offer.sourceLabel)).toEqual(['CT (source 1 of 3)', 'CT (source 2 of 3)', 'MR', 'CT (source 3 of 3)']);
});
