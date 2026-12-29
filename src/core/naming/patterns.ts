import type { ParsedWorkInfo } from '../../shared/types';
import { stripTierToken } from './tiers';
import { toNfc } from './unicode';

/**
 * The endings sync clients give a file they set aside. A photo with such a name is never trusted as the
 * original, so an ending an artist could type into a title only counts in a shape no title has.
 */
const CONFLICT_ENDINGS: readonly RegExp[] = [
  // Google Drive: "photo (1)"
  /\s+\(\d+\)$/,
  // Dropbox: "photo (Alice's conflicted copy 2026-12-01)", "photo (conflicted copy 2026-12-01 101500)"
  /\s+\((?:[^()]*\s)?conflicted copy(?:\s[^()]*)?(?:\(\d+\))?\)$/i,
  // The same without brackets, only with its date: "photo's conflicted copy 2026-12-01"
  /(?:['’]s)?\s+conflicted copy \d{4}-\d{2}-\d{2}$/i,
  // OneDrive adds the computer's name. Only the names Windows makes up count, and only with a digit in the
  // random part: "photo-DESKTOP-4F7K2QX". A name chosen by a person ("photo-STUDIO") looks like a title.
  /-(?:DESKTOP-(?=[A-Z]*\d)[A-Z0-9]{7}|LAPTOP-(?=[A-Z]*\d)[A-Z0-9]{8}|WIN-(?=[A-Z]*\d)[A-Z0-9]{11})(?:-\d{1,2})?$/,
  // iCloud: "photo 2". "Untitled 2" is a title, so this counts only behind a name TEKA made, which never
  // holds a space: "fog_40x30cm_web 2"
  /(?<=^\S*_(?:master|web|\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?){1,2}cm)(?:_\S*)?) (?:[2-9]|[1-9]\d)$/i,
];

/**
 * Matches trailing copy markers ONLY: " (1)", " (2)", " copy", " copy 2".
 * Deliberately NEVER strips trailing "_1", "-1", "_01", etc. because those denote
 * distinct shots (e.g. ABC1583.jpg vs ABC1583_1.jpg).
 */
const COPY_MARKER_WITH_PAREN_RE = /(?:\s+\(\d+\)|\s+copy(?:\s+\d+)?)+$/i;
const COPY_MARKER_TEXT_ONLY_RE = /(?:\s+copy(?:\s+\d+)?)+$/i;

/**
 * Matches TEKA measurement-based suffixes (e.g. `_4000px`, `_2400px`) so archived
 * master + web pairs stack cleanly back together on rescan.
 */
const MEASURED_DERIVATIVE_SUFFIX_RE = /^(.+)_(\d{2,5})px$/i;

/**
 * Matches TEKA dimensions tokens: e.g., 100x120cm, 45.5x60cm, 145x62x48cm
 */
const DIMENSIONS_TOKEN_RE = /(?:^|_)(\d+(?:\.\d+)?x\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)?cm)(?:_|$)/i;

/**
 * Matches TEKA artwork shot variants and optional deduplicated imageVariant segment
 */
const IMAGE_VARIANT_SEGMENT =
  '(?!(?:master|web|crop|wall|view|detail|angle|verso|\\d{2,3}|\\d{2,5}px|\\d+(?:\\.\\d+)?x\\d+(?:\\.\\d+)?(?:x\\d+(?:\\.\\d+)?)?cm)(?:_|$))([a-z0-9-]+)';

export const ARTWORK_VARIANT_RE = new RegExp(
  `(?:^|_)(crop|wall|detail|angle|verso)(?:_${IMAGE_VARIANT_SEGMENT})?(?:_\\d{2,3})?$`,
  'i',
);

export const ARTWORK_VIEW_VARIANT_RE = new RegExp(
  `(?:^|_)(view)(?:_${IMAGE_VARIANT_SEGMENT})?(?:_\\d{2,3})?$`,
  'i',
);

/**
 * Matches TEKA exhibition view kinds
 */
const EXHIBITION_VIEW_RE = /(?:^|_)(install|view|gallery|space|opening|exterior)(?:_\d{2,3})?$/i;

/** The folder inside an event or year folder that holds files classified Other. */
export const OTHER_FOLDER = 'other';

/**
 * Matches the name of a file classified Other: `26_quiet-room_other_01`, `26_other_01`
 */
const OTHER_NAME_RE = /(?:^|_)other_\d{2,3}$/i;

/**
 * Matches 4-digit year folder name: YYYY
 */
export const YEAR_FOLDER_RE = /^(19|20)\d{2}$/;

/**
 * Matches YY_ prefix on folders or filenames: e.g., 26_
 */
const YY_PREFIX_RE = /^(\d{2})_(.+)$/;

/**
 * Known RAW extensions used to strip darktable double-extension sidecars (e.g., stem.CR3.xmp, stem_01.ARW.xmp)
 */
const RAW_EXT_GROUP =
  'cr3|cr2|nef|nrw|arw|srf|sr2|raf|orf|rw2|pef|dng|srw|rwl|iiq|3fr|fff|erf|mrw|kdc|dcr|x3f|gpr|mos|mef';
const DARKTABLE_SIDECAR_RE = new RegExp(`(?:_\\d{2})?\\.(${RAW_EXT_GROUP})\\.xmp$`, 'i');

const TEXT_DOC_EXT_RE = /^\.(txt|md|docx|pdf|rtf)$/i;

function conflictEnding(stemNfc: string): string | null {
  for (const ending of CONFLICT_ENDINGS) {
    const match = ending.exec(stemNfc);
    if (match) return match[0];
  }
  return null;
}

export function isDriveConflictStem(stemNfc: string): boolean {
  return conflictEnding(toNfc(stemNfc)) !== null;
}

/**
 * The marker of a sync-conflict copy, e.g. `(1)` for `photo (1).jpg`; null for an ordinary name. A bare
 * number keeps its space (` 2`), so it is not mistaken for a digit elsewhere in the name.
 */
export function driveConflictMarker(fileNameNfc: string): string | null {
  const ending = conflictEnding(extractBaseStemNfc(fileNameNfc).baseStemNfc);
  if (ending === null) return null;
  return /^ \d+$/.test(ending) ? ending : ending.trim();
}

/**
 * Computes the canonical stem used for stack grouping:
 * - Unicode NFC normalization
 * - Trim + collapse repeated whitespace
 * - Strip copy markers only (" (1)", " copy", " copy 2")
 * - NEVER strip trailing "_1", "-1" or similar numeric suffixes (those are distinct shots)
 * - Case-insensitive lowercase key
 */
export function canonicalGroupStem(
  stemNfc: string,
  options: { preserveParenConflict?: boolean } = {},
): string {
  const collapsed = toNfc(stemNfc).trim().replace(/\s+/g, ' ');
  const re = options.preserveParenConflict ? COPY_MARKER_TEXT_ONLY_RE : COPY_MARKER_WITH_PAREN_RE;
  const stripped = collapsed.replace(re, '').trim();
  return (stripped || collapsed).toLowerCase();
}

/**
 * Returns the file's extension suffix in NFC, preserving darktable double-extension
 * RAW sidecars (e.g. `.CR3.xmp`, `_01.CR3.xmp`) and original extension casing.
 */
export function extractFileExtensionSuffix(fileNameNfc: string): string {
  const nfc = toNfc(fileNameNfc);
  const dtMatch = nfc.match(DARKTABLE_SIDECAR_RE);
  if (dtMatch && dtMatch.index !== undefined) {
    return nfc.slice(dtMatch.index);
  }
  const lastDot = nfc.lastIndexOf('.');
  return lastDot > 0 ? nfc.slice(lastDot) : '';
}

export function extractBaseStemNfc(fileNameNfc: string): {
  baseStemNfc: string;
  extension: string;
  isSidecar: boolean;
} {
  const nfc = toNfc(fileNameNfc);

  // Darktable sidecar: foo.CR3.xmp or foo_01.CR3.xmp
  const dtMatch = nfc.match(DARKTABLE_SIDECAR_RE);
  if (dtMatch && dtMatch.index !== undefined) {
    return {
      baseStemNfc: stripTierToken(nfc.slice(0, dtMatch.index)),
      extension: '.xmp',
      isSidecar: true,
    };
  }

  const lastDot = nfc.lastIndexOf('.');
  if (lastDot <= 0) {
    return { baseStemNfc: nfc, extension: '', isSidecar: false };
  }

  const ext = nfc.slice(lastDot).toLowerCase();
  let stem = nfc.slice(0, lastDot);
  const isSidecar = ext === '.xmp' || ext === '.acr' || ext === '.cos';

  if (isSidecar) {
    stem = stripTierToken(stem);
  } else if (!TEXT_DOC_EXT_RE.test(ext)) {
    // Current scheme: a tier token (`_master`, `_web`) marks the image kind. Strip it so master and
    // share of the same shot stack together on rescan.
    stem = stripTierToken(stem);
    // Legacy compat: measurement-based pixel suffix (e.g. `26_title_100x120cm_crop_4000px.jpg`).
    const pxMatch = stem.match(MEASURED_DERIVATIVE_SUFFIX_RE);
    if (pxMatch) {
      stem = pxMatch[1];
    } else if ((ext === '.jpg' || ext === '.jpeg') && /.+_web$/i.test(stem)) {
      // Legacy compat: resolve existing `*_web.jpg` / `*_web.jpeg` files on disk into the Master stack.
      stem = stem.slice(0, -4);
    }
  }

  return { baseStemNfc: stem, extension: ext, isSidecar };
}

const FILENAME_SEQUENCE_SUFFIX_RE = /_(\d{2,3})$/;

/**
 * Extracts a trailing `_NN` / `_NNN` sequence order from a filename stem
 * (used strictly as a fallback when the shot has no saved display order).
 * Deliberately ignores 4-digit years (`_2026`), dimensions (`100x120cm`),
 * leading prefixes (`01_view`), and zero (`_00`).
 */
export function extractFilenameSequenceOrder(baseStemNfc: string): number | null {
  const stripped = stripTierToken(toNfc(baseStemNfc).trim());
  const match = stripped.match(FILENAME_SEQUENCE_SUFFIX_RE);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

export function extractYearFromRelativePath(relativePathNfc: string): string | null {
  const segments = toNfc(relativePathNfc).split('/').filter(Boolean);
  for (const seg of segments) {
    if (YEAR_FOLDER_RE.test(seg)) return seg;
  }
  const last = segments[segments.length - 1] ?? '';
  // Legacy compat: derive year from YY_-prefixed artwork folders or filenames.
  const yy = last.match(YY_PREFIX_RE);
  if (yy) {
    const num = Number(yy[1]);
    return num >= 70 ? `19${yy[1]}` : `20${yy[1]}`;
  }
  return null;
}

export function humanizeSlug(slug: string): string {
  const cleaned = slug.replace(/[-_]+/g, ' ').trim();
  if (!cleaned) return slug;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function parseWorkInfoFromPath(
  baseStemNfc: string,
  relativeFolderNfc: string,
): ParsedWorkInfo {
  const stem = toNfc(baseStemNfc);
  const year = extractYearFromRelativePath(`${relativeFolderNfc}/${stem}`);

  const dimMatch = stem.match(DIMENSIONS_TOKEN_RE);
  const dimensionsRaw = dimMatch
    ? dimMatch[1]
        .toLowerCase()
        .replace(/cm$/i, '')
        .split('x')
        .join(' × ') + ' cm'
    : null;

  const varMatch =
    stem.match(ARTWORK_VARIANT_RE) ??
    stem.match(EXHIBITION_VIEW_RE) ??
    stem.match(ARTWORK_VIEW_VARIANT_RE);
  const shotVariant = varMatch ? varMatch[1].toLowerCase() : null;
  const imageVariant = varMatch?.[2] ? varMatch[2].toLowerCase() : null;

  // Attempt to derive a clean display title. Two schemes exist on disk:
  //   Legacy compat: `YY_<title>_<dims>_<variant>`
  //   Current: `<title>_<dims>_<tier>_<variant>` (the year lives in the parent folder)
  let title: string | null = null;
  // Legacy compat: strip leading YY_ prefix on older artwork filenames.
  const yyMatch = stem.match(YY_PREFIX_RE);
  if (yyMatch) {
    const parts = yyMatch[2].split('_');
    if (parts.length > 0 && parts[0]) {
      title = humanizeSlug(parts[0]);
    }
  } else {
    const withoutToken = stripTierToken(stem);
    const beforeDims = withoutToken.split(DIMENSIONS_TOKEN_RE)[0];
    const firstSeg = beforeDims.split('_').filter(Boolean)[0];
    if (firstSeg) {
      title = humanizeSlug(firstSeg);
    }
  }

  // Extract venue if folder matches YYYY/YY_<venue>_<show>
  let venue: string | null = null;
  const folderSegs = toNfc(relativeFolderNfc).split('/').filter(Boolean);
  const leafFolder = folderSegs[folderSegs.length - 1] ?? '';
  const folderYy = leafFolder.match(YY_PREFIX_RE);
  if (folderYy && !DIMENSIONS_TOKEN_RE.test(leafFolder)) {
    const parts = folderYy[2].split('_');
    if (parts.length >= 2) {
      venue = humanizeSlug(parts[0]);
    }
  }

  return { year, title, dimensionsRaw, shotVariant, imageVariant, venue };
}

export function looksLikeArtworkName(stemNfc: string, folderNameNfc: string): boolean {
  return (
    DIMENSIONS_TOKEN_RE.test(stemNfc) ||
    DIMENSIONS_TOKEN_RE.test(folderNameNfc) ||
    ARTWORK_VARIANT_RE.test(stemNfc)
  );
}

export function looksLikeOtherName(stemNfc: string): boolean {
  return OTHER_NAME_RE.test(stemNfc);
}

/** True for `<year>/other` and `<event>/other`; a folder of that name anywhere else means nothing. */
export function isOtherFolder(relativeFolderNfc: string): boolean {
  const segments = relativeFolderNfc.split('/').filter(Boolean);
  if (segments.pop()?.toLowerCase() !== OTHER_FOLDER) return false;
  const parent = segments.pop() ?? '';
  return (
    YEAR_FOLDER_RE.test(parent) ||
    (YY_PREFIX_RE.test(parent) && !DIMENSIONS_TOKEN_RE.test(parent))
  );
}

export function looksLikeExhibitionViewName(stemNfc: string, folderNameNfc: string): boolean {
  if (EXHIBITION_VIEW_RE.test(stemNfc)) return true;
  if (YY_PREFIX_RE.test(folderNameNfc) && !DIMENSIONS_TOKEN_RE.test(folderNameNfc)) {
    const rest = folderNameNfc.replace(YY_PREFIX_RE, '$2');
    return rest.includes('_');
  }
  return false;
}
