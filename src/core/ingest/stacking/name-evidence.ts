import { toNfc } from '../../naming/unicode';
import { directoryHintForSegments } from './tiers';
import { tokenize, tokenizeWithPositions, type PositionedToken } from './tokens';

/**
 * What one name and its folders suggest, as keys to look up and attributes that keep everything a key
 * leaves out. Evidence only: card membership and card ids still come from `tokens.ts`. A key is never
 * empty; a missing key is null.
 */

export type NameMarkerKind =
  | 'quality-prefix'
  | 'quality-word'
  | 'size'
  | 'edit-phrase'
  | 'leading-order'
  | 'trailing-number'
  | 'weak-word'
  | 'dimensions'
  | 'year'
  | 'date'
  | 'screenshot'
  | 'web-export';

export interface NameMarker {
  kind: NameMarkerKind;
  /** As written in the name. */
  text: string;
}

export interface CameraId {
  prefix: string;
  counter: string;
  /** `prefix` + `counter`; only meaningful within one delivery, because counters repeat. */
  id: string;
}

export interface NameEvidence {
  /** NFC, without the extension. */
  stem: string;
  /** Casefolded, separators collapsed, every digit kept. */
  exactKey: string | null;
  /** `exactKey` without quality markers; null when there were none. Needs a counterpart. */
  variantKey: string | null;
  /** The name without a trailing edit phrase. Needs a counterpart. */
  editKey: string | null;
  camera: CameraId | null;
  /** Without `detail`, `view`, dimensions and year. Weak: suggestions only. */
  titleKey: string | null;
  /** The name without an order number in front. Use only when a counterpart has this key. */
  leadingOrderKey: string | null;
  /** The name without a single digit at the end. Use only when a counterpart has this key. */
  trailingNumberKey: string | null;
  /** `Web_` is `low`, `Hr_` is `high`. */
  prefixQuality: 'high' | 'low' | null;
  webExport: { slug: string; number: string } | null;
  screenshot: boolean;
  /** `detail` or `view`. */
  weakWord: boolean;
  markers: NameMarker[];
}

export interface FolderContext {
  /** The directory as it is on disk. */
  rawPath: string;
  /** The directory used for matching: transport folders and repeated roots left out, casefolded. */
  matchScope: string;
  /** True when the folder's own name says a size, quality or format. */
  qualityNamed: boolean;
}

const LOW_PREFIXES: ReadonlySet<string> = new Set(['web', 'lr']);
const HIGH_PREFIXES: ReadonlySet<string> = new Set(['hr', 'hires']);

/** Removed only from the end of a name. `large`, `print` and `final` can tell two works apart. */
const TRAILING_QUALITY_WORDS: ReadonlySet<string> = new Set([
  'web',
  'hr',
  'hires',
  'lr',
  'lowres',
  'scaled',
  'small',
  'thumb',
  'jpeg',
  'jpg',
  'tiff',
  'tif',
]);

const FORMAT_FOLDER_WORDS: ReadonlySet<string> = new Set(['jpg', 'jpeg', 'tif', 'tiff', 'png']);
const WEAK_WORDS: ReadonlySet<string> = new Set(['detail', 'details', 'view']);

const SIZE_RE = /^\d{3,5}px$/;
const DIMENSIONS_RE = /^\d{1,4}(x\d{1,4}){1,2}(cm|mm)?$/;
const YEAR_RE = /^(19|20)\d{2}$/;
const SCREENSHOT_RE = /^(screenshot|screen shot|zrzut ekranu)[ _-]*\d/i;
const WEB_EXPORT_RE = /^(.+)-(\d{1,4})-scaled$/i;
const KNOWN_CAMERA_RE = /(?<![\p{L}\p{N}])(IMG|DSC|DSCF|DSCN|MG)[_-]?(\d{4,5})(?!\d)/iu;
const LETTERS_CAMERA_RE = /(?<![\p{L}\p{N}])([A-Z]{3})(\d{4})(?!\d)/u;
const TRANSPORT_FOLDER_RE = /^drive-download-\d{8}t\d{6}z?(-\d+)*$/;

export function hasLetters(key: string): boolean {
  return /\p{L}/u.test(key);
}

function keyOf(tokens: readonly string[]): string | null {
  return tokens.length > 0 ? tokens.join('_').toLowerCase() : null;
}

/** Indexes of every token that belongs to a written date. */
function dateIndexes(tokens: readonly string[]): Set<number> {
  const found = new Set<number>();
  const within = (value: string | undefined, max: number): boolean =>
    value !== undefined && /^\d{2}$/.test(value) && Number(value) >= 1 && Number(value) <= max;
  tokens.forEach((token, index) => {
    if (/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(token)) found.add(index);
    if (YEAR_RE.test(token) && within(tokens[index + 1], 12) && within(tokens[index + 2], 31)) {
      found.add(index).add(index + 1).add(index + 2);
    }
  });
  return found;
}

function cameraOf(stem: string): { camera: CameraId; end: number } | null {
  const match = KNOWN_CAMERA_RE.exec(stem) ?? LETTERS_CAMERA_RE.exec(stem);
  if (!match) return null;
  const prefix = match[1].toUpperCase();
  return {
    camera: { prefix, counter: match[2], id: `${prefix}${match[2]}` },
    end: match.index + match[0].length,
  };
}

/**
 * Where a trailing edit phrase starts: words with no digits after a camera number, or after the
 * number of a named series. A date, a year or a lone number is not such a number.
 */
function editPhraseStart(
  tokens: readonly PositionedToken[],
  cameraEnd: number | null,
): number | null {
  const words = tokens.map((entry) => entry.token);
  let anchor = -1;
  if (cameraEnd !== null) {
    anchor = tokens.findIndex((entry) => entry.start < cameraEnd && entry.end >= cameraEnd);
  } else {
    const dates = dateIndexes(words);
    words.forEach((word, index) => {
      if (!/^\d{2,4}$/.test(word) || YEAR_RE.test(word) || dates.has(index)) return;
      if (words.slice(0, index).some(hasLetters)) anchor = index;
    });
  }
  if (anchor === -1 || anchor === words.length - 1) return null;
  const phrase = words.slice(anchor + 1);
  const isEdit = phrase.every((word) => !/\d/.test(word) && !WEAK_WORDS.has(word.toLowerCase()));
  return isEdit ? anchor + 1 : null;
}

export function nameEvidence(rawStem: string): NameEvidence {
  const stem = toNfc(rawStem);
  const positioned = tokenizeWithPositions(stem);
  const tokens = positioned.map((entry) => entry.token);
  const lower = tokens.map((token) => token.toLowerCase());
  const markers: NameMarker[] = [];
  const mark = (kind: NameMarkerKind, text: string): void => {
    markers.push({ kind, text });
  };

  const screenshot = SCREENSHOT_RE.test(stem);
  if (screenshot) mark('screenshot', stem);
  const exported = WEB_EXPORT_RE.exec(stem);
  if (exported) mark('web-export', stem);
  const camera = cameraOf(stem);

  // Quality markers: one prefix in front, then any number of words at the end.
  let first = 0;
  let last = tokens.length;
  let prefixQuality: NameEvidence['prefixQuality'] = null;
  if (last > 1 && (LOW_PREFIXES.has(lower[0]) || HIGH_PREFIXES.has(lower[0]))) {
    prefixQuality = LOW_PREFIXES.has(lower[0]) ? 'low' : 'high';
    mark('quality-prefix', tokens[0]);
    first = 1;
  }
  const dropTrailingQuality = (): void => {
    while (last > first) {
      const word = lower[last - 1];
      const size = SIZE_RE.test(word);
      if (!size && !TRAILING_QUALITY_WORDS.has(word)) break;
      mark(size ? 'size' : 'quality-word', tokens[last - 1]);
      last -= 1;
    }
  };
  dropTrailingQuality();

  const exactKey = keyOf(tokens);
  const strippedQuality = first > 0 || last < tokens.length;

  const editStart = editPhraseStart(positioned.slice(first, last), camera?.end ?? null);
  let editKey: string | null = null;
  if (editStart !== null) {
    const cut = first + editStart;
    mark('edit-phrase', stem.slice(positioned[cut].start, positioned[last - 1].end));
    const end = last;
    last = cut;
    dropTrailingQuality();
    editKey = keyOf(tokens.slice(first, last));
    // The other keys keep the phrase; only quality markers leave them.
    last = end;
  }

  const base = tokens.slice(first, last);
  const variantKey = strippedQuality ? keyOf(base) : null;

  const dates = dateIndexes(base);
  if (dates.size > 0) mark('date', [...dates].map((index) => base[index]).join('-'));

  let weakWord = false;
  const titleWords: string[] = [];
  let titleStripped = false;
  base.forEach((token, index) => {
    const word = token.toLowerCase();
    const attached = /\d(view|detail)$/.exec(word);
    if (attached) {
      weakWord = true;
      mark('weak-word', attached[1]);
    }
    if (WEAK_WORDS.has(word)) {
      weakWord = true;
      mark('weak-word', token);
    } else if (DIMENSIONS_RE.test(word)) {
      mark('dimensions', token);
    } else if (YEAR_RE.test(word) && !dates.has(index) && !camera) {
      mark('year', token);
    } else {
      titleWords.push(token);
      return;
    }
    titleStripped = true;
  });
  const titleCandidate = titleStripped && !camera ? keyOf(titleWords) : null;

  const withoutCounterpartPart = (kind: NameMarkerKind, part: string, rest: string[]): string | null => {
    const key = keyOf(rest);
    if (key === null || !hasLetters(key)) return null;
    mark(kind, part);
    return key;
  };
  const leadingOrderKey =
    base.length > 1 && /^\d{1,2}$/.test(base[0])
      ? withoutCounterpartPart('leading-order', base[0], base.slice(1))
      : null;
  const trailing = base[base.length - 1];
  const trailingNumberKey =
    base.length > 1 && /^\d$/.test(trailing)
      ? withoutCounterpartPart('trailing-number', trailing, base.slice(0, -1))
      : null;

  return {
    stem,
    exactKey,
    variantKey,
    editKey,
    camera: camera?.camera ?? null,
    titleKey: titleCandidate !== null && hasLetters(titleCandidate) ? titleCandidate : null,
    leadingOrderKey,
    trailingNumberKey,
    prefixQuality,
    webExport: exported ? { slug: exported[1].toLowerCase(), number: exported[2] } : null,
    screenshot,
    weakWord,
    markers,
  };
}

export function folderContext(directorySegments: readonly string[]): FolderContext {
  const kept: string[] = [];
  for (const segment of directorySegments) {
    const folded = toNfc(segment).toLowerCase();
    if (TRANSPORT_FOLDER_RE.test(folded) || folded === 'edited') continue;
    if (kept[kept.length - 1] === folded) continue;
    kept.push(folded);
  }
  const own = kept[kept.length - 1];
  return {
    rawPath: directorySegments.join('/'),
    matchScope: kept.join('/'),
    qualityNamed:
      own !== undefined &&
      (directoryHintForSegments([own]) !== null ||
        tokenize(own).some((token) => FORMAT_FOLDER_WORDS.has(token))),
  };
}
