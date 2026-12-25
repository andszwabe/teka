import { structuralTemplate } from './sequence';
import type { CardGroup, StackFile, StackFileDevice } from './types';

/**
 * E7 — outliers. Nothing is filtered at the source: every file stays a card, and a file whose
 * statistics say it does not belong to the delivery is imported anyway and carries a flag whose
 * sentence names the reason in the artist's words. A flag is an annotation: it never changes a
 * `cardId`, a verdict, a role or card membership.
 */

export interface DeliveryStats {
  rasterCount: number;
  /** Median of width×height over rasters with known dimensions; null when none are known. */
  medianRasterArea: number | null;
  /** seriesTemplate → file count. */
  templateHistogram: ReadonlyMap<string, number>;
  /** "Make Model" → count of files carrying a device. */
  deviceHistogram: ReadonlyMap<string, number>;
  /** Format label (`formatLabel(extension)` — `.jpg` and `.jpeg` share "JPEG") → raster count. */
  formatHistogram: ReadonlyMap<string, number>;
}

/** Thresholds, verbatim from spec §6.11. Deliberately conservative: a whole tier family must pass. */
const MIN_DEVICE_FILES = 5;
const DEVICE_AGREEMENT = 0.8;
const DOMINANT_SERIES_FRACTION = 0.6;
const SMALL_AREA_FRACTION = 0.5;

function pixelArea(file: StackFile): number | null {
  if (!file.width || !file.height || file.width <= 0 || file.height <= 0) return null;
  return file.width * file.height;
}

function median(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * A camera's display name. `EXIF:Model` commonly repeats the make (`Canon EOS 5D Mark IV`), so the
 * make is only prefixed when the model does not already start with it. One string is both the
 * histogram key and the words in the sentence, so two spellings of the same camera never split.
 */
function deviceLabel(device: StackFileDevice): string {
  const make = device.make?.trim() ?? '';
  const model = device.model?.trim() ?? '';
  if (make.length > 0 && model.length > 0) {
    return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
  }
  return model.length > 0 ? model : make;
}

const FORMAT_LABELS: Readonly<Record<string, string>> = {
  '.jpg': 'JPEG',
  '.jpeg': 'JPEG',
  '.png': 'PNG',
  '.tif': 'TIFF',
  '.tiff': 'TIFF',
  '.heic': 'HEIC',
  '.heif': 'HEIC',
  '.webp': 'WebP',
  '.avif': 'AVIF',
};

function formatLabel(extension: string): string {
  return FORMAT_LABELS[extension] ?? extension.replace(/^\./, '').toUpperCase();
}

function increment(histogram: Map<string, number>, key: string, amount = 1): void {
  histogram.set(key, (histogram.get(key) ?? 0) + amount);
}

function total(histogram: ReadonlyMap<string, number>): number {
  let sum = 0;
  for (const count of histogram.values()) sum += count;
  return sum;
}

/** Highest count wins; ties keep the first-inserted key, which keeps the pass deterministic. */
function dominantEntry(
  histogram: ReadonlyMap<string, number>,
): readonly [key: string, count: number] | null {
  let best: readonly [string, number] | null = null;
  for (const [key, count] of histogram) {
    if (best === null || count > best[1]) best = [key, count];
  }
  return best;
}

function templateTokens(template: string): Set<string> {
  return new Set(template.split('_').filter((token) => token.length > 0));
}

function sharesToken(left: string, right: string): boolean {
  const rightTokens = templateTokens(right);
  for (const token of templateTokens(left)) {
    if (rightTokens.has(token)) return true;
  }
  return false;
}

function sizeMarker(file: StackFile): string {
  if (file.reducedCopy) return 'a thumbnail-size copy';
  if (file.qualityHint === 'low') return 'a web-size copy';
  return 'a reduced-size copy';
}

/**
 * Delivery-level statistics, computed once per `deriveCards` call. `cards` is optional only for a
 * caller that holds names but no card structure: a `StackFile` does not carry its `seriesTemplate`
 * (the card owns it), so without cards the histogram falls back to each file's structural template.
 * The flag pass always supplies cards, and then the histogram is exactly "seriesTemplate → count".
 */
export function computeDeliveryStats(
  files: ReadonlyArray<StackFile>,
  cards?: ReadonlyArray<CardGroup>,
): DeliveryStats {
  const areas: number[] = [];
  const formatHistogram = new Map<string, number>();
  const deviceHistogram = new Map<string, number>();
  const templateHistogram = new Map<string, number>();
  let rasterCount = 0;

  for (const file of files) {
    if (file.family === 'raster') {
      rasterCount += 1;
      increment(formatHistogram, formatLabel(file.extension));
      const area = pixelArea(file);
      if (area !== null) areas.push(area);
    }
    if (file.device) increment(deviceHistogram, deviceLabel(file.device));
  }

  if (cards) {
    for (const card of cards) increment(templateHistogram, card.seriesTemplate, card.files.length);
  } else {
    for (const file of files) {
      increment(templateHistogram, structuralTemplate(file.analysisTokens));
    }
  }

  return {
    rasterCount,
    medianRasterArea: median(areas),
    templateHistogram,
    deviceHistogram,
    formatHistogram,
  };
}

/**
 * Pushes every flag the four rules justify onto `file.flags`. Existing flags are kept: a flag pass
 * annotates, it never clears another pass's annotation. Cards and files are read-only here.
 */
export function flagOutliers(
  cards: ReadonlyArray<CardGroup>,
  files: ReadonlyArray<StackFile>,
  stats: DeliveryStats,
): void {
  const cardOf = new Map<StackFile, CardGroup>();
  for (const card of cards) {
    for (const file of card.files) cardOf.set(file, card);
  }

  const dominantDevice = dominantEntry(stats.deviceHistogram);
  const deviceCount = total(stats.deviceHistogram);
  const dominantFormat = dominantEntry(stats.formatHistogram);
  const dominantTemplate = dominantEntry(stats.templateHistogram);
  const templateCount = total(stats.templateHistogram);

  for (const file of files) {
    const card = cardOf.get(file) ?? null;

    // OUTLIER_DEVICE — ≥ 5 devices, ≥ 80 % agree, and this one disagrees.
    if (file.device && dominantDevice && deviceCount >= MIN_DEVICE_FILES) {
      const [device, count] = dominantDevice;
      const ownDevice = deviceLabel(file.device);
      if (count / deviceCount >= DEVICE_AGREEMENT && ownDevice !== device) {
        file.flags.push({
          code: 'OUTLIER_DEVICE',
          reason: `${count} of ${deviceCount} files come from a ${device}; this one is a ${ownDevice}.`,
        });
      }
    }

    // OUTLIER_FORMAT — this format label is under 10 % of the delivery's rasters. The histogram and
    // the comparison are both at label level, so `.jpg` among `.jpeg` files is the same format and
    // the sentence can never say a file is what it already is.
    if (file.family === 'raster' && dominantFormat && stats.rasterCount > 0) {
      const [majorityFormat, majorityCount] = dominantFormat;
      const ownFormat = formatLabel(file.extension);
      const ownCount = stats.formatHistogram.get(ownFormat) ?? 0;
      // < 10 %, compared as integers so the 10 % boundary itself is never floated across.
      const isMinority = ownCount > 0 && ownCount * 10 < stats.rasterCount;
      if (isMinority && majorityCount > ownCount && ownFormat !== majorityFormat) {
        const majorityText =
          majorityCount === 1
            ? `1 of ${stats.rasterCount} files is a ${majorityFormat}`
            : `${majorityCount} of ${stats.rasterCount} files are ${majorityFormat}s`;
        const from = file.device ? ` from ${deviceLabel(file.device)}` : '';
        file.flags.push({
          code: 'OUTLIER_FORMAT',
          reason: `${majorityText}; this one is a ${ownFormat}${from}.`,
        });
      }
    }

    // OUTLIER_SERIES — a dominant template, and this file is a lone card outside it.
    if (dominantTemplate && card && card.files.length === 1 && templateCount > 0) {
      const [template, count] = dominantTemplate;
      const isDominant = count / templateCount >= DOMINANT_SERIES_FRACTION;
      const followsNothing = template.length > 0 && card.seriesTemplate.length > 0;
      if (isDominant && followsNothing && !sharesToken(template, card.seriesTemplate)) {
        file.flags.push({
          code: 'OUTLIER_SERIES',
          reason: `${count} of ${templateCount} files follow "${template}"; this name follows "${card.seriesTemplate}".`,
        });
      }
    }

    // OUTLIER_SIZE — the largest on its card, marked small, and half the median or less.
    const area = pixelArea(file);
    if (card && area !== null && stats.medianRasterArea !== null) {
      const hasLargerSibling = card.files.some((sibling) => {
        if (sibling === file) return false;
        const siblingArea = pixelArea(sibling);
        return siblingArea !== null && siblingArea > area;
      });
      const markedSmall =
        file.reducedCopy || file.qualityHint === 'low' || file.qualityHint === 'sized';
      if (
        !hasLargerSibling &&
        markedSmall &&
        area <= stats.medianRasterArea * SMALL_AREA_FRACTION
      ) {
        const others = stats.rasterCount - 1;
        const otherText = others === 1 ? 'the other image' : `the other ${others} images`;
        file.flags.push({
          code: 'OUTLIER_SIZE',
          reason: `${file.width}×${file.height} — about half the pixels of ${otherText}, and ${sizeMarker(file)}.`,
        });
      }
    }
  }
}
