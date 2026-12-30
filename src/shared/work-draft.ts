import { deriveEventComposition } from './event-participants';
import { parseMediumParts, renderMediumParts, type MediumPart } from './medium-parts';
import { personListOrNull, replaceFirstPerson } from './person-names';
import type {
  ArtworkObjectEntry,
  AssetType,
  DualLayerMetadata,
  EventKind,
  EventParticipant,
  RoutingDestination,
} from './types';

/**
 * P-6 / R-13, R-14 — ONE draft shape for the facts of a work. `title: string | null` where null
 * means untitled: an emptied title field is expressed as null, never resurrected from the folder
 * label or rewritten to the placeholder string. The metadata layer keeps `ArtworkObjectEntry.title`
 * as a plain string ('' = untitled, the tag is simply not written); the DRAFT layer is where
 * untitledness is explicit.
 */
export interface WorkDraft {
  title: string | null;
  /** Authoritative creator list; first value mirrors the entry's `creator` for readers. */
  creators: string[];
  year: string | null;
  mediumParts: MediumPart[];
  artworkTypes: string[];
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
  dimensionsRaw: string | null;
  copyright: string | null;
  shotVariant: string | null;
  imageVariant?: string | null;
  shotNote?: string | null;
  shotDescription?: string | null;
}

const trimToNull = (v: string | null | undefined): string | null => {
  const t = v?.trim() ?? '';
  return t === '' ? null : t;
};

/** Extracts the work facts from embedded metadata. An empty/absent title comes out as null. */
export function draftFromMetadata(meta: DualLayerMetadata): WorkDraft {
  const entry: ArtworkObjectEntry | undefined =
    meta.assetType === 'artwork' ? meta.artworks[0] : undefined;
  const creators = (
    entry?.creators && entry.creators.length > 0
      ? entry.creators
      : entry?.creator
        ? [entry.creator]
        : []
  )
    .map((c) => c.trim())
    .filter(Boolean);
  const mediumParts =
    entry?.mediumParts && entry.mediumParts.length > 0
      ? entry.mediumParts
      : entry?.medium
        ? parseMediumParts(entry.medium)
        : [];
  const artworkTypes = entry?.artworkTypes ?? (entry?.artworkType ? [entry.artworkType] : []);
  return {
    title: trimToNull(entry?.title),
    creators,
    year: trimToNull(entry?.year),
    mediumParts,
    artworkTypes,
    heightCm: entry?.heightCm ?? null,
    widthCm: entry?.widthCm ?? null,
    depthCm: entry?.depthCm ?? null,
    dimensionsRaw: trimToNull(entry?.dimensionsRaw),
    copyright: trimToNull(entry?.copyright),
    shotVariant: meta.shotVariant ?? null,
    imageVariant: trimToNull(meta.imageVariant),
    shotNote: trimToNull(meta.shotNote),
    shotDescription: trimToNull(meta.shotDescription),
  };
}

/**
 * Rebases the work facts of `draft` onto `base` metadata, leaving every non-work field (event,
 * delivery, provenance) exactly as the base carries it. The title round-trips as an empty string
 * when the draft says untitled — the metadata layer's spelling of "no title".
 */
export function metadataFromDraft(draft: WorkDraft, base: DualLayerMetadata): DualLayerMetadata {
  const entry: ArtworkObjectEntry = {
    ...(base.assetType === 'artwork' ? base.artworks[0] : undefined) ?? {
      invNo: '',
      title: '',
      creator: null,
      year: null,
      medium: null,
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
    },
    title: draft.title ?? '',
    creators: draft.creators.length > 0 ? [...draft.creators] : undefined,
    creator: draft.creators[0] ?? null,
    year: draft.year,
    medium: renderMediumParts(draft.mediumParts) || null,
    media: renderMediumParts(draft.mediumParts) ? [renderMediumParts(draft.mediumParts)] : [],
    mediumParts: draft.mediumParts,
    artworkType: draft.artworkTypes[0] ?? null,
    artworkTypes: [...draft.artworkTypes],
    heightCm: draft.heightCm,
    widthCm: draft.widthCm,
    depthCm: draft.depthCm,
    dimensionsRaw: draft.dimensionsRaw,
    copyright: draft.copyright,
  };
  const artworks =
    base.assetType === 'artwork' ? [entry, ...base.artworks.slice(1)] : base.artworks;
  return {
    ...base,
    shotVariant: draft.shotVariant ?? base.shotVariant,
    ...(draft.imageVariant !== undefined &&
    (draft.imageVariant !== null || base.imageVariant !== undefined)
      ? { imageVariant: draft.imageVariant }
      : {}),
    ...(draft.shotNote !== undefined &&
    (draft.shotNote !== null || base.shotNote !== undefined)
      ? { shotNote: draft.shotNote }
      : {}),
    ...(draft.shotDescription !== undefined &&
    (draft.shotDescription !== null || base.shotDescription !== undefined)
      ? { shotDescription: draft.shotDescription }
      : {}),
    artworks,
  };
}

/**
 * True when a title edit no longer matches the label the work's folder name embeds — the folder and
 * file names would lag behind the saved title. Pure: the panel decides what to show, the archive
 * never renames on its own (D-109 gate).
 */
export function titleChangeRequiresRename(params: {
  newTitle: string | null;
  currentEmbeddedTitle: string | null;
  folderLabel: string | null;
}): boolean {
  const next = params.newTitle?.trim() ?? null;
  const current = params.currentEmbeddedTitle?.trim() ?? null;
  if (next === current) return false;
  const label = params.folderLabel?.trim() ?? null;
  if (!label || !current) return false;
  // Folder labels slugify titles (spaces -> hyphens, diacritics folded downstream), so compare on
  // the squashed forms: case- and separator-insensitive containment.
  const squash = (v: string): string => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return squash(label).includes(squash(current));
}

/**
 * The Details panel's form → metadata mapping, extracted so it is testable without a DOM. An emptied
 * title field stays EMPTY — it is never refilled from the folder label or the placeholder word
 * (R-13: one label mutator per fact; R-14: the editor's emptiness must survive the round trip).
 */
export interface DetailsFormState {
  assetType: AssetType;
  title: string;
  creators: string[];
  year: string;
  heightStr: string;
  widthStr: string;
  depthStr: string;
  mediumParts: MediumPart[];
  artworkTypesList: string[];
  shotVariant: string;
  imageVariant?: string;
  shotNote?: string;
  shotDescription?: string;
  visibleWorks: ArtworkObjectEntry[];
  eventTitle: string;
  openingDate: string;
  closingDate: string;
  eventKind: EventKind | null;
  eventParticipants: EventParticipant[];
  participantsEdited: boolean;
  venue: string;
  city: string;
  country: string;
  countryCode: string | null;
  /** A plain string replaces only the first curator (legacy); a list replaces the whole list. */
  curator: string | string[];
  /** When provided, replaces the exhibition text author list; undefined preserves base. */
  exhibitionTextAuthor?: string[];
  photographer: string;
  credit: string;
  copyright: string;
  destinations: RoutingDestination[];
  captionExtra: string;
}

export interface DetailsSelectionContext {
  /** The selected stack's embedded metadata (document/instance IDs, event year, authors pass through). */
  metadata: DualLayerMetadata | null;
  /** Folder-derived dimensions fallback when the form has no h×w pair. */
  dimensionsRawFallback: string | null;
}

export function parseNumOrNull(val: string): number | null {
  const t = val.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function buildDetailsMetadata(
  form: DetailsFormState,
  ctx: DetailsSelectionContext,
): DualLayerMetadata {
  const base = ctx.metadata;
  const h = parseNumOrNull(form.heightStr);
  const w = parseNumOrNull(form.widthStr);
  const d = parseNumOrNull(form.depthStr);
  const dimsRaw =
    h != null && w != null
      ? d != null
        ? `${h} × ${w} × ${d} cm`
        : `${h} × ${w} cm`
      : ctx.dimensionsRawFallback ?? null;

  const existingInvNo = base?.artworks[0]?.invNo ?? '';
  // R-13/R-14: an emptied title is EMPTY — no fallback to the display title, no 'Untitled' literal.
  const draftTitle = form.title.trim() || null;

  const trimmedImageVariant = form.imageVariant?.trim() ?? '';
  const resolvedImageVariant =
    form.imageVariant === undefined
      ? base?.imageVariant
      : trimmedImageVariant
        ? trimmedImageVariant
        : base?.imageVariant
          ? null
          : undefined;
  const trimmedShotNote = form.shotNote?.trim() ?? '';
  const resolvedShotNote =
    form.shotNote === undefined
      ? base?.shotNote
      : trimmedShotNote
        ? trimmedShotNote
        : base?.shotNote
          ? null
          : undefined;
  const trimmedShotDescription = form.shotDescription?.trim() ?? '';
  const resolvedShotDescription =
    form.shotDescription === undefined
      ? base?.shotDescription
      : trimmedShotDescription
        ? trimmedShotDescription
        : base?.shotDescription
          ? null
          : undefined;

  const artworksList: ArtworkObjectEntry[] =
    form.assetType === 'artwork'
      ? [
          {
            invNo: existingInvNo,
            title: draftTitle ?? '',
            // S10a: a save that edits other facts must not silently drop the second title.
            ...(base?.artworks[0]?.titleSecondary !== undefined
              ? { titleSecondary: base.artworks[0].titleSecondary }
              : {}),
            ...(base?.artworks[0]?.titleSecondaryLang !== undefined
              ? { titleSecondaryLang: base.artworks[0].titleSecondaryLang }
              : {}),
            creators: form.creators.map((c) => c.trim()).filter(Boolean),
            creator: form.creators.map((c) => c.trim()).filter(Boolean)[0] ?? null,
            year: form.year.trim() || null,
            medium: renderMediumParts(form.mediumParts) || null,
            media: renderMediumParts(form.mediumParts) ? [renderMediumParts(form.mediumParts)] : [],
            mediumParts: form.mediumParts,
            artworkType: form.artworkTypesList[0] ?? null,
            artworkTypes: form.artworkTypesList,
            heightCm: h,
            widthCm: w,
            depthCm: d,
            dimensionsRaw: dimsRaw,
            copyright: form.copyright.trim() || null,
          },
        ]
      : form.assetType === 'view'
        ? form.visibleWorks
        : [];

  const nextTextAuthors =
    form.exhibitionTextAuthor !== undefined
      ? personListOrNull(form.exhibitionTextAuthor)
      : base?.exhibitionTextAuthor
        ? personListOrNull(base.exhibitionTextAuthor)
        : null;

  return {
    assetType: form.assetType,
    shotVariant: form.assetType === 'other' ? null : form.shotVariant.trim() || null,
    ...(resolvedImageVariant !== undefined ? { imageVariant: resolvedImageVariant } : {}),
    ...(resolvedShotNote !== undefined ? { shotNote: resolvedShotNote } : {}),
    ...(resolvedShotDescription !== undefined ? { shotDescription: resolvedShotDescription } : {}),
    artworks: artworksList,
    eventTitle: form.eventTitle.trim() || null,
    eventYear: base?.eventYear ?? null,
    openingDate: form.openingDate.trim() || null,
    closingDate: form.closingDate.trim() || null,
    eventKind: form.eventKind,
    showKind:
      form.eventParticipants.length > 0
        ? deriveEventComposition(form.eventParticipants)
        : form.participantsEdited
          ? 'solo'
          : (base?.showKind ?? null),
    eventParticipants: form.eventParticipants,
    venue: form.venue.trim() || null,
    city: form.city.trim() || null,
    country: form.country.trim() || null,
    countryCode: form.countryCode?.trim() || null,
    // A list replaces all curators; a legacy single string replaces only the first so others survive.
    curator: Array.isArray(form.curator)
      ? personListOrNull(form.curator)
      : replaceFirstPerson(base?.curator, form.curator),
    ...(nextTextAuthors !== null || base?.exhibitionTextAuthor
      ? { exhibitionTextAuthor: nextTextAuthors }
      : {}),
    ...(base?.pressReleaseAuthor ? { pressReleaseAuthor: base.pressReleaseAuthor } : {}),
    photographer: form.photographer.trim() || null,
    credit: form.credit.trim() || null,
    copyright: form.copyright.trim() || null,
    destinations: form.destinations,
    autoGeneratedJpeg: base?.autoGeneratedJpeg ?? false,
    captionExtra: form.captionExtra.trim() || null,
    documentId: base?.documentId ?? null,
    instanceId: base?.instanceId ?? null,
    ...(base?.preservedFileName ? { preservedFileName: base.preservedFileName } : {}),
  };
}
