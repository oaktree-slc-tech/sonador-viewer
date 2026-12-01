import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { uiNotificationService } from '@ohif/core';

import { reindexSeries, reindexStudy } from '../../../../api/ext';
// From the leaf queryKeys module, as useRemoveResource does: this hook is also imported by the
// viewer's series menu.
import { SERIES_METADATA_QUERY_KEY, STUDY_LIST_QUERY_KEY } from '../../../../hooks/queryKeys';
import { dropStudyMetadataMemo, refreshStudyMetadata } from '../../../../lib/studyMetadataCache';
import { describeSeries, describeStudy } from '../components/RemoveResourceConfirm/describeRemoval';


export const REFRESH_FAILED_TITLE = 'Could not refresh study details';
export const REFRESH_FAILED_MESSAGE = 'The details shown in this tab may be out of date.';


// Longest error text quoted per operation in a notification. The full body goes in its details.
const MAX_OPERATION_ERROR = 160;


export const describeOperations = (body) => {
  // One entry per operation the endpoint reports, in order: "Series 1.2.3: fail (error)". Empty
  // when the body is not the endpoint's JSON (a 403 from the authorization plugin, for instance).
  let parsed;
  try {
    parsed = typeof body === 'string' ? JSON.parse(body) : body;
  } catch (err) {
    return [];
  }

  return (parsed?.operations || []).map((op) => {
    const line = `${op.Type || 'Resource'} ${op.ID || ''}: ${op.status || 'unknown'}`.replace(/\s+:/, ':');
    if (!op.error) {
      return line;
    }

    const error = String(op.error).split('\n')[0];
    return `${line} (${error.length > MAX_OPERATION_ERROR ? `${error.slice(0, MAX_OPERATION_ERROR)}…` : error})`;
  });
};


const _notifyFailure = ({ title, message, err, StudyInstanceUID, SeriesInstanceUID }) => {
  // Sticky, with the request URL, status and body attached, as removal failures are. When the
  // endpoint listed its operations, the message lists them; the toast renders plain inline text,
  // so they are joined on one line.
  const operations = describeOperations(err?.body);

  uiNotificationService.show({
    title,
    message: operations.length ? `${message} ${operations.join('; ')}` : message,
    type: 'error',
    autoClose: false,
    studyInstanceUID: StudyInstanceUID,
    seriesInstanceUID: SeriesInstanceUID,
    details: { url: err?.url, status: err?.status, body: err?.body },
    error: err,
  });
};


export default function useReindexResource() {
  // Re-index orchestration shared by the three entry points: the study-list row menu, the drawer's
  // series menu, and the viewer's thumbnail menu (ohif-viewers#178). Owns the in-flight state, the
  // notifications, and the refresh of what this tab shows. No confirmation: nothing is destroyed.
  //
  // The value each call resolves, and its success or failure notification, depend only on the
  // re-index request. The refresh that follows reports its own failure separately.

  const queryClient = useQueryClient();
  const [isReindexing, setIsReindexing] = useState(false);

  // UIDs with a request in flight. A ref, not state: a second selection in the same render must
  // see the first one's entry.
  const inFlight = useRef(new Set());

  const refresh = useCallback(async (server, StudyInstanceUID, { inViewer = false } = {}) => {
    if (inViewer) {
      // The viewer's study tree is not rebuilt: a re-index changes no DICOM resource, and
      // rebuilding would reset what the user is looking at. Only the memo goes, so the next
      // retrieval in this tab follows the normal path.
      dropStudyMetadataMemo({ StudyInstanceUID });
    } else {
      try {
        await refreshStudyMetadata({ server, StudyInstanceUID });
      } catch (err) {
        console.warn(`Unable to refresh study metadata after re-index: StudyInstanceUID=${StudyInstanceUID}`, err);
        uiNotificationService.show({
          title: REFRESH_FAILED_TITLE,
          message: REFRESH_FAILED_MESSAGE,
          type: 'warning',
          studyInstanceUID: StudyInstanceUID,
          error: err,
        });
      }
    }

    const invalidations = [queryClient.invalidateQueries({ queryKey: [STUDY_LIST_QUERY_KEY] })];
    if (!inViewer) {
      invalidations.push(queryClient.invalidateQueries({
        queryKey: [SERIES_METADATA_QUERY_KEY, JSON.stringify(server), StudyInstanceUID],
      }));
    }

    await Promise.all(invalidations);
  }, [queryClient]);

  const run = useCallback(async (uid, task) => {
    if (!uid || inFlight.current.has(uid)) {
      return false;
    }

    inFlight.current.add(uid);
    setIsReindexing(true);

    try {
      return await task();
    } finally {
      inFlight.current.delete(uid);
      setIsReindexing(inFlight.current.size > 0);
    }
  }, []);


  const reindexStudyResource = useCallback((server, descriptor) => {
    const { StudyInstanceUID } = descriptor || {};

    return run(StudyInstanceUID, async () => {
      let ok = true;
      let refreshAfter = true;

      try {
        await reindexStudy(server, StudyInstanceUID);

        uiNotificationService.show({
          title: 'Study re-indexed',
          message: `${describeStudy(descriptor).title} was re-indexed on the imaging server.`,
          type: 'success',
          studyInstanceUID: StudyInstanceUID,
          log: true,
        });
      } catch (err) {
        ok = false;
        // A 500 may have committed part of the repair, so this tab is refreshed after it too.
        // A 403 or 404 changed nothing.
        refreshAfter = err?.status === 500;

        // A 500 may follow a partial repair or a full rollback, so neither its headline nor its
        // message says which; the operation list gives the outcome of each step.
        _notifyFailure({
          title: refreshAfter ? 'Study not fully re-indexed' : 'Study not re-indexed',
          message: refreshAfter
            ? `${describeStudy(descriptor).title} could not be fully re-indexed on the imaging server.`
            : `${describeStudy(descriptor).title} could not be re-indexed on the imaging server.`,
          err,
          StudyInstanceUID,
        });
      }

      if (refreshAfter) {
        await refresh(server, StudyInstanceUID);
      }

      return ok;
    });
  }, [run, refresh]);


  const reindexSeriesResource = useCallback((server, descriptor, { inViewer = false } = {}) => {
    const { StudyInstanceUID, SeriesInstanceUID } = descriptor || {};

    return run(SeriesInstanceUID, async () => {
      try {
        await reindexSeries(server, SeriesInstanceUID);
      } catch (err) {
        _notifyFailure({
          title: 'Series not re-indexed',
          message: `${describeSeries(descriptor)} could not be re-indexed on the imaging server.`,
          err,
          StudyInstanceUID,
          SeriesInstanceUID,
        });

        return false;
      }

      uiNotificationService.show({
        title: 'Series re-indexed',
        message: `${describeSeries(descriptor)} was re-indexed on the imaging server.`,
        type: 'success',
        studyInstanceUID: StudyInstanceUID,
        seriesInstanceUID: SeriesInstanceUID,
        log: true,
      });

      if (StudyInstanceUID) {
        await refresh(server, StudyInstanceUID, { inViewer });
      }

      return true;
    });
  }, [run, refresh]);


  return { isReindexing, reindexStudyResource, reindexSeriesResource };
}
