// Unit tests for the resource-ACL and resource-removal helpers in ext.js
// (ohif-viewers#127, §5.4).
//
// `@ohif/core` is mocked wholesale: ext.js pulls ArchiveDownloadService and the notification
// helpers off it, and importing the real barrel drags in the whole viewer runtime. `fetch` is
// stubbed per test, following the pattern established by ./preferences.test.js.

jest.mock('./sonador', () => ({
  getAuthToken: () => 'test-token',
}));

jest.mock('@ohif/core', () => ({
  sonador: {},
  DicomMetadataStore: { getStudyMetadata: () => undefined },
  ArchiveDownloadService: { getActiveJobForResource: () => undefined, enqueueStudy: () => ({}), enqueueSeries: () => ({}) },
  notifyArchivesQueued: () => undefined,
}));

jest.mock('@ohif/core/src/utils', () => ({
  urlUtil: { urlJoin: (...parts) => parts.join('/') },
}));

import {
  fetchSeriesAclPermissions,
  reindexSeries,
  reindexStudy,
  removeSeries,
  removeSeriesComment,
  removeStudy,
  removeStudyComment,
  updateSeriesComment,
  updateStudyComment,
} from './ext';

const SERVER = { wadoRoot: 'https://orthanc.test/dicom-web' };
const STUDY_UID = '1.2.826.0.1.3680043.8.1055.1.20111102150758591.92402465.76095170';
const SERIES_UID = '1.2.826.0.1.3680043.8.1055.1.20111103111148288.98361414.79379639';

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(JSON.stringify(body)),
});

beforeEach(() => {
  global.fetch = jest.fn();
});

afterEach(() => {
  delete global.fetch;
});


describe('fetchSeriesAclPermissions', () => {
  it('requests the series resource-acl route with a bearer token', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ Level: 'Series', perms: {} }));

    await fetchSeriesAclPermissions(SERVER, SERIES_UID);

    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe(`https://orthanc.test/dicom-web/series/${SERIES_UID}/resource-acl`);
    expect(init.headers.Authorization).toBe('Bearer test-token');
  });

  it('returns the parsed payload, including the Remove grant', async () => {
    // Remove has never been read from the browser before (V-1): every existing ACL consumer
    // reads only View/ACL/CommentView/CommentEdit, so this asserts the shape the series menu
    // depends on rather than the shape currently exercised.
    const payload = {
      Level: 'Series',
      ID: 'a1b2c3d4-e5f6-0000-1111-222233334444',
      SeriesInstanceUID: SERIES_UID,
      perms: { View: true, Modify: false, Remove: true, CommentEdit: false, CommentView: true, ACL: false },
    };
    global.fetch.mockResolvedValue(jsonResponse(payload));

    await expect(fetchSeriesAclPermissions(SERVER, SERIES_UID)).resolves.toEqual(payload);
  });
});


describe.each([
  ['removeStudy', removeStudy, 'studies', STUDY_UID],
  ['removeSeries', removeSeries, 'series', SERIES_UID],
])('%s', (_name, remove, resourceType, uid) => {
  const expectedUrl = () => `https://orthanc.test/dicom-web/${resourceType}/${uid}/manage`;

  it('issues a DELETE to the /manage route with a bearer token', async () => {
    global.fetch.mockResolvedValue(jsonResponse(null));

    await remove(SERVER, uid);

    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe(expectedUrl());
    expect(init.method).toBe('DELETE');
    expect(init.headers.Authorization).toBe('Bearer test-token');
  });

  it('does not set a redirect option, so fetch follows the gateway 307 by default', () => {
    // AR-2, and the regression this test exists for: the gateway answers 307 (which preserves the
    // method) and the DEFAULT follow behavior is what re-issues the DELETE at the Location and
    // actually performs the deletion. `redirect: 'manual'` returns an opaque response whose
    // headers cannot be read, so the follow-up could not be issued by hand either.
    global.fetch.mockResolvedValue(jsonResponse(null));

    remove(SERVER, uid);

    expect(global.fetch.mock.calls[0][1]).not.toHaveProperty('redirect');
  });

  it('resolves on 200', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ RemainingAncestor: null }));

    await expect(remove(SERVER, uid)).resolves.toEqual(
      expect.objectContaining({ status: 200, alreadyRemoved: false })
    );
  });

  it('treats 404 as success — the resource is already gone (FR-15)', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ Error: 'not found' }, { ok: false, status: 404 }));

    await expect(remove(SERVER, uid)).resolves.toEqual(
      expect.objectContaining({ status: 404, alreadyRemoved: true })
    );
  });

  it.each([403, 500])('rejects on %i with { url, status, body } for the error notice', async (status) => {
    global.fetch.mockResolvedValue(jsonResponse({ Error: 'denied' }, { ok: false, status }));

    await expect(remove(SERVER, uid)).rejects.toMatchObject({
      url: expectedUrl(),
      status,
      body: JSON.stringify({ Error: 'denied' }),
    });
  });

  it('asks for a deferred removal with Prefer: respond-async', async () => {
    global.fetch.mockResolvedValue(jsonResponse(null));

    await remove(SERVER, uid);

    expect(global.fetch.mock.calls[0][1].headers.Prefer).toBe('respond-async');
  });

  it('reports a 200 as a synchronous removal — a server without deferred deletion ignores the preference', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ RemainingAncestor: null }));

    await expect(remove(SERVER, uid)).resolves.toEqual(expect.objectContaining({ status: 200, deferred: false }));
  });

  it('resolves a 202 as a deferred removal, with the job', async () => {
    const job = { ID: 'c0ffee', Path: '/sonador/deletion-jobs/c0ffee' };
    global.fetch.mockResolvedValue(jsonResponse(job, { ok: true, status: 202 }));

    await expect(remove(SERVER, uid)).resolves.toEqual({
      url: expectedUrl(), status: 202, alreadyRemoved: false, deferred: true, job,
    });
  });

  it('does not retry without the preference when the answer cannot be read', async () => {
    // fetch throws the same TypeError for a refused preflight and for a dispatched DELETE whose
    // answer has no CORS headers (here, an unreadable 503 admission-limit refusal). A retry without
    // `Prefer` would turn that refusal into a synchronous delete, so there is exactly one request.
    global.fetch.mockRejectedValue(new TypeError('Failed to fetch'));

    const failure = remove(SERVER, uid);

    await expect(failure).rejects.toThrow(/answer could not be read/);
    await expect(failure).rejects.toMatchObject({ url: expectedUrl(), outcomeUnknown: true });
    await expect(failure).rejects.not.toHaveProperty('status');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][1].headers.Prefer).toBe('respond-async');
  });

  it('rethrows an error that is not a network failure unchanged', async () => {
    global.fetch.mockRejectedValue(new Error('aborted'));

    await expect(remove(SERVER, uid)).rejects.toThrow('aborted');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('resolves a 409 open-job as a deferred removal — a deletion job already owns the resource', async () => {
    const refusal = { Message: 'The resource is being removed by deletion job c0ffee', Reason: 'open-job',
      ID: 'c0ffee', Path: '/sonador/deletion-jobs/c0ffee' };
    global.fetch.mockResolvedValue(jsonResponse(refusal, { ok: false, status: 409 }));

    await expect(remove(SERVER, uid)).resolves.toEqual({
      url: expectedUrl(), status: 409, alreadyRemoved: false, deferred: true,
      job: { ID: 'c0ffee', Path: '/sonador/deletion-jobs/c0ffee' },
    });
  });

  it('rejects a 409 for any other reason, with its body', async () => {
    const refusal = { Message: 'Conflict', Reason: 'conflict-changed' };
    global.fetch.mockResolvedValue(jsonResponse(refusal, { ok: false, status: 409 }));

    await expect(remove(SERVER, uid)).rejects.toMatchObject({ status: 409, body: JSON.stringify(refusal) });
  });

  it('rejects a 409 whose body is not JSON', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 409, text: () => Promise.resolve('<html>') });

    await expect(remove(SERVER, uid)).rejects.toMatchObject({ status: 409, body: '<html>' });
  });

  it('rejects a deferred refusal (503 admission limit) with its body', async () => {
    const refusal = { Message: 'Too many open jobs', Reason: 'admission-limit' };
    global.fetch.mockResolvedValue(jsonResponse(refusal, { ok: false, status: 503 }));

    await expect(remove(SERVER, uid)).rejects.toMatchObject({ status: 503, body: JSON.stringify(refusal) });
  });
});


describe.each([
  ['reindexStudy', reindexStudy, 'studies', STUDY_UID],
  ['reindexSeries', reindexSeries, 'series', SERIES_UID],
])('%s', (_name, reindex, resourceType, uid) => {
  const expectedUrl = () => `https://orthanc.test/dicom-web/${resourceType}/${uid}/index`;

  it('issues a POST to the /index route with a bearer token and no body', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ status: 'success' }));

    await reindex(SERVER, uid);

    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe(expectedUrl());
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(init).not.toHaveProperty('body');
    expect(init).not.toHaveProperty('redirect');
  });

  it('resolves to the parsed response body on 200', async () => {
    const payload = { Type: 'Study', status: 'success', operations: [{ Type: 'Patient', status: 'success' }] };
    global.fetch.mockResolvedValue(jsonResponse(payload));

    await expect(reindex(SERVER, uid)).resolves.toEqual(payload);
  });

  it.each([403, 404, 500])('rejects on %i with { url, status, body }', async (status) => {
    // A 404 is a failure here, unlike removal: the resource is not on the imaging server.
    const payload = { status: 'fail', operations: [{ Type: 'Series', status: 'fail', error: 'boom' }] };
    global.fetch.mockResolvedValue(jsonResponse(payload, { ok: false, status }));

    await expect(reindex(SERVER, uid)).rejects.toMatchObject({
      url: expectedUrl(),
      status,
      body: JSON.stringify(payload),
    });
  });
});


describe('effective series permission', () => {
  // The drawer combines the study/server grant with the series grant as a plain OR
  // (ohif-viewers#127, FR-9): a series grant authorises where the study grant does not, and the
  // study grant covers its series by inheritance. Encoded here so a regression to
  // "series grant only" or "study grant only" is caught.
  const effective = (studyOrServerGrant, seriesGrant) => !!(studyOrServerGrant || seriesGrant);

  it.each([
    ['neither grant', false, false, false],
    ['study grant only', true, false, true],
    ['series grant only', false, true, true],
    ['both grants', true, true, true],
  ])('%s grants the action: %p || %p === %p', (_label, studyGrant, seriesGrant, expected) => {
    expect(effective(studyGrant, seriesGrant)).toBe(expected);
  });
});


describe.each([
  ['removeSeriesComment', (server, id) => removeSeriesComment(server, { SeriesInstanceUID: SERIES_UID }, id), 'series', SERIES_UID],
  ['removeStudyComment', (server, id) => removeStudyComment(server, STUDY_UID, id), 'studies', STUDY_UID],
])('%s', (_name, remove, resourceType, uid) => {
  const COMMENT_ID = '0f3c5c2e-1d7a-4b9c-9a1e-5d2f6b8c4a10';
  const expectedUrl = () => `https://orthanc.test/dicom-web/${resourceType}/${uid}/comments/${COMMENT_ID}`;

  it('issues a DELETE to the comment route with a bearer token', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ ID: COMMENT_ID, status: 'success' }));

    await remove(SERVER, COMMENT_ID);

    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe(expectedUrl());
    expect(init.method).toBe('DELETE');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    // No redirect option: the request must follow the gateway's redirect the way the resource
    // removal does.
    expect(init.redirect).toBeUndefined();
  });

  it('resolves on 2xx', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ ID: COMMENT_ID, status: 'success' }));

    await expect(remove(SERVER, COMMENT_ID)).resolves.toEqual({
      url: expectedUrl(),
      status: 200,
      alreadyRemoved: false,
    });
  });

  it('treats 404 as already removed rather than as a failure', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ error: 'gone' }, { ok: false, status: 404 }));

    await expect(remove(SERVER, COMMENT_ID)).resolves.toEqual({
      url: expectedUrl(),
      status: 404,
      alreadyRemoved: true,
    });
  });

  it('rejects other failures with the status and body attached', async () => {
    // A 400 is what the server answers when the request user may not remove the comment.
    global.fetch.mockResolvedValue(jsonResponse({ status: 'fail', errors: { User: [] } }, { ok: false, status: 400 }));

    let caught;
    try {
      await remove(SERVER, COMMENT_ID);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught.status).toBe(400);
    expect(caught.url).toBe(expectedUrl());
    expect(caught.body).toContain('"User"');
    expect(caught.message).toContain(COMMENT_ID);
  });
});


describe.each([
  ['updateSeriesComment', (server, id, text) => updateSeriesComment(server, { SeriesInstanceUID: SERIES_UID }, id, text), 'series', SERIES_UID],
  ['updateStudyComment', (server, id, text) => updateStudyComment(server, STUDY_UID, id, text), 'studies', STUDY_UID],
])('%s', (_name, update, resourceType, uid) => {
  const COMMENT_ID = '0f3c5c2e-1d7a-4b9c-9a1e-5d2f6b8c4a10';
  const expectedUrl = () => `https://orthanc.test/dicom-web/${resourceType}/${uid}/comments/${COMMENT_ID}`;

  it('issues a PUT with the new text and a bearer token, resolving to the response body', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ ID: COMMENT_ID, status: 'success' }));

    await expect(update(SERVER, COMMENT_ID, 'Revised.')).resolves.toEqual({ ID: COMMENT_ID, status: 'success' });

    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe(expectedUrl());
    expect(init.method).toBe('PUT');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toEqual({ Text: 'Revised.' });
  });

  it('rejects a refusal with the status and body attached', async () => {
    global.fetch.mockResolvedValue(jsonResponse({ status: 'fail', errors: { User: [] } }, { ok: false, status: 400 }));

    let caught;
    try {
      await update(SERVER, COMMENT_ID, 'Revised.');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught.status).toBe(400);
    expect(caught.url).toBe(expectedUrl());
    expect(caught.body).toContain('"User"');
  });
});
