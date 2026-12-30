/** Pure helpers and plain-English wording for Portfolio Layouts UI. */
import type { PortfolioLayoutRole, PortfolioLayoutSummary } from '../../../shared/ipc';

export const LAYOUT_ROLES: readonly PortfolioLayoutRole[] = ['opener', 'pair', 'wide'];

const LAYOUT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RESERVED_IDS = new Set<string>(LAYOUT_ROLES);

export const ROLE_META: Readonly<
  Record<
    PortfolioLayoutRole,
    { label: string; expectation: string; defaultImages: { min: number; max: number } }
  >
> = {
  opener: {
    label: 'Text + photo',
    expectation: 'Cover, introduction, project opener, or text with one photo (0–1 photos)',
    defaultImages: { min: 0, max: 1 },
  },
  pair: {
    label: 'Two photos',
    expectation: 'Two photos side by side with short or no text (2 photos)',
    defaultImages: { min: 2, max: 2 },
  },
  wide: {
    label: 'One wide photo',
    expectation: 'One wide or landscape photo with optional text (1 photo)',
    defaultImages: { min: 1, max: 1 },
  },
};

export function slugifyLayoutId(name: string): string {
  const folded = name
    .replace(/[łŁ]/g, (ch) => (ch === 'Ł' ? 'L' : 'l'))
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  return folded.slice(0, 64).replace(/[-_]+$/g, '');
}

export function validateNewLayoutId(id: string, existingIds: readonly string[]): string | null {
  const trimmed = id.trim();
  if (!trimmed) {
    return 'Enter a folder name for the custom Layout.';
  }
  if (!LAYOUT_ID_RE.test(trimmed)) {
    return 'Use lowercase letters, numbers, "-" or "_", starting with a letter or number (up to 64 characters).';
  }
  if (RESERVED_IDS.has(trimmed)) {
    return `"${trimmed}" is reserved for a built-in Layout. Choose a different name.`;
  }
  if (existingIds.includes(trimmed)) {
    return `A Layout named "${trimmed}" already exists. Choose a different name.`;
  }
  return null;
}

function formatPhotoRange(images?: { min: number; max: number }): string | null {
  if (!images) return null;
  if (images.min === images.max) {
    return images.min === 1 ? '1 photo' : `${images.min} photos`;
  }
  return `${images.min}–${images.max} photos`;
}

export function describeLayoutExpectations(layout: PortfolioLayoutSummary): string {
  const parts: string[] = [];
  const photos = formatPhotoRange(layout.images ?? ROLE_META[layout.role].defaultImages);
  if (photos) parts.push(photos);
  if (layout.textTiers && layout.textTiers.length > 0) {
    parts.push(`Text: ${layout.textTiers.join(', ')}`);
  }
  if (layout.variants.length > 0) {
    parts.push(`Variants: ${layout.variants.join(', ')}`);
  }
  return parts.join(' · ');
}

export function builtInNameForRole(
  role: PortfolioLayoutRole,
  layouts: readonly PortfolioLayoutSummary[],
): string {
  return layouts.find((l) => l.builtIn && l.role === role)?.name ?? ROLE_META[role].label;
}

export interface RoleAssignmentStatus {
  layout: PortfolioLayoutSummary | null;
  broken: boolean;
  fallbackName: string;
  message: string | null;
}

function stripSummaryPrefix(summary: string): string {
  return summary
    .replace(/^This Layout could not be used:\s*/i, '')
    .replace(/^This Layout could not be loaded:\s*/i, '')
    .trim();
}

export function roleAssignmentStatus(
  role: PortfolioLayoutRole,
  assignedId: string,
  layouts: readonly PortfolioLayoutSummary[],
): RoleAssignmentStatus {
  const fallbackName = builtInNameForRole(role, layouts);
  if (!assignedId || assignedId === role) {
    return {
      layout: layouts.find((l) => l.id === role) ?? null,
      broken: false,
      fallbackName,
      message: null,
    };
  }
  const found = layouts.find((l) => l.id === assignedId) ?? null;
  if (!found) {
    return {
      layout: null,
      broken: true,
      fallbackName,
      message: `Custom Layout “${assignedId}” could not be found. TEKA is using the built-in “${fallbackName}” Layout instead.`,
    };
  }
  if (!found.valid) {
    const label = found.name !== found.id ? `“${found.name}” (${found.id})` : `“${found.id}”`;
    const reason = stripSummaryPrefix(found.summary) || 'It did not pass validation.';
    const reasonWithPeriod = reason.endsWith('.') ? reason : `${reason}.`;
    return {
      layout: found,
      broken: true,
      fallbackName,
      message: `Custom Layout ${label} could not be used: ${reasonWithPeriod} TEKA is using the built-in “${fallbackName}” Layout instead.`,
    };
  }
  if (found.role !== role) {
    return {
      layout: found,
      broken: true,
      fallbackName,
      message: `Layout “${found.name}” is for “${ROLE_META[found.role].label}”, not “${ROLE_META[role].label}”. TEKA is using the built-in “${fallbackName}” Layout instead.`,
    };
  }
  return {
    layout: found,
    broken: false,
    fallbackName,
    message: null,
  };
}
