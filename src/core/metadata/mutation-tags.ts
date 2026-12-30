/**
 * P4 §2.4 — one classification for every writable metadata tag.
 *
 * `buildDualLayerWritePlan` (and the narrow keyword/stack-order/legacy-cleanup planners beside it)
 * can emit a bounded set of ExifTool tag families. Undo may only restore what class 1 captures;
 * class 2 is always minted fresh; class 3 proves the file/artwork identity did not change; class 4
 * is deliberately outside undo because ExifTool/other programs own those values.
 *
 * The classification is intentionally data-driven and exact. An emitted tag that is not listed
 * returns `null` (unknown) — never a silent default. The H3 conformance test feeds every key from
 * `DualLayerWritePlan.jsonPayload` and every tag parsed from `DualLayerWritePlan.args` through
 * `classifyWritePlanArgument` and requires exactly one non-null class.
 *
 * `AOSourceInvNo` is not a top-level tag. It is an identity rule for one field inside the
 * restorable `XMP-iptcExt:ArtworkOrObject` struct; `ARTWORK_OBJECT_IDENTITY_FIELDS` and
 * `getStructFieldIdentityRule` expose that rule to the restore planner instead of splitting the
 * whole tag out of class 1.
 *
 * Language alternatives are the one structured class-1 rule: a member of one of the four verified
 * lang-alt families (`XMP-dc:Title`, `XMP-dc:Description`, `XMP-dc:Rights`, `XMP-iptcExt:Event`)
 * is class 1 in its own right, exactly like the bare family. `LANG_ALT_TAG_FAMILIES` and
 * `parseLangAltTagKey` are THE definition of that shape — classification, snapshot extraction and
 * the restore planner all share it, so a language member can never be captured but unclassified,
 * or classified but uncaptured.
 */

import { ALL_TEKA_PROPERTIES, type AllTekaPropertyName } from './namespace';

export type MutationTagClass = 'restorable' | 'fresh' | 'identity' | 'outside-undo';

export interface MutationTagDefinition {
  /** Raw ExifTool tag name (group-qualified), exactly as it appears in JSON/CLI output. */
  readonly tag: string;
  readonly tagClass: MutationTagClass;
  readonly note?: string;
}

const TEKA_PROPERTY_MUTATION_CLASS: Readonly<Record<AllTekaPropertyName, 'restorable' | 'identity'>> = {
  AssetType: 'restorable',
  ShotVariant: 'restorable',
  ImageVariant: 'restorable',
  ShotNote: 'restorable',
  ShotDescription: 'restorable',
  StackOrder: 'restorable',
  Destinations: 'restorable',
  EventID: 'restorable',
  EventKind: 'restorable',
  EventYear: 'restorable',
  EventOpen: 'restorable',
  EventClose: 'restorable',
  EventComposition: 'restorable',
  WorkTypes: 'restorable',
  MediumParts: 'restorable',
  LockedFields: 'restorable',
  ImportSession: 'identity',
  SourceRawHash: 'identity',
  SourceRawName: 'identity',
  SchemaVersion: 'identity',
  LinkStatus: 'identity',
  MatchMethod: 'identity',
  MatchConfidence: 'identity',
  MatchEvidence: 'identity',
  AssetPDQ: 'identity',
  MasterImageDataSHA256: 'identity',
  MetadataSeal: 'identity',
};

function restorable(tag: string, note?: string): MutationTagDefinition {
  return { tag, tagClass: 'restorable', ...(note === undefined ? {} : { note }) };
}

function identity(tag: string, note?: string): MutationTagDefinition {
  return { tag, tagClass: 'identity', ...(note === undefined ? {} : { note }) };
}

function fresh(tag: string, note?: string): MutationTagDefinition {
  return { tag, tagClass: 'fresh', ...(note === undefined ? {} : { note }) };
}

function outsideUndo(tag: string, note?: string): MutationTagDefinition {
  return { tag, tagClass: 'outside-undo', ...(note === undefined ? {} : { note }) };
}

/**
 * ExifTool switches that appear in plan args but are not tags. `-api NoDups` (write path) and
 * `-api NoDups=0` / `-m` (restore path) are the ones the plans emit; `-charset`/`-f` are listed
 * because their bare values would otherwise parse as tag names. Every real tag is group-qualified
 * (`XMP-...`, `IPTC:...`), so a colon-free token can never be one.
 */
const WRITE_PLAN_SWITCHES: ReadonlySet<string> = new Set([
  'charset',
  'codedcharacterset',
  'api',
  'm',
  'f',
]);

/** Bare values consumed by those switches, matched case-insensitively. */
const WRITE_PLAN_OPTION_VALUES: ReadonlySet<string> = new Set([
  'utf8',
  'filename=utf8',
  'iptc=utf8',
  'nodups',
  'nodups=0',
]);

/**
 * True when a CLI token is a switch or a switch's bare value rather than a tag assignment.
 * A token containing `:` is always a tag (`-XMP-teka:Destinations=`), never an option.
 */
function isNonTagOption(text: string): boolean {
  if (text.includes(':')) return false;
  const lower = text.toLowerCase();
  const name = lower.split('=', 1)[0];
  return WRITE_PLAN_SWITCHES.has(name) || WRITE_PLAN_OPTION_VALUES.has(lower);
}

/**
 * The complete mutation classification of everything the TEKA write plans emit.
 *
 * Group 1 — restorable: exact raw value/absence is snapshotted and restored.
 * Group 2 — fresh: minted/computed on every write; never restored from a snapshot.
 * Group 3 — identity: stable provenance that a history-eligible save must prove unchanged.
 * Group 4 — outside undo: EXIF and computed container values plus append-only xmpMM History.
 */
export const DUAL_LAYER_MUTATION_TAGS: readonly MutationTagDefinition[] = Object.freeze([
  // ── Class 1: restorable dual-layer fields ────────────────────────────────────────────────────
  restorable('XMP-xmpMM:PreservedFileName', 'original filename label, restored as a label'),
  restorable('XMP-dc:Title'),
  restorable('IPTC:ObjectName'),
  restorable('XMP-photoshop:Headline'),
  restorable('IPTC:Headline'),
  restorable('XMP-dc:Description'),
  restorable('IPTC:Caption-Abstract'),
  restorable('XMP-iptcExt:ArtworkOrObject', 'AOSourceInvNo is an identity sub-field rule'),
  restorable('XMP-iptcExt:Event'),
  restorable('XMP-iptcExt:LocationShown'),
  restorable('XMP-iptcExt:Contributor'),
  restorable('IPTC:Sub-location'),
  restorable('IPTC:City'),
  restorable('IPTC:Country-PrimaryLocationName'),
  restorable('IPTC:Country-PrimaryLocationCode'),
  restorable('XMP-dc:Creator'),
  restorable('IPTC:By-line'),
  restorable('XMP-photoshop:Credit'),
  restorable('IPTC:Credit'),
  restorable('XMP-dc:Rights'),
  restorable('IPTC:CopyrightNotice'),
  restorable('XMP-photoshop:Instructions'),
  restorable('IPTC:CodedCharacterSet', 'IPTC byte-encoding marker; A3 round-trip rule'),
  restorable('XMP-dc:Subject'),
  restorable('IPTC:Keywords'),
  ...ALL_TEKA_PROPERTIES.filter((field) => TEKA_PROPERTY_MUTATION_CLASS[field] === 'restorable').map((field) => restorable(`XMP-teka:${field}`)),

  // ── Class 2: fresh per write ────────────────────────────────────────────────────────────────
  fresh('XMP-xmpMM:InstanceID', 'a new version id on every write'),
  fresh('Photoshop:IPTCDigest', 'computed by ExifTool when IPTC changes'),

  // ── Class 3: stable identity / provenance ───────────────────────────────────────────────────
  identity('XMP-xmpMM:DocumentID'),
  identity('XMP-xmpMM:OriginalDocumentID'),
  identity('XMP-xmpMM:DerivedFromDocumentID'),
  identity('XMP-xmpMM:DerivedFromInstanceID'),
  identity('XMP-xmpMM:DerivedFromOriginalDocumentID'),
  identity('XMP-dc:Source'),
  identity('XMP-iptcExt:RegistryID'),
  ...ALL_TEKA_PROPERTIES.filter((field) => TEKA_PROPERTY_MUTATION_CLASS[field] === 'identity').map((field) => identity(`XMP-teka:${field}`)),

  // ── Class 4: outside undo ───────────────────────────────────────────────────────────────────
  outsideUndo('XMP-xmpMM:History', 'append-only; P4 never restores, generates or truncates it'),
  outsideUndo('File:CurrentIPTCDigest', 'computed container value'),
]);

/**
 * Struct-field identity rules. These names never travel as top-level tags, so `classifyTag`
 * returns null for them; the restore planner consults this table while rewriting a class-1 struct.
 */
export const ARTWORK_OBJECT_TAG = 'XMP-iptcExt:ArtworkOrObject';

export const ARTWORK_OBJECT_IDENTITY_FIELDS = ['AOSourceInvNo'] as const;

const STRUCT_FIELD_IDENTITY_RULES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  [ARTWORK_OBJECT_TAG]: ARTWORK_OBJECT_IDENTITY_FIELDS,
});

export function getStructFieldIdentityRule(tag: string): readonly string[] | null {
  return STRUCT_FIELD_IDENTITY_RULES[tag] ?? null;
}

function buildClassMap(): ReadonlyMap<string, MutationTagClass> {
  const map = new Map<string, MutationTagClass>();
  for (const def of DUAL_LAYER_MUTATION_TAGS) {
    const existing = map.get(def.tag);
    if (existing !== undefined) {
      throw new Error(`Duplicate mutation-tag classification for ${def.tag}`);
    }
    map.set(def.tag, def.tagClass);
  }
  return map;
}

const CLASS_BY_TAG = buildClassMap();

/**
 * Class 3 lineage detection: ExifTool can expose additional `xmpMM:DerivedFrom*` members over
 * time. They are explicit lineage, never restorable, so a documented prefix rule is safe where a
 * wildcard over `teka:*` would not be.
 */
const IDENTITY_PREFIXES: readonly string[] = ['XMP-xmpMM:DerivedFrom'];

/** Explicit class-4 family prefixes named by §2.4. */
const OUTSIDE_UNDO_PREFIXES: readonly string[] = ['EXIF:', 'File:', 'Composite:'];

const TAG_ARGUMENT_PATTERN = /^([A-Za-z0-9_:.@-]+?)(?:\+=|-=|=|$)/;

/**
 * Extracts the tag name from either a raw tag (`XMP-dc:Subject`) or a CLI argument
 * (`-XMP-dc:Subject-=foo`). Returns null for known ExifTool options and their bare values.
 */
export function extractTagName(input: string): string | null {
  let text = input.trim();
  if (text.length === 0) return null;
  if (text.startsWith('-')) text = text.slice(1);
  if (isNonTagOption(text)) return null;

  const match = TAG_ARGUMENT_PATTERN.exec(text);
  if (match === null) return null;
  return match[1];
}

/**
 * Class-1 tags whose XMP value is a language alternative. Verified against ExifTool 13.64:
 * `-Tag-de` is accepted for these four families and rejected for the other class-1 families, so
 * this is a closed structured rule — never a general `-xx` suffix rule.
 */
export const LANG_ALT_TAG_FAMILIES: readonly string[] = Object.freeze([
  'XMP-dc:Title',
  'XMP-dc:Description',
  'XMP-dc:Rights',
  'XMP-iptcExt:Event',
]);

/**
 * The suffix shapes ExifTool 13.64 accepts after a lang-alt family name: a language code
 * (`-de`), a `-`-joined sequence such as `-zh-Hant` / `-pt-BR`, and the explicit `-x-default`
 * alias for the family's default item. A bare family key IS the x-default item.
 */
const LANG_ALT_SUFFIX_PATTERN = /^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$/;

export interface LangAltTagKey {
  /** The class-1 family the member belongs to, e.g. `XMP-dc:Title`. */
  readonly family: string;
  /** `x-default` for the bare family or the `-x-default` alias, otherwise the suffix as written. */
  readonly language: string;
}

/** Matches an already-extracted tag name against the lang-alt family table. */
function matchLangAltTag(tag: string): LangAltTagKey | null {
  for (const family of LANG_ALT_TAG_FAMILIES) {
    if (tag === family) return { family, language: 'x-default' };
    if (!tag.startsWith(`${family}-`)) continue;
    const suffix = tag.slice(family.length + 1);
    if (!LANG_ALT_SUFFIX_PATTERN.test(suffix)) continue;
    return {
      family,
      language: suffix.toLowerCase() === 'x-default' ? 'x-default' : suffix,
    };
  }
  return null;
}

/**
 * Parses a lang-alt member key — `XMP-dc:Title` (x-default), `XMP-dc:Title-de`,
 * `XMP-dc:Title-x-default` — from a raw tag name or a CLI argument. Returns null for every tag
 * outside the four verified families, including `XMP-dc:Creator-de` and `XMP-dc:Title-1`.
 */
export function parseLangAltTagKey(input: string): LangAltTagKey | null {
  const tag = extractTagName(input);
  if (tag === null) return null;
  return matchLangAltTag(tag);
}

/**
 * Classifies one writable tag. Accepts a raw tag name or a CLI argument. Returns null for an
 * unknown tag or a non-tag option — an unclassified emitted tag must fail the conformance test,
 * not be guessed into a class.
 */
export function classifyTag(input: string): MutationTagClass | null {
  const tag = extractTagName(input);
  if (tag === null) return null;

  const exact = CLASS_BY_TAG.get(tag);
  if (exact !== undefined) return exact;

  // Structured family rule: a language member of a verified lang-alt family is class-1 state.
  if (matchLangAltTag(tag) !== null) return 'restorable';

  for (const prefix of OUTSIDE_UNDO_PREFIXES) {
    if (tag.startsWith(prefix)) return 'outside-undo';
  }
  for (const prefix of IDENTITY_PREFIXES) {
    if (tag.startsWith(prefix)) return 'identity';
  }
  return null;
}

/** Convenience wrapper used by the H3 conformance pass over plan args. */
export function classifyWritePlanArgument(input: string): MutationTagClass | 'option' | null {
  const trimmed = input.trim();
  const withoutDash = trimmed.startsWith('-') ? trimmed.slice(1) : trimmed;
  if (isNonTagOption(withoutDash)) return 'option';
  return classifyTag(trimmed);
}

/** True only for class-1 tags — the set `MetadataSnapshotV2.tags` must capture. */
export function isRestorableTag(input: string): boolean {
  return classifyTag(input) === 'restorable';
}

/** Every class-1 raw tag name, in declaration order. */
export const RESTORABLE_TAG_NAMES: readonly string[] = Object.freeze(
  DUAL_LAYER_MUTATION_TAGS.filter((def) => def.tagClass === 'restorable').map((def) => def.tag),
);

/** Every class-3 raw tag name, in declaration order. */
export const IDENTITY_TAG_NAMES: readonly string[] = Object.freeze(
  DUAL_LAYER_MUTATION_TAGS.filter((def) => def.tagClass === 'identity').map((def) => def.tag),
);
