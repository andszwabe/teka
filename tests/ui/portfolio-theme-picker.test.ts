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

  it('drops own fonts when a theme is picked', () => {
    const next = withThemeChoice(
      { settings: { titleFont: 'work-sans', showTitle: false } },
      { theme: 'catalogue', titleFont: undefined, bodyFont: undefined },
    );
    expect(next.settings).toEqual({ theme: 'catalogue', showTitle: false });
  });
});
