import path from 'node:path';
import { toNfc } from '../../naming/unicode';
import { RAW_EXTENSIONS, RASTER_EXTENSIONS } from '../../scanner/classify';
import {
  folderContext,
  hasLetters,
  nameEvidence,
  type FolderContext,
  type NameEvidence,
  type NameMarkerKind,
} from './name-evidence';

/**
 * Recognises how a delivery names and files its pictures, from the file list alone. The result is a
 * report: it groups nothing, changes no card and reads no file. The same list in any order gives the
 * same report. Every threshold is provisional.
 */

/** Share of the smaller side that must have a one-to-one partner. */
export const MIN_PAIR_OVERLAP = 0.8;
export const MIN_SCHEME_PAIRS = 5;
export const MIN_SERIES_FILES = 5;
export const MIN_TITLED_FILES = 3;
export const MIN_SCREENSHOTS = 2;
export const TITLED_CONFIDENCE = 0.3;

export type SchemeKind =
  | 'quality-folders'
  | 'quality-prefix'
  | 'camera-series'
  | 'web-export'
  | 'titled-works'
  | 'screenshots'
  | 'mixed';

export type SchemeFlag =
  /** Only one of two paired folders says a size or quality in its name. */
  | 'one-folder-unnamed'
  /** Two folders share names, but neither says why: not treated as quality folders. */
  | 'shared-names-without-quality-folder'
  /** A name occurs twice on one side, so it pairs nothing. */
  | 'repeated-names'
  | 'suggestions-only';

export interface SchemeGroup {
  key: string;
  paths: string[];
}

export interface SchemeFinding {
  scheme: SchemeKind;
  /** The folder the finding covers, transport folders left out; '' is the delivery root. */
  scope: string;
  /** 0–1: the share of the files in question that fit the scheme. */
  confidence: number;
  signals: Record<string, number | string>;
  groups: SchemeGroup[];
  removedMarkers: NameMarkerKind[];
  flags: SchemeFlag[];
}

export type NameLinkKind =
  | 'exact'
  | 'variant'
  | 'edit'
  | 'leading-order'
  | 'trailing-number'
  | 'camera'
  | 'title';

export type NameLinkStrength = 'strong' | 'supporting' | 'weak';

/** Files whose names point at each other. A suggestion for a later picture check, not a group. */
export interface NameLink {
  kind: NameLinkKind;
  key: string;
  strength: NameLinkStrength;
  paths: string[];
}

export interface SchemeFile {
  relativePath: string;
}

export interface FileNameEvidence {
  relativePath: string;
  name: NameEvidence;
  folder: FolderContext;
}

export interface SchemeReport {
  files: FileNameEvidence[];
  schemes: SchemeFinding[];
  links: NameLink[];
}

interface Entry extends FileNameEvidence {
  extension: string;
  /** The variant or exact key, with an order or copy number removed when a counterpart exists. */
  matchKey: string | null;
  resolvedBy: 'leading-order' | 'trailing-number' | null;
}

const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

function groupBy<T>(items: readonly T[], keyFor: (item: T) => string | null): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFor(item);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].sort(([left], [right]) => compareText(left, right));
}

const pathsOf = (entries: readonly Entry[]): string[] => entries.map((entry) => entry.relativePath);

const markersOf = (entries: readonly Entry[]): NameMarkerKind[] =>
  [...new Set(entries.flatMap((entry) => entry.name.markers.map((marker) => marker.kind)))].sort();

const ratio = (part: number, whole: number): number =>
  whole === 0 ? 0 : Math.round((part / whole) * 1000) / 1000;

const baseKey = (name: NameEvidence): string | null => name.variantKey ?? name.exactKey;

function entriesOf(files: readonly SchemeFile[]): Entry[] {
  const entries: Entry[] = [];
  for (const file of [...files].sort((a, b) => compareText(a.relativePath, b.relativePath))) {
    const segments = file.relativePath.split('/');
    const fileName = toNfc(segments.pop() ?? '');
    const rawExtension = path.extname(fileName);
    const extension = rawExtension.toLowerCase();
    if (!RASTER_EXTENSIONS.has(extension) && !RAW_EXTENSIONS.has(extension)) continue;
    const name = nameEvidence(fileName.slice(0, fileName.length - rawExtension.length));
    entries.push({
      relativePath: file.relativePath,
      name,
      folder: folderContext(segments),
      extension,
      matchKey: name.screenshot ? null : baseKey(name),
      resolvedBy: null,
    });
  }

  const present = new Set(entries.map((entry) => entry.matchKey));
  for (const entry of entries) {
    if (entry.matchKey === null) continue;
    const { leadingOrderKey, trailingNumberKey } = entry.name;
    if (leadingOrderKey !== null && present.has(leadingOrderKey)) {
      entry.matchKey = leadingOrderKey;
      entry.resolvedBy = 'leading-order';
    } else if (trailingNumberKey !== null && present.has(trailingNumberKey)) {
      entry.matchKey = trailingNumberKey;
      entry.resolvedBy = 'trailing-number';
    }
  }
  return entries;
}

/** Keys that appear exactly once on each side, with both files. */
function oneToOne(
  left: readonly Entry[],
  right: readonly Entry[],
  keyFor: (entry: Entry) => string | null,
): { pairs: SchemeGroup[]; repeated: boolean } {
  const rightByKey = new Map(groupBy(right, keyFor));
  const pairs: SchemeGroup[] = [];
  let repeated = false;
  for (const [key, members] of groupBy(left, keyFor)) {
    const partners = rightByKey.get(key);
    if (!partners) continue;
    if (members.length > 1 || partners.length > 1) {
      repeated = true;
      continue;
    }
    pairs.push({ key, paths: pathsOf([members[0], partners[0]]).sort(compareText) });
  }
  return { pairs, repeated };
}

const parentOf = (scope: string): string => scope.slice(0, Math.max(0, scope.lastIndexOf('/')));

function qualityFolderFindings(entries: readonly Entry[]): SchemeFinding[] {
  const folders = groupBy(entries, (entry) => entry.folder.matchScope);
  const siblings = groupBy(
    folders.filter(([scope]) => scope !== ''),
    ([scope]) => parentOf(scope),
  );
  const byScope = new Map(folders);
  const findings: SchemeFinding[] = [];

  for (const [parent, children] of siblings) {
    // A quality folder may also sit next to the other size's files, directly in the parent.
    const own = byScope.get(parent);
    const candidates = own ? [[parent, own] as [string, Entry[]], ...children] : children;
    for (let i = 0; i < candidates.length; i += 1) {
      for (let j = i + 1; j < candidates.length; j += 1) {
        const [leftScope, left] = candidates[i];
        const [rightScope, right] = candidates[j];
        const named = [left, right].filter(
          (side, index) => side[0].folder.qualityNamed && !(own && i === 0 && index === 0),
        ).length;
        const smaller = Math.min(left.length, right.length);
        if (smaller < MIN_SCHEME_PAIRS) continue;
        const { pairs, repeated } = oneToOne(left, right, (entry) => entry.matchKey);
        const overlap = ratio(pairs.length, smaller);
        if (pairs.length < MIN_SCHEME_PAIRS || overlap < MIN_PAIR_OVERLAP) continue;

        const flags: SchemeFlag[] = [];
        if (named === 0) flags.push('shared-names-without-quality-folder');
        if (named === 1) flags.push('one-folder-unnamed');
        if (repeated) flags.push('repeated-names');
        findings.push({
          scheme: named === 0 ? 'mixed' : 'quality-folders',
          scope: parent,
          confidence: named === 0 ? 0 : overlap,
          signals: { left: leftScope, right: rightScope, pairs: pairs.length, smallerSide: smaller, overlap },
          groups: pairs,
          removedMarkers: markersOf([...left, ...right]),
          flags,
        });
      }
    }
  }
  return findings;
}

function prefixFinding(scope: string, entries: readonly Entry[]): SchemeFinding | null {
  // An edit of a file that is here has no partner of its own and would only dilute the overlap. A
  // trailing phrase with no such original is ordinary text, for example a project name.
  const originals = new Set(
    entries.filter((entry) => entry.name.editKey === null).map((entry) => entry.matchKey),
  );
  const plain = entries.filter(
    (entry) => entry.name.editKey === null || !originals.has(entry.name.editKey),
  );
  const low = plain.filter((entry) => entry.name.prefixQuality === 'low');
  const high = plain.filter((entry) => entry.name.prefixQuality === 'high');
  const smaller = Math.min(low.length, high.length);
  if (smaller < MIN_SCHEME_PAIRS) return null;
  const { pairs, repeated } = oneToOne(low, high, (entry) => entry.matchKey);
  const overlap = ratio(pairs.length, smaller);
  if (pairs.length < MIN_SCHEME_PAIRS || overlap < MIN_PAIR_OVERLAP) return null;
  return {
    scheme: 'quality-prefix',
    scope,
    confidence: overlap,
    signals: { pairs: pairs.length, smallerSide: smaller, overlap },
    groups: pairs,
    removedMarkers: markersOf([...low, ...high]),
    flags: repeated ? ['repeated-names'] : [],
  };
}

/** A finding for a scheme that a set of files in one folder follows by the shape of their names. */
function shapeFinding(
  scheme: SchemeKind,
  scope: string,
  members: readonly Entry[],
  total: number,
  groupKey: (entry: Entry) => string | null,
  signals: Record<string, number | string> = {},
): SchemeFinding {
  return {
    scheme,
    scope,
    confidence: ratio(members.length, total),
    signals: { files: members.length, folderFiles: total, ...signals },
    groups: groupBy(members, groupKey).map(([key, group]) => ({ key, paths: pathsOf(group) })),
    removedMarkers: markersOf(members),
    flags: [],
  };
}

function folderFindings(scope: string, entries: readonly Entry[]): SchemeFinding[] {
  const findings: SchemeFinding[] = [];
  const total = entries.length;
  const prefix = prefixFinding(scope, entries);
  if (prefix) findings.push(prefix);

  const cameras = groupBy(entries, (entry) => entry.name.camera?.prefix ?? null);
  for (const [cameraPrefix, members] of cameras) {
    const counters = new Set(members.map((entry) => entry.name.camera?.counter));
    if (counters.size < MIN_SERIES_FILES) continue;
    findings.push(
      shapeFinding('camera-series', scope, members, total, (e) => e.name.camera?.id ?? null, {
        prefix: cameraPrefix,
        counters: counters.size,
      }),
    );
  }

  for (const [slug, members] of groupBy(entries, (entry) => entry.name.webExport?.slug ?? null)) {
    if (members.length < MIN_SERIES_FILES) continue;
    findings.push(
      shapeFinding('web-export', scope, members, total, (e) => e.name.webExport?.number ?? null, {
        slug,
      }),
    );
  }

  const screenshots = entries.filter((entry) => entry.name.screenshot);
  if (screenshots.length >= MIN_SCREENSHOTS) {
    findings.push(shapeFinding('screenshots', scope, screenshots, total, () => 'screenshot'));
  }

  const titled = entries.filter(
    ({ name }) =>
      name.titleKey !== null && !name.screenshot && !name.webExport && name.camera === null,
  );
  if (titled.length >= MIN_TITLED_FILES) {
    findings.push({
      ...shapeFinding('titled-works', scope, titled, total, (e) => e.name.titleKey),
      confidence: TITLED_CONFIDENCE,
      flags: ['suggestions-only'],
    });
  }
  return findings;
}

function nameLinks(entries: readonly Entry[], schemes: readonly SchemeFinding[]): NameLink[] {
  const partners = new Map<string, string[]>();
  for (const finding of schemes) {
    if (finding.scheme !== 'quality-folders' && finding.scheme !== 'quality-prefix') continue;
    for (const { paths } of finding.groups) {
      for (const own of paths) {
        partners.set(own, [...(partners.get(own) ?? []), ...paths.filter((other) => other !== own)]);
      }
    }
  }
  /** True when a recognised scheme pairs every member with another member. */
  const proven = (members: readonly Entry[]): boolean => {
    const paths = new Set(pathsOf(members));
    return [...paths].every((own) => (partners.get(own) ?? []).some((other) => paths.has(other)));
  };
  const links: NameLink[] = [];
  const add = (
    kind: NameLinkKind,
    key: string,
    members: readonly Entry[],
    strength: NameLinkStrength,
  ): void => {
    if (members.length < 2) return;
    links.push({ kind, key, strength, paths: pathsOf(members).sort(compareText) });
  };

  for (const [key, members] of groupBy(entries, (e) => (e.name.screenshot ? null : e.name.exactKey))) {
    const oneFolder = new Set(members.map((e) => e.folder.matchScope)).size === 1;
    const twoFormats = new Set(members.map((e) => e.extension)).size === members.length;
    // A bare counter such as `001` repeats across folders and means nothing there.
    const otherwise = !oneFolder && !hasLetters(key) ? 'weak' : 'supporting';
    add('exact', key, members, proven(members) || (oneFolder && twoFormats) ? 'strong' : otherwise);
  }

  for (const [key, members] of groupBy(entries, (e) => e.matchKey)) {
    // Identical names are already the exact link.
    if (new Set(members.map((e) => e.name.exactKey)).size < 2) continue;
    const resolved = members.find((e) => e.resolvedBy !== null)?.resolvedBy;
    add(resolved ?? 'variant', key, members, proven(members) ? 'strong' : 'supporting');
  }

  const byBase = new Map(groupBy(entries, (e) => e.matchKey));
  for (const [key, edits] of groupBy(entries, (e) => e.name.editKey)) {
    const originals = (byBase.get(key) ?? []).filter((e) => e.name.editKey === null);
    if (originals.length > 0) add('edit', key, [...originals, ...edits], 'supporting');
  }

  for (const [id, members] of groupBy(entries, (e) => e.name.camera?.id ?? null)) {
    add('camera', id, members, members.some((e) => e.name.weakWord) ? 'weak' : 'supporting');
  }

  const titleOrBase = groupBy(entries, (e) =>
    e.name.camera || e.name.screenshot ? null : (e.name.titleKey ?? e.matchKey),
  );
  for (const [key, members] of titleOrBase) {
    if (members.some((e) => e.name.titleKey !== null)) add('title', key, members, 'weak');
  }
  return links;
}

export function detectSchemes(files: readonly SchemeFile[]): SchemeReport {
  const entries = entriesOf(files);
  const folders = groupBy(entries, (entry) => entry.folder.matchScope);
  const schemes = qualityFolderFindings(entries);
  for (const [scope, members] of folders) schemes.push(...folderFindings(scope, members));

  const covered = new Set(
    schemes.filter((s) => s.scheme !== 'mixed').flatMap((s) => s.groups.flatMap((g) => g.paths)),
  );
  for (const [scope, members] of folders) {
    const rest = members.filter((entry) => !covered.has(entry.relativePath));
    if (rest.length === 0) continue;
    schemes.push({
      scheme: 'mixed',
      scope,
      confidence: 0,
      signals: { files: rest.length, folderFiles: members.length },
      groups: [{ key: 'unmatched', paths: pathsOf(rest) }],
      removedMarkers: markersOf(rest),
      flags: [],
    });
  }

  schemes.sort((a, b) => compareText(a.scope, b.scope) || compareText(a.scheme, b.scheme));
  return {
    files: entries.map(({ relativePath, name, folder }) => ({ relativePath, name, folder })),
    schemes,
    links: nameLinks(entries, schemes),
  };
}
