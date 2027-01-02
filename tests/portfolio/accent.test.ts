import { describe, expect, it } from 'vitest';
import { renderDeck } from '../../src/core/layouts/renderer';
import { composeDeck } from '../../src/core/portfolio/compose';
import {
  resolveVersionSettings,
  resetVersionSetting,
  setMasterSetting,
  setSlideSetting,
  setVersionSetting,
} from '../../src/core/portfolio/resolve';
import {
  createDefaultMaster,
  createDefaultVersion,
  parseMaster,
  serializeMaster,
} from '../../src/core/portfolio/schema';
import type { Master, Version } from '../../src/core/portfolio/types';
import {
  accentOnBackground,
  contrastRatio,
  resolvePortfolioAccent,
} from '../../src/shared/accent';
import { createPortfolioFixtureSnapshot } from '../fixtures/portfolio';

const TEKA = '#2456c8';
const OWN = '#b83a6b';
const snapshot = createPortfolioFixtureSnapshot();

const newMaster = () => createDefaultMaster(snapshot.works.map((w) => w.id));

/** A Master saved before the choice existed. */
function oldMaster(): Master {
  const master = newMaster();
  return { ...master, settings: { theme: 'gallery' } };
}

function compose(
  master: Master,
  version: Version = createDefaultVersion(),
  tekaAccent: string | null = TEKA,
) {
  return composeDeck({ snapshot, master, version, tekaAccent });
}

const titleColours = (deck: ReturnType<typeof compose>) =>
  deck.slides.flatMap((s) => (s.theme.titleAccent ? [[s.kind, s.theme.titleAccent]] : []));

describe('which title colour a portfolio uses', () => {
  it('follows TEKA in a new portfolio, on the first slide only', () => {
    const deck = compose(newMaster());
    expect(deck.slides.length).toBeGreaterThan(1);
    expect(titleColours(deck)).toEqual([['intro', TEKA]]);
  });

  it('is none while TEKA is black and white', () => {
    expect(titleColours(compose(newMaster(), createDefaultVersion(), null))).toEqual([]);
  });

  it('takes a separate Portfolio colour instead of TEKA’s', () => {
    const master = setMasterSetting(newMaster(), 'accent', OWN);
    expect(titleColours(compose(master))).toEqual([['intro', OWN]]);
    expect(titleColours(compose(master, createDefaultVersion(), null))).toEqual([['intro', OWN]]);
  });

  it('lets each version choose its own, and go back to Master', () => {
    const master = newMaster();
    const own = setVersionSetting(createDefaultVersion(), 'accent', OWN);
    const none = setVersionSetting(createDefaultVersion(), 'accent', 'none');
    expect(titleColours(compose(master, own))).toEqual([['intro', OWN]]);
    expect(titleColours(compose(master, none))).toEqual([]);
    expect(titleColours(compose(master, resetVersionSetting(own, 'accent')))).toEqual([
      ['intro', TEKA],
    ]);
    const plain = setMasterSetting(master, 'accent', 'none');
    const follows = setVersionSetting(createDefaultVersion(), 'accent', 'teka');
    expect(titleColours(compose(plain, follows))).toEqual([['intro', TEKA]]);
  });

  it('cannot be set on a single slide', () => {
    expect(() =>
      setSlideSetting(createDefaultVersion(), 'sl_0000000000000000', 'accent' as 'background', OWN),
    ).toThrow();
  });
});

describe('portfolios saved before the choice', () => {
  it('stay uncoloured and render exactly as before', () => {
    const master = oldMaster();
    expect(resolveVersionSettings(master, createDefaultVersion()).accent.value).toBe('none');
    const withColour = renderDeck(compose(master)).html;
    expect(withColour).toBe(renderDeck(compose(master, createDefaultVersion(), null)).html);
    expect(withColour).not.toContain('title-accent');
  });

  it('are not given a stored choice by saving them again', () => {
    const parsed = parseMaster(serializeMaster(oldMaster()));
    expect(parsed.ok && parsed.value.settings).toEqual({ theme: 'gallery' });
  });
});

describe('saving the choice', () => {
  const parseWith = (accent: unknown) => {
    const raw = serializeMaster(newMaster());
    return parseMaster({ ...raw, settings: { accent } });
  };

  it.each(['teka', 'none', OWN])('keeps %s', (accent) => {
    const parsed = parseMaster(serializeMaster(setMasterSetting(newMaster(), 'accent', accent)));
    expect(parsed.ok && parsed.value.settings.accent).toBe(accent);
  });

  it('refuses anything that is not a colour', () => {
    expect(parseWith('red; } body { display:none').ok).toBe(false);
    expect(parseWith(7).ok).toBe(false);
  });

  it('resolves only real colours', () => {
    expect(resolvePortfolioAccent('teka', TEKA)).toBe(TEKA);
    expect(resolvePortfolioAccent('teka', null)).toBeNull();
    expect(resolvePortfolioAccent('none', TEKA)).toBeNull();
    expect(resolvePortfolioAccent(OWN, TEKA)).toBe(OWN);
  });
});

describe('the drawn title', () => {
  it.each(['#ffffff', '#f7f6f3', '#d9d9d9', '#777777', '#111111'])(
    'is readable on %s',
    (background) => {
      for (const colour of [TEKA, OWN, '#b7860b', '#ffff00', '#000080']) {
        expect(
          contrastRatio(accentOnBackground(colour, background, 3), background),
        ).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it('colours titles of the first slide and nothing else', () => {
    const { html } = renderDeck(compose(newMaster()));
    expect(html.match(/<section[^>]*data-title-accent/g)).toHaveLength(1);
    expect(html).toContain(`--slide-title-accent:${accentOnBackground(TEKA, '#ffffff', 3)}`);
    expect(html).toContain(
      '.teka-deck .teka-slide[data-title-accent] :is(h1, h2, h3),\n' +
        '.teka-deck .teka-slide[data-title-accent] .teka-opener--photo-only .teka-opener__caption-line {\n' +
        '  color: var(--slide-title-accent);\n}',
    );
  });

  it('is lightened on a dark page', () => {
    const master = setMasterSetting(newMaster(), 'background', '#111111');
    const { html } = renderDeck(compose(master));
    const shade = accentOnBackground(TEKA, '#111111', 3);
    expect(shade).not.toBe(TEKA);
    expect(html).toContain(`--slide-title-accent:${shade}`);
  });
});
