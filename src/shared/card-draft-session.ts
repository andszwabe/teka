import {
  createInitialCardDraft,
  type CardDraft,
} from './ingest-draft';
import type { ImportShotView } from './import-session';
import { personNames } from './person-names';
import type {
  ArtworkObjectEntry,
  BatchIngestDefaults,
  CardCaptureBranch,
  IngestCard,
  IngestClassification,
  RoutingDestination,
} from './types';

/**
 * The one mapping between the wizard's `CardDraft` and the session record's per-shot `describe`
 * object. The record is plain JSON (`string | string[]` per key), so arrays of objects and the
 * wizard's internal dirty/autofill marks travel as JSON strings under their own keys.
 *
 * Round-trip is a property of this module: `cardDraftFromSession(draft, cardDraftToDescribePatch(draft))`
 * is the same draft.
 */

export type SessionClassification = 'artwork' | 'view' | 'other' | 'reject' | null;

export interface CardDraftSessionSource {
  classification: SessionClassification;
  describe: Record<string, string | string[]>;
  committedAt?: string;
}

function toSessionClassification(
  classification: IngestClassification,
): SessionClassification {
  switch (classification) {
    case 'artwork':
      return 'artwork';
    case 'view':
      return 'view';
    case 'other':
      return 'other';
    case 'exclude':
      return 'reject';
    default:
      return null;
  }
}

function toDraftClassification(
  classification: SessionClassification,
): IngestClassification {
  switch (classification) {
    case 'artwork':
      return 'artwork';
    case 'view':
      return 'view';
    case 'other':
      return 'other';
    case 'reject':
      return 'exclude';
    default:
      return 'unassigned';
  }
}

function stringValue(
  value: string | string[] | undefined,
  fallback: string,
): string {
  return typeof value === 'string' ? value : fallback;
}

function stringArray(value: string | string[] | undefined): string[] {
  return Array.isArray(value) ? value : [];
}

function jsonValue<T>(value: string | string[] | undefined, fallback: T): T {
  if (typeof value !== 'string' || value.length === 0) return fallback;
  try {
    const parsed = JSON.parse(value) as unknown;
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function branchValue(
  value: string | string[] | undefined,
  fallback: CardCaptureBranch,
): CardCaptureBranch {
  return value === 'studio' || value === 'exhibition' ? value : fallback;
}

export function cardDraftToDescribePatch(
  draft: CardDraft,
): Record<string, string | string[]> {
  return {
    cardBranch: draft.cardBranch,
    artworkInvNo: draft.artworkInvNo,
    workTitle: draft.workTitle,
    titleSecondary: draft.titleSecondary ?? '',
    titleSecondaryLang: draft.titleSecondaryLang ?? '',
    year: draft.year,
    heightStr: draft.heightStr,
    widthStr: draft.widthStr,
    depthStr: draft.depthStr,
    medium: draft.medium,
    media: draft.media,
    mediumPartsJson: JSON.stringify(draft.mediumParts ?? []),
    artworkType: draft.artworkType,
    artworkTypes: draft.artworkTypes,
    shotVariant: draft.shotVariant,
    imageVariant: draft.imageVariant,
    shotNote: draft.shotNote,
    viewKind: draft.viewKind,
    visibleArtworkInvNos: draft.visibleArtworkInvNos,
    createdWorksJson: JSON.stringify(draft.createdWorks ?? []),
    otherVisibleText: draft.otherVisibleText,
    destinationsJson: JSON.stringify(draft.destinations ?? []),
    captionExtra: draft.captionExtra,
    photographer: draft.photographer,
    credit: draft.credit,
    eventName: draft.eventName,
    venue: draft.venue,
    city: draft.city,
    country: draft.country,
    countryCode: draft.countryCode ?? '',
    curator: draft.curator,
    dirtyFieldsJson: JSON.stringify(draft.dirtyFields ?? {}),
    autofilledFieldsJson: JSON.stringify(draft.autofilledFields ?? {}),
    autofilledChipsJson: JSON.stringify(draft.autofilledChips ?? {}),
  };
}

export function cardDraftClassification(
  classification: IngestClassification,
): SessionClassification {
  return toSessionClassification(classification);
}

export function cardDraftFromSession(
  defaults: BatchIngestDefaults,
  source: CardDraftSessionSource,
  card?: IngestCard,
): CardDraft {
  const initial = createInitialCardDraft(defaults, card);
  const describe = source.describe ?? {};
  const countryCode = stringValue(describe.countryCode, '');

  return {
    ...initial,
    classification: toDraftClassification(source.classification),
    cardBranch: branchValue(describe.cardBranch, initial.cardBranch),
    artworkInvNo: stringValue(describe.artworkInvNo, initial.artworkInvNo),
    workTitle: stringValue(describe.workTitle, initial.workTitle),
    titleSecondary: stringValue(describe.titleSecondary, initial.titleSecondary ?? ''),
    titleSecondaryLang: stringValue(describe.titleSecondaryLang, '') || null,
    year: stringValue(describe.year, initial.year),
    heightStr: stringValue(describe.heightStr, initial.heightStr),
    widthStr: stringValue(describe.widthStr, initial.widthStr),
    depthStr: stringValue(describe.depthStr, initial.depthStr),
    medium: stringValue(describe.medium, initial.medium),
    media: stringArray(describe.media),
    mediumParts: jsonValue(describe.mediumPartsJson, initial.mediumParts),
    artworkType: stringValue(describe.artworkType, initial.artworkType),
    artworkTypes: stringArray(describe.artworkTypes),
    shotVariant: stringValue(describe.shotVariant, initial.shotVariant),
    imageVariant: stringValue(describe.imageVariant, initial.imageVariant),
    shotNote: stringValue(describe.shotNote, initial.shotNote),
    viewKind: stringValue(describe.viewKind, initial.viewKind),
    visibleArtworkInvNos: stringArray(describe.visibleArtworkInvNos),
    createdWorks: jsonValue<ArtworkObjectEntry[]>(describe.createdWorksJson, []),
    otherVisibleText: stringValue(describe.otherVisibleText, initial.otherVisibleText),
    destinations: jsonValue<RoutingDestination[]>(describe.destinationsJson, []),
    captionExtra: stringValue(describe.captionExtra, initial.captionExtra),
    photographer: stringValue(describe.photographer, initial.photographer),
    credit: stringValue(describe.credit, initial.credit),
    eventName: stringValue(describe.eventName, initial.eventName),
    venue: stringValue(describe.venue, initial.venue),
    city: stringValue(describe.city, initial.city),
    country: stringValue(describe.country, initial.country),
    countryCode: countryCode.length > 0 ? countryCode : null,
    // Records written before the field became a list hold one name as a plain string.
    curator: describe.curator === undefined ? initial.curator : personNames(describe.curator),
    dirtyFields: jsonValue(describe.dirtyFieldsJson, {}),
    autofilledFields: jsonValue(describe.autofilledFieldsJson, {}),
    autofilledChips: jsonValue(describe.autofilledChipsJson, {}),
    ...(source.committedAt ? { committedAt: source.committedAt } : {}),
  };
}

/** Re-entry hydration: every card starts from the typed defaults, then the record overlays it. */
export function hydrateDraftsFromSession(
  cards: readonly IngestCard[],
  defaults: BatchIngestDefaults,
  shots: Readonly<Record<string, ImportShotView>>,
): Record<string, CardDraft> {
  const next: Record<string, CardDraft> = {};
  for (const card of cards) {
    const shot = shots[card.cardId];
    next[card.cardId] = shot
      ? cardDraftFromSession(
          defaults,
          {
            classification: shot.classification,
            describe: shot.describe,
            ...(shot.committedAt ? { committedAt: shot.committedAt } : {}),
          },
          card,
        )
      : createInitialCardDraft(defaults, card);
  }
  return next;
}
