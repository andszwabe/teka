import type { CanonicalShotVariant } from './types';

export interface ShotVariantOption {
  value: CanonicalShotVariant;
  label: string;
  help?: string;
}

/**
 * Artwork-scoped shot variants in exact UI order:
 * crop, wall, view, detail, angle, back.
 *
 * - `view`: artwork-focused shot taken inside the space (1–2 works fill the frame), NOT a room-wide installation shot.
 * - `verso` (labelled **Back**): back/reverse of the work (signature, inscription, stamp, label).
 *
 * The stored slug stays `verso` — it is the metadata-standard vocabulary used by the naming engine,
 * the XMP `shot:*` mapping and the SQLite CHECK constraint. Only the human-visible label changed.
 */
export const ARTWORK_SHOT_VARIANTS: readonly ShotVariantOption[] = [
  { value: 'crop', label: 'crop' },
  { value: 'wall', label: 'wall' },
  { value: 'view', label: 'view' },
  { value: 'detail', label: 'detail' },
  { value: 'angle', label: 'angle' },
  {
    value: 'verso',
    label: 'Back',
    help: 'Back of the work (verso): signature, inscription, stamp or label',
  },
];

export const ARTWORK_SHOT_VARIANT_VALUES: readonly CanonicalShotVariant[] =
  ARTWORK_SHOT_VARIANTS.map((v) => v.value);

export const THUMBNAIL_VARIANT_PRECEDENCE = ['crop', 'wall', 'view'] as const;
