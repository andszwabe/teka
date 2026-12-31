import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ThemeChoiceSettings } from '../../src/shared/portfolio-themes';

type Picker = React.FC<{
  master: ThemeChoiceSettings;
  version?: ThemeChoiceSettings;
  readOnly: boolean;
  onChange: (patch: ThemeChoiceSettings) => void;
}>;
type WithThemeChoice = (
  target: { settings: Record<string, unknown> },
  patch: ThemeChoiceSettings,
) => { settings: Record<string, unknown> };

describe('portfolio theme picker', () => {
  let server: ViteDevServer;
  let ThemePicker: Picker;
  let withThemeChoice: WithThemeChoice;

  beforeAll(async () => {
    server = await createServer({
      root: path.resolve(__dirname, '..', '..'),
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    ({ ThemePicker } = (await server.ssrLoadModule('/src/renderer/portfolio/ThemePicker.tsx')) as {
      ThemePicker: Picker;
    });
    ({ withThemeChoice } = (await server.ssrLoadModule(
      '/src/renderer/portfolio/version/model.ts',
    )) as { withThemeChoice: WithThemeChoice });
  });

  afterAll(async () => {
    await server?.close();
  });

  const render = (master: ThemeChoiceSettings, version?: ThemeChoiceSettings): string =>
    renderToStaticMarkup(
      React.createElement(ThemePicker, {
        master,
        version,
        readOnly: false,
        onChange: () => undefined,
      }),
    );

  it('shows every theme and which one is in use', () => {
    const html = render({ theme: 'gallery' });
    for (const name of ['Classic', 'Gallery', 'Catalogue', 'Studio']) expect(html).toContain(name);
    expect(html).toContain('data-testid="portfolio-theme-gallery" aria-pressed="true"');
    expect(html).toContain('From theme (Newsreader)');
    expect(html).not.toContain('Use Master');
  });

  it('offers a version its way back to Master', () => {
    const html = render({}, { theme: 'studio' });
    expect(html).toContain('data-testid="portfolio-version-theme-studio" aria-pressed="true"');
    expect(html).toContain('Use Master');
  });

  it('says where an inherited font comes from', () => {
    const inherited = render({ titleFont: 'work-sans' }, {});
    expect(inherited).toContain('From Master (Work Sans)');
    expect(inherited).toContain('From theme (');
    // A version with its own theme takes that theme's fonts, not Master's.
    expect(render({ titleFont: 'work-sans' }, { theme: 'studio' })).not.toContain('From Master');
    expect(render({ titleFont: 'work-sans' })).not.toContain('From Master');
  });

  it('lists added fonts apart from TEKA fonts and flags a missing one', () => {
    const html = renderToStaticMarkup(
      React.createElement(ThemePicker, {
        master: { titleFont: 'added-example-grotesk', bodyFont: 'added-gone-serif' },
        readOnly: false,
        onChange: () => undefined,
        addedFonts: [
          { id: 'added-example-grotesk', name: 'Example Grotesk', generic: 'sans-serif', italic: false, missing: false },
          { id: 'added-gone-serif', name: 'Gone Serif', generic: 'serif', italic: false, missing: true },
        ],
      } as React.ComponentProps<Picker>),
    );
    expect(html).toContain('<optgroup label="TEKA fonts">');
    expect(html).toContain('<option value="added-example-grotesk" selected="">Example Grotesk</option>');
    expect(html).not.toContain('<option value="added-gone-serif"');
    expect(html).toContain('Its file is missing');
    expect(html).toContain('“Gone Serif” is not on this computer');
    expect(html).toContain('Add font');
  });

  it('drops own fonts when a theme is picked', () => {
    const next = withThemeChoice(
      { settings: { titleFont: 'work-sans', showTitle: false } },
      { theme: 'catalogue', titleFont: undefined, bodyFont: undefined },
    );
    expect(next.settings).toEqual({ theme: 'catalogue', showTitle: false });
  });
});
