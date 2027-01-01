import { createHash } from 'node:crypto';
import { toNfc } from '../../naming/unicode';
import { dihedral, hexToPdq, pdqToHex } from '../../provenance/pdq';
import { compareCaptureEvidence, type CaptureEvidence } from './capture-evidence';
import { deriveCardGroups } from './pipeline';
import {
  MIN_SCHEME_PAIRS,
  detectSchemes,
  type FileNameEvidence,
  type NameLink,
  type NameLinkStrength,
  type SchemeFinding,
  type SchemeReport,
} from './scheme-detect';
import { tokenize } from './tokens';
import type { CardGroup, StackContext, StackFile } from './types';
import {
  MIN_VERIFIED_QUALITY,
  UNCERTAIN_MAX_HAMMING,
  VERIFIED_MAX_HAMMING,
  shapeMatchedDistance,
} from './verify';

/**
 * Proposes which files are the same picture or a version of it, from pictures, capture metadata and
 * names. A report only: it changes no file object, card, card id or role, and reads no file bytes.
 *
 * Only "same version" builds a group, and every member is judged against the group's main picture,
 * never through another member. "Same work" and "same event" are lists beside the groups.
 */

/** Provisional, like every limit here, until measured on the owner's dataset. */
export const VERY_CLOSE_MAX_HAMMING = 12;
export const PROVEN_MIN_MATCH = 0.95;

/** Prefixes cameras write themselves. A delivery never shows one of these to be an event series. */
const CAMERA_MAKER_PREFIXES: ReadonlySet<string> = new Set(['IMG', 'DSC', 'DSCF', 'DSCN', 'MG']);

/** 16 bands: two hashes at most 12 bits apart always share at least one band exactly. */
const BAND_HEX = 4;

export type EvidenceDecision =
  | 'join'
  | 'ask'
  | 'separate'
  | 'not_checked'
  | 'same-work'
  | 'same-event';

export type EvidenceGroupRelation = 'same-version' | 'same-work' | 'same-event' | 'none';

export type EvidenceBlock = 'capture-time' | 'different-camera' | 'camera-number';

export type PictureClass =
  | 'identical'
  | 'very-close'
  | 'close'
  | 'unclear'
  | 'different'
  | 'unchecked';

export type FolderLink = 'same-folder' | 'quality-folders' | 'different-folders';

export interface EvidenceRow {
  relativePath: string;
  /** Names a group within this report. Not a card id. */
  groupId: string;
  isMain: boolean;
  relation: EvidenceGroupRelation;
  decision: EvidenceDecision;
  /** The file the decision, name link, folder link and distance refer to. */
  comparedWith: string | null;
  reasons: string[];
  scheme: string | null;
  schemeConfidence: number | null;
  schemeProven: boolean;
  nameLinkStrength: NameLinkStrength | null;
  nameLinkKind: NameLink['kind'] | null;
  folderLink: FolderLink | null;
  removedMarkers: string[];
  blockedBy: EvidenceBlock[];
  pictureDistance: number | null;
  /** The lower quality of the two compared pictures; the file's own when it was compared with none. */
  pictureQuality: number | null;
}

/** A context list. It never merges groups. */
export interface EvidenceSuggestion {
  relation: 'same-work' | 'same-event';
  key: string;
  paths: string[];
}

export interface EvidenceReport {
  /** In path order. Pictures and camera originals only. */
  rows: EvidenceRow[];
  suggestions: EvidenceSuggestion[];
}

export interface EvidenceOptions {
  /** Today's name cards, for files that cannot be checked. Derived from copies when left out. */
  cards?: readonly CardGroup[];
  context?: StackContext;
  /**
   * Prefixes known to number an event series rather than a camera's shots. Real ones are private:
   * they come from the caller's local settings, never from this repository.
   */
  eventSeriesPrefixes?: readonly string[];
}

interface Item {
  file: StackFile;
  name: FileNameEvidence;
  bits: Uint8Array | null;
  /** Why the picture cannot be compared, or null when it can. */
  uncheckable: string | null;
  /** Position in main-picture order; 0 is best. */
  rank: number;
  links: NameLink[];
}

interface Picture {
  kind: PictureClass;
  distance: number | null;
  quality: number | null;
  identicalFile: boolean;
}

interface Verdict {
  decision: 'join' | 'ask' | 'separate';
  reasons: string[];
  blockedBy: EvidenceBlock[];
  picture: Picture;
  link: NameLink | null;
}

const STRENGTH_ORDER: Readonly<Record<NameLinkStrength, number>> = {
  strong: 0,
  supporting: 1,
  weak: 2,
};

const BLOCK_REASONS: Readonly<Record<EvidenceBlock, string>> = {
  'capture-time': 'Taken at different times',
  'different-camera': 'Taken with different cameras',
  'camera-number': 'The camera numbers differ',
};

const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

const areaOf = (file: StackFile): number => (file.width ?? 0) * (file.height ?? 0);

function compareMain(left: Item, right: Item): number {
  return (
    Number(left.uncheckable !== null) - Number(right.uncheckable !== null) ||
    areaOf(right.file) - areaOf(left.file) ||
    (right.file.pdq?.quality ?? 0) - (left.file.pdq?.quality ?? 0) ||
    right.file.size - left.file.size ||
    compareText(left.file.relativePath, right.file.relativePath)
  );
}

/**
 * Equal fingerprint, byte size and dimensions are not proof: uncompressed files of near-identical
 * shots share all three. A content hash or the same capture moment has to agree as well.
 */
function isIdenticalCopy(a: StackFile, b: StackFile): boolean {
  if (a.pdq?.hex !== b.pdq?.hex) return false;
  if (a.size !== b.size || a.width !== b.width || a.height !== b.height) return false;
  if (a.contentHash && b.contentHash) return a.contentHash === b.contentHash;
  return compareCaptureEvidence(a.capture, b.capture).moment === 'same';
}

function comparePictures(a: Item, b: Item): Picture {
  if (a.uncheckable !== null || b.uncheckable !== null || !a.bits || !b.bits) {
    return { kind: 'unchecked', distance: null, quality: null, identicalFile: false };
  }
  const quality = Math.min(a.file.pdq?.quality ?? 0, b.file.pdq?.quality ?? 0);
  const distance = shapeMatchedDistance(a.file, b.file, a.bits, b.bits);
  const identicalFile = isIdenticalCopy(a.file, b.file);
  const result = (kind: PictureClass): Picture => ({ kind, distance, quality, identicalFile });

  if (identicalFile) return result('identical');
  if (distance === null || distance > UNCERTAIN_MAX_HAMMING) return result('different');
  // A plain picture fingerprints poorly: a small distance then proves little.
  if (distance > VERIFIED_MAX_HAMMING || quality < MIN_VERIFIED_QUALITY) return result('unclear');
  if (distance === 0) return result('identical');
  return result(distance <= VERY_CLOSE_MAX_HAMMING ? 'very-close' : 'close');
}

const isMatch = (kind: PictureClass): boolean =>
  kind === 'identical' || kind === 'very-close' || kind === 'close';

const documentIds = (capture: CaptureEvidence | undefined): string[] =>
  [
    capture?.documentId,
    capture?.originalDocumentId,
    capture?.derivedFrom?.documentId,
    capture?.derivedFrom?.originalDocumentId,
  ].filter((id): id is string => typeof id === 'string');

function metadataAgreement(a: StackFile, b: StackFile): string | null {
  const ids = new Set(documentIds(a.capture));
  if (documentIds(b.capture).some((id) => ids.has(id))) {
    return 'The files record a shared source document';
  }
  if (compareCaptureEvidence(a.capture, b.capture).moment === 'same') {
    return 'Taken at the same moment';
  }
  return null;
}

/**
 * The listed prefixes, plus those the delivery itself shows to be an event's code: a prefix also
 * written as a word of its own in a name whose camera number has another prefix.
 */
function eventSeriesOf(items: readonly Item[], listed: readonly string[]): Set<string> {
  const series = new Set(listed.map((prefix) => prefix.toUpperCase()));
  const prefixes = new Set(items.flatMap((item) => item.name.name.camera?.prefix ?? []));
  for (const { file, name } of items) {
    const own = name.name.camera?.prefix;
    if (!own) continue;
    for (const word of tokenize(file.stem)) {
      if (word !== own && prefixes.has(word) && !CAMERA_MAKER_PREFIXES.has(word)) series.add(word);
    }
  }
  return series;
}

function blocksBetween(a: Item, b: Item, eventSeries: ReadonlySet<string>): EvidenceBlock[] {
  const blocks: EvidenceBlock[] = [];
  const evidence = compareCaptureEvidence(a.file.capture, b.file.capture);
  if (evidence.moment === 'different') blocks.push('capture-time');
  if (evidence.camera === 'different') blocks.push('different-camera');
  const left = a.name.name.camera;
  const right = b.name.name.camera;
  if (
    left &&
    right &&
    left.id !== right.id &&
    !eventSeries.has(left.prefix) &&
    !eventSeries.has(right.prefix)
  ) {
    blocks.push('camera-number');
  }
  return blocks;
}

/** The strongest name link two files share. Ties go to the first kind by name. */
function linkBetween(a: Item, b: Item): NameLink | null {
  const theirs = new Set(b.links);
  const shared = a.links.filter((link) => theirs.has(link));
  shared.sort(
    (left, right) =>
      STRENGTH_ORDER[left.strength] - STRENGTH_ORDER[right.strength] ||
      compareText(left.kind, right.kind),
  );
  return shared[0] ?? null;
}

const pairKey = (a: Item, b: Item): string =>
  [a.file.relativePath, b.file.relativePath].sort(compareText).join('\n');

/** What the evidence table says about one file and a main picture; null when nothing links them. */
function judge(
  main: Item,
  other: Item,
  provenPairs: ReadonlySet<string>,
  eventSeries: ReadonlySet<string>,
): Verdict | null {
  const link = linkBetween(main, other);
  const picture = comparePictures(main, other);
  if (picture.kind === 'unchecked') return null;
  const veryClose = picture.kind === 'identical' || picture.kind === 'very-close';
  if (!link && !veryClose) return null;

  const blockedBy = blocksBetween(main, other, eventSeries);
  const verdict = (decision: Verdict['decision'], ...reasons: string[]): Verdict => ({
    decision,
    reasons: [...reasons, ...blockedBy.map((block) => BLOCK_REASONS[block])],
    blockedBy,
    picture,
    link,
  });
  /** A join, unless something about how the files were taken speaks against it. */
  const join = (...reasons: string[]): Verdict => {
    if (blockedBy.length === 0 || picture.identicalFile) return verdict('join', ...reasons);
    // Without a name link, or with two camera numbers, these are simply two shots.
    const twoShots = !link || blockedBy.includes('camera-number');
    return verdict(twoShots ? 'separate' : 'ask', ...reasons);
  };

  if (picture.kind === 'identical') return join('The pictures are identical');

  if (link?.strength === 'strong') {
    if (isMatch(picture.kind)) return join('The names belong together and the pictures match');
    if (picture.kind === 'unclear') {
      return provenPairs.has(pairKey(main, other))
        ? join('The names belong together, like the other matching pairs in this delivery')
        : verdict('ask', 'The names belong together but the pictures are not clearly the same');
    }
    return verdict(
      blockedBy.includes('capture-time') ? 'separate' : 'ask',
      'The names belong together but the pictures differ',
    );
  }

  if (link?.strength === 'supporting') {
    if (picture.kind === 'very-close') return join('Related names and very similar pictures');
    if (picture.kind === 'different') {
      return verdict('separate', 'Related names but the pictures differ');
    }
    return verdict('ask', 'Related names and similar pictures');
  }

  if (!veryClose) return verdict('separate', 'Only a loose name link, and the pictures differ');
  const base = link ? 'Loosely related names and very similar pictures' : 'Very similar pictures';
  const agreement = metadataAgreement(main.file, other.file);
  if (agreement) return join(base, agreement);
  if (blockedBy.length > 0) return verdict(link ? 'ask' : 'separate', base);
  return verdict('ask', base);
}

/**
 * Pairs a scheme vouches for: enough of its checkable pairs match by picture and none clearly
 * conflicts. Without pictures a scheme stays unproven.
 */
function provenSchemes(
  schemes: readonly SchemeFinding[],
  items: ReadonlyMap<string, Item>,
): { findings: Set<SchemeFinding>; pairs: Set<string> } {
  const findings = new Set<SchemeFinding>();
  const pairs = new Set<string>();
  for (const finding of schemes) {
    if (finding.scheme !== 'quality-folders' && finding.scheme !== 'quality-prefix') continue;
    let checkable = 0;
    let matching = 0;
    let conflicting = 0;
    const members: string[] = [];
    for (const { paths } of finding.groups) {
      const [a, b] = paths.map((path) => items.get(path));
      if (!a || !b) continue;
      members.push(pairKey(a, b));
      const picture = comparePictures(a, b);
      if (picture.quality === null) continue;
      // A poor fingerprint cannot speak for the scheme, but a clear difference still counts.
      if (picture.quality < MIN_VERIFIED_QUALITY && picture.kind !== 'different') continue;
      checkable += 1;
      if (isMatch(picture.kind)) matching += 1;
      if (picture.kind === 'different') conflicting += 1;
    }
    if (checkable < MIN_SCHEME_PAIRS || conflicting > 0) continue;
    if (matching / checkable < PROVEN_MIN_MATCH) continue;
    findings.add(finding);
    for (const pair of members) pairs.add(pair);
  }
  return { findings, pairs };
}

function bandsOf(hex: string): string[] {
  const bands: string[] = [];
  for (let at = 0; at < hex.length; at += BAND_HEX) {
    bands.push(`${at}:${hex.slice(at, at + BAND_HEX)}`);
  }
  return bands;
}

function addTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const copyKey = ({ file }: Item): string =>
  `${file.pdq?.hex}|${file.size}|${file.width}|${file.height}`;

/**
 * Finds the files worth comparing with one file without comparing every pair: those sharing a name
 * link, those whose fingerprint could be very close in any turn, and likely identical copies.
 */
function candidateFinder(items: readonly Item[]): (item: Item) => Item[] {
  const byPath = new Map(items.map((item) => [item.file.relativePath, item]));
  const byBand = new Map<string, Item[]>();
  const byCopy = new Map<string, Item[]>();
  for (const item of items) {
    const { pdq } = item.file;
    if (!pdq || item.uncheckable !== null) continue;
    addTo(byCopy, copyKey(item), item);
    // A poor fingerprint never counts as very close, so it is not indexed.
    if (pdq.quality < MIN_VERIFIED_QUALITY) continue;
    for (const band of bandsOf(pdq.hex.toLowerCase())) addTo(byBand, band, item);
  }

  return (item) => {
    const found = new Set<Item>();
    for (const link of item.links) {
      for (const path of link.paths) {
        const other = byPath.get(path);
        if (other) found.add(other);
      }
    }
    if (item.bits && item.uncheckable === null) {
      for (const other of byCopy.get(copyKey(item)) ?? []) found.add(other);
      if ((item.file.pdq?.quality ?? 0) >= MIN_VERIFIED_QUALITY) {
        for (const turned of dihedral(item.bits)) {
          for (const band of bandsOf(pdqToHex(turned))) {
            for (const other of byBand.get(band) ?? []) found.add(other);
          }
        }
      }
    }
    found.delete(item);
    return [...found].sort((a, b) => a.rank - b.rank);
  };
}

function uncheckableReason(file: StackFile): string | null {
  if (file.family !== 'raster') return 'A camera original: its picture is not compared';
  if (!file.pdq) {
    return file.dataless ? 'The file is only in the cloud' : 'No picture fingerprint';
  }
  if (!file.width || !file.height) return 'Picture size unknown';
  return null;
}

/** Today's name card of every file, without letting the derivation touch the files passed in. */
function cardIds(files: readonly StackFile[], options: EvidenceOptions): Map<string, string> {
  const cards =
    options.cards ??
    deriveCardGroups(
      files.map((file) => ({ ...file })),
      options.context ?? {},
    );
  return new Map(
    cards.flatMap((card) => card.files.map((file) => [file.relativePath, card.cardId] as const)),
  );
}

const groupIdFor = (mainPath: string): string =>
  `evidence-${createHash('sha256').update(toNfc(mainPath)).digest('hex').slice(0, 12)}`;

function schemeOfEachPath(schemes: readonly SchemeFinding[]): Map<string, SchemeFinding> {
  const priority = (finding: SchemeFinding): number => {
    if (finding.scheme === 'quality-folders') return 0;
    if (finding.scheme === 'quality-prefix') return 1;
    return finding.scheme === 'mixed' ? 3 : 2;
  };
  const ordered = [...schemes].sort(
    (a, b) => priority(a) - priority(b) || b.confidence - a.confidence,
  );
  const found = new Map<string, SchemeFinding>();
  for (const finding of ordered) {
    for (const { paths } of finding.groups) {
      for (const path of paths) if (!found.has(path)) found.set(path, finding);
    }
  }
  return found;
}

function suggestionsFor(items: readonly Item[], names: SchemeReport): EvidenceSuggestion[] {
  const suggestions: EvidenceSuggestion[] = names.links
    .filter((link) => link.kind === 'title')
    .map((link) => ({ relation: 'same-work', key: link.key, paths: link.paths }));

  const events = new Map<string, string[]>();
  for (const { file, name } of items) {
    const day = file.capture?.moment?.local.slice(0, 10);
    if (day) addTo(events, `date:${day}`, file.relativePath);
    const prefix = name.name.camera?.prefix;
    if (prefix) addTo(events, `series:${prefix}`, file.relativePath);
  }
  for (const [key, paths] of [...events].sort(([a], [b]) => compareText(a, b))) {
    if (paths.length > 1) suggestions.push({ relation: 'same-event', key, paths });
  }
  return suggestions;
}

export function groupByEvidence(
  files: readonly StackFile[],
  options: EvidenceOptions = {},
): EvidenceReport {
  const pictures = files
    .filter((file) => file.family === 'raster' || file.family === 'raw')
    .sort((a, b) => compareText(a.relativePath, b.relativePath));
  const names = detectSchemes(pictures);
  const nameOf = new Map(names.files.map((entry) => [entry.relativePath, entry]));

  const items: Item[] = pictures.flatMap((file) => {
    const name = nameOf.get(file.relativePath);
    if (!name) return [];
    const uncheckable = uncheckableReason(file);
    const bits = uncheckable === null && file.pdq ? hexToPdq(file.pdq.hex) : null;
    return [{ file, name, bits, uncheckable, rank: 0, links: [] }];
  });
  const byPath = new Map(items.map((item) => [item.file.relativePath, item]));
  for (const link of names.links) {
    for (const path of link.paths) byPath.get(path)?.links.push(link);
  }
  const ranked = [...items].sort(compareMain);
  ranked.forEach((item, rank) => {
    item.rank = rank;
  });

  const eventSeries = eventSeriesOf(items, options.eventSeriesPrefixes ?? []);
  const proven = provenSchemes(names.schemes, byPath);
  const candidates = candidateFinder(items);

  const mainOf = new Map<Item, Item>();
  const members = new Map<Item, Item[]>();
  const joined = new Map<Item, Verdict>();
  /** The first question, and the first refusal, for a file that joined nothing. */
  const asked = new Map<Item, { main: Item; verdict: Verdict }>();
  const refused = new Map<Item, { main: Item; verdict: Verdict }>();

  for (const main of ranked) {
    if (mainOf.has(main) || main.uncheckable !== null) continue;
    mainOf.set(main, main);
    const group = [main];
    members.set(main, group);
    for (const other of candidates(main)) {
      if (mainOf.has(other) || other.rank < main.rank) continue;
      let verdict = judge(main, other, proven.pairs, eventSeries);
      if (!verdict) continue;
      if (verdict.decision === 'join' && !verdict.picture.identicalFile) {
        // Two files that cannot be one shot must not meet in a group through its main picture.
        const blockedBy = [
          ...new Set(group.flatMap((member) => blocksBetween(member, other, eventSeries))),
        ];
        if (blockedBy.length > 0) {
          verdict = {
            ...verdict,
            decision: 'ask',
            blockedBy,
            reasons: [
              'Does not agree with another file in this group',
              ...blockedBy.map((block) => BLOCK_REASONS[block]),
            ],
          };
        }
      }
      if (verdict.decision === 'join') {
        mainOf.set(other, main);
        group.push(other);
        joined.set(other, verdict);
        continue;
      }
      const store = verdict.decision === 'ask' ? asked : refused;
      if (!store.has(other)) store.set(other, { main, verdict });
    }
  }

  // Files that cannot be checked stay with today's name card.
  const cards = cardIds(pictures, options);
  const cardMain = new Map<string, Item>();
  for (const item of ranked) {
    const card = cards.get(item.file.relativePath);
    const main = (card === undefined ? undefined : cardMain.get(card)) ?? mainOf.get(item) ?? item;
    if (card !== undefined && !cardMain.has(card)) cardMain.set(card, main);
    if (item.uncheckable === null) continue;
    mainOf.set(item, main);
    addTo(members, main, item);
  }

  const suggestions = suggestionsFor(items, names);
  const workPaths = new Set<string>();
  const eventPaths = new Set<string>();
  for (const { relation, paths } of suggestions) {
    for (const path of paths) (relation === 'same-work' ? workPaths : eventPaths).add(path);
  }
  const schemeOf = schemeOfEachPath(names.schemes);
  const qualityFolderPairs = new Set(
    names.schemes
      .filter((finding) => finding.scheme === 'quality-folders')
      .flatMap((finding) => finding.groups.map((group) => group.paths.join('\n'))),
  );
  const folderLinkBetween = (a: Item, b: Item): FolderLink => {
    if (a.name.folder.matchScope === b.name.folder.matchScope) return 'same-folder';
    return qualityFolderPairs.has(pairKey(a, b)) ? 'quality-folders' : 'different-folders';
  };

  const rows = items.map((item): EvidenceRow => {
    const main = mainOf.get(item) ?? item;
    const path = item.file.relativePath;
    const scheme = schemeOf.get(path);
    const question = asked.get(item);
    const refusal = refused.get(item);
    const groupSize = members.get(main)?.length ?? 1;

    let decision: EvidenceDecision;
    let relation: EvidenceGroupRelation = 'none';
    let partner: Item | null = null;
    let verdict: Verdict | null = null;
    let reasons: string[];
    if (item.uncheckable !== null) {
      decision = 'not_checked';
      partner = main === item ? null : main;
      relation = groupSize > 1 ? 'same-version' : 'none';
      reasons = [item.uncheckable];
      if (partner) reasons.push('Kept with the files that share its name card');
    } else if (main !== item) {
      decision = 'join';
      relation = 'same-version';
      partner = main;
      verdict = joined.get(item) ?? null;
      reasons = verdict?.reasons ?? [];
    } else if (question) {
      decision = 'ask';
      relation = 'same-version';
      partner = question.main;
      verdict = question.verdict;
      reasons = verdict.reasons;
    } else if (groupSize > 1) {
      decision = 'join';
      relation = 'same-version';
      reasons = ['Main picture of its group'];
    } else if (refusal && refusal.verdict.link?.kind !== 'title') {
      decision = 'separate';
      partner = refusal.main;
      verdict = refusal.verdict;
      reasons = verdict.reasons;
    } else if (workPaths.has(path)) {
      decision = 'same-work';
      relation = 'same-work';
      partner = refusal?.main ?? null;
      verdict = refusal?.verdict ?? null;
      reasons = ['The title suggests the same work'];
    } else if (eventPaths.has(path)) {
      decision = 'same-event';
      relation = 'same-event';
      reasons = ['Shares a date or a number series with other files'];
    } else {
      decision = 'separate';
      reasons = ['Nothing links it to another file'];
    }
    if (item.uncheckable === null && !item.file.capture?.moment) {
      reasons = [...reasons, 'No capture time recorded'];
    }

    const link = partner ? linkBetween(item, partner) : null;
    return {
      relativePath: path,
      groupId: groupIdFor(main.file.relativePath),
      isMain: main === item,
      relation,
      decision,
      comparedWith: partner?.file.relativePath ?? null,
      reasons,
      scheme: scheme?.scheme ?? null,
      schemeConfidence: scheme?.confidence ?? null,
      schemeProven: scheme ? proven.findings.has(scheme) : false,
      nameLinkStrength: link?.strength ?? null,
      nameLinkKind: link?.kind ?? null,
      folderLink: partner ? folderLinkBetween(item, partner) : null,
      removedMarkers: item.name.name.markers.map((marker) => `${marker.kind}:${marker.text}`),
      blockedBy: verdict?.blockedBy ?? [],
      pictureDistance: verdict?.picture.distance ?? null,
      pictureQuality: verdict?.picture.quality ?? item.file.pdq?.quality ?? null,
    };
  });

  return { rows, suggestions };
}

type CsvValue = string | number | boolean | null | readonly string[];

const CSV_COLUMNS: ReadonlyArray<[string, (row: EvidenceRow) => CsvValue]> = [
  ['relative_path', (row) => row.relativePath],
  ['group_id', (row) => row.groupId],
  ['is_main', (row) => row.isMain],
  ['relation', (row) => row.relation],
  ['decision', (row) => row.decision],
  ['compared_with', (row) => row.comparedWith],
  ['reasons', (row) => row.reasons],
  ['scheme', (row) => row.scheme],
  ['scheme_confidence', (row) => row.schemeConfidence],
  ['scheme_proven', (row) => row.schemeProven],
  ['name_link_strength', (row) => row.nameLinkStrength],
  ['name_link', (row) => row.nameLinkKind],
  ['folder_link', (row) => row.folderLink],
  ['removed_markers', (row) => row.removedMarkers],
  ['blocked_by', (row) => row.blockedBy],
  ['picture_distance', (row) => row.pictureDistance],
  ['picture_quality', (row) => row.pictureQuality],
];

function csvCell(value: CsvValue): string {
  if (value === null) return '';
  const raw = toNfc(typeof value === 'object' ? value.join('; ') : String(value));
  // A spreadsheet runs a cell that starts like this as a formula; the quote keeps it text.
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function evidenceRowsToCsv(rows: readonly EvidenceRow[]): string {
  const lines = [CSV_COLUMNS.map(([header]) => header).join(',')];
  for (const row of rows) lines.push(CSV_COLUMNS.map(([, read]) => csvCell(read(row))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
