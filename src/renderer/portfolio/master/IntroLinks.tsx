import React, { useEffect, useState } from 'react';
import { toPublicArtistInfo, type PublicArtistInfo } from '../../../shared/artist-info';
import {
  listIntroLinks,
  resolveIntroLinks,
  type IntroLinkSelection,
} from '../../../shared/portfolio-intro';
import type { PortfolioController } from '../shell/usePortfolio';

const action = 'self-start underline-offset-2 hover:underline disabled:opacity-50';
const muted = { color: 'var(--text-secondary)' };

/** Which links from Me the first slide shows. */
export const IntroLinks: React.FC<{ portfolio: PortfolioController }> = ({ portfolio }) => {
  const [me, setMe] = useState<PublicArtistInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const master = portfolio.data?.master;

  useEffect(() => {
    let current = true;
    const load = async () => {
      const doc = await window.teka.getArtistInfo();
      if (current) setMe(toPublicArtistInfo(doc.info));
    };
    load().catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, []);

  if (!master) return null;
  const { intro } = master.data;
  const readOnly = master.readOnly;

  const save = (links: IntroLinkSelection) =>
    void portfolio.saveMaster((m) => ({ ...m, intro: { ...m.intro, links } }));

  const body = () => {
    if (intro.contact.trim()) {
      return (
        <>
          <p style={muted}>Your contact text is shown on the first slide instead of links.</p>
          <button
            type="button"
            data-testid="portfolio-intro-links-replace"
            disabled={readOnly}
            className={action}
            onClick={() =>
              void portfolio.saveMaster((m) => ({ ...m, intro: { ...m.intro, contact: '' } }))
            }
          >
            Remove this text and show links
          </button>
        </>
      );
    }
    if (failed) {
      return (
        <p style={muted}>
          TEKA could not read your artist profile, so it changed nothing. Wait for your sync app to
          finish, then open Portfolio again.
        </p>
      );
    }
    if (!me) return null;
    const all = listIntroLinks(me);
    if (all.length === 0) {
      return <p style={muted}>Add your links in Me to show them here.</p>;
    }
    const shown = resolveIntroLinks(me, intro.links).map((l) => l.id);
    const custom = intro.links?.mode === 'custom';
    return (
      <>
        <p data-testid="portfolio-intro-links-mode" style={muted}>
          {custom ? 'Your choice.' : 'Suggested from Me.'}
        </p>
        {all.map((link) => (
          <label key={link.id} className="flex items-start gap-2">
            <input
              type="checkbox"
              data-testid={`portfolio-intro-link-${link.id}`}
              checked={shown.includes(link.id)}
              disabled={readOnly}
              onChange={(e) =>
                save({
                  mode: 'custom',
                  ids: e.target.checked
                    ? [...shown, link.id]
                    : shown.filter((id) => id !== link.id),
                })
              }
            />
            <span className="min-w-0 break-all">
              {link.label}: <span style={muted}>{link.value}</span>
            </span>
          </label>
        ))}
        {custom && (
          <button
            type="button"
            data-testid="portfolio-intro-links-suggested"
            disabled={readOnly}
            className={action}
            onClick={() => save({ mode: 'auto' })}
          >
            Use suggested
          </button>
        )}
      </>
    );
  };

  return (
    <fieldset className="flex flex-col gap-1.5 text-[12px]">
      <legend className="text-[11px] mb-1" style={muted}>
        Links from Me
      </legend>
      {body()}
    </fieldset>
  );
};
