import crypto from 'node:crypto';
import type { RawTagRecord } from './exiftool-adapter';

export const METADATA_SEAL_KEYS = [
  'AssetPDQ',
  'DerivedFromDocumentID',
  'DocumentID',
  'LinkStatus',
  'MasterImageDataSHA256',
  'MatchMethod',
  'OriginalDocumentID',
  'RegistryItemID',
  'RegistryOrganisationID',
  'Source',
] as const;

export type MetadataSealKey = (typeof METADATA_SEAL_KEYS)[number];
export type MetadataSealCore = Record<MetadataSealKey, string>;

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValue(item));
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort()) {
      const val = rec[key];
      if (val !== undefined) {
        sorted[key] = sortJsonValue(val);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Serializes an object as compact JSON (`:` and `,` separators, sorted keys).
 */
export function canonicalCompactJson(obj: Record<string, unknown>): string {
  return JSON.stringify(sortJsonValue(obj));
}

export function buildMetadataSealCore(
  partial: Partial<Record<MetadataSealKey, string | null | undefined>>,
): MetadataSealCore {
  return {
    AssetPDQ: partial.AssetPDQ?.trim() ?? '',
    DerivedFromDocumentID: partial.DerivedFromDocumentID?.trim() ?? '',
    DocumentID: partial.DocumentID?.trim() ?? '',
    LinkStatus: partial.LinkStatus?.trim() ?? '',
    MasterImageDataSHA256: partial.MasterImageDataSHA256?.trim() ?? '',
    MatchMethod: partial.MatchMethod?.trim() ?? '',
    OriginalDocumentID: partial.OriginalDocumentID?.trim() ?? '',
    RegistryItemID: partial.RegistryItemID?.trim() ?? '',
    RegistryOrganisationID: partial.RegistryOrganisationID?.trim() ?? '',
    Source: partial.Source?.trim() ?? '',
  };
}

/**
 * Computes SHA-256 over the canonical compact JSON of the 10 provenance core fields.
 */
export function computeMetadataSeal(core: MetadataSealCore): string {
  const ordered: Record<string, string> = {};
  for (const key of METADATA_SEAL_KEYS) {
    ordered[key] = core[key] ?? '';
  }
  const canonical = canonicalCompactJson(ordered);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').toLowerCase();
}

function readTagStr(raw: RawTagRecord, ...keys: string[]): string {
  for (const key of keys) {
    const val = raw[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function extractRegistryPairFromRaw(raw: RawTagRecord): {
  orgId: string;
  itemId: string;
} {
  let orgId = readTagStr(raw, 'XMP-iptcExt:RegistryOrganisationID', 'RegistryOrganisationID');
  let itemId = readTagStr(raw, 'XMP-iptcExt:RegistryItemID', 'RegistryItemID');
  if (orgId || itemId) {
    return { orgId, itemId };
  }

  const regVal = raw['XMP-iptcExt:RegistryID'] ?? raw['RegistryID'];
  const list = Array.isArray(regVal)
    ? regVal
    : regVal && typeof regVal === 'object'
      ? [regVal]
      : [];

  const objects = list.filter(
    (entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'),
  );
  if (objects.length === 0) {
    return { orgId: '', itemId: '' };
  }

  const preferred =
    objects.find((entry) => String(entry.RegEntryRole ?? '').toLowerCase() === 'source') ??
    objects[0];

  orgId = typeof preferred.RegOrgId === 'string' ? preferred.RegOrgId.trim() : '';
  itemId = typeof preferred.RegItemId === 'string' ? preferred.RegItemId.trim() : '';
  return { orgId, itemId };
}

/**
 * Extracts the 10 seal core fields from ExifTool `-j -G1 -struct` (or flat) tags.
 */
export function extractSealCoreFromRawTags(raw: RawTagRecord): MetadataSealCore {
  const derivedFromVal = raw['XMP-xmpMM:DerivedFrom'];
  const derivedStruct =
    derivedFromVal && typeof derivedFromVal === 'object' && !Array.isArray(derivedFromVal)
      ? (derivedFromVal as Record<string, unknown>)
      : null;
  const derivedDocFromStruct =
    typeof derivedStruct?.DocumentID === 'string' ? derivedStruct.DocumentID.trim() : '';

  const registry = extractRegistryPairFromRaw(raw);

  return buildMetadataSealCore({
    DocumentID: readTagStr(raw, 'XMP-xmpMM:DocumentID', 'DocumentID'),
    OriginalDocumentID: readTagStr(raw, 'XMP-xmpMM:OriginalDocumentID', 'OriginalDocumentID'),
    DerivedFromDocumentID:
      readTagStr(raw, 'XMP-xmpMM:DerivedFromDocumentID', 'DerivedFromDocumentID') ||
      derivedDocFromStruct,
    Source: readTagStr(raw, 'XMP-dc:Source', 'Source'),
    RegistryOrganisationID: registry.orgId,
    RegistryItemID: registry.itemId,
    LinkStatus: readTagStr(raw, 'XMP-teka:LinkStatus', 'LinkStatus'),
    MatchMethod: readTagStr(raw, 'XMP-teka:MatchMethod', 'MatchMethod'),
    AssetPDQ: readTagStr(raw, 'XMP-teka:AssetPDQ', 'AssetPDQ'),
    MasterImageDataSHA256: readTagStr(
      raw,
      'XMP-teka:MasterImageDataSHA256',
      'MasterImageDataSHA256',
    ),
  });
}

export function verifyMetadataSeal(raw: RawTagRecord): {
  valid: boolean;
  expected: string;
  actual: string | null;
  core: MetadataSealCore;
} {
  const core = extractSealCoreFromRawTags(raw);
  const expected = computeMetadataSeal(core);
  const actualRaw = readTagStr(raw, 'XMP-teka:MetadataSeal', 'MetadataSeal');
  const actual = actualRaw ? actualRaw.toLowerCase() : null;
  return {
    valid: Boolean(actual && actual === expected),
    expected,
    actual,
    core,
  };
}
