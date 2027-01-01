import type { RawTagRecord } from '../../metadata/exiftool-adapter';

/**
 * What a file says about how it was taken and edited, read from the tags the delivery scan already
 * has. Evidence only: nothing here joins shots, and a missing value is neutral, never a mismatch.
 * Serial numbers and original file names stay in memory; they are never logged or archived.
 */

export interface CaptureMoment {
  /** `YYYY-MM-DDTHH:MM:SS`, the camera's wall clock. */
  local: string;
  /** Digits after the decimal point, as written. */
  subSec: string | null;
  /** Minutes east of UTC. */
  offsetMinutes: number | null;
}

export interface Dimensions {
  width: number;
  height: number;
}

export interface DocumentRefs {
  documentId: string | null;
  originalDocumentId: string | null;
  instanceId: string | null;
}

export interface HistoryEntry {
  action: string | null;
  softwareAgent: string | null;
}

export interface CaptureEvidence extends DocumentRefs {
  moment: CaptureMoment | null;
  make: string | null;
  model: string | null;
  serial: string | null;
  lens: string | null;
  focalLength: string | null;
  exposureTime: string | null;
  fNumber: string | null;
  iso: string | null;
  stored: Dimensions | null;
  /** `stored` with the sides swapped when the orientation turns the picture a quarter. */
  oriented: Dimensions | null;
  /** EXIF orientation, 1–8. */
  orientation: number | null;
  imageUniqueId: string | null;
  derivedFrom: DocumentRefs | null;
  rawFileName: string | null;
  preservedFileName: string | null;
  creatorTool: string | null;
  software: string | null;
  hasSettings: boolean;
  history: HistoryEntry[];
}

const ORIENTATION_NAMES: Readonly<Record<string, number>> = {
  'horizontal (normal)': 1,
  'mirror horizontal': 2,
  'rotate 180': 3,
  'mirror vertical': 4,
  'mirror horizontal and rotate 270 cw': 5,
  'rotate 90 cw': 6,
  'mirror horizontal and rotate 90 cw': 7,
  'rotate 270 cw': 8,
};

const MOMENT_RE =
  /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|[+-]\d{2}:?\d{2})?$/;

/** The first of `keys`, else the tag in any group except the embedded thumbnail's. */
function tagOf(record: RawTagRecord, keys: readonly string[], tag: string): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) return record[key];
  }
  const suffix = `:${tag}`;
  for (const [key, value] of Object.entries(record)) {
    if (key.endsWith(suffix) && !key.startsWith('IFD1:')) return value;
  }
  return record[tag];
}

function text(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function offsetMinutesOf(value: string | null): number | null {
  if (value === null) return null;
  if (value === 'Z') return 0;
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(value);
  if (!match) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === '-' ? -minutes : minutes;
}

export function parseCaptureMoment(
  dateTime: unknown,
  subSec?: unknown,
  offset?: unknown,
): CaptureMoment | null {
  const match = MOMENT_RE.exec(text(dateTime) ?? '');
  if (!match) return null;
  const [, year, month, day, hour, minute, second, inlineSubSec, inlineOffset] = match;
  // Cameras with an unset clock write zeros.
  if (Number(year) === 0 || Number(month) === 0 || Number(day) === 0) return null;
  const digits = text(subSec) ?? inlineSubSec ?? null;
  return {
    local: `${year}-${month}-${day}T${hour}:${minute}:${second}`,
    subSec: digits !== null && /^\d+$/.test(digits) ? digits : null,
    offsetMinutes: offsetMinutesOf(text(offset) ?? inlineOffset ?? null),
  };
}

function orientationOf(value: unknown): number | null {
  const raw = text(value);
  if (raw === null) return null;
  const parsed = ORIENTATION_NAMES[raw.toLowerCase()] ?? Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 8 ? parsed : null;
}

function documentRefsOf(value: unknown): DocumentRefs | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const struct = value as Record<string, unknown>;
  const refs = {
    documentId: text(struct.DocumentID),
    originalDocumentId: text(struct.OriginalDocumentID),
    instanceId: text(struct.InstanceID),
  };
  return Object.values(refs).some((id) => id !== null) ? refs : null;
}

function historyOf(value: unknown): HistoryEntry[] {
  const entries: unknown[] = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return entries.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const struct = entry as Record<string, unknown>;
    return [{ action: text(struct.Action), softwareAgent: text(struct.SoftwareAgent) }];
  });
}

export function captureEvidenceFrom(
  record: RawTagRecord,
  stored: Dimensions | null,
): CaptureEvidence {
  const read = (tag: string, ...keys: string[]): unknown => tagOf(record, keys, tag);
  const exif = (tag: string): string | null => text(read(tag, `ExifIFD:${tag}`));

  const orientation = orientationOf(
    read('Orientation', 'IFD0:Orientation', 'XMP-tiff:Orientation'),
  );
  const quarterTurn = orientation !== null && orientation >= 5;
  // ExifTool's JSON writes `True` as a boolean.
  const hasSettings = String(read('HasSettings', 'XMP-crs:HasSettings')).toLowerCase() === 'true';

  return {
    moment: parseCaptureMoment(
      read('DateTimeOriginal', 'ExifIFD:DateTimeOriginal', 'XMP-exif:DateTimeOriginal'),
      read('SubSecTimeOriginal', 'ExifIFD:SubSecTimeOriginal'),
      read('OffsetTimeOriginal', 'ExifIFD:OffsetTimeOriginal'),
    ),
    make: text(read('Make', 'IFD0:Make')),
    model: text(read('Model', 'IFD0:Model')),
    serial:
      text(read('SerialNumber', 'ExifIFD:SerialNumber', 'XMP-aux:SerialNumber')) ??
      text(read('BodySerialNumber', 'XMP-exifEX:BodySerialNumber')),
    lens: exif('LensModel') ?? text(read('Lens', 'XMP-aux:Lens')),
    focalLength: exif('FocalLength'),
    exposureTime: exif('ExposureTime'),
    fNumber: exif('FNumber'),
    iso: exif('ISO'),
    stored,
    oriented: stored && quarterTurn ? { width: stored.height, height: stored.width } : stored,
    orientation,
    imageUniqueId: exif('ImageUniqueID'),
    documentId: text(read('DocumentID', 'XMP-xmpMM:DocumentID')),
    originalDocumentId: text(read('OriginalDocumentID', 'XMP-xmpMM:OriginalDocumentID')),
    instanceId: text(read('InstanceID', 'XMP-xmpMM:InstanceID')),
    derivedFrom: documentRefsOf(read('DerivedFrom', 'XMP-xmpMM:DerivedFrom')),
    rawFileName: text(read('RawFileName', 'XMP-crs:RawFileName')),
    preservedFileName: text(read('PreservedFileName', 'XMP-xmpMM:PreservedFileName')),
    creatorTool: text(read('CreatorTool', 'XMP-xmp:CreatorTool')),
    software: text(read('Software', 'IFD0:Software')),
    hasSettings,
    history: historyOf(read('History', 'XMP-xmpMM:History')),
  };
}

export type EvidenceRelation = 'same' | 'different' | 'unknown';

/**
 * Whether two files were exposed at the same instant. Deliberately far stricter than provenance
 * matching, which allows a day. `different` may later block a join; `same` alone never makes one,
 * because a burst shares a second.
 */
export interface SameMomentEvidence {
  moment: EvidenceRelation;
  /** How finely the moments could be compared; null when they could not. */
  precision: 'subsecond' | 'second' | null;
  camera: EvidenceRelation;
}

const HOUR_MS = 3_600_000;
const MAX_ZONE_SHIFT_MS = 26 * HOUR_MS;

function instantOf(moment: CaptureMoment, useOffset: boolean): number {
  const wall = Date.parse(`${moment.local}Z`);
  return useOffset ? wall - (moment.offsetMinutes ?? 0) * 60_000 : wall;
}

export function compareCaptureMoments(
  left: CaptureMoment | null | undefined,
  right: CaptureMoment | null | undefined,
): Pick<SameMomentEvidence, 'moment' | 'precision'> {
  const unknown = { moment: 'unknown', precision: null } as const;
  if (!left || !right) return unknown;

  const zoned = left.offsetMinutes !== null && right.offsetMinutes !== null;
  const difference = Math.abs(instantOf(left, zoned) - instantOf(right, zoned));
  if (!Number.isFinite(difference)) return unknown;

  const digits = Math.min(left.subSec?.length ?? 0, right.subSec?.length ?? 0);
  const precision = digits > 0 ? 'subsecond' : 'second';
  const fractionsDiffer = digits > 0 && left.subSec?.slice(0, digits) !== right.subSec?.slice(0, digits);

  if (fractionsDiffer) return { moment: 'different', precision };
  if (difference === 0) return { moment: 'same', precision };
  // Without both time zones, a whole-hour gap may be one instant written on two clocks.
  if (!zoned && difference % HOUR_MS === 0 && difference <= MAX_ZONE_SHIFT_MS) return unknown;
  return { moment: 'different', precision };
}

function compareCameras(left: CaptureEvidence, right: CaptureEvidence): EvidenceRelation {
  const differs = (a: string | null, b: string | null): boolean =>
    a !== null && b !== null && a.toLowerCase() !== b.toLowerCase();
  if (differs(left.make, right.make) || differs(left.model, right.model)) return 'different';
  if (left.serial === null || right.serial === null) return 'unknown';
  return differs(left.serial, right.serial) ? 'different' : 'same';
}

export function compareCaptureEvidence(
  left: CaptureEvidence | null | undefined,
  right: CaptureEvidence | null | undefined,
): SameMomentEvidence {
  return {
    ...compareCaptureMoments(left?.moment, right?.moment),
    camera: left && right ? compareCameras(left, right) : 'unknown',
  };
}
