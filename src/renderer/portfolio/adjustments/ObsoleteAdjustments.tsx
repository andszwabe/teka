import React from 'react';
import type {
  PortfolioDeckWarning,
  PortfolioSnapshotWork,
  PortfolioVersion,
} from '../../../shared/ipc';
import {
  lostPhotoAdjustments,
  withoutPhotoAdjustment,
  withoutPinnedPhoto,
  withoutSlide,
} from './model';

interface Props {
  warnings: PortfolioDeckWarning[];
  version: PortfolioVersion;
  works: PortfolioSnapshotWork[];
  readOnly: boolean;
  change: (edit: (version: PortfolioVersion) => PortfolioVersion) => void;
}

/** Adjustments that have nothing to act on. TEKA keeps them until they are removed here. */
export const ObsoleteAdjustments: React.FC<Props> = ({
  warnings,
  version,
  works,
  readOnly,
  change,
}) => {
  // A warning can outlive its adjustment until the next preview arrives.
  const slides = warnings.filter(
    (w) => w.kind === 'orphaned-pin' && w.slideId && version.slides[w.slideId],
  );
  const pinned = warnings.filter(
    (w) =>
      w.kind === 'missing-shot-in-pin' &&
      w.slideId &&
      w.shotId &&
      // Hidden on purpose: it is listed with the hidden photos and comes back to its slide.
      !version.hiddenShots.includes(w.shotId) &&
      version.slides[w.slideId]?.shots.includes(w.shotId),
  );
  const photos = lostPhotoAdjustments(version, works);
  const rows = [
    ...slides.map((w) => ({
      id: `slide-${w.slideId}`,
      text: 'A slide adjustment no longer applies. Its work or photos are not in this version now.',
      action: 'Remove adjustment',
      edit: (v: PortfolioVersion) => withoutSlide(v, w.slideId!),
    })),
    ...pinned.map((w) => ({
      id: `pin-${w.slideId}-${w.shotId}`,
      text: 'A photo kept on an adjusted slide is not available, so it is left out.',
      action: 'Remove it from the slide',
      edit: (v: PortfolioVersion) => withoutPinnedPhoto(v, w.slideId!, w.shotId!),
    })),
    ...photos.map((shotId) => ({
      id: `photo-${shotId}`,
      text: 'A photo adjustment no longer applies. TEKA cannot find that photo now.',
      action: 'Remove adjustment',
      edit: (v: PortfolioVersion) => withoutPhotoAdjustment(v, shotId),
    })),
  ];
  if (rows.length === 0) return null;

  return (
    <ul aria-label="Adjustments that no longer apply" className="flex flex-col gap-1">
      {rows.map((row) => (
        <li key={row.id} data-testid={`portfolio-obsolete-${row.id}`}>
          {row.text}{' '}
          <button
            type="button"
            data-testid={`portfolio-clear-${row.id}`}
            className="underline underline-offset-2"
            disabled={readOnly}
            onClick={() => change(row.edit)}
          >
            {row.action}
          </button>
        </li>
      ))}
    </ul>
  );
};
