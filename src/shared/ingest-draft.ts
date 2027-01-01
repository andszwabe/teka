import {
  cardEmbeddedFields,
  isFileWorkKey,
  prefillDraftFromFile,
  prefillViewWorks,
  syncEventFieldsWithFile,
} from './embedded-fields';
import { deriveEventComposition } from './event-participants';
import { personNames } from './person-names';
import { isDefaultUserDisplayName } from './profile';
import { resolveCopyrightTemplate } from './credit';
import type { ImportShotSuggestion } from './import-session';
import type { WorkDraft } from './work-draft';
import {
  DEFAULT_REQUIRED_FIELDS,
  getMissingRequiredFieldsForStack,
} from './required-fields';
import {
  findArtworkByTitleAndYear,
  findExactTitleMatch,
  matchTitleCandidates,
  resolveTitleSubmission,
  type TitleCandidate,
} from './title-matcher';
import {
  mergeMediumParts,
  parseMediumParts,
  renderMediumParts,
  type MediumPart,
} from './medium-parts';
import { DEFAULT_UNTITLED_WORD } from './vocabularies';
import {
  deduplicateMultiValues,
  normalizeArtworkTypeValue,
  parseMultiValueString,
  resolveEntryMediumParts,
  resolveEntryTypes,
} from './vocabularies';
import type {
  ArtistProfile,
  ArtworkObjectEntry,
  ArtworkSummary,
  BatchIngestDefaults,
  CardCaptureBranch,
  IngestCard,
  IngestClassification,
  IngestItemDecision,
  IngestSourceSummary,
  RoutingDestination,
  ImageStack,
} from './types';

export type BatchOverrideKey =
  | 'year'
  | 'medium'
  | 'artworkTypes'
  | 'photographer'
  | 'credit'
  | 'copyright'
  | 'eventName'
  | 'venue'
  | 'city'
  | 'country'
  | 'countryCode'
  | 'curator';

export interface CardDraft {
  classification: IngestClassification;
  cardBranch: CardCaptureBranch;
  artworkInvNo: string;
  workTitle: string;
  /** D-143: display-only title in the vault's second language; never used in a name. */
  titleSecondary?: string;
  titleSecondaryLang?: string | null;
  year: string;
  heightStr: string;
  widthStr: string;
  depthStr: string;
  medium: string;
  media: string[];
  /** Composable medium segments (material | support); `medium`/`media` mirror the rendered string. */
  mediumParts: MediumPart[];
  artworkType: string;
  artworkTypes: string[];
  shotVariant: string;
  /** Optional filename-level variant label (deduplicated against shotVariant & tiers in filenames). */
  imageVariant: string;
  /** Free-text shot note (starts empty); decoupled from PreservedFileName, never renames. */
  shotNote: string;
  viewKind: string;
  visibleArtworkInvNos: string[];
  /**
   * Works created from this shot's "Works Visible" field. Kept when the chip is removed or the shot
   * is reclassified: another view may already point at the same work.
   */
  createdWorks?: ArtworkObjectEntry[];
  otherVisibleText: string;
  destinations: RoutingDestination[];
  captionExtra: string;
  photographer: string;
  credit: string;
  /** This photo's own copyright notice; until it has one, `draftCopyright` gives the import's default. */
  copyright?: string;
  eventName: string;
  venue: string;
  city: string;
  country: string;
  countryCode: string | null;
  curator: string[];
  /** Set only when this shot does not use the text authors of the import's own event. */
  exhibitionTextAuthor?: string[];
  /** Fields this shot decides itself: edited by the user, or already in the photo's file. */
  dirtyFields:Partial<Record<BatchOverrideKey, boolean>>;
  autofilledFields?: Record<string, boolean>;
  autofilledChips?: {
    media?: string[];
    artworkTypes?: string[];
    visibleWorks?: string[];
  };
  /** ISO timestamp stamped once this shot's archive writes succeed; read-only on resume. */
  committedAt?: string;
}

export type IngestWizardStep = 'prestage' | 'classify' | 'describe' | 'summary';

/**
 * P-6 slice 2: the wizard's form draft becomes the ONE WorkDraft shape. The shared title rule lives
 * here — an emptied workTitle is null (untitled), never a resurrection of any other field's value.
 */
export function cardDraftToWorkDraft(draft: CardDraft): WorkDraft {
  return {
    title: draft.workTitle.trim() || null,
    creators: [],
    year: draft.year.trim() || null,
    mediumParts: draft.mediumParts ?? [],
    artworkTypes: draft.artworkTypes ?? [],
    heightCm: parseNumOrNull(draft.heightStr),
    widthCm: parseNumOrNull(draft.widthStr),
    depthCm: parseNumOrNull(draft.depthStr),
    dimensionsRaw: formatDimensionsRaw(
      parseNumOrNull(draft.heightStr),
      parseNumOrNull(draft.widthStr),
      parseNumOrNull(draft.depthStr),
    ),
    copyright: null,
    shotVariant: draft.shotVariant.trim() || null,
  };
}

export function parseNumOrNull(val: string): number | null {
  const trimmed = val.trim().replace(',', '.');
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function formatDimensionsRaw(
  h: number | null,
  w: number | null,
  d: number | null,
): string | null {
  if (h == null || w == null) return null;
  return d != null ? `${h} × ${w} × ${d} cm` : `${h} × ${w} cm`;
}

export function parseDimensionsRawFallback(raw: string | null | undefined): {
  heightStr: string;
  widthStr: string;
  depthStr: string;
} {
  if (!raw) return { heightStr: '', widthStr: '', depthStr: '' };
  const match = raw.match(/(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)(?:\s*[x×]\s*(\d+(?:[.,]\d+)?))?/i);
  if (!match) return { heightStr: '', widthStr: '', depthStr: '' };
  return {
    heightStr: match[1].replace(',', '.'),
    widthStr: match[2].replace(',', '.'),
    depthStr: match[3] ? match[3].replace(',', '.') : '',
  };
}

export function createDefaultBatchDefaults(
  artistProfile?: Partial<ArtistProfile>,
): BatchIngestDefaults {
  const defaultMedia = Array.isArray(artistProfile?.defaultMedia)
    ? deduplicateMultiValues(artistProfile.defaultMedia)
    : parseMultiValueString(artistProfile?.defaultMedium);
  const defaultMediumParts = mergeMediumParts(
    Array.isArray(artistProfile?.defaultMediumParts) && artistProfile.defaultMediumParts.length > 0
      ? artistProfile.defaultMediumParts
      : parseMediumParts(defaultMedia.join('; ')),
  );
  const defaultTypes = Array.isArray(artistProfile?.defaultTypes)
    ? deduplicateMultiValues(artistProfile.defaultTypes)
        .map((t) => normalizeArtworkTypeValue(t))
        .filter(Boolean)
    : [];
  return {
    captureType: 'exhibition',
    untitledWord: DEFAULT_UNTITLED_WORD,
    photographer: '',
    eventName: '',
    credit: '',
    year: String(new Date().getFullYear()),
    openingDate: '',
    closingDate: '',
    venue: '',
    city: artistProfile?.defaultCity ?? '',
    country: artistProfile?.defaultCountry ?? '',
    countryCode: null,
    curator: [],
    eventKind: null,
    showKind: 'solo',
    eventParticipants: [],
    artistName: artistProfile?.artistName ?? '',
    defaultMedium: renderMediumParts(defaultMediumParts) || defaultMedia[0] || '',
    defaultMedia,
    defaultMediumParts,
    defaultTypes,
    defaultCopyright: artistProfile?.defaultCopyright ?? '',
    exhibitionText: '',
    exhibitionTextAuthor: [],
    pressRelease: '',
    pressReleaseAuthor: '',
    textFormat: 'md',
  };
}

export type DetectedYearHint = 'from photos' | 'from file dates' | null;

export interface SourceTouchedState {
  year?: boolean;
  city?: boolean;
}

/**
 * Applies source-detected hints (year from EXIF/mtime, city+country from GPS) to pre-stage
 * batch defaults only while the corresponding field has not been edited by the artist.
 */
export function applySourceDetectedHints(
  prevDefaults: BatchIngestDefaults,
  touched: SourceTouchedState,
  summary: Pick<
    IngestSourceSummary,
    | 'detectedYear'
    | 'detectedYearSource'
    | 'detectedCity'
    | 'detectedCountryCode'
    | 'detectedCountryName'
  >,
): { defaults: BatchIngestDefaults; yearHint: DetectedYearHint; gpsCityApplied: boolean } {
  const next = { ...prevDefaults };
  let yearHint: DetectedYearHint = null;
  let gpsCityApplied = false;

  if (!touched.year && summary.detectedYear) {
    next.year = summary.detectedYear;
    yearHint = summary.detectedYearSource === 'exif' ? 'from photos' : 'from file dates';
  }

  if (!touched.city && summary.detectedCity) {
    next.city = summary.detectedCity;
    next.country = summary.detectedCountryName ?? '';
    next.countryCode = summary.detectedCountryCode ?? null;
    gpsCityApplied = true;
  }

  return { defaults: next, yearHint, gpsCityApplied };
}

export function defaultShotNoteForCard(_card?: IngestCard | null): string {
  return '';
}

/** A new shot: the import's defaults, then whatever the photo's own file already says (S6-13). */
export function createInitialCardDraft(
  defaults: BatchIngestDefaults,
  card?: IngestCard,
  classification: IngestClassification = 'unassigned',
): CardDraft {
  const defaultBranch: CardCaptureBranch =
    defaults.captureType === 'studio' ? 'studio' : 'exhibition';
  const defaultMedia = Array.isArray(defaults.defaultMedia)
    ? deduplicateMultiValues(defaults.defaultMedia)
    : parseMultiValueString(defaults.defaultMedium);
  const defaultMediumParts = mergeMediumParts(
    Array.isArray(defaults.defaultMediumParts) && defaults.defaultMediumParts.length > 0
      ? defaults.defaultMediumParts
      : parseMediumParts(defaultMedia.join('; ')),
  );
  const renderedDefaultMedium = renderMediumParts(defaultMediumParts);
  const defaultTypes = Array.isArray(defaults.defaultTypes)
    ? deduplicateMultiValues(defaults.defaultTypes)
        .map((t) => normalizeArtworkTypeValue(t))
        .filter(Boolean)
    : [];
  const draft: CardDraft = {
    // Import is a two-pass flow: every card is undecided until the artist classifies it.
    classification,
    cardBranch: defaultBranch,
    artworkInvNo: '',
    workTitle: '',
    titleSecondary: '',
    titleSecondaryLang: null,
    year: defaults.year ?? '',
    heightStr: '',
    widthStr: '',
    depthStr: '',
    medium: renderedDefaultMedium,
    media: renderedDefaultMedium ? [renderedDefaultMedium] : [],
    mediumParts: defaultMediumParts,
    artworkType: defaultTypes[0] ?? '',
    artworkTypes: defaultTypes,
    shotVariant: 'wall',
    imageVariant: '',
    shotNote: '',
    viewKind: 'Installation view',
    visibleArtworkInvNos: [],
    createdWorks: [],
    otherVisibleText: '',
    destinations: [],
    captionExtra: '',
    photographer: defaults.photographer ?? '',
    credit: defaults.credit ?? '',
    copyright: '',
    eventName: defaults.eventName ?? '',
    venue: defaults.venue ?? '',
    city: defaults.city ?? '',
    country: defaults.country ?? '',
    countryCode: defaults.countryCode ?? null,
    curator: personNames(defaults.curator),
    dirtyFields: {},
    autofilledFields: {},
    autofilledChips: {},
  };
  return prefillViewWorks(
    prefillDraftFromFile(draft, cardEmbeddedFields(card), defaults, true),
    card,
  );
}

export function initializeCardDrafts(
  cards: readonly IngestCard[],
  defaults: BatchIngestDefaults,
): Record<string, CardDraft> {
  const next: Record<string, CardDraft> = {};
  for (const card of cards) {
    next[card.cardId] = createInitialCardDraft(defaults, card);
  }
  return next;
}

/**
 * A card counts as described when its classification has enough content to survive a resume:
 * `exclude` is always complete; `artwork` needs any identifier/title/dimension/medium/type;
 * `view` is complete from the pre-filled `viewKind`; `other` requires nothing; `unassigned` is
 * never complete.
 */
export function isCardDraftComplete(draft: CardDraft): boolean {
  if (draft.committedAt) return true;
  switch (draft.classification) {
    case 'exclude':
    case 'other':
      return true;
    case 'artwork':
      return Boolean(
        draft.workTitle.trim() ||
          draft.artworkInvNo.trim() ||
          draft.heightStr.trim() ||
          draft.medium.trim() ||
          draft.artworkType.trim(),
      );
    case 'view':
      return Boolean(
        draft.viewKind.trim() ||
          draft.visibleArtworkInvNos.length > 0 ||
          draft.otherVisibleText.trim(),
      );
    default:
      return false;
  }
}

export function countCompleteDrafts(
  cards: readonly IngestCard[],
  drafts: Record<string, CardDraft>,
): number {
  let count = 0;
  for (const card of cards) {
    const draft = drafts[card.cardId];
    if (draft && isCardDraftComplete(draft)) count += 1;
  }
  return count;
}

/** Cards that carry no decision yet — the classify pass cannot be left until this is zero. */
export function countUndecidedCards(
  cards: readonly IngestCard[],
  drafts: Record<string, CardDraft>,
): number {
  let count = 0;
  for (const card of cards) {
    if ((drafts[card.cardId]?.classification ?? 'unassigned') === 'unassigned') count += 1;
  }
  return count;
}

export function isClassifyComplete(
  cards: readonly IngestCard[],
  drafts: Record<string, CardDraft>,
): boolean {
  return cards.length > 0 && countUndecidedCards(cards, drafts) === 0;
}

/**
 * The shot after this one in delivery order, whether or not it has a label already. Shots in the vault
 * are passed over, because nothing on them can change. After the last shot the selection stays where
 * it is, as it does with the arrow keys.
 */
export function nextEditableCardIndex(
  cards: readonly IngestCard[],
  drafts: Readonly<Record<string, CardDraft>>,
  from: number,
): number {
  for (let idx = from + 1; idx < cards.length; idx += 1) {
    if (canEditShot(drafts[cards[idx].cardId])) return idx;
  }
  return from;
}

/** The shots nobody has classified yet and that can still be changed. */
export function remainingToClassify(
  cards: readonly IngestCard[],
  drafts: Readonly<Record<string, CardDraft>>,
): string[] {
  return cards
    .map((card) => card.cardId)
    .filter((cardId) => {
      const draft = drafts[cardId];
      return Boolean(draft) && canEditShot(draft) && draft.classification === 'unassigned';
    });
}

/**
 * Describe order: artworks first, then views, others and rejects — so a view can point at works that
 * already carry a title in this session. Stable within a group; the plan keeps card order.
 */
export function orderCardsForDescribe(
  cards: readonly IngestCard[],
  drafts: Record<string, CardDraft>,
): number[] {
  const ranked: readonly CardDraft['classification'][] = [
    'artwork',
    'view',
    'other',
    'exclude',
    'unassigned',
  ];
  const rank = (cls: CardDraft['classification']): number => ranked.indexOf(cls);
  return cards
    .map((_, idx) => idx)
    .sort((a, b) => {
      const ra = rank(drafts[cards[a].cardId]?.classification ?? 'unassigned');
      const rb = rank(drafts[cards[b].cardId]?.classification ?? 'unassigned');
      return ra === rb ? a - b : ra - rb;
    });
}

/**
 * Where the describe pass lands when there is no restored selection: the first card of the same
 * order the rail shows (artworks, views, others, rejects). A card with no preview keeps its
 * place — the preview's own error surface handles a file that cannot be shown.
 */
export function firstDescribeCardIndex(
  cards: readonly IngestCard[],
  drafts: Record<string, CardDraft>,
): number {
  return orderCardsForDescribe(cards, drafts)[0] ?? 0;
}

/** Group label for the rail heading, or null for a card with no decision yet. */
export function describeGroupLabel(cls: CardDraft['classification']): string | null {
  switch (cls) {
    case 'artwork':
      return 'Artworks';
    case 'view':
      return 'Views';
    case 'other':
      return 'Other';
    case 'exclude':
      return 'Rejected';
    default:
      return null;
  }
}

export function canEditShot(
  draft: Pick<CardDraft, 'committedAt'> | null | undefined,
): boolean {
  return !draft?.committedAt;
}

export function findFirstUncommittedCardIndex(
  cards: readonly IngestCard[],
  drafts: Readonly<Record<string, CardDraft>>,
  order?: readonly number[],
): number {
  const sequence = order ?? orderCardsForDescribe(cards, drafts);
  for (const idx of sequence) {
    const card = cards[idx];
    if (card && canEditShot(drafts[card.cardId])) return idx;
  }
  return sequence[0] ?? 0;
}

export function findFirstIncompleteCardIndex(
  cards: readonly IngestCard[],
  drafts: Record<string, CardDraft>,
): number {
  for (let idx = 0; idx < cards.length; idx += 1) {
    const draft = drafts[cards[idx].cardId];
    if (!draft || !isCardDraftComplete(draft)) return idx;
  }
  return 0;
}

/**
 * Syncs card drafts with updated pre-stage batch defaults without discarding any per-card edits.
 * Only fields not marked in `draft.dirtyFields` pick up new batch defaults.
 */
export function syncDraftsWithBatchDefaults(
  existing: Record<string, CardDraft>,
  cards: readonly IngestCard[],
  defaults: BatchIngestDefaults,
): Record<string, CardDraft> {
  const next: Record<string, CardDraft> = {};
  for (const card of cards) {
    const prev = existing[card.cardId];
    if (!prev) {
      next[card.cardId] = createInitialCardDraft(defaults, card);
      continue;
    }
    const dirty = prev.dirtyFields ?? {};
    const nextCardBranch: CardCaptureBranch =
      defaults.captureType === 'studio'
        ? 'studio'
        : defaults.captureType === 'exhibition'
          ? 'exhibition'
          : prev.cardBranch;
    const nextClassification: IngestClassification =
      defaults.captureType === 'studio' && prev.classification === 'view'
        ? 'artwork'
        : prev.classification;

    const nextDefaultMedia = Array.isArray(defaults.defaultMedia)
      ? deduplicateMultiValues(defaults.defaultMedia)
      : parseMultiValueString(defaults.defaultMedium);
    const nextDefaultMediumParts = mergeMediumParts(
      Array.isArray(defaults.defaultMediumParts) && defaults.defaultMediumParts.length > 0
        ? defaults.defaultMediumParts
        : parseMediumParts(nextDefaultMedia.join('; ')),
    );
    const nextRenderedMedium = renderMediumParts(nextDefaultMediumParts);
    const nextDefaultTypes = Array.isArray(defaults.defaultTypes)
      ? deduplicateMultiValues(defaults.defaultTypes)
          .map((t) => normalizeArtworkTypeValue(t))
          .filter(Boolean)
      : [];

    const synced: CardDraft = {
      ...prev,
      cardBranch: nextCardBranch,
      classification: nextClassification,
      year: dirty.year ? prev.year : (defaults.year ?? ''),
      medium: dirty.medium ? prev.medium : nextRenderedMedium,
      media: dirty.medium ? prev.media : nextRenderedMedium ? [nextRenderedMedium] : [],
      mediumParts: dirty.medium ? prev.mediumParts : nextDefaultMediumParts,
      artworkType: dirty.artworkTypes ? prev.artworkType : (nextDefaultTypes[0] ?? ''),
      artworkTypes: dirty.artworkTypes ? prev.artworkTypes : nextDefaultTypes,
      photographer: dirty.photographer ? prev.photographer : (defaults.photographer ?? ''),
      credit: dirty.credit ? prev.credit : (defaults.credit ?? ''),
      eventName: dirty.eventName ? prev.eventName : (defaults.eventName ?? ''),
      venue: dirty.venue ? prev.venue : (defaults.venue ?? ''),
      city: dirty.city ? prev.city : (defaults.city ?? ''),
      country: dirty.country ? prev.country : (defaults.country ?? ''),
      countryCode: dirty.countryCode ? prev.countryCode : (defaults.countryCode ?? null),
      curator: dirty.curator ? prev.curator : personNames(defaults.curator),
    };
    next[card.cardId] = syncEventFieldsWithFile(synced, cardEmbeddedFields(card), defaults);
  }
  return next;
}

export function updateCardDraft(
  drafts: Record<string, CardDraft>,
  cardId: string,
  patch: Partial<CardDraft>,
  markDirtyKeys: readonly BatchOverrideKey[] = [],
): Record<string, CardDraft> {
  const current = drafts[cardId];
  if (!current) return drafts;
  const nextDirty = { ...current.dirtyFields };
  for (const key of markDirtyKeys) {
    nextDirty[key] = true;
  }
  return {
    ...drafts,
    [cardId]: {
      ...current,
      ...patch,
      dirtyFields: nextDirty,
    },
  };
}

/** TEKA judged this shot's label from the picture and nobody has chosen one since. */
export function isAutoJudged(draft: CardDraft | undefined): boolean {
  return (
    Boolean(draft?.autofilledFields?.classification) &&
    (draft?.classification === 'artwork' || draft?.classification === 'view')
  );
}

/** Sets or clears the mark behind `isAutoJudged`; it is saved and undone with the other fields' marks. */
export function withAutoJudged(draft: CardDraft, auto: boolean): CardDraft {
  if (Boolean(draft.autofilledFields?.classification) === auto) return draft;
  const autofilledFields = { ...(draft.autofilledFields ?? {}) };
  if (auto) autofilledFields.classification = true;
  else delete autofilledFields.classification;
  return { ...draft, autofilledFields };
}

/**
 * One classification on one draft, with what follows from it. A missing draft changes nothing. Unless
 * `auto` is set this is a person's choice, which ends the automatic mark even when the label is the same.
 */
export function classifyCardDraft(
  drafts: Record<string, CardDraft>,
  card: IngestCard | undefined,
  cardId: string,
  classification: IngestClassification,
  captureType: BatchIngestDefaults['captureType'],
  auto = false,
): Record<string, CardDraft> {
  const next = updateCardDraft(drafts, cardId, {
    classification,
    ...(classification === 'view' && captureType === 'mixed'
      ? { cardBranch: 'exhibition' as CardCaptureBranch }
      : {}),
  });
  if (!next[cardId]) return next;
  return { ...next, [cardId]: withAutoJudged(prefillViewWorks(next[cardId], card), auto) };
}

/**
 * Pre-selects suggested classifications. Only shots that are still undecided and not in the vault take
 * one, so a decision made while the pictures were being looked at stays. `applied` lists what changed.
 */
export function applyShotSuggestions(
  drafts: Record<string, CardDraft>,
  cards: readonly IngestCard[],
  suggestions: readonly ImportShotSuggestion[],
  captureType: BatchIngestDefaults['captureType'],
): { drafts: Record<string, CardDraft>; applied: ImportShotSuggestion[] } {
  const applied: ImportShotSuggestion[] = [];
  if (captureType === 'studio') return { drafts, applied };
  const open = new Set(remainingToClassify(cards, drafts));
  let next = drafts;
  for (const suggestion of suggestions) {
    const { cardId, classification } = suggestion;
    if (!open.has(cardId) || (classification !== 'artwork' && classification !== 'view')) continue;
    const card = cards.find((entry) => entry.cardId === cardId);
    next = classifyCardDraft(next, card, cardId, classification, captureType, true);
    applied.push(suggestion);
  }
  return { drafts: next, applied };
}

export function applyCandidateToDraft(draft: CardDraft, candidate: TitleCandidate): CardDraft {
  const hasKnownDims =
    candidate.heightCm != null ||
    candidate.widthCm != null ||
    Boolean(candidate.dimensionsRaw?.trim());
  const fallbackDims =
    candidate.heightCm == null && candidate.widthCm == null
      ? parseDimensionsRawFallback(candidate.dimensionsRaw)
      : { heightStr: '', widthStr: '', depthStr: '' };
  const candidateParts = resolveEntryMediumParts(candidate);
  const candidateTypes = resolveEntryTypes(candidate);

  const nextYear = candidate.year?.trim()
    ? candidate.year
    : draft.dirtyFields.year
      ? draft.year
      : '';
  const nextMediumParts =
    candidateParts.length > 0
      ? candidateParts
      : draft.dirtyFields.medium
        ? draft.mediumParts
        : [];
  const nextRenderedMedium = renderMediumParts(nextMediumParts);
  const nextTypes =
    candidateTypes.length > 0
      ? candidateTypes
      : draft.dirtyFields.artworkTypes
        ? draft.artworkTypes
        : [];

  return {
    ...draft,
    artworkInvNo: candidate.invNo,
    workTitle: candidate.title,
    year: nextYear,
    heightStr:
      candidate.heightCm != null
        ? String(candidate.heightCm)
        : hasKnownDims
          ? fallbackDims.heightStr
          : '',
    widthStr:
      candidate.widthCm != null
        ? String(candidate.widthCm)
        : hasKnownDims
          ? fallbackDims.widthStr
          : '',
    depthStr:
      candidate.depthCm != null
        ? String(candidate.depthCm)
        : hasKnownDims
          ? fallbackDims.depthStr
          : '',
    medium: nextRenderedMedium,
    media: nextRenderedMedium ? [nextRenderedMedium] : [],
    mediumParts: nextMediumParts,
    artworkType: nextTypes[0] ?? '',
    artworkTypes: nextTypes,
    dirtyFields: {
      ...draft.dirtyFields,
      year: true,
      medium: true,
      artworkTypes: true,
    },
    autofilledFields: {
      ...(draft.autofilledFields ?? {}),
      workTitle: true,
      ...(candidate.year?.trim() ? { year: true } : {}),
      ...(candidate.heightCm != null || hasKnownDims ? { heightStr: true, widthStr: true } : {}),
      ...(candidate.depthCm != null ? { depthStr: true } : {}),
    },
    autofilledChips: {
      ...(draft.autofilledChips ?? {}),
      media: nextMediumParts.map((p) => (p.role === 'support' ? `on ${p.text}` : p.text)),
      artworkTypes: candidateTypes,
    },
  };
}

/**
 * The session's own artworks, rebuilt from the describe patches persisted in `session.json`.
 *
 * A work described in one shot is referenced by `invNo` from another — a view's "Works Visible"
 * carries `visibleArtworkInvNos` — and that reference must resolve in the main process, after a
 * reload, without the wizard's React state. `buildIngestItemDecisions` drops every `invNo` it has no
 * candidate for, which is how a view came to be archived with "Works Visible (0)".
 */
export function sessionArtworksFromDrafts(
  drafts: Readonly<Record<string, CardDraft>>,
  defaults: BatchIngestDefaults,
): ArtworkObjectEntry[] {
  const out: ArtworkObjectEntry[] = [];
  const seen = new Set<string>();
  const creator = defaults.artistName?.trim() || null;
  for (const draft of Object.values(drafts)) {
    if (draft.classification === 'view' || draft.classification === 'other') continue;
    const invNo = sanitizePersistedInvNo(draft.artworkInvNo);
    const title = draft.workTitle.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!invNo || !title || seen.has(invNo)) continue;
    seen.add(invNo);
    const heightCm = parseNumOrNull(draft.heightStr);
    const widthCm = parseNumOrNull(draft.widthStr);
    const depthCm = parseNumOrNull(draft.depthStr);
    out.push({
      invNo,
      title,
      ...(draft.titleSecondary?.trim()
        ? {
            titleSecondary: draft.titleSecondary.trim(),
            ...(draft.titleSecondaryLang ? { titleSecondaryLang: draft.titleSecondaryLang } : {}),
          }
        : {}),
      creator,
      creators: creator ? [creator] : [],
      year: draft.year.trim() || null,
      medium: draft.media[0] ?? null,
      media: draft.media,
      mediumParts: draft.mediumParts,
      artworkType: draft.artworkTypes[0] ?? null,
      artworkTypes: draft.artworkTypes,
      heightCm,
      widthCm,
      depthCm,
      dimensionsRaw: formatDimensionsRaw(heightCm, widthCm, depthCm),
      copyright:
        resolveCopyrightTemplate(defaults.defaultCopyright ?? '', {
          artistName: defaults.artistName,
          artworkYear: draft.year,
          eventYear: defaults.openingDate,
        }).trim() || null,
    });
  }
  // Second pass, over every shot: works a view created by title alone. A described artwork with the
  // same id was added above and wins.
  for (const draft of Object.values(drafts)) {
    for (const work of draft.createdWorks ?? []) {
      if (!work.invNo || !work.title?.trim() || seen.has(work.invNo)) continue;
      seen.add(work.invNo);
      out.push(work);
    }
  }
  return out;
}

/** `rename`: correct in place. `ask`: other shots use the work too. `new`: a second work. */
export type TitleCorrection = 'rename' | 'ask' | 'new';

/** A shot uses a work it links, shows in a view, or (unlinked) names by its exact title. */
function draftUsesWork(draft: CardDraft, work: ArtworkObjectEntry): boolean {
  if (draft.classification === 'view') return draft.visibleArtworkInvNos.includes(work.invNo);
  if (draft.classification !== 'artwork') return false;
  if (draft.artworkInvNo) return draft.artworkInvNo === work.invNo;
  return Boolean(findExactTitleMatch(draft.workTitle, [{ ...work, source: 'session' }]));
}

/**
 * What a new title means for the work the shot was linked to. Only the matcher's typo tier counts
 * as a near-miss, tried both ways because a dropped or an added letter is containment in one.
 * Archived works (in the archive, or on a committed shot) are never renamed from Import.
 */
export function planTitleCorrection(input: {
  drafts: Readonly<Record<string, CardDraft>>;
  cardId: string;
  linkedInvNo: string;
  title: string;
  sessionWorks: readonly ArtworkObjectEntry[];
  archiveArtworks: readonly Pick<ArtworkSummary, 'artworkInvNo'>[];
}): TitleCorrection {
  const { drafts, cardId, linkedInvNo, title } = input;
  const work = input.sessionWorks.find((w) => w.invNo === linkedInvNo);
  if (!work || input.archiveArtworks.some((a) => a.artworkInvNo === linkedInvNo)) return 'new';

  const isSimilar = (query: string, candidateTitle: string) =>
    matchTitleCandidates(query, [{ ...work, title: candidateTitle, source: 'session' }])[0]?.tier ===
    'similar';
  if (!isSimilar(title, work.title) && !isSimilar(work.title, title)) return 'new';

  const users = Object.entries(drafts).filter(
    ([id, draft]) => id !== cardId && draftUsesWork(draft, work),
  );
  if (users.some(([, draft]) => !canEditShot(draft))) return 'new';
  return users.length > 0 ? 'ask' : 'rename';
}

/**
 * Renames one session work on the work itself and every shot that uses it; the inventory number
 * and all other facts stay. `cardId` is the retitled shot, which is linked again.
 */
export function renameSessionWork(input: {
  drafts: Readonly<Record<string, CardDraft>>;
  sessionWorks: readonly ArtworkObjectEntry[];
  cardId: string;
  invNo: string;
  title: string;
}): { drafts: Record<string, CardDraft>; sessionWorks: ArtworkObjectEntry[] } {
  const { cardId, invNo, title } = input;
  const work = input.sessionWorks.find((w) => w.invNo === invNo);
  const retitle = (w: ArtworkObjectEntry) => (w.invNo === invNo ? { ...w, title } : w);
  const drafts: Record<string, CardDraft> = {};
  for (const [id, draft] of Object.entries(input.drafts)) {
    let next = draft;
    if (canEditShot(draft)) {
      const linked =
        id === cardId ||
        (work !== undefined && draft.classification === 'artwork' && draftUsesWork(draft, work));
      if (linked) next = { ...next, artworkInvNo: invNo, workTitle: title };
      if (next.createdWorks?.some((w) => w.invNo === invNo)) {
        next = { ...next, createdWorks: next.createdWorks.map(retitle) };
      }
    }
    drafts[id] = next;
  }
  return { drafts, sessionWorks: input.sessionWorks.map(retitle) };
}

export function buildTitleCandidates(
  sessionWorks: readonly ArtworkObjectEntry[],
  archiveArtworks: readonly ArtworkSummary[],
): TitleCandidate[] {
  const seenInv = new Set<string>();
  const out: TitleCandidate[] = [];
  // Session works most recent first so a title typed minutes ago ranks at the top
  for (let i = sessionWorks.length - 1; i >= 0; i--) {
    const w = sessionWorks[i];
    if (!w.title?.trim() || seenInv.has(w.invNo)) continue;
    seenInv.add(w.invNo);
    out.push({ ...w, source: 'session' });
  }
  for (const a of archiveArtworks) {
    if (!a.title?.trim() || seenInv.has(a.artworkInvNo)) continue;
    seenInv.add(a.artworkInvNo);
    out.push({
      invNo: a.artworkInvNo,
      title: a.title,
      creator: a.creator,
      ...(a.creators && a.creators.length > 0 ? { creators: a.creators } : {}),
      year: a.year,
      medium: a.medium,
      media: a.media,
      mediumParts: a.mediumParts,
      artworkType: a.artworkType ?? null,
      artworkTypes: a.artworkTypes,
      heightCm: a.heightCm,
      widthCm: a.widthCm,
      depthCm: a.depthCm,
      dimensionsRaw: a.dimensionsRaw,
      copyright: a.copyright,
      source: 'archive',
    });
  }
  return out;
}

function sanitizePersistedInvNo(invNo: string): string {
  // Archive heuristic artworks use `<folder>::<title>` synthetic keys; never write those as AOSourceInvNo.
  if (!invNo || invNo.includes('::')) return '';
  return invNo.trim();
}

/** The notice the import writes for a shot: its own when it has one, otherwise the default, filled in. */
export function draftCopyright(
  draft: CardDraft,
  defaults: BatchIngestDefaults,
  card?: IngestCard | null,
  work?: { copyright?: string | null } | null,
): string {
  if (draft.dirtyFields?.copyright) return draft.copyright ?? '';
  const notice = (value: string | null | undefined): string =>
    isDefaultUserDisplayName(value) ? '' : (value?.trim() ?? '');
  const isArtwork = draft.classification === 'artwork';
  const template = (isArtwork && notice(work?.copyright)) || notice(defaults.defaultCopyright);
  return resolveCopyrightTemplate(template, {
    artistName: defaults.artistName,
    artworkYear: isArtwork ? draft.year : null,
    eventYear:
      defaults.openingDate || (!isArtwork && draft.eventName?.trim() ? defaults.year : null),
    exifYear: card?.files.map((file) => file.capturedAtIso).find((iso) => Boolean(iso)) ?? null,
  }).trim();
}

/**
 * Fields whose change can be repeated on every other shot: who made the photo and who organised the
 * event usually hold for a whole delivery. Title, year, size, medium and notes belong to one work or
 * one photo; the event's name, place and texts are set once in the first step and name shared folders.
 */
export const SESSION_WIDE_FIELDS = ['photographer', 'credit', 'copyright', 'curator'] as const;
export type SessionWideField = (typeof SESSION_WIDE_FIELDS)[number];

function sessionWideValue(draft: CardDraft, field: SessionWideField): string {
  return field === 'curator' ? personNames(draft.curator).join('\n') : (draft[field] ?? '').trim();
}

/** The other shots a change would reach: not archived yet, not rejected, and holding another value. */
export function otherShotsToChange(
  drafts: Readonly<Record<string, CardDraft>>,
  sourceCardId: string,
  field: SessionWideField,
): string[] {
  const source = drafts[sourceCardId];
  if (!source) return [];
  const value = sessionWideValue(source, field);
  return Object.entries(drafts)
    .filter(([cardId, draft]) => {
      if (cardId === sourceCardId || !canEditShot(draft) || draft.classification === 'exclude') {
        return false;
      }
      // An unedited notice is the import's default, which the draft itself does not hold.
      if (field === 'copyright' && !draft.dirtyFields?.copyright) return true;
      return sessionWideValue(draft, field) !== value;
    })
    .map(([cardId]) => cardId);
}

/**
 * Repeats one shot's value on every other shot of the session. `creditFor` recomputes the credit line
 * of a shot whose photographer changed and whose credit nobody decided.
 */
export function applyFieldToOtherShots(
  drafts: Readonly<Record<string, CardDraft>>,
  sourceCardId: string,
  field: SessionWideField,
  creditFor?: (draft: CardDraft) => string,
): Record<string, CardDraft> {
  const next: Record<string, CardDraft> = { ...drafts };
  const source = drafts[sourceCardId];
  if (!source) return next;
  for (const cardId of otherShotsToChange(drafts, sourceCardId, field)) {
    const draft = drafts[cardId];
    const autofilledFields = { ...(draft.autofilledFields ?? {}) };
    delete autofilledFields[field];
    const changed: CardDraft = {
      ...draft,
      [field]: field === 'curator' ? personNames(source.curator) : (source[field] ?? ''),
      dirtyFields: { ...draft.dirtyFields, [field]: true },
      autofilledFields,
    };
    next[cardId] =
      field === 'photographer' && creditFor && !draft.dirtyFields?.credit
        ? { ...changed, credit: creditFor(changed) }
        : changed;
  }
  return next;
}

export function buildIngestItemDecisions(
  cards: readonly IngestCard[],
  drafts: Record<string, CardDraft>,
  allCandidates: readonly TitleCandidate[],
  defaults: BatchIngestDefaults,
): IngestItemDecision[] {
  const candidateByInv = new Map(allCandidates.map((c) => [c.invNo, c]));
  // Works a file names without a number. They must not hide a numbered work with the same title.
  const unnumberedWorks = allCandidates.filter((c) => isFileWorkKey(c.invNo));
  const workingCandidates = allCandidates.filter((c) => !isFileWorkKey(c.invNo));
  const untitledWord = (defaults.untitledWord?.trim() || DEFAULT_UNTITLED_WORD).toLowerCase();
  /**
   * The number a visible work without one takes from a work of this import, which the planner may not
   * have seen yet. Blank leaves it to the planner: it matches the archive, or gives a new number.
   */
  const sessionNumberFor = (work: ArtworkObjectEntry): string => {
    // The untitled word is a placeholder; two untitled works are never the same one (D-104).
    if (work.title.trim().toLowerCase() === untitledWord) return '';
    const match = findArtworkByTitleAndYear(work.title, work.year, workingCandidates);
    return match?.source === 'session' ? sanitizePersistedInvNo(match.invNo) : '';
  };

  return cards.map((card) => {
    const d = drafts[card.cardId] ?? createInitialCardDraft(defaults, card);
    const cleanImageVariant = d.imageVariant.trim() || null;
    const cleanShotNote = d.shotNote.trim() || null;
    const embedded = cardEmbeddedFields(card);
    // `null` removes what the file carries; when it carries nothing there is nothing to say.
    const imageVariantField =
      cleanImageVariant || embedded?.imageVariant ? { imageVariant: cleanImageVariant } : {};
    const shotNoteField = cleanShotNote || embedded?.shotNote ? { shotNote: cleanShotNote } : {};
    const captureYear =
      card.files.map((f) => f.capturedAtIso).find((iso) => Boolean(iso)) ?? null;

    const dirty = d.dirtyFields ?? {};
    // The import writes what the form shows, so a shown name that is not the batch's own is sent too.
    const isShown = (value: string, batchValue: string | undefined): boolean =>
      Boolean(value.trim()) && value.trim() !== (batchValue ?? '').trim();
    const overrideFields: Partial<IngestItemDecision> = {
      ...(dirty.photographer || isShown(d.photographer, defaults.photographer)
        ? { photographer: d.photographer }
        : {}),
      ...(dirty.credit || isShown(d.credit, defaults.credit) ? { credit: d.credit } : {}),
      ...(dirty.copyright ? { copyright: d.copyright ?? '' } : {}),
      ...(dirty.eventName ? { eventName: d.eventName } : {}),
      ...(dirty.venue ? { venue: d.venue } : {}),
      ...(dirty.city ? { city: d.city } : {}),
      ...(dirty.country ? { country: d.country } : {}),
      ...(dirty.countryCode ? { countryCode: d.countryCode } : {}),
      ...(dirty.curator ? { curator: personNames(d.curator) } : {}),
      ...(d.exhibitionTextAuthor !== undefined
        ? { exhibitionTextAuthor: personNames(d.exhibitionTextAuthor) }
        : {}),
      ...(embedded?.pressReleaseAuthor &&
      (d.cardBranch === 'studio' || !defaults.pressReleaseAuthor?.trim())
        ? { pressReleaseAuthor: embedded.pressReleaseAuthor }
        : {}),
    };
    // The file's own event keeps the dates and kind it was delivered with, not the import's.
    if (embedded?.event && dirty.eventName && d.eventName.trim() === embedded.event.title) {
      const { eventYear, openingDate, closingDate, eventKind, showKind, eventParticipants } =
        embedded.event;
      Object.assign(overrideFields, {
        ...(eventYear ? { eventYear } : {}),
        // Blank, not absent: the import's own dates belong to its own event.
        openingDate: openingDate ?? '',
        closingDate: closingDate ?? '',
        ...(eventKind ? { eventKind } : {}),
        ...(showKind ? { showKind } : {}),
        ...(eventParticipants ? { eventParticipants } : {}),
      });
    }

    if (d.classification === 'exclude' || d.classification === 'unassigned') {
      return {
        cardId: card.cardId,
        classification: d.classification,
        cardBranch: d.cardBranch,
      };
    }

    if (d.classification === 'other') {
      return {
        cardId: card.cardId,
        classification: 'other',
        cardBranch: defaults.captureType === 'mixed' ? d.cardBranch : undefined,
        destinations: d.destinations,
        captionExtra: d.captionExtra.trim() || undefined,
        ...shotNoteField,
        ...overrideFields,
      };
    }

    if (d.classification === 'view') {
      const visibleList: ArtworkObjectEntry[] = d.visibleArtworkInvNos
        .map((id) => candidateByInv.get(id))
        .filter((w): w is TitleCandidate => Boolean(w))
        .map((w) => ({
          invNo: isFileWorkKey(w.invNo) ? sessionNumberFor(w) : sanitizePersistedInvNo(w.invNo),
          title: w.title,
          creator: w.creator,
          ...(w.creators && w.creators.length > 0 ? { creators: w.creators } : {}),
          year: w.year,
          medium: w.medium,
          media: w.media,
          mediumParts: w.mediumParts,
          heightCm: w.heightCm,
          widthCm: w.widthCm,
          depthCm: w.depthCm,
          dimensionsRaw: w.dimensionsRaw,
          copyright: w.copyright,
        }));

      if (d.otherVisibleText.trim()) {
        for (const line of d.otherVisibleText.split(',')) {
          const clean = line.trim();
          if (!clean) continue;
          visibleList.push({
            invNo: '',
            title: clean,
            creator: null,
            year: null,
            medium: null,
            media: [],
            mediumParts: [],
            artworkType: null,
            artworkTypes: [],
            heightCm: null,
            widthCm: null,
            depthCm: null,
            dimensionsRaw: null,
            copyright: null,
          });
        }
      }

      return {
        cardId: card.cardId,
        classification: 'view',
        cardBranch: defaults.captureType === 'mixed' ? d.cardBranch : undefined,
        viewKind: d.viewKind.trim() || 'install',
        visibleArtworks: visibleList,
        destinations: d.destinations,
        captionExtra: d.captionExtra.trim() || undefined,
        ...imageVariantField,
        ...shotNoteField,
        ...(defaults.eventParticipants !== undefined
          ? {
              eventParticipants: defaults.eventParticipants,
              showKind: deriveEventComposition(defaults.eventParticipants),
            }
          : {}),
        ...overrideFields,
      };
    }

    // classification === 'artwork'
    const mediumParts = mergeMediumParts(
      dirty.medium
        ? d.mediumParts
        : d.mediumParts && d.mediumParts.length > 0
          ? d.mediumParts
          : parseMediumParts(
              d.medium.trim() ||
                (Array.isArray(defaults.defaultMediumParts) && defaults.defaultMediumParts.length > 0
                  ? renderMediumParts(defaults.defaultMediumParts)
                  : Array.isArray(defaults.defaultMedia)
                    ? defaults.defaultMedia.join('; ')
                    : defaults.defaultMedium) ||
                '',
            ),
    );
    const renderedMedium = renderMediumParts(mediumParts);
    const mediaList = renderedMedium ? [renderedMedium] : [];
    const typesList = dirty.artworkTypes
      ? deduplicateMultiValues(d.artworkTypes).map((t) => normalizeArtworkTypeValue(t)).filter(Boolean)
      : d.artworkTypes && d.artworkTypes.length > 0
        ? deduplicateMultiValues(d.artworkTypes).map((t) => normalizeArtworkTypeValue(t)).filter(Boolean)
        : d.artworkType.trim()
          ? parseMultiValueString(d.artworkType).map((t) => normalizeArtworkTypeValue(t)).filter(Boolean)
          : Array.isArray(defaults.defaultTypes)
            ? deduplicateMultiValues(defaults.defaultTypes).map((t) => normalizeArtworkTypeValue(t)).filter(Boolean)
            : [];

    // P-6 slice 2: the work facts come from the one WorkDraft conversion — the title rule
    // (empty = untitled = null) and the dimension parsing live in exactly one place.
    const workDraft = cardDraftToWorkDraft(d);
    const h = workDraft.heightCm;
    const w = workDraft.widthCm;
    const depth = workDraft.depthCm;
    const dimsRaw = workDraft.dimensionsRaw;
    const cleanTitle = d.workTitle.normalize('NFC').replace(/\s+/g, ' ').trim();
    const yearVal = dirty.year
      ? d.year.trim() || null
      : d.year.trim() || defaults.year?.trim() || null;
    const mediumVal = renderedMedium || null;
    const artworkTypeVal = typesList[0] ?? null;

    // A blank second title with its language is a deliberate clear; without a language nobody decided.
    const secondTitle = (d.titleSecondary ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();

    let artwork: ArtworkObjectEntry | undefined;
    if (cleanTitle || h != null || w != null || mediumVal || artworkTypeVal || yearVal) {
      let resolvedInvNo = sanitizePersistedInvNo(d.artworkInvNo);
      let resolvedTitle = cleanTitle;
      let resolvedCreator = defaults.artistName?.trim() || null;
      let resolvedCreators: string[] = [];
      let resolvedCopyright =
        resolveCopyrightTemplate(defaults.defaultCopyright ?? '', {
          artistName: defaults.artistName,
          artworkYear: yearVal,
          eventYear: defaults.openingDate,
          exifYear: captureYear,
        }).trim() || null;

      if (cleanTitle) {
        // A view may be planned with this work before the work itself. Without a number here the
        // planner matches both by title and year, instead of giving the work a second number.
        const namedInView =
          resolvedInvNo || findArtworkByTitleAndYear(cleanTitle, yearVal, workingCandidates)
            ? null
            : findArtworkByTitleAndYear(cleanTitle, yearVal, unnumberedWorks);
        const candidates = namedInView ? [namedInView] : workingCandidates;
        const res = resolveTitleSubmission(cleanTitle, candidates, (title) => {
          const newInv = `TK-${(yearVal || '26').slice(-2)}-${Date.now().toString(36).toUpperCase()}-${workingCandidates.length + 1}`;
          return {
            invNo: newInv,
            title,
            creator: defaults.artistName?.trim() || null,
            year: yearVal,
            medium: mediumVal,
            media: mediaList,
            mediumParts,
            artworkType: artworkTypeVal,
            artworkTypes: typesList,
            heightCm: h,
            widthCm: w,
            depthCm: depth,
            dimensionsRaw: dimsRaw,
            copyright: resolvedCopyright,
          };
        });
        if (res.kind === 'existing') {
          resolvedInvNo = sanitizePersistedInvNo(res.candidate.invNo);
          resolvedTitle = res.candidate.title;
          resolvedCreator = res.candidate.creator ?? resolvedCreator;
          // D-106 / R-02: a matched artwork hands its full creator list to the work being ingested.
          if (res.candidate.creators && res.candidate.creators.length > 0) {
            resolvedCreators = res.candidate.creators;
          } else if (res.candidate.creator && resolvedCreators.length === 0) {
            resolvedCreators = [res.candidate.creator];
          }
          resolvedCopyright = res.candidate.copyright ?? resolvedCopyright;
        } else if (res.kind === 'created') {
          resolvedInvNo = res.artwork.invNo;
          workingCandidates.push({ ...res.artwork, source: 'session' });
        }
      }

      artwork = {
        invNo: resolvedInvNo,
        title: resolvedTitle,
        ...(secondTitle || d.titleSecondaryLang
          ? {
              titleSecondary: secondTitle,
              ...(d.titleSecondaryLang ? { titleSecondaryLang: d.titleSecondaryLang } : {}),
            }
          : {}),
        creators: resolvedCreators.length > 0 ? resolvedCreators : resolvedCreator ? [resolvedCreator] : [],
        creator: resolvedCreator,
        year: yearVal,
        medium: mediumVal,
        media: mediaList,
        mediumParts,
        artworkType: artworkTypeVal,
        artworkTypes: typesList,
        heightCm: h,
        widthCm: w,
        depthCm: depth,
        dimensionsRaw: dimsRaw,
        copyright: resolvedCopyright,
      };
    }

    return {
      cardId: card.cardId,
      classification: 'artwork',
      cardBranch: defaults.captureType === 'mixed' ? d.cardBranch : undefined,
      artwork,
      shotVariant: d.shotVariant || 'wall',
      ...imageVariantField,
      ...shotNoteField,
      destinations: d.destinations,
      captionExtra: d.captionExtra.trim() || undefined,
      ...(defaults.eventParticipants !== undefined
        ? {
            eventParticipants: defaults.eventParticipants,
            showKind: deriveEventComposition(defaults.eventParticipants),
          }
        : {}),
      ...overrideFields,
    };
  });
}

/**
 * Returns true if a stack in the vault is missing essential descriptive metadata
 * (dimensions or a work/event title) and should be surfaced by Describe's "Needs metadata" chip.
 */
export function stackNeedsMetadata(
  stack: ImageStack,
  requiredFields: readonly string[] = DEFAULT_REQUIRED_FIELDS,
): boolean {
  return getMissingRequiredFieldsForStack(stack, requiredFields).length > 0;
}
