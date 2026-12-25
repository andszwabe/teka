import {
  mediumPartLabel,
  parseMediumParts,
  renderMediumParts,
  type MediumPart,
} from './medium-parts';
import { normalizeTitleQuery } from './title-matcher';
import type { ArtworkObjectEntry } from './types';

export interface ArtworkTypeDefinition {
  slug: string;
  label: string;
  volumetric: boolean;
}

export const ARTWORK_TYPE_SEEDS: readonly ArtworkTypeDefinition[] = [
  { slug: 'painting', label: 'Painting', volumetric: false },
  { slug: 'work_on_paper', label: 'Work on paper', volumetric: false },
  { slug: 'photograph', label: 'Photograph', volumetric: false },
  { slug: 'print', label: 'Print', volumetric: false },
  { slug: 'sculpture', label: 'Sculpture', volumetric: true },
  { slug: 'installation', label: 'Installation', volumetric: true },
  { slug: 'video', label: 'Video', volumetric: false },
  { slug: 'other', label: 'Other', volumetric: false },
];

/**
 * Medium suggestion pool: every material plain and every support with its `on` prefix,
 * so one list offers both pools (`oil`, `on canvas`).
 */
export const MEDIUM_SEEDS: readonly string[] = [
  'oil',
  'acrylic',
  'tempera',
  'gouache',
  'watercolour',
  'pastel',
  'crayon',
  'charcoal',
  'graphite',
  'ink',
  'collage',
  'mixed media',
  'on canvas',
  'on linen',
  'on paper',
  'on board',
  'on panel',
  'on wood',
  'on aluminium',
  'on fabric',
  'on glass',
  'on wall',
  'archival pigment print',
  'gelatin silver print',
  'screenprint',
  'lithograph',
  'etching',
  'ceramic',
  'bronze',
  'steel',
  'plaster',
  'textile',
  'found objects',
  'single-channel video',
];

export const VIEW_KIND_SEEDS: readonly string[] = [
  'Installation view',
  'Wide view',
  'Wall view',
  'Detail view',
  'Crop',
  'Studio view',
];

export const EVENT_KIND_SEEDS: readonly string[] = [
  'gallery',
  'museum',
  'fair',
  'biennial',
  'auction',
  'other',
];

/**
 * Curator autocomplete seeds. Historical figures only: TEKA never puts a living curator, artist or
 * gallery name in front of the user as an example, so these are long-dead curators of the
 * twentieth century whose names read as history rather than as a recommendation.
 */
export const CURATOR_SEEDS: readonly string[] = [
  'Harald Szeemann',
  'Walter Hopps',
  'Pontus Hultén',
  'Alfred H. Barr Jr.',
  'Seth Siegelaub',
  'Ryszard Stanisławski',
  'Janusz Bogucki',
  'Jean-Christophe Ammann',
];

export const PERSON_SEEDS: readonly string[] = [...CURATOR_SEEDS];

const ARTWORK_TYPE_BY_KEY = new Map<string, ArtworkTypeDefinition>();
for (const def of ARTWORK_TYPE_SEEDS) {
  ARTWORK_TYPE_BY_KEY.set(def.slug.toLowerCase(), def);
  ARTWORK_TYPE_BY_KEY.set(normalizeTitleQuery(def.label), def);
}

const VOLUMETRIC_SLUGS = new Set(
  ARTWORK_TYPE_SEEDS.filter((d) => d.volumetric).map((d) => d.slug),
);

export function parseMultiValueString(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(';')) {
    const clean = part.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = normalizeTitleQuery(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function deduplicateMultiValues(values: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    if (!raw) continue;
    const clean = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = normalizeTitleQuery(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function joinMultiValues(values: readonly (string | null | undefined)[]): string {
  return deduplicateMultiValues(values).join('; ');
}

export function normalizeArtworkTypeValue(raw: string): string {
  const clean = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  const byExact = ARTWORK_TYPE_BY_KEY.get(lower);
  if (byExact) return byExact.slug;
  const byNorm = ARTWORK_TYPE_BY_KEY.get(normalizeTitleQuery(clean));
  if (byNorm) return byNorm.slug;
  return clean;
}

export function formatArtworkTypeLabel(value: string): string {
  const clean = value.normalize('NFC').trim();
  if (!clean) return '';
  const def =
    ARTWORK_TYPE_BY_KEY.get(clean.toLowerCase()) ??
    ARTWORK_TYPE_BY_KEY.get(normalizeTitleQuery(clean));
  return def ? def.label : clean;
}

export function isKnownArtworkType(value: string): boolean {
  const clean = value.normalize('NFC').trim();
  if (!clean) return false;
  return (
    ARTWORK_TYPE_BY_KEY.has(clean.toLowerCase()) ||
    ARTWORK_TYPE_BY_KEY.has(normalizeTitleQuery(clean))
  );
}

/**
 * Resolves composable medium segments from an artwork entry.
 * Stored `mediumParts` win; otherwise the legacy `media` array or `medium` string is parsed
 * (`Oil on canvas` -> material `oil` + support `canvas`).
 */
export function resolveEntryMediumParts(
  entry?: Pick<ArtworkObjectEntry, 'medium' | 'media' | 'mediumParts'> | null,
): MediumPart[] {
  if (!entry) return [];
  if (Array.isArray(entry.mediumParts) && entry.mediumParts.length > 0) {
    return parseMediumParts(renderMediumParts(entry.mediumParts));
  }
  const raw =
    Array.isArray(entry.media) && entry.media.length > 0
      ? entry.media.join('; ')
      : (entry.medium ?? '');
  return parseMediumParts(raw);
}

/** Canonical rendered medium for an entry (`oil, charcoal on canvas`). */
export function renderEntryMedium(
  entry?: Pick<ArtworkObjectEntry, 'medium' | 'media' | 'mediumParts'> | null,
): string {
  return renderMediumParts(resolveEntryMediumParts(entry));
}

export { mediumPartLabel };

export function isVolumetricArtworkTypes(types: readonly string[] | null | undefined): boolean {
  if (!types || types.length === 0) return false;
  return types.some((t) => VOLUMETRIC_SLUGS.has(normalizeArtworkTypeValue(t)));
}

/**
 * Depth is never hidden: H, W and D render for every artwork type. Artwork type only
 * decides the quiet `optional` placeholder on the depth field, never whether it is shown
 * or required (requirement comes solely from the configured `requiredFields` list).
 */
export function depthFieldIsOptionalHint(
  types: readonly string[] | null | undefined,
): boolean {
  return !isVolumetricArtworkTypes(types);
}

export function resolveEntryMedia(
  entry?: Pick<ArtworkObjectEntry, 'medium' | 'media' | 'mediumParts'> | null,
): string[] {
  if (!entry) return [];
  if (Array.isArray(entry.media) && entry.media.length > 0) {
    return deduplicateMultiValues(entry.media);
  }
  if (Array.isArray(entry.mediumParts) && entry.mediumParts.length > 0) {
    const rendered = renderMediumParts(entry.mediumParts);
    return rendered ? [rendered] : [];
  }
  return parseMultiValueString(entry.medium);
}

export function resolveEntryTypes(
  entry?: Pick<ArtworkObjectEntry, 'artworkType' | 'artworkTypes'> | null,
): string[] {
  if (!entry) return [];
  const rawList =
    Array.isArray(entry.artworkTypes) && entry.artworkTypes.length > 0
      ? entry.artworkTypes
      : parseMultiValueString(entry.artworkType);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const norm = normalizeArtworkTypeValue(item);
    if (!norm) continue;
    const key = normalizeTitleQuery(norm);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
}

/** The word an untitled work is named with, until the artist sets their own. */
export const DEFAULT_UNTITLED_WORD = 'untitled';
