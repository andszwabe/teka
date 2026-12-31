import React from 'react';
import type {
  PortfolioDeckSlide,
  PortfolioLayoutSummary,
  PortfolioMaster,
  PortfolioSnapshotWork,
  PortfolioVersion,
} from '../../../shared/ipc';
import { ImageThumb } from '../../components/ImageThumb';
import { deckImageSrc } from '../version/model';
import { imageSrc } from '../shell/model';
import { EditText } from './EditText';
import { LayoutPicker } from './LayoutPicker';
import {
  layoutChoices,
  slideValue,
  withPhotoHidden,
  withSlideValues,
  type ShotKey,
} from './model';
import { Background, SettingRows } from './SettingRows';

interface Props {
  slide: PortfolioDeckSlide;
  master: PortfolioMaster;
  version: PortfolioVersion;
  works: PortfolioSnapshotWork[];
  layouts: PortfolioLayoutSummary[];
  readOnly: boolean;
  change: (edit: (version: PortfolioVersion) => PortfolioVersion) => void;
  onSelectPhoto: (shotId: string) => void;
  openArtwork: (workId: string) => void;
  openMaster: () => void;
}

/** The settings that change something on this kind of page. */
function keysFor(slide: PortfolioDeckSlide): ShotKey[] {
  const keys: ShotKey[] = ['showTitle', 'showDescription'];
  if (slide.kind !== 'intro' && slide.kind !== 'continuation') keys.push('showCaption');
  if (slide.images.length > 0) {
    if (slide.kind !== 'intro') keys.push('textSource');
    keys.push('imageFit');
  }
  return keys;
}

export const SlidePanel: React.FC<Props> = ({
  slide,
  master,
  version,
  works,
  layouts,
  readOnly,
  change,
  onSelectPhoto,
  openArtwork,
  openMaster,
}) => {
  const own = version.slides[slide.id]?.settings;
  const set = (values: Parameters<typeof withSlideValues>[2]) =>
    change((v) => withSlideValues(v, slide, values));

  const workIds = new Set(
    [slide.sourceId, ...slide.images.map((i) => i.workId ?? '')].filter(Boolean),
  );
  const hidden = works
    .filter((w) => workIds.has(w.id))
    .flatMap((w) =>
      w.shots
        .map((shot, n) => ({ shot, label: `${w.title || 'Untitled'}, photo ${n + 1}` }))
        .filter(({ shot }) => version.hiddenShots.includes(shot.id)),
    );

  return (
    <div data-testid="portfolio-slide-panel" className="flex flex-col gap-3">
      <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {version.slides[slide.id]
          ? 'Adjusted. TEKA keeps these photos together on this slide.'
          : 'Changing a setting keeps these photos together on this slide.'}
      </p>
      <LayoutPicker
        choices={layoutChoices(layouts, slide)}
        current={slide}
        own={own?.layout !== undefined || own?.variant !== undefined}
        readOnly={readOnly}
        onChoose={(choice) => set({ layout: choice?.layoutId, variant: choice?.variant })}
      />
      <Background
        current={slideValue('background', master, version, slide.id, slide.kind)}
        readOnly={readOnly}
        set={(background) => set({ background })}
      />
      <SettingRows
        scope="slide"
        keys={keysFor(slide)}
        read={(key) => slideValue(key, master, version, slide.id, slide.kind)}
        readOnly={readOnly}
        set={(key, value) => set({ [key]: value })}
      />
      {slide.images.length > 0 && (
        <section aria-label="Photos on this slide" className="flex flex-col gap-1">
          <h3 className="text-[13px] font-medium">Photos</h3>
          <ul className="flex flex-wrap gap-2">
            {slide.images.map((image, n) => (
              <li key={image.shotId} className="w-20">
                <button
                  type="button"
                  data-testid={`portfolio-select-photo-${image.shotId}`}
                  aria-label={`Settings for photo ${n + 1}${image.title ? `, ${image.title}` : ''}`}
                  className="block w-full rounded-[5px] hover:bg-[var(--state-hover)]"
                  onClick={() => onSelectPhoto(image.shotId)}
                >
                  <ImageThumb src={deckImageSrc(image.src)} alt="" size="sm" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {hidden.length > 0 && (
        <section aria-label="Hidden photos" className="flex flex-col gap-1">
          <h3 className="text-[13px] font-medium">Hidden in this version</h3>
          <ul className="flex flex-wrap gap-2">
            {hidden.map(({ shot, label }) => (
              <li key={shot.id} className="w-20 flex flex-col gap-1">
                <ImageThumb src={imageSrc(shot.imageKey)} alt={label} size="sm" />
                <button
                  type="button"
                  data-testid={`portfolio-show-photo-${shot.id}`}
                  aria-label={`Show ${label} again`}
                  className="text-[11px] underline-offset-2 hover:underline"
                  disabled={readOnly}
                  onClick={() => change((v) => withPhotoHidden(v, shot.id, false))}
                >
                  Show again
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <EditText
        kind={slide.kind}
        workId={slide.images[0]?.workId ?? slide.sourceId}
        works={works}
        openArtwork={openArtwork}
        openMaster={openMaster}
      />
    </div>
  );
};
