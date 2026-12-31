import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FontFileError, readFontFile } from '../../src/core/fonts/font-file';
import { addedFontId, FontStore } from '../../src/core/fonts/font-store';
import { listComputerFonts } from '../../src/core/fonts/system-fonts';
import { selectAddedFontFaces } from '../../src/core/layouts/loader';
import { renderDeck } from '../../src/core/layouts/renderer';
import { isValidLayoutId } from '../../src/core/portfolio/ids';
import { resolveThemeChoice } from '../../src/shared/portfolio-themes';
import { syntheticTtf, syntheticWoff2 } from '../fixtures/fonts/synthetic';
import { buildAllVariantsFixtureDeck } from '../layouts/fixtures';

/** Real, openly licensed font already in the repository (Work Sans, SIL OFL 1.1). */
const BUNDLED = path.resolve('resources', 'layouts', '_fonts', 'work-sans-latin-400-normal.woff2');

let root: string;
let downloads: string;
let dataDir: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-fonts-'));
  downloads = path.join(root, 'downloads');
  dataDir = path.join(root, 'data');
  fs.mkdirSync(downloads);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (name: string, data: Buffer): string => {
  const file = path.join(downloads, name);
  fs.writeFileSync(file, data);
  return file;
};

const reason = (data: Buffer): string | undefined => {
  try {
    readFontFile(data);
    return undefined;
  } catch (err) {
    return (err as FontFileError).reason;
  }
};

describe('reading a font file', () => {
  it('reads names, weight and slant from TrueType, OpenType and WOFF2', () => {
    const spec = { family: 'Example Grotesk', weight: 700, italic: true };
    const expected = { family: 'Example Grotesk', weight: 700, italic: true, serif: false };
    expect(readFontFile(syntheticTtf(spec))).toMatchObject({ format: 'ttf', ...expected });
    expect(readFontFile(syntheticTtf({ ...spec, signature: 'OTTO' }))).toMatchObject({ format: 'otf' });
    expect(readFontFile(syntheticWoff2(spec))).toMatchObject({ format: 'woff2', ...expected });
  });

  it('reads a real WOFF2 font', () => {
    const info = readFontFile(fs.readFileSync(BUNDLED));
    expect(info.format).toBe('woff2');
    expect(info.family).toContain('Work Sans');
  });

  it.each([
    ['restricted', 0x0002, 'forbids-embedding'],
    ['bitmap only', 0x0200, 'forbids-embedding'],
    ['installable', 0x0000, undefined],
    ['preview and print', 0x0004, undefined],
    ['editable', 0x0008, undefined],
    ['restricted beside a freer bit', 0x000a, undefined],
  ])('honours the embedding permission: %s', (_name, fsType, expected) => {
    expect(reason(syntheticTtf({ fsType }))).toBe(expected);
  });

  it('refuses files that are not usable fonts', () => {
    expect(reason(Buffer.from('not a font at all'))).toBe('unsupported');
    expect(reason(syntheticTtf({ signature: 'ttcf' }))).toBe('unsupported');
    expect(reason(syntheticTtf().subarray(0, 40))).toBe('damaged');
    expect(reason(syntheticWoff2().subarray(0, 60))).toBe('damaged');
    expect(reason(syntheticTtf({ omit: 'OS/2' }))).toBe('damaged');
  });
});

describe('added fonts in app data', () => {
  it('copies the file, remembers it across restarts and leaves the original alone', () => {
    const data = syntheticTtf();
    const source = put('Example.ttf', data);
    const result = new FontStore(dataDir).addFiles([source], 'file');
    expect(result).toEqual({ added: ['Example Grotesk'], already: [], problems: [] });
    expect(fs.readFileSync(source).equals(data)).toBe(true);

    const reopened = new FontStore(dataDir);
    expect(reopened.list()).toMatchObject([{ id: 'added-example-grotesk', missing: false, italic: false }]);
    const [font] = reopened.usable();
    expect(path.dirname(font.faces[0].path)).toBe(path.join(dataDir, 'fonts'));
    const registry = JSON.parse(fs.readFileSync(path.join(dataDir, 'fonts', 'index.json'), 'utf8'));
    expect(registry.faces[0]).toMatchObject({ source: { kind: 'file', label: 'Example.ttf' }, weight: 400 });
    expect(JSON.stringify(registry)).not.toContain(downloads);
  });

  it('does not add the same file twice and gathers the faces of one family', () => {
    const store = new FontStore(dataDir);
    const regular = put('a.ttf', syntheticTtf());
    store.addFiles([regular], 'file');
    expect(store.addFiles([regular], 'file')).toEqual({ added: [], already: ['Example Grotesk'], problems: [] });
    store.addFiles([put('b.ttf', syntheticTtf({ italic: true }))], 'file');
    expect(store.list()).toHaveLength(1);
    expect(store.usable()[0].faces).toHaveLength(2);
    expect(store.list()[0].italic).toBe(true);
  });

  it.each([
    ['regular first', ['regular.ttf', 'condensed.ttf']],
    ['condensed first', ['condensed.ttf', 'regular.ttf']],
  ])('keeps the normal width over a condensed one: %s', (_name, order) => {
    const files: Record<string, string> = {
      'regular.ttf': put('regular.ttf', syntheticTtf()),
      'condensed.ttf': put('condensed.ttf', syntheticTtf({ width: 3 })),
    };
    const store = new FontStore(dataDir);
    const result = store.addFiles(order.map((name) => files[name]), 'computer');
    expect(result).toEqual({ added: ['Example Grotesk'], already: [], problems: [] });
    const { faces } = store.usable()[0];
    expect(faces).toHaveLength(1);
    expect(fs.readFileSync(faces[0].path).equals(fs.readFileSync(files['regular.ttf']))).toBe(true);
    // The kept copy and the list, nothing else.
    expect(fs.readdirSync(path.join(dataDir, 'fonts'))).toHaveLength(2);
  });

  it('reads a missing width as normal', () => {
    expect(readFontFile(syntheticTtf({ width: 0 })).width).toBe(5);
  });

  it('adds the good files and explains each refused one', () => {
    const result = new FontStore(dataDir).addFiles(
      [
        put('good.ttf', syntheticTtf()),
        put('locked.ttf', syntheticTtf({ family: 'Locked', fsType: 2 })),
        put('broken.ttf', Buffer.from('nope')),
        path.join(downloads, 'gone.ttf'),
      ],
      'file',
    );
    expect(result.added).toEqual(['Example Grotesk']);
    expect(result.problems).toHaveLength(3);
    expect(result.problems[0]).toContain('does not allow it');
  });

  it('leaves a damaged list untouched', () => {
    fs.mkdirSync(path.join(dataDir, 'fonts'), { recursive: true });
    const index = path.join(dataDir, 'fonts', 'index.json');
    fs.writeFileSync(index, '{ torn');
    const store = new FontStore(dataDir);
    expect(store.list()).toEqual([]);
    expect(() => store.addFiles([put('a.ttf', syntheticTtf())], 'file')).toThrow(/changed nothing/);
    expect(fs.readFileSync(index, 'utf8')).toBe('{ torn');
  });

  it('removes only its own copies', () => {
    const store = new FontStore(dataDir);
    const source = put('a.ttf', syntheticTtf());
    store.addFiles([source], 'file');
    expect(store.remove('added-example-grotesk')).toBe(true);
    expect(store.list()).toEqual([]);
    expect(fs.readdirSync(path.join(dataDir, 'fonts'))).toEqual(['index.json']);
    expect(fs.existsSync(source)).toBe(true);
  });

  it('keeps ids apart for names outside Latin letters', () => {
    expect(addedFontId('Żółć Sans')).toBe('added-zolc-sans');
    expect(addedFontId('明朝')).toMatch(/^added-font-[0-9a-f]{8}$/);
    // A portfolio must be able to save every id, however long the family name is.
    expect(isValidLayoutId(addedFontId('Very Long Family Name '.repeat(9) + '明朝'))).toBe(true);
    expect(addedFontId('明朝')).not.toBe(addedFontId('宋体'));
  });
});

describe('a portfolio using an added font', () => {
  const deck = buildAllVariantsFixtureDeck();
  const id = 'added-example-grotesk' as const;

  const storeWithFont = (): FontStore => {
    const store = new FontStore(dataDir);
    store.addFiles([put('a.ttf', syntheticTtf())], 'file');
    return store;
  };

  it('resolves the choice and embeds the whole file in the page', () => {
    const store = storeWithFont();
    const look = resolveThemeChoice({ theme: 'gallery', titleFont: id, bodyFont: id }, {}, store.list());
    expect([look.titleFont, look.bodyFont, look.problems]).toEqual([id, id, []]);

    const { html, warnings } = renderDeck(
      { ...deck, fonts: { title: id, body: id } },
      { addedFonts: store.usable() },
    );
    expect(html).toContain("font-family: 'teka-added-example-grotesk';");
    expect(html).toContain(`data:font/ttf;base64,${syntheticTtf().toString('base64')}`);
    expect(html).toContain("font-family: 'teka-added-example-grotesk', 'Inter', sans-serif");
    expect(html).toContain('font-synthesis: none');
    expect(warnings.filter((w) => w.kind === 'theme-fallback')).toEqual([]);
  });

  it('falls back to the theme font and says so when the file has gone', () => {
    const store = storeWithFont();
    const stale = store.usable();
    fs.rmSync(stale[0].faces[0].path);

    expect(store.list()[0].missing).toBe(true);
    expect(store.usable()).toEqual([]);
    const look = resolveThemeChoice({ theme: 'gallery', titleFont: id }, {}, store.list());
    expect(look.titleFont).toBe('newsreader');
    expect(look.problems[0]).toContain('“Example Grotesk” is not on this computer');

    // Even a list read before the file went renders, with Inter and a warning.
    const rendered = renderDeck({ ...deck, fonts: { title: id, body: 'inter' } }, { addedFonts: stale });
    expect(rendered.html).not.toContain('teka-added-');
    expect(rendered.warnings.some((w) => w.kind === 'theme-fallback')).toBe(true);
  });

  it('names a font this computer never had', () => {
    const look = resolveThemeChoice({ bodyFont: 'added-eb-garamond' });
    expect(look.bodyFont).toBe('inter');
    expect(look.problems[0]).toContain('“Eb Garamond”');
  });

  it('embeds only needed faces for a large multi-face added family and supports fontFaces: all', () => {
    const weights = [100, 200, 300, 400, 500, 600, 700, 800, 900];
    const padSize = 1024 * 1024; // 1 MiB per face -> 18 MiB family across 18 faces
    const pad = Buffer.alloc(padSize, 0x41);
    const facesDir = path.join(root, 'big-font');
    fs.mkdirSync(facesDir);
    const faces = weights.flatMap((weight) =>
      [false, true].map((italic) => {
        const filePath = path.join(facesDir, `big-${weight}${italic ? 'i' : ''}.ttf`);
        fs.writeFileSync(filePath, Buffer.concat([syntheticTtf({ weight, italic }), pad]));
        return {
          path: filePath,
          weight,
          italic,
          format: 'ttf' as const,
          sha256: `${weight}-${italic ? 'i' : 'n'}`,
        };
      }),
    );
    const bigFont = {
      id: 'added-big-family' as const,
      name: 'Big Family',
      family: 'teka-added-big-family',
      generic: 'sans-serif' as const,
      italic: true,
      missing: false,
      faces,
    };

    // Intro-only deck (no italic non-intro titles): only 1 regular 400 normal face embedded.
    const introOnlyDeck = {
      ...deck,
      slides: deck.slides.filter((s) => s.kind === 'intro'),
      fonts: { title: bigFont.id, body: bigFont.id },
    };
    const introRendered = renderDeck(introOnlyDeck, { addedFonts: [bigFont] });
    const introMatches = introRendered.html.match(/font-family: 'teka-added-big-family';/g) ?? [];
    expect(introMatches).toHaveLength(1);
    expect(introRendered.html.length).toBeLessThan(4 * 1024 * 1024);

    // Full deck with non-intro titles: regular 400 normal + 400 italic (2 faces), still far under 18 MiB.
    const fullRendered = renderDeck(
      { ...deck, fonts: { title: bigFont.id, body: bigFont.id } },
      { addedFonts: [bigFont] },
    );
    const fullMatches = fullRendered.html.match(/font-family: 'teka-added-big-family';/g) ?? [];
    expect(fullMatches).toHaveLength(2);
    expect(fullRendered.html.length).toBeLessThan(4 * 1024 * 1024);

    // Explicit fontFaces: 'all' embeds every face (completeness escape hatch).
    const allRendered = renderDeck(
      { ...introOnlyDeck, slides: introOnlyDeck.slides.slice(0, 1) },
      { addedFonts: [bigFont], fontFaces: 'all' },
    );
    const allMatches = allRendered.html.match(/font-family: 'teka-added-big-family';/g) ?? [];
    expect(allMatches).toHaveLength(18);
  });

  it('selects the nearest regular face when weight 400 is absent', () => {
    const mkFace = (weight: number, italic = false) => ({
      path: `/fake/${weight}${italic ? 'i' : ''}.ttf`,
      weight,
      italic,
      format: 'ttf' as const,
      sha256: `${weight}-${italic}`,
    });
    const base = {
      id: 'added-nearest' as const,
      name: 'Nearest',
      family: 'teka-added-nearest',
      generic: 'sans-serif' as const,
      italic: false,
      missing: false,
    };
    // Tie between 300 and 500 -> prefers heavier (>= 400), i.e. 500.
    expect(
      selectAddedFontFaces({ ...base, faces: [mkFace(300), mkFace(500), mkFace(700)] }).map(
        (f) => f.weight,
      ),
    ).toEqual([500]);
    // 300 is strictly closer to 400 than 700.
    expect(
      selectAddedFontFaces({ ...base, faces: [mkFace(300), mkFace(700)] }).map((f) => f.weight),
    ).toEqual([300]);
  });
});

describe('fonts installed on this computer', () => {
  it('reads the system list and keeps only files TEKA can copy', async () => {
    const fonts = await listComputerFonts({
      platform: 'linux',
      fcList: async () =>
        '/x/b.ttf\tBeta,Beta Regular\n/x/a.otf\tAlpha\n/x/a-bold.otf\tAlpha\n/x/c.ttc\tCollection\n',
    });
    expect(fonts).toEqual([
      { family: 'Alpha', files: ['/x/a-bold.otf', '/x/a.otf'] },
      { family: 'Beta', files: ['/x/b.ttf'] },
    ]);
  });

  it('looks in font folders when the system cannot list them', async () => {
    fs.mkdirSync(path.join(downloads, 'nested'));
    const file = put(path.join('nested', 'a.ttf'), syntheticTtf());
    put('broken.ttf', Buffer.from('nope'));
    for (const platform of ['linux', 'darwin'] as const) {
      const fonts = await listComputerFonts({
        platform,
        dirs: [downloads, path.join(root, 'absent')],
        fcList: async () => null,
      });
      expect(fonts).toEqual([{ family: 'Example Grotesk', files: [file] }]);
    }
  });
});

describe('added fonts stay on this computer', () => {
  it('are not known to the website kit', () => {
    for (const dir of ['src/core/website', 'src/electron/website']) {
      for (const name of fs.readdirSync(path.resolve(dir))) {
        const source = fs.readFileSync(path.resolve(dir, name), 'utf8');
        expect(source, name).not.toMatch(/core\/fonts|FontStore|addedFonts/);
      }
    }
  });
});
