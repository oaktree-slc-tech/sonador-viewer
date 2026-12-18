import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Play, SkipBack, SkipForward, Square, StepBack, StepForward } from 'lucide-react';

import { cn } from '../../lib/utils';
import { Slider } from '../Slider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../Select';

// CINE controls of one viewport: a strip docked below the viewport's canvas. One row, left to
// right: first, previous, play or stop, next, last; the rate slider; its readout; and, when
// `animations` lists more than one, the animation drop-down. The owner of the viewport wires the
// handlers to its own viewport. Text of its own comes from the `CineDialog` namespace; a caller
// that passes labels or a readout passes them translated.

export interface CineAnimationOption {
  // Index of the animation in the file: names are optional and can repeat
  index: number;
  label: string;
}

export interface CineStepLabels {
  first: string;
  previous: string;
  next: string;
  last: string;
}

export interface ViewportCineToolbarProps {
  isPlaying: boolean;
  rate: number;
  rateRange?: { min: number; max: number; step: number };
  readout: string;
  // What assistive technology announces as the slider's value; the readout when omitted
  rateValueText?: string;
  rateLabel?: string;
  stepLabels?: CineStepLabels;
  onPlayPause: () => void;
  onFirst: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onLast: () => void;
  onRateChange: (rate: number) => void;
  animations?: CineAnimationOption[];
  animationIndex?: number;
  onAnimationChange?: (index: number) => void;
  className?: string;
}

// No preflight here: the reset keeps buttons outside `.theme` from showing browser chrome
const BUTTON_CLASS =
  'appearance-none border-0 bg-transparent cursor-pointer text-primary hover:bg-primary/25 ' +
  'focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-1 ' +
  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded p-0';

function ToolbarButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className={BUTTON_CLASS} title={label} aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

const ViewportCineToolbar = ({
  isPlaying,
  rate,
  rateRange = { min: 1, max: 90, step: 1 },
  readout,
  rateValueText,
  rateLabel,
  stepLabels,
  onPlayPause,
  onFirst,
  onPrevious,
  onNext,
  onLast,
  onRateChange,
  animations = [],
  animationIndex = 0,
  onAnimationChange,
  className,
}: ViewportCineToolbarProps) => {
  const { t } = useTranslation('CineDialog');
  const labels = stepLabels || {
    first: t('Skip to first image'),
    previous: t('Previous image'),
    next: t('Next image'),
    last: t('Skip to last image'),
  };
  const iconClass = 'h-4 w-4';
  return (
    <div
      data-cy="viewport-cine-toolbar"
      className={cn(
        'bg-background border-input flex h-9 w-full shrink-0 select-none flex-row flex-nowrap items-center gap-2 border-t px-2',
        className
      )}
      // The strip belongs to the viewport but is not part of its canvas
      onClick={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
    >
      <div className="flex flex-row items-center gap-0.5" role="group" aria-label={t('Playback')}>
        <ToolbarButton label={labels.first} onClick={onFirst}>
          <SkipBack className={iconClass} />
        </ToolbarButton>
        <ToolbarButton label={labels.previous} onClick={onPrevious}>
          <StepBack className={iconClass} />
        </ToolbarButton>
        <ToolbarButton label={isPlaying ? t('Stop') : t('Play')} onClick={onPlayPause}>
          {isPlaying ? <Square className={iconClass} /> : <Play className={iconClass} />}
        </ToolbarButton>
        <ToolbarButton label={labels.next} onClick={onNext}>
          <StepForward className={iconClass} />
        </ToolbarButton>
        <ToolbarButton label={labels.last} onClick={onLast}>
          <SkipForward className={iconClass} />
        </ToolbarButton>
      </div>
      <Slider
        className="min-w-[60px] max-w-[200px] flex-1"
        min={rateRange.min}
        max={rateRange.max}
        step={rateRange.step}
        value={[rate]}
        onValueChange={([value]) => onRateChange(value)}
        thumbProps={{ 'aria-label': rateLabel || t('Frame rate'), 'aria-valuetext': rateValueText || readout }}
      />
      <span data-cy="viewport-cine-readout" className="text-foreground w-16 shrink-0 whitespace-nowrap text-sm tabular-nums">
        {readout}
      </span>
      {animations.length > 1 && onAnimationChange && (
        <div className="min-w-0 max-w-[180px] flex-1" data-cy="viewport-cine-animation">
          <Select value={String(animationIndex)} onValueChange={value => onAnimationChange(Number(value))}>
            <SelectTrigger aria-label={t('Animation')} className="h-7 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {animations.map(animation => (
                <SelectItem key={animation.index} value={String(animation.index)}>
                  {animation.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
};

export { ViewportCineToolbar };
export default ViewportCineToolbar;
