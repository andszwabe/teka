import path from 'node:path';
import {
  buildArtworkBaseStem,
  buildArtworkFilename,
  normalizeImageVariantForFilename,
  sanitizeSlugAscii,
  validateDestinationPaths,
  type ArtworkFolderParams,
} from '../naming/engine';
import { extractFileExtensionSuffix } from '../naming/patterns';
import { TIER_TOKEN_IN_STEM_RE, tierToken, type NamingTier } from '../naming/tiers';
import { toNfc } from '../naming/unicode';
import type { FileRename } from './artwork-rename';

/**
 * Changing a shot's variant (`crop` → `wall`) is a metadata edit, but the file name carries the variant too: a
 * `Save Metadata` that only writes XMP leaves the folder saying `crop` while the picture says `wall`. This module is
 * the plan half of the fix. It works out which of the artwork's own files must be renamed to what, and refuses the
 * whole plan when the answer is not obviously safe.
 *
 * The contract is `planArtworkRename`'s: `conflicts` non-empty means do not execute any of it. Nothing here touches the
 * disk, the index or Electron — it is a pure function over paths the caller already listed, so it is unit-testable in
 * plain Node and the execution step (journal, rename, metadata write) can be built and reviewed on its own.
 */

export interface ShotVariantRenameInput {
  /** Absolute artwork folder. */
  folderPath: string;
  /** The folder's name after this save, when the same save also renames it. Defaults to the name in `folderPath`. */
  folderName?: string;
  /** Every file under it, absolute, including files in `<base>_master/`. */
  filePaths: readonly string[];
  title: string;
  year: string;
  heightCm: number | null;
  widthCm: number | null;
  depthCm?: number | null;
  untitled?: boolean;
  untitledWord?: string;
  /** What the file names carry now; `''` (or null) when there is none. */
  fromVariant: string;
  /** The new variant; null or `''` removes the segment. */
  toVariant: string | null;
  /** Optional secondary image variant on disk now; empty/null when none. */
  fromImageVariant?: string | null;
  /** New secondary image variant; null or '' removes the segment. */
  toImageVariant?: string | null;
}

export interface ShotVariantRenamePlan {
  fileRenames: FileRename[];
  /** Absolute paths deliberately left alone. */
  untouched: string[];
  /** Reasons to refuse; empty means safe to execute. */
  conflicts: string[];
}

/** A file name is only ever rebuilt to the same shape, so running out of numbers means the folder is pathological. */
const MAX_ESCALATION = 999;

const UNTITLED_FOLDER_RE = /^(.*?)-\((\d{4}-\d{2}-\d{2})\)(?:-(\d{1,}))?(?:_|$)/;

/** A trailing segment is a sequence only when it is written the way the namer writes it (`_02`, never `_2`). */
const SEQUENCE_SEGMENT_RE = /^\d{2,}$/;

interface StemParts {
  /** Everything before the tier token — the artwork base as it appears on disk. */
  base: string;
  tier: NamingTier;
  /** Variant / image-variant segments as written on disk, unsanitised. Empty when the name carries none. */
  segments: string[];
  /** Sequence text (`02`), or null. */
  sequence: string | null;
}

/**
 * Splits `<base>_<tier>[_<variant>][_<imageVariant>][_<NN>]` into its parts. A stem with no tier token belongs to
 * somebody else (a camera original, a sidecar, a stray export), and the caller leaves it alone.
 */
function splitStem(stem: string): StemParts | null {
  const match = TIER_TOKEN_IN_STEM_RE.exec(stem);
  if (!match || match.index === undefined) return null;

  const tier = match[1].toLowerCase();
  if (tier !== 'master' && tier !== 'web') return null;

  const base = stem.slice(0, match.index);
  const tail = stem.slice(match.index + match[0].length).replace(/^_/, '');
  const segments = tail ? tail.split('_').filter(Boolean) : [];

  let sequence: string | null = null;
  const last = segments[segments.length - 1];
  if (last !== undefined && SEQUENCE_SEGMENT_RE.test(last)) {
    sequence = segments.pop() ?? null;
  }

  return { base, tier, segments, sequence };
}

function normalizeVariantPair(
  variant: string | null | undefined,
  imageVariant: string | null | undefined,
): { variant: string; imageVariant: string; tailKey: string } {
  const normVariant = sanitizeSlugAscii(variant ?? '');
  const normImage = normalizeImageVariantForFilename(imageVariant, normVariant);
  const tailKey = [normVariant, normImage].filter(Boolean).join('_');
  return { variant: normVariant, imageVariant: normImage, tailKey };
}

function stemTailKey(segments: readonly string[]): string {
  return segments.map((seg) => sanitizeSlugAscii(seg)).filter(Boolean).join('_');
}

function isInsideFolder(folderPath: string, candidate: string): boolean {
  const rel = path.relative(folderPath, candidate);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function untitledParts(folderName: string): { word: string; dateIso: string; seq: number } | null {
  const match = UNTITLED_FOLDER_RE.exec(folderName);
  if (!match) return null;
  const word = match[1]?.trim() || 'untitled';
  const dateIso = match[2];
  const parsedSeq = match[3] ? Number.parseInt(match[3], 10) : 1;
  const seq = Number.isFinite(parsedSeq) && parsedSeq > 0 ? parsedSeq : 1;
  return { word, dateIso, seq };
}

/**
 * What the namer needs to rebuild this artwork's file names, or `null` when only the folder name can say: a work whose
 * title was cleared keeps the folder it was filed in, and the folder name is the base its files carry.
 */
function buildFolderParams(
  input: ShotVariantRenameInput,
  folderName: string,
): ArtworkFolderParams | null {
  const dimensions = {
    year: input.year,
    heightCm: input.heightCm,
    widthCm: input.widthCm,
    depthCm: input.depthCm ?? null,
  };

  const title = input.title.trim();
  if (title) return { ...dimensions, title };

  // An untitled work's base is `<word>-(<date>)-NN_<dims>`; the date and counter were frozen when the work was created
  // and the folder carries them, so they are read back rather than re-invented from today's clock.
  const parsed = untitledParts(folderName);
  if (!parsed) return null;

  return {
    ...dimensions,
    title: '',
    untitled: {
      word: input.untitledWord?.trim() || parsed.word,
      dateIso: parsed.dateIso,
      seq: parsed.seq,
    },
  };
}

/** The name the namer would write for this tier, variant, imageVariant and sequence, before any clamping. */
function canonicalName(
  baseStem: string,
  tier: NamingTier,
  variant: string,
  imageVariant: string,
  sequence: number | null,
  extSuffix: string,
): string {
  const parts = [baseStem, tierToken(tier)];
  if (variant) parts.push(variant);
  if (imageVariant) parts.push(imageVariant);
  if (sequence !== null) parts.push(String(sequence).padStart(2, '0'));
  return `${parts.join('_')}${extSuffix}`;
}

/**
 * Builds the new file name with the naming engine, then keeps the extension the file already had: the engine lowercases
 * extensions, and a variant change must not quietly re-case `.JPG`. Without params the base is kept as it is on disk;
 * `validateDestinationPaths` still refuses a result that is too long or unsafe.
 */
function buildTargetName(
  params: ArtworkFolderParams | null,
  baseStem: string,
  tier: NamingTier,
  variant: string,
  imageVariant: string,
  sequence: number | null,
  extSuffix: string,
): string {
  if (!params) return canonicalName(baseStem, tier, variant, imageVariant, sequence, extSuffix);
  const placeholderExt = extSuffix.startsWith('.')
    ? extSuffix
    : `.${'x'.repeat(Math.max(1, extSuffix.length - 1))}`;
  const assembled = buildArtworkFilename({
    ...params,
    tier,
    variant: variant || null,
    imageVariant: imageVariant || null,
    sequence,
    extension: placeholderExt,
  });
  const assembledExt = extractFileExtensionSuffix(assembled);
  return `${assembled.slice(0, assembled.length - assembledExt.length)}${extSuffix}`;
}

/**
 * Plans the renames that bring a shot's file names back in line with its variant.
 *
 * Only the artwork's own files move, and within them only the variant segment: tier token, `_NN` sequence and extension
 * are carried over untouched. A target that is already taken — on disk or by an earlier rename in this same plan — is
 * escalated to the next free `_NN` rather than overwriting, and the comparison is case-insensitive because the archive
 * may sit on APFS. Any doubt (a path outside the folder, a name that cannot be rebuilt faithfully, unsafe characters)
 * becomes a conflict and the plan carries no renames at all.
 */
export function planShotVariantRename(input: ShotVariantRenameInput): ShotVariantRenamePlan {
  const folderPath = toNfc(path.resolve(input.folderPath));
  const conflicts: string[] = [];
  const folderName = toNfc(input.folderName ?? path.basename(folderPath));
  const params = buildFolderParams(input, folderName);

  const from = normalizeVariantPair(input.fromVariant, input.fromImageVariant);
  const to = normalizeVariantPair(input.toVariant, input.toImageVariant);

  const inside: string[] = [];
  const outside: string[] = [];
  const uniquePaths = Array.from(
    new Set(input.filePaths.map((filePath) => toNfc(path.resolve(filePath)))),
  ).sort();
  for (const filePath of uniquePaths) {
    (isInsideFolder(folderPath, filePath) ? inside : outside).push(filePath);
  }

  for (const filePath of outside) {
    conflicts.push(
      `"${path.basename(filePath)}" is outside the artwork folder, so it cannot be renamed with this shot.`,
    );
  }

  if (from.tailKey === to.tailKey) {
    conflicts.push(
      from.tailKey
        ? `The old and new variants are both "${from.tailKey}", so the file names would not change.`
        : 'There is no variant to add or remove: the old and new variants are both empty.',
    );
  }

  if (conflicts.length > 0) {
    return { fileRenames: [], untouched: inside, conflicts };
  }

  // An empty `from.tailKey` means the names on disk carry no variant segment. This plan only ever swaps or drops the
  // segment that is there; a file with none is left alone, because there is nothing to replace and inventing a name is
  // the caller's decision, not this plan's.
  if (!from.tailKey) {
    return { fileRenames: [], untouched: inside, conflicts: [] };
  }

  const baseStem = params ? buildArtworkBaseStem(params) : folderName;
  const occupied = new Set(inside.map((filePath) => filePath.toLowerCase()));
  const plannedTargets = new Set<string>();
  const fileRenames: FileRename[] = [];
  const untouched: string[] = [];

  for (const filePath of inside) {
    const fileName = path.basename(filePath);
    const extSuffix = extractFileExtensionSuffix(fileName);
    const stem = fileName.slice(0, fileName.length - extSuffix.length);
    const parts = splitStem(stem);

    // Somebody else's file: another artwork's shot, a camera original, a note. It is not ours to rename.
    if (!parts || parts.base !== baseStem) {
      untouched.push(filePath);
      continue;
    }

    // A shot that carries a different variant is not the shot this plan is about.
    if (stemTailKey(parts.segments) !== from.tailKey) {
      untouched.push(filePath);
      continue;
    }

    const parsedSequence = parts.sequence ? Number.parseInt(parts.sequence, 10) : null;
    if (
      parsedSequence !== null &&
      (!Number.isFinite(parsedSequence) ||
        parsedSequence <= 0 ||
        parts.sequence !== String(parsedSequence).padStart(2, '0'))
    ) {
      // A `_NN` this plan cannot reproduce faithfully (a stray `_2`, a `_002`) is a naming defect to surface, not a
      // segment to rewrite behind the artist's back.
      untouched.push(filePath);
      continue;
    }

    const directory = path.dirname(filePath);
    let sequence = parsedSequence;
    let targetPath = path.join(
      directory,
      buildTargetName(params, baseStem, parts.tier, to.variant, to.imageVariant, sequence, extSuffix),
    );
    let attempts = 0;

    while (
      (occupied.has(targetPath.toLowerCase()) || plannedTargets.has(targetPath.toLowerCase())) &&
      attempts < MAX_ESCALATION
    ) {
      sequence = (sequence ?? 1) + 1;
      targetPath = path.join(
        directory,
        buildTargetName(params, baseStem, parts.tier, to.variant, to.imageVariant, sequence, extSuffix),
      );
      attempts++;
    }

    if (attempts >= MAX_ESCALATION) {
      conflicts.push(
        `TEKA ran out of free numbers for "${fileName}" — every name through ${MAX_ESCALATION} is already taken.`,
      );
      break;
    }

    if (
      path.basename(targetPath) !==
      canonicalName(baseStem, parts.tier, to.variant, to.imageVariant, sequence, extSuffix)
    ) {
      // The namer's length/safety clamp changed more than the variant (usually the name became too long), so the
      // rebuilt name is no longer the same file with one segment swapped.
      conflicts.push(
        `The new name for "${fileName}" would break TEKA's file-name rules (too long or an unsafe character), ` +
          `so nothing is renamed.`,
      );
      break;
    }

    plannedTargets.add(targetPath.toLowerCase());
    fileRenames.push({ from: filePath, to: targetPath });
  }

  if (conflicts.length > 0) {
    // Refuse the whole plan: a half-renamed shot is worse than a stale name.
    return { fileRenames: [], untouched: inside, conflicts };
  }

  if (fileRenames.length === 0) {
    return { fileRenames: [], untouched, conflicts };
  }

  for (const rename of fileRenames) {
    if (!isInsideFolder(folderPath, rename.to)) {
      conflicts.push(
        `The new name for "${path.basename(rename.from)}" would leave the artwork folder, so nothing is renamed.`,
      );
    }
  }

  const validation = validateDestinationPaths(
    fileRenames.map((rename) => rename.to),
    { rootDir: folderPath },
  );
  if (!validation.valid) {
    for (const error of validation.errors) {
      conflicts.push(`The new file name cannot be written: ${error}`);
    }
  }

  if (conflicts.length > 0) {
    return { fileRenames: [], untouched: inside, conflicts };
  }

  return { fileRenames, untouched, conflicts };
}

/**
 * Adds a variant segment to files whose names carry none (`…_master.jpg` → `…_master_wall.jpg`).
 *
 * `planShotVariantRename` deliberately only swaps or drops a segment that is already on disk: inventing a name is the
 * caller's decision. The save path makes that decision when the artist sets a variant on a shot that was previously
 * plain, and needs exactly the same safety contract — every candidate rebuilt by the namer, collisions escalated instead
 * of overwritten, extension case and `_NN` sequence kept, and any doubt returning no renames at all.
 */
export function planShotVariantAdd(input: ShotVariantRenameInput): ShotVariantRenamePlan {
  const folderPath = toNfc(path.resolve(input.folderPath));
  const conflicts: string[] = [];
  const folderName = toNfc(input.folderName ?? path.basename(folderPath));
  const params = buildFolderParams(input, folderName);

  const from = normalizeVariantPair(input.fromVariant, input.fromImageVariant);
  const to = normalizeVariantPair(input.toVariant, input.toImageVariant);

  if (from.tailKey) {
    conflicts.push(
      `The file names already carry the variant "${from.tailKey}", so there is no variant to add.`,
    );
  }
  if (!to.tailKey) {
    conflicts.push('There is no variant to add: the new variant is empty.');
  }

  const inside: string[] = [];
  const outside: string[] = [];
  const uniquePaths = Array.from(
    new Set(input.filePaths.map((filePath) => toNfc(path.resolve(filePath)))),
  ).sort();
  for (const filePath of uniquePaths) {
    (isInsideFolder(folderPath, filePath) ? inside : outside).push(filePath);
  }

  for (const filePath of outside) {
    conflicts.push(
      `"${path.basename(filePath)}" is outside the artwork folder, so it cannot be renamed with this shot.`,
    );
  }

  if (conflicts.length > 0) {
    return { fileRenames: [], untouched: inside, conflicts };
  }

  const baseStem = params ? buildArtworkBaseStem(params) : folderName;
  const occupied = new Set(inside.map((filePath) => filePath.toLowerCase()));
  const plannedTargets = new Set<string>();
  const fileRenames: FileRename[] = [];
  const untouched: string[] = [];

  for (const filePath of inside) {
    const fileName = path.basename(filePath);
    const extSuffix = extractFileExtensionSuffix(fileName);
    const stem = fileName.slice(0, fileName.length - extSuffix.length);
    const parts = splitStem(stem);

    // Somebody else's file: another artwork's shot, a camera original, a note. It is not ours to rename.
    if (!parts || parts.base !== baseStem) {
      untouched.push(filePath);
      continue;
    }

    // This plan only adds where the name carries no variant; a shot that already has one belongs to
    // `planShotVariantRename`.
    if (stemTailKey(parts.segments) !== '') {
      untouched.push(filePath);
      continue;
    }

    const parsedSequence = parts.sequence ? Number.parseInt(parts.sequence, 10) : null;
    if (
      parsedSequence !== null &&
      (!Number.isFinite(parsedSequence) ||
        parsedSequence <= 0 ||
        parts.sequence !== String(parsedSequence).padStart(2, '0'))
    ) {
      untouched.push(filePath);
      continue;
    }

    const directory = path.dirname(filePath);
    let sequence = parsedSequence;
    let targetPath = path.join(
      directory,
      buildTargetName(params, baseStem, parts.tier, to.variant, to.imageVariant, sequence, extSuffix),
    );
    let attempts = 0;

    while (
      (occupied.has(targetPath.toLowerCase()) || plannedTargets.has(targetPath.toLowerCase())) &&
      attempts < MAX_ESCALATION
    ) {
      sequence = (sequence ?? 1) + 1;
      targetPath = path.join(
        directory,
        buildTargetName(params, baseStem, parts.tier, to.variant, to.imageVariant, sequence, extSuffix),
      );
      attempts++;
    }

    if (attempts >= MAX_ESCALATION) {
      conflicts.push(
        `TEKA ran out of free numbers for "${fileName}" — every name through ${MAX_ESCALATION} is already taken.`,
      );
      break;
    }

    if (
      path.basename(targetPath) !==
      canonicalName(baseStem, parts.tier, to.variant, to.imageVariant, sequence, extSuffix)
    ) {
      conflicts.push(
        `The new name for "${fileName}" would break TEKA's file-name rules (too long or an unsafe character), ` +
          `so nothing is renamed.`,
      );
      break;
    }

    plannedTargets.add(targetPath.toLowerCase());
    fileRenames.push({ from: filePath, to: targetPath });
  }

  if (conflicts.length > 0) {
    return { fileRenames: [], untouched: inside, conflicts };
  }

  if (fileRenames.length === 0) {
    return { fileRenames: [], untouched, conflicts };
  }

  for (const rename of fileRenames) {
    if (!isInsideFolder(folderPath, rename.to)) {
      conflicts.push(
        `The new name for "${path.basename(rename.from)}" would leave the artwork folder, so nothing is renamed.`,
      );
    }
  }

  const validation = validateDestinationPaths(
    fileRenames.map((rename) => rename.to),
    { rootDir: folderPath },
  );
  if (!validation.valid) {
    for (const error of validation.errors) {
      conflicts.push(`The new file name cannot be written: ${error}`);
    }
  }

  if (conflicts.length > 0) {
    return { fileRenames: [], untouched: inside, conflicts };
  }

  return { fileRenames, untouched, conflicts };
}
