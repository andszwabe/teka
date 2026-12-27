import type { AssetRole } from './types';

export type AssetRoleLabelVariant = 'short' | 'long';

export interface AssetRoleLabelEntry {
  readonly short: string;
  readonly long: string;
}

export const ASSET_ROLE_ORDER: readonly AssetRole[] = [
  'work_stack',
  'exhibition_view',
  'other',
  'unclassified_media',
  'accompanying_text',
  'sync_conflict',
] as const;

export const ASSET_ROLE_LABELS: Readonly<Record<AssetRole, AssetRoleLabelEntry>> = {
  work_stack: { short: 'Artwork', long: 'Artwork' },
  exhibition_view: { short: 'Event View', long: 'Event View' },
  other: { short: 'Other', long: 'Other' },
  unclassified_media: { short: 'Unclassified', long: 'Unclassified' },
  accompanying_text: { short: 'Text', long: 'Accompanying Text' },
  sync_conflict: { short: 'Conflict copy', long: 'Conflict copy' },
};

const BADGED_ASSET_ROLES: ReadonlySet<AssetRole> = new Set<AssetRole>([
  'other',
  'unclassified_media',
  'accompanying_text',
  'sync_conflict',
]);

export function formatAssetRoleLabel(
  role: AssetRole,
  variant: AssetRoleLabelVariant = 'long',
): string {
  return ASSET_ROLE_LABELS[role][variant];
}

export function getAssetRoleBadgeLabel(role: AssetRole): string | null {
  return BADGED_ASSET_ROLES.has(role) ? ASSET_ROLE_LABELS[role].short : null;
}
