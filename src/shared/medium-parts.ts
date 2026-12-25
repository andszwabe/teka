import { normalizeTitleQuery } from './title-matcher';

/**
 * A medium is modelled as composable segments so materials and supports can be recombined:
 * `[oil] [charcoal] [on canvas]` renders canonically as `oil, charcoal on canvas`.
 *
 * - `material` — what the work is made of (oil, charcoal, collage, learned values).
 * - `support` — what it is made on (canvas, paper, wall, learned values), always rendered with an `on` prefix.
 */
export type MediumPartRole = 'material' | 'support';

export interface MediumPart {
  role: MediumPartRole;
  text: string;
}

export const MEDIUM_MATERIAL_SEEDS: readonly string[] = [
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
];

export const MEDIUM_SUPPORT_SEEDS: readonly string[] = [
  'canvas',
  'linen',
  'paper',
  'board',
  'panel',
  'wood',
  'aluminium',
  'fabric',
  'glass',
  'wall',
];

/** Spelling variants that collapse onto one canonical seed value. */
const SEED_ALIASES: Readonly<Record<string, string>> = {
  watercolor: 'watercolour',
  watercolors: 'watercolour',
  watercolours: 'watercolour',
  aluminum: 'aluminium',
};

const MATERIAL_SEED_BY_KEY = new Map<string, string>(
  MEDIUM_MATERIAL_SEEDS.map((seed) => [normalizeTitleQuery(seed), seed]),
);
const SUPPORT_SEED_BY_KEY = new Map<string, string>(
  MEDIUM_SUPPORT_SEEDS.map((seed) => [normalizeTitleQuery(seed), seed]),
);

export const ON_PREFIX_RE = /^on\s+/i;
const MATERIAL_ON_SUPPORT_RE = /^(.+?)\s+on\s+(.+)$/i;

export function cleanMediumText(raw: string | null | undefined): string {
  return (raw ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Resolves a seed spelling (incl. aliases) to its canonical lowercase form. */
function canonicalSeedValue(clean: string): string | null {
  const key = normalizeTitleQuery(clean);
  if (!key) return null;
  const alias = SEED_ALIASES[key];
  if (alias) return alias;
  return MATERIAL_SEED_BY_KEY.get(key) ?? SUPPORT_SEED_BY_KEY.get(key) ?? null;
}

/** Role of a bare token: material pool wins over support pool only when unambiguous. */
export function mediumPartRoleFor(text: string): MediumPartRole | null {
  const clean = cleanMediumText(text);
  if (!clean) return null;
  if (ON_PREFIX_RE.test(clean)) return 'support';
  const key = normalizeTitleQuery(clean.replace(ON_PREFIX_RE, ''));
  if (!key) return null;
  if (MATERIAL_SEED_BY_KEY.has(key)) return 'material';
  if (SUPPORT_SEED_BY_KEY.has(key)) return 'support';
  return null;
}

export function isKnownMediumPart(text: string): boolean {
  return mediumPartRoleFor(text) !== null;
}

/** Builds a normalized segment, keeping free-form text as typed but canonicalizing seed spellings. */
export function makeMediumPart(role: MediumPartRole, rawText: string): MediumPart | null {
  let clean = cleanMediumText(rawText);
  if (!clean) return null;
  if (role === 'support') clean = clean.replace(ON_PREFIX_RE, '');
  if (!clean) return null;
  const canonical = canonicalSeedValue(clean);
  return { role, text: canonical ?? clean };
}

/**
 * Parses typed input into one or more segments.
 * - `canvas`, `on canvas` -> support `canvas`
 * - `oil on canvas` -> material `oil` + support `canvas`
 * - `mixed media` -> material `mixed media` (not split on the inner space)
 */
export function parseMediumInput(raw: string | null | undefined): MediumPart[] {
  const clean = cleanMediumText(raw);
  if (!clean) return [];
  if (ON_PREFIX_RE.test(clean)) {
    const part = makeMediumPart('support', clean);
    return part ? [part] : [];
  }
  const matched = clean.match(MATERIAL_ON_SUPPORT_RE);
  if (matched) {
    const material = makeMediumPart('material', matched[1]);
    const support = makeMediumPart('support', matched[2]);
    if (material && support) return mergeMediumParts([material, support]);
  }
  const role = mediumPartRoleFor(clean) ?? 'material';
  const part = makeMediumPart(role, clean);
  return part ? [part] : [];
}

/**
 * Parses a stored medium string (canonical or legacy) into segments.
 * A legacy free-form string stays one material segment; `<material> on <support>` splits in two.
 * Multiple legacy values separated by `;` or `,` are parsed individually.
 */
export function parseMediumParts(raw: string | null | undefined): MediumPart[] {
  const clean = cleanMediumText(raw);
  if (!clean) return [];
  const segments = clean
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: MediumPart[] = [];
  for (const segment of segments) {
    out.push(...parseMediumInput(segment));
  }
  return mergeMediumParts(out);
}

function partKey(part: MediumPart): string {
  const text = part.role === 'support' ? part.text.replace(ON_PREFIX_RE, '') : part.text;
  return `${part.role}:${normalizeTitleQuery(text)}`;
}

/** Deduplicates segments and keeps materials before supports, preserving first-seen order. */
export function mergeMediumParts(parts: readonly MediumPart[]): MediumPart[] {
  const materials: MediumPart[] = [];
  const supports: MediumPart[] = [];
  const seen = new Set<string>();
  for (const raw of parts) {
    const part = makeMediumPart(raw.role, raw.text);
    if (!part) continue;
    const key = partKey(part);
    if (seen.has(key)) continue;
    seen.add(key);
    if (part.role === 'support') supports.push(part);
    else materials.push(part);
  }
  return [...materials, ...supports];
}

/**
 * Canonical render: materials joined by `, `, then `on ` + supports joined by ` and `.
 * `oil, charcoal on canvas`. No support -> just the materials.
 */
export function renderMediumParts(parts: readonly MediumPart[] | null | undefined): string {
  const merged = mergeMediumParts(parts ?? []);
  if (merged.length === 0) return '';
  const materials = merged.filter((p) => p.role === 'material').map((p) => p.text);
  const supports = merged.filter((p) => p.role === 'support').map((p) => p.text);
  if (supports.length === 0) return materials.join(', ');
  const supportText = `on ${supports.join(' and ')}`;
  return materials.length > 0 ? `${materials.join(', ')} ${supportText}` : supportText;
}

/** Chip label: supports render with the `on` prefix, materials plain. */
export function mediumPartLabel(part: MediumPart): string {
  return part.role === 'support' ? `on ${part.text}` : part.text;
}

/** Parses a serialized `medium_parts_json` column, tolerating malformed payloads. */
export function parseMediumPartsJson(raw: string | null | undefined): MediumPart[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const parts: MediumPart[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { role?: unknown; text?: unknown };
      if (rec.role !== 'material' && rec.role !== 'support') continue;
      if (typeof rec.text !== 'string') continue;
      const part = makeMediumPart(rec.role, rec.text);
      if (part) parts.push(part);
    }
    return mergeMediumParts(parts);
  } catch {
    return [];
  }
}

export function serializeMediumParts(parts: readonly MediumPart[]): string | null {
  const merged = mergeMediumParts(parts);
  return merged.length > 0 ? JSON.stringify(merged) : null;
}

/** Autocomplete options: one pool, supports offered as `on canvas`. */
export function mediumPartSuggestionValues(
  learnedMedia: readonly string[] = [],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    const key = normalizeTitleQuery(value);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(value);
  };
  for (const seed of MEDIUM_MATERIAL_SEEDS) push(seed);
  for (const seed of MEDIUM_SUPPORT_SEEDS) push(`on ${seed}`);
  for (const raw of learnedMedia) {
    for (const part of parseMediumParts(raw)) push(mediumPartLabel(part));
  }
  return out;
}
