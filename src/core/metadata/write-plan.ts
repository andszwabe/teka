import crypto from 'node:crypto';
import { resolveCreators } from '../../shared/creators';
import { deriveEventComposition } from '../../shared/event-participants';
import {
  assertValidKeyword,
  extractLegacyTekaTokens,
  normalizeKeywordKey,
} from '../../shared/keywords';
import { mediumPartLabel } from '../../shared/medium-parts';
import { personNames } from '../../shared/person-names';
import {
  canonicalizeTitleImportPayload,
  normalizeLanguageTagForXmp,
  titleEntriesFor,
} from '../../shared/title-languages';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import type {
  ArtworkObjectEntry,
  DualLayerMetadata,
  KeptEmbeddedField,
} from '../../shared/types';
import {
  joinMultiValues,
  normalizeArtworkTypeValue,
  resolveEntryMedia,
  resolveEntryMediumParts,
  resolveEntryTypes,
} from '../../shared/vocabularies';
import { isPermanentEventId } from '../db/entity-identity';
import { formatDimensionsDisplay, yearToTwoDigitPrefix } from '../naming/engine';
import { toNfc } from '../naming/unicode';
import { applyFieldLocks, parseLockedFields, type LockPatch } from './field-locks';
import type { RawTagRecord } from './exiftool-adapter';
import {
  deriveSourceDocumentId,
  isKnownTekaProperty,
  parseTekaWritePlanArg,
  PROVENANCE_REGISTRY_ORG_ID,
  PROVENANCE_XMP_SCHEMA_VERSION,
} from './namespace';
import {
  buildMetadataSealCore,
  canonicalCompactJson,
  computeMetadataSeal,
} from './provenance-seal';
import {
  extractRawKeywordSets,
  normalizeIsoDate,
  parseDualLayerMetadata,
} from './reader';

export {
  DEFAULT_MAIN_LANGUAGE,
  LANGUAGE_OPTIONS,
  canonicalLanguageTag,
  normalizeLanguageTagForXmp,
  titleEntriesFor,
  type LanguageOption,
  type TitleEntry,
  type TitleEntryInput,
} from '../../shared/title-languages';

const IIM_HEADLINE_MAX_BYTES = 256;
const IIM_CAPTION_MAX_BYTES = 2000;

const UTF8_ARG_HEADER: readonly string[] = [
  '-codedcharacterset=utf8',
  '-charset',
  'utf8',
  '-charset',
  'filename=utf8',
  '-charset',
  'iptc=UTF8',
  '-IPTC:CodedCharacterSet=UTF8',
];

export interface KeywordPatch {
  add?: readonly string[];
  remove?: readonly string[];
}

export interface ExistingKeywordSets {
  xmpSubject?: readonly string[];
  iptcKeywords?: readonly string[];
}

export interface DualLayerWriteOptions {
  keywordPatch?: KeywordPatch;
  existingKeywords?: ExistingKeywordSets;
  existingRawTags?: RawTagRecord;
  /** S5B-08: differential bag edit. Omit to leave `XMP-teka:LockedFields` as parsed. */
  lockPatch?: LockPatch;
  /**
   * Import only: of these fields a blank one means "nobody decided it", so the value the file was
   * delivered with stays. For every other field, and in every other save, blank removes the value.
   */
  keepEmbedded?: readonly KeptEmbeddedField[];
  /**
   * Import only (D-166): when writing or clearing the photographer or copyright, also remove the
   * camera's EXIF `Artist` or `Copyright` so the file carries one answer per fact. A field kept
   * undecided (`keepEmbedded` with a blank value) and saves in the vault leave EXIF alone.
   */
  clearExifRights?: boolean;
}

export interface DualLayerWritePlan {
  args: string[];
  jsonPayload: Record<string, unknown>;
  documentId: string;
  instanceId: string;
}

export interface LegacyUndoInput {
  before: { xmpSubject: string[]; iptcKeywords: string[] };
  after: { xmpSubject: string[]; iptcKeywords: string[] };
}

export function assertKnownTekaWritePlan(
  jsonPayload?: Record<string, unknown>,
  args?: readonly string[],
): void {
  if (jsonPayload) {
    for (const key of Object.keys(jsonPayload)) {
      if (!key.startsWith('XMP-teka:')) continue;
      const prop = key.slice('XMP-teka:'.length);
      if (!isKnownTekaProperty(prop)) {
        throw new Error(`Unregistered XMP-teka property in write plan payload: ${key}`);
      }
    }
  }
  if (args) {
    for (const arg of args) {
      const parsed = parseTekaWritePlanArg(arg);
      if (parsed) {
        if (!isKnownTekaProperty(parsed.property)) {
          throw new Error(`Unregistered XMP-teka property in write plan args: ${arg}`);
        }
        continue;
      }
      if (arg.startsWith('-XMP-teka:')) {
        const prop = arg.slice('-XMP-teka:'.length);
        if (!isKnownTekaProperty(prop)) {
          throw new Error(`Unregistered XMP-teka property in write plan args: ${arg}`);
        }
      }
    }
  }
}

/**
 * Generates an immutable artwork inventory number (AOSourceInvNo) for Obsidian-style
 * cross-file linking across exhibition views and artwork folders.
 */
export function generateArtworkInvNo(year?: string | number | null): string {
  const yy = year ? yearToTwoDigitPrefix(year) : yearToTwoDigitPrefix(new Date().getFullYear());
  const rand = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `TK-${yy}-${rand}`;
}

/**
 * Truncates a UTF-8 string cleanly at a byte boundary without splitting multi-byte
 * characters (e.g., Polish diacritics). Used strictly for fixed-byte IIM Layer-2 mirrors
 * (`ObjectName`, `Headline`, `Caption-Abstract`, `By-line`, etc.) — NEVER for keywords.
 */
export function truncateUtf8Bytes(input: string, maxBytes: number): string {
  const nfc = toNfc(input);
  if (Buffer.byteLength(nfc, 'utf8') <= maxBytes) return nfc;
  let out = '';
  let used = 0;
  for (const ch of nfc) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes > maxBytes) break;
    out += ch;
    used += chBytes;
  }
  return out;
}

export function formatPhysicalDescription(entry: ArtworkObjectEntry): string | null {
  const dims =
    entry.dimensionsRaw ??
    formatDimensionsDisplay(entry.heightCm, entry.widthCm, entry.depthCm);
  const mediaStr = joinMultiValues(resolveEntryMedia(entry));
  const parts = [mediaStr || null, dims?.trim()].filter(Boolean) as string[];
  return parts.length > 0 ? toNfc(parts.join(', ')) : null;
}

function curatorCaption(meta: DualLayerMetadata): string | null {
  const names = personNames(meta.curator);
  if (names.length === 0) return null;
  return `${names.length > 1 ? 'Curators' : 'Curator'}: ${names.join(', ')}`;
}

/**
 * Formats a clean UTF-8 Polish/English museum tombstone caption suitable for
 * Cargo.site clipboard copy AND for Layer 2 dc:description / IPTC:Caption-Abstract.
 */
export function formatTombstoneCaption(meta: DualLayerMetadata): string {
  if (meta.assetType === 'artwork' && meta.artworks.length > 0) {
    const w = meta.artworks[0];
    const dims =
      w.dimensionsRaw ?? formatDimensionsDisplay(w.heightCm, w.widthCm, w.depthCm);
    const mediaStr = joinMultiValues(resolveEntryMedia(w));
    const creatorsStr = resolveCreators(w).join(', ');
    const coreParts = [creatorsStr || null, w.title, w.year, mediaStr || null, dims].filter(
      (p): p is string => Boolean(p && p.trim().length > 0),
    );
    let sentence = `${coreParts.join(', ')}.`;

    const contextParts = [
      meta.eventTitle,
      meta.venue,
      curatorCaption(meta),
    ].filter((p): p is string => Boolean(p && p.trim().length > 0));
    if (contextParts.length > 0) {
      sentence += ` ${contextParts.join(', ')}.`;
    }
    if (meta.captionExtra && meta.captionExtra.trim()) {
      sentence += ` ${meta.captionExtra.trim()}`;
    }
    if (meta.photographer && meta.photographer.trim()) {
      sentence += ` Photo: ${meta.photographer.trim()}.`;
    }
    return toNfc(sentence.trim());
  }

  // Exhibition view tombstone; Other uses the same form and has no caption when nothing is known.
  const headerParts: string[] = [];
  if (meta.eventTitle) headerParts.push(meta.eventTitle.trim());
  const year = meta.artworks[0]?.year ?? null;
  if (meta.venue) {
    headerParts.push(year ? `${meta.venue.trim()} (${year})` : meta.venue.trim());
  }
  const curators = curatorCaption(meta);
  if (curators) headerParts.push(curators);
  const untitledCaption = meta.assetType === 'other' ? '' : 'Exhibition view.';
  let sentence = headerParts.length > 0 ? `${headerParts.join(', ')}.` : untitledCaption;

  const visibleTitles = meta.artworks
    .map((a) => a.title.trim())
    .filter(Boolean);
  if (visibleTitles.length > 0) {
    sentence += ` Works visible: ${visibleTitles.join(', ')}.`;
  }
  if (meta.captionExtra && meta.captionExtra.trim()) {
    sentence += ` ${meta.captionExtra.trim()}`;
  }
  if (meta.photographer && meta.photographer.trim()) {
    sentence += ` Photo: ${meta.photographer.trim()}.`;
  }
  return toNfc(sentence.trim());
}

function buildValidatedKeywordDeltaArgs(
  patch: KeywordPatch,
  existing?: ExistingKeywordSets,
): string[] {
  const args: string[] = [];

  if (patch.remove && patch.remove.length > 0) {
    const seenRemove = new Set<string>();
    for (const rawRem of patch.remove) {
      if (!rawRem || rawRem.trim().length === 0) continue;
      if (seenRemove.has(rawRem)) continue;
      seenRemove.add(rawRem);
      // Verbatim string removal (preserves NFD or non-normalized on-disk sequences)
      args.push(`-XMP-dc:Subject-=${rawRem}`, `-IPTC:Keywords-=${rawRem}`);
    }
  }

  if (patch.add && patch.add.length > 0) {
    const existingXmpKeys = new Set(
      (existing?.xmpSubject ?? []).map((k) => normalizeKeywordKey(k)).filter(Boolean),
    );
    const existingIptcKeys = new Set(
      (existing?.iptcKeywords ?? []).map((k) => normalizeKeywordKey(k)).filter(Boolean),
    );
    const seenAddKeys = new Set<string>();
    for (const rawAdd of patch.add) {
      const valid = assertValidKeyword(rawAdd);
      const key = normalizeKeywordKey(valid);
      if (seenAddKeys.has(key)) continue;
      seenAddKeys.add(key);
      if (!existingXmpKeys.has(key)) {
        args.push(`-XMP-dc:Subject+=${valid}`);
      }
      if (!existingIptcKeys.has(key)) {
        args.push(`-IPTC:Keywords+=${valid}`);
      }
    }
  }

  return args;
}

/**
 * Builds non-destructive ExifTool CLI arguments for differential keyword additions/removals
 * (`+=`/`-=`) paired symmetrically across `XMP-dc:Subject` and `IPTC:Keywords`.
 */
export function buildKeywordPatchArgs(
  patch: KeywordPatch,
  existing?: ExistingKeywordSets,
): string[] {
  const deltaArgs = buildValidatedKeywordDeltaArgs(patch, existing);
  if (deltaArgs.length === 0) return [];

  const args: string[] = [...UTF8_ARG_HEADER];
  if (patch.add && patch.add.length > 0) {
    args.push('-api', 'NoDups');
  }
  args.push(...deltaArgs, '-Photoshop:IPTCDigest=new');
  return args;
}

/**
 * Builds ExifTool CLI arguments to migrate legacy v0.1.1 token state into `XMP-teka:*`
 * and strip ONLY exact closed-vocabulary legacy tokens from `XMP-dc:Subject` / `IPTC:Keywords`.
 */
export function buildCleanLegacyTokensArgs(
  rawTags: RawTagRecord,
  parsedMeta?: DualLayerMetadata,
): string[] {
  const { xmpSubject, iptcKeywords } = extractRawKeywordSets(rawTags);
  const legacyTokens = extractLegacyTekaTokens([...xmpSubject, ...iptcKeywords]);
  if (legacyTokens.length === 0) return [];

  const meta = parsedMeta ?? parseDualLayerMetadata(rawTags);
  const args: string[] = [...UTF8_ARG_HEADER];

  args.push(`-XMP-teka:AssetType=${meta.assetType}`);
  if (meta.shotVariant && meta.shotVariant.trim()) {
    const cleanVariant = toNfc(meta.shotVariant.trim());
    args.push(
      `-XMP-teka:ShotVariant=${meta.assetType === 'view' ? cleanVariant : cleanVariant.toLowerCase()}`,
    );
  }
  if (meta.destinations.length > 0) {
    args.push('-XMP-teka:Destinations=');
    for (const dest of meta.destinations) {
      args.push(`-XMP-teka:Destinations+=${dest}`);
    }
  }
  if (meta.eventKind) {
    args.push(`-XMP-teka:EventKind=${meta.eventKind}`);
  }
  if (meta.eventYear && /^(19|20)\d{2}$/.test(meta.eventYear.trim())) {
    args.push(`-XMP-teka:EventYear=${meta.eventYear.trim()}`);
  }
  const openDate = normalizeIsoDate(meta.openingDate);
  if (openDate) {
    args.push(`-XMP-teka:EventOpen=${openDate}`);
  }
  const closeDate = normalizeIsoDate(meta.closingDate);
  if (closeDate) {
    args.push(`-XMP-teka:EventClose=${closeDate}`);
  }
  const effectiveShowKind =
    meta.eventParticipants && meta.eventParticipants.length > 0
      ? deriveEventComposition(meta.eventParticipants)
      : meta.showKind;
  if (effectiveShowKind) {
    args.push(`-XMP-teka:EventComposition=${effectiveShowKind}`);
  }
  if (meta.assetType === 'artwork') {
    let workTypes = meta.artworks[0]
      ? resolveEntryTypes(meta.artworks[0]).map((wt) => toNfc(wt).trim()).filter(Boolean)
      : [];
    if (workTypes.length === 0) {
      const fromLegacy = legacyTokens
        .filter((t) => toNfc(t.trim()).toLowerCase().startsWith('worktype:'))
        .map((t) => normalizeArtworkTypeValue(toNfc(t.trim()).slice(9).trim()))
        .filter(Boolean);
      workTypes = Array.from(new Set(fromLegacy));
    }
    if (workTypes.length > 0) {
      args.push('-XMP-teka:WorkTypes=');
      for (const wt of workTypes) {
        args.push(`-XMP-teka:WorkTypes+=${wt}`);
      }
    }
  }

  for (const token of legacyTokens) {
    args.push(`-XMP-dc:Subject-=${token}`, `-IPTC:Keywords-=${token}`);
  }

  args.push('-Photoshop:IPTCDigest=new');
  assertKnownTekaWritePlan(undefined, args);
  return args;
}

/**
 * Builds ExifTool CLI arguments to restore exact removed tokens from a journal entry.
 */
export function buildUndoLegacyCleanupArgs(entry: LegacyUndoInput): string[] {
  const afterXmpSet = new Set(entry.after.xmpSubject);
  const afterIptcSet = new Set(entry.after.iptcKeywords);

  const removedXmp = entry.before.xmpSubject.filter((v) => !afterXmpSet.has(v));
  const removedIptc = entry.before.iptcKeywords.filter((v) => !afterIptcSet.has(v));

  if (removedXmp.length === 0 && removedIptc.length === 0) {
    return [];
  }

  const args: string[] = [...UTF8_ARG_HEADER, '-api', 'NoDups'];
  const seenXmp = new Set<string>();
  for (const val of removedXmp) {
    if (seenXmp.has(val)) continue;
    seenXmp.add(val);
    args.push(`-XMP-dc:Subject+=${val}`);
  }
  const seenIptc = new Set<string>();
  for (const val of removedIptc) {
    if (seenIptc.has(val)) continue;
    seenIptc.add(val);
    args.push(`-IPTC:Keywords+=${val}`);
  }
  args.push('-Photoshop:IPTCDigest=new');
  return args;
}

function escapeExifStructValue(v: string): string {
  return v.replace(/([,|{}[\]])/g, '|$1');
}

function hasMatchingLastHistoryEntry(
  existingRawTags: RawTagRecord | undefined,
  action: string,
  agent: string,
  params: string,
): boolean {
  if (!existingRawTags) return false;
  const rawHistory = existingRawTags['XMP-xmpMM:History'];
  const list = Array.isArray(rawHistory)
    ? rawHistory
    : rawHistory && typeof rawHistory === 'object'
      ? [rawHistory]
      : [];
  if (list.length === 0) return false;
  const last = list[list.length - 1];
  if (!last || typeof last !== 'object') return false;
  const rec = last as Record<string, unknown>;
  return (
    String(rec.Action ?? '').trim() === action &&
    String(rec.SoftwareAgent ?? '').trim() === agent &&
    String(rec.Parameters ?? '').trim() === params
  );
}

/**
 * Builds the non-destructive Dual-Layer IPTC Extension (Layer 1) + IPTC Core/IIM UTF-8 (Layer 2)
 * + `XMP-teka:*` namespace write payload.
 *
 * - NEVER clears or replaces `XMP-dc:Subject` or `IPTC:Keywords`.
 * - NEVER touches `EXIF:DateTimeOriginal` or `IPTC:DateCreated`.
 * - Keyword changes happen strictly through optional differential `options.keywordPatch`.
 */
export function buildDualLayerWritePlan(
  meta: DualLayerMetadata,
  options: DualLayerWriteOptions = {},
): DualLayerWritePlan {
  // S5B-08 §3: locks are resolved before anything is derived (primary title, caption, artwork
  // object), so every downstream value is built from the held on-disk value. The bag itself is
  // read from the same `existingRawTags` the transaction read from disk.
  const hadOnDiskLocks =
    options.existingRawTags !== undefined &&
    parseLockedFields(options.existingRawTags).length > 0;
  meta = applyFieldLocks(
    meta,
    options.existingRawTags ? parseDualLayerMetadata(options.existingRawTags) : parseDualLayerMetadata({}),
    options.lockPatch,
  );
  // Other names no works and has no variants; the clearing args below remove what a file still carries.
  if (meta.assetType === 'other') meta = { ...meta, artworks: [], shotVariant: null };

  const documentId =
    meta.documentId ||
    (meta.provenance ? crypto.randomUUID() : `xmp.did:${crypto.randomUUID()}`);
  const instanceId = `xmp.iid:${crypto.randomUUID()}`;

  const primaryTitle =
    meta.assetType === 'artwork'
      ? meta.artworks[0]?.title ?? meta.eventTitle ?? ''
      : meta.eventTitle ?? meta.artworks[0]?.title ?? '';

  // D-143: the primary title is the x-default item (the bare `XMP-dc:Title` key is kept in the
  // payload for existing readers, then canonicalised at the ExifTool import boundary). The second
  // title is a separate language member and never affects a filename.
  const secondaryTitle = meta.artworks[0]?.titleSecondary ?? '';
  const secondaryLanguage = normalizeLanguageTagForXmp(meta.artworks[0]?.titleSecondaryLang);
  const titlePayload: Record<string, unknown> = {};
  for (const entry of titleEntriesFor({
    title: primaryTitle,
    secondaryTitle,
    secondLanguage: secondaryLanguage,
  })) {
    const text = toNfc(entry.text);
    if (entry.isDefault) titlePayload['XMP-dc:Title'] = text;
    titlePayload[`XMP-dc:Title-${entry.language}`] = text;
  }

  const caption = formatTombstoneCaption(meta);

  // Layer 1: IPTC Extension ArtworkOrObject[] structured array
  const artworkOrObject = meta.artworks.map((entry) => {
    const struct: Record<string, unknown> = {
      AOSourceInvNo: entry.invNo || generateArtworkInvNo(entry.year),
      ...(entry.title.trim() ? { AOTitle: toNfc(entry.title) } : {}),
    };
    // R-02 / D-106: write every creator the entry holds — never a one-element array that erases co-authors.
    const creators = resolveCreators(entry);
    if (creators.length > 0) struct.AOCreator = creators;
    if (entry.year) {
      if (/^\d{4}$/.test(entry.year.trim())) {
        struct.AODateCreated = entry.year.trim();
      } else {
        struct.AOCircaDateCreated = toNfc(entry.year.trim());
      }
    }
    const phys = formatPhysicalDescription(entry);
    if (phys) struct.AOPhysicalDescription = phys;
    if (entry.copyright) struct.AOCopyrightNotice = toNfc(entry.copyright);
    return struct;
  });

  const jsonPayload: Record<string, unknown> = {
    'XMP-xmpMM:DocumentID': documentId,
    'XMP-xmpMM:InstanceID': instanceId,
    ...(meta.preservedFileName && meta.preservedFileName.trim()
      ? { 'XMP-xmpMM:PreservedFileName': toNfc(meta.preservedFileName.trim()) }
      : {}),
    // P-6 / R-14: an untitled work writes NO title tags — never an empty dc:Title (and therefore
    // no empty language member either). Absence is the metadata layer's spelling of "untitled", so
    // the args below clear any title already in the file; the tags reappear when the work is titled.
    ...titlePayload,
    ...(primaryTitle.trim()
      ? {
          'IPTC:ObjectName': truncateUtf8Bytes(primaryTitle, 64),
          'XMP-photoshop:Headline': toNfc(primaryTitle),
          'IPTC:Headline': truncateUtf8Bytes(primaryTitle, IIM_HEADLINE_MAX_BYTES),
        }
      : {}),
    ...(caption
      ? {
          'XMP-dc:Description': caption,
          'IPTC:Caption-Abstract': truncateUtf8Bytes(caption, IIM_CAPTION_MAX_BYTES),
        }
      : {}),
  };

  if (artworkOrObject.length > 0) {
    jsonPayload['XMP-iptcExt:ArtworkOrObject'] = artworkOrObject;
  }

  if (meta.eventTitle?.trim()) {
    jsonPayload['XMP-iptcExt:Event'] = toNfc(meta.eventTitle);
  }

  if (meta.venue || meta.city || meta.country || meta.countryCode) {
    const loc: Record<string, string> = {};
    if (meta.venue) {
      loc.Sublocation = toNfc(meta.venue);
      jsonPayload['IPTC:Sub-location'] = truncateUtf8Bytes(meta.venue, 32);
    }
    if (meta.city) {
      loc.City = toNfc(meta.city);
      jsonPayload['IPTC:City'] = truncateUtf8Bytes(meta.city, 32);
    }
    if (meta.country) {
      loc.CountryName = toNfc(meta.country);
      jsonPayload['IPTC:Country-PrimaryLocationName'] = truncateUtf8Bytes(meta.country, 64);
    }
    if (meta.countryCode) {
      const code = meta.countryCode.trim().toUpperCase();
      if (code) {
        loc.CountryCode = code;
        // A fixed 3-byte IIM field: ExifTool pads a 2-letter code with a space too, but warns.
        jsonPayload['IPTC:Country-PrimaryLocationCode'] = truncateUtf8Bytes(code, 3).padEnd(3);
      }
    }
    if (Object.keys(loc).length > 0) {
      jsonPayload['XMP-iptcExt:LocationShown'] = [loc];
    }
  }

  const contribMap = new Map<string, { Name: string; roles: Set<string> }>();
  const addContribRole = (rawName: string | null | undefined, rolesToAdd: readonly string[]) => {
    if (!rawName) return;
    const cleanName = toNfc(rawName.replace(/\s+/g, ' ').trim());
    if (!cleanName) return;
    const key = normalizeTitleQuery(cleanName);
    if (!key) return;
    let entry = contribMap.get(key);
    if (!entry) {
      entry = { Name: cleanName, roles: new Set<string>() };
      contribMap.set(key, entry);
    }
    for (const role of rolesToAdd) entry.roles.add(role);
  };

  for (const name of personNames(meta.curator)) addContribRole(name, ['curator']);
  for (const name of personNames(meta.exhibitionTextAuthor)) addContribRole(name, ['text-author']);
  if (meta.pressReleaseAuthor && meta.pressReleaseAuthor.trim()) {
    addContribRole(meta.pressReleaseAuthor, ['press-release-author']);
  }
  for (const p of meta.eventParticipants ?? []) {
    addContribRole(p.name, p.isSelf ? ['event-participant', 'self'] : ['event-participant']);
  }
  const contributors = Array.from(contribMap.values()).map((c) => ({
    Name: c.Name,
    Role: Array.from(c.roles),
  }));
  if (contributors.length > 0) {
    jsonPayload['XMP-iptcExt:Contributor'] = contributors;
  }

  if (meta.photographer && meta.photographer.trim()) {
    const cleanPhotog = meta.photographer.trim();
    jsonPayload['XMP-dc:Creator'] = [toNfc(cleanPhotog)];
    jsonPayload['IPTC:By-line'] = truncateUtf8Bytes(cleanPhotog, 32);
  }

  if (meta.credit && meta.credit.trim()) {
    const cleanCredit = meta.credit.trim();
    jsonPayload['XMP-photoshop:Credit'] = toNfc(cleanCredit);
    jsonPayload['IPTC:Credit'] = truncateUtf8Bytes(cleanCredit, 32);
  }

  if (meta.copyright && meta.copyright.trim()) {
    const cleanCopy = meta.copyright.trim();
    jsonPayload['XMP-dc:Rights'] = toNfc(cleanCopy);
    jsonPayload['IPTC:CopyrightNotice'] = truncateUtf8Bytes(cleanCopy, 128);
  }

  if (meta.captionExtra && meta.captionExtra.trim()) {
    jsonPayload['XMP-photoshop:Instructions'] = toNfc(meta.captionExtra.trim());
  }

  // Private XMP-teka:* namespace fields (all application hints & provenance)
  jsonPayload['XMP-teka:AssetType'] = meta.assetType;

  const cleanShotVariant =
    meta.shotVariant && meta.shotVariant.trim()
      ? toNfc(
          meta.assetType === 'view'
            ? meta.shotVariant.trim()
            : meta.shotVariant.trim().toLowerCase(),
        )
      : null;
  if (cleanShotVariant) {
    jsonPayload['XMP-teka:ShotVariant'] = cleanShotVariant;
  }

  const cleanImageVariant =
    meta.imageVariant && meta.imageVariant.trim() ? toNfc(meta.imageVariant.trim()) : null;
  if (cleanImageVariant) {
    jsonPayload['XMP-teka:ImageVariant'] = cleanImageVariant;
  }

  const cleanShotNote =
    meta.shotNote && meta.shotNote.trim() ? toNfc(meta.shotNote.trim()) : null;
  if (cleanShotNote) {
    jsonPayload['XMP-teka:ShotNote'] = cleanShotNote;
  }

  const cleanShotDescription = meta.shotDescription?.trim()
    ? toNfc(meta.shotDescription.trim())
    : null;
  if (cleanShotDescription) {
    jsonPayload['XMP-teka:ShotDescription'] = cleanShotDescription;
  }

  if (meta.destinations.length > 0) {
    jsonPayload['XMP-teka:Destinations'] = [...meta.destinations];
  }

  if (meta.lockedFields && meta.lockedFields.length > 0) {
    jsonPayload['XMP-teka:LockedFields'] = [...meta.lockedFields];
  }

  // The id belongs to a named event: no title, no id. `undefined` means the caller made no decision,
  // so whatever the photo carries stays.
  const eventId = meta.eventTitle?.trim() ? meta.eventId : null;
  if (isPermanentEventId(eventId)) {
    jsonPayload['XMP-teka:EventID'] = eventId;
  }

  if (meta.eventKind) {
    jsonPayload['XMP-teka:EventKind'] = meta.eventKind;
  }

  const eventYearTrimmed = meta.eventYear?.trim();
  const validEventYear =
    eventYearTrimmed && /^(19|20)\d{2}$/.test(eventYearTrimmed)
      ? Number.parseInt(eventYearTrimmed, 10)
      : null;
  if (validEventYear !== null) {
    jsonPayload['XMP-teka:EventYear'] = validEventYear;
  }

  const openDate = normalizeIsoDate(meta.openingDate);
  if (openDate) {
    jsonPayload['XMP-teka:EventOpen'] = openDate;
  }

  const closeDate = normalizeIsoDate(meta.closingDate);
  if (closeDate) {
    jsonPayload['XMP-teka:EventClose'] = closeDate;
  }

  const effectiveShowKind =
    meta.eventParticipants && meta.eventParticipants.length > 0
      ? deriveEventComposition(meta.eventParticipants)
      : meta.showKind ?? null;
  if (effectiveShowKind) {
    jsonPayload['XMP-teka:EventComposition'] = effectiveShowKind;
  }

  const workTypes =
    meta.assetType === 'artwork' && meta.artworks[0]
      ? resolveEntryTypes(meta.artworks[0]).map((wt) => toNfc(wt).trim()).filter(Boolean)
      : [];
  if (workTypes.length > 0) {
    jsonPayload['XMP-teka:WorkTypes'] = workTypes;
  }

  const mediumPartLabels =
    meta.assetType === 'artwork' && meta.artworks[0]
      ? resolveEntryMediumParts(meta.artworks[0])
          .map((p) => toNfc(mediumPartLabel(p)))
          .filter(Boolean)
      : [];
  if (mediumPartLabels.length > 0) {
    jsonPayload['XMP-teka:MediumParts'] = mediumPartLabels;
  }

  // `meta.stackOrder` is a legacy tag: shot order lives in `.teka/presentation.json`, so it is neither
  // written nor cleared here.
  if (meta.importSession && meta.importSession.trim()) {
    jsonPayload['XMP-teka:ImportSession'] = toNfc(meta.importSession.trim());
  }
  if (meta.sourceRawHash && meta.sourceRawHash.trim()) {
    jsonPayload['XMP-teka:SourceRawHash'] = meta.sourceRawHash.trim();
  }
  if (meta.sourceRawName && meta.sourceRawName.trim()) {
    jsonPayload['XMP-teka:SourceRawName'] = toNfc(meta.sourceRawName.trim());
  }

  // Clear ONLY TEKA-owned structured arrays and replaced teka:* bags/scalars
  // NEVER clear XMP-dc:Subject or IPTC:Keywords!
  const args: string[] = [
    '-XMP-iptcExt:ArtworkOrObject=',
    '-XMP-iptcExt:LocationShown=',
    '-XMP-iptcExt:Contributor=',
    '-XMP-teka:WorkTypes=',
    '-XMP-teka:MediumParts=',
  ];

  const keeps = (field: KeptEmbeddedField): boolean =>
    options.keepEmbedded?.includes(field) ?? false;
  if (meta.destinations.length > 0 || !keeps('destinations')) {
    args.push('-XMP-teka:Destinations=');
  }

  if (meta.lockedFields && meta.lockedFields.length > 0) {
    args.push('-XMP-teka:LockedFields=');
  } else if (hadOnDiskLocks) {
    // Unlocking the last key must remove the on-disk bag, even though the S1 rule emits no tag for
    // an empty list.
    args.push('-XMP-teka:LockedFields=');
  }

  if (!meta.venue) args.push('-IPTC:Sub-location=');
  if (!meta.city) args.push('-IPTC:City=');
  if (!meta.country) args.push('-IPTC:Country-PrimaryLocationName=');
  if (!meta.countryCode) args.push('-IPTC:Country-PrimaryLocationCode=');
  if (!meta.credit?.trim() && !keeps('credit')) {
    args.push('-XMP-photoshop:Credit=', '-IPTC:Credit=');
  }
  if (!meta.eventTitle?.trim()) args.push('-XMP-iptcExt:Event=');
  if (!meta.photographer?.trim() && !keeps('photographer')) {
    args.push('-XMP-dc:Creator=', '-IPTC:By-line=');
  }
  if (options.clearExifRights && (meta.photographer?.trim() || !keeps('photographer'))) {
    args.push('-EXIF:Artist=');
  }
  if (!meta.copyright?.trim() && !keeps('copyright')) {
    args.push('-XMP-dc:Rights=', '-IPTC:CopyrightNotice=');
  }
  if (options.clearExifRights && (meta.copyright?.trim() || !keeps('copyright'))) {
    args.push('-EXIF:Copyright=');
  }
  if (!meta.captionExtra?.trim()) args.push('-XMP-photoshop:Instructions=');
  if (!primaryTitle.trim()) {
    // The x-default alias removes only TEKA's own item; the bare key would delete every language.
    args.push(
      '-XMP-dc:Title-x-default=',
      '-IPTC:ObjectName=',
      '-XMP-photoshop:Headline=',
      '-IPTC:Headline=',
    );
  }
  if (!caption) args.push('-XMP-dc:Description-x-default=', '-IPTC:Caption-Abstract=');
  if (!cleanShotVariant) args.push('-XMP-teka:ShotVariant=');
  if (eventId !== undefined && !isPermanentEventId(eventId)) args.push('-XMP-teka:EventID=');
  if (!meta.eventKind) args.push('-XMP-teka:EventKind=');
  if (validEventYear === null) args.push('-XMP-teka:EventYear=');
  if (!openDate) args.push('-XMP-teka:EventOpen=');
  if (!closeDate) args.push('-XMP-teka:EventClose=');
  if (!effectiveShowKind) args.push('-XMP-teka:EventComposition=');

  // Only clear targeted provenance fields when explicitly null (preserve on routine Day-2 edits)
  if (meta.imageVariant === null || (typeof meta.imageVariant === 'string' && !cleanImageVariant)) {
    args.push('-XMP-teka:ImageVariant=');
  }
  if (meta.shotNote === null || (typeof meta.shotNote === 'string' && !cleanShotNote)) {
    args.push('-XMP-teka:ShotNote=');
  }
  if (
    meta.shotDescription === null ||
    (typeof meta.shotDescription === 'string' && !cleanShotDescription)
  ) {
    args.push('-XMP-teka:ShotDescription=');
  }
  if (meta.importSession === null) args.push('-XMP-teka:ImportSession=');
  if (meta.sourceRawHash === null) args.push('-XMP-teka:SourceRawHash=');
  if (meta.sourceRawName === null) args.push('-XMP-teka:SourceRawName=');

  // Clearing the second title removes only its own language member; every foreign language stays
  // untouched. An untitled work has no second title either (see titleEntriesFor).
  if (secondaryLanguage && (!primaryTitle.trim() || !secondaryTitle.trim())) {
    args.push(`-XMP-dc:Title-${secondaryLanguage}=`);
  }

  if (options.keywordPatch) {
    args.push(...buildValidatedKeywordDeltaArgs(options.keywordPatch, options.existingKeywords));
  }

  if (meta.provenance) {
    const prov = meta.provenance;
    const isLinked = prov.linkStatus === 'linked' && Boolean(prov.sourceSha256?.trim());
    const sourceSha = isLinked ? prov.sourceSha256!.trim().toLowerCase() : '';
    const sourceUuid = isLinked ? deriveSourceDocumentId(sourceSha) : '';
    const sourceLabel = isLinked
      ? prov.sourceFileName?.trim()
        ? `sha256:${sourceSha} (${toNfc(prov.sourceFileName.trim())})`
        : `sha256:${sourceSha}`
      : '';
    const regOrgId = isLinked ? PROVENANCE_REGISTRY_ORG_ID : '';
    const regItemId = isLinked ? sourceSha : '';

    if (isLinked) {
      jsonPayload['XMP-xmpMM:OriginalDocumentID'] = sourceUuid;
      jsonPayload['XMP-xmpMM:DerivedFromDocumentID'] = sourceUuid;
      jsonPayload['XMP-dc:Source'] = sourceLabel;
      jsonPayload['XMP-iptcExt:RegistryID'] = [
        {
          RegOrgId: regOrgId,
          RegItemId: regItemId,
          RegEntryRole: 'source',
        },
      ];
    }

    const assetPdq = prov.assetPdq?.trim() ?? '';
    const masterImageDataSha256 = prov.masterImageDataSha256?.trim().toLowerCase() ?? '';
    const schemaVersion = prov.schemaVersion?.trim() || PROVENANCE_XMP_SCHEMA_VERSION;
    const matchEvidenceJson = canonicalCompactJson(prov.matchEvidence ?? {});
    const seal = computeMetadataSeal(
      buildMetadataSealCore({
        DocumentID: documentId,
        OriginalDocumentID: sourceUuid,
        DerivedFromDocumentID: sourceUuid,
        Source: sourceLabel,
        RegistryOrganisationID: regOrgId,
        RegistryItemID: regItemId,
        LinkStatus: prov.linkStatus,
        MatchMethod: prov.matchMethod,
        AssetPDQ: assetPdq,
        MasterImageDataSHA256: masterImageDataSha256,
      }),
    );

    jsonPayload['XMP-teka:SchemaVersion'] = schemaVersion;
    jsonPayload['XMP-teka:LinkStatus'] = prov.linkStatus;
    jsonPayload['XMP-teka:MatchMethod'] = prov.matchMethod;
    jsonPayload['XMP-teka:MatchConfidence'] = prov.matchConfidence;
    jsonPayload['XMP-teka:MatchEvidence'] = matchEvidenceJson;
    if (assetPdq) {
      jsonPayload['XMP-teka:AssetPDQ'] = assetPdq;
    }
    if (masterImageDataSha256) {
      jsonPayload['XMP-teka:MasterImageDataSHA256'] = masterImageDataSha256;
    }
    jsonPayload['XMP-teka:MetadataSeal'] = seal;

    const historyAction = 'derived';
    const historyAgent = prov.historyAgent?.trim() || 'TEKA';
    const historyWhen = prov.historyWhen?.trim() || new Date().toISOString();
    const historyParams = isLinked
      ? `src_sha256=${sourceSha} status=${prov.linkStatus} method=${prov.matchMethod} confidence=${prov.matchConfidence}`
      : `status=${prov.linkStatus} method=${prov.matchMethod} confidence=${prov.matchConfidence}`;

    if (
      !hasMatchingLastHistoryEntry(
        options.existingRawTags,
        historyAction,
        historyAgent,
        historyParams,
      )
    ) {
      const structParts = [
        `Action=${escapeExifStructValue(historyAction)}`,
        `When=${escapeExifStructValue(historyWhen)}`,
        `SoftwareAgent=${escapeExifStructValue(historyAgent)}`,
        `Parameters=${escapeExifStructValue(historyParams)}`,
      ];
      args.push(`-XMP-xmpMM:History+={${structParts.join(',')}}`);
    }
  }

  assertKnownTekaWritePlan(jsonPayload, args);
  return { args, jsonPayload, documentId, instanceId };
}

/**
 * Convenience helper returning ExifTool CLI args (used by direct callers & M2 acceptance test).
 * Note: For full struct fidelity with writeMetadataToStaging, prefer buildDualLayerWritePlan().
 */
export function buildDualLayerWriteArgs(
  meta: DualLayerMetadata,
  options: DualLayerWriteOptions = {},
): string[] {
  const plan = buildDualLayerWritePlan(meta, options);
  const args: string[] = [...plan.args];

  const escapeStructVal = (v: string): string =>
    v.replace(/([,|{}[\]])/g, '|$1');

  for (const [tag, val] of Object.entries(canonicalizeTitleImportPayload(plan.jsonPayload))) {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'object' && item !== null) {
          const pairs = Object.entries(item as Record<string, unknown>).map(([k, subVal]) => {
            if (Array.isArray(subVal)) {
              return `${k}=[${subVal.map((s) => escapeStructVal(String(s))).join(',')}]`;
            }
            return `${k}=${escapeStructVal(String(subVal))}`;
          });
          args.push(`-${tag}+={${pairs.join(',')}}`);
        } else {
          args.push(`-${tag}+=${String(item)}`);
        }
      }
    } else if (val !== null && val !== undefined) {
      args.push(`-${tag}=${String(val)}`);
    }
  }
  return args;
}
