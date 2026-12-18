import React from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';

import { redux } from '@ohif/core';
import { ViewportCineToolbar } from '@ohif/ui-next';

const { CINE_RATE_RANGE, REAL_TIME_RATE, formatSpeed } = redux.cine;

/**
 * Drop-down labels of a scene's animations: the authored name with its whitespace trimmed and
 * collapsed, a numbered name for an unnamed or blank animation, and the position among those of the
 * same name for a name used more than once. When labels still repeat (a file naming one animation
 * "Walk (1)" next to two named "Walk"), every label is prefixed with the animation's position in the
 * file. Each label keeps the index of its animation.
 */
export function animationLabels(animations, t) {
  const named = (animation) =>
    (animation.name || '').replace(/\s+/g, ' ').trim() || t('Animation {{number}}', { number: animation.index + 1 });
  const counts = new Map();
  animations.forEach((animation) => {
    const name = named(animation);
    counts.set(name, (counts.get(name) || 0) + 1);
  });
  const seen = new Map();
  const labels = animations.map((animation) => {
    const name = named(animation);
    seen.set(name, (seen.get(name) || 0) + 1);
    return { index: animation.index, label: counts.get(name) > 1 ? `${name} (${seen.get(name)})` : name };
  });

  if (new Set(labels.map(({ label }) => label)).size === labels.length) {
    return labels;
  }
  return animations.map((animation) => ({
    index: animation.index,
    label: t('{{number}}. {{name}}', { number: animation.index + 1, name: named(animation) }),
  }));
}

/**
 * Applies a slot's CINE state to the model view of an M3D viewport: the selected animation, the
 * speed (the slider value over 60) and play or stop. Idempotent; a scene without animations is
 * left alone.
 */
export function applyCineToModelView(api, cine) {
  if (!api || !api.getAnimations || !api.getAnimations().length) {
    return;
  }
  const { animationIndex = 0, cineFrameRate = REAL_TIME_RATE, isPlaying = false } = cine || {};

  if (api.getAnimationState().index !== animationIndex) {
    api.selectAnimation(animationIndex);
  }
  api.setAnimationFrameRate(cineFrameRate);

  const { playing } = api.getAnimationState();
  if (isPlaying && !playing) {
    api.startAnimationPlayback();
  } else if (!isPlaying && playing) {
    api.stopAnimationPlayback();
  }
}

/** CINE toolbar of an M3D viewport whose GLB has animations, docked below its canvas */
function M3DCineToolbar({ api, cine, setViewportCine }) {
  const { t } = useTranslation('CineDialog');
  const animations = api && api.getAnimations ? api.getAnimations() : [];
  if (!cine || !cine.isOpen || !animations.length) {
    return null;
  }

  const rate = cine.cineFrameRate || REAL_TIME_RATE;
  const step = (direction) => api.stepAnimation(direction);

  return (
    <ViewportCineToolbar
      isPlaying={Boolean(cine.isPlaying)}
      rate={rate}
      rateRange={CINE_RATE_RANGE}
      readout={formatSpeed(rate)}
      rateLabel={t('Speed')}
      stepLabels={{
        first: t('Go to the start'),
        previous: t('Previous keyframe'),
        next: t('Next keyframe'),
        last: t('Go to the end'),
      }}
      onPlayPause={() => setViewportCine({ isPlaying: !cine.isPlaying })}
      onFirst={() => step('first')}
      onPrevious={() => step('previous')}
      onNext={() => step('next')}
      onLast={() => step('last')}
      onRateChange={(value) => setViewportCine({ cineFrameRate: value })}
      animations={animationLabels(animations, t)}
      animationIndex={cine.animationIndex || 0}
      onAnimationChange={(index) => setViewportCine({ animationIndex: index })}
    />
  );
}

M3DCineToolbar.propTypes = {
  api: PropTypes.object,
  cine: PropTypes.object,
  setViewportCine: PropTypes.func.isRequired,
};

export default M3DCineToolbar;
