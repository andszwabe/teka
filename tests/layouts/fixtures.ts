import type { Deck, DeckImage, DeckSlide, PageFormat } from '../../src/core/portfolio/types';
import { computeAutoForeground } from '../../src/core/layouts/contrast';
import { POLISH_SAMPLE_CHARS, VALIDATION_PIXEL_PNG } from '../../src/core/layouts/validate';

export { POLISH_SAMPLE_CHARS, VALIDATION_PIXEL_PNG };

function makeImage(overrides: Partial<DeckImage> = {}): DeckImage {
  return {
    shotId: 'sh_0000000000000001',
    workId: 'wk_0000000000000001',
    src: VALIDATION_PIXEL_PNG,
    alt: 'Marcel Broodthaers study',
    ratio: 0.75,
    orientation: 'vertical',
    fit: 'contain',
    title: 'Untitled Study',
    description: 'Oil on linen, photographed under diffused daylight.',
    caption: '2026 · Oil on linen · 80 × 60 cm',
    showTitle: true,
    showDescription: true,
    showCaption: true,
    ...overrides,
  };
}

function makeSlide(
  overrides: Partial<DeckSlide> & Pick<DeckSlide, 'id' | 'role' | 'layoutId' | 'variant' | 'tier'>,
  background = '#FFFFFF',
  format: PageFormat = '16:9',
): DeckSlide {
  return {
    kind: 'work',
    sourceId: overrides.id,
    pinned: false,
    pageIndex: 0,
    text: {},
    images: [],
    theme: {
      background,
      foreground: computeAutoForeground(background),
      format,
    },
    ...overrides,
  };
}

const MEDIUM_TEXT =
  'Marcel Broodthaers arranged painted panels and printed captions across the main hall of Example Gallery. Each surface stays matte and quiet, leaving generous room between works so light moves across the plaster wall without distraction.\n\nThe sequence moves from vertical studies to wide installation views, allowing proportions and material texture to dictate the rhythm of the room.';

const LONG_TEXT =
  'Marcel Broodthaers prepared this group of works for Example Gallery between 2024 and 2026. The catalogue gathers archival studies, painted boards, and small wall pieces built from ordinary studio materials.\n\nRather than hanging works in dense rows, the exhibition pairs quiet vertical frames with wide horizontal room views. Each wall section keeps wide margins and restrained captions below the image plane.\n\nNotes compiled during installation describe shifts in daylight, surface grain, and the spacing between neighbouring panels. These records remain attached to the artwork itself so every portfolio version inherits accurate titles, dates, media, and dimensions without manual retyping.';

export function buildAllVariantsFixtureDeck(format: PageFormat = '16:9'): Deck {
  const slides: DeckSlide[] = [
    // 1. opener / photo-right / tier S (off-white background)
    makeSlide(
      {
        id: 'sl_opener_photo_right_s',
        kind: 'intro',
        role: 'opener',
        layoutId: 'opener',
        variant: 'photo-right',
        tier: 'S',
        text: {
          title: 'Marcel Broodthaers',
          description: 'Selected paintings, objects, and installation views prepared for Example Gallery.',
          contact: 'Example Gallery\nhello@example.invalid',
        },
        images: [
          makeImage({
            shotId: 'sh_opener_01',
            alt: 'Portrait artwork by Marcel Broodthaers',
            ratio: 0.72,
            orientation: 'vertical',
            title: undefined,
            description: undefined,
            caption: undefined,
            showTitle: false,
            showDescription: false,
            showCaption: false,
          }),
        ],
      },
      '#F7F6F3',
      format,
    ),
    // 2. opener / photo-right / tier M
    makeSlide(
      {
        id: 'sl_opener_photo_right_m',
        kind: 'project-opener',
        role: 'opener',
        layoutId: 'opener',
        variant: 'photo-right',
        tier: 'M',
        text: {
          title: 'Quiet Rooms — 2026',
          description: MEDIUM_TEXT,
        },
        images: [
          makeImage({
            shotId: 'sh_opener_02',
            alt: 'Vertical study in quiet room',
            ratio: 0.75,
            orientation: 'vertical',
          }),
        ],
      },
      '#FFFFFF',
      format,
    ),
    // 3. opener / text-only / tier L (two balanced columns)
    makeSlide(
      {
        id: 'sl_opener_text_only_l',
        kind: 'work-text',
        role: 'opener',
        layoutId: 'opener',
        variant: 'text-only',
        tier: 'L',
        text: {
          title: 'Exhibition Statement',
          description: LONG_TEXT,
          contact: 'Example Gallery · Catalogue Note',
        },
        images: [],
      },
      '#FFFFFF',
      format,
    ),
    // 4. opener / text-only / tier XL (continuation)
    makeSlide(
      {
        id: 'sl_opener_text_only_xl',
        kind: 'continuation',
        role: 'opener',
        layoutId: 'opener',
        variant: 'text-only',
        tier: 'XL',
        pageIndex: 1,
        text: {
          title: 'Exhibition Statement (continued)',
          description: `${LONG_TEXT}\n\n${LONG_TEXT}`,
        },
        images: [],
      },
      '#D9D9D9',
      format,
    ),
    // 5. pair / equal-height / tier none
    makeSlide(
      {
        id: 'sl_pair_equal_height_none',
        role: 'pair',
        layoutId: 'pair',
        variant: 'equal-height',
        tier: 'none',
        images: [
          makeImage({
            shotId: 'sh_pair_01',
            workId: 'wk_pair_01',
            alt: 'First vertical study',
            ratio: 0.75,
            orientation: 'vertical',
            title: 'Study I',
            caption: '2025 · Oil on linen · 90 × 68 cm',
            description: undefined,
            showDescription: false,
          }),
          makeImage({
            shotId: 'sh_pair_02',
            workId: 'wk_pair_02',
            alt: 'Second vertical study',
            ratio: 0.8,
            orientation: 'vertical',
            title: 'Study II',
            caption: '2026 · Oil on linen · 85 × 68 cm',
            description: undefined,
            showDescription: false,
          }),
        ],
      },
      '#FFFFFF',
      format,
    ),
    // 6. pair / equal-height / tier S (with Polish text & mixed ratios)
    makeSlide(
      {
        id: 'sl_pair_equal_height_s_pl',
        role: 'pair',
        layoutId: 'pair',
        variant: 'equal-height',
        tier: 'S',
        text: {
          title: `Dwie prace — ${POLISH_SAMPLE_CHARS}`,
          description: 'Zażółć gęślą jaźń. Zestawienie dwóch obrazów z Example Gallery w Łodzi.',
        },
        images: [
          makeImage({
            shotId: 'sh_pair_03',
            alt: 'Praca pionowa z Łodzi',
            ratio: 0.7,
            orientation: 'vertical',
            title: 'Zażółć gęślą jaźń',
            caption: '2026 · Olej na płótnie · 100 × 70 cm',
            description: 'Światło dzienne.',
          }),
          makeImage({
            shotId: 'sh_pair_04',
            alt: 'Widok poziomy wystawy',
            ratio: 1.45,
            orientation: 'horizontal',
            title: `Widok sali ${POLISH_SAMPLE_CHARS}`,
            caption: '2026 · Dokumentacja wystawy · Example Gallery',
            description: 'Ściana północna.',
          }),
        ],
      },
      '#FFFFFF',
      format,
    ),
    // 7. wide / text-below / tier S
    makeSlide(
      {
        id: 'sl_wide_text_below_s',
        role: 'wide',
        layoutId: 'wide',
        variant: 'text-below',
        tier: 'S',
        text: {
          title: 'North Wall Installation',
          description: 'Wide view of three mounted panels in afternoon light.',
        },
        images: [
          makeImage({
            shotId: 'sh_wide_01',
            alt: 'North wall installation view',
            ratio: 1.6,
            orientation: 'horizontal',
            caption: '2026 · Mixed media · 120 × 210 cm',
            description: undefined,
            showDescription: false,
          }),
        ],
      },
      '#FFFFFF',
      format,
    ),
    // 8. wide / text-left / tier M
    makeSlide(
      {
        id: 'sl_wide_text_left_m',
        role: 'wide',
        layoutId: 'wide',
        variant: 'text-left',
        tier: 'M',
        text: {
          title: 'Room II — South View',
          description: MEDIUM_TEXT,
        },
        images: [
          makeImage({
            shotId: 'sh_wide_02',
            alt: 'South wall wide photograph',
            ratio: 1.5,
            orientation: 'horizontal',
            caption: '2026 · Archival pigment print · 100 × 150 cm',
          }),
        ],
      },
      '#111111',
      format,
    ),
    // 9. wide / full-bleed / tier none
    makeSlide(
      {
        id: 'sl_wide_full_bleed_none',
        role: 'wide',
        layoutId: 'wide',
        variant: 'full-bleed',
        tier: 'none',
        images: [
          makeImage({
            shotId: 'sh_wide_03',
            alt: 'Full bleed exhibition overview',
            ratio: 1.78,
            orientation: 'horizontal',
            fit: 'cover',
            title: undefined,
            caption: undefined,
            description: undefined,
            showTitle: false,
            showCaption: false,
            showDescription: false,
          }),
        ],
      },
      '#111111',
      format,
    ),
  ];

  return {
    schema: 1,
    versionId: 'fixture-portfolio',
    versionName: 'Marcel Broodthaers — Fixture Portfolio',
    format,
    slides,
    warnings: [],
  };
}
