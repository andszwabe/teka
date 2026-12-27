import path from 'node:path';
import {
  ARTWORK_VARIANT_RE,
  ARTWORK_VIEW_VARIANT_RE,
  OTHER_FOLDER,
  extractFileExtensionSuffix,
} from './patterns';
import { TIER_TOKEN_IN_STEM_RE, tierToken, type NamingTier } from './tiers';
import { toNfc } from './unicode';
import { canonicalNameKey } from '../../shared/name-key';
import type { VaultNameParts } from '../../shared/profile';
import { DEFAULT_UNTITLED_WORD } from '../../shared/vocabularies';

export const MAX_FILENAME_CHARS = 100;
export const MAX_PATH_CHARS = 244;

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
// eslint-disable-next-line no-control-regex
const FORBIDDEN_FILENAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1f#%&{}+]/;

/**
 * The ASCII filename stem: `canonicalNameKey` first, so the suggestion index, the duplicate check and the file on
 * disk cannot disagree, then hyphens for the spaces and everything non-ASCII dropped. Only the filename layer is
 * ASCII; the key itself keeps Cyrillic and CJK so two non-Latin titles are never collapsed to the same empty string.
 */
export function sanitizeSlugAscii(input: string): string {
  return canonicalNameKey(input)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The same ASCII fold as `sanitizeSlugAscii`, keeping the capitals as typed: `Łukasz Żak` → `Lukasz-Zak`.
 * Only the vault folder uses it, because that name is a person's name.
 */
function sanitizeNameAscii(input: string): string {
  let out = '';
  for (const ch of toNfc(input)) {
    const slug = sanitizeSlugAscii(ch);
    if (!slug) out += /\p{M}/u.test(ch) ? '' : '-';
    else out += ch === ch.toLowerCase() ? slug : slug.charAt(0).toUpperCase() + slug.slice(1);
  }
  return out.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
}

const VAULT_FOLDER_SUFFIX = '_teka';

/**
 * `First-Second-Surname_teka`, or `Pseudonym_teka` when there is a pseudonym. Null when a part has no
 * letters a folder name can carry: the caller refuses, because dropping the part would misname the person.
 */
export function buildVaultFolderName(name: VaultNameParts): string | null {
  const parts = name.pseudonym
    ? [name.pseudonym]
    : [name.firstName, name.secondName, name.surname].filter((part) => part !== '');
  const slugs = parts.map(sanitizeNameAscii);
  if (slugs.length === 0 || slugs.includes('')) return null;
  return `${slugs.join('-')}${VAULT_FOLDER_SUFFIX}`;
}

export function yearToTwoDigitPrefix(year: string | number): string {
  const digits = String(year).replace(/\D/g, '');
  if (digits.length >= 2) return digits.slice(-2);
  return digits.padStart(2, '0');
}

export function formatNumberDot(val: number): string {
  const rounded = Math.round(val * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function formatDimensionsSlug(
  heightCm?: number | null,
  widthCm?: number | null,
  depthCm?: number | null,
): string | null {
  if (heightCm == null || widthCm == null || heightCm <= 0 || widthCm <= 0) {
    return null;
  }
  const parts = [formatNumberDot(heightCm), formatNumberDot(widthCm)];
  if (depthCm != null && depthCm > 0) {
    parts.push(formatNumberDot(depthCm));
  }
  return `${parts.join('x')}cm`;
}

export function formatDimensionsDisplay(
  heightCm?: number | null,
  widthCm?: number | null,
  depthCm?: number | null,
): string | null {
  if (heightCm == null || widthCm == null || heightCm <= 0 || widthCm <= 0) {
    return null;
  }
  const parts = [formatNumberDot(heightCm), formatNumberDot(widthCm)];
  if (depthCm != null && depthCm > 0) {
    parts.push(formatNumberDot(depthCm));
  }
  return `${parts.join(' × ')} cm`;
}

export interface ArtworkFolderParams {
  /** Kept for custom filename templates (`{yy}` / `{yyyy}`); it no longer prefixes the folder or file name. */
  year?: string | number;
  title: string;
  heightCm?: number | null;
  widthCm?: number | null;
  depthCm?: number | null;
  /** Used when `title` is empty: the artist's word, the plan date and the allocated counter. */
  untitled?: UntitledNaming;
}

/** Re-exported so the namer's callers keep one import; the value lives in the shared vocabulary. */
export { DEFAULT_UNTITLED_WORD };

export interface UntitledNaming {
  /** The artist's word, e.g. `untitled` or `bez tytułu`. Slugified for the stem only. */
  word: string;
  /** Plan date, `YYYY-MM-DD`. The creation date of an untitled work is not knowable. */
  dateIso: string;
  /** 1-based counter per (word, date) inside the destination folder; 1 has no suffix. */
  seq: number;
}

/**
 * `<word>-(YYYY-MM-DD)-NN`, the counter always present and always starting at 01 for that date.
 *
 * The counter exists for deduplication: two untitled works of the same day must never share a name, and Drive
 * conflict copies (`… (1)`) are not a naming scheme. A bare `<word>-(date)` would collide with `-01`, so the
 * suffix is never omitted.
 */
export function buildUntitledStem(naming: UntitledNaming): string {
  const wordSlug = sanitizeSlugAscii(naming.word) || sanitizeSlugAscii(DEFAULT_UNTITLED_WORD);
  const date = naming.dateIso.trim();
  const seq = Math.max(1, Math.floor(naming.seq));
  return `${wordSlug}-(${date})-${String(seq).padStart(2, '0')}`;
}

/** Reads the counter back out of a folder name, or `null` when it is not this scheme. */
export function parseUntitledSeq(
  stem: string,
  word: string,
  dateIso: string,
): number | null {
  const wordSlug = sanitizeSlugAscii(word) || sanitizeSlugAscii(DEFAULT_UNTITLED_WORD);
  // The suffix is optional on read only, so a folder named by an earlier build still counts towards the highest
  // number instead of being overlooked and collided with.
  const match = new RegExp(
    `^${wordSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\(${dateIso}\\)(?:-(\\d{2,}))?(?:_|$)`,
  ).exec(stem);
  if (!match) return null;
  const parsed = match[1] ? Number.parseInt(match[1], 10) : 1;
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * Next free counter in a destination folder. `reserved` carries the numbers this plan already
 * handed out, so two cards from one delivery never both become `-02`.
 */
export function allocateUntitledSeq(
  existing: readonly string[],
  word: string,
  dateIso: string,
  reserved: ReadonlySet<number> = new Set(),
): number {
  let highest = 0;
  for (const name of existing) {
    const seq = parseUntitledSeq(name, word, dateIso);
    if (seq !== null && seq > highest) highest = seq;
  }
  for (const seq of reserved) {
    if (seq > highest) highest = seq;
  }
  return highest + 1;
}

/**
 * The artwork's base stem: `<title-slug>_<dims>`, e.g. `field-notes_40x30cm`.
 *
 * The year is deliberately absent. Year is the parent folder's job (`2025/`), and repeating it inside the artwork
 * folder made every name longer than it needed to be while adding nothing a path did not already say.
 *
 * `other` alone is reserved: `<year>/other/` holds the files classified Other, never a work.
 */
export function buildArtworkBaseStem(params: ArtworkFolderParams): string {
  const titleSlug = params.title.trim()
    ? sanitizeSlugAscii(params.title)
    : params.untitled
      ? buildUntitledStem(params.untitled)
      : // Degenerate caller outside ingest with neither a title nor an untitled descriptor.
        'untitled';
  const dims = formatDimensionsSlug(params.heightCm, params.widthCm, params.depthCm);
  const suffix = dims ? `_${dims}` : '';
  const maxTitleLen = Math.max(8, MAX_FILENAME_CHARS - suffix.length);
  const clampedTitle = titleSlug.slice(0, maxTitleLen).replace(/-+$/, '');
  const stem = `${clampedTitle}${suffix}`;
  return stem === OTHER_FOLDER ? `${stem}-work` : stem;
}

export function buildArtworkFolderName(params: ArtworkFolderParams): string {
  return buildArtworkBaseStem(params);
}

export interface ArtworkFilenameParams extends ArtworkFolderParams {
  variant?: string | null;
  imageVariant?: string | null;
  sequence?: number | null;
  extension: string;
  template?: string;
  /** Tier token: `master`, `web` or `raw` (D-90). */
  tier?: NamingTier;
}

/**
 * Normalizes `imageVariant` into an ASCII slug for archive filenames while preventing
 * redundant or tier-ambiguous segments (matching `shotVariant`, `'master'`, or `'web'`).
 */
export function normalizeImageVariantForFilename(
  imageVariant?: string | null,
  shotVariant?: string | null,
): string {
  const slug = imageVariant ? sanitizeSlugAscii(imageVariant) : '';
  if (!slug) return '';
  const shotSlug = shotVariant ? sanitizeSlugAscii(shotVariant) : '';
  if ((shotSlug && slug === shotSlug) || slug === 'master' || slug === 'web') {
    return '';
  }
  return slug;
}

export function buildArtworkFilename(params: ArtworkFilenameParams): string {
  const ext = normalizeExtension(params.extension);
  const yy = params.year != null ? yearToTwoDigitPrefix(params.year) : '';
  const base = buildArtworkBaseStem(params);
  const dims = formatDimensionsSlug(params.heightCm, params.widthCm, params.depthCm) ?? '';
  const variant = params.variant ? sanitizeSlugAscii(params.variant) : '';
  const imageVariant = normalizeImageVariantForFilename(params.imageVariant, variant);
  const seq = params.sequence != null && params.sequence > 0 ? String(params.sequence).padStart(2, '0') : null;
  const token = params.tier ? tierToken(params.tier) : '';

  if (params.template) {
    const rendered = renderCustomTemplate(params.template, {
      yy,
      yyyy: params.year != null ? String(params.year).slice(0, 4) : '',
      title: sanitizeSlugAscii(params.title) || base,
      base,
      dims,
      variant,
      imagevariant: imageVariant,
      tier: token,
      seq: seq ?? '',
    });
    return clampFilenameWithExt(rendered, ext);
  }

  // `<base>_<tier>_<variant>[_<imageVariant>][_<NN>].<ext>` — the token sits right after the base so a flattened
  // folder still groups by tier, and the variant/imageVariant/sequence tail keeps its existing meaning.
  const tailParts = [token, variant, imageVariant, seq].filter((part): part is string =>
    Boolean(part),
  );
  const fullStem = [base, ...tailParts].join('_');
  const maxStem = Math.max(1, MAX_FILENAME_CHARS - ext.length);
  if (fullStem.length <= maxStem || tailParts.length === 0) {
    return clampFilenameWithExt(fullStem, ext);
  }

  const fixedTailLen = [token, variant, seq]
    .filter((part): part is string => Boolean(part))
    .reduce((sum, part) => sum + part.length + 1, 0);
  const maxImageVariantLen = Math.max(0, Math.min(32, maxStem - fixedTailLen - 9));
  const clampedImageVariant = imageVariant
    ? imageVariant.slice(0, maxImageVariantLen).replace(/[-_.]+$/, '')
    : '';
  const tail = [token, variant, clampedImageVariant, seq].filter(Boolean).join('_');
  if (!tail) {
    return clampFilenameWithExt(base, ext);
  }

  const maxBaseLen = Math.max(0, maxStem - tail.length - 1);
  const dimsSuffix = dims ? `_${dims}` : '';
  let trimmedBase: string;
  if (dimsSuffix && base.endsWith(dimsSuffix) && maxBaseLen >= dimsSuffix.length + 8) {
    const rawTitlePart = base.slice(0, -dimsSuffix.length);
    const clampedTitlePart = rawTitlePart
      .slice(0, maxBaseLen - dimsSuffix.length)
      .replace(/[-_.]+$/, '');
    trimmedBase = clampedTitlePart ? `${clampedTitlePart}${dimsSuffix}` : dims;
  } else {
    trimmedBase = base.slice(0, maxBaseLen).replace(/[-_.]+$/, '');
  }

  return clampFilenameWithExt(trimmedBase ? `${trimmedBase}_${tail}` : tail, ext);
}

export interface ExhibitionFolderParams {
  year: string | number;
  venue: string;
  showTitle: string;
}

export function buildExhibitionFolderName(params: ExhibitionFolderParams): string {
  const yy = yearToTwoDigitPrefix(params.year);
  const venueSlug = sanitizeSlugAscii(params.venue) || 'venue';
  const showSlug = sanitizeSlugAscii(params.showTitle) || 'exhibition';
  const combined = `${yy}_${venueSlug}_${showSlug}`;
  if (combined.length <= MAX_FILENAME_CHARS) return combined;
  const maxShow = Math.max(8, MAX_FILENAME_CHARS - yy.length - venueSlug.length - 2);
  return `${yy}_${venueSlug}_${showSlug.slice(0, maxShow).replace(/-+$/, '')}`;
}

export interface ExhibitionFilenameParams {
  year: string | number;
  showTitle: string;
  viewKind?: string | null;
  sequence: number;
  extension: string;
  template?: string;
  /** Tier token appended after the shot number: `master`, `web` or `raw`. Exhibition files stay flat. */
  tier?: NamingTier;
}

export function buildExhibitionFilename(params: ExhibitionFilenameParams): string {
  const ext = normalizeExtension(params.extension);
  const yy = yearToTwoDigitPrefix(params.year);
  const showSlug = sanitizeSlugAscii(params.showTitle) || 'exhibition';
  const viewKind = sanitizeSlugAscii(params.viewKind || 'install') || 'install';
  const seq = String(Math.max(1, params.sequence)).padStart(2, '0');

  if (params.template) {
    const rendered = renderCustomTemplate(params.template, {
      yy,
      yyyy: String(params.year).slice(0, 4),
      show: showSlug,
      view: viewKind,
      tier: params.tier ? tierToken(params.tier) : '',
      seq,
    });
    return clampFilenameWithExt(rendered, ext);
  }

  const token = params.tier ? `_${tierToken(params.tier)}` : '';
  const prefix = `${yy}_`;
  const tail = `_${viewKind}_${seq}${token}${ext}`;
  const maxShowLen = Math.max(8, MAX_FILENAME_CHARS - prefix.length - tail.length);
  const clampedShow = showSlug.slice(0, maxShowLen).replace(/-+$/, '') || 'show';
  return `${prefix}${clampedShow}${tail}`;
}

export interface OtherFilenameParams {
  year: string | number;
  /** The event's title for `<event>/other/`; null for `<year>/other/`. */
  showTitle: string | null;
  sequence: number;
  extension: string;
  tier: NamingTier;
}

/** `YY_<show-slug>_other_NN_<tier>.<ext>` in an event, `YY_other_NN_<tier>.<ext>` in a year. */
export function buildOtherFilename(params: OtherFilenameParams): string {
  const { year, showTitle, sequence, extension, tier } = params;
  if (showTitle !== null) {
    return buildExhibitionFilename({
      year,
      showTitle,
      viewKind: OTHER_FOLDER,
      sequence,
      extension,
      tier,
    });
  }
  const seq = String(Math.max(1, sequence)).padStart(2, '0');
  const stem = `${yearToTwoDigitPrefix(year)}_${OTHER_FOLDER}_${seq}_${tierToken(tier)}`;
  return `${stem}${normalizeExtension(extension)}`;
}

function normalizeExtension(extension: string): string {
  const clean = extension.trim().toLowerCase();
  if (!clean) return '';
  return clean.startsWith('.') ? clean : `.${clean}`;
}

function renderCustomTemplate(template: string, tokens: Record<string, string>): string {
  const replaced = template.replace(/\{([a-z]+)\}/gi, (_, key: string) => tokens[key.toLowerCase()] ?? '');
  return replaced
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '');
}

function clampFilenameWithExt(stem: string, ext: string): string {
  const safeStem = stem
    .replace(FORBIDDEN_FILENAME_CHARS_RE, '')
    .replace(/^[\s.]+|[\s.]+$/g, '') || 'file';
  const maxStem = Math.max(1, MAX_FILENAME_CHARS - ext.length);
  return `${safeStem.slice(0, maxStem).replace(/[-_.]+$/, '')}${ext}`;
}

/**
 * Builds a renamed filename preserving the constituent file's tier token (`_master`, `_web`),
 * darktable/RAW sidecar suffix (`.xmp`, `.acr`, `.CR3.xmp`, `_01.CR3.xmp`), or legacy suffix.
 */
export function buildRenamedFileName(currentFileNameNfc: string, newBaseName: string): string {
  const nfc = toNfc(currentFileNameNfc);
  const extSuffix = extractFileExtensionSuffix(nfc);
  const rawStem = nfc.slice(0, nfc.length - extSuffix.length);
  const cleanNewBase = toNfc(newBaseName).trim();
  if (/[\\/]/.test(cleanNewBase) || cleanNewBase.includes('..')) {
    throw new Error(
      `"${cleanNewBase}" is not a usable file name: it must not contain a slash, a backslash or "..".`,
    );
  }

  if (TIER_TOKEN_IN_STEM_RE.test(cleanNewBase)) {
    return `${cleanNewBase}${extSuffix}`;
  }

  const tokenMatch = rawStem.match(TIER_TOKEN_IN_STEM_RE);
  if (tokenMatch && tokenMatch.index !== undefined) {
    const token = tokenMatch[1];
    const afterToken = rawStem.slice(tokenMatch.index + tokenMatch[0].length);
    if (afterToken.length > 0) {
      const varMatch =
        cleanNewBase.match(ARTWORK_VARIANT_RE) ?? cleanNewBase.match(ARTWORK_VIEW_VARIANT_RE);
      if (varMatch && varMatch.index !== undefined) {
        const idx = varMatch.index;
        const prefix = cleanNewBase.slice(0, idx);
        const tail = cleanNewBase.slice(idx);
        const sep = tail.startsWith('_') ? '' : '_';
        return `${prefix ? `${prefix}_` : ''}${token}${sep}${tail}${extSuffix}`;
      }
    }
    return `${cleanNewBase}_${token}${extSuffix}`;
  }

  // Legacy compat: preserve existing _<n>px or _web suffixes on legacy renames.
  const pxMatch = rawStem.match(/_(\d{2,5})px$/i);
  if (pxMatch) {
    return `${cleanNewBase}${pxMatch[0]}${extSuffix}`;
  }
  if (/(?:^|.)_web$/i.test(rawStem) && /^\.jpe?g$/i.test(extSuffix)) {
    return `${cleanNewBase}_web${extSuffix}`;
  }
  return `${cleanNewBase}${extSuffix}`;
}

export interface PathValidationResult {
  valid: boolean;
  errors: string[];
}

export interface ValidateDestinationPathsOptions {
  /**
   * When given, only directory segments below `rootDir` are checked for forbidden chars /
   * Windows reserved names. Ancestor folders outside TEKA's vault (e.g. `Art & Photos`) are
   * outside TEKA's control and must not block edits.
   */
  rootDir?: string;
}

/**
 * Validates destination paths against SPEC.md & metadata-and-naming.md §4:
 * - NFC normalization
 * - Forbidden characters & control chars & URL hazards
 * - Leading/trailing spaces or dots
 * - Windows reserved names (CON, PRN, AUX, NUL, COM1-9, LPT1-9)
 * - Filename <= 100 chars, total path <= 244 chars
 * - Exact and case-insensitive collisions (for APFS safety)
 */
export function validateDestinationPaths(
  targetPaths: string[],
  options?: ValidateDestinationPathsOptions,
): PathValidationResult {
  const errors: string[] = [];
  const seenLower = new Map<string, string>();
  const rootNfc = options?.rootDir ? toNfc(path.resolve(options.rootDir)) : null;

  for (const rawPath of targetPaths) {
    const nfcPath = toNfc(rawPath);
    if (nfcPath.length > MAX_PATH_CHARS) {
      errors.push(`Path exceeds ${MAX_PATH_CHARS} chars (${nfcPath.length}): ${nfcPath}`);
    }

    const baseName = path.basename(nfcPath);
    if (baseName.length === 0) {
      errors.push(`Empty filename in path: ${nfcPath}`);
      continue;
    }

    if (baseName.length > MAX_FILENAME_CHARS) {
      errors.push(`Filename exceeds ${MAX_FILENAME_CHARS} chars (${baseName.length}): ${baseName}`);
    }

    if (FORBIDDEN_FILENAME_CHARS_RE.test(baseName)) {
      errors.push(`Forbidden characters in filename: ${baseName}`);
    }

    if (/^[\s.]|[\s.]$/.test(baseName)) {
      errors.push(`Leading or trailing space/dot in filename: ${baseName}`);
    }

    if (WINDOWS_RESERVED_RE.test(baseName)) {
      errors.push(`Windows reserved device name not allowed: ${baseName}`);
    }

    // Validate parent directory segments (skip empty root and Windows drive letter like C:).
    // When `rootDir` is supplied, only check segments strictly below the vault/folder root.
    let dirToCheck = path.dirname(nfcPath);
    if (rootNfc) {
      const targetDirNfc = toNfc(path.dirname(path.resolve(nfcPath)));
      const relDir = path.relative(rootNfc, targetDirNfc);
      if (relDir === '' || relDir === '.') {
        dirToCheck = '';
      } else if (!relDir.startsWith('..') && !path.isAbsolute(relDir)) {
        dirToCheck = relDir;
      }
    }
    const dirSegments = dirToCheck
      .split(/[/\\]+/)
      .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && !/^[a-z]:$/i.test(seg));
    for (const seg of dirSegments) {
      if (FORBIDDEN_FILENAME_CHARS_RE.test(seg)) {
        errors.push(`Forbidden characters in directory segment: ${seg}`);
      }
      if (WINDOWS_RESERVED_RE.test(seg)) {
        errors.push(`Windows reserved device name in directory segment: ${seg}`);
      }
    }

    const lowerPath = nfcPath.toLowerCase();
    const prior = seenLower.get(lowerPath);
    if (prior) {
      if (prior === nfcPath) {
        errors.push(`Duplicate destination path collision: ${nfcPath}`);
      } else {
        errors.push(`Case-insensitive APFS collision between "${prior}" and "${nfcPath}"`);
      }
    } else {
      seenLower.set(lowerPath, nfcPath);
    }
  }

  return { valid: errors.length === 0, errors };
}
