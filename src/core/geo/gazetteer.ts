import fs from 'node:fs';
import path from 'node:path';
import type {
  CityMatch,
  CountryCandidate,
  CountryDerivationResult,
} from '../../shared/types';

type RawCityRow = [
  name: string,
  asciiName: string,
  lat: number,
  lon: number,
  countryCode: string,
  admin1Code: string,
  population: number,
  aliases?: string[],
];

interface IndexedCity {
  name: string;
  asciiName: string;
  lat: number;
  lon: number;
  countryCode: string;
  countryName: string;
  population: number;
  aliases: string[];
  normName: string;
  normAscii: string;
  normAliases: string[];
}

interface GazetteerIndex {
  cities: IndexedCity[];
  countries: Record<string, string>;
  exactMap: Map<string, IndexedCity[]>;
}

const FOLD_CHAR_MAP: Record<string, string> = {
  ł: 'l',
  Ł: 'l',
  ø: 'o',
  Ø: 'o',
  đ: 'd',
  Đ: 'd',
  ß: 'ss',
  ı: 'i',
  İ: 'i',
  æ: 'ae',
  Æ: 'ae',
  œ: 'oe',
  Œ: 'oe',
};

export function normalizeGeoText(input: string): string {
  const nfc = input.normalize('NFC');
  let folded = '';
  for (const ch of nfc) {
    folded += FOLD_CHAR_MAP[ch] ?? ch;
  }
  return folded
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

let cachedIndex: GazetteerIndex | null = null;

function resolveGeoDataPath(fileName: string): string {
  const procResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const resourcesBase =
    process.env.TEKA_RESOURCES_PATH ??
    (typeof procResources === 'string' ? procResources : undefined);

  const candidates: string[] = [];
  if (resourcesBase) {
    candidates.push(path.join(resourcesBase, 'geo', fileName));
  }
  candidates.push(
    path.resolve(__dirname, 'data', fileName),
    path.resolve(process.cwd(), 'src', 'core', 'geo', 'data', fileName),
    path.resolve(__dirname, '..', '..', 'src', 'core', 'geo', 'data', fileName),
    path.resolve(__dirname, '..', '..', '..', 'src', 'core', 'geo', 'data', fileName),
  );
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate gazetteer data file: ${fileName}`);
}

function loadGazetteer(): GazetteerIndex {
  if (cachedIndex) return cachedIndex;

  const countriesPath = resolveGeoDataPath('countries.min.json');
  const citiesPath = resolveGeoDataPath('cities.min.json');
  const countries = JSON.parse(fs.readFileSync(countriesPath, 'utf8')) as Record<string, string>;
  const rawRows = JSON.parse(fs.readFileSync(citiesPath, 'utf8')) as RawCityRow[];

  const exactMap = new Map<string, IndexedCity[]>();
  const cities: IndexedCity[] = [];

  for (const row of rawRows) {
    const name = row[0];
    const asciiName = row[1];
    const lat = row[2];
    const lon = row[3];
    const countryCode = row[4];
    const population = row[6] ?? 0;
    const aliases = Array.isArray(row[7]) ? row[7] : [];
    const countryName = countries[countryCode] ?? countryCode;

    const normName = normalizeGeoText(name);
    const normAscii = normalizeGeoText(asciiName);
    const normAliases = aliases.map(normalizeGeoText).filter(Boolean);

    const entry: IndexedCity = {
      name,
      asciiName,
      lat,
      lon,
      countryCode,
      countryName,
      population,
      aliases,
      normName,
      normAscii,
      normAliases,
    };
    cities.push(entry);

    const keys = new Set<string>();
    if (normName) keys.add(normName);
    if (normAscii) keys.add(normAscii);
    for (const a of normAliases) keys.add(a);

    for (const k of keys) {
      const list = exactMap.get(k);
      if (list) list.push(entry);
      else exactMap.set(k, [entry]);
    }
  }

  for (const list of exactMap.values()) {
    list.sort((a, b) => b.population - a.population);
  }

  cachedIndex = { cities, countries, exactMap };
  return cachedIndex;
}

function toCityMatch(entry: IndexedCity): CityMatch {
  return {
    city: entry.name,
    countryCode: entry.countryCode,
    countryName: entry.countryName,
    lat: entry.lat,
    lon: entry.lon,
    population: entry.population,
  };
}

function scoreCityMatch(entry: IndexedCity, qNorm: string): number | null {
  const forms = [entry.normName, entry.normAscii, ...entry.normAliases];
  let bestTier: number | null = null;

  for (const form of forms) {
    if (!form) continue;
    let tier: number | null = null;
    if (form === qNorm) {
      tier = 0;
    } else if (form.startsWith(qNorm)) {
      tier = 1;
    } else if (form.split(/[\s\-_/]+/).some((w) => w.startsWith(qNorm))) {
      tier = 2;
    } else if (form.includes(qNorm)) {
      tier = 3;
    }
    if (tier !== null && (bestTier === null || tier < bestTier)) {
      bestTier = tier;
      if (tier === 0) break;
    }
  }

  return bestTier;
}

/**
 * Searches the offline gazetteer by city name, ASCII name, and aliases (accent- and
 * case-insensitive). Ranked by prefix match tier first, then population descending.
 */
export function searchCities(query: string, limit = 10): CityMatch[] {
  const qNorm = normalizeGeoText(query);
  if (!qNorm || limit <= 0) return [];

  const { cities } = loadGazetteer();
  const scored: Array<{ entry: IndexedCity; tier: number }> = [];

  for (const entry of cities) {
    const tier = scoreCityMatch(entry, qNorm);
    if (tier !== null) {
      scored.push({ entry, tier });
    }
  }

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (b.entry.population !== a.entry.population) return b.entry.population - a.entry.population;
    return a.entry.name.localeCompare(b.entry.name);
  });

  return scored.slice(0, limit).map((s) => toCityMatch(s.entry));
}

/**
 * Resolves the country for a city name (accent- and case-insensitive over name, asciiName, aliases).
 * When multiple countries share the city name, prefers `preferredCountry` (ISO code or country name)
 * if it is among the candidates, else chooses the highest-population match and marks `ambiguous: true`.
 * Unknown cities return `{ countryCode: null, countryName: null, ambiguous: false, candidates: [] }`.
 */
export function countryForCity(
  name: string,
  preferredCountry?: string | null,
): CountryDerivationResult {
  const qNorm = normalizeGeoText(name);
  if (!qNorm) {
    return { countryCode: null, countryName: null, ambiguous: false, candidates: [] };
  }

  const { exactMap } = loadGazetteer();
  const matches = exactMap.get(qNorm);
  if (!matches || matches.length === 0) {
    return { countryCode: null, countryName: null, ambiguous: false, candidates: [] };
  }

  // Group by distinct countryCode keeping highest population city per country
  const byCountry = new Map<string, CountryCandidate>();
  for (const m of matches) {
    const existing = byCountry.get(m.countryCode);
    if (!existing || m.population > existing.population) {
      byCountry.set(m.countryCode, {
        countryCode: m.countryCode,
        countryName: m.countryName,
        population: m.population,
      });
    }
  }

  const candidates = Array.from(byCountry.values()).sort(
    (a, b) => b.population - a.population,
  );
  const ambiguous = candidates.length > 1;

  let chosen = candidates[0];
  if (ambiguous && preferredCountry && preferredCountry.trim()) {
    const prefNorm = normalizeGeoText(preferredCountry);
    const prefUpper = preferredCountry.trim().toUpperCase();
    const matchedPref = candidates.find(
      (c) => c.countryCode === prefUpper || normalizeGeoText(c.countryName) === prefNorm,
    );
    if (matchedPref) {
      chosen = matchedPref;
    }
  }

  return {
    countryCode: chosen.countryCode,
    countryName: chosen.countryName,
    ambiguous,
    candidates,
  };
}

const EARTH_RADIUS_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Finds the nearest city within `maxKm` (default 60 km) of `(lat, lon)`.
 * Returns `null` when coordinates are invalid or no city lies within `maxKm`.
 */
export function nearestCity(
  lat: number,
  lon: number,
  maxKm = 60,
): (CityMatch & { distanceKm: number }) | null {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180 ||
    maxKm <= 0
  ) {
    return null;
  }

  const { cities } = loadGazetteer();
  const latDeltaDeg = maxKm / 111.0 + 0.1;

  let bestEntry: IndexedCity | null = null;
  let bestDist = Infinity;

  for (const entry of cities) {
    if (Math.abs(entry.lat - lat) > latDeltaDeg) continue;
    const dist = haversineKm(lat, lon, entry.lat, entry.lon);
    if (dist > maxKm) continue;
    if (
      dist < bestDist - 0.05 ||
      (Math.abs(dist - bestDist) <= 0.05 &&
        bestEntry !== null &&
        entry.population > bestEntry.population)
    ) {
      bestDist = dist;
      bestEntry = entry;
    }
  }

  if (!bestEntry) return null;
  return {
    ...toCityMatch(bestEntry),
    distanceKm: Math.round(bestDist * 100) / 100,
  };
}
