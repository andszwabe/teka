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
    expect(builtIns.opener.manifest.variants).toEqual([
      'photo-right',
      'text-only',
      'intro',
      'photo-only',
    ]);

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
    expect(rendered.html).toContain('>Study II, 2026 · Oil on linen · 85 × 68 cm<');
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

describe('Editorial page geometry and typography', () => {
  const builtIns = loadBuiltInLayouts();
  const fixture = (id: string, format: '16:9' | 'a4-landscape' = '16:9') =>
    structuredClone(buildAllVariantsFixtureDeck(format).slides.find((s) => s.id === id)!);

  // The layout engine is not available here, so this mirrors the CSS formula checked below.
  function pairBoxes(r0: number, r1: number) {
    const height = Math.min(641, 1166 / (r0 + r1));
    return {
      height,
      first: { left: 49, width: height * r0 },
      second: { left: 1231 - height * r1, width: height * r1 },
    };
  }

  it.each([
    [0.8, 0.8],
    [0.8, 1.25],
    [1.6, 0.8],
    [0.1, 0.1],
    [10, 10],
  ])('keeps a %s + %s pair on the page, flush and clear of its captions', (r0, r1) => {
    const { height, first, second } = pairBoxes(r0, r1);
    expect(second.left - (first.left + first.width)).toBeGreaterThanOrEqual(16 - 1e-9);
    expect(second.left + second.width).toBeCloseTo(1231, 6);
    // Gap plus three caption lines at 12px.
    expect(24 + height + 8 + 12 * 3.9).toBeLessThanOrEqual(720);

    const slide = fixture('sl_pair_equal_height_none');
    slide.images[0].ratio = r0;
    slide.images[1].ratio = r1;
    const { html } = renderSlide(slide);
    expect(html).toContain(`--teka-img-0-ratio:${r0};--teka-img-1-ratio:${r1}`);
  });

  it('encodes the pair formula, shared top, flush edges and caption gap in CSS', () => {
    const css = builtIns.pair.style;
    expect(css).toContain('calc(641 * var(--slide-uy))');
    expect(css).toContain('calc(1166 * var(--slide-ux) / (');
    expect(css).toContain('top: calc(24 * var(--slide-uy));');
    expect(css).toContain('left: calc(49 * var(--slide-ux));');
    expect(css).toContain('right: calc(49 * var(--slide-ux));');
    expect(css).toContain('height: var(--teka-pair-height);');
    expect(css).toContain('margin-top: 8px;');
    expect(css).toContain('max-height: calc(var(--slide-caption-size) * 3.9);');
    expect(css).toContain('-webkit-line-clamp: 3;');
  });

  it('never gives a pair a header', () => {
    const { html } = renderSlide(fixture('sl_pair_equal_height_s_pl'));
    expect(html).not.toContain('<header');
    expect(html).not.toContain('<h2');
    expect(html).not.toContain('Dwie prace');
  });

  it('keeps shared artwork text in the first pair caption', () => {
    const slide = fixture('sl_pair_equal_height_none');
    slide.text = { title: 'Shared title', description: 'Shared note.' };
    slide.images.forEach((image) => delete image.title);
    const { html } = renderSlide(slide);
    expect(html).toContain('>Shared title, 2025 · Oil on linen · 90 × 68 cm<');
    expect(html).toContain('>Shared note.<');
    expect(html.match(/Shared title/g)).toHaveLength(1);
  });

  it('puts captions inline, directly after their photo, inside a photo-wide figure', () => {
    for (const id of ['sl_pair_equal_height_none', 'sl_wide_text_below_s']) {
      expect(renderSlide(fixture(id)).html).toMatch(/<img [^>]+>\s*<figcaption /);
    }
    expect(renderSlide(fixture('sl_wide_text_below_s')).html).toContain(
      '>North Wall Installation, 2026 · Mixed media · 120 × 210 cm<',
    );
    expect(builtIns.wide.style).not.toMatch(/text-align: (right|center)/);
  });

  it('uses 14px body text for every tier and 13px on A4', () => {
    for (const slide of buildAllVariantsFixtureDeck('16:9').slides) {
      expect(renderSlide(slide).bodySizePx).toBe(14);
    }
    for (const slide of buildAllVariantsFixtureDeck('a4-landscape').slides) {
      expect(renderSlide(slide).bodySizePx).toBe(13);
    }
  });

  it('renders the intro variant at 13px with an upright name and contact', () => {
    const slide = { ...fixture('sl_opener_photo_right_s'), variant: 'intro' };
    const rendered = renderSlide(slide);
    expect(rendered.variant).toBe('intro');
    expect(rendered.bodySizePx).toBe(13);
    expect(rendered.warnings).toEqual([]);
    expect(rendered.html).toContain('teka-opener--intro');
    expect(rendered.html).toContain('teka-opener__contact');
    expect(rendered.html).toContain('<img ');
  });

  it('renders photo-only with a photo and caption but no text column', () => {
    const slide = { ...fixture('sl_opener_photo_right_m'), variant: 'photo-only' };
    const rendered = renderSlide(slide);
    expect(rendered.variant).toBe('photo-only');
    expect(rendered.html).not.toContain('teka-opener__text');
    expect(rendered.html).toContain('<img ');
    expect(rendered.html).toContain('>Untitled Study, 2026 · Oil on linen · 80 × 60 cm<');
    expect(validateLayout(builtIns.opener).valid).toBe(true);
  });

  it('centres a single vertical photo-only slide, and no other', () => {
    const render = (variant: string, ratio: number) => {
      const slide = { ...fixture('sl_opener_photo_right_m'), variant };
      slide.images[0] = { ...slide.images[0], ratio };
      return renderSlide(slide).html;
    };
    expect(render('photo-only', 0.8)).toContain('teka-opener__media--vertical');
    expect(render('photo-only', 1)).not.toContain('teka-opener__media--vertical');
    expect(render('photo-only', 1.5)).not.toContain('teka-opener__media--vertical');
    expect(builtIns.opener.style).toMatch(
      /--photo-only \.teka-opener__media--vertical \{\s*left: 0;\s*right: 0;\s*margin-left: auto;\s*margin-right: auto;/,
    );
  });

  it('sets captions to 12px on 16:9 and 11px on A4', () => {
    for (const [format, size] of [['16:9', '12px'], ['a4-landscape', '11px']] as const) {
      const { html } = renderDeck(buildAllVariantsFixtureDeck(format), { fontMode: 'none' });
      expect(html).toContain(`--slide-caption-size: ${size};`);
    }
  });

  it('shows the year upright and the artwork details as the first body line', () => {
    const slide = fixture('sl_opener_photo_right_m');
    slide.text = { title: 'Study', year: '2026', meta: 'Oil on linen', description: 'Body.' };
    slide.images[0] = { ...slide.images[0], title: undefined, description: undefined };
    slide.images[0].caption = '2026, Oil on linen';
    const { html } = renderSlide(slide);
    expect(html).toContain('<span class="teka-opener__year">(2026)</span>');
    expect(html).toMatch(/teka-opener__body">\s*<p class="teka-opener__meta">Oil on linen<\/p>/);
    expect(html).not.toContain('<figcaption');

    slide.images[0].caption = 'Detail of the lower edge';
    const captioned = renderSlide(slide).html;
    expect(captioned).toContain('teka-opener__media--captioned');
    expect(captioned).toContain('>Detail of the lower edge<');
  });

  it('splits paragraphs on blank lines only and preserves single line breaks', () => {
    const slide = fixture('sl_opener_text_only_l');
    slide.text = { description: 'First line\nsecond line\n\nNext paragraph' };
    const { html } = renderSlide(slide);
    expect(html).toContain('<p>First line\nsecond line</p>');
    expect(html).toContain('<p>Next paragraph</p>');
    expect(builtIns.opener.style).toContain('white-space: pre-line;');
  });

  it('uses two columns on continuation pages only and strips full-bleed bare', () => {
    expect(builtIns.opener.style).toContain(
      '.teka-opener--text-only.teka-opener--kind-continuation .teka-opener__body',
    );
    const slide = fixture('sl_wide_full_bleed_none');
    slide.text = { title: 'Hidden title', description: 'Hidden text' };
    slide.images[0] = { ...slide.images[0], caption: 'Hidden caption', showCaption: true };
    const { html } = renderSlide(slide);
    expect(html).not.toContain('<figcaption');
    expect(html).not.toContain('Hidden title');
    expect(html).not.toContain('Hidden text');
    expect(html).not.toContain('Hidden caption');
  });
});
