import { resolveBodyFontSizePx } from '../../core/layouts/contrast';
import { renderDeck } from '../../core/layouts/renderer';
import type {
  FontMode,
  LoadedLayout,
  RenderMode,
  RenderedDeck,
  RenderedSlide,
} from '../../core/layouts/types';
import type { RenderFont } from '../../core/fonts/font-store';
import { composeDeck } from '../../core/portfolio/compose';
import { PAGINATE_THRESHOLDS } from '../../core/portfolio/paginate';
import { measureTextLength } from '../../core/portfolio/text';
import type {
  Deck,
  DeckSlide,
  DeckWarning,
  FitCheckHint,
  LayoutId,
  LayoutManifest,
  LayoutRole,
  Master,
  PageFormat,
  SlideId,
  Snapshot,
  Version,
} from '../../core/portfolio/types';
import type { PortfolioMissingImageWarning, ResolvedDeckImages } from './images';

export const FIT_CHECK_MAX_PASSES = PAGINATE_THRESHOLDS.MAX_FIT_CHECK_PASSES;
export const GEOMETRY_TOLERANCE_PX = 2;
export const MAX_CAPTION_LINES = 3;
export const MAX_CAPTION_GAP_PX = 40;

export const PAGE_FORMAT_CSS_PX: Readonly<Record<PageFormat, { width: number; height: number }>> = {
  '16:9': { width: 1280, height: 720 },
  'a4-landscape': { width: 1122, height: 793 },
};

export interface BoxRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ImageGeometryBox {
  index: number;
  label: string;
  rect: BoxRect;
  containerRect: BoxRect | null;
  containerClips: boolean;
}

export type TextBlockKind = 'title' | 'body' | 'contact' | 'caption' | 'text';

export interface TextGeometryBox {
  kind: TextBlockKind;
  label: string;
  rect: BoxRect;
  fragmentRects: BoxRect[];
  /** Optional fragments clipped to overflow:hidden ancestors (used for overlap checks to avoid false overlap from already-clipped overflow). Falls back to `fragmentRects`. */
  visibleFragmentRects?: BoxRect[];
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  overflowXClipped: boolean;
  overflowYClipped: boolean;
  multiColumn: boolean;
  lineHeightPx: number;
  photoIndex: number | null;
}

export interface ContainerGeometryBox {
  kind: TextBlockKind;
  label: string;
  rect: BoxRect;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  overflowXClipped: boolean;
  overflowYClipped: boolean;
  multiColumn: boolean;
}

export interface SlideGeometrySnapshot {
  slideId: SlideId;
  format: PageFormat | null;
  slideRect: BoxRect;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  images: ImageGeometryBox[];
  textBlocks: TextGeometryBox[];
  textContainers: ContainerGeometryBox[];
}

export type FitViolationKind =
  | 'page-overflow'
  | 'text-overflow'
  | 'text-overlap'
  | 'text-image-overlap'
  | 'image-clipped'
  | 'image-overlap'
  | 'caption-overflow'
  | 'caption-width'
  | 'caption-misplaced'
  | 'caption-clipped';

export interface FitViolation {
  kind: FitViolationKind;
  subject: string;
  target?: string;
}

export interface SlideFitMeasurement {
  slideId: SlideId;
  violations: FitViolation[];
  legacy?: boolean;
}

const VIOLATION_ORDER: Readonly<Record<FitViolationKind, number>> = {
  'page-overflow': 0,
  'text-overflow': 1,
  'text-overlap': 2,
  'text-image-overlap': 3,
  'image-clipped': 4,
  'image-overlap': 5,
  'caption-overflow': 6,
  'caption-width': 7,
  'caption-misplaced': 8,
  'caption-clipped': 9,
};

const BODY_TEXT_REMEDIABLE_VIOLATIONS: ReadonlySet<FitViolationKind> = new Set([
  'text-overflow',
  'text-overlap',
  'text-image-overlap',
  'page-overflow',
]);

/**
 * DOM script executed inside the hidden Chromium `BrowserWindow`.
 * Waits for bundled fonts, all images, and layout settle, then collects full rendered geometry
 * snapshots for every `section.teka-slide[data-slide-id]`.
 */
export const FIT_CHECK_GEOMETRY_SCRIPT = `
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

  const toBox = (r) => ({
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  });

  const intersectBox = (a, b) => {
    const left = Math.max(a.left, b.left);
    const top = Math.max(a.top, b.top);
    const right = Math.min(a.right, b.right);
    const bottom = Math.min(a.bottom, b.bottom);
    if (right <= left || bottom <= top) return null;
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  };

  const isClipValue = (val) => val === 'hidden' || val === 'clip' || val === 'auto' || val === 'scroll';

  const CAPTION_SELECTOR = 'figcaption, .teka-opener__caption, .teka-wide__caption, .teka-pair__caption, [data-fit-caption]';
  const TITLE_SELECTOR = 'h1, h2, h3, h4, .teka-opener__title, .teka-wide__title, .teka-pair__header';
  const CONTACT_SELECTOR = '.teka-opener__contact, .teka-wide__contact';
  const BODY_SELECTOR = '.teka-opener__body, .teka-wide__body, .teka-opener__text, .teka-wide__text, .teka-wide__band';

  const CONTAINER_SELECTOR = [
    '.teka-opener__text',
    '.teka-opener__head',
    '.teka-opener__body',
    '.teka-opener__contact',
    '.teka-opener__caption',
    '.teka-wide__text',
    '.teka-wide__head',
    '.teka-wide__body',
    '.teka-wide__contact',
    '.teka-wide__band',
    '.teka-wide__caption',
    '.teka-pair__header',
    '.teka-pair__caption',
    '[data-fit-container]',
  ].join(', ');

  const TEXT_BLOCK_SELECTOR = [
    'h1, h2, h3, h4',
    '.teka-opener__title, .teka-wide__title, .teka-pair__header',
    '.teka-opener__body > p, .teka-wide__body > p',
    '.teka-opener__contact, .teka-wide__contact',
    CAPTION_SELECTOR,
    'p',
    '[data-fit-text]',
  ].join(', ');

  const classifyKind = (el) => {
    if (el.matches(CAPTION_SELECTOR)) return 'caption';
    if (el.matches(TITLE_SELECTOR)) return 'title';
    if (el.matches(CONTACT_SELECTOR)) return 'contact';
    if (el.matches(BODY_SELECTOR) || el.closest('.teka-opener__body, .teka-wide__body')) return 'body';
    return 'text';
  };

  const labelForText = (kind, photoIndex, totalImages) => {
    if (kind === 'title') return 'the title';
    if (kind === 'contact') return 'contact text';
    if (kind === 'caption') {
      if (totalImages > 1 && photoIndex !== null) {
        if (photoIndex === 0) return 'the left photo caption';
        if (photoIndex === 1) return 'the right photo caption';
        return 'photo ' + (photoIndex + 1) + ' caption';
      }
      return 'the photo caption';
    }
    return 'body text';
  };

  const measureCaptionScrollHeight = (el, elRect) => {
    let maxHeight = el.scrollHeight;
    for (const child of Array.from(el.children)) {
      const cr = child.getBoundingClientRect();
      if (cr.height > 0) {
        const h = cr.bottom - elRect.top;
        if (h > maxHeight) maxHeight = h;
      }
    }
    return maxHeight;
  };

  const getClippingAncestors = (el, slide) => {
    const rects = [];
    let p = el.parentElement;
    while (p && p !== slide) {
      const cs = getComputedStyle(p);
      if (isClipValue(cs.overflowX) || isClipValue(cs.overflowY)) {
        rects.push(toBox(p.getBoundingClientRect()));
      }
      p = p.parentElement;
    }
    return rects;
  };

  const snapshots = [];
  const slides = Array.from(document.querySelectorAll('section.teka-slide'));
  for (const slide of slides) {
    const slideId = slide.getAttribute('data-slide-id');
    if (!slideId) continue;
    const rawFormat = slide.getAttribute('data-format');
    const format = rawFormat === '16:9' || rawFormat === 'a4-landscape' ? rawFormat : null;
    const slideRect = toBox(slide.getBoundingClientRect());

    const visibleImgs = [];
    const imgIndexMap = new Map();
    for (const img of Array.from(slide.querySelectorAll('img'))) {
      const r = img.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      imgIndexMap.set(img, visibleImgs.length);
      visibleImgs.push(img);
    }

    const totalImages = visibleImgs.length;
    const images = visibleImgs.map((img, index) => {
      const rect = toBox(img.getBoundingClientRect());
      let label = 'the photo';
      if (totalImages > 1) {
        if (img.closest('[data-slot="0"]')) label = 'the left photo';
        else if (img.closest('[data-slot="1"]')) label = 'the right photo';
        else label = 'photo ' + (index + 1);
      }

      let containerRect = null;
      let containerClips = false;
      const closestFigure = img.closest('figure');
      let p = img.parentElement;
      while (p && p !== slide) {
        const cs = getComputedStyle(p);
        const clips = isClipValue(cs.overflowX) || isClipValue(cs.overflowY);
        if (clips) containerClips = true;
        if (clips || (closestFigure && p === closestFigure)) {
          const pr = toBox(p.getBoundingClientRect());
          containerRect = containerRect ? intersectBox(containerRect, pr) || containerRect : pr;
        }
        p = p.parentElement;
      }

      return { index, label, rect, containerRect, containerClips };
    });

    const findCaptionPhotoIndex = (el) => {
      const figImg = el.closest('figure')?.querySelector('img');
      const parentImg = el.parentElement?.querySelector('img');
      if (figImg && imgIndexMap.has(figImg)) return imgIndexMap.get(figImg);
      if (parentImg && imgIndexMap.has(parentImg)) return imgIndexMap.get(parentImg);
      if (totalImages === 1) return 0;
      return null;
    };

    const containerSeen = new Set();
    const textContainers = [];
    for (const el of Array.from(slide.querySelectorAll(CONTAINER_SELECTOR))) {
      if (containerSeen.has(el)) continue;
      containerSeen.add(el);
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const rect = toBox(r);
      const kind = classifyKind(el);
      const text = (el.textContent || '').trim();
      const scrollHeight = kind === 'caption' ? measureCaptionScrollHeight(el, rect) : el.scrollHeight;
      const scrollWidth = el.scrollWidth;
      if (!text && scrollHeight <= el.clientHeight + 2 && scrollWidth <= el.clientWidth + 2) {
        continue;
      }
      const cs = getComputedStyle(el);
      const multiColumn = cs.columnCount !== 'auto' && Number(cs.columnCount) > 1;
      const photoIndex = kind === 'caption' ? findCaptionPhotoIndex(el) : null;
      textContainers.push({
        kind,
        label: labelForText(kind, photoIndex, totalImages),
        rect,
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        scrollWidth,
        scrollHeight,
        overflowXClipped: isClipValue(cs.overflowX),
        overflowYClipped: isClipValue(cs.overflowY),
        multiColumn,
      });
    }

    const rawCandidates = [];
    const candidateSeen = new Set();
    const addCandidate = (el) => {
      if (candidateSeen.has(el)) return;
      candidateSeen.add(el);
      const text = (el.textContent || '').trim();
      if (!text) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      const capParent = el.closest(CAPTION_SELECTOR);
      if (capParent && capParent !== el) return;
      rawCandidates.push(el);
    };

    for (const el of Array.from(slide.querySelectorAll(TEXT_BLOCK_SELECTOR))) {
      addCandidate(el);
    }
    for (const el of Array.from(slide.querySelectorAll('.teka-opener__body, .teka-wide__body'))) {
      if (!el.querySelector('p')) addCandidate(el);
    }

    const leafCandidates = rawCandidates.filter(
      (el) => !rawCandidates.some((other) => other !== el && el.contains(other)),
    );

    const textBlocks = leafCandidates.map((el) => {
      const rect = toBox(el.getBoundingClientRect());
      const kind = classifyKind(el);
      const photoIndex = kind === 'caption' ? findCaptionPhotoIndex(el) : null;

      const cs = getComputedStyle(el);
      const parsedLineHeight = parseFloat(cs.lineHeight);
      const parsedFontSize = parseFloat(cs.fontSize);
      const lineHeightPx = Number.isFinite(parsedLineHeight)
        ? parsedLineHeight
        : (Number.isFinite(parsedFontSize) ? parsedFontSize : 10) * 1.3;
      const multiColumn = cs.columnCount !== 'auto' && Number(cs.columnCount) > 1;
      const scrollHeight = kind === 'caption' ? measureCaptionScrollHeight(el, rect) : el.scrollHeight;

      const rawFragments = Array.from(el.getClientRects())
        .map(toBox)
        .filter((f) => f.width > 0 && f.height > 0);
      const fragmentRects = rawFragments.length > 0 ? rawFragments : [rect];

      const clipRects = getClippingAncestors(el, slide);
      const visibleFragmentRects = [];
      for (const f of fragmentRects) {
        let cur = f;
        for (const clip of clipRects) {
          cur = intersectBox(cur, clip);
          if (!cur) break;
        }
        if (cur && cur.width > 0 && cur.height > 0) {
          visibleFragmentRects.push(cur);
        }
      }

      return {
        kind,
        label: labelForText(kind, photoIndex, totalImages),
        rect,
        fragmentRects,
        visibleFragmentRects,
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        scrollWidth: el.scrollWidth,
        scrollHeight,
        overflowXClipped: isClipValue(cs.overflowX),
        overflowYClipped: isClipValue(cs.overflowY),
        multiColumn,
        lineHeightPx,
        photoIndex,
      };
    });

    snapshots.push({
      slideId,
      format,
      slideRect,
      clientWidth: slide.clientWidth,
      clientHeight: slide.clientHeight,
      scrollWidth: slide.scrollWidth,
      scrollHeight: slide.scrollHeight,
      images,
      textBlocks,
      textContainers,
    });
  }

  return snapshots;
})()
`;

/**
 * Legacy DOM script returning overflowing `data-slide-id` values.
 * Kept for backwards compatibility; prefer `FIT_CHECK_GEOMETRY_SCRIPT` + `evaluateDeckGeometry`.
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

function toFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseBoxRect(raw: unknown): BoxRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  return {
    left: toFiniteNumber(obj.left),
    top: toFiniteNumber(obj.top),
    right: toFiniteNumber(obj.right),
    bottom: toFiniteNumber(obj.bottom),
    width: toFiniteNumber(obj.width),
    height: toFiniteNumber(obj.height),
  };
}

function parseTextKind(raw: unknown): TextBlockKind {
  if (raw === 'title' || raw === 'body' || raw === 'contact' || raw === 'caption') {
    return raw;
  }
  return 'text';
}

function parsePageFormat(raw: unknown): PageFormat | null {
  if (raw === '16:9' || raw === 'a4-landscape') return raw;
  return null;
}

/**
 * Safely validates and parses raw geometry snapshots returned from Chromium.
 */
export function parseSlideGeometrySnapshots(raw: unknown): SlideGeometrySnapshot[] {
  if (!Array.isArray(raw)) return [];
  const snapshots: SlideGeometrySnapshot[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.slideId !== 'string' || obj.slideId.length === 0) continue;
    const slideRect = parseBoxRect(obj.slideRect);
    if (!slideRect) continue;

    const images: ImageGeometryBox[] = [];
    if (Array.isArray(obj.images)) {
      for (const rawImg of obj.images) {
        if (!rawImg || typeof rawImg !== 'object') continue;
        const img = rawImg as Record<string, unknown>;
        const rect = parseBoxRect(img.rect);
        if (!rect) continue;
        images.push({
          index: Math.floor(toFiniteNumber(img.index, images.length)),
          label: typeof img.label === 'string' && img.label ? img.label : 'the photo',
          rect,
          containerRect: parseBoxRect(img.containerRect),
          containerClips: Boolean(img.containerClips),
        });
      }
    }

    const textBlocks: TextGeometryBox[] = [];
    if (Array.isArray(obj.textBlocks)) {
      for (const rawBlock of obj.textBlocks) {
        if (!rawBlock || typeof rawBlock !== 'object') continue;
        const block = rawBlock as Record<string, unknown>;
        const rect = parseBoxRect(block.rect);
        if (!rect) continue;
        const fragmentRects = Array.isArray(block.fragmentRects)
          ? block.fragmentRects.map(parseBoxRect).filter((r): r is BoxRect => r !== null)
          : [];
        const hasVisibleFragments = Array.isArray(block.visibleFragmentRects);
        const visibleFragmentRects = hasVisibleFragments
          ? (block.visibleFragmentRects as unknown[])
              .map(parseBoxRect)
              .filter((r): r is BoxRect => r !== null)
          : undefined;
        textBlocks.push({
          kind: parseTextKind(block.kind),
          label: typeof block.label === 'string' && block.label ? block.label : 'body text',
          rect,
          fragmentRects: fragmentRects.length > 0 ? fragmentRects : [rect],
          ...(visibleFragmentRects !== undefined ? { visibleFragmentRects } : {}),
          clientWidth: toFiniteNumber(block.clientWidth),
          clientHeight: toFiniteNumber(block.clientHeight),
          scrollWidth: toFiniteNumber(block.scrollWidth),
          scrollHeight: toFiniteNumber(block.scrollHeight),
          overflowXClipped: Boolean(block.overflowXClipped),
          overflowYClipped: Boolean(block.overflowYClipped),
          multiColumn: Boolean(block.multiColumn),
          lineHeightPx: Math.max(1, toFiniteNumber(block.lineHeightPx, 13)),
          photoIndex:
            typeof block.photoIndex === 'number' && Number.isFinite(block.photoIndex)
              ? Math.floor(block.photoIndex)
              : null,
        });
      }
    }

    const textContainers: ContainerGeometryBox[] = [];
    if (Array.isArray(obj.textContainers)) {
      for (const rawContainer of obj.textContainers) {
        if (!rawContainer || typeof rawContainer !== 'object') continue;
        const container = rawContainer as Record<string, unknown>;
        const rect = parseBoxRect(container.rect);
        if (!rect) continue;
        textContainers.push({
          kind: parseTextKind(container.kind),
          label: typeof container.label === 'string' && container.label ? container.label : 'body text',
          rect,
          clientWidth: toFiniteNumber(container.clientWidth),
          clientHeight: toFiniteNumber(container.clientHeight),
          scrollWidth: toFiniteNumber(container.scrollWidth),
          scrollHeight: toFiniteNumber(container.scrollHeight),
          overflowXClipped: Boolean(container.overflowXClipped),
          overflowYClipped: Boolean(container.overflowYClipped),
          multiColumn: Boolean(container.multiColumn),
        });
      }
    }

    snapshots.push({
      slideId: obj.slideId,
      format: parsePageFormat(obj.format),
      slideRect,
      clientWidth: toFiniteNumber(obj.clientWidth),
      clientHeight: toFiniteNumber(obj.clientHeight),
      scrollWidth: toFiniteNumber(obj.scrollWidth),
      scrollHeight: toFiniteNumber(obj.scrollHeight),
      images,
      textBlocks,
      textContainers,
    });
  }

  return snapshots;
}

function rectsOverlap(a: BoxRect, b: BoxRect, tolerancePx: number): boolean {
  const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return overlapX > tolerancePx && overlapY > tolerancePx;
}

function rectOutside(inner: BoxRect, outer: BoxRect, tolerancePx: number): boolean {
  return (
    inner.left < outer.left - tolerancePx ||
    inner.top < outer.top - tolerancePx ||
    inner.right > outer.right + tolerancePx ||
    inner.bottom > outer.bottom + tolerancePx
  );
}

function compareViolations(a: FitViolation, b: FitViolation): number {
  const orderDiff = VIOLATION_ORDER[a.kind] - VIOLATION_ORDER[b.kind];
  if (orderDiff !== 0) return orderDiff;
  const subjectDiff = a.subject.localeCompare(b.subject);
  if (subjectDiff !== 0) return subjectDiff;
  return (a.target ?? '').localeCompare(b.target ?? '');
}

/**
 * Pure deterministic geometry evaluator for a single rendered slide snapshot.
 */
export function evaluateSlideGeometry(
  snapshot: SlideGeometrySnapshot,
  expectedFormat?: PageFormat,
): FitViolation[] {
  const TOL = GEOMETRY_TOLERANCE_PX;
  const { slideRect } = snapshot;
  const violations: FitViolation[] = [];
  const seen = new Set<string>();

  const push = (violation: FitViolation): void => {
    const key = `${violation.kind}|${violation.subject}|${violation.target ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push(violation);
  };

  // 1. Page format & slide bounds.
  const format = expectedFormat ?? snapshot.format;
  if (format) {
    const expected = PAGE_FORMAT_CSS_PX[format];
    if (slideRect.width > expected.width + TOL || slideRect.height > expected.height + TOL) {
      push({ kind: 'page-overflow', subject: 'the page' });
    }
  }
  if (
    snapshot.scrollWidth > snapshot.clientWidth + TOL ||
    snapshot.scrollHeight > snapshot.clientHeight + TOL
  ) {
    push({ kind: 'page-overflow', subject: 'the page' });
  }

  // 2. Image bounds & pairwise overlap.
  for (const img of snapshot.images) {
    if (rectOutside(img.rect, slideRect, TOL)) {
      push({ kind: 'image-clipped', subject: img.label, target: 'the page' });
    }
    if (img.containerRect && rectOutside(img.rect, img.containerRect, TOL)) {
      push({ kind: 'image-clipped', subject: img.label, target: 'its frame' });
    }
  }
  for (let i = 0; i < snapshot.images.length; i += 1) {
    for (let j = i + 1; j < snapshot.images.length; j += 1) {
      if (rectsOverlap(snapshot.images[i].rect, snapshot.images[j].rect, TOL)) {
        const [subject, target] =
          snapshot.images[i].label.localeCompare(snapshot.images[j].label) <= 0
            ? [snapshot.images[i].label, snapshot.images[j].label]
            : [snapshot.images[j].label, snapshot.images[i].label];
        push({ kind: 'image-overlap', subject, target });
      }
    }
  }

  // 3. Text containers (vertical overflow, clipped/multi-column horizontal overflow, off-page).
  for (const container of snapshot.textContainers) {
    const hasScrollOverflow =
      container.scrollHeight > container.clientHeight + TOL ||
      ((container.overflowXClipped || container.multiColumn) &&
        container.scrollWidth > container.clientWidth + TOL);
    const isOffPage = rectOutside(container.rect, slideRect, TOL);

    if (container.kind === 'caption') {
      if (hasScrollOverflow) {
        push({ kind: 'caption-overflow', subject: container.label });
      }
      if (isOffPage) {
        push({ kind: 'caption-clipped', subject: container.label, target: 'the page' });
      }
    } else if (hasScrollOverflow || isOffPage) {
      push({ kind: 'text-overflow', subject: container.label });
    }
  }

  // 4. Leaf text blocks (overflow, caption line limit, caption width/alignment/placement).
  for (const block of snapshot.textBlocks) {
    const visibleRects = block.visibleFragmentRects ?? block.fragmentRects;
    const hasScrollOverflow =
      block.scrollHeight > block.clientHeight + TOL ||
      ((block.overflowXClipped || block.multiColumn) &&
        block.scrollWidth > block.clientWidth + TOL);
    const isOffPage = visibleRects.some((frag) => rectOutside(frag, slideRect, TOL));

    if (block.kind === 'caption') {
      if (hasScrollOverflow) {
        push({ kind: 'caption-overflow', subject: block.label });
      }
      if (isOffPage || rectOutside(block.rect, slideRect, TOL)) {
        push({ kind: 'caption-clipped', subject: block.label, target: 'the page' });
      }
      const maxHeight = block.lineHeightPx * MAX_CAPTION_LINES;
      if (block.scrollHeight > maxHeight + TOL || block.rect.height > maxHeight + TOL) {
        push({ kind: 'caption-overflow', subject: block.label });
      }
      if (block.photoIndex !== null && snapshot.images[block.photoIndex]) {
        const photo = snapshot.images[block.photoIndex];
        if (
          block.rect.width > photo.rect.width + TOL ||
          block.rect.left < photo.rect.left - TOL ||
          block.rect.right > photo.rect.right + TOL
        ) {
          push({ kind: 'caption-width', subject: block.label, target: photo.label });
        }
        if (
          block.rect.top < photo.rect.bottom - TOL ||
          block.rect.top - photo.rect.bottom > MAX_CAPTION_GAP_PX
        ) {
          push({ kind: 'caption-misplaced', subject: block.label, target: photo.label });
        }
      }
    } else if (hasScrollOverflow || isOffPage) {
      push({ kind: 'text-overflow', subject: block.label });
    }
  }

  // 5. Text vs Image overlap (using visible fragments so clipped overflow doesn't double-report).
  for (const block of snapshot.textBlocks) {
    const visibleRects = block.visibleFragmentRects ?? block.fragmentRects;
    for (const img of snapshot.images) {
      if (visibleRects.some((frag) => rectsOverlap(frag, img.rect, TOL))) {
        push({ kind: 'text-image-overlap', subject: block.label, target: img.label });
      }
    }
  }

  // 6. Text vs Text overlap (using visible fragments).
  for (let i = 0; i < snapshot.textBlocks.length; i += 1) {
    const a = snapshot.textBlocks[i];
    const rectsA = a.visibleFragmentRects ?? a.fragmentRects;
    for (let j = i + 1; j < snapshot.textBlocks.length; j += 1) {
      const b = snapshot.textBlocks[j];
      const rectsB = b.visibleFragmentRects ?? b.fragmentRects;
      let overlaps = false;
      for (const ra of rectsA) {
        if (rectsB.some((rb) => rectsOverlap(ra, rb, TOL))) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) {
        const [subject, target] =
          a.label.localeCompare(b.label) <= 0 ? [a.label, b.label] : [b.label, a.label];
        push({ kind: 'text-overlap', subject, target });
      }
    }
  }

  violations.sort(compareViolations);
  return violations;
}

/**
 * Evaluates geometry snapshots for every slide in a deck.
 */
export function evaluateDeckGeometry(
  snapshots: readonly SlideGeometrySnapshot[],
  expectedFormat?: PageFormat,
): SlideFitMeasurement[] {
  return snapshots.map((snapshot) => ({
    slideId: snapshot.slideId,
    violations: evaluateSlideGeometry(snapshot, expectedFormat),
  }));
}

const CONSERVATIVE_CHAR_BUDGET: Readonly<Record<string, number>> = {
  'opener:text-only': 3200,
  'opener:photo-right': 1600,
  'opener:intro': 2600,
  'opener:photo-only': 360,
  'wide:text-left': 950,
  'wide:text-below': 420,
  'wide:full-bleed': 220,
  'pair:equal-height': 360,
  'pair:captions-below': 360,
};

/**
 * Deterministic, conservative non-Chromium fallback overflow check.
 * Used only when a hidden Electron window is unavailable (e.g. unit tests or headless preview
 * without Chromium). Real DOM geometry measurement in `createElectronPortfolioRenderer` is always
 * used for PDF export.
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

/**
 * Applies every requested `fontSizeStep` to the HTML renderer.
 * Since W1 unified all text tiers to one body scale (`14px` / `13px` A4 / `13px` intro),
 * `composeDeck` tier changes (`S -> M -> L`) no longer alter body font size.
 */
function computeRendererFontSizeSteps(
  composedDeck: Deck,
  hints: ReadonlyMap<SlideId, FitCheckHint>,
): Record<string, number> {
  const steps: Record<string, number> = {};
  for (const slide of composedDeck.slides) {
    const requested = hints.get(slide.id)?.fontSizeStep ?? 0;
    if (Number.isFinite(requested) && requested > 0) {
      steps[slide.id] = Math.floor(requested);
    }
  }
  return steps;
}

function canStepFontSizeDown(
  renderedSlide: RenderedSlide | undefined,
  format: PageFormat,
  currentStep: number,
): boolean {
  if (!renderedSlide) return false;
  const intro = renderedSlide.role === 'opener' && renderedSlide.variant === 'intro';
  const currentPx = resolveBodyFontSizePx(renderedSlide.tier, currentStep, { format, intro });
  const nextPx = resolveBodyFontSizePx(renderedSlide.tier, currentStep + 1, { format, intro });
  return nextPx < currentPx;
}

function slideHasBodyText(renderedSlide: RenderedSlide | undefined): boolean {
  if (!renderedSlide) return false;
  if (!renderedSlide.usedLayout.builtIn) return true;
  if (renderedSlide.role === 'pair') return false;
  if (renderedSlide.role === 'wide') {
    return renderedSlide.variant !== 'full-bleed' && renderedSlide.variant !== 'text-below';
  }
  if (renderedSlide.role === 'opener') {
    return renderedSlide.variant !== 'photo-only';
  }
  return true;
}

function canSplitSlide(deckSlide: DeckSlide | undefined, legacy: boolean): boolean {
  if (legacy) return true;
  return Boolean(deckSlide?.text.description?.trim());
}

function formatViolationClause(
  violation: FitViolation,
  options: {
    format: PageFormat;
    atFloor: boolean;
    bodySizePx: number | null;
  },
): string {
  switch (violation.kind) {
    case 'text-overflow':
      if (options.atFloor && options.bodySizePx !== null) {
        return `${violation.subject} still overflows its column at the minimum text size (${options.bodySizePx}px)`;
      }
      return `${violation.subject} overflows its column`;
    case 'text-overlap':
      return `${violation.subject} overlaps ${violation.target ?? 'other text'}`;
    case 'text-image-overlap':
      return `${violation.subject} overlaps ${violation.target ?? 'the photo'}`;
    case 'image-clipped':
      return `${violation.subject} is clipped at the edge of ${violation.target ?? 'the page'}`;
    case 'image-overlap':
      return `${violation.subject} overlaps ${violation.target ?? 'another photo'}`;
    case 'caption-overflow':
      return `${violation.subject} exceeds three lines and is clipped`;
    case 'caption-width':
      return `${violation.subject} is wider than ${violation.target ?? 'its photo'}`;
    case 'caption-misplaced':
      return `${violation.subject} does not sit directly below ${violation.target ?? 'its photo'}`;
    case 'caption-clipped':
      return `${violation.subject} extends past the edge of the page`;
    case 'page-overflow':
      return `page content overflows the ${options.format === 'a4-landscape' ? 'A4 landscape' : '16:9'} page`;
  }
}

function formatGuidance(violations: readonly FitViolation[]): string {
  const kinds = new Set(violations.map((v) => v.kind));
  const hasCaption =
    kinds.has('caption-overflow') ||
    kinds.has('caption-width') ||
    kinds.has('caption-misplaced') ||
    kinds.has('caption-clipped');
  const hasImage = kinds.has('image-clipped') || kinds.has('image-overlap');
  const hasText =
    kinds.has('text-overflow') ||
    kinds.has('text-overlap') ||
    kinds.has('text-image-overlap') ||
    kinds.has('page-overflow');

  if (hasCaption && !hasText && !hasImage) {
    return 'Shorten the caption or adjust the page layout.';
  }
  if (hasImage && !hasText && !hasCaption) {
    return 'Adjust the photo fit or page layout.';
  }
  return 'Shorten the text or adjust the page layout.';
}

function formatFitWarning(
  deck: Deck,
  slideIndex: number,
  deckSlide: DeckSlide | undefined,
  renderedSlide: RenderedSlide | undefined,
  measurement: SlideFitMeasurement,
  currentStep: number,
): DeckWarning {
  const pageNum = slideIndex >= 0 ? slideIndex + 1 : 1;
  const title = deckSlide?.text.title?.trim();
  const pageLabel =
    deckSlide?.kind === 'intro'
      ? `Page ${pageNum} (Intro)`
      : title
        ? `Page ${pageNum} (${title})`
        : `Page ${pageNum}`;

  const atFloor =
    slideHasBodyText(renderedSlide) && !canStepFontSizeDown(renderedSlide, deck.format, currentStep);
  const bodySizePx = renderedSlide?.bodySizePx ?? null;
  const clauses = measurement.violations.map((v) =>
    formatViolationClause(v, { format: deck.format, atFloor, bodySizePx }),
  );
  const guidance = formatGuidance(measurement.violations);
  const workId = deckSlide?.images.find((img) => img.workId)?.workId;

  return {
    kind: 'text-overflow',
    slideId: measurement.slideId,
    ...(workId !== undefined ? { workId } : {}),
    message: `${pageLabel}: ${clauses.join('; ')}. ${guidance}`,
  };
}

export interface RunFitCheckParams {
  snapshot: Snapshot;
  master: Master;
  version: Version;
  builtInLayouts?: Readonly<Record<LayoutRole, LoadedLayout>>;
  customLayouts?: readonly LoadedLayout[];
  builtInDir?: string;
  addedFonts?: readonly RenderFont[];
  tekaAccent?: string | null;
  mode: RenderMode;
  fontMode: FontMode;
  initialFitHints?: readonly FitCheckHint[];
  resolveImages: (deck: Deck) => Promise<ResolvedDeckImages> | ResolvedDeckImages;
  measureOverflow?: (html: string, deck: Deck) => Promise<SlideId[]> | SlideId[];
  measureFit?: (html: string, deck: Deck) => Promise<SlideFitMeasurement[]> | SlideFitMeasurement[];
}

export interface FitCheckResult {
  deck: Deck;
  rendered: RenderedDeck;
  fitHints: FitCheckHint[];
  fontSizeSteps: Record<string, number>;
  missingImages: PortfolioMissingImageWarning[];
  passes: number;
  violations: SlideFitMeasurement[];
}

/**
 * Runs up to `FIT_CHECK_MAX_PASSES` adaptation passes driven by actual rendered geometry:
 * - Steps body text size down toward W1 floors (12px works on 16:9 & A4, 11px intro) when
 *   remediable text/overlap/page violations are measured.
 * - Splits text across continuation pages only after reaching the text-size floor.
 * - Stops immediately when no text remediation applies (e.g. photo/caption geometry defects) or
 *   once the floor and pass cap are reached, emitting plain-English warnings naming each page
 *   and conflict.
 */
export async function runFitCheck(params: RunFitCheckParams): Promise<FitCheckResult> {
  if (!params.measureFit && !params.measureOverflow) {
    throw new Error('runFitCheck requires either measureFit or measureOverflow.');
  }

  const layoutManifests = buildLayoutManifestMap(params.customLayouts);
  const hintsMap = mergeHintList(params.initialFitHints);

  const composeAndRender = async () => {
    const fitHints = Array.from(hintsMap.values());
    const composed = composeDeck({
      snapshot: params.snapshot,
      master: params.master,
      version: params.version,
      addedFonts: params.addedFonts,
      tekaAccent: params.tekaAccent,
      ...(fitHints.length > 0 ? { fitHints } : {}),
      ...(layoutManifests ? { layouts: layoutManifests } : {}),
    });
    const fontSizeSteps = computeRendererFontSizeSteps(composed, hintsMap);
    const resolvedImages = await params.resolveImages(composed);
    const rendered = renderDeck(resolvedImages.deck, {
      mode: params.mode,
      fontMode: params.fontMode,
      builtInLayouts: params.builtInLayouts,
      customLayouts: params.customLayouts,
      builtInDir: params.builtInDir,
      addedFonts: params.addedFonts,
      fontSizeSteps,
    });
    return {
      deck: composed,
      rendered,
      fitHints,
      fontSizeSteps,
      missingImages: resolvedImages.missingImages,
    };
  };

  const measureCurrent = async (
    html: string,
    deck: Deck,
  ): Promise<SlideFitMeasurement[]> => {
    if (params.measureFit) {
      const measured = await params.measureFit(html, deck);
      return measured.filter((m) => m.violations.length > 0);
    }
    const ids = await params.measureOverflow!(html, deck);
    const uniqueIds = Array.from(new Set(ids));
    return uniqueIds.map((slideId) => ({
      slideId,
      violations: [{ kind: 'text-overflow' as const, subject: 'body text' }],
      legacy: true,
    }));
  };

  // Pass 0: baseline measurement.
  let current = await composeAndRender();
  let failing = await measureCurrent(current.rendered.html, current.deck);
  let passes = 0;

  while (failing.length > 0 && passes < FIT_CHECK_MAX_PASSES) {
    const slideById = new Map(current.deck.slides.map((s) => [s.id, s]));
    const renderedById = new Map(current.rendered.slides.map((s) => [s.slideId, s]));
    let changed = false;

    for (const measurement of failing) {
      const deckSlide = slideById.get(measurement.slideId);
      const renderedSlide = renderedById.get(measurement.slideId);
      const isRemediable =
        Boolean(measurement.legacy) ||
        measurement.violations.some((v) => BODY_TEXT_REMEDIABLE_VIOLATIONS.has(v.kind));
      if (!isRemediable || !slideHasBodyText(renderedSlide)) {
        continue;
      }

      const existing = hintsMap.get(measurement.slideId);
      const currentStep = Math.max(0, Math.floor(existing?.fontSizeStep ?? 0));

      if (canStepFontSizeDown(renderedSlide, current.deck.format, currentStep)) {
        hintsMap.set(measurement.slideId, {
          ...existing,
          slideId: measurement.slideId,
          fontSizeStep: currentStep + 1,
        });
        changed = true;
      } else if (!existing?.forceSplit && canSplitSlide(deckSlide, Boolean(measurement.legacy))) {
        hintsMap.set(measurement.slideId, {
          ...existing,
          slideId: measurement.slideId,
          ...(currentStep > 0 ? { fontSizeStep: currentStep } : {}),
          forceSplit: true,
        });
        changed = true;
      }
    }

    if (!changed) break;

    passes += 1;
    current = await composeAndRender();
    failing = await measureCurrent(current.rendered.html, current.deck);
  }

  // Final pass: never clip silently; record explicit plain-English warnings naming page + conflict.
  if (failing.length > 0) {
    const slideIndexById = new Map(current.deck.slides.map((s, idx) => [s.id, idx]));
    const slideById = new Map(current.deck.slides.map((s) => [s.id, s]));
    const renderedById = new Map(current.rendered.slides.map((s) => [s.slideId, s]));
    const failingIds = new Set(failing.map((m) => m.slideId));

    const warningList: DeckWarning[] = [];
    for (const measurement of failing) {
      const existing = hintsMap.get(measurement.slideId);
      const currentStep = Math.max(0, Math.floor(existing?.fontSizeStep ?? 0));
      hintsMap.set(measurement.slideId, {
        ...existing,
        slideId: measurement.slideId,
        overflows: true,
      });
      warningList.push(
        formatFitWarning(
          current.deck,
          slideIndexById.get(measurement.slideId) ?? -1,
          slideById.get(measurement.slideId),
          renderedById.get(measurement.slideId),
          measurement,
          currentStep,
        ),
      );
    }

    const sortWarnings = (warnings: readonly DeckWarning[]): DeckWarning[] => [
      ...warnings.filter((w) => !(w.kind === 'text-overflow' && w.slideId && failingIds.has(w.slideId))),
      ...warningList,
    ];

    current = {
      ...current,
      fitHints: Array.from(hintsMap.values()),
      deck: {
        ...current.deck,
        warnings: sortWarnings(current.deck.warnings),
      },
      rendered: {
        ...current.rendered,
        warnings: sortWarnings(current.rendered.warnings),
      },
    };
  }

  return {
    deck: current.deck,
    rendered: current.rendered,
    fitHints: current.fitHints,
    fontSizeSteps: current.fontSizeSteps,
    missingImages: current.missingImages,
    passes,
    violations: failing,
  };
}
