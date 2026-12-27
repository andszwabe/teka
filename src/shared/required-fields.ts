import type { CardDraft } from './ingest-draft';
import type { ImageStack } from './types';
import { resolveEntryMedia, resolveEntryTypes } from './vocabularies';

export const DEFAULT_REQUIRED_FIELDS: readonly string[] = [
  'title',
  'year',
  'dimensions',
  'medium',
];

export interface ConfigurableRequiredField {
  key: string;
  label: string;
}

export const CONFIGURABLE_REQUIRED_FIELDS: readonly ConfigurableRequiredField[] = [
  { key: 'title', label: 'Title' },
  { key: 'year', label: 'Year' },
  { key: 'dimensions', label: 'Dimensions (H × W)' },
  { key: 'depth', label: 'Depth (optional unless required here)' },
  { key: 'medium', label: 'Medium' },
  { key: 'artwork_type', label: 'Artwork Type' },
  { key: 'photographer', label: 'Photographer' },
  { key: 'credit', label: 'Photo credit (as published)' },
  { key: 'venue', label: 'Venue' },
];

export function normalizeRequiredFields(input: unknown): string[] {
  if (!Array.isArray(input)) {
    return [...DEFAULT_REQUIRED_FIELDS];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function markAutofilled(
  state: Readonly<Record<string, boolean>>,
  key: string,
): Record<string, boolean> {
  return { ...state, [key]: true };
}

export function clearAutofilled(
  state: Readonly<Record<string, boolean>>,
  key: string,
): Record<string, boolean> {
  if (!state[key]) return { ...state };
  const next = { ...state };
  delete next[key];
  return next;
}

export function getMissingRequiredFieldsForDraft(
  draft: Pick<
    CardDraft,
    | 'classification'
    | 'workTitle'
    | 'year'
    | 'heightStr'
    | 'widthStr'
    | 'depthStr'
    | 'media'
    | 'medium'
    | 'artworkTypes'
    | 'artworkType'
    | 'photographer'
    | 'credit'
    | 'venue'
    | 'eventName'
  >,
  requiredFields: readonly string[] = DEFAULT_REQUIRED_FIELDS,
): string[] {
  if (draft.classification === 'exclude' || draft.classification === 'unassigned') return [];
  if (draft.classification === 'other') return [];
  const req = new Set(requiredFields);
  const missing: string[] = [];

  if (draft.classification === 'view') {
    if (req.has('title') && !draft.eventName.trim()) missing.push('title');
    if (req.has('year') && !draft.year.trim()) missing.push('year');
    if (req.has('photographer') && !draft.photographer.trim()) missing.push('photographer');
    if (req.has('credit') && !draft.credit.trim()) missing.push('credit');
    if (req.has('venue') && !draft.venue.trim()) missing.push('venue');
    return missing;
  }

  if (req.has('title') && !draft.workTitle.trim()) missing.push('title');
  if (req.has('year') && !draft.year.trim()) missing.push('year');
  if (req.has('dimensions') && (!draft.heightStr.trim() || !draft.widthStr.trim())) {
    missing.push('dimensions');
  }
  if (req.has('depth') && !draft.depthStr.trim()) {
    missing.push('depth');
  }
  if (req.has('medium') && draft.media.length === 0 && !draft.medium.trim()) {
    missing.push('medium');
  }
  if (req.has('artwork_type') && draft.artworkTypes.length === 0 && !draft.artworkType.trim()) {
    missing.push('artwork_type');
  }
  if (req.has('photographer') && !draft.photographer.trim()) missing.push('photographer');
  if (req.has('credit') && !draft.credit.trim()) missing.push('credit');
  if (req.has('venue') && !draft.venue.trim()) missing.push('venue');

  return missing;
}

export function getMissingRequiredFieldsForStack(
  stack: ImageStack,
  requiredFields: readonly string[] = DEFAULT_REQUIRED_FIELDS,
): string[] {
  if (stack.assetRole === 'accompanying_text') return [];
  if (stack.assetRole === 'other' || stack.metadata?.assetType === 'other') return [];
  const req = new Set(requiredFields);
  const missing: string[] = [];

  if (stack.assetRole === 'exhibition_view' || stack.metadata?.assetType === 'view') {
    if (req.has('title') && !stack.metadata?.eventTitle?.trim() && !stack.parsed.title?.trim()) {
      missing.push('title');
    }
    return missing;
  }

  const firstWork = stack.metadata?.artworks[0];
  const hasMetadata = stack.metadata !== null;

  const hasTitle = Boolean(
    firstWork?.title?.trim() ||
      (stack.assetRole !== 'unclassified_media' && stack.parsed.title?.trim()),
  );
  if (req.has('title') && !hasTitle) missing.push('title');

  const hasDimensions = Boolean(
    (firstWork?.heightCm != null && firstWork?.widthCm != null) ||
      firstWork?.dimensionsRaw?.trim() ||
      stack.parsed.dimensionsRaw?.trim(),
  );
  if (req.has('dimensions') && !hasDimensions) missing.push('dimensions');
  if (req.has('depth') && firstWork?.depthCm == null) missing.push('depth');

  if (hasMetadata) {
    if (req.has('year') && !firstWork?.year?.trim()) missing.push('year');
    if (req.has('medium') && resolveEntryMedia(firstWork).length === 0) missing.push('medium');
    if (req.has('artwork_type') && resolveEntryTypes(firstWork).length === 0) {
      missing.push('artwork_type');
    }
    if (req.has('photographer') && !stack.metadata?.photographer?.trim()) {
      missing.push('photographer');
    }
    if (req.has('credit') && !stack.metadata?.credit?.trim()) missing.push('credit');
    if (req.has('venue') && !stack.metadata?.venue?.trim()) missing.push('venue');
  }

  return missing;
}
