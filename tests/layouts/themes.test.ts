import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { getBundledFontFaceCss } from '../../src/core/layouts/loader';
import { renderDeck } from '../../src/core/layouts/renderer';
import { resolveSettings } from '../../src/core/portfolio/resolve';
import { createDefaultMaster, parseMaster, serializeMaster } from '../../src/core/portfolio/schema';
import {
  PORTFOLIO_FONTS,
  PORTFOLIO_THEMES,
  resolveThemeChoice,
} from '../../src/shared/portfolio-themes';
import { buildAllVariantsFixtureDeck } from './fixtures';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-themes-'));
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

const families = (html: string): string[] =>
  [...new Set([...html.matchAll(/@font-face \{\s*font-family: '([^']+)'/g)].map((m) => m[1]))];

describe('portfolio theme choice', () => {
  it('starts a new portfolio on Gallery: Newsreader titles, Inter body', () => {
    const look = resolveThemeChoice(createDefaultMaster().settings);
    expect([look.theme.id, look.titleFont, look.bodyFont]).toEqual(['gallery', 'newsreader', 'inter']);
  });

  it('keeps a portfolio saved without a theme all Inter and adds nothing on save', () => {
    const raw = {
      schema: 1,
      order: [],
      excludedShots: [],
      intro: { heading: '', body: '', contact: '' },
      settings: {},
    };
    const parsed = parseMaster(raw);
    if (!parsed.ok) throw new Error('expected a readable master');
    const look = resolveThemeChoice(parsed.value.settings);
    expect([look.titleFont, look.bodyFont]).toEqual(['inter', 'inter']);
    expect(serializeMaster(parsed.value, parsed.raw).settings).toEqual({});
  });

  it('saves and reads theme and fonts, including names it does not know', () => {
    const master = createDefaultMaster();
    master.settings = { theme: 'from-later', titleFont: 'work-sans', bodyFont: 'inter' };
    const parsed = parseMaster(serializeMaster(master));
    expect(parsed.ok && parsed.value.settings).toEqual(master.settings);
  });

  it('lets a version replace the theme, or one font', () => {
    const master = { theme: 'gallery', bodyFont: 'work-sans' };
    expect(resolveThemeChoice(master, { titleFont: 'inter' })).toMatchObject({
      titleFont: 'inter',
      bodyFont: 'work-sans',
    });
    expect(resolveThemeChoice(master, { theme: 'catalogue' })).toMatchObject({
      titleFont: 'source-serif-4',
      bodyFont: 'source-serif-4',
    });
  });

  it('falls back and says so for an unknown theme or font', () => {
    const look = resolveThemeChoice({ theme: 'nope', titleFont: 'nope' });
    expect([look.theme.id, look.titleFont]).toEqual(['classic', 'inter']);
    expect(look.problems).toHaveLength(2);
  });

  it('uses the theme page colour only until a colour is chosen', () => {
    expect(resolveSettings({ master: { theme: 'catalogue' } }).background.value).toBe('#F7F6F3');
    expect(
      resolveSettings({ master: { theme: 'catalogue', background: '#111111' } }).background.value,
    ).toBe('#111111');
  });
});

describe('theme fonts in the exported document', () => {
  const deck = buildAllVariantsFixtureDeck();

  it('renders a deck without fonts exactly like Inter throughout', () => {
    const legacy = renderDeck(deck).html;
    expect(renderDeck({ ...deck, fonts: { title: 'inter', body: 'inter' } }).html).toBe(legacy);
    expect(families(legacy)).toEqual(['Inter']);
    expect(legacy).not.toContain(':is(h1, h2, h3)');
  });

  it('embeds the title and body fonts of every theme', () => {
    for (const theme of PORTFOLIO_THEMES) {
      const { html } = renderDeck({
        ...deck,
        fonts: { title: theme.titleFont, body: theme.bodyFont },
      });
      const name = (id: string) => PORTFOLIO_FONTS.find((f) => f.id === id)!.name;
      expect(families(html).sort()).toEqual(
        [...new Set([name(theme.titleFont), name(theme.bodyFont)])].sort(),
      );
      expect(html).toContain(`font-family: '${name(theme.bodyFont)}', `);
    }
  });

  it('carries Polish-capable faces for every bundled font', () => {
    for (const font of PORTFOLIO_FONTS) {
      const css = getBundledFontFaceCss(undefined, [font.id]);
      expect(css).toContain(`font-family: '${font.name}'`);
      expect(css).toContain('U+0100-02BA');
    }
  });

  it('sets titles upright when the font has no italic', () => {
    const { html } = renderDeck({ ...deck, fonts: { title: 'work-sans', body: 'work-sans' } });
    expect(html).toContain("font-family: 'Work Sans', sans-serif;\n  font-style: normal;");
  });

  it('uses Inter and warns when a bundled font file is missing', () => {
    const dir = path.join(temp, 'layouts');
    fs.cpSync(path.resolve('resources', 'layouts'), dir, { recursive: true });
    fs.rmSync(path.join(dir, '_fonts', 'work-sans-latin-ext-400-normal.woff2'));
    const rendered = renderDeck(
      { ...deck, fonts: { title: 'work-sans', body: 'inter' } },
      { builtInDir: dir },
    );
    expect(families(rendered.html)).toEqual(['Inter']);
    expect(rendered.warnings.some((w) => w.kind === 'theme-fallback')).toBe(true);
  });

  it('embeds only used bundled faces while preserving Polish Latin-Ext ranges', () => {
    const faceDescriptors = (html: string, family: string): string[] => {
      const re = new RegExp(
        `@font-face \\{\\s*font-family: '${family}';\\s*font-style: ([^;]+);\\s*font-weight: ([^;]+);`,
        'g',
      );
      return [...new Set([...html.matchAll(re)].map((m) => `${m[2]}:${m[1]}`))].sort();
    };

    const gallery = renderDeck({ ...deck, fonts: { title: 'newsreader', body: 'inter' } }).html;
    expect(faceDescriptors(gallery, 'Newsreader')).toEqual(['400:italic', '400:normal']);
    expect(faceDescriptors(gallery, 'Inter')).toEqual(['400:normal']);
    expect(gallery).toContain('U+0100-02BA');

    const workSans = renderDeck({ ...deck, fonts: { title: 'work-sans', body: 'work-sans' } }).html;
    expect(faceDescriptors(workSans, 'Work Sans')).toEqual(['400:normal']);
    expect(workSans).toContain('U+0100-02BA');
  });
});
