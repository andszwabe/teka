import { cardEmbeddedFields, prefillDraftFromFile, prefillViewWorks } from './embedded-fields';
import {
  createInitialCardDraft,
  type BatchOverrideKey,
  type CardDraft,
} from './ingest-draft';
import type { ImportShotView } from './import-session';
import { parseMediumParts } from './medium-parts';
import { personNames } from './person-names';
import type {
  ArtworkObjectEntry,
  BatchIngestDefaults,
  CardCaptureBranch,
  IngestCard,
  IngestClassification,
  RoutingDestination,
} from './types';
import { parseMultiValueString } from './vocabularies';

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

function stringArray(value: string | string[] | undefined, fallback: string[]): string[] {
  return Array.isArray(value) ? value : fallback;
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
    copyright: draft.copyright ?? '',
    eventName: draft.eventName,
    venue: draft.venue,
    city: draft.city,
    country: draft.country,
    countryCode: draft.countryCode ?? '',
    curator: draft.curator,
    ...(draft.exhibitionTextAuthor !== undefined
      ? { exhibitionTextAuthor: draft.exhibitionTextAuthor }
      : {}),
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

const OVERRIDE_KEYS: readonly BatchOverrideKey[] = [
  'year',
  'medium',
  'artworkTypes',
  'photographer',
  'credit',
  'copyright',
  'eventName',
  'venue',
  'city',
  'country',
  'countryCode',
  'curator',
];

/**
 * Which fields the record decides itself. The wizard saves its own marks; a record written by an
 * agent has none, so every field it names is decided, a blank one included.
 */
function dirtyFieldsFrom(
  describe: CardDraftSessionSource['describe'],
  initial: CardDraft,
): CardDraft['dirtyFields'] {
  if (describe.dirtyFieldsJson !== undefined) return jsonValue(describe.dirtyFieldsJson, {});
  const dirty = { ...initial.dirtyFields };
  for (const key of OVERRIDE_KEYS) {
    if (describe[key] !== undefined) dirty[key] = true;
  }
  if (describe.mediumPartsJson !== undefined) dirty.medium = true;
  if (describe.artworkType !== undefined) dirty.artworkTypes = true;
  return dirty;
}

export function cardDraftFromSession(
  defaults: BatchIngestDefaults,
  source: CardDraftSessionSource,
  card?: IngestCard,
): CardDraft {
  const describe = source.describe ?? {};
  // A form saved before the file's values were shown gets its untouched fields filled in below. An
  // archived shot is history and stays as it was recorded.
  const isOlderForm = describe.dirtyFieldsJson !== undefined && describe.copyright === undefined;
  const startsPlain = isOlderForm || source.committedAt !== undefined;
  const classification = toDraftClassification(source.classification);
  const initial = createInitialCardDraft(
    defaults,
    startsPlain ? undefined : card,
    classification,
  );
  const dirtyFields = dirtyFieldsFrom(describe, initial);
  const medium = stringValue(describe.medium, initial.medium);
  const artworkType = stringValue(describe.artworkType, initial.artworkType);
  // The form saves an undecided second title as two blanks; a deliberate clear names its language.
  const secondTitleUndecided = describe.titleSecondaryLang === '' && !describe.titleSecondary;

  const draft: CardDraft = {
    ...initial,
    classification,
    cardBranch: branchValue(describe.cardBranch, initial.cardBranch),
    artworkInvNo: stringValue(describe.artworkInvNo, initial.artworkInvNo),
    workTitle: stringValue(describe.workTitle, initial.workTitle),
    titleSecondary: secondTitleUndecided
      ? (initial.titleSecondary ?? '')
      : stringValue(describe.titleSecondary, initial.titleSecondary ?? ''),
    titleSecondaryLang:
      stringValue(describe.titleSecondaryLang, '') || (initial.titleSecondaryLang ?? null),
    year: stringValue(describe.year, initial.year),
    heightStr: stringValue(describe.heightStr, initial.heightStr),
    widthStr: stringValue(describe.widthStr, initial.widthStr),
    depthStr: stringValue(describe.depthStr, initial.depthStr),
    medium,
    media: stringArray(describe.media, medium ? [medium] : []),
    mediumParts: jsonValue(
      describe.mediumPartsJson,
      describe.medium === undefined ? initial.mediumParts : parseMediumParts(medium),
    ),
    artworkType,
    artworkTypes: stringArray(
      describe.artworkTypes,
      describe.artworkType === undefined
        ? initial.artworkTypes
        : parseMultiValueString(artworkType),
    ),
    shotVariant: stringValue(describe.shotVariant, initial.shotVariant),
    imageVariant: stringValue(describe.imageVariant, initial.imageVariant),
    shotNote: stringValue(describe.shotNote, initial.shotNote),
    viewKind: stringValue(describe.viewKind, initial.viewKind),
    visibleArtworkInvNos: stringArray(
      describe.visibleArtworkInvNos,
      initial.visibleArtworkInvNos,
    ),
    createdWorks: jsonValue<ArtworkObjectEntry[]>(
      describe.createdWorksJson,
      initial.createdWorks ?? [],
    ),
    otherVisibleText: stringValue(describe.otherVisibleText, initial.otherVisibleText),
    destinations: jsonValue<RoutingDestination[]>(describe.destinationsJson, []),
    captionExtra: stringValue(describe.captionExtra, initial.captionExtra),
    // A blank nobody decided is not an answer: the import's own value applies and is shown.
    photographer:
      stringValue(describe.photographer, initial.photographer) ||
      (dirtyFields.photographer ? '' : initial.photographer),
    credit:
      stringValue(describe.credit, initial.credit) || (dirtyFields.credit ? '' : initial.credit),
    copyright: stringValue(describe.copyright, initial.copyright ?? ''),
    eventName: stringValue(describe.eventName, initial.eventName),
    venue: stringValue(describe.venue, initial.venue),
    city: stringValue(describe.city, initial.city),
    country: stringValue(describe.country, initial.country),
    countryCode:
      describe.countryCode === undefined
        ? initial.countryCode
        : stringValue(describe.countryCode, '') || null,
    // Records written before the field became a list hold one name as a plain string.
    curator: describe.curator === undefined ? initial.curator : personNames(describe.curator),
    ...(describe.exhibitionTextAuthor === undefined
      ? {}
      : { exhibitionTextAuthor: personNames(describe.exhibitionTextAuthor) }),
    dirtyFields,
    autofilledFields: jsonValue(describe.autofilledFieldsJson, initial.autofilledFields ?? {}),
    autofilledChips: jsonValue(describe.autofilledChipsJson, initial.autofilledChips ?? {}),
    ...(source.committedAt ? { committedAt: source.committedAt } : {}),
  };
  const filled = isOlderForm
    ? prefillDraftFromFile(draft, cardEmbeddedFields(card), defaults, false)
    : draft;
  // The wizard can save a form before the shot is classified. In a record written by an agent, a list
  // it names is decided, an empty one included.
  return describe.dirtyFieldsJson === undefined ? filled : prefillViewWorks(filled, card);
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
