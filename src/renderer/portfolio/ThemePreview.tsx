/**
 * Small pictures of a Theme: a first slide and one artwork slide made from the person's own work.
 * A likeness for choosing a Theme, not the engine's page: slide adjustments and custom Layouts are
 * not drawn. Read-only, and it reads nothing beyond what the Portfolio screens already loaded.
 */
import React, { useState } from 'react';
import type {
  PortfolioLoadResult,
  PortfolioMaster,
  PortfolioSnapshotShot,
  PortfolioSnapshotWork,
  PortfolioVersion,
} from '../../shared/ipc';
import {
  computeForegroundColor,
  resolveIntro,
  resolveVersionWorks,
} from '../../shared/portfolio-first-slide';
import { findPortfolioFont, type PortfolioTheme } from '../../shared/portfolio-themes';
import { coverShot, imageSrc } from './shell/model';

export interface ThemeSample {
  format: '16:9' | 'a4-landscape';
  /** The colour chosen on Master or the version; without one each Theme uses its own. */
  background?: string;
  fit: 'contain' | 'cover';
  intro: { title: string; body: string; photo: string | null };
  artwork: { title: string; details: string; description: string; photo: string; wide: boolean };
}

interface SampleInput {
  snapshot: PortfolioLoadResult['snapshot'];
  master: PortfolioMaster;
  version?: PortfolioVersion;
  /** Work ids in the order Master shows them. */
  order: readonly string[];
}

/** Null when there is no work with a photo to show. */
export function themeSample({ snapshot, master, version, order }: SampleInput): ThemeSample | null {
  const settings = { ...master.settings, ...version?.settings };
  const leftOut = new Set(master.excludedWorks ?? []);
  const hidden = new Set([...master.excludedShots, ...(version?.hiddenShots ?? [])]);
  const works = new Map(
    snapshot.works.filter((work) => !leftOut.has(work.id)).map((work) => [work.id, work]),
  );
  const intro = resolveIntro(master.intro, version?.intro, snapshot.artist);

  let introShot: PortfolioSnapshotShot | undefined;
  const introShotId = intro.shotId.value;
  if (introShotId !== undefined && !hidden.has(introShotId)) {
    for (const work of works.values()) {
      introShot = work.shots.find((shot) => shot.id === introShotId);
      if (introShot) break;
    }
  }
  // The first slide's photo is not used again, as in the portfolio itself.
  if (introShot) hidden.add(introShot.id);

  let work: PortfolioSnapshotWork | undefined;
  let shot: PortfolioSnapshotShot | null = null;
  for (const id of version ? resolveVersionWorks(order, version) : order) {
    work = works.get(id);
    shot = work ? coverShot(work, master, hidden) : null;
    if (shot?.imageKey) break;
  }
  if (!work || !shot?.imageKey) return null;

  const source = settings.textSource ?? 'auto';
  const text = (photo: string | null, artwork: string | null): string =>
    (source === 'artwork' ? artwork : source === 'photo' ? photo : photo || artwork)?.trim() ?? '';
  const showDescription = settings.showDescription ?? true;
  const showDetails = (settings.showCaption ?? true) && source !== 'photo';

  return {
    format: settings.pageFormat ?? '16:9',
    background: settings.background,
    fit: settings.imageFit ?? 'contain',
    intro: {
      title: intro.heading.value.trim(),
      body: showDescription ? intro.body.value.trim() : '',
      photo: introShot?.imageKey ? imageSrc(introShot.imageKey) : null,
    },
    artwork: {
      title: (settings.showTitle ?? true) ? text(shot.title, work.title) : '',
      details: showDetails
        ? [work.year, work.medium, work.dimensions].filter(Boolean).join(', ')
        : '',
      description: showDescription ? text(shot.description, work.description) : '',
      photo: imageSrc(shot.imageKey),
      wide: shot.orientation === 'horizontal',
    },
  };
}

const family = (id: string) => {
  const font = findPortfolioFont(id)!;
  return { fontFamily: `'${font.name}', ${font.generic}`, italic: font.italic };
};

/** A plain empty box stands in for a picture that cannot be shown. */
const Photo: React.FC<{ src: string; fit: ThemeSample['fit'] }> = ({ src, fit }) => {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span
        data-testid="theme-preview-no-photo"
        className="block w-full h-full opacity-20"
        style={{ backgroundColor: 'currentColor' }}
      />
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      className="block w-full h-full"
      style={{ objectFit: fit }}
    />
  );
};

export const ThemePreview: React.FC<{ theme: PortfolioTheme; sample: ThemeSample }> = ({
  theme,
  sample,
}) => {
  const background = sample.background ?? theme.background;
  const title = family(theme.titleFont);
  const body = family(theme.bodyFont).fontFamily;
  const page: React.CSSProperties = {
    backgroundColor: background,
    color: computeForegroundColor(background),
    aspectRatio: sample.format === 'a4-landscape' ? '297 / 210' : '16 / 9',
    fontFamily: body,
  };
  const pageClass = 'flex w-36 gap-1 p-1.5 overflow-hidden text-left';
  const words = 'flex flex-col justify-center min-w-0 min-h-0 overflow-hidden';
  const clamp = 'overflow-hidden break-words shrink-0';
  const { intro, artwork, fit } = sample;

  const artworkWords = (
    <>
      {artwork.title && (
        <span
          className={`${clamp} text-[9px] leading-[11px] line-clamp-2`}
          style={{ fontFamily: title.fontFamily, fontStyle: title.italic ? 'italic' : 'normal' }}
        >
          {artwork.title}
        </span>
      )}
      {artwork.details && (
        <span className={`${clamp} text-[6px] leading-[8px] line-clamp-1`}>{artwork.details}</span>
      )}
      {artwork.description && !artwork.wide && (
        <span className={`${clamp} text-[6px] leading-[8px] line-clamp-3 pt-0.5`}>
          {artwork.description}
        </span>
      )}
    </>
  );

  return (
    <>
      <span data-testid="theme-preview-intro" className={pageClass} style={page}>
        <span className={`${words} flex-1`}>
          {intro.title && (
            <span
              className={`${clamp} text-[11px] leading-[13px] line-clamp-2`}
              style={{ fontFamily: title.fontFamily }}
            >
              {intro.title}
            </span>
          )}
          {intro.body && (
            <span className={`${clamp} text-[6px] leading-[8px] line-clamp-4 pt-0.5`}>
              {intro.body}
            </span>
          )}
        </span>
        {intro.photo && (
          <span className="block w-1/2 min-h-0">
            <Photo key={intro.photo} src={intro.photo} fit={fit} />
          </span>
        )}
      </span>
      <span
        data-testid="theme-preview-artwork"
        className={`${pageClass}${artwork.wide ? ' flex-col' : ''}`}
        style={page}
      >
        {artwork.wide ? (
          <>
            <span className="block flex-1 min-h-0">
              <Photo key={artwork.photo} src={artwork.photo} fit={fit} />
            </span>
            <span className={`${words} shrink-0`}>{artworkWords}</span>
          </>
        ) : (
          <>
            <span className={`${words} flex-1`}>{artworkWords}</span>
            <span className="block w-1/2 min-h-0">
              <Photo key={artwork.photo} src={artwork.photo} fit={fit} />
            </span>
          </>
        )}
      </span>
    </>
  );
};
