import { normalizeCreatorList } from '../../shared/creators';
import { deriveEventComposition } from '../../shared/event-participants';
import {
  extractLegacyTekaTokens,
  isLegacyTekaToken,
  MAX_KEYWORD_UTF8_BYTES,
  normalizeKeywordKey,
  utf8ByteLength,
} from '../../shared/keywords';
import {
  mergeMediumParts,
  parseMediumInput,
  renderMediumParts,
  type MediumPart,
} from '../../shared/medium-parts';
import { personListOrNull } from '../../shared/person-names';
import { normalizeLanguageTagForXmp } from '../../shared/title-languages';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import type {
  ArtworkObjectEntry,
  AssetType,
  DerivedFromRef,
  DualLayerMetadata,
  EventKind,
  EventParticipant,
  LinkStatus,
  MatchConfidence,
  MatchMethod,
  ProvenanceMetadataPayload,
  RoutingDestination,
  ShowKind,
} from '../../shared/types';
import { normalizeArtworkTypeValue, parseMultiValueString } from '../../shared/vocabularies';
import { isPermanentEventId } from '../db/entity-identity';
import { formatDimensionsDisplay } from '../naming/engine';
import { toNfc } from '../naming/unicode';
import type { RawTagRecord } from './exiftool-adapter';
import { extractSealCoreFromRawTags } from './provenance-seal';

const ISO_DATE_FLEX_RE = /^\s*(\d{4})[-:](0[1-9]|1[0-2])[-:](0[1-9]|[12]\d|3[01])\s*$/;
const VALID_DESTINATIONS = new Set<RoutingDestination>(['website', 'instagram', 'press', 'portfolio']);

/**
 * Accepts canonical `YYYY-MM-DD` as well as ExifTool's `YYYY:MM:DD` date output
 * and returns normalized `YYYY-MM-DD` (or `null` if invalid).
 */
export function normalizeIsoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(ISO_DATE_FLEX_RE);
  if (!match) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function asString(val: unknown): string | null {
  if (typeof val === 'string' && val.trim().length > 0) return toNfc(val.trim());
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  if (Array.isArray(val) && val.length > 0) return asString(val[0]);
  return null;
}

function asStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((v) => asString(v)).filter((v): v is string => v !== null);
  }
  const single = asString(val);
  return single ? [single] : [];
}

function asRawStringArray(val: unknown): string[] {
  const pushRaw = (item: unknown, out: string[]) => {
    if (typeof item === 'string') {
      if (item.trim().length > 0) out.push(item);
    } else if (typeof item === 'number' && Number.isFinite(item)) {
      out.push(String(item));
    }
  };
  const out: string[] = [];
  if (Array.isArray(val)) {
    for (const item of val) pushRaw(item, out);
  } else {
    pushRaw(val, out);
  }
  return out;
}

/**
 * Extracts raw on-disk keyword strings from `XMP-dc:Subject` and `IPTC:Keywords`
 * WITHOUT applying NFC normalization so NFD sequences stay byte-identical for `-=`.
 */
export function extractRawKeywordSets(raw: RawTagRecord): {
  xmpSubject: string[];
  iptcKeywords: string[];
} {
  return {
    xmpSubject: asRawStringArray(raw['XMP-dc:Subject']),
    iptcKeywords: asRawStringArray(raw['IPTC:Keywords']),
  };
}

function isIptc64ByteTruncationTwin(iptcRaw: string, xmpHumanKeywordsNfc: readonly string[]): boolean {
  const iptcNfc = toNfc(iptcRaw);
  const iptcBytes = utf8ByteLength(iptcNfc);
  if (iptcBytes === 0 || iptcBytes > MAX_KEYWORD_UTF8_BYTES) return false;
  const iptcLower = iptcNfc.toLowerCase();

  for (const xmpNfc of xmpHumanKeywordsNfc) {
    if (utf8ByteLength(xmpNfc) <= MAX_KEYWORD_UTF8_BYTES) continue;
    if (!xmpNfc.toLowerCase().startsWith(iptcLower)) continue;
    const nextCp = xmpNfc.codePointAt(iptcNfc.length);
    if (nextCp === undefined) continue;
    const nextCharBytes = utf8ByteLength(String.fromCodePoint(nextCp));
    if (iptcBytes + nextCharBytes > MAX_KEYWORD_UTF8_BYTES) {
      return true;
    }
  }
  return false;
}

export function parsePhysicalDescription(desc: string | null): {
  medium: string | null;
  dimensionsRaw: string | null;
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
} {
  if (!desc) {
    return { medium: null, dimensionsRaw: null, heightCm: null, widthCm: null, depthCm: null };
  }
  const dimRe =
    /(\d+(?:\.\d+)?)\s*[×x]\s*(\d+(?:\.\d+)?)(?:\s*[×x]\s*(\d+(?:\.\d+)?))?\s*cm/i;
  const m = desc.match(dimRe);
  if (!m) {
    return { medium: desc, dimensionsRaw: null, heightCm: null, widthCm: null, depthCm: null };
  }
  const heightCm = Number(m[1]);
  const widthCm = Number(m[2]);
  const depthCm = m[3] ? Number(m[3]) : null;
  const dimensionsRaw = formatDimensionsDisplay(heightCm, widthCm, depthCm);
  const medium = desc
    .replace(m[0], '')
    .replace(/,\s*$/, '')
    .replace(/^,\s*/, '')
    .trim();
  return {
    medium: medium.length > 0 ? medium : null,
    dimensionsRaw,
    heightCm,
    widthCm,
    depthCm,
  };
}

function parseDerivedFrom(raw: RawTagRecord): DerivedFromRef | null {
  const structVal = raw['XMP-xmpMM:DerivedFrom'];
  const structObj =
    structVal && typeof structVal === 'object' && !Array.isArray(structVal)
      ? (structVal as Record<string, unknown>)
      : null;

  const documentId =
    asString(structObj?.DocumentID) ?? asString(raw['XMP-xmpMM:DerivedFromDocumentID']);
  const instanceId =
    asString(structObj?.InstanceID) ?? asString(raw['XMP-xmpMM:DerivedFromInstanceID']);
  const originalDocumentId =
    asString(structObj?.OriginalDocumentID) ??
    asString(raw['XMP-xmpMM:DerivedFromOriginalDocumentID']);
  const filePath =
    asString(structObj?.FilePath) ?? asString(raw['XMP-xmpMM:DerivedFromFilePath']);

  if (!documentId && !instanceId && !originalDocumentId && !filePath) {
    return null;
  }
  return {
    documentId: documentId ?? null,
    instanceId: instanceId ?? null,
    originalDocumentId: originalDocumentId ?? null,
    filePath: filePath ?? null,
  };
}

function parsePositiveInt(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isInteger(val) && val >= 1 ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number.parseInt(trimmed, 10);
    return Number.isInteger(n) && n >= 1 ? n : null;
  }
  return null;
}

export interface MetadataReadOptions {
  /**
   * D-143: the vault's second language. Without it the reader never guesses a secondary title —
   * a foreign `XMP-dc:Title-de` is not the vault's second title just because it is not x-default.
   */
  secondLanguage?: string | null;
}

/** Reads one language member without trusting ExifTool's casing of the language suffix. */
export function readLanguageTitle(raw: RawTagRecord, language: string): string | null {
  const target = `xmp-dc:title-${language}`.toLowerCase();
  for (const [key, value] of Object.entries(raw)) {
    if (key.toLowerCase() !== target) continue;
    return asString(value);
  }
  return null;
}

/**
 * Parses ExifTool `-j -G1 -struct` output into TEKA's DualLayerMetadata model.
 * Evaluates `XMP-teka:*` first per property, falling back cleanly to legacy v0.1.1 tokens
 * and IIM fields while preserving foreign human keywords verbatim.
 */
export function parseDualLayerMetadata(
  raw: RawTagRecord,
  options: MetadataReadOptions = {},
): DualLayerMetadata {
  const { xmpSubject, iptcKeywords } = extractRawKeywordSets(raw);
  const allRawKeywords = [...xmpSubject, ...iptcKeywords];
  const legacyTokens = extractLegacyTekaTokens(allRawKeywords);

  // Extract human keywords (preferring XMP-dc:Subject over 64-byte-truncated IPTC:Keywords)
  const keywords: string[] = [];
  const seenKwKeys = new Set<string>();
  const xmpHumanNfc: string[] = [];

  for (const rawKw of xmpSubject) {
    if (isLegacyTekaToken(rawKw)) continue;
    const display = toNfc(rawKw.trim());
    if (!display) continue;
    xmpHumanNfc.push(display);
    const key = normalizeKeywordKey(display);
    if (!seenKwKeys.has(key)) {
      seenKwKeys.add(key);
      keywords.push(display);
    }
  }

  for (const rawKw of iptcKeywords) {
    if (isLegacyTekaToken(rawKw)) continue;
    const display = toNfc(rawKw.trim());
    if (!display) continue;
    const key = normalizeKeywordKey(display);
    if (seenKwKeys.has(key)) continue;
    if (isIptc64ByteTruncationTwin(rawKw, xmpHumanNfc)) continue;
    seenKwKeys.add(key);
    keywords.push(display);
  }

  // Legacy token extraction (used only as fallback when corresponding XMP-teka:* property is absent)
  let legacyAssetType: 'artwork' | 'view' | null = null;
  let legacyShotVariant: string | null = null;
  let legacyEventKind: EventKind | null = null;
  let legacyEventYear: string | null = null;
  let legacyOpeningDate: string | null = null;
  let legacyClosingDate: string | null = null;
  let legacyShowKind: ShowKind | null = null;
  const legacyArtworkTypes: string[] = [];
  const seenLegacyArtworkTypes = new Set<string>();
  const legacyDestinations = new Set<RoutingDestination>();
  let legacyAutoJpeg = false;

  for (const kw of legacyTokens) {
    const lower = toNfc(kw.trim()).toLowerCase();
    if (lower === 'type:view') legacyAssetType = 'view';
    else if (lower === 'type:artwork') legacyAssetType = 'artwork';
    else if (lower.startsWith('shot:')) {
      const val = toNfc(kw.trim()).slice(5).trim();
      if (val) legacyShotVariant = val;
    } else if (lower === 'dest:website') legacyDestinations.add('website');
    else if (lower === 'dest:instagram') legacyDestinations.add('instagram');
    else if (lower === 'dest:press') legacyDestinations.add('press');
    else if (lower === 'dest:portfolio') legacyDestinations.add('portfolio');
    else if (
      lower === 'event:gallery' ||
      lower === 'event:museum' ||
      lower === 'event:fair' ||
      lower === 'event:biennial' ||
      lower === 'event:auction' ||
      lower === 'event:other'
    ) {
      legacyEventKind = lower.slice(6) as EventKind;
    } else if (lower.startsWith('event-year:')) {
      const yr = lower.slice(11).trim();
      if (/^(19|20)\d{2}$/.test(yr)) legacyEventYear = yr;
    } else if (lower.startsWith('event-open:')) {
      const d = normalizeIsoDate(lower.slice(11));
      if (d) legacyOpeningDate = d;
    } else if (lower.startsWith('event-close:')) {
      const d = normalizeIsoDate(lower.slice(12));
      if (d) legacyClosingDate = d;
    } else if (lower.startsWith('worktype:')) {
      const wt = normalizeArtworkTypeValue(toNfc(kw.trim()).slice(9).trim());
      if (wt && !seenLegacyArtworkTypes.has(wt.toLowerCase())) {
        seenLegacyArtworkTypes.add(wt.toLowerCase());
        legacyArtworkTypes.push(wt);
      }
    } else if (lower === 'show:solo' || lower === 'show:duo' || lower === 'show:group') {
      legacyShowKind = lower.slice(5) as ShowKind;
    } else if (lower === 'teka:auto-jpeg') {
      legacyAutoJpeg = true;
    }
  }

  const hasTag = (key: string): boolean =>
    Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined;

  // Per-property XMP-teka:* precedence over legacy tokens
  const tekaAssetTypeRaw = asString(raw['XMP-teka:AssetType'])?.toLowerCase() ?? null;
  let assetType: AssetType;
  if (tekaAssetTypeRaw === 'view' || tekaAssetTypeRaw === 'other') {
    assetType = tekaAssetTypeRaw;
  } else if (tekaAssetTypeRaw === 'artwork' || tekaAssetTypeRaw === 'detail') {
    assetType = 'artwork';
  } else {
    assetType = legacyAssetType ?? 'artwork';
  }

  const tekaShotVariant = asString(raw['XMP-teka:ShotVariant']);
  const rawShotVariant =
    tekaShotVariant ?? (tekaAssetTypeRaw === 'detail' ? 'detail' : legacyShotVariant);
  const imageVariant = asString(raw['XMP-teka:ImageVariant']);
  const shotNote = asString(raw['XMP-teka:ShotNote']);
  const shotDescription = asString(raw['XMP-teka:ShotDescription']);

  const stackOrder = parsePositiveInt(raw['XMP-teka:StackOrder']);

  let destinations: RoutingDestination[];
  if (hasTag('XMP-teka:Destinations')) {
    const seenDest = new Set<RoutingDestination>();
    destinations = [];
    for (const d of asStringArray(raw['XMP-teka:Destinations'])) {
      const lower = d.toLowerCase() as RoutingDestination;
      if (VALID_DESTINATIONS.has(lower) && !seenDest.has(lower)) {
        seenDest.add(lower);
        destinations.push(lower);
      }
    }
  } else {
    destinations = Array.from(legacyDestinations);
  }

  // A value that is not a TEKA event id identifies nothing: the event keeps its title/year/venue key.
  const eventId = asString(raw['XMP-teka:EventID'])?.toLowerCase() ?? null;

  const tekaEventKind = asString(raw['XMP-teka:EventKind'])?.toLowerCase() ?? null;
  const eventKind = (tekaEventKind ? (tekaEventKind as EventKind) : legacyEventKind) ?? null;

  const tekaEventYearRaw = asString(raw['XMP-teka:EventYear']);
  const eventYear =
    tekaEventYearRaw && /^(19|20)\d{2}$/.test(tekaEventYearRaw.trim())
      ? tekaEventYearRaw.trim()
      : legacyEventYear;

  const openingDate =
    normalizeIsoDate(asString(raw['XMP-teka:EventOpen'])) ?? legacyOpeningDate;
  const closingDate =
    normalizeIsoDate(asString(raw['XMP-teka:EventClose'])) ?? legacyClosingDate;

  const tekaEventCompRaw = asString(raw['XMP-teka:EventComposition'])?.toLowerCase() ?? null;
  const tekaEventComp: ShowKind | null =
    tekaEventCompRaw === 'solo' || tekaEventCompRaw === 'duo' || tekaEventCompRaw === 'group'
      ? tekaEventCompRaw
      : null;
  const showKindFromTags = tekaEventComp ?? legacyShowKind;

  let artworkTypesList: string[];
  if (hasTag('XMP-teka:WorkTypes')) {
    artworkTypesList = [];
    const seenTypes = new Set<string>();
    for (const rawType of asStringArray(raw['XMP-teka:WorkTypes'])) {
      const wt = normalizeArtworkTypeValue(rawType);
      if (wt && !seenTypes.has(wt.toLowerCase())) {
        seenTypes.add(wt.toLowerCase());
        artworkTypesList.push(wt);
      }
    }
  } else {
    artworkTypesList = legacyArtworkTypes;
  }

  let tekaMediumParts: MediumPart[] = [];
  if (hasTag('XMP-teka:MediumParts')) {
    const collected: MediumPart[] = [];
    for (const label of asStringArray(raw['XMP-teka:MediumParts'])) {
      collected.push(...parseMediumInput(label));
    }
    tekaMediumParts = mergeMediumParts(collected);
  }

  const lockedFields: string[] = [];
  if (hasTag('XMP-teka:LockedFields')) {
    const seenLockedFields = new Set<string>();
    for (const field of asStringArray(raw['XMP-teka:LockedFields'])) {
      if (!seenLockedFields.has(field)) {
        seenLockedFields.add(field);
        lockedFields.push(field);
      }
    }
  }

  const derivedFrom = parseDerivedFrom(raw);
  const autoGeneratedJpeg =
    Boolean(derivedFrom && (derivedFrom.filePath || derivedFrom.instanceId)) || legacyAutoJpeg;

  const importSession = asString(raw['XMP-teka:ImportSession']);
  const sourceRawHash = asString(raw['XMP-teka:SourceRawHash']);
  const sourceRawName = asString(raw['XMP-teka:SourceRawName']);

  const provenance = parseProvenanceFromRaw(raw);

  // Layer 1: IPTC Extension ArtworkOrObject[]
  const rawArtworks = raw['XMP-iptcExt:ArtworkOrObject'];
  const embeddedArtworks = Array.isArray(rawArtworks)
    ? rawArtworks
    : rawArtworks && typeof rawArtworks === 'object'
      ? [rawArtworks]
      : [];
  // Other names no works, whatever else a program left in the file.
  const artworkList = assetType === 'other' ? [] : embeddedArtworks;

  const artworks: ArtworkObjectEntry[] = artworkList
    .map((item, idx): ArtworkObjectEntry | null => {
      if (!item || typeof item !== 'object') return null;
      const rec = item as Record<string, unknown>;
      const invNo = asString(rec.AOSourceInvNo) ?? '';
      // An untitled work is still a work: the inventory number is its identity, the title a label.
      const title = asString(rec.AOTitle) ?? '';
      if (!title && !invNo) return null;
      const creatorsList = normalizeCreatorList(asStringArray(rec.AOCreator));
      const phys = parsePhysicalDescription(asString(rec.AOPhysicalDescription));
      let mediaList = parseMultiValueString(phys.medium);
      const useTekaMedium = assetType === 'artwork' && idx === 0 && tekaMediumParts.length > 0;
      if (useTekaMedium && mediaList.length === 0) {
        const rendered = renderMediumParts(tekaMediumParts);
        if (rendered) mediaList = [rendered];
      }
      return {
        invNo,
        title,
        // R-02 / D-106: AOCreator is a Bag — never collapse it to its first element. `creator` stays as the
        // first-value mirror so single-value readers and CSVs keep working; `creators` is authoritative.
        creator: creatorsList[0] ?? null,
        ...(creatorsList.length > 0 ? { creators: creatorsList } : {}),
        year: asString(rec.AODateCreated) ?? asString(rec.AOCircaDateCreated),
        medium: mediaList[0] ?? null,
        ...(mediaList.length > 0 ? { media: mediaList } : {}),
        ...(useTekaMedium ? { mediumParts: tekaMediumParts } : {}),
        ...(assetType === 'artwork' && idx === 0 && artworkTypesList.length > 0
          ? { artworkType: artworkTypesList[0], artworkTypes: artworkTypesList }
          : {}),
        heightCm: phys.heightCm,
        widthCm: phys.widthCm,
        depthCm: phys.depthCm,
        dimensionsRaw: phys.dimensionsRaw,
        copyright: asString(rec.AOCopyrightNotice),
      };
    })
    .filter((a): a is ArtworkObjectEntry => a !== null);

  const secondLanguage = normalizeLanguageTagForXmp(options.secondLanguage);
  if (secondLanguage !== null && artworks.length > 0) {
    const secondaryTitle = readLanguageTitle(raw, secondLanguage);
    if (secondaryTitle) {
      artworks[0] = {
        ...artworks[0],
        titleSecondary: secondaryTitle,
        titleSecondaryLang: secondLanguage,
      };
    }
  }

  const rawLoc = raw['XMP-iptcExt:LocationShown'];
  const firstLoc = (
    Array.isArray(rawLoc) ? rawLoc[0] : rawLoc
  ) as Record<string, unknown> | undefined;

  const rawContrib = raw['XMP-iptcExt:Contributor'];
  const contribList = Array.isArray(rawContrib)
    ? rawContrib
    : rawContrib !== undefined && rawContrib !== null
      ? [rawContrib]
      : [];

  const curators: string[] = [];
  // Contributors without a role count as curators only when nobody holds the role explicitly.
  const contributorsWithoutRole: string[] = [];
  const textAuthors: string[] = [];
  let pressReleaseAuthor: string | null = null;
  const eventParticipants: EventParticipant[] = [];
  const seenParticipantKeys = new Set<string>();

  for (const item of contribList) {
    if (typeof item === 'string') {
      const s = asString(item);
      if (s) contributorsWithoutRole.push(s);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = asString(rec.Name);
    if (!name) continue;
    const roles = asStringArray(rec.Role).map((r) => r.toLowerCase());
    if (roles.includes('event-participant')) {
      const key = normalizeTitleQuery(name);
      if (key && !seenParticipantKeys.has(key)) {
        seenParticipantKeys.add(key);
        eventParticipants.push({
          name,
          isSelf: roles.includes('self'),
        });
      }
    }
    if (roles.includes('curator')) curators.push(name);
    if (roles.includes('text-author')) textAuthors.push(name);
    if (roles.includes('press-release-author')) {
      if (!pressReleaseAuthor) pressReleaseAuthor = name;
    }
    if (roles.length === 0) contributorsWithoutRole.push(name);
  }

  const curator =
    personListOrNull(curators) ??
    personListOrNull(contributorsWithoutRole) ??
    personListOrNull(asStringArray(raw['XMP-iptcExt:ContributorName']));
  const exhibitionTextAuthor = personListOrNull(textAuthors);

  const effectiveShowKind =
    eventParticipants.length > 0 ? deriveEventComposition(eventParticipants) : showKindFromTags;

  const shotVariant =
    rawShotVariant && assetType !== 'other'
      ? assetType === 'view'
        ? rawShotVariant
        : rawShotVariant.toLowerCase()
      : null;

  const preservedFileName = asString(raw['XMP-xmpMM:PreservedFileName']);

  return {
    assetType,
    shotVariant,
    ...(imageVariant ? { imageVariant } : {}),
    ...(shotNote ? { shotNote } : {}),
    ...(shotDescription ? { shotDescription } : {}),
    artworks,
    eventTitle: asString(raw['XMP-iptcExt:Event']),
    ...(isPermanentEventId(eventId) ? { eventId } : {}),
    eventYear,
    ...(openingDate ? { openingDate } : {}),
    ...(closingDate ? { closingDate } : {}),
    eventKind,
    showKind: effectiveShowKind,
    ...(eventParticipants.length > 0 ? { eventParticipants } : {}),
    venue: asString(firstLoc?.Sublocation) ?? asString(raw['IPTC:Sub-location']),
    city: asString(firstLoc?.City) ?? asString(raw['IPTC:City']),
    country:
      asString(firstLoc?.CountryName) ?? asString(raw['IPTC:Country-PrimaryLocationName']),
    countryCode:
      asString(firstLoc?.CountryCode) ?? asString(raw['IPTC:Country-PrimaryLocationCode']),
    curator,
    ...(exhibitionTextAuthor ? { exhibitionTextAuthor } : {}),
    ...(pressReleaseAuthor ? { pressReleaseAuthor } : {}),
    photographer: asString(raw['XMP-dc:Creator']) ?? asString(raw['IPTC:By-line']),
    credit: asString(raw['XMP-photoshop:Credit']) ?? asString(raw['IPTC:Credit']),
    copyright: asString(raw['XMP-dc:Rights']) ?? asString(raw['IPTC:CopyrightNotice']),
    destinations,
    ...(lockedFields.length > 0 ? { lockedFields } : {}),
    autoGeneratedJpeg,
    captionExtra: asString(raw['XMP-photoshop:Instructions']),
    documentId: asString(raw['XMP-xmpMM:DocumentID']),
    instanceId: asString(raw['XMP-xmpMM:InstanceID']),
    ...(preservedFileName ? { preservedFileName } : {}),
    ...(keywords.length > 0 ? { keywords } : {}),
    ...(legacyTokens.length > 0 ? { legacyTokens } : {}),
    ...(stackOrder !== null ? { stackOrder } : {}),
    ...(importSession ? { importSession } : {}),
    ...(sourceRawHash ? { sourceRawHash } : {}),
    ...(sourceRawName ? { sourceRawName } : {}),
    ...(derivedFrom ? { derivedFrom } : {}),
    ...(provenance ? { provenance } : {}),
  };
}

function parseProvenanceFromRaw(raw: RawTagRecord): ProvenanceMetadataPayload | null {
  const linkStatusRaw = asString(raw['XMP-teka:LinkStatus'])?.toLowerCase();
  if (
    linkStatusRaw !== 'linked' &&
    linkStatusRaw !== 'manual' &&
    linkStatusRaw !== 'ambiguous' &&
    linkStatusRaw !== 'unresolved'
  ) {
    return null;
  }

  const methodRaw = asString(raw['XMP-teka:MatchMethod'])?.toLowerCase();
  const matchMethod: MatchMethod =
    methodRaw === 'hash' ||
    methodRaw === 'pdq' ||
    methodRaw === 'geometric' ||
    methodRaw === 'capture-tuple' ||
    methodRaw === 'manual'
      ? methodRaw
      : 'pdq';

  const confRaw = asString(raw['XMP-teka:MatchConfidence'])?.toLowerCase();
  const matchConfidence: MatchConfidence =
    confRaw === 'deterministic' || confRaw === 'high' || confRaw === 'low' ? confRaw : 'low';

  let matchEvidence: Record<string, number | string | boolean> = {};
  const evidenceRaw = raw['XMP-teka:MatchEvidence'];
  if (typeof evidenceRaw === 'string' && evidenceRaw.trim()) {
    try {
      const parsed = JSON.parse(evidenceRaw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') {
            matchEvidence[k] = v;
          }
        }
      }
    } catch {
      matchEvidence = {};
    }
  }

  const sealCore = extractSealCoreFromRawTags(raw);
  const sourceStr = asString(raw['XMP-dc:Source']);
  let sourceFileName: string | null = null;
  if (sourceStr) {
    const m = /^sha256:[0-9a-f]{64}\s*\((.+)\)$/i.exec(sourceStr);
    if (m) {
      sourceFileName = m[1].trim();
    }
  }

  return {
    schemaVersion: asString(raw['XMP-teka:SchemaVersion']) ?? '1',
    linkStatus: linkStatusRaw as LinkStatus,
    matchMethod,
    matchConfidence,
    matchEvidence,
    assetPdq: asString(raw['XMP-teka:AssetPDQ']),
    masterImageDataSha256: asString(raw['XMP-teka:MasterImageDataSHA256']),
    sourceSha256: sealCore.RegistryItemID || null,
    sourceFileName,
    metadataSeal: asString(raw['XMP-teka:MetadataSeal']),
  };
}
