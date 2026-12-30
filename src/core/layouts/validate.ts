import { isValidLayoutId } from '../portfolio/ids';
import {
  PORTFOLIO_SCHEMA_VERSION,
  type DeckSlide,
  type LayoutId,
  type LayoutManifest,
  type LayoutRole,
  type TextTier,
} from '../portfolio/types';
import { computeAutoForeground } from './contrast';
import {
  auditRenderedHtml,
  auditStylesheetSource,
  auditTemplateSource,
  renderTemplateSafe,
  validateImageSrc,
} from './security';
import type { LayoutValidationIssue, LayoutValidationResult, LoadedLayout } from './types';

const VALID_ROLES = new Set<LayoutRole>(['opener', 'pair', 'wide']);
const VALID_TIERS = new Set<TextTier>(['none', 'S', 'M', 'L', 'XL']);
const VARIANT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_IMAGES_LIMIT = 12;

/** 1×1 neutral grey PNG data URI used for layout validation fixtures (no network). */
export const VALIDATION_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export const POLISH_SAMPLE_CHARS = 'ąćęłńóśźżĄĆĘŁŃÓŚŹŻ';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nullableText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Validates a raw `layout.json` object against the LayoutManifest contract.
 */
export function validateLayoutManifest(
  raw: unknown,
  expectedId?: LayoutId,
): { ok: true; manifest: LayoutManifest } | { ok: false; issues: LayoutValidationIssue[] } {
  const issues: LayoutValidationIssue[] = [];
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      issues: [{ area: 'manifest', message: 'layout.json must contain a JSON object.' }],
    };
  }

  if (raw.schema !== PORTFOLIO_SCHEMA_VERSION) {
    issues.push({
      area: 'manifest',
      message: `Expected schema ${PORTFOLIO_SCHEMA_VERSION}.`,
    });
  }

  let id = '';
  if (!isValidLayoutId(raw.id)) {
    issues.push({
      area: 'manifest',
      message: 'Layout id must be a lowercase slug (letters, digits, "-" or "_").',
    });
  } else {
    id = raw.id;
    if (expectedId !== undefined && id !== expectedId) {
      issues.push({
        area: 'manifest',
        message: `Layout id "${id}" does not match folder name "${expectedId}".`,
      });
    }
  }

  let name = '';
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    issues.push({ area: 'manifest', message: 'Layout name must be non-empty text.' });
  } else {
    name = raw.name.trim();
  }

  let role: LayoutRole = 'opener';
  if (typeof raw.role !== 'string' || !VALID_ROLES.has(raw.role as LayoutRole)) {
    issues.push({
      area: 'manifest',
      message: 'Layout role must be "opener", "pair", or "wide".',
    });
  } else {
    role = raw.role as LayoutRole;
  }

  const variants: string[] = [];
  if (!Array.isArray(raw.variants) || raw.variants.length === 0) {
    issues.push({ area: 'manifest', message: 'Layout must declare at least one variant.' });
  } else {
    const seen = new Set<string>();
    for (const item of raw.variants) {
      if (typeof item !== 'string' || !VARIANT_SLUG_RE.test(item)) {
        issues.push({
          area: 'manifest',
          message: 'Each variant must be a lowercase slug (letters, digits, "-" or "_").',
        });
        continue;
      }
      if (seen.has(item)) {
        issues.push({ area: 'manifest', message: `Duplicate variant "${item}".` });
        continue;
      }
      seen.add(item);
      variants.push(item);
    }
  }

  let minImages = 0;
  let maxImages = 0;
  if (!isPlainObject(raw.images)) {
    issues.push({ area: 'manifest', message: 'Layout images must specify min and max counts.' });
  } else {
    const min = raw.images.min;
    const max = raw.images.max;
    if (
      typeof min !== 'number' ||
      !Number.isInteger(min) ||
      min < 0 ||
      min > MAX_IMAGES_LIMIT
    ) {
      issues.push({
        area: 'manifest',
        message: `images.min must be a whole number from 0 to ${MAX_IMAGES_LIMIT}.`,
      });
    } else {
      minImages = min;
    }
    if (
      typeof max !== 'number' ||
      !Number.isInteger(max) ||
      max < 0 ||
      max > MAX_IMAGES_LIMIT
    ) {
      issues.push({
        area: 'manifest',
        message: `images.max must be a whole number from 0 to ${MAX_IMAGES_LIMIT}.`,
      });
    } else {
      maxImages = max;
    }
    if (minImages > maxImages) {
      issues.push({ area: 'manifest', message: 'images.min cannot be greater than images.max.' });
    }
  }

  const textTiers: TextTier[] = [];
  if (!Array.isArray(raw.textTiers) || raw.textTiers.length === 0) {
    issues.push({ area: 'manifest', message: 'Layout must declare at least one text tier.' });
  } else {
    const seen = new Set<string>();
    for (const tier of raw.textTiers) {
      if (typeof tier !== 'string' || !VALID_TIERS.has(tier as TextTier)) {
        issues.push({
          area: 'manifest',
          message: 'Each textTier must be "none", "S", "M", "L", or "XL".',
        });
        continue;
      }
      if (seen.has(tier)) {
        issues.push({ area: 'manifest', message: `Duplicate text tier "${tier}".` });
        continue;
      }
      seen.add(tier);
      textTiers.push(tier as TextTier);
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    manifest: {
      schema: PORTFOLIO_SCHEMA_VERSION,
      id,
      name,
      role,
      variants,
      images: { min: minImages, max: maxImages },
      textTiers,
    },
  };
}

/** Splits normalized text into paragraphs on blank lines; single newlines stay inside a paragraph. */
function paragraphList(value: string | null | undefined): string[] {
  if (typeof value !== 'string') return [];
  const trimmed = value.replace(/\r\n?/g, '\n').trim();
  if (!trimmed) return [];
  return trimmed
    .split(/\n[ \t]*\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * Builds the exact safe template context documented for TEKA Layouts.
 * Normalizes blank strings to `null` so Liquid `{% if %}` checks behave predictably.
 */
export function buildTemplateContext(
  slide: DeckSlide,
  variant: string,
  background: string,
  foreground: string,
): Record<string, unknown> {
  const images = slide.images.map((img) => {
    const check = validateImageSrc(img.src);
    if (!check.ok) {
      throw new Error(check.reason);
    }
    return {
      src: img.src.trim(),
      alt: img.alt,
      ratio: Number.isFinite(img.ratio) && img.ratio > 0 ? img.ratio : 1,
      fit: img.fit === 'cover' ? 'cover' : 'contain',
      title: img.showTitle ? nullableText(img.title) : null,
      description: img.showDescription ? nullableText(img.description) : null,
      paragraphs: img.showDescription ? paragraphList(img.description) : [],
      caption: img.showCaption ? nullableText(img.caption) : null,
    };
  });

  return {
    slide: {
      id: slide.id,
      role: slide.role,
      variant,
      tier: slide.tier,
      kind: slide.kind,
      pageIndex: slide.pageIndex,
    },
    text: {
      title: nullableText(slide.text.title),
      description: nullableText(slide.text.description),
      paragraphs: paragraphList(slide.text.description),
      contact: nullableText(slide.text.contact),
      year: nullableText(slide.text.year),
      meta: nullableText(slide.text.meta),
    },
    images,
    theme: {
      background,
      foreground,
      format: slide.theme.format,
    },
  };
}

function makeFixtureImages(count: number, labels: { title: string; caption: string; description: string }): DeckSlide['images'] {
  const images: DeckSlide['images'] = [];
  for (let i = 0; i < count; i += 1) {
    images.push({
      shotId: `sh_fixture${String(i).padStart(2, '0')}`,
      workId: `wk_fixture${String(i).padStart(2, '0')}`,
      src: VALIDATION_PIXEL_PNG,
      alt: `${labels.title} ${i + 1}`,
      ratio: i % 2 === 0 ? 0.75 : 1.33,
      orientation: i % 2 === 0 ? 'vertical' : 'horizontal',
      fit: 'contain',
      title: labels.title,
      description: labels.description,
      caption: labels.caption,
      showTitle: true,
      showDescription: true,
      showCaption: true,
    });
  }
  return images;
}

export interface ValidationFixture {
  label: 'short' | 'long' | 'empty' | 'polish';
  slide: DeckSlide;
}

/** Creates deterministic short, long, empty, and Polish fixtures matching a Layout manifest. */
export function createValidationFixtures(manifest: LayoutManifest): ValidationFixture[] {
  const defaultVariant = manifest.variants[0] ?? 'default';
  const defaultTier = manifest.textTiers[0] ?? 'S';
  const longTier: TextTier = manifest.textTiers.includes('L')
    ? 'L'
    : manifest.textTiers[manifest.textTiers.length - 1] ?? defaultTier;
  const imgCount = Math.max(manifest.images.min, Math.min(manifest.images.max, manifest.images.min === 0 ? 1 : manifest.images.min));
  const bg = '#FFFFFF';
  const fg = computeAutoForeground(bg);

  const makeSlide = (
    idSuffix: string,
    tier: TextTier,
    count: number,
    text: DeckSlide['text'],
    labels: { title: string; caption: string; description: string },
  ): DeckSlide => ({
    id: `sl_validate_${idSuffix}`,
    kind: 'work',
    sourceId: 'wk_validate',
    role: manifest.role,
    layoutId: manifest.id,
    variant: defaultVariant,
    tier,
    pinned: false,
    pageIndex: 0,
    text,
    images: makeFixtureImages(count, labels),
    theme: { background: bg, foreground: fg, format: '16:9' },
  });

  const longParagraph =
    'Marcel Broodthaers assembled painted studies and printed objects across four gallery rooms at Example Gallery. Each piece responds to light and quiet wall spacing without heavy frames or ornament. ';

  return [
    {
      label: 'short',
      slide: makeSlide(
        'short',
        manifest.textTiers.includes('S') ? 'S' : defaultTier,
        imgCount,
        {
          title: 'Untitled Study',
          description: 'Oil on linen, prepared for Example Gallery.',
          contact: 'contact@example.invalid',
        },
        {
          title: 'Untitled Study',
          caption: '2026 · Oil on linen · 80 × 60 cm',
          description: 'Short note.',
        },
      ),
    },
    {
      label: 'long',
      slide: makeSlide(
        'long',
        longTier,
        imgCount,
        {
          title: 'Exhibition Statement and Catalogue Notes',
          description: `${longParagraph.repeat(4)}\n\n${longParagraph.repeat(3)}`.trim(),
          contact: 'Example Gallery\nstudio@example.invalid',
        },
        {
          title: 'Room View',
          caption: '2026 · Mixed media · 120 × 180 cm',
          description: 'Longer descriptive caption for layout overflow checking.',
        },
      ),
    },
    {
      label: 'empty',
      slide: makeSlide(
        'empty',
        manifest.textTiers.includes('none') ? 'none' : defaultTier,
        manifest.images.min,
        {},
        { title: '', caption: '', description: '' },
      ),
    },
    {
      label: 'polish',
      slide: makeSlide(
        'polish',
        manifest.textTiers.includes('S') ? 'S' : defaultTier,
        imgCount,
        {
          title: `Wystawa próbna — ${POLISH_SAMPLE_CHARS}`,
          description: 'Zażółć gęślą jaźń. Katalog prac prezentowany w Example Gallery w Łodzi.',
          contact: 'Biuro · Łódź · przykład@example.invalid',
        },
        {
          title: 'Zażółć gęślą jaźń',
          caption: '2026 · Olej na płótnie · 100 × 70 cm',
          description: 'Opis próbny z polskimi znakami.',
        },
      ),
    },
  ];
}

function summarizeIssues(issues: readonly LayoutValidationIssue[]): string {
  if (issues.length === 0) return 'Layout is valid.';
  const first = issues
    .slice(0, 3)
    .map((i) => i.message)
    .join(' ');
  const extra = issues.length > 3 ? ` (+${issues.length - 3} more)` : '';
  return `This Layout could not be used: ${first}${extra}`;
}

/**
 * Validates a loaded Layout: manifest schema, template security, CSS security,
 * and trial renders across short, long, empty, and Polish fixtures plus every declared variant.
 */
export function validateLayout(layout: LoadedLayout): LayoutValidationResult {
  const issues: LayoutValidationIssue[] = [];

  const manifestCheck = validateLayoutManifest(layout.manifest, layout.id);
  if (!manifestCheck.ok) {
    issues.push(...manifestCheck.issues);
  }

  issues.push(...auditTemplateSource(layout.template));
  issues.push(...auditStylesheetSource(layout.style));

  // Only attempt fixture renders if static manifest & template checks passed.
  if (manifestCheck.ok && !issues.some((i) => i.area === 'template')) {
    const fixtures = createValidationFixtures(manifestCheck.manifest);
    const renderedOutputs: Array<{ label: string; html: string }> = [];

    for (const fixture of fixtures) {
      const variant = manifestCheck.manifest.variants[0] ?? 'default';
      try {
        const ctx = buildTemplateContext(fixture.slide, variant, '#FFFFFF', '#111111');
        const html = renderTemplateSafe(layout.template, ctx);
        renderedOutputs.push({ label: fixture.label, html });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        issues.push({
          area: 'render',
          message: `Failed to render ${fixture.label} fixture: ${msg}`,
        });
      }
    }

    // Also trial-render every secondary declared variant.
    for (const variant of manifestCheck.manifest.variants.slice(1)) {
      const base = fixtures[0].slide;
      try {
        const ctx = buildTemplateContext(base, variant, '#FFFFFF', '#111111');
        const html = renderTemplateSafe(layout.template, ctx);
        renderedOutputs.push({ label: `variant "${variant}"`, html });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        issues.push({
          area: 'render',
          message: `Failed to render variant "${variant}": ${msg}`,
        });
      }
    }

    for (const out of renderedOutputs) {
      const htmlIssues = auditRenderedHtml(out.html);
      for (const issue of htmlIssues) {
        issues.push({
          area: 'render',
          message: `Unsafe HTML in ${out.label} render: ${issue.message}`,
        });
      }
    }

    const polishOutput = renderedOutputs.find((o) => o.label === 'polish');
    if (polishOutput && manifestCheck.manifest.variants.length > 0) {
      const hasTitle = polishOutput.html.includes('Zażółć gęślą jaźń') || polishOutput.html.includes(POLISH_SAMPLE_CHARS);
      if (!hasTitle && fixtures.find((f) => f.label === 'polish')) {
        issues.push({
          area: 'render',
          message: 'Polish fixture rendered without preserving Polish characters.',
        });
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    summary: summarizeIssues(issues),
  };
}
