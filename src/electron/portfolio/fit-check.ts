import { renderDeck } from '../../core/layouts/renderer';
import type { FontMode, LoadedLayout, RenderMode, RenderedDeck } from '../../core/layouts/types';
import { composeDeck } from '../../core/portfolio/compose';
import { PAGINATE_THRESHOLDS } from '../../core/portfolio/paginate';
import { measureTextLength } from '../../core/portfolio/text';
import type {
  Deck,
  FitCheckHint,
  LayoutId,
  LayoutManifest,
  LayoutRole,
  Master,
  SlideId,
  Snapshot,
  TextTier,
  Version,
} from '../../core/portfolio/types';
import type { PortfolioMissingImageWarning, ResolvedDeckImages } from './images';

export const FIT_CHECK_MAX_PASSES = PAGINATE_THRESHOLDS.MAX_FIT_CHECK_PASSES;

/**
 * DOM script executed inside the hidden Chromium `BrowserWindow`.
 * Waits for bundled fonts, all images, and two paint frames, then returns every `data-slide-id`
 * whose text container or slide content overflows by more than 2 CSS pixels.
 */
export const FIT_CHECK_DOM_SCRIPT = `
(async () => {
  try {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  } catch {}
  const imgs = Array.from(document.querySelectorAll('img'));
  await Promise.all(
    imgs.map(async (img) => {
      if (!img.complete) {
        await new Promise((resolve) => {
          const done = () => resolve();
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
          setTimeout(done, 8000);
        });
      }
      if (typeof img.decode === 'function') {
        await img.decode().catch(() => {});
      }
    }),
  );
  // Hidden (unmapped) Chromium windows may not tick requestAnimationFrame; flush layout and settle.
  void document.body?.offsetHeight;
  await new Promise((r) => setTimeout(r, 25));

  const TOLERANCE_PX = 2;
  const CHECK_SELECTORS = [
    '.teka-opener__text',
    '.teka-opener__body',
    '.teka-opener__caption',
    '.teka-wide__text',
    '.teka-wide__body',
    '.teka-wide__band',
    '.teka-wide__caption',
    '.teka-pair__header',
    '.teka-pair__caption',
  ];

  const overflowing = [];
  const slides = Array.from(document.querySelectorAll('section.teka-slide'));
  for (const slide of slides) {
    const id = slide.getAttribute('data-slide-id');
    if (!id) continue;
    let hasOverflow =
      slide.scrollHeight > slide.clientHeight + TOLERANCE_PX ||
      slide.scrollWidth > slide.clientWidth + TOLERANCE_PX;

    if (!hasOverflow) {
      const slideRect = slide.getBoundingClientRect();
      for (const selector of CHECK_SELECTORS) {
        const nodes = Array.from(slide.querySelectorAll(selector));
        for (const el of nodes) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (
            el.scrollHeight > el.clientHeight + TOLERANCE_PX ||
            el.scrollWidth > el.clientWidth + TOLERANCE_PX ||
            rect.bottom > slideRect.bottom + TOLERANCE_PX ||
            rect.right > slideRect.right + TOLERANCE_PX
          ) {
            hasOverflow = true;
            break;
          }
        }
        if (hasOverflow) break;
      }
    }

    if (hasOverflow) overflowing.push(id);
  }
  return overflowing;
})()
`;

const CONSERVATIVE_CHAR_BUDGET: Readonly<Record<string, number>> = {
  'opener:text-only': 3200,
  'opener:photo-right': 1600,
  'wide:text-left': 950,
  'wide:text-below': 420,
  'wide:full-bleed': 220,
  'pair:equal-height': 360,
  'pair:captions-below': 360,
};

/**
 * Deterministic, conservative non-Chromium fallback overflow check.
 * Used only when a hidden Electron window is unavailable (e.g. unit tests or headless preview
 * without Chromium). Real DOM measurement in `createElectronPortfolioRenderer` is always used
 * for PDF export.
 */
export function measureOverflowConservative(deck: Deck): SlideId[] {
  const overflowing: SlideId[] = [];
  for (const slide of deck.slides) {
    const key = `${slide.role}:${slide.variant}`;
    const budget = CONSERVATIVE_CHAR_BUDGET[key] ?? 1600;
    const totalLength =
      measureTextLength(slide.text.title) +
      measureTextLength(slide.text.description) +
      measureTextLength(slide.text.contact);
    if (totalLength > budget) {
      overflowing.push(slide.id);
    }
  }
  return overflowing;
}

function buildLayoutManifestMap(
  customLayouts?: readonly LoadedLayout[],
): Map<LayoutId, LayoutManifest> | undefined {
  if (!customLayouts || customLayouts.length === 0) return undefined;
  const map = new Map<LayoutId, LayoutManifest>();
  for (const layout of customLayouts) {
    map.set(layout.id, layout.manifest);
  }
  return map;
}

function mergeHintList(
  base: readonly FitCheckHint[] | undefined,
): Map<SlideId, FitCheckHint> {
  const map = new Map<SlideId, FitCheckHint>();
  if (!base) return map;
  for (const hint of base) {
    const existing = map.get(hint.slideId);
    if (!existing) {
      map.set(hint.slideId, { ...hint });
      continue;
    }
    const fontSizeStep =
      existing.fontSizeStep !== undefined || hint.fontSizeStep !== undefined
        ? Math.max(existing.fontSizeStep ?? 0, hint.fontSizeStep ?? 0)
        : undefined;
    map.set(hint.slideId, {
      slideId: hint.slideId,
      ...(fontSizeStep !== undefined ? { fontSizeStep } : {}),
      ...(existing.forceSplit || hint.forceSplit ? { forceSplit: true } : {}),
      ...(existing.overflows || hint.overflows ? { overflows: true } : {}),
    });
  }
  return map;
}

function snapshotSlideTiers(deck: Deck): Map<SlideId, TextTier> {
  const map = new Map<SlideId, TextTier>();
  for (const slide of deck.slides) {
    map.set(slide.id, slide.tier);
  }
  return map;
}

/**
 * Prevents double-stepping text size:
 * - `composeDeck` steps `'S'` -> `'M'` (18px -> 16px) and `'M'` -> `'L'` (16px -> 14px),
 *   so the HTML renderer must NOT apply another `-2px` step on those slides.
 * - `'L'` and `'XL'` stay `'L'`/`'XL'` in `composeDeck`, so the renderer applies `fontSizeStep`
 *   to step 14px -> 12px.
 */
function computeRendererFontSizeSteps(
  baseTiers: ReadonlyMap<SlideId, TextTier>,
  composedDeck: Deck,
  hints: ReadonlyMap<SlideId, FitCheckHint>,
): Record<string, number> {
  const steps: Record<string, number> = {};
  for (const slide of composedDeck.slides) {
    const hint = hints.get(slide.id);
    const requested = hint?.fontSizeStep ?? 0;
    if (requested <= 0) continue;
    const baseTier = baseTiers.get(slide.id);
    if (!baseTier || baseTier === 'L' || baseTier === 'XL' || slide.tier === baseTier) {
      steps[slide.id] = requested;
    }
  }
  return steps;
}

export interface RunFitCheckParams {
  snapshot: Snapshot;
  master: Master;
  version: Version;
  builtInLayouts?: Readonly<Record<LayoutRole, LoadedLayout>>;
  customLayouts?: readonly LoadedLayout[];
  builtInDir?: string;
  mode: RenderMode;
  fontMode: FontMode;
  initialFitHints?: readonly FitCheckHint[];
  resolveImages: (deck: Deck) => Promise<ResolvedDeckImages> | ResolvedDeckImages;
  measureOverflow: (html: string, deck: Deck) => Promise<SlideId[]> | SlideId[];
}

export interface FitCheckResult {
  deck: Deck;
  rendered: RenderedDeck;
  fitHints: FitCheckHint[];
  fontSizeSteps: Record<string, number>;
  missingImages: PortfolioMissingImageWarning[];
  passes: number;
}

/**
 * Runs at most 2 adaptation passes driving P4's `fitHints` contract without measuring text inside
 * the composer:
 * - Pass 0: baseline compose + render + measure.
 * - Pass 1: drop overflowing slides by one body text size step.
 * - Pass 2: split still-overflowing slides across continuation pages.
 * - Final warning: if any slide still overflows after Pass 2, mark `overflows: true` so the
 *   composer emits a visible `text-overflow` warning rather than clipping silently.
 */
export async function runFitCheck(params: RunFitCheckParams): Promise<FitCheckResult> {
  const layoutManifests = buildLayoutManifestMap(params.customLayouts);
  const hintsMap = mergeHintList(params.initialFitHints);

  const composeAndRender = async (baseTiers: ReadonlyMap<SlideId, TextTier> | null) => {
    const fitHints = Array.from(hintsMap.values());
    const composed = composeDeck({
      snapshot: params.snapshot,
      master: params.master,
      version: params.version,
      ...(fitHints.length > 0 ? { fitHints } : {}),
      ...(layoutManifests ? { layouts: layoutManifests } : {}),
    });
    const effectiveBaseTiers = baseTiers ?? snapshotSlideTiers(composed);
    const fontSizeSteps = computeRendererFontSizeSteps(effectiveBaseTiers, composed, hintsMap);
    const resolvedImages = await params.resolveImages(composed);
    const rendered = renderDeck(resolvedImages.deck, {
      mode: params.mode,
      fontMode: params.fontMode,
      builtInLayouts: params.builtInLayouts,
      customLayouts: params.customLayouts,
      builtInDir: params.builtInDir,
      fontSizeSteps,
    });
    return {
      deck: composed,
      baseTiers: effectiveBaseTiers,
      rendered,
      fitHints,
      fontSizeSteps,
      missingImages: resolvedImages.missingImages,
    };
  };

  // Pass 0: baseline measurement.
  let current = await composeAndRender(null);
  const baseTiers = current.baseTiers;
  let overflowing = await params.measureOverflow(current.rendered.html, current.deck);
  let passes = 0;

  // Pass 1: drop overflowing slides one text size.
  if (overflowing.length > 0 && passes < FIT_CHECK_MAX_PASSES) {
    passes += 1;
    for (const slideId of overflowing) {
      const existing = hintsMap.get(slideId);
      hintsMap.set(slideId, {
        ...existing,
        slideId,
        fontSizeStep: Math.max(existing?.fontSizeStep ?? 0, 1),
      });
    }
    current = await composeAndRender(baseTiers);
    overflowing = await params.measureOverflow(current.rendered.html, current.deck);
  }

  // Pass 2: force-split slides that still overflow after shrinking one step.
  if (overflowing.length > 0 && passes < FIT_CHECK_MAX_PASSES) {
    passes += 1;
    for (const slideId of overflowing) {
      const existing = hintsMap.get(slideId);
      hintsMap.set(slideId, {
        ...existing,
        slideId,
        fontSizeStep: Math.max(existing?.fontSizeStep ?? 0, 1),
        forceSplit: true,
      });
    }
    current = await composeAndRender(baseTiers);
    overflowing = await params.measureOverflow(current.rendered.html, current.deck);
  }

  // Final check: never clip silently; record explicit overflow warnings on the Deck.
  if (overflowing.length > 0) {
    for (const slideId of overflowing) {
      const existing = hintsMap.get(slideId);
      hintsMap.set(slideId, {
        ...existing,
        slideId,
        overflows: true,
      });
    }
    current = await composeAndRender(baseTiers);
  }

  return {
    deck: current.deck,
    rendered: current.rendered,
    fitHints: current.fitHints,
    fontSizeSteps: current.fontSizeSteps,
    missingImages: current.missingImages,
    passes,
  };
}
