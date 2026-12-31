import { describe, expect, it } from 'vitest';
import { renderDeck } from '../../src/core/layouts/renderer';
import { composeDeck } from '../../src/core/portfolio/compose';
import { resolveIntro, resolveIntroShowTitle } from '../../src/core/portfolio/resolve';
import {
  createDefaultMaster,
  createDefaultVersion,
  parseMaster,
  serializeMaster,
} from '../../src/core/portfolio/schema';
import { buildPortfolioSnapshot } from '../../src/core/portfolio/snapshot';
import type { Master, Version } from '../../src/core/portfolio/types';
import {
  emptyArtistInfo,
  toPublicArtistInfo,
  type ArtistInfo,
} from '../../src/shared/artist-info';
import {
  listIntroLinks,
  resolveIntroBio,
  resolveIntroLinks,
} from '../../src/shared/portfolio-intro';

const gallery = {
  id: 'g1',
  name: 'Example Gallery',
  website: 'https://gallery.example',
  instagram: '@examplegallery',
  email: 'gallery@example.invalid',
};

function artist(overrides: Partial<ArtistInfo> = {}): ArtistInfo {
  return {
    ...emptyArtistInfo(),
    name: 'Marcel Broodthaers',
    shortBio: { en: 'Short bio.', pl: 'Krótki biogram.' },
    links: [
      { id: 'other', kind: 'other', label: 'Shop', value: 'https://shop.example' },
      { id: 'profile', kind: 'profile', label: '', value: 'https://profile.example/mb' },
      { id: 'mail', kind: 'email', label: '', value: 'studio@example.invalid' },
      { id: 'insta', kind: 'instagram', label: '', value: '@broodthaers' },
      { id: 'site', kind: 'website', label: '', value: 'https://broodthaers.example/' },
    ],
    galleries: [gallery],
    private: { birthDate: '1924-01-28', phone: '+32 000 000 000' },
    ...overrides,
  };
}

const ids = (info: ArtistInfo) => resolveIntroLinks(toPublicArtistInfo(info)).map((l) => l.id);
const without = (...drop: string[]) =>
  artist({ links: artist().links.filter((l) => !drop.includes(l.id)) });

function snapshotFor(master: Master, info: ArtistInfo | null = artist()) {
  return buildPortfolioSnapshot({
    artworks: [],
    stacks: [],
    artist: { name: info?.name ?? '' },
    me: info ? toPublicArtistInfo(info) : null,
    bioLanguages: ['en', 'pl'],
    introLinks: master.intro.links ?? { mode: 'auto' },
  });
}

function compose(master: Master, version: Version = createDefaultVersion(), info?: ArtistInfo | null) {
  return composeDeck({ snapshot: snapshotFor(master, info), master, version });
}

const withIntro = (intro: Partial<Master['intro']>): Master => {
  const master = createDefaultMaster();
  return { ...master, intro: { ...master.intro, ...intro } };
};

describe('suggested links', () => {
  it('takes one to see work, one to write and Instagram to follow', () => {
    expect(ids(artist())).toEqual(['site', 'mail', 'insta']);
  });

  it('falls back down each slot and skips what is missing', () => {
    expect(ids(without('site'))).toEqual(['insta', 'mail']);
    expect(ids(without('site', 'insta'))).toEqual(['profile', 'mail']);
    expect(ids(without('site', 'insta', 'profile', 'mail'))).toEqual([
      'gallery:g1:website',
      'gallery:g1:email',
    ]);
    expect(ids(artist({ links: [], galleries: [] }))).toEqual([]);
  });

  it('never repeats an address', () => {
    const info = artist({
      links: [
        { id: 'a', kind: 'website', label: '', value: 'https://www.instagram.example/mb/' },
        { id: 'b', kind: 'instagram', label: '', value: 'instagram.example/mb' },
      ],
      galleries: [],
    });
    expect(ids(info)).toEqual(['a']);
  });

  it('shows exactly the chosen ids, none for an empty choice, and drops deleted ones', () => {
    const info = toPublicArtistInfo(artist());
    const custom = (chosen: string[]) =>
      resolveIntroLinks(info, { mode: 'custom', ids: chosen }).map((l) => l.id);
    expect(custom(['other', 'gallery:g1:instagram'])).toEqual(['other', 'gallery:g1:instagram']);
    expect(custom([])).toEqual([]);
    expect(custom(['gone', 'mail'])).toEqual(['mail']);
    expect(listIntroLinks(info)).toHaveLength(8);
  });

  it('takes the short bio in the vault languages only', () => {
    expect(resolveIntroBio({ pl: 'Biogram.' }, ['en', 'pl'])).toBe('Biogram.');
    expect(resolveIntroBio({ de: 'Kurz.' }, ['en', 'pl'])).toBe('');
  });
});

describe('the first slide', () => {
  it('takes name, bio and links from Me when Master is empty', () => {
    const [slide] = compose(createDefaultMaster()).slides;
    expect(slide.kind).toBe('intro');
    expect(slide.text).toEqual({
      title: 'Marcel Broodthaers',
      description: 'Short bio.',
      contact:
        'Website: broodthaers.example\nEmail: studio@example.invalid\nInstagram: @broodthaers',
    });
  });

  it('is there even with nothing to write on it', () => {
    const deck = compose(createDefaultMaster(), createDefaultVersion(), null);
    expect(deck.slides).toHaveLength(1);
    expect(deck.slides[0]).toMatchObject({ kind: 'intro', text: {} });
  });

  it('prefers Version text, then Master text, then Me', () => {
    const master = withIntro({ heading: 'Master name', contact: 'Old contact line' });
    const artistText = snapshotFor(master).artist;
    const fromMaster = resolveIntro(master.intro, undefined, artistText);
    expect(fromMaster.heading).toEqual({ value: 'Master name', source: 'master' });
    expect(fromMaster.body).toEqual({ value: 'Short bio.', source: 'default' });
    expect(fromMaster.contact).toEqual({ value: 'Old contact line', source: 'master' });

    const version = { ...createDefaultVersion(), intro: { heading: 'Version name', contact: '' } };
    const [slide] = compose(master, version).slides;
    expect(slide.text.title).toBe('Version name');
    expect(slide.text.contact).toBeUndefined();
  });

  it('keeps unchosen and private details out of the snapshot and the page', () => {
    const master = withIntro({ links: { mode: 'custom', ids: ['mail'] } });
    const snapshot = snapshotFor(master);
    const html = renderDeck(composeDeck({ snapshot, master, version: createDefaultVersion() }), {
      mode: 'export',
      fontMode: 'none',
    }).html;
    expect(html).toContain('studio@example.invalid');
    for (const hidden of [
      '+32 000',
      '1924-01-28',
      'shop.example',
      'profile.example',
      'broodthaers.example',
      '@broodthaers',
      'gallery.example',
      'gallery@example.invalid',
    ]) {
      expect(JSON.stringify(snapshot)).not.toContain(hidden);
      expect(html).not.toContain(hidden);
    }
  });

  it('publishes no links unless asked for them', () => {
    const snapshot = buildPortfolioSnapshot({
      artworks: [],
      stacks: [],
      me: toPublicArtistInfo(artist()),
    });
    expect(snapshot.artist.links).toBeUndefined();
  });

  it('always shows the artist name on the first slide unless hidden at slide level', () => {
    const snapshot = buildPortfolioSnapshot({
      artworks: [
        {
          artworkInvNo: 'MB-1',
          title: 'Work One',
          year: '1970',
          medium: 'Canvas',
          artworkType: 'painting',
          heightCm: 50,
          widthCm: 40,
          depthCm: null,
          dimensionsRaw: '50 × 40 cm',
          creator: 'Marcel Broodthaers',
          copyright: null,
          stackCount: 1,
          folderPathNfc: '1970/work-one',
          thumbnailFile: null,
        },
      ],
      stacks: [
        {
          shotKey: 's1',
          assetRole: 'work_stack',
          displayTitle: 'Work One',
          year: '1970',
          folderRelativePath: '1970/work-one',
          fileCount: 1,
          hasWebJpeg: true,
          hasMaster: false,
          hasRaw: false,
          isCloudOnly: false,
          previewFile: {
            fileId: 'f1',
            shotKey: 's1',
            rawFsPath: '/vault/1970/work-one/work_web.jpg',
            relativeNfcPath: '1970/work-one/work_web.jpg',
            fileNameNfc: 'work_web.jpg',
            ext: '.jpg',
            imageRole: 'web',
            mediaFamily: 'raster',
            isDataless: false,
            sizeBytes: 1000,
            mtimeMs: 1000,
            width: 800,
            height: 600,
            orientation: 1,
            documentId: 'doc-1',
            imageDataHash: 'hash-1',
            headTailHash: 'ht-1',
          },
          files: [],
          metadata: {
            title: 'Work One',
            creator: 'Marcel Broodthaers',
            artworks: [{ invNo: 'MB-1', title: 'Work One', year: '1970' }],
          },
        } as never,
      ],
      artist: { name: 'Marcel Broodthaers' },
      me: toPublicArtistInfo(artist()),
      bioLanguages: ['en', 'pl'],
      introLinks: { mode: 'auto' },
    });

    // Master showTitle: false hides work title, NOT intro artist name.
    const masterHidden = {
      ...createDefaultMaster(),
      settings: { ...createDefaultMaster().settings, showTitle: false },
    };
    const deckMasterHidden = composeDeck({
      snapshot,
      master: masterHidden,
      version: createDefaultVersion(),
    });
    expect(deckMasterHidden.slides[0].kind).toBe('intro');
    expect(deckMasterHidden.slides[0].text.title).toBe('Marcel Broodthaers');
    const workSlideMaster = deckMasterHidden.slides.find((s) => s.kind === 'work');
    expect(workSlideMaster?.text.title).toBeUndefined();

    // Version showTitle: false also keeps intro artist name.
    const versionHidden = {
      ...createDefaultVersion(),
      settings: { ...createDefaultVersion().settings, showTitle: false },
    };
    const deckVersionHidden = composeDeck({
      snapshot,
      master: createDefaultMaster(),
      version: versionHidden,
    });
    expect(deckVersionHidden.slides[0].text.title).toBe('Marcel Broodthaers');

    // Explicit intro slide-level showTitle: false hides the heading.
    const introId = deckVersionHidden.slides[0].id;
    const versionSlideHidden: Version = {
      ...createDefaultVersion(),
      slides: {
        [introId]: {
          shots: [],
          anchor: { kind: 'intro', sourceId: 'intro', pageIndex: 0 },
          settings: { showTitle: false },
        },
      },
    };
    const deckSlideHidden = composeDeck({
      snapshot,
      master: createDefaultMaster(),
      version: versionSlideHidden,
    });
    expect(deckSlideHidden.slides[0].text.title).toBeUndefined();

    // Explicit intro slide-level showTitle: true overrides Version showTitle: false.
    const versionSlideShown: Version = {
      ...versionHidden,
      slides: {
        [introId]: {
          shots: [],
          anchor: { kind: 'intro', sourceId: 'intro', pageIndex: 0 },
          settings: { showTitle: true },
        },
      },
    };
    const deckSlideShown = composeDeck({
      snapshot,
      master: masterHidden,
      version: versionSlideShown,
    });
    expect(deckSlideShown.slides[0].text.title).toBe('Marcel Broodthaers');

    // Direct helper and renderer model checks.
    expect(resolveIntroShowTitle({ showTitle: { value: false, source: 'default' } })).toEqual({
      value: true,
      source: 'default',
    });
    expect(resolveIntroShowTitle({ showTitle: { value: false, source: 'master' } })).toEqual({
      value: true,
      source: 'default',
    });
    expect(resolveIntroShowTitle({ showTitle: { value: false, source: 'version' } })).toEqual({
      value: true,
      source: 'default',
    });
    expect(resolveIntroShowTitle({ showTitle: { value: false, source: 'slide' } })).toEqual({
      value: false,
      source: 'slide',
    });
  });
});

describe('saved link choice', () => {
  it('loads an older Master unchanged and round-trips a choice', () => {
    const old = serializeMaster(createDefaultMaster());
    const loaded = parseMaster(old);
    expect(loaded.ok && loaded.value.intro.links).toBeUndefined();
    expect(old.intro).not.toHaveProperty('links');

    const chosen = withIntro({ links: { mode: 'custom', ids: ['mail'] } });
    const again = parseMaster(serializeMaster(chosen));
    expect(again.ok && again.value.intro.links).toEqual({ mode: 'custom', ids: ['mail'] });
  });

  it('refuses a choice it cannot understand', () => {
    const raw = serializeMaster(createDefaultMaster());
    raw.intro = { heading: '', body: '', contact: '', links: { mode: 'all' } };
    expect(parseMaster(raw).ok).toBe(false);
  });
});
