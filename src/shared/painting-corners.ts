import type {
  ArtworkObjectEntry,
  ArtworkSummary,
  FileRecord,
  ImageStack,
} from './types';
import { resolveEntryTypes } from './vocabularies';

/** Real canvas-edge corner radius applied to eligible painting crop-shot previews (10 mm = 1 cm). */
export const PAINTING_CROP_CORNER_RADIUS_MM = 10;

/** Maximum allowed relative aspect-ratio difference between photo pixels and physical canvas size. */
export const PAINTING_CROP_ASPECT_TOLERANCE = 0.05;

const FLOAT_EPSILON = 1e-9;

export interface PaintingCropCornerInput {
  shotVariant: string | null | undefined;
  artworkTypes: readonly string[] | null | undefined;
  widthCm: number | null | undefined;
  heightCm: number | null | undefined;
  pixelWidth: number | null | undefined;
  pixelHeight: number | null | undefined;
  artworkCount?: number;
  radiusMm?: number;
}

function isPositiveFinite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function formatPercent(value: number): string {
  return `${Number(value.toFixed(4))}%`;
}

/** True only when the artwork's normalized type list contains solely `'painting'`. */
export function isSolelyPainting(
  entry?: Pick<ArtworkObjectEntry, 'artworkType' | 'artworkTypes'> | null,
): boolean {
  const types = resolveEntryTypes(entry);
  return types.length === 1 && types[0] === 'painting';
}

/**
 * Computes the elliptical CSS `border-radius` percentage string (`H% / V%`) for a
 * painting `crop` shot preview from its physical canvas dimensions and real corner radius.
 * Returns `null` (square corners) whenever any eligibility check fails.
 */
export function resolvePaintingCropCornerRadius(
  input: PaintingCropCornerInput,
): string | null {
  if (input.shotVariant?.trim().toLowerCase() !== 'crop') {
    return null;
  }

  if ((input.artworkCount ?? 1) !== 1) {
    return null;
  }

  const normalizedTypes = resolveEntryTypes({
    artworkTypes: input.artworkTypes ? [...input.artworkTypes] : undefined,
  });
  if (normalizedTypes.length !== 1 || normalizedTypes[0] !== 'painting') {
    return null;
  }

  const { widthCm, heightCm, pixelWidth, pixelHeight } = input;
  const radiusMm = input.radiusMm ?? PAINTING_CROP_CORNER_RADIUS_MM;

  if (
    !isPositiveFinite(widthCm) ||
    !isPositiveFinite(heightCm) ||
    !isPositiveFinite(pixelWidth) ||
    !isPositiveFinite(pixelHeight) ||
    !isPositiveFinite(radiusMm)
  ) {
    return null;
  }

  const canvasRatio = widthCm / heightCm;
  const photoRatio = pixelWidth / pixelHeight;
  const relativeDiff = Math.abs(photoRatio - canvasRatio) / canvasRatio;
  if (relativeDiff > PAINTING_CROP_ASPECT_TOLERANCE + FLOAT_EPSILON) {
    return null;
  }

  const radiusCm = radiusMm / 10;
  const horizontalPct = Math.min(50, (radiusCm / widthCm) * 100);
  const verticalPct = Math.min(50, (radiusCm / heightCm) * 100);

  return `${formatPercent(horizontalPct)} / ${formatPercent(verticalPct)}`;
}

/**
 * Resolves the opt-in corner radius for an artwork summary card's thumbnail preview
 * (used in Artworks browse grid and Events artwork cards).
 */
export function resolveArtworkSummaryCornerRadius(
  artwork:
    | Pick<
        ArtworkSummary,
        | 'artworkType'
        | 'artworkTypes'
        | 'widthCm'
        | 'heightCm'
        | 'thumbnailVariant'
        | 'thumbnailFile'
      >
    | null
    | undefined,
): string | null {
  if (!artwork?.thumbnailFile) return null;
  const thumb = artwork.thumbnailFile;
  if (thumb.isDataless || thumb.assetRole !== 'work_stack') return null;

  if (thumb.metadataJson) {
    try {
      const parsed = JSON.parse(thumb.metadataJson) as {
        assetType?: unknown;
        artworks?: unknown;
      };
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.assetType === 'string' && parsed.assetType !== 'artwork') {
          return null;
        }
        if (Array.isArray(parsed.artworks) && parsed.artworks.length !== 1) {
          return null;
        }
      }
    } catch {
      // Ignore malformed metadata JSON and rely on summary fields.
    }
  }

  return resolvePaintingCropCornerRadius({
    shotVariant: artwork.thumbnailVariant,
    artworkTypes: resolveEntryTypes(artwork),
    widthCm: artwork.widthCm,
    heightCm: artwork.heightCm,
    pixelWidth: thumb.pixelWidth,
    pixelHeight: thumb.pixelHeight,
    artworkCount: 1,
  });
}

/**
 * Resolves the opt-in corner radius for an `ImageStack` preview card
 * (used inside Artworks detail "Images" grid).
 */
export function resolveImageStackCornerRadius(
  stack: Pick<ImageStack, 'assetRole' | 'metadata' | 'parsed' | 'previewFile'>,
  artworkContext?: Pick<
    ArtworkSummary,
    'artworkInvNo' | 'artworkType' | 'artworkTypes' | 'widthCm' | 'heightCm'
  > | null,
  overridePreviewFile?: FileRecord | null,
): string | null {
  if (stack.assetRole !== 'work_stack') return null;
  const preview = overridePreviewFile !== undefined ? overridePreviewFile : stack.previewFile;
  if (!preview || preview.isDataless) return null;

  if (stack.metadata) {
    if (stack.metadata.assetType !== 'artwork' || stack.metadata.artworks.length !== 1) {
      return null;
    }
    const work = stack.metadata.artworks[0];
    const sameArtworkContext =
      artworkContext && (!work.invNo || work.invNo === artworkContext.artworkInvNo)
        ? artworkContext
        : null;
    const workTypes = resolveEntryTypes(work);
    const resolvedTypes =
      workTypes.length > 0 ? workTypes : resolveEntryTypes(sameArtworkContext);
    const widthCm = work.widthCm ?? sameArtworkContext?.widthCm ?? null;
    const heightCm = work.heightCm ?? sameArtworkContext?.heightCm ?? null;

    return resolvePaintingCropCornerRadius({
      shotVariant: stack.metadata.shotVariant ?? stack.parsed.shotVariant,
      artworkTypes: resolvedTypes,
      widthCm,
      heightCm,
      pixelWidth: preview.pixelWidth,
      pixelHeight: preview.pixelHeight,
      artworkCount: stack.metadata.artworks.length,
    });
  }

  if (!artworkContext) return null;

  return resolvePaintingCropCornerRadius({
    shotVariant: stack.parsed.shotVariant,
    artworkTypes: resolveEntryTypes(artworkContext),
    widthCm: artworkContext.widthCm,
    heightCm: artworkContext.heightCm,
    pixelWidth: preview.pixelWidth,
    pixelHeight: preview.pixelHeight,
    artworkCount: 1,
  });
}
