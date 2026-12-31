import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PortfolioMaster, PortfolioSnapshot, PortfolioVersion } from '../../src/shared/ipc';
import type { ThemeChoiceSettings } from '../../src/shared/portfolio-themes';

// The module is JSX, which this type check does not read, so its shape is named here.
interface Input {
  snapshot: PortfolioSnapshot;
  master: PortfolioMaster;
  version?: PortfolioVersion;
  order: string[];
}
type ThemeSampleFn = (input: Input) => {
  intro: { photo: string | null };
  artwork: { title: string; photo: string };
} | null;

const shot = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  order: null,
  isCover: false,
  width: 800,
  height: 1000,
  ratio: 0.8,
  orientation: 'vertical',
  variant: null,
  title: null,
  description: null,
  caption: null,
  imageKey: `img_${id}`,
  ...extra,
});

const work = (id: string, shots = [shot(`${id}-a`)]) => ({
  id,
  projectIds: [],
  title: `Work ${id}`,
  creators: ['Marcel Broodthaers'],
  year: '1968',
  medium: 'Oil on canvas',
  dimensions: null,
  caption: null,
  description: 'A short note.',
  shots,
});

const input = (works = [work('one'), work('two')], extra: Record<string, unknown> = {}): Input =>
  ({
    snapshot: {
      schema: 1,
      artist: { name: 'Marcel Broodthaers', bio: null, contact: null },
      projects: [],
      works,
    },
    master: {
      schema: 1,
      order: [],
      excludedShots: [],
      intro: { heading: '', body: '', contact: '' },
      settings: {},
    },
    order: works.map((w) => w.id),
    ...extra,
  }) as Input;

const version = (extra: Record<string, unknown>) =>
  ({
    schema: 1,
    id: 'v',
    name: 'V',
    selection: { mode: 'follow', ids: [] },
    hiddenShots: [],
    settings: {},
    slides: {},
    shots: {},
    ...extra,
  }) as Input['version'];

describe('portfolio theme preview', () => {
  let server: ViteDevServer;
  let themeSample: ThemeSampleFn;
  let ThemePicker: React.FC<Record<string, unknown>>;

  beforeAll(async () => {
    server = await createServer({
      root: path.resolve(__dirname, '..', '..'),
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    ({ themeSample } = (await server.ssrLoadModule(
      '/src/renderer/portfolio/ThemePreview.tsx',
    )) as { themeSample: ThemeSampleFn });
    ({ ThemePicker } = (await server.ssrLoadModule(
      '/src/renderer/portfolio/ThemePicker.tsx',
    )) as { ThemePicker: React.FC<Record<string, unknown>> });
  });

  afterAll(async () => {
    await server?.close();
  });

  const render = (
    sample: unknown,
    master: ThemeChoiceSettings = { theme: 'gallery' },
    readOnly = false,
  ) =>
    renderToStaticMarkup(
      React.createElement(ThemePicker, { master, readOnly, sample, onChange: () => undefined }),
    );

  const count = (html: string, text: string) => html.split(text).length - 1;

  it('draws a first slide and an artwork slide from own work in all four themes', () => {
    const html = render(themeSample(input()));
    expect(count(html, 'data-testid="theme-preview-intro"')).toBe(4);
    expect(count(html, 'data-testid="theme-preview-artwork"')).toBe(4);
    expect(count(html, 'img_one-a')).toBe(4);
    expect(html).toContain('Marcel Broodthaers');
    expect(html).toContain('Work one');
    expect(html).toContain('1968, Oil on canvas');
    for (const font of ['Inter', 'Newsreader', 'Source Serif 4', 'Work Sans']) {
      expect(html).toContain(`&#x27;${font}&#x27;`);
    }
    expect(html).toContain('background-color:#F7F6F3');
    expect(html).not.toContain('Body text');
  });

  it('keeps a chosen background and picks readable text for it', () => {
    const data = input();
    data.master.settings.background = '#111111';
    const html = render(themeSample(data));
    expect(html).not.toContain('background-color:#F7F6F3');
    expect(html).toContain('background-color:#111111;color:#FFFFFF');
  });

  it('keeps the selected and read-only states', () => {
    const html = render(themeSample(input()), { theme: 'studio' }, true);
    expect(html).toContain('data-testid="portfolio-theme-studio" aria-pressed="true" disabled=""');
    expect(count(html, 'disabled="" class="flex flex-col items-center')).toBe(4);
  });

  it('falls back to sample words without usable own work', () => {
    for (const data of [input([]), input([work('bare', [])])]) {
      expect(themeSample(data)).toBeNull();
    }
    expect(themeSample(input([work('lost', [shot('x', { imageKey: '' })])]))).toBeNull();
    const html = render(null);
    expect(count(html, 'Body text')).toBe(4);
    expect(html).not.toContain('<img');
  });

  it('passes over a work whose photo path is missing', () => {
    const sample = themeSample(input([work('lost', [shot('x', { imageKey: '' })]), work('two')]));
    expect(sample?.artwork.title).toBe('Work two');
  });

  it('follows what is left out, hidden, chosen and ordered', () => {
    const works = [work('one'), work('two'), work('three')];
    const title = (data: Input) => themeSample(data)?.artwork.title;

    const leftOut = input(works);
    leftOut.master.excludedWorks = ['one'];
    expect(title(leftOut)).toBe('Work two');

    const hidden = input(works, { version: version({ hiddenShots: ['one-a'] }) });
    expect(title(hidden)).toBe('Work two');

    const chosen = version({ selection: { mode: 'chosen', ids: ['two', 'three'] } });
    expect(title(input(works, { version: chosen }))).toBe('Work two');

    const ordered = version({ order: ['three', 'one', 'two'] });
    expect(title(input(works, { version: ordered }))).toBe('Work three');
  });

  it('uses the first slide photo there and another photo for the artwork', () => {
    const data = input();
    data.master.intro.shotId = 'one-a';
    const sample = themeSample(data);
    expect(sample?.intro.photo).toContain('img_one-a');
    expect(sample?.artwork.photo).toContain('img_two-a');

    const cleared = themeSample({ ...data, version: version({ intro: { shotId: null } }) });
    expect(cleared?.intro.photo).toBeNull();
  });

  it('draws only one work however large the portfolio is', () => {
    const works = Array.from({ length: 5000 }, (_, i) => work(`w${i}`));
    const html = render(themeSample(input(works)));
    expect(count(html, '<img')).toBe(4);
    expect(count(html, 'loading="lazy"')).toBe(4);
  });
});
