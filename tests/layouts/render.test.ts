import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_LAYOUT_ROLES,
  customizeLayout,
  discoverCustomLayouts,
  loadBuiltInLayouts,
  renderDeck,
  renderSlide,
  validateLayout,
} from '../../src/core/layouts';
import { POLISH_SAMPLE_CHARS, buildAllVariantsFixtureDeck } from './fixtures';

describe('Layouts rendering, determinism, Polish support, and snapshots', () => {
  it('loads and validates all three built-in Layouts', () => {
    const builtIns = loadBuiltInLayouts();
    expect(Object.keys(builtIns).sort()).toEqual([...BUILT_IN_LAYOUT_ROLES].sort());

    expect(builtIns.opener.manifest.name).toBe('Text + photo');
    expect(builtIns.opener.manifest.variants).toEqual(['photo-right', 'text-only']);

    expect(builtIns.pair.manifest.name).toBe('Two photos');
    expect(builtIns.pair.manifest.variants).toEqual(['equal-height']);

    expect(builtIns.wide.manifest.name).toBe('One wide photo');
    expect(builtIns.wide.manifest.variants).toEqual(['text-below', 'text-left', 'full-bleed']);

    for (const role of BUILT_IN_LAYOUT_ROLES) {
      expect(builtIns[role].readme).toBeTruthy();
      expect(validateLayout(builtIns[role]).valid).toBe(true);
    }
  });

  it('produces byte-identical HTML across repeated renders (no timestamps or randomness)', () => {
    const deckA = buildAllVariantsFixtureDeck('16:9');
    const deckB = buildAllVariantsFixtureDeck('16:9');
    const first = renderDeck(deckA, { fontMode: 'inline', mode: 'export' });
    const second = renderDeck(deckB, { fontMode: 'inline', mode: 'export' });

    expect(Buffer.from(first.html, 'utf8').equals(Buffer.from(second.html, 'utf8'))).toBe(true);
    expect(first.warnings).toEqual([]);
  });

  it('embeds bundled Polish-capable Inter WOFF2 font and preserves all Polish diacritics', () => {
    const deck = buildAllVariantsFixtureDeck('a4-landscape');
    const rendered = renderDeck(deck, { fontMode: 'inline', mode: 'export' });

    expect(rendered.html).toContain("font-family: 'Inter'");
    expect(rendered.html).toContain('data:font/woff2;base64,');
    expect(rendered.html).toContain('U+0100-02BA');
    expect(rendered.html).toContain(POLISH_SAMPLE_CHARS);
    expect(rendered.html).toContain('Zażółć gęślą jaźń');
    expect(rendered.html).toContain('size: 297mm 210mm;');
    expect(rendered.html).toContain('width: 1122px;');
    expect(rendered.html).toContain('height: 793px;');
  });

  it('respects showTitle, showDescription, and showCaption flags on images', () => {
    const deck = buildAllVariantsFixtureDeck('16:9');
    const pairSlide = structuredClone(deck.slides.find((s) => s.id === 'sl_pair_equal_height_none')!);
    pairSlide.images[0].showTitle = false;
    pairSlide.images[0].showCaption = false;
    pairSlide.images[0].showDescription = false;

    const rendered = renderSlide(pairSlide);
    expect(rendered.html).not.toContain('>Study I<');
    expect(rendered.html).not.toContain('2025 · Oil on linen · 90 × 68 cm');
    expect(rendered.html).toContain('>Study II<');
    expect(rendered.html).toContain('2026 · Oil on linen · 85 × 68 cm');
  });

  it('copies a built-in Layout to .teka/layouts/, discovers it, and renders with it', () => {
    const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-vault-layouts-'));
    try {
      const custom = customizeLayout({
        vaultRoot,
        sourceRole: 'opener',
        newId: 'my-opener',
        newName: 'My Editorial Opener',
      });
      expect(custom.builtIn).toBe(false);
      expect(fs.existsSync(path.join(custom.dirPath, 'README.md'))).toBe(true);

      const discovered = discoverCustomLayouts(vaultRoot);
      expect(discovered).toHaveLength(1);
      expect(discovered[0].validation.valid).toBe(true);
      expect(discovered[0].layout?.manifest.name).toBe('My Editorial Opener');

      const deck = buildAllVariantsFixtureDeck('16:9');
      const slide = { ...deck.slides[0], layoutId: 'my-opener' };
      const rendered = renderSlide(slide, {
        customLayouts: discovered.flatMap((d) => (d.layout ? [d.layout] : [])),
      });
      expect(rendered.fallbackUsed).toBe(false);
      expect(rendered.layoutId).toBe('my-opener');
      expect(rendered.warnings).toEqual([]);
    } finally {
      fs.rmSync(vaultRoot, { recursive: true, force: true });
    }
  });

  it('matches snapshots for every Layout variant and text tier', () => {
    const deck = buildAllVariantsFixtureDeck('16:9');
    for (const slide of deck.slides) {
      const rendered = renderSlide(slide);
      expect(rendered.warnings).toEqual([]);
      expect(rendered.html).toMatchSnapshot(slide.id);
    }
  });

  it('matches full-deck HTML snapshot (without inline font payload)', () => {
    const deck = buildAllVariantsFixtureDeck('16:9');
    const rendered = renderDeck(deck, { fontMode: 'none', mode: 'export' });
    expect(rendered.html).toMatchSnapshot('full-deck-16x9');

    const a4 = renderDeck(buildAllVariantsFixtureDeck('a4-landscape'), {
      fontMode: 'none',
      mode: 'export',
    });
    expect(a4.html).toContain('data-format="a4-landscape"');
    expect(a4.html).toContain('--slide-margin: 42px;');
    expect(a4.html).toContain('--slide-gutter: 21px;');
  });
});
