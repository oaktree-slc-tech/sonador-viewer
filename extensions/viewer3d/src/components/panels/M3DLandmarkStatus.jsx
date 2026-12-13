import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import PropTypes from 'prop-types';

import { Icons } from '@ohif/ui-next';

import { getLandmarkStatus, subscribeLandmarkStatus } from '../../landmarks/m3dLandmarkStatus.js';

// The landmark sets on the models of an M3D series, as the active viewport's view sees them, for the
// panel header's info hover: grouped by the imaging the sets were placed on, those not shown now dimmed.

// The colour a set's markers are drawn in when it sets none
const LANDMARK_DEFAULT_COLOR = '#FFFF00';

/** The landmark status of a display set, kept current */
function useLandmarkStatus(displaySetInstanceUID) {
  const [state, setState] = useState(() => getLandmarkStatus(displaySetInstanceUID));
  useEffect(() => {
    setState(getLandmarkStatus(displaySetInstanceUID));
    const subscription = subscribeLandmarkStatus((changed) => {
      if (changed === displaySetInstanceUID) {
        setState(getLandmarkStatus(displaySetInstanceUID));
      }
    });
    return () => subscription.unsubscribe();
  }, [displaySetInstanceUID]);
  return state;
}

const iconProps = {
  'aria-hidden': 'true', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'flex-none',
};

/** The set icon of the Annotations panel (three points, not joined), in the set's colour */
const LandmarkSetIcon = ({ color }) => (
  <svg {...iconProps} stroke={color || LANDMARK_DEFAULT_COLOR}>
    <circle cx="6.5" cy="7" r="2.6" />
    <circle cx="17" cy="9.5" r="2.6" />
    <circle cx="10" cy="17.5" r="2.6" />
  </svg>
);
LandmarkSetIcon.propTypes = { color: PropTypes.string };

const ScanIcon = () => (
  <svg {...iconProps} stroke="currentColor">
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <path d="M4 9h16M4 15h16" />
  </svg>
);

const dimmedUnless = shown => (shown ? 'text-foreground' : 'text-muted-foreground opacity-60');

function SourceGroup({ source, t }) {
  return (
    <div className="mt-2" data-cy="m3d-landmark-source">
      <div className="text-foreground flex items-center gap-1.5 text-sm font-semibold">
        <ScanIcon />
        <span className="min-w-0 truncate">{source.label}</span>
      </div>
      <ul className="m-0 list-none py-0.5 pl-2">
        {source.sets.map(set => (
          <li
            key={set.key}
            className={`flex items-center gap-2 py-0.5 text-sm ${dimmedUnless(set.shown)}`}
            data-cy="m3d-landmark-set"
            data-shown={set.shown ? 'true' : 'false'}
          >
            <LandmarkSetIcon color={set.color} />
            <span className="min-w-0 flex-1 truncate">{set.label}</span>
            {set.count !== null && set.count !== undefined && <span className="text-muted-foreground text-xs tabular-nums">{set.count}</span>}
            {!set.shown && <Icons.EyeHidden className="h-4 w-4 flex-none" role="img" aria-label={t('Not shown')} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
SourceGroup.propTypes = { source: PropTypes.object.isRequired, t: PropTypes.func.isRequired };

/** The landmark sets on the series' models, for the panel header's info hover; null when there are none */
function M3DLandmarkSummary({ state }) {
  const { t } = useTranslation('M3DViewerSidebarPanel');
  const sources = (state && state.sources) || [];
  if (!sources.length) {
    return null;
  }
  return (
    <div className="border-input mt-2 min-w-[14rem] max-w-[22rem] border-t pt-1.5" data-cy="m3d-landmark-summary">
      <div className="text-muted-foreground flex items-center justify-between text-xxs font-bold uppercase tracking-wider">
        <span>{t('Landmarks')}</span>
        {state.overlayEnabled === false && (
          <span className="font-semibold normal-case tracking-normal" data-cy="m3d-landmark-overlay-off">{t('Hidden in this view')}</span>
        )}
      </div>
      {sources.map(source => <SourceGroup key={source.key} source={source} t={t} />)}
    </div>
  );
}
M3DLandmarkSummary.propTypes = { state: PropTypes.object };

export { M3DLandmarkSummary, useLandmarkStatus };
