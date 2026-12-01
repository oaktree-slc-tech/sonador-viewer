// Unit tests for the study/series metadata cache eviction (ohif-viewers#127).
//
// Two bugs live behind this module, and both were "the refetch ran but returned pre-change data":
//
//   - after a successful series DELETE the drawer still showed the deleted series, and clicking it
//     404'd;
//   - after saving an SR document from the viewer tab, the study list's Refresh never surfaced the
//     new series until a full page reload.
//
// Both are `retrieveStudyMetadata`'s module-level promise Map, which react-query cannot see. These
// tests pin which caches each entry point drops, and — just as important — which it leaves alone.

const mockDeleteStudyMetadataPromise = jest.fn();
const mockPurgeStudyMetadataPromises = jest.fn();
const mockManagerRemove = jest.fn();
const mockManagerPurge = jest.fn();
const mockDeleteDisplaySet = jest.fn();
const mockGetDisplaySetsBy = jest.fn(() => []);
const mockGetDisplaySetsForStudy = jest.fn(() => []);

// The real retrieveStudyMetadata module is used, so that the refresh tests below assert what a
// later retrieval returns. Only what it reaches outside itself is mocked: the server retrieval,
// the replay of a saved offline payload, and the offline cache. The `studies` functions the module
// under test calls are wrapped so that their calls can still be asserted.
const mockRetrieveMetadata = jest.fn();
const mockBuildFromCached = jest.fn();

// Methods of LocalCacheService that write. None may be called by a refresh (ohif-viewers#178 FR-11).
const CACHE_WRITE_METHODS = [
  'cacheViewerInstance', 'clearAll', 'create', 'markSaved', 'markSession', 'mergeStudyMetadataPayload',
  'putInstance', 'putStudyMetadataPayload', 'rehydrate', 'removeInstance', 'removeSavedInstances',
  'removeSeries', 'removeSessionInstances', 'removeStudy',
];
const mockLocalCache = {
  ready: jest.fn(() => Promise.resolve()),
  hasCompleteStudyMetadataPayloadSync: jest.fn(() => false),
  hasStudyMetadataPayloadSync: jest.fn(() => false),
  ...Object.fromEntries(CACHE_WRITE_METHODS.map((name) => [name, jest.fn()])),
};

jest.mock('../../../core/src/studies/services/wado/retrieveMetadata.js', () => ({
  __esModule: true,
  default: (...args) => mockRetrieveMetadata(...args),
}));
jest.mock('../../../core/src/studies/services/wado/buildStudyFromCachedMetadata.js', () => ({
  __esModule: true,
  default: (...args) => mockBuildFromCached(...args),
}));
jest.mock('../../../core/src/services/LocalCacheService/LocalCacheService', () => ({
  __esModule: true,
  get default() { return mockLocalCache; },
}));

jest.mock('@ohif/core', () => {
  const real = jest.requireActual('../../../core/src/studies/retrieveStudyMetadata.js');

  return {
    display: {
      DisplaySetApi: {
        Instance: {
          displaySetService: {
            getDisplaySetsBy: (...args) => mockGetDisplaySetsBy(...args),
            getDisplaySetsForStudy: (...args) => mockGetDisplaySetsForStudy(...args),
            deleteDisplaySet: (...args) => mockDeleteDisplaySet(...args),
          },
        },
      },
    },
    studies: {
      retrieveStudyMetadata: (...args) => real.retrieveStudyMetadata(...args),
      deleteStudyMetadataPromise: (...args) => {
        mockDeleteStudyMetadataPromise(...args);
        return real.deleteStudyMetadataPromise(...args);
      },
      purgeStudyMetadataPromises: (...args) => {
        mockPurgeStudyMetadataPromises(...args);
        return real.purgeStudyMetadataPromises(...args);
      },
    },
    utils: {
      studyMetadataManager: {
        remove: (...args) => mockManagerRemove(...args),
        purge: (...args) => mockManagerPurge(...args),
      },
    },
  };
});

import { retrieveStudyMetadata, purgeStudyMetadataPromises } from '../../../core/src/studies/retrieveStudyMetadata.js';
import {
  dropStudyMetadataMemo,
  purgeAllStudyMetadata,
  purgeRemovedResourceMetadata,
  refreshStudyMetadata,
} from './studyMetadataCache';


const STUDY_UID = '1.2.3.4';
const SERIES_UID = '1.2.3.4.5';

beforeEach(() => {
  purgeStudyMetadataPromises();
  jest.clearAllMocks();
  mockGetDisplaySetsBy.mockReturnValue([]);
  mockGetDisplaySetsForStudy.mockReturnValue([]);
  mockLocalCache.hasCompleteStudyMetadataPayloadSync.mockReturnValue(false);
  mockLocalCache.hasStudyMetadataPayloadSync.mockReturnValue(false);
});


describe('purgeRemovedResourceMetadata — series', () => {
  it('drops the memoised study promise, so the next fetch reaches the server', () => {
    purgeRemovedResourceMetadata({ StudyInstanceUID: STUDY_UID, SeriesInstanceUID: SERIES_UID });

    expect(mockDeleteStudyMetadataPromise).toHaveBeenCalledWith(STUDY_UID);
    expect(mockManagerRemove).toHaveBeenCalledWith(STUDY_UID);
  });

  it('drops only the removed series display sets, not the whole study', () => {
    mockGetDisplaySetsBy.mockReturnValue([{ displaySetInstanceUID: 'ds-1' }]);

    purgeRemovedResourceMetadata({ StudyInstanceUID: STUDY_UID, SeriesInstanceUID: SERIES_UID });

    expect(mockDeleteDisplaySet).toHaveBeenCalledWith('ds-1');
    expect(mockGetDisplaySetsForStudy).not.toHaveBeenCalled();

    // The comparator really does select by series, not by study.
    const comparator = mockGetDisplaySetsBy.mock.calls[0][0];
    expect(comparator({ SeriesInstanceUID: SERIES_UID })).toBe(true);
    expect(comparator({ SeriesInstanceUID: 'other' })).toBe(false);
  });
});


describe('purgeRemovedResourceMetadata — study', () => {
  it('drops every display set under the study', () => {
    mockGetDisplaySetsForStudy.mockReturnValue([
      { displaySetInstanceUID: 'ds-1' },
      { displaySetInstanceUID: 'ds-2' },
    ]);

    purgeRemovedResourceMetadata({ StudyInstanceUID: STUDY_UID });

    expect(mockDeleteDisplaySet).toHaveBeenCalledWith('ds-1');
    expect(mockDeleteDisplaySet).toHaveBeenCalledWith('ds-2');
    expect(mockGetDisplaySetsBy).not.toHaveBeenCalled();
    expect(mockDeleteStudyMetadataPromise).toHaveBeenCalledWith(STUDY_UID);
    expect(mockManagerRemove).toHaveBeenCalledWith(STUDY_UID);
  });

  it('never purges globally — one removal must not blow away every other study', () => {
    purgeRemovedResourceMetadata({ StudyInstanceUID: STUDY_UID });

    expect(mockPurgeStudyMetadataPromises).not.toHaveBeenCalled();
    expect(mockManagerPurge).not.toHaveBeenCalled();
  });
});


describe('purgeAllStudyMetadata — study-list refresh', () => {
  it('drops every memoised study promise and the whole metadata manager', () => {
    purgeAllStudyMetadata();

    expect(mockPurgeStudyMetadataPromises).toHaveBeenCalled();
    expect(mockManagerPurge).toHaveBeenCalled();
  });

  it('leaves display sets alone — nothing was deleted, and an open drawer still renders from them', () => {
    // The removal path drops display sets because the resource is gone. A refresh must not: it
    // would blank out the Metadata panel's lookups until the refetch landed, to fix nothing.
    purgeAllStudyMetadata();

    expect(mockDeleteDisplaySet).not.toHaveBeenCalled();
    expect(mockGetDisplaySetsBy).not.toHaveBeenCalled();
    expect(mockGetDisplaySetsForStudy).not.toHaveBeenCalled();
  });
});


// -------------------------------------------------------------------------------------------------
// Refresh after a re-index (ohif-viewers#178). These assert what a later retrieval with no options
// -- the call loadStudies makes -- resolves to, not merely that a cache was touched.

const SERVER = { wadoRoot: 'https://orthanc.test/dicom-web' };
const BEFORE = { StudyInstanceUID: STUDY_UID, source: 'server, before the repair' };
const AFTER = { StudyInstanceUID: STUDY_UID, source: 'server, after the repair' };
const SAVED = { StudyInstanceUID: STUDY_UID, source: 'saved offline payload' };

const expectNoCacheWrites = () => {
  CACHE_WRITE_METHODS.forEach((name) => expect(mockLocalCache[name]).not.toHaveBeenCalled());
};


describe('refreshStudyMetadata — study list tab', () => {
  it('replaces memoised metadata with the server\'s fresh response', async () => {
    mockRetrieveMetadata.mockResolvedValueOnce(BEFORE).mockResolvedValueOnce(AFTER);
    await expect(retrieveStudyMetadata(SERVER, STUDY_UID)).resolves.toBe(BEFORE);

    await refreshStudyMetadata({ server: SERVER, StudyInstanceUID: STUDY_UID });

    await expect(retrieveStudyMetadata(SERVER, STUDY_UID)).resolves.toBe(AFTER);
    expect(mockRetrieveMetadata).toHaveBeenCalledTimes(2);
    expect(mockManagerRemove).toHaveBeenCalledWith(STUDY_UID);
    expect(mockDeleteDisplaySet).not.toHaveBeenCalled();
  });

  it('reads an offline-saved study from the server, without replaying or writing the saved copy', async () => {
    mockLocalCache.hasCompleteStudyMetadataPayloadSync.mockReturnValue(true);
    mockBuildFromCached.mockResolvedValue(SAVED);
    mockRetrieveMetadata.mockResolvedValue(AFTER);

    await refreshStudyMetadata({ server: SERVER, StudyInstanceUID: STUDY_UID });

    await expect(retrieveStudyMetadata(SERVER, STUDY_UID)).resolves.toBe(AFTER);
    expect(mockBuildFromCached).not.toHaveBeenCalled();
    expect(mockRetrieveMetadata).toHaveBeenCalledTimes(1);
    expectNoCacheWrites();
  });

  it('removes the memo entry when the forced fetch fails, so the next load replays the saved payload', async () => {
    mockLocalCache.hasCompleteStudyMetadataPayloadSync.mockReturnValue(true);
    mockBuildFromCached.mockResolvedValue(SAVED);
    mockRetrieveMetadata.mockRejectedValue(new Error('gateway unavailable'));

    await expect(refreshStudyMetadata({ server: SERVER, StudyInstanceUID: STUDY_UID })).rejects.toThrow('gateway unavailable');
    expect(mockDeleteStudyMetadataPromise).toHaveBeenCalledWith(STUDY_UID);

    await expect(retrieveStudyMetadata(SERVER, STUDY_UID)).resolves.toBe(SAVED);
    expect(mockBuildFromCached).toHaveBeenCalledTimes(1);
    expectNoCacheWrites();
  });
});


describe('dropStudyMetadataMemo — viewer tab', () => {
  it('lets a study with a complete offline payload open from that payload again', async () => {
    mockLocalCache.hasCompleteStudyMetadataPayloadSync.mockReturnValue(true);
    mockBuildFromCached.mockResolvedValueOnce(BEFORE).mockResolvedValueOnce(SAVED);
    await retrieveStudyMetadata(SERVER, STUDY_UID);

    dropStudyMetadataMemo({ StudyInstanceUID: STUDY_UID });

    await expect(retrieveStudyMetadata(SERVER, STUDY_UID)).resolves.toBe(SAVED);
    expect(mockBuildFromCached).toHaveBeenCalledTimes(2);
    expect(mockRetrieveMetadata).not.toHaveBeenCalled();
    // An open viewer reads from these
    expect(mockManagerRemove).not.toHaveBeenCalled();
    expect(mockDeleteDisplaySet).not.toHaveBeenCalled();
  });

  it('sends the next retrieval of a study with no offline payload to the server', async () => {
    mockRetrieveMetadata.mockResolvedValueOnce(BEFORE).mockResolvedValueOnce(AFTER);
    await retrieveStudyMetadata(SERVER, STUDY_UID);

    dropStudyMetadataMemo({ StudyInstanceUID: STUDY_UID });

    await expect(retrieveStudyMetadata(SERVER, STUDY_UID)).resolves.toBe(AFTER);
    expect(mockRetrieveMetadata).toHaveBeenCalledTimes(2);
  });
});
