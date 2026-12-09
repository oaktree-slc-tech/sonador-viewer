import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import {
  LocalCacheService,
  DownloadManagerService,
  uiNotificationService,
} from '@ohif/core';

import { removeSeries, removeStudy } from '../../../../api/ext';
import { purgeRemovedResourceMetadata } from '../../../../lib/studyMetadataCache';
// From the leaf queryKeys module, NOT from the hooks that define the queries: useSeriesMetadata
// imports '../App', and this hook is imported by the cornerstone extension's toolbar.
import { SERIES_METADATA_QUERY_KEY, STUDY_LIST_QUERY_KEY } from '../../../../hooks/queryKeys';
import {
  describeSeries,
  describeStudy,
  describeBulkRemovalOutcome,
  summariseBulkRemoval,
} from '../components/RemoveResourceConfirm/describeRemoval';


// How many removals run at once in a bulk action. Bounded so a fifty-study selection does not
// open fifty concurrent DELETEs against the gateway, each of which fans out to an Orthanc cascade
// delete; sequential would be needlessly slow for a selection of ten.
const MAX_CONCURRENT_REMOVALS = 3;

// How long a study removal holds its outcome, blocking, before the study list refetches. Orthanc's
// cascade delete and the Sonador change-callback pipeline that prunes the cache both keep running
// after the DELETE returns; a refetch that lands before they finish lists data that is mid-deletion.
export const REMOVAL_SETTLE_MS = 3500;


const _evictOfflineCopy = async (StudyInstanceUID) => {
  // FR-14: a study removed from the server takes its offline copy with it.
  //
  // The cache exists to mirror server-side data for offline review. Keeping a local copy of data
  // an authorised user has deliberately destroyed is both surprising and a data-retention hazard —
  // the study is gone everywhere the user can see except the one place they cannot audit.
  //
  // Best-effort: a cache that will not evict must not fail, or appear to fail, the removal that
  // already succeeded on the server. It raises a warning and the removal still reports success.
  if (!LocalCacheService?.isStudyCachedSync?.(StudyInstanceUID)) {
    return;
  }

  try {
    DownloadManagerService?.cancelStudy?.(StudyInstanceUID);
    await LocalCacheService.removeStudy(StudyInstanceUID);
  } catch (err) {
    uiNotificationService.show({
      title: 'Offline copy not removed',
      message: 'The study was removed from the imaging server, but its offline copy could not be '
        + 'evicted from this browser. Remove it from Offline Storage.',
      type: 'warning',
      autoClose: false,
      studyInstanceUID: StudyInstanceUID,
      error: err,
    });
  }
};


const _evictOfflineSeries = async (StudyInstanceUID, SeriesInstanceUID) => {
  // A series removed from the server takes its part of the offline copy with it: its instances,
  // its entry in the study's stored metadata, and any report the viewer saved into it. Left
  // behind, a cached open of the study keeps presenting the removed series, and a removed report
  // keeps its measurements.
  //
  // The study's copy keeps its coverage (`removedFromServer`): what remains still describes the
  // whole study as the server holds it. Called whether or not the study is cached yet: the cache
  // also refuses the series to any download that enumerated the study before the removal, a first
  // download included. Best-effort, like the study eviction above.
  if (!LocalCacheService?.removeSeries) {
    return;
  }

  try {
    DownloadManagerService?.cancelSeries?.(SeriesInstanceUID);
    await LocalCacheService.removeSeries(StudyInstanceUID, SeriesInstanceUID, { removedFromServer: true });
  } catch (err) {
    uiNotificationService.show({
      title: 'Offline copy not updated',
      message: 'The series was removed from the imaging server, but it could not be removed from '
        + "this browser's offline copy of the study. Remove the study from Offline Storage.",
      type: 'warning',
      autoClose: false,
      studyInstanceUID: StudyInstanceUID,
      seriesInstanceUID: SeriesInstanceUID,
      error: err,
    });
  }
};


const _notifyFailure = ({ title, message, err, StudyInstanceUID, SeriesInstanceUID }) => {
  // FR-13: a failed removal is visible and diagnosable. Sticky, because a transient toast for a
  // destructive operation that did NOT happen is worse than no toast — the user walks away
  // believing it did. `error` and the UIDs put it in the Issues list with the request URL, the
  // HTTP status and the response body attached.
  uiNotificationService.show({
    title,
    message,
    type: 'error',
    autoClose: false,
    studyInstanceUID: StudyInstanceUID,
    seriesInstanceUID: SeriesInstanceUID,
    details: { url: err?.url, status: err?.status, body: err?.body },
    error: err,
  });
};


export default function useRemoveResource() {
  // Removal orchestration shared by the three entry points: the drawer's series Actions menu, the
  // study-list row menu, and the bulk toolbar. Owns the in-flight flag the confirmation disables
  // its button from, the offline-cache eviction, the notifications, and the cache invalidation.
  //
  // AR-7: results flow back through the existing react-query cache. Nothing here reaches into
  // table state to splice a row out, and nothing forces a page reload.

  const queryClient = useQueryClient();
  const [isRemoving, setIsRemoving] = useState(false);

  const invalidateStudyList = useCallback(() => {
    return queryClient.invalidateQueries({ queryKey: [STUDY_LIST_QUERY_KEY] });
  }, [queryClient]);

  const invalidateSeriesMetadata = useCallback((server, StudyInstanceUID) => {
    // useSeriesMetadata keys on [SERIES_METADATA_QUERY_KEY, JSON.stringify(server), studyId];
    // refetching re-derives the display sets from the server, which is what drops the removed
    // series from the thumbnail rail.
    return queryClient.invalidateQueries({
      queryKey: [SERIES_METADATA_QUERY_KEY, JSON.stringify(server), StudyInstanceUID],
    });
  }, [queryClient]);


  const removeOneStudy = useCallback(async (server, descriptor) => {
    // Remove a single study. Resolves to the removal result on success (including an
    // already-removed 404 and a deferred removal), false on a definite failure, and null when the
    // server's answer could not be read (it may have accepted the removal). The bulk path counts
    // these rather than aborting on the first error.
    const { StudyInstanceUID } = descriptor || {};

    if (!StudyInstanceUID) {
      return false;
    }

    let result;
    try {
      result = await removeStudy(server, StudyInstanceUID);
    } catch (err) {
      _notifyFailure({
        title: err?.outcomeUnknown ? 'Study removal not confirmed' : 'Study not removed',
        message: err?.outcomeUnknown
          ? `The imaging server's answer to the removal of ${describeStudy(descriptor).title} could not be read. Refresh the study list to see whether it was removed.`
          : `${describeStudy(descriptor).title} could not be removed from the imaging server.`,
        err,
        StudyInstanceUID,
      });

      return err?.outcomeUnknown ? null : false;
    }

    // Success path only: a throw in here must not report "not removed" for a study the server has
    // already destroyed.
    purgeRemovedResourceMetadata({ StudyInstanceUID });

    await _evictOfflineCopy(StudyInstanceUID);

    return result || {};
  }, []);


  const removeStudyResource = useCallback(async (server, descriptor, { deferRefresh = false } = {}) => {
    // Single-study removal, from the study-list row menu. `deferRefresh` as for the bulk path below.
    setIsRemoving(true);

    try {
      const result = await removeOneStudy(server, descriptor);
      const ok = Boolean(result);

      if (ok) {
        uiNotificationService.show({
          title: 'Study removed',
          message: result.deferred
            ? `${describeStudy(descriptor).title} was removed from the study list. Deletion has been requested on the imaging server.`
            : `${describeStudy(descriptor).title} was permanently removed from the imaging server.`,
          type: 'success',
          studyInstanceUID: descriptor.StudyInstanceUID,
          log: true,
        });

        if (!deferRefresh) {
          await invalidateStudyList();
        }
      }

      return ok;
    } finally {
      setIsRemoving(false);
    }
  }, [removeOneStudy, invalidateStudyList]);


  const removeStudiesResource = useCallback(async (server, descriptors = [], { deferRefresh = false } = {}) => {
    // Bulk removal, from the study-list toolbar.
    //
    // A partial failure is NOT rolled back (FR-13): the successful deletes have already happened
    // on the server and cannot be undone, so the honest reporting is one error notification per
    // failure plus a summary that states both numbers.
    //
    // `deferRefresh` hands the study-list invalidation back to the caller instead of firing it
    // here. The bulk toolbar uses it to hold the refresh until after the confirmation has closed:
    // refetching while N cascade deletes are still settling server-side was crashing the study
    // list, and the ordering is easier to reason about when one place owns it. Returns the counts
    // so the caller can report and time the rest of the sequence.
    setIsRemoving(true);

    try {
      const queue = [...descriptors];
      let removed = 0;
      let deferred = 0;
      let unconfirmed = 0;

      const worker = async () => {
        while (queue.length) {
          const descriptor = queue.shift();
          const result = await removeOneStudy(server, descriptor);

          if (result) {
            removed += 1;
            deferred += result.deferred ? 1 : 0;
          } else if (result === null) {
            unconfirmed += 1;
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(MAX_CONCURRENT_REMOVALS, descriptors.length) }, worker)
      );

      const outcome = { removed, total: descriptors.length, unconfirmed, deferred };
      const complete = removed === descriptors.length;

      uiNotificationService.show({
        title: summariseBulkRemoval(outcome),
        message: describeBulkRemovalOutcome(outcome),
        type: complete ? 'success' : 'warning',
        autoClose: complete,
        log: true,
      });

      if (!deferRefresh) {
        await invalidateStudyList();
      }

      return outcome;
    } finally {
      setIsRemoving(false);
    }
  }, [removeOneStudy, invalidateStudyList]);


  const removeSeriesResource = useCallback(async (server, descriptor) => {
    // Single-series removal, from the drawer's series Actions menu.
    const { SeriesInstanceUID, StudyInstanceUID } = descriptor || {};

    if (!SeriesInstanceUID) {
      return false;
    }

    setIsRemoving(true);

    try {
      let result;
      try {
        result = await removeSeries(server, SeriesInstanceUID);
      } catch (err) {
        _notifyFailure({
          title: err?.outcomeUnknown ? 'Series removal not confirmed' : 'Series not removed',
          message: err?.outcomeUnknown
            ? `The imaging server's answer to the removal of ${describeSeries(descriptor)} could not be read. Refresh the study list to see whether it was removed.`
            : `${describeSeries(descriptor)} could not be removed from the imaging server.`,
          err,
          StudyInstanceUID,
          SeriesInstanceUID,
        });

        return false;
      }

      // Success path only, and BEFORE the invalidation below — the refetch that invalidation
      // triggers has to miss these caches, or it rebuilds the rail exactly as it was. The offline
      // copy too: a study with one is rebuilt from it, not from the server.
      purgeRemovedResourceMetadata({ StudyInstanceUID, SeriesInstanceUID });
      await _evictOfflineSeries(StudyInstanceUID, SeriesInstanceUID);

      uiNotificationService.show({
        title: 'Series removed',
        message: result?.deferred
          ? `${describeSeries(descriptor)} was removed from the study. Deletion has been requested on the imaging server.`
          : `${describeSeries(descriptor)} was permanently removed from the imaging server.`,
        type: 'success',
        studyInstanceUID: StudyInstanceUID,
        seriesInstanceUID: SeriesInstanceUID,
        log: true,
      });

      // Removing the last series of a study removes the study too, by Orthanc's cascade, so the
      // study list is invalidated alongside the drawer's own series query.
      await Promise.all([
        invalidateSeriesMetadata(server, StudyInstanceUID),
        invalidateStudyList(),
      ]);

      return true;
    } finally {
      // Held across the notification and the invalidation, not just the DELETE, so the confirm
      // button cannot re-enable for a frame between the request settling and the overlay closing.
      setIsRemoving(false);
    }
  }, [invalidateSeriesMetadata, invalidateStudyList]);


  return {
    isRemoving,
    removeStudyResource,
    removeStudiesResource,
    removeSeriesResource,
    /** For callers that passed `deferRefresh` and own the timing themselves. */
    refreshStudyList: invalidateStudyList,
  };
}
