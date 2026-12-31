import React, { useMemo, useRef, useState } from 'react';
import { ImageThumb } from '../../components/ImageThumb';
import { imageSrc } from '../shell/model';
import type { PortfolioController } from '../shell/usePortfolio';
import { IntroLinks } from './IntroLinks';
import { createNearViewWatch, NearViewThumb } from './NearViewThumb';

type TextKey = 'heading' | 'body' | 'contact';

const FIELDS: ReadonlyArray<{
  key: TextKey;
  label: string;
  rows: number;
  hint: string;
  /** Said while the field is empty and Me fills the slide. */
  fromMe?: string;
}> = [
  {
    key: 'heading',
    label: 'Name or heading',
    rows: 1,
    hint: 'Marcel Broodthaers',
    fromMe: 'Empty, so your name from Me is shown.',
  },
  {
    key: 'body',
    label: 'Introduction',
    rows: 6,
    hint: 'A short text about the work',
    fromMe: 'Empty, so your short bio from Me is shown.',
  },
  { key: 'contact', label: 'Contact text of your own', rows: 2, hint: 'Leave empty to show links from Me' },
];

export const IntroSection: React.FC<{ portfolio: PortfolioController }> = ({ portfolio }) => {
  const { data } = portfolio;
  /** Typed text not yet saved. It stays here if a save does not go through. */
  const [drafts, setDrafts] = useState<Partial<Record<TextKey, string>>>({});
  const [picking, setPicking] = useState(false);
  const photoBtnRef = useRef<HTMLButtonElement | null>(null);
  const [watchNearView] = useState(createNearViewWatch);
  const intro = data?.master.data.intro;
  const readOnly = data?.master.readOnly ?? true;
  const works = data?.snapshot.works;
  const excludedWorks = data?.master.data.excludedWorks;
  const excludedShots = data?.master.data.excludedShots;

  const allPhotos = useMemo(
    () =>
      (works ?? []).flatMap((w) =>
        w.shots.map((shot) => ({ shot, workId: w.id, title: w.title || 'Untitled' })),
      ),
    [works],
  );
  const pickablePhotos = useMemo(() => {
    const leftOutWorks = new Set(excludedWorks ?? []);
    const leftOutShots = new Set(excludedShots ?? []);
    return allPhotos.filter((p) => !leftOutWorks.has(p.workId) && !leftOutShots.has(p.shot.id));
  }, [allPhotos, excludedWorks, excludedShots]);

  if (!data || !intro) return null;
  const chosen = allPhotos.find((p) => p.shot.id === intro.shotId);

  const commit = async (key: TextKey, value: string | undefined) => {
    if (value === undefined) return;
    const saved =
      value === intro[key] ||
      (await portfolio.saveMaster((m) => ({ ...m, intro: { ...m.intro, [key]: value } })));
    if (!saved) return;
    setDrafts((prev) => {
      if (prev[key] !== value) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const choosePhoto = (shotId: string | undefined) => {
    setPicking(false);
    photoBtnRef.current?.focus();
    void portfolio.saveMaster((m) => {
      const next = { ...m.intro };
      if (shotId) next.shotId = shotId;
      else delete next.shotId;
      return { ...m, intro: next };
    });
  };

  return (
    <section aria-label="Introduction" className="flex flex-col gap-3">
      <h2 className="text-[15px] font-medium">Introduction</h2>
      <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
        This is the first slide of every version.
      </p>
      {FIELDS.map((field) => {
        const artist = data.snapshot.artist;
        const fromMe =
          field.key === 'heading' ? artist?.name : field.key === 'body' ? artist?.bio : null;
        const usesMe = Boolean(fromMe) && !(drafts[field.key] ?? intro[field.key]).trim();
        const props = {
          'data-testid': `portfolio-intro-${field.key}`,
          value: drafts[field.key] ?? intro[field.key],
          readOnly,
          placeholder: fromMe || field.hint,
          'aria-describedby': usesMe ? `portfolio-intro-${field.key}-from-me` : undefined,
          className:
            'w-full bg-transparent text-[13px] py-1 border-b border-[var(--border-hairline)] outline-none focus:border-[var(--border-strong)]',
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            const value = e.target.value;
            setDrafts((prev) => ({ ...prev, [field.key]: value }));
          },
          onBlur: () => void commit(field.key, drafts[field.key]),
        };
        return (
          <div key={field.key} className="flex flex-col gap-0.5 text-[11px]">
            <label className="flex flex-col gap-0.5">
              <span style={{ color: 'var(--text-secondary)' }}>{field.label}</span>
              {field.rows > 1 ? <textarea rows={field.rows} {...props} /> : <input type="text" {...props} />}
            </label>
            {usesMe && (
              <span
                id={`portfolio-intro-${field.key}-from-me`}
                style={{ color: 'var(--text-secondary)' }}
              >
                {field.fromMe}
              </span>
            )}
          </div>
        );
      })}
      <IntroLinks portfolio={portfolio} />
      <div className="flex items-end gap-3 text-[13px]">
        {chosen && (
          <div className="w-20">
            <ImageThumb src={imageSrc(chosen.shot.imageKey)} alt={chosen.title} size="sm" />
          </div>
        )}
        <button
          ref={photoBtnRef}
          type="button"
          data-testid="portfolio-intro-photo"
          aria-expanded={picking}
          disabled={readOnly}
          className="underline-offset-2 hover:underline"
          onClick={() => setPicking(!picking)}
        >
          {chosen ? 'Change photo' : 'Choose photo'}
        </button>
        {intro.shotId && (
          <button
            type="button"
            data-testid="portfolio-intro-photo-clear"
            disabled={readOnly}
            className="underline-offset-2 hover:underline"
            onClick={() => choosePhoto(undefined)}
          >
            Remove photo
          </button>
        )}
      </div>
      {picking && (
        <div
          role="region"
          aria-label="Choose introduction photo"
          data-testid="portfolio-intro-picker"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setPicking(false);
              photoBtnRef.current?.focus();
            }
          }}
          className="flex flex-wrap gap-3"
        >
          {pickablePhotos.length === 0 ? (
            <p
              data-testid="portfolio-intro-picker-empty"
              className="text-[12px]"
              style={{ color: 'var(--text-muted)' }}
            >
              No photos available to choose from.
            </p>
          ) : (
            pickablePhotos.map(({ shot, title }, n) => {
              const selected = intro.shotId === shot.id;
              return (
                <button
                  key={`${shot.id}-${n}`}
                  type="button"
                  data-testid={`portfolio-intro-pick-${shot.id}`}
                  aria-label={`Use photo ${n + 1} of ${title}`}
                  aria-pressed={selected}
                  className={`w-20 p-0.5 rounded-[5px] ${selected ? 'bg-[var(--state-selected)]' : 'hover:bg-[var(--state-hover)]'}`}
                  onClick={() => choosePhoto(shot.id)}
                >
                  <NearViewThumb src={imageSrc(shot.imageKey)} alt={title} watch={watchNearView} />
                </button>
              );
            })
          )}
        </div>
      )}
    </section>
  );
};
