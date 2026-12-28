import type { CardDraft } from './ingest-draft';
import { mediumPartLabel, renderMediumParts } from './medium-parts';
import { personNames } from './person-names';
import type {
  ArtworkObjectEntry,
  BatchIngestDefaults,
  EmbeddedFileFields,
  IngestCard,
  IngestClassification,
} from './types';

const FILE_WORK_PREFIX = 'file::';

/**
 * A visible work the file names without an inventory number is held in the form under its title and
 * year. The key never reaches a file: planning matches the work or gives it a number.
 */
function fileWorkKey(work: Pick<ArtworkObjectEntry, 'title' | 'year'>): string {
  return `${FILE_WORK_PREFIX}${work.title}::${work.year ?? ''}`;
}

export function isFileWorkKey(invNo: string): boolean {
  return invNo.startsWith(FILE_WORK_PREFIX);
}

/**
 * S6-13: what a delivered file already says is shown in the import form, never replaced out of sight.
 * This module is the one place that decides which value a field starts with:
 *
 * - Facts about the photo or the work (photographer, credit, copyright, title, year, size, medium,
 *   type, notes, variant): the file wins over the import's defaults.
 * - Facts about the event (name, place, curators, text authors): the event described in the first step
 *   wins, because it names the folder all its photos share; the file fills in only what that step left
 *   empty. A studio shot has no such event, so there the file always wins.
 */

const ROLE_ORDER = ['master', 'web', 'other'];

/** One file's fields; for a shot classified as a view, its works list counts without a view tag too. */
function fieldsOfFile(
  embedded: EmbeddedFileFields,
  classification: IngestClassification | undefined,
): EmbeddedFileFields {
  const { asView, ...fields } = embedded;
  if (classification !== 'view' || !asView) return fields;
  const described = asView.visibleWorks?.find((work) => work.title === fields.workTitle);
  if (described) {
    // Without a view tag the first listed work was read as the shot's own; these facts are that work's.
    delete fields.workTitle;
    delete fields.year;
    delete fields.dimensions;
    if (described.medium) delete fields.mediumParts;
  }
  return { ...fields, ...asView };
}

/**
 * The card's files read as one: the master first, then the web image; the first value found is used.
 * An EXIF value counts only when none of the files has the field in XMP or IPTC.
 */
export function cardEmbeddedFields(
  card: IngestCard | null | undefined,
  classification?: IngestClassification,
): EmbeddedFileFields | null {
  const rank = (role: string): number => {
    const index = ROLE_ORDER.indexOf(role);
    return index < 0 ? ROLE_ORDER.length : index;
  };
  const sources = [...(card?.files ?? [])]
    .filter((file) => file.embedded)
    .sort((a, b) => rank(a.imageRole) - rank(b.imageRole));
  if (sources.length === 0) return null;
  // Later spreads win, so the least important file goes first.
  const { exif, ...fields } = sources.reduceRight<EmbeddedFileFields>((merged, file) => {
    const own = fieldsOfFile(file.embedded ?? {}, classification);
    return { ...merged, ...own, exif: { ...merged.exif, ...own.exif } };
  }, {});
  const fromExif: NonNullable<EmbeddedFileFields['exif']> = {};
  for (const key of ['photographer', 'copyright'] as const) {
    const value = exif?.[key];
    if (value && !fields[key]) fromExif[key] = value;
  }
  return Object.keys(fromExif).length > 0 ? { ...fields, ...fromExif, exif: fromExif } : fields;
}

function withVisibleWorks(draft: CardDraft, fileWorks: readonly ArtworkObjectEntry[]): CardDraft {
  const works = new Map<string, ArtworkObjectEntry>();
  for (const work of fileWorks) {
    const invNo = work.invNo || fileWorkKey(work);
    if (!works.has(invNo)) works.set(invNo, { ...work, invNo });
  }
  const created = (draft.createdWorks ?? []).filter((work) => !works.has(work.invNo));
  return {
    ...draft,
    visibleArtworkInvNos: [...works.keys()],
    createdWorks: [...created, ...works.values()],
  };
}

/**
 * A shot classified as a view starts with the works its file lists, also when the file has lost its
 * view tag. Done once per shot, so a list the user emptied stays empty.
 */
export function prefillViewWorks(draft: CardDraft, card: IngestCard | null | undefined): CardDraft {
  if (draft.classification !== 'view' || draft.committedAt) return draft;
  if (draft.autofilledFields?.visibleWorks) return draft;
  // A file with its view tag filled the draft when the draft was made.
  if (cardEmbeddedFields(card)?.visibleWorks) return draft;
  const works = cardEmbeddedFields(card, 'view')?.visibleWorks;
  if (!works) return draft;
  const next = draft.visibleArtworkInvNos.length > 0 ? draft : withVisibleWorks(draft, works);
  return { ...next, autofilledFields: { ...next.autofilledFields, visibleWorks: true } };
}

/**
 * Fills a draft from the file. `fresh` is a draft nobody has edited; otherwise (an import saved before
 * the form was prefilled) only fields the user did not touch are filled.
 */
export function prefillDraftFromFile(
  draft: CardDraft,
  embedded: EmbeddedFileFields | null,
  defaults: BatchIngestDefaults,
  fresh: boolean,
): CardDraft {
  if (!embedded || draft.committedAt) return draft;
  const dirty = { ...(draft.dirtyFields ?? {}) };
  const auto: Record<string, boolean> = { ...(draft.autofilledFields ?? {}) };
  const chips = { ...(draft.autofilledChips ?? {}) };
  let next: CardDraft = { ...draft };

  for (const key of ['photographer', 'credit', 'copyright', 'year'] as const) {
    const value = embedded[key];
    if (!value || dirty[key]) continue;
    next[key] = value;
    dirty[key] = true;
    auto[key] = true;
  }
  if (embedded.mediumParts && !dirty.medium) {
    const rendered = renderMediumParts(embedded.mediumParts);
    next.mediumParts = embedded.mediumParts;
    next.medium = rendered;
    next.media = rendered ? [rendered] : [];
    chips.media = embedded.mediumParts.map((part) => mediumPartLabel(part));
    dirty.medium = true;
  }
  if (embedded.artworkTypes && !dirty.artworkTypes) {
    next.artworkTypes = embedded.artworkTypes;
    next.artworkType = embedded.artworkTypes[0] ?? '';
    chips.artworkTypes = embedded.artworkTypes;
    dirty.artworkTypes = true;
  }
  if (embedded.workTitle && !next.workTitle.trim() && !next.artworkInvNo) {
    next.workTitle = embedded.workTitle;
    auto.workTitle = true;
  }
  // A language on the draft means the title was decided, a blank one included.
  if (embedded.titleSecondary && !next.titleSecondary?.trim() && !next.titleSecondaryLang) {
    next.titleSecondary = embedded.titleSecondary;
    next.titleSecondaryLang = embedded.titleSecondaryLang ?? null;
    auto.titleSecondary = true;
  }
  if (embedded.dimensions && !next.heightStr && !next.widthStr && !next.depthStr) {
    const { heightCm, widthCm, depthCm } = embedded.dimensions;
    next.heightStr = String(heightCm);
    next.widthStr = String(widthCm);
    next.depthStr = depthCm === null ? '' : String(depthCm);
    auto.heightStr = true;
    auto.widthStr = true;
    if (depthCm !== null) auto.depthStr = true;
  }
  for (const key of ['shotNote', 'imageVariant', 'captionExtra'] as const) {
    const value = embedded[key];
    if (value && !next[key].trim()) next[key] = value;
  }
  if (fresh) {
    if (embedded.shotVariant) next.shotVariant = embedded.shotVariant;
    if (embedded.viewKind) next.viewKind = embedded.viewKind;
    if (embedded.visibleWorks) next = withVisibleWorks(next, embedded.visibleWorks);
  }

  next.dirtyFields = dirty;
  next.autofilledFields = auto;
  next.autofilledChips = chips;
  return fillEventFields(next, embedded, defaults);
}

function fillEventFields(
  draft: CardDraft,
  embedded: EmbeddedFileFields,
  defaults: BatchIngestDefaults,
): CardDraft {
  const next: CardDraft = { ...draft };
  const dirty = { ...(draft.dirtyFields ?? {}) };
  const auto: Record<string, boolean> = { ...(draft.autofilledFields ?? {}) };
  const ownEvent = draft.cardBranch === 'studio';
  if (embedded.event && !dirty.eventName && (ownEvent || !next.eventName.trim())) {
    next.eventName = embedded.event.title;
    dirty.eventName = true;
    auto.eventName = true;
  }
  const placeTouched = dirty.venue || dirty.city || dirty.country || dirty.countryCode;
  // One place, taken whole: a city from the file under a venue from the form would be neither.
  const placeEmpty = !next.venue.trim() && !next.city.trim() && !next.country.trim();
  if (embedded.place && !placeTouched && (ownEvent || placeEmpty)) {
    next.venue = embedded.place.venue ?? '';
    next.city = embedded.place.city ?? '';
    next.country = embedded.place.country ?? '';
    next.countryCode = embedded.place.countryCode;
    dirty.venue = true;
    dirty.city = true;
    dirty.country = true;
    dirty.countryCode = true;
    if (embedded.place.venue) auto.venue = true;
  }
  if (embedded.curator && !dirty.curator && (ownEvent || personNames(next.curator).length === 0)) {
    next.curator = embedded.curator;
    dirty.curator = true;
    auto.curator = true;
  }
  if (
    embedded.exhibitionTextAuthor &&
    next.exhibitionTextAuthor === undefined &&
    (ownEvent || personNames(defaults.exhibitionTextAuthor).length === 0)
  ) {
    next.exhibitionTextAuthor = embedded.exhibitionTextAuthor;
  }

  next.dirtyFields = dirty;
  next.autofilledFields = auto;
  return next;
}

function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return personNames([...a]).join('\n') === personNames([...b]).join('\n');
}

/**
 * The first step was edited, or the shot moved between studio and event: event fields that still hold
 * the file's value are decided again. Whatever the user typed or cleared stays.
 */
export function syncEventFieldsWithFile(
  draft: CardDraft,
  embedded: EmbeddedFileFields | null,
  defaults: BatchIngestDefaults,
): CardDraft {
  if (!embedded || draft.committedAt) return draft;
  const next: CardDraft = { ...draft };
  const dirty = { ...(draft.dirtyFields ?? {}) };
  const auto: Record<string, boolean> = { ...(draft.autofilledFields ?? {}) };

  if (embedded.event && dirty.eventName && next.eventName === embedded.event.title) {
    next.eventName = defaults.eventName ?? '';
    delete dirty.eventName;
    delete auto.eventName;
  }
  const { place } = embedded;
  if (
    place &&
    dirty.venue &&
    dirty.city &&
    next.venue === (place.venue ?? '') &&
    next.city === (place.city ?? '') &&
    next.country === (place.country ?? '')
  ) {
    next.venue = defaults.venue ?? '';
    next.city = defaults.city ?? '';
    next.country = defaults.country ?? '';
    next.countryCode = defaults.countryCode ?? null;
    delete dirty.venue;
    delete dirty.city;
    delete dirty.country;
    delete dirty.countryCode;
    delete auto.venue;
  }
  if (embedded.curator && dirty.curator && sameNames(next.curator, embedded.curator)) {
    next.curator = personNames(defaults.curator);
    delete dirty.curator;
    delete auto.curator;
  }
  if (
    embedded.exhibitionTextAuthor &&
    next.exhibitionTextAuthor &&
    sameNames(next.exhibitionTextAuthor, embedded.exhibitionTextAuthor)
  ) {
    delete next.exhibitionTextAuthor;
  }
  return fillEventFields(
    { ...next, dirtyFields: dirty, autofilledFields: auto },
    embedded,
    defaults,
  );
}

/**
 * The line under a field: that the file already has this value, or what it says when the form differs.
 * It names EXIF when the value came from there, because a camera wrote it.
 */
export function embeddedFieldHint(
  embedded: string | readonly string[] | null | undefined,
  shown: string | readonly string[],
  isFromExif = false,
): string | null {
  const text = (value: string | readonly string[]): string =>
    (typeof value === 'string' ? value : value.join(', ')).normalize('NFC').trim();
  const inFile = embedded ? text(embedded) : '';
  if (!inFile) return null;
  const source = isFromExif ? ' (EXIF)' : '';
  return inFile === text(shown)
    ? `Already in the file${source}.`
    : `The file says${source}: ${inFile}`;
}
