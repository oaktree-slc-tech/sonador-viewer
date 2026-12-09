// Regression tests for the cache eviction that follows a successful removal (ohif-viewers#127).
//
// The bug these exist for: invalidating the react-query key alone left the drawer showing a series
// that had just been deleted. `retrieveStudyMetadata` memoises its promise per StudyInstanceUID in
// a module-level Map and `loadStudies` does not pass `force_fetch`, so the refetch was handed the
// PRE-DELETE promise and rebuilt the identical thumbnail rail. Clicking the ghost series then fired
// thumbnail and comment requests that 404'd.
//
// What the eviction itself does is covered in lib/studyMetadataCache.test.js. These assert the
// wiring: that removal calls it, that it runs BEFORE the invalidation that triggers the refetch,
// and that it does not run when the delete failed.

const mockPurgeRemoved = jest.fn();
const mockInvalidateQueries = jest.fn(() => Promise.resolve());
const mockShow = jest.fn();
const mockRemoveStudy = jest.fn();
const mockRemoveSeries = jest.fn();

// Call order across the module boundary, so "evicted before invalidated" is checkable.
const callLog = [];

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: (...args) => {
      callLog.push('invalidate');
      return mockInvalidateQueries(...args);
    },
  }),
}));

// The offline cache: a study is cached only when a test says so
const mockCache = {
  cached: false,
  isStudyCachedSync: () => mockCache.cached,
  removeStudy: jest.fn(),
  removeSeries: jest.fn((...args) => {
    callLog.push('evict-series');
    return Promise.resolve();
  }),
};
const mockCancelSeries = jest.fn();
jest.mock('@ohif/core', () => ({
  get LocalCacheService() { return mockCache; },
  DownloadManagerService: { cancelStudy: jest.fn(), cancelSeries: (...args) => mockCancelSeries(...args) },
  uiNotificationService: { show: (...args) => mockShow(...args) },
}));

jest.mock('../../../../lib/studyMetadataCache', () => ({
  purgeRemovedResourceMetadata: (...args) => {
    callLog.push('purge');
    return mockPurgeRemoved(...args);
  },
}));

jest.mock('../../../../hooks/useSeriesMetadata', () => ({
  SERIES_METADATA_QUERY_KEY: 'seriesMetadata',
}));

jest.mock('../../../../api/ext', () => ({
  removeStudy: (...args) => mockRemoveStudy(...args),
  removeSeries: (...args) => mockRemoveSeries(...args),
}));

jest.mock('../../../../hooks/useStudies', () => ({ STUDY_LIST_QUERY_KEY: 'studyList' }));

// The hook only uses useState/useCallback/useQueryClient, none of which need a renderer here --
// invoking it directly under a stubbed React is enough to exercise the removal logic.
jest.mock('react', () => ({
  useState: (initial) => [initial, jest.fn()],
  useCallback: (fn) => fn,
}));

import useRemoveResource from './useRemoveResource';

const SERVER = { wadoRoot: 'https://orthanc.test/dicom-web' };
const STUDY_UID = '1.2.3.4';
const SERIES_UID = '1.2.3.4.5';

beforeEach(() => {
  callLog.length = 0;
  jest.clearAllMocks();
  mockCache.cached = false;
});


describe('series removal', () => {
  it('evicts the cached metadata for the removed series', async () => {
    mockRemoveSeries.mockResolvedValue({ status: 200 });

    const { removeSeriesResource } = useRemoveResource();
    await removeSeriesResource(SERVER, {
      StudyInstanceUID: STUDY_UID,
      SeriesInstanceUID: SERIES_UID,
      SeriesNumber: 2,
      SeriesDescription: 'AXIAL',
    });

    expect(mockPurgeRemoved).toHaveBeenCalledWith({
      StudyInstanceUID: STUDY_UID,
      SeriesInstanceUID: SERIES_UID,
    });
  });

  it('evicts BEFORE invalidating — the other order rebuilds the rail from the stale promise', async () => {
    mockRemoveSeries.mockResolvedValue({ status: 200 });

    const { removeSeriesResource } = useRemoveResource();
    await removeSeriesResource(SERVER, {
      StudyInstanceUID: STUDY_UID,
      SeriesInstanceUID: SERIES_UID,
    });

    expect(callLog.indexOf('purge')).toBeGreaterThanOrEqual(0);
    expect(callLog.indexOf('invalidate')).toBeGreaterThan(callLog.indexOf('purge'));
  });

  it('invalidates the namespaced series-metadata key, so an open drawer refetches', async () => {
    mockRemoveSeries.mockResolvedValue({ status: 200 });

    const { removeSeriesResource } = useRemoveResource();
    await removeSeriesResource(SERVER, {
      StudyInstanceUID: STUDY_UID,
      SeriesInstanceUID: SERIES_UID,
    });

    const keys = mockInvalidateQueries.mock.calls.map(([arg]) => arg.queryKey);
    expect(keys).toContainEqual(['seriesMetadata', JSON.stringify(SERVER), STUDY_UID]);
    // The study list too: removing the last series of a study prunes the study.
    expect(keys).toContainEqual(['studyList']);
  });

  it('does not evict when the delete failed — the resource is still there', async () => {
    mockRemoveSeries.mockRejectedValue(Object.assign(new Error('denied'), { status: 403 }));

    const { removeSeriesResource } = useRemoveResource();
    const ok = await removeSeriesResource(SERVER, {
      StudyInstanceUID: STUDY_UID,
      SeriesInstanceUID: SERIES_UID,
    });

    expect(ok).toBe(false);
    expect(mockPurgeRemoved).not.toHaveBeenCalled();
  });
});


describe("series removal: this browser's offline copy", () => {
  const descriptor = { StudyInstanceUID: STUDY_UID, SeriesInstanceUID: SERIES_UID };

  it('removes the series from the offline copy, keeping its coverage, before invalidating', async () => {
    mockCache.cached = true;
    mockRemoveSeries.mockResolvedValue({ status: 200 });

    const { removeSeriesResource } = useRemoveResource();
    await expect(removeSeriesResource(SERVER, descriptor)).resolves.toBe(true);

    expect(mockCancelSeries).toHaveBeenCalledWith(SERIES_UID);
    expect(mockCache.removeSeries).toHaveBeenCalledWith(STUDY_UID, SERIES_UID, { removedFromServer: true });
    expect(callLog.indexOf('invalidate')).toBeGreaterThan(callLog.indexOf('evict-series'));
  });

  it('leaves the offline copy alone when the delete failed', async () => {
    mockCache.cached = true;
    mockRemoveSeries.mockRejectedValue(Object.assign(new Error('denied'), { status: 403 }));

    const { removeSeriesResource } = useRemoveResource();
    await removeSeriesResource(SERVER, descriptor);

    expect(mockCache.removeSeries).not.toHaveBeenCalled();
  });

  it('records the removal for a study without an offline copy, so a first download cannot store it', async () => {
    mockRemoveSeries.mockResolvedValue({ status: 200 });

    const { removeSeriesResource } = useRemoveResource();
    await removeSeriesResource(SERVER, descriptor);

    expect(mockCache.removeSeries).toHaveBeenCalledWith(STUDY_UID, SERIES_UID, { removedFromServer: true });
  });

  it('still reports the removal when the offline copy cannot be updated, with a warning', async () => {
    mockCache.cached = true;
    mockRemoveSeries.mockResolvedValue({ status: 200 });
    mockCache.removeSeries.mockImplementationOnce(() => Promise.reject(new Error('quota')));

    const { removeSeriesResource } = useRemoveResource();
    await expect(removeSeriesResource(SERVER, descriptor)).resolves.toBe(true);

    const titles = mockShow.mock.calls.map(([arg]) => arg.title);
    expect(titles).toContain('Offline copy not updated');
    expect(titles).toContain('Series removed');
  });
});


describe('study removal', () => {
  it('evicts the whole study, with no series scoping', async () => {
    mockRemoveStudy.mockResolvedValue({ status: 200 });

    const { removeStudyResource } = useRemoveResource();
    await removeStudyResource(SERVER, { StudyInstanceUID: STUDY_UID, PatientName: 'DOE^JANE' });

    expect(mockPurgeRemoved).toHaveBeenCalledWith({ StudyInstanceUID: STUDY_UID });
  });

  it('does not evict when the delete failed', async () => {
    mockRemoveStudy.mockRejectedValue(Object.assign(new Error('denied'), { status: 403 }));

    const { removeStudyResource } = useRemoveResource();
    const ok = await removeStudyResource(SERVER, { StudyInstanceUID: STUDY_UID });

    expect(ok).toBe(false);
    expect(mockPurgeRemoved).not.toHaveBeenCalled();
  });

  it('refreshes the study list itself by default', async () => {
    mockRemoveStudy.mockResolvedValue({ status: 200 });

    const { removeStudyResource } = useRemoveResource();
    await removeStudyResource(SERVER, { StudyInstanceUID: STUDY_UID });

    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['studyList'] });
  });

  it('issues NO invalidation when the row menu defers the refresh', async () => {
    mockRemoveStudy.mockResolvedValue({ status: 200 });

    const { removeStudyResource } = useRemoveResource();
    const ok = await removeStudyResource(SERVER, { StudyInstanceUID: STUDY_UID }, { deferRefresh: true });

    expect(ok).toBe(true);
    expect(mockPurgeRemoved).toHaveBeenCalledTimes(1);
    expect(mockInvalidateQueries).not.toHaveBeenCalled();
  });
});


describe('bulk removal', () => {
  // The study list was crashing when a refetch landed while the server was still cascading N
  // deletes. The toolbar now owns the timing, so the hook must not refresh behind its back.
  const DESCRIPTORS = [
    { StudyInstanceUID: '1.1' },
    { StudyInstanceUID: '1.2' },
    { StudyInstanceUID: '1.3' },
  ];

  it('refreshes the study list itself by default', async () => {
    mockRemoveStudy.mockResolvedValue({ status: 200 });

    const { removeStudiesResource } = useRemoveResource();
    await removeStudiesResource(SERVER, DESCRIPTORS);

    const keys = mockInvalidateQueries.mock.calls.map(([arg]) => arg.queryKey);
    expect(keys).toContainEqual(['studyList']);
  });

  it('issues NO invalidation when the caller defers the refresh', async () => {
    mockRemoveStudy.mockResolvedValue({ status: 200 });

    const { removeStudiesResource } = useRemoveResource();
    await removeStudiesResource(SERVER, DESCRIPTORS, { deferRefresh: true });

    expect(mockInvalidateQueries).not.toHaveBeenCalled();
  });

  it('still deletes and evicts every study when deferring — only the refetch is held', async () => {
    mockRemoveStudy.mockResolvedValue({ status: 200 });

    const { removeStudiesResource } = useRemoveResource();
    await removeStudiesResource(SERVER, DESCRIPTORS, { deferRefresh: true });

    expect(mockRemoveStudy).toHaveBeenCalledTimes(3);
    expect(mockPurgeRemoved).toHaveBeenCalledTimes(3);
  });

  it('returns both counts so the caller can report and time the rest', async () => {
    mockRemoveStudy
      .mockResolvedValueOnce({ status: 200 })
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { status: 403 }))
      .mockResolvedValueOnce({ status: 200 });

    const { removeStudiesResource } = useRemoveResource();
    const outcome = await removeStudiesResource(SERVER, DESCRIPTORS, { deferRefresh: true });

    expect(outcome).toEqual({ removed: 2, total: 3, unconfirmed: 0, deferred: 0 });
  });

  it('commits the successes on a partial failure rather than rolling back', async () => {
    mockRemoveStudy
      .mockResolvedValueOnce({ status: 200 })
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { status: 403 }))
      .mockResolvedValueOnce({ status: 200 });

    const { removeStudiesResource } = useRemoveResource();
    await removeStudiesResource(SERVER, DESCRIPTORS, { deferRefresh: true });

    // Two purges, not three: the study that 403'd is still on the server.
    expect(mockPurgeRemoved).toHaveBeenCalledTimes(2);
  });

  it('exposes refreshStudyList so a deferring caller can run it later', async () => {
    const { refreshStudyList } = useRemoveResource();

    await refreshStudyList();

    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['studyList'] });
  });
});


describe('deferred removal', () => {
  // A server with deferred deletion hides the resource at once and records a deletion job. The
  // notice says the deletion was requested: it claims neither that the data is gone nor that the
  // job is progressing (a reused open job may be paused or failed).
  const DEFERRED = { status: 202, deferred: true, job: { ID: 'c0ffee' } };
  const OPEN_JOB = { status: 409, deferred: true, job: { ID: 'c0ffee', Path: '/sonador/deletions/c0ffee' } };
  const REQUESTED = /^.+ was removed from the study list\. Deletion has been requested on the imaging server\.$/;
  const SERIES_REQUESTED = /^.+ was removed from the study\. Deletion has been requested on the imaging server\.$/;
  const BULK_REQUESTED = 'The selected studies were removed from the study list. Deletion has been requested on the imaging server.';
  const lastNotice = () => mockShow.mock.calls[mockShow.mock.calls.length - 1][0];

  it.each([['a new job (202)', DEFERRED], ['a reused open job (409)', OPEN_JOB]])('reports a deferred study removal as requested, for %s', async (_name, result) => {
    mockRemoveStudy.mockResolvedValue(result);

    const { removeStudyResource } = useRemoveResource();
    const ok = await removeStudyResource(SERVER, { StudyInstanceUID: STUDY_UID, PatientName: 'DOE^JANE' });

    expect(ok).toBe(true);
    expect(lastNotice()).toMatchObject({ title: 'Study removed', type: 'success' });
    expect(lastNotice().message).toMatch(REQUESTED);
    expect(lastNotice().message).not.toMatch(/permanently|deleting/);
  });

  it('still evicts the metadata and refreshes the list for a deferred study removal', async () => {
    mockRemoveStudy.mockResolvedValue(DEFERRED);

    const { removeStudyResource } = useRemoveResource();
    await removeStudyResource(SERVER, { StudyInstanceUID: STUDY_UID });

    expect(mockPurgeRemoved).toHaveBeenCalledWith({ StudyInstanceUID: STUDY_UID });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['studyList'] });
  });

  it('keeps the permanent wording for a synchronous study removal', async () => {
    mockRemoveStudy.mockResolvedValue({ status: 200, deferred: false });

    const { removeStudyResource } = useRemoveResource();
    await removeStudyResource(SERVER, { StudyInstanceUID: STUDY_UID });

    expect(lastNotice().message).toMatch(/permanently removed/);
  });

  it.each([['a new job (202)', DEFERRED], ['a reused open job (409)', OPEN_JOB]])('reports a deferred series removal as requested, and still evicts the series, for %s', async (_name, result) => {
    mockRemoveSeries.mockResolvedValue(result);

    const { removeSeriesResource } = useRemoveResource();
    const ok = await removeSeriesResource(SERVER, { StudyInstanceUID: STUDY_UID, SeriesInstanceUID: SERIES_UID });

    expect(ok).toBe(true);
    expect(mockPurgeRemoved).toHaveBeenCalledWith({ StudyInstanceUID: STUDY_UID, SeriesInstanceUID: SERIES_UID });
    expect(lastNotice()).toMatchObject({ title: 'Series removed', type: 'success' });
    expect(lastNotice().message).toMatch(SERIES_REQUESTED);
  });

  it('counts deferred removals as removed in a mixed bulk action, and says deletion was requested', async () => {
    mockRemoveStudy
      .mockResolvedValueOnce({ status: 200, deferred: false })
      .mockResolvedValueOnce(DEFERRED)
      .mockResolvedValueOnce(OPEN_JOB);

    const { removeStudiesResource } = useRemoveResource();
    const outcome = await removeStudiesResource(SERVER, [{ StudyInstanceUID: '1.1' }, { StudyInstanceUID: '1.2' },
      { StudyInstanceUID: '1.3' }], { deferRefresh: true });

    expect(outcome).toEqual({ removed: 3, total: 3, unconfirmed: 0, deferred: 2 });
    expect(lastNotice().message).toBe(BULK_REQUESTED);
  });

  it('says the outcome is unknown, not that the removal failed, when the answer could not be read', async () => {
    const unread = Object.assign(new Error('unreadable'), { outcomeUnknown: true });
    mockRemoveStudy.mockRejectedValue(unread);
    mockRemoveSeries.mockRejectedValue(unread);

    const { removeStudyResource, removeSeriesResource } = useRemoveResource();
    expect(await removeStudyResource(SERVER, { StudyInstanceUID: STUDY_UID })).toBe(false);
    expect(lastNotice()).toMatchObject({ title: 'Study removal not confirmed', type: 'error' });
    expect(lastNotice().message).toMatch(/answer to the removal of .+ could not be read\. Refresh the study list/);

    expect(await removeSeriesResource(SERVER, { StudyInstanceUID: STUDY_UID, SeriesInstanceUID: SERIES_UID })).toBe(false);
    expect(lastNotice()).toMatchObject({ title: 'Series removal not confirmed', type: 'error' });
    expect(lastNotice().message).toMatch(/could not be read\. Refresh the study list/);
  });

  it('keeps the partial-failure message and counts when a bulk action also had deferred removals', async () => {
    mockRemoveStudy
      .mockResolvedValueOnce(DEFERRED)
      .mockResolvedValueOnce(OPEN_JOB)
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { status: 403 }));

    const { removeStudiesResource } = useRemoveResource();
    const outcome = await removeStudiesResource(SERVER, [{ StudyInstanceUID: '1.1' }, { StudyInstanceUID: '1.2' },
      { StudyInstanceUID: '1.3' }], { deferRefresh: true });

    expect(outcome).toEqual({ removed: 2, total: 3, unconfirmed: 0, deferred: 2 });
    expect(lastNotice()).toMatchObject({ title: '2 of 3 studies removed', type: 'warning' });
    expect(lastNotice().message).toBe('Some studies could not be removed. See the individual errors for details.');
  });

  const UNREAD = () => Object.assign(new Error('unreadable'), { outcomeUnknown: true });

  it('reports confirmed removals, not failures, when every answer in a bulk action was unreadable', async () => {
    mockRemoveStudy.mockRejectedValueOnce(UNREAD()).mockRejectedValueOnce(UNREAD());

    const { removeStudiesResource } = useRemoveResource();
    const outcome = await removeStudiesResource(SERVER, [{ StudyInstanceUID: '1.1' }, { StudyInstanceUID: '1.2' }], { deferRefresh: true });

    expect(outcome).toEqual({ removed: 0, total: 2, unconfirmed: 2, deferred: 0 });
    expect(lastNotice()).toMatchObject({ title: '0 of 2 removals confirmed', type: 'warning', autoClose: false });
    expect(lastNotice().message).toBe('Some removal results could not be confirmed. Refresh the study list to see which studies were removed.');
    expect(lastNotice().message).not.toMatch(/could not be removed/);
  });

  it('reports confirmed removals in a bulk action with accepted and unreadable answers', async () => {
    mockRemoveStudy.mockResolvedValueOnce(DEFERRED).mockRejectedValueOnce(UNREAD());

    const { removeStudiesResource } = useRemoveResource();
    const outcome = await removeStudiesResource(SERVER, [{ StudyInstanceUID: '1.1' }, { StudyInstanceUID: '1.2' }], { deferRefresh: true });

    expect(outcome).toEqual({ removed: 1, total: 2, unconfirmed: 1, deferred: 1 });
    expect(lastNotice()).toMatchObject({ title: '1 of 2 removals confirmed', type: 'warning' });
    expect(lastNotice().message).toMatch(/^Some removal results could not be confirmed\./);
  });

  it('names both a refusal and an unconfirmed result in one bulk action', async () => {
    mockRemoveStudy
      .mockResolvedValueOnce({ status: 200, deferred: false })
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { status: 403 }))
      .mockRejectedValueOnce(UNREAD());

    const { removeStudiesResource } = useRemoveResource();
    const outcome = await removeStudiesResource(SERVER, [{ StudyInstanceUID: '1.1' }, { StudyInstanceUID: '1.2' },
      { StudyInstanceUID: '1.3' }], { deferRefresh: true });

    expect(outcome).toEqual({ removed: 1, total: 3, unconfirmed: 1, deferred: 0 });
    expect(lastNotice().title).toBe('1 of 3 removals confirmed');
    expect(lastNotice().message).toMatch(/could not be removed, and some removal results could not be confirmed/);
  });
});
