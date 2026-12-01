// Tests for the re-index orchestration (ohif-viewers#178): which refresh runs after which outcome,
// in what order, and how a failed refresh is reported apart from the re-index itself.
//
// What the refresh functions do to the metadata caches is covered in lib/studyMetadataCache.test.js,
// with the real retrieveStudyMetadata in play. These assert the wiring.

const mockInvalidateQueries = jest.fn(() => Promise.resolve());
const mockShow = jest.fn();
const mockReindexStudy = jest.fn();
const mockReindexSeries = jest.fn();
const mockRefresh = jest.fn();
const mockDropMemo = jest.fn();

// Call order across the module boundary, so "refreshed before invalidated" is checkable
const callLog = [];

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: (...args) => {
      callLog.push(`invalidate:${args[0].queryKey[0]}`);
      return mockInvalidateQueries(...args);
    },
  }),
}));

jest.mock('@ohif/core', () => ({
  uiNotificationService: { show: (...args) => mockShow(...args) },
}));

jest.mock('../../../../api/ext', () => ({
  reindexStudy: (...args) => mockReindexStudy(...args),
  reindexSeries: (...args) => mockReindexSeries(...args),
}));

jest.mock('../../../../lib/studyMetadataCache', () => ({
  refreshStudyMetadata: (...args) => {
    callLog.push('refresh:start');
    return Promise.resolve(mockRefresh(...args)).then((value) => {
      callLog.push('refresh:settled');
      return value;
    }, (err) => {
      callLog.push('refresh:settled');
      throw err;
    });
  },
  dropStudyMetadataMemo: (...args) => {
    callLog.push('drop-memo');
    return mockDropMemo(...args);
  },
}));

// The hook only uses useState/useCallback/useRef; invoking it directly under a stubbed React is
// enough to exercise it, as useRemoveResource.test.js does.
jest.mock('react', () => ({
  useState: (initial) => [initial, jest.fn()],
  useCallback: (fn) => fn,
  useRef: (initial) => ({ current: initial }),
}));

import useReindexResource, { REFRESH_FAILED_MESSAGE, REFRESH_FAILED_TITLE } from './useReindexResource';

const SERVER = { wadoRoot: 'https://orthanc.test/dicom-web' };
const STUDY_UID = '1.2.3.4';
const SERIES_UID = '1.2.3.4.5';
const STUDY = { StudyInstanceUID: STUDY_UID, PatientName: 'Doe^Jane', StudyDescription: 'CT CHEST' };
const SERIES = { StudyInstanceUID: STUDY_UID, SeriesInstanceUID: SERIES_UID, SeriesNumber: 2, SeriesDescription: 'AXIAL' };

const httpError = (status, body) => Object.assign(new Error(`HTTP ${status}`), {
  url: `${SERVER.wadoRoot}/studies/${STUDY_UID}/index`, status, body,
});

const PARTIAL_BODY = JSON.stringify({
  Type: 'Study', ID: 'study-id', status: 'fail', operations: [
    { Type: 'Patient', ID: 'patient-id', status: 'success' },
    { Type: 'Study', ID: 'study-id', status: 'success' },
    { Type: 'Series', ID: 'series-a', status: 'success' },
    { Type: 'Series', ID: 'series-b', status: 'fail', error: 'integrity error\nDETAIL: ...' },
  ],
});

const notifications = (type) => mockShow.mock.calls.map(([n]) => n).filter((n) => !type || n.type === type);
const invalidated = () => mockInvalidateQueries.mock.calls.map(([{ queryKey }]) => queryKey);

beforeEach(() => {
  callLog.length = 0;
  jest.clearAllMocks();
  mockRefresh.mockResolvedValue(undefined);
});


describe('study re-index', () => {
  it.each([
    ['a success', () => mockReindexStudy.mockResolvedValue({ status: 'success' }), true],
    ['a 500', () => mockReindexStudy.mockRejectedValue(httpError(500, PARTIAL_BODY)), false],
  ])('after %s, refreshes the metadata before invalidating both queries', async (_label, arrange, expected) => {
    arrange();

    const { reindexStudyResource } = useReindexResource();
    await expect(reindexStudyResource(SERVER, STUDY)).resolves.toBe(expected);

    expect(mockRefresh).toHaveBeenCalledWith({ server: SERVER, StudyInstanceUID: STUDY_UID });
    expect(callLog).toEqual(['refresh:start', 'refresh:settled', 'invalidate:studyList', 'invalidate:seriesMetadata']);
    expect(invalidated()).toEqual([['studyList'], ['seriesMetadata', JSON.stringify(SERVER), STUDY_UID]]);
  });

  it.each([403, 404])('after a %i, neither refreshes nor invalidates', async (status) => {
    mockReindexStudy.mockRejectedValue(httpError(status, '{"error": "denied"}'));

    const { reindexStudyResource } = useReindexResource();
    await expect(reindexStudyResource(SERVER, STUDY)).resolves.toBe(false);

    expect(mockRefresh).not.toHaveBeenCalled();
    expect(mockDropMemo).not.toHaveBeenCalled();
    expect(mockInvalidateQueries).not.toHaveBeenCalled();
    expect(notifications('error')).toEqual([expect.objectContaining({
      title: 'Study not re-indexed', autoClose: false, message: expect.stringContaining('could not be re-indexed'),
      details: { url: expect.stringContaining('/index'), status, body: '{"error": "denied"}' },
    })]);
  });

  it('announces success with the study named', async () => {
    mockReindexStudy.mockResolvedValue({ status: 'success' });

    const { reindexStudyResource } = useReindexResource();
    await reindexStudyResource(SERVER, STUDY);

    expect(notifications('success')).toEqual([expect.objectContaining({
      title: 'Study re-indexed', message: expect.stringContaining('Doe^Jane'),
    })]);
  });

  it('lists the result of each operation in the notice for a 500', async () => {
    mockReindexStudy.mockRejectedValue(httpError(500, PARTIAL_BODY));

    const { reindexStudyResource } = useReindexResource();
    await reindexStudyResource(SERVER, STUDY);

    const [notice] = notifications('error');
    // A partial repair: the notice does not say that nothing was indexed
    expect(notice).toMatchObject({ title: 'Study not fully re-indexed', autoClose: false, details: { status: 500, body: PARTIAL_BODY } });
    expect(notice.message).toContain('could not be fully re-indexed');
    expect(notice.title + notice.message).not.toMatch(/\bnot re-indexed\b|could not be re-indexed/);
    expect(notice.message).toContain('Patient patient-id: success; Study study-id: success; '
      + 'Series series-a: success; Series series-b: fail (integrity error)');
  });

  it('does not claim committed work for a 500 whose operations all rolled back', async () => {
    const ROLLED_BACK = JSON.stringify({ Type: 'Study', ID: 'study-id', status: 'fail', operations: [
      { Type: 'Patient', ID: 'patient-id', status: 'fail', error: 'Rolled back: the Study index in the same transaction failed' },
      { Type: 'Study', ID: 'study-id', status: 'fail', error: 'integrity error' },
    ] });
    mockReindexStudy.mockRejectedValue(httpError(500, ROLLED_BACK));

    const { reindexStudyResource } = useReindexResource();
    await reindexStudyResource(SERVER, STUDY);

    const [notice] = notifications('error');
    expect(notice).toMatchObject({ title: 'Study not fully re-indexed', autoClose: false });
    expect(notice.message).toContain('could not be fully re-indexed');
    expect(notice.message).not.toMatch(/partly|partially|some of/);
    expect(notice.message).toContain('Patient patient-id: fail (Rolled back: the Study index in the same transaction failed); Study study-id: fail (integrity error)');
    // The same refresh runs after any 500
    expect(callLog).toEqual(['refresh:start', 'refresh:settled', 'invalidate:studyList', 'invalidate:seriesMetadata']);
  });

  it('sends one request when selected twice in quick succession', async () => {
    let finish;
    mockReindexStudy.mockReturnValue(new Promise((resolve) => { finish = resolve; }));

    const { reindexStudyResource } = useReindexResource();
    const first = reindexStudyResource(SERVER, STUDY);
    const second = reindexStudyResource(SERVER, STUDY);
    finish({ status: 'success' });

    await expect(second).resolves.toBe(false);
    await expect(first).resolves.toBe(true);
    expect(mockReindexStudy).toHaveBeenCalledTimes(1);

    // Released afterwards: a later selection sends again
    await reindexStudyResource(SERVER, STUDY);
    expect(mockReindexStudy).toHaveBeenCalledTimes(2);
  });
});


describe('series re-index', () => {
  it('refreshes the study list tab the same way after a success', async () => {
    mockReindexSeries.mockResolvedValue({ status: 'success' });

    const { reindexSeriesResource } = useReindexResource();
    await expect(reindexSeriesResource(SERVER, SERIES)).resolves.toBe(true);

    expect(mockReindexSeries).toHaveBeenCalledWith(SERVER, SERIES_UID);
    expect(callLog).toEqual(['refresh:start', 'refresh:settled', 'invalidate:studyList', 'invalidate:seriesMetadata']);
    expect(notifications('success')).toEqual([expect.objectContaining({
      title: 'Series re-indexed', message: expect.stringContaining('Series 2: AXIAL'),
    })]);
  });

  it('in the viewer, drops the memo instead of refreshing, and leaves the drawer query alone', async () => {
    mockReindexSeries.mockResolvedValue({ status: 'success' });

    const { reindexSeriesResource } = useReindexResource();
    await reindexSeriesResource(SERVER, SERIES, { inViewer: true });

    expect(mockRefresh).not.toHaveBeenCalled();
    expect(mockDropMemo).toHaveBeenCalledWith({ StudyInstanceUID: STUDY_UID });
    expect(invalidated()).toEqual([['studyList']]);
  });

  it.each([403, 404, 500])('after a %i, reports the failure and refreshes nothing', async (status) => {
    mockReindexSeries.mockRejectedValue(httpError(status, 'body'));

    const { reindexSeriesResource } = useReindexResource();
    await expect(reindexSeriesResource(SERVER, SERIES)).resolves.toBe(false);

    expect(notifications('error')).toEqual([expect.objectContaining({ title: 'Series not re-indexed', autoClose: false })]);
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(mockInvalidateQueries).not.toHaveBeenCalled();
  });
});


describe('a failed refresh is reported apart from the re-index (FR-12)', () => {
  const warnings = () => notifications('warning').map(({ title, message }) => ({ title, message }));

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockRefresh.mockRejectedValue(new Error('metadata request failed'));
  });

  afterEach(() => console.warn.mockRestore());

  it('a successful re-index still resolves true, with the success notice and the warning', async () => {
    mockReindexStudy.mockResolvedValue({ status: 'success' });

    const { reindexStudyResource } = useReindexResource();
    await expect(reindexStudyResource(SERVER, STUDY)).resolves.toBe(true);

    expect(notifications('success')).toHaveLength(1);
    expect(warnings()).toEqual([{ title: REFRESH_FAILED_TITLE, message: REFRESH_FAILED_MESSAGE }]);
    expect(invalidated()).toEqual([['studyList'], ['seriesMetadata', JSON.stringify(SERVER), STUDY_UID]]);
  });

  it('a 500 still resolves false, with the failure notice and the same warning', async () => {
    mockReindexStudy.mockRejectedValue(httpError(500, PARTIAL_BODY));

    const { reindexStudyResource } = useReindexResource();
    await expect(reindexStudyResource(SERVER, STUDY)).resolves.toBe(false);

    expect(notifications('error')).toEqual([expect.objectContaining({ title: 'Study not fully re-indexed' })]);
    expect(warnings()).toEqual([{ title: REFRESH_FAILED_TITLE, message: REFRESH_FAILED_MESSAGE }]);
    expect(invalidated()).toEqual([['studyList'], ['seriesMetadata', JSON.stringify(SERVER), STUDY_UID]]);
  });

  it('uses the exact wording the spec gives, identical after a success and after a 500', () => {
    expect(REFRESH_FAILED_TITLE).toBe('Could not refresh study details');
    expect(REFRESH_FAILED_MESSAGE).toBe('The details shown in this tab may be out of date.');
  });
});
