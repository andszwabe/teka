import { accentOnBackground, normalizeAccent, TITLE_MIN_CONTRAST } from '../../shared/accent';
import {
  FALLBACK_FONT_ID,
  findPortfolioFont,
  PORTFOLIO_FONTS,
  type BundledFontId,
  type PortfolioFont,
  type PortfolioFontId,
} from '../../shared/portfolio-themes';
import type { Deck, DeckSlide, DeckWarning, LayoutRole, PageFormat } from '../portfolio/types';
import {
  computeAutoForeground,
  computeMutedForeground,
  normalizeHexColor,
  resolveBodyFontSizePx,
} from './contrast';
import {
  getAddedFontFaceCss,
  getBundledFontFaceCss,
  isBundledFontAvailable,
  loadBuiltInLayouts,
  type FontFaceRequest,
} from './loader';
import {
  auditRenderedHtml,
  escapeHtmlText,
  renderTemplateSafe,
  validateImageSrc,
} from './security';
import {
  LayoutSecurityError,
  type LoadedLayout,
  type RenderDeckOptions,
  type RenderSlideOptions,
  type RenderedDeck,
  type RenderedSlide,
} from './types';
import { buildTemplateContext, validateLayout } from './validate';

const PORTFOLIO_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: file: thumb: teka-portfolio: 'self'; font-src data: 'self'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';";

/** An added font may lack some letters (Polish ones, say), so Inter stands behind it. */
function fontStack(font: PortfolioFont): string {
  if (font.family === undefined) return `'${font.name}', ${font.generic}`;
  return `'${font.family}', 'Inter', ${font.generic}`;
}

/** Empty for Inter throughout, so portfolios without a Theme render exactly as before. */
function buildTitleCss(title: PortfolioFont, body: PortfolioFont): string {
  const italic = title.italic;
  if (title.id === body.id && italic) return '';
  const upright = italic ? '' : '\n  font-style: normal;';
  return `.teka-deck .teka-slide :is(h1, h2, h3) {\n  font-family: ${fontStack(title)};${upright}\n}`;
}

function buildBaseCss(format: PageFormat, mode: 'export' | 'sheet', bodyFont: PortfolioFont): string {
  const isA4 = format === 'a4-landscape';
  const widthCss = isA4 ? '1122px' : '1280px';
  const heightCss = isA4 ? '793px' : '720px';
  const printWidth = isA4 ? '297mm' : '1280px';
  const printHeight = isA4 ? '210mm' : '720px';
  const marginCss = isA4 ? '42px' : '48px';
  const gutterCss = isA4 ? '21px' : '24px';
  const titleSizeCss = '34px';
  const introTitleSizeCss = '39px';
  const captionSizeCss = isA4 ? '11px' : '12px';
  // One unit of the 1280×720 reference page, per axis.
  const unitXCss = isA4 ? '0.8765625px' : '1px';
  const unitYCss = isA4 ? '1.1013889px' : '1px';

  const sheetBodyCss =
    mode === 'sheet'
      ? `
body {
  background: #e9e9e7;
  padding: 32px;
}
.teka-deck {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 32px;
}
.teka-slide {
  box-shadow: 0 2px 16px rgba(0, 0, 0, 0.14);
}
`
      : `
body {
  background: #ffffff;
  padding: 0;
}
.teka-deck {
  display: block;
}
`;

  return `
*, *::before, *::after {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  font-family: ${fontStack(bodyFont)};
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  color: #111111;
}
${sheetBodyCss}
.teka-slide {
  position: relative;
  width: ${widthCss};
  height: ${heightCss};
  overflow: hidden;
  background: var(--slide-bg, #FFFFFF);
  color: var(--slide-fg, #111111);
  --slide-margin: ${marginCss};
  --slide-gutter: ${gutterCss};
  --slide-title-size: ${titleSizeCss};
  --slide-caption-size: ${captionSizeCss};
  --slide-intro-title-size: ${introTitleSizeCss};
  --slide-ux: ${unitXCss};
  --slide-uy: ${unitYCss};
  page-break-after: always;
  break-after: page;
}
.teka-slide:last-child {
  page-break-after: auto;
  break-after: auto;
}
@page {
  size: ${printWidth} ${printHeight};
  margin: 0;
}
@media print {
  html, body {
    background: transparent !important;
    padding: 0 !important;
    margin: 0 !important;
  }
  .teka-deck {
    display: block !important;
    padding: 0 !important;
    gap: 0 !important;
  }
  .teka-slide {
    width: ${printWidth};
    height: ${printHeight};
    box-shadow: none !important;
    margin: 0 !important;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
}
`.trim();
}

function buildSlideStyleVars(
  slide: DeckSlide,
  background: string,
  foreground: string,
  mutedForeground: string,
  bodySizePx: number,
): string {
  const vars: string[] = [
    `--slide-bg:${background}`,
    `--slide-fg:${foreground}`,
    `--slide-fg-muted:${mutedForeground}`,
    `--slide-body-size:${bodySizePx}px`,
  ];
  slide.images.forEach((img, index) => {
    const safeRatio =
      Number.isFinite(img.ratio) && img.ratio > 0 ? Math.min(10, Math.max(0.1, img.ratio)) : 1;
    vars.push(`--teka-img-${index}-ratio:${Number(safeRatio.toFixed(4))}`);
  });
  return vars.join(';');
}

function resolveCandidateLayout(
  slide: DeckSlide,
  builtIns: Readonly<Record<LayoutRole, LoadedLayout>>,
  customLayouts: readonly LoadedLayout[],
): { layout: LoadedLayout; fallbackWarning: DeckWarning | null; isFallback: boolean } {
  const fallback = builtIns[slide.role];
  if (slide.layoutId === fallback.id) {
    return { layout: fallback, fallbackWarning: null, isFallback: false };
  }

  const requested = customLayouts.find((l) => l.id === slide.layoutId);
  if (!requested) {
    return {
      layout: fallback,
      isFallback: true,
      fallbackWarning: {
        kind: 'layout-fallback',
        slideId: slide.id,
        message: `Layout "${slide.layoutId}" could not be found, so TEKA used the built-in "${fallback.manifest.name}" Layout instead.`,
      },
    };
  }

  if (requested.manifest.role !== slide.role) {
    return {
      layout: fallback,
      isFallback: true,
      fallbackWarning: {
        kind: 'layout-fallback',
        slideId: slide.id,
        message: `Layout "${requested.manifest.name}" is for "${requested.manifest.role}" slides, so TEKA used the built-in "${fallback.manifest.name}" Layout instead.`,
      },
    };
  }

  const check = validateLayout(requested);
  if (!check.valid) {
    return {
      layout: fallback,
      isFallback: true,
      fallbackWarning: {
        kind: 'layout-fallback',
        slideId: slide.id,
        message: `${check.summary} TEKA used the built-in "${fallback.manifest.name}" Layout instead.`,
      },
    };
  }

  return { layout: requested, fallbackWarning: null, isFallback: false };
}

function resolveVariant(layout: LoadedLayout, requested: string): string {
  if (requested && requested !== 'auto' && layout.manifest.variants.includes(requested)) {
    return requested;
  }
  return layout.manifest.variants[0] ?? 'default';
}

function resolveColors(
  slide: DeckSlide,
  forceAutoForeground: boolean,
): { background: string; foreground: string; mutedForeground: string } {
  const background = normalizeHexColor(slide.theme.background) ?? '#FFFFFF';
  const requestedFg = !forceAutoForeground ? normalizeHexColor(slide.theme.foreground) : null;
  const foreground = requestedFg ?? computeAutoForeground(background);
  const mutedForeground = computeMutedForeground(background, foreground);
  return { background, foreground, mutedForeground };
}

/**
 * Renders a single `DeckSlide` into a safe `<section class="teka-slide ...">` HTML fragment.
 * Rejects unsafe image URLs outright and falls back cleanly to the built-in Layout when a
 * custom Layout is missing, invalid, or produces unsafe output.
 */
export function renderSlide(slide: DeckSlide, options: RenderSlideOptions = {}): RenderedSlide {
  // Always reject unsafe image URLs before selecting/falling back to any Layout.
  for (const img of slide.images) {
    const check = validateImageSrc(img.src);
    if (!check.ok) {
      throw new LayoutSecurityError(check.reason, [{ area: 'render', message: check.reason }]);
    }
  }

  const builtIns = options.builtInLayouts ?? loadBuiltInLayouts(options.builtInDir);
  const customLayouts = options.customLayouts ?? [];
  const warnings: DeckWarning[] = [];

  const { background, foreground, mutedForeground } = resolveColors(
    slide,
    options.forceAutoForeground ?? false,
  );
  const candidate = resolveCandidateLayout(slide, builtIns, customLayouts);
  if (candidate.fallbackWarning) warnings.push(candidate.fallbackWarning);

  let usedLayout = candidate.layout;
  let fallbackUsed = candidate.isFallback;
  let variant = resolveVariant(usedLayout, slide.variant);
  let innerHtml: string;

  const renderWith = (layout: LoadedLayout, chosenVariant: string): string => {
    const ctx = buildTemplateContext(slide, chosenVariant, background, foreground);
    const out = renderTemplateSafe(layout.template, ctx);
    const issues = auditRenderedHtml(out);
    if (issues.length > 0) {
      throw new LayoutSecurityError(issues.map((i) => i.message).join(' '), issues);
    }
    return out;
  };

  try {
    innerHtml = renderWith(usedLayout, variant);
  } catch (err) {
    if (usedLayout.builtIn) {
      throw err;
    }
    const fallback = builtIns[slide.role];
    const reason = err instanceof Error ? err.message : String(err);
    warnings.push({
      kind: 'layout-fallback',
      slideId: slide.id,
      message: `Layout "${usedLayout.manifest.name}" failed while rendering (${reason}). TEKA used the built-in "${fallback.manifest.name}" Layout instead.`,
    });
    usedLayout = fallback;
    fallbackUsed = true;
    variant = resolveVariant(fallback, slide.variant);
    innerHtml = renderWith(fallback, variant);
  }

  const bodySizePx = resolveBodyFontSizePx(slide.tier, options.fontSizeStep ?? 0, {
    format: slide.theme.format,
    intro: usedLayout.manifest.role === 'opener' && variant === 'intro',
  });
  const chosenAccent = normalizeAccent(slide.theme.titleAccent);
  const styleVars = [
    buildSlideStyleVars(slide, background, foreground, mutedForeground, bodySizePx),
    ...(chosenAccent
      ? [`--slide-title-accent:${accentOnBackground(chosenAccent, background, TITLE_MIN_CONTRAST)}`]
      : []),
  ].join(';');
  const sectionHtml = [
    `<section class="teka-slide teka-layout-${escapeHtmlText(usedLayout.id)}"`,
    `data-slide-id="${escapeHtmlText(slide.id)}"`,
    `data-role="${escapeHtmlText(slide.role)}"`,
    `data-layout="${escapeHtmlText(usedLayout.id)}"`,
    `data-variant="${escapeHtmlText(variant)}"`,
    `data-tier="${escapeHtmlText(slide.tier)}"`,
    `data-format="${escapeHtmlText(slide.theme.format)}"`,
    ...(chosenAccent ? ['data-title-accent'] : []),
    `style="${escapeHtmlText(styleVars)}">`,
  ].join(' ')
    .concat(`\n${innerHtml}\n</section>`);

  return {
    slideId: slide.id,
    html: sectionHtml,
    layoutId: usedLayout.id,
    role: slide.role,
    variant,
    tier: slide.tier,
    background,
    foreground,
    bodySizePx,
    fallbackUsed,
    usedLayout,
    warnings,
  };
}

/**
 * Renders an entire `Deck` into a self-contained, deterministic HTML5 document with a strict CSP,
 * inline bundled Polish-capable fonts (when `fontMode !== 'none'`), zero remote URLs, and
 * zero timestamps or randomness.
 */
export function renderDeck(deck: Deck, options: RenderDeckOptions = {}): RenderedDeck {
  const mode = options.mode ?? 'export';
  const fontMode = options.fontMode ?? 'inline';
  const builtIns = options.builtInLayouts ?? loadBuiltInLayouts(options.builtInDir);
  const customLayouts = options.customLayouts ?? [];
  const warnings: DeckWarning[] = [...deck.warnings];
  const renderedSlides: RenderedSlide[] = [];
  const usedLayouts = new Map<string, LoadedLayout>();

  for (const slide of deck.slides) {
    const step = options.fontSizeSteps?.[slide.id] ?? options.fontSizeStep ?? 0;
    const rendered = renderSlide(slide, {
      builtInLayouts: builtIns,
      customLayouts,
      builtInDir: options.builtInDir,
      fontSizeStep: step,
      forceAutoForeground: options.forceAutoForeground,
    });
    renderedSlides.push(rendered);
    warnings.push(...rendered.warnings);
    if (!usedLayouts.has(rendered.usedLayout.id)) {
      usedLayouts.set(rendered.usedLayout.id, rendered.usedLayout);
    }
  }

  const hasCustomLayout = Array.from(usedLayouts.values()).some((l) => !l.builtIn);
  const embedAllFaces = options.fontFaces === 'all' || hasCustomLayout;
  const deckUsesItalicTitle = deck.slides.some(
    (s) => s.kind !== 'intro' && Boolean(s.text.title) && s.role !== 'pair',
  );

  const addedCss = new Map<string, string>();
  const addedRequests = new Map<string, FontFaceRequest>();
  const resolveFont = (id: PortfolioFontId, needsItalic: boolean): PortfolioFont => {
    const inter = findPortfolioFont(FALLBACK_FONT_ID)!;
    if (id === FALLBACK_FONT_ID) return inter;
    const added = options.addedFonts?.find((font) => font.id === id);
    if (added) {
      const prev = addedRequests.get(added.id);
      const request: FontFaceRequest = {
        allFaces: embedAllFaces,
        weights: [400],
        includeItalic: Boolean(prev?.includeItalic || (needsItalic && added.italic)),
      };
      const css = getAddedFontFaceCss(added, request);
      if (css !== null) {
        addedRequests.set(added.id, request);
        addedCss.set(added.id, css);
        return added;
      }
    }
    const bundled = PORTFOLIO_FONTS.find((font) => font.id === id);
    if (bundled && isBundledFontAvailable(bundled.id, options.builtInDir)) {
      return bundled;
    }
    const message = bundled
      ? `The ${bundled.name} font is missing from TEKA, so Inter was used instead. Reinstalling TEKA should bring it back.`
      : 'An added font is not on this computer, so Inter was used instead. Add the font again to use it.';
    if (!warnings.some((w) => w.message === message)) {
      warnings.push({ kind: 'theme-fallback', message });
    }
    return inter;
  };
  const titleFont = resolveFont(deck.fonts?.title ?? FALLBACK_FONT_ID, deckUsesItalicTitle);
  const bodyFont = resolveFont(deck.fonts?.body ?? FALLBACK_FONT_ID, false);
  const bundledRequests: Partial<Record<BundledFontId, FontFaceRequest>> = {};
  const addBundledRequest = (id: BundledFontId, includeItalic: boolean) => {
    const prev = bundledRequests[id];
    bundledRequests[id] = {
      allFaces: embedAllFaces,
      weights: [400],
      includeItalic: Boolean(prev?.includeItalic || includeItalic),
    };
  };
  const bodyBundledId = bodyFont.family === undefined ? (bodyFont.id as BundledFontId) : FALLBACK_FONT_ID;
  const titleBundledId = titleFont.family === undefined ? (titleFont.id as BundledFontId) : FALLBACK_FONT_ID;
  addBundledRequest(bodyBundledId, false);
  addBundledRequest(titleBundledId, titleFont.italic && deckUsesItalicTitle);
  const bundledIds = Object.keys(bundledRequests) as BundledFontId[];
  const fontCss =
    fontMode === 'inline'
      ? [getBundledFontFaceCss(options.builtInDir, bundledIds, bundledRequests), ...addedCss.values()].join('\n\n')
      : '';
  // Show an added font's own letters only: no computer-made bold or slant.
  const synthesisCss = addedCss.size > 0 ? '.teka-deck {\n  font-synthesis: none;\n}' : '';
  const baseCss = buildBaseCss(deck.format, mode, bodyFont);

  const sortedLayoutIds = Array.from(usedLayouts.keys()).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const layoutCssBlocks = sortedLayoutIds.map((id) => {
    const layout = usedLayouts.get(id)!;
    if (layout.builtIn) {
      return layout.style.trim();
    }
    return `@scope (.teka-slide[data-layout="${id}"]) {\n${layout.style.trim()}\n}`;
  });

  // Only when a slide asks, so portfolios without a title colour render exactly as before.
  const accentCss = deck.slides.some((slide) => normalizeAccent(slide.theme.titleAccent))
    ? '.teka-deck .teka-slide[data-title-accent] :is(h1, h2, h3),\n' +
      '.teka-deck .teka-slide[data-title-accent] .teka-opener--photo-only .teka-opener__caption-line {\n' +
      '  color: var(--slide-title-accent);\n}'
    : '';

  const combinedCss = [fontCss, baseCss, ...layoutCssBlocks, buildTitleCss(titleFont, bodyFont), accentCss, synthesisCss].filter(Boolean).join('\n\n');
  const title = escapeHtmlText(deck.versionName || 'Portfolio');
  const slidesHtml = renderedSlides.map((s) => s.html).join('\n');

  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${PORTFOLIO_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    '<style>',
    combinedCss,
    '</style>',
    '</head>',
    '<body>',
    '<main class="teka-deck">',
    slidesHtml,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');

  return {
    html,
    slides: renderedSlides,
    warnings,
    format: deck.format,
  };
}
