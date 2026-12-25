import fs from 'node:fs';
import path from 'node:path';
import type { IngestCard, IngestCardFile } from '../../shared/types';
import { nearestCity } from '../geo/gazetteer';
import type { RawTagRecord } from '../metadata/exiftool-adapter';

function getPixelArea(file: Pick<IngestCardFile, 'pixelWidth' | 'pixelHeight'>): number {
  if (!file.pixelWidth || !file.pixelHeight || file.pixelWidth <= 0 || file.pixelHeight <= 0) {
    return 0;
  }
  return file.pixelWidth * file.pixelHeight;
}

/**
 * Selects the largest non-dataless raster file in a stack (`imageRole === 'master'` first,
 * falling back to pixel area and byte size).
 */
export function pickLargestRasterFile(card: IngestCard): IngestCardFile | null {
  const rasters = card.files.filter((f) => !f.isDataless && f.mediaFamily === 'raster');
  if (rasters.length === 0) return null;

  const sorted = [...rasters].sort((a, b) => {
    const aMaster = a.imageRole === 'master' ? 0 : 1;
    const bMaster = b.imageRole === 'master' ? 0 : 1;
    if (aMaster !== bMaster) return aMaster - bMaster;
    const areaDiff = getPixelArea(b) - getPixelArea(a);
    if (areaDiff !== 0) return areaDiff;
    return b.stSize - a.stSize;
  });
  return sorted[0] ?? null;
}

function getTagByBaseName(raw: RawTagRecord, baseName: string): unknown {
  if (Object.prototype.hasOwnProperty.call(raw, baseName)) {
    return raw[baseName];
  }
  const suffix = `:${baseName}`;
  for (const [key, val] of Object.entries(raw)) {
    if (key.endsWith(suffix) && val !== undefined && val !== null) {
      return val;
    }
  }
  return undefined;
}

function parseFourDigitYearValue(rawVal: unknown): string | null {
  if (rawVal == null) return null;
  const text = String(rawVal).trim();
  if (!text) return null;
  const match = text.match(/^(\d{4})(?:[:\-/\s]|$)/);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isInteger(num) || num < 1900 || num > 2100) return null;
  return match[1];
}

/**
 * Extracts capture year from ExifTool tags in strict precedence:
 *   DateTimeOriginal -> CreateDate -> MediaCreateDate.
 */
export function extractYearFromRawTags(raw: RawTagRecord | undefined): string | null {
  if (!raw) return null;
  for (const tag of ['DateTimeOriginal', 'CreateDate', 'MediaCreateDate'] as const) {
    // Prefer EXIF group explicitly when present, then any matching group
    const exifSpecific = raw[`EXIF:${tag}`];
    const parsedSpecific = parseFourDigitYearValue(exifSpecific);
    if (parsedSpecific) return parsedSpecific;

    const parsedAny = parseFourDigitYearValue(getTagByBaseName(raw, tag));
    if (parsedAny) return parsedAny;
  }
  return null;
}

function extractYearFromMtime(file: IngestCardFile): string | null {
  let mtimeMs = file.stMtimeMs;
  if (mtimeMs === undefined) {
    try {
      mtimeMs = fs.statSync(file.rawFsPath).mtimeMs;
    } catch {
      return null;
    }
  }
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) return null;
  const yr = new Date(mtimeMs).getFullYear();
  if (!Number.isInteger(yr) || yr < 1900 || yr > 2100) return null;
  return String(yr);
}

/**
 * The capture date itself, not just the year: `YYYY-MM-DD`, from `DateTimeOriginal` -> `CreateDate` -> `MediaCreateDate`.
 * ExifTool writes `2026:05:04 10:11:12`, so the date separator is normalised here and nowhere else.
 */
export function extractCaptureDateIso(raw: RawTagRecord | undefined): string | null {
  if (!raw) return null;
  for (const tag of ['DateTimeOriginal', 'CreateDate', 'MediaCreateDate'] as const) {
    for (const value of [raw[`EXIF:${tag}`], getTagByBaseName(raw, tag)]) {
      const text = typeof value === 'string' ? value.trim() : '';
      const match = text.match(/^(\d{4})[:\-/](\d{2})[:\-/](\d{2})/);
      if (match) return `${match[1]}-${match[2]}-${match[3]}`;
    }
  }
  return null;
}

/**
 * Reads capture year from the largest raster of each stack (`DateTimeOriginal` ->
 * `CreateDate` -> `MediaCreateDate` -> file `mtime`), returning the most common year across stacks.
 */
export function detectSourceYear(
  cards: readonly IngestCard[],
  tagsByResolvedPath: ReadonlyMap<string, RawTagRecord>,
): { year: string | null; source: 'exif' | 'mtime' | null } {
  const counts = new Map<string, { total: number; exif: number }>();

  for (const card of cards) {
    const largest = pickLargestRasterFile(card);
    if (!largest) continue;

    const rawTags = tagsByResolvedPath.get(path.resolve(largest.rawFsPath));
    const exifYear = extractYearFromRawTags(rawTags);
    if (exifYear) {
      const prev = counts.get(exifYear) ?? { total: 0, exif: 0 };
      counts.set(exifYear, { total: prev.total + 1, exif: prev.exif + 1 });
      continue;
    }

    const mtimeYear = extractYearFromMtime(largest);
    if (mtimeYear) {
      const prev = counts.get(mtimeYear) ?? { total: 0, exif: 0 };
      counts.set(mtimeYear, { total: prev.total + 1, exif: prev.exif });
    }
  }

  if (counts.size === 0) {
    return { year: null, source: null };
  }

  const ranked = Array.from(counts.entries()).sort((a, b) => {
    if (b[1].total !== a[1].total) return b[1].total - a[1].total;
    if (b[1].exif !== a[1].exif) return b[1].exif - a[1].exif;
    return Number(b[0]) - Number(a[0]);
  });

  const [winningYear, stats] = ranked[0];
  return {
    year: winningYear,
    source: stats.exif > 0 ? 'exif' : 'mtime',
  };
}

function parseExifCoordinate(rawVal: unknown, refVal: unknown): number | null {
  if (rawVal === undefined || rawVal === null) return null;

  let coord: number;
  if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
    coord = rawVal;
  } else {
    const str = String(rawVal).trim();
    if (!str) return null;
    const numeric = Number(str);
    if (Number.isFinite(numeric)) {
      coord = numeric;
    } else {
      // ExifTool DMS format: `52 deg 13' 48.00" N` or `52 13 48 N`
      const dms = str.match(
        /^(-?\d+(?:\.\d+)?)\s*(?:deg|°)?\s*(?:(\d+(?:\.\d+)?)\s*['′]?)?\s*(?:(\d+(?:\.\d+)?)\s*["″]?)?\s*([NSEW])?$/i,
      );
      if (!dms) return null;
      const deg = Number(dms[1]);
      const min = dms[2] ? Number(dms[2]) : 0;
      const sec = dms[3] ? Number(dms[3]) : 0;
      if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
      const sign = deg < 0 ? -1 : 1;
      coord = sign * (Math.abs(deg) + min / 60 + sec / 3600);
      const dir = dms[4]?.toUpperCase();
      if (dir === 'S' || dir === 'W') {
        coord = -Math.abs(coord);
      } else if (dir === 'N' || dir === 'E') {
        coord = Math.abs(coord);
      }
    }
  }

  if (coord === null || !Number.isFinite(coord)) return null;

  if (refVal !== undefined && refVal !== null) {
    const ref = String(refVal).trim().toUpperCase();
    if (ref === 'S' || ref === 'SOUTH' || ref === 'W' || ref === 'WEST') {
      coord = -Math.abs(coord);
    } else if (ref === 'N' || ref === 'NORTH' || ref === 'E' || ref === 'EAST') {
      coord = Math.abs(coord);
    }
  }

  return coord;
}

/**
 * Extracts GPS decimal coordinates from ExifTool tags (`Composite:GPSLatitude` /
 * `EXIF:GPSLatitude` / `XMP-exif:GPSLatitude` + matching longitude and refs).
 */
export function parseExifGpsCoords(
  raw: RawTagRecord | undefined,
): { lat: number; lon: number } | null {
  if (!raw) return null;

  const latRaw =
    raw['Composite:GPSLatitude'] ??
    raw['EXIF:GPSLatitude'] ??
    raw['XMP-exif:GPSLatitude'] ??
    getTagByBaseName(raw, 'GPSLatitude');
  const lonRaw =
    raw['Composite:GPSLongitude'] ??
    raw['EXIF:GPSLongitude'] ??
    raw['XMP-exif:GPSLongitude'] ??
    getTagByBaseName(raw, 'GPSLongitude');

  if (latRaw === undefined || lonRaw === undefined) return null;

  const latRef =
    raw['EXIF:GPSLatitudeRef'] ??
    raw['XMP-exif:GPSLatitudeRef'] ??
    getTagByBaseName(raw, 'GPSLatitudeRef');
  const lonRef =
    raw['EXIF:GPSLongitudeRef'] ??
    raw['XMP-exif:GPSLongitudeRef'] ??
    getTagByBaseName(raw, 'GPSLongitudeRef');

  const lat = parseExifCoordinate(latRaw, latRef);
  const lon = parseExifCoordinate(lonRaw, lonRef);
  if (
    lat === null ||
    lon === null ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }
  return { lat, lon };
}

/**
 * Resolves city and country from GPS coordinates on the largest raster per stack.
 * Leaves city and country null if no GPS is present or nearest city is > 60 km away.
 */
export function detectSourceCityFromGps(
  cards: readonly IngestCard[],
  tagsByResolvedPath: ReadonlyMap<string, RawTagRecord>,
  maxKm = 60,
): {
  city: string | null;
  countryCode: string | null;
  countryName: string | null;
  ambiguous: boolean;
  gps: { lat: number; lon: number } | null;
} {
  let firstGps: { lat: number; lon: number } | null = null;
  const counts = new Map<
    string,
    {
      count: number;
      distanceKm: number;
      population: number;
      city: string;
      countryCode: string;
      countryName: string;
      gps: { lat: number; lon: number };
    }
  >();

  for (const card of cards) {
    const largest = pickLargestRasterFile(card);
    if (!largest) continue;
    const rawTags = tagsByResolvedPath.get(path.resolve(largest.rawFsPath));
    const gps = parseExifGpsCoords(rawTags);
    if (!gps) continue;
    if (!firstGps) firstGps = gps;

    const hit = nearestCity(gps.lat, gps.lon, maxKm);
    if (!hit) continue;

    const key = `${hit.city}::${hit.countryCode}`;
    const prev = counts.get(key);
    if (prev) {
      prev.count += 1;
      if (hit.distanceKm < prev.distanceKm) {
        prev.distanceKm = hit.distanceKm;
        prev.gps = gps;
      }
    } else {
      counts.set(key, {
        count: 1,
        distanceKm: hit.distanceKm,
        population: hit.population,
        city: hit.city,
        countryCode: hit.countryCode,
        countryName: hit.countryName,
        gps,
      });
    }
  }

  if (counts.size === 0) {
    return {
      city: null,
      countryCode: null,
      countryName: null,
      ambiguous: false,
      gps: firstGps,
    };
  }

  const ranked = Array.from(counts.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    return b.population - a.population;
  });

  const best = ranked[0];
  return {
    city: best.city,
    countryCode: best.countryCode,
    countryName: best.countryName,
    ambiguous: false,
    gps: best.gps,
  };
}
