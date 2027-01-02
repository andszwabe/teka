/**
 * Turns the layout reading of a PDF into the review a person confirms, and keeps what they chose in
 * `<vault>/.teka/pdf-review/<sha256 of the PDF>.json`, so the same PDF opens as they left it.
 */
import path from 'node:path';
import type { PdfLayoutReport, Suggestion, TextBlock } from '../../shared/pdf-layout';
import {
  type PdfPickedPicture,
  type PdfReview,
  type PdfReviewExhibition,
  type PdfReviewField,
  type PdfReviewItem,
  type PdfReviewPicture,
  type PdfReviewValues,
} from '../../shared/pdf-review';
import type { UserRole } from '../../shared/types';
import { parseDimensionsFromRaw } from '../db/entity-identity';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import { formatDimensionsDisplay } from '../naming/engine';
import { ensureDirInVault } from '../vault/root-guard';

/** What one field of a confirmed work was read from, and what the person did with it. */
export interface FieldProvenance {
  field: string;
  value: string;
  sourceText: string;
  page: number;
  box: readonly number[];
  /** The file's text, or text read from a scanned page. */
  method: 'text' | 'ocr';
  decision: 'accepted' | 'edited' | 'ignored';
}

export interface StoredReviewItem {
  page: number;
  caption: string;
  status: 'saved' | 'ignored';
  values: PdfReviewValues;
  /** `cv` marks a picture TEKA cut out of a scanned page. */
  pictures: (PdfPickedPicture & { method?: 'cv' })[];
  artworkInvNo?: string;
  provenance: FieldProvenance[];
}

export interface StoredReview {
  schemaVersion: 1;
  documentSha256: string;
  items: Record<string, StoredReviewItem>;
  exhibition?: { eventId: string; values: PdfReviewExhibition };
}

const reviewPath = (vaultRoot: string, sha256: string): string =>
  path.join(path.resolve(vaultRoot), '.teka', 'pdf-review', `${sha256}.json`);

/** Throws when a record is there but cannot be read, so it is never written over. */
export function readStoredReview(vaultRoot: string, sha256: string): StoredReview {
  const empty: StoredReview = { schemaVersion: 1, documentSha256: sha256, items: {} };
  let found: Partial<StoredReview> | null;
  try {
    found = readJson<Partial<StoredReview>>(reviewPath(vaultRoot, sha256));
  } catch (err) {
    throw new Error(
      'TEKA could not read what you chose for this PDF earlier, so nothing was changed. Try again once your vault has finished syncing.',
      { cause: err },
    );
  }
  if (!found) return empty;
  if (found.schemaVersion !== 1 || typeof found.items !== 'object' || found.items === null) {
    throw new Error(
      'TEKA could not read what you chose for this PDF earlier, so nothing was changed. Update TEKA and try again.',
    );
  }
  return found as StoredReview;
}

export function writeStoredReview(vaultRoot: string, review: StoredReview): void {
  const file = reviewPath(vaultRoot, review.documentSha256);
  ensureDirInVault(vaultRoot, path.dirname(file));
  writeJsonAtomic(file, review, { createDir: false });
}

const MONTHS: Record<string, number> = Object.fromEntries(
  [
    'january february march april may june july august september october november december',
    'stycznia lutego marca kwietnia maja czerwca lipca sierpnia września października listopada grudnia',
    'januar februar märz april mai juni juli august september oktober november dezember',
    'janvier février mars avril mai juin juillet août septembre octobre novembre décembre',
  ].flatMap((names) => names.split(' ').map((name, i) => [name, i + 1])),
);

const isoDate = (year: number, month: number, day: number): string => {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return date.toISOString().slice(0, 10);
};

/** "3 May – 20 June 2019" or "3–20 May 2019"; empty strings for anything else. */
export function parseDateRange(text: string): { startDate: string; endDate: string } {
  const none = { startDate: '', endDate: '' };
  const found =
    /^\s*(\d{1,2})\.?\s*(\p{L}+)?\s*(\d{4})?\s*[–-]\s*(\d{1,2})\.?\s*(\p{L}+)\s*(\d{4})\s*$/u.exec(
      text,
    );
  if (!found) return none;
  const [, fromDay, fromName, fromYear, toDay, toName, toYear] = found;
  const toMonth = MONTHS[toName.toLowerCase()];
  const fromMonth = fromName ? MONTHS[fromName.toLowerCase()] : toMonth;
  if (!toMonth || !fromMonth) return none;
  const endYear = Number(toYear);
  // "12 December – 3 January 2020" opened the year before.
  const startYear = fromYear ? Number(fromYear) : fromMonth > toMonth ? endYear - 1 : endYear;
  const startDate = isoDate(startYear, fromMonth, Number(fromDay));
  const endDate = isoDate(endYear, toMonth, Number(toDay));
  return startDate && endDate && startDate <= endDate ? { startDate, endDate } : none;
}

/**
 * Measurements as the vault writes them, in centimetres. Nothing unless the text says its unit; the
 * words as printed stay in the record of the review.
 */
export function dimensionValues(raw: string): {
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
  dimensionsRaw: string | null;
} {
  const text = raw.trim();
  const unit = /(cm|mm|in\.?|″)\s*$/i.exec(text)?.[1].toLowerCase();
  const factor = unit === 'cm' ? 1 : unit === 'mm' ? 0.1 : unit ? 2.54 : null;
  const parsed = factor === null ? null : parseDimensionsFromRaw(text);
  const cm = (value: number | null | undefined): number | null =>
    value == null || factor === null ? null : Math.round(value * factor * 100) / 100;
  const heightCm = cm(parsed?.heightCm);
  const widthCm = cm(parsed?.widthCm);
  const depthCm = cm(parsed?.depthCm);
  return {
    heightCm,
    widthCm,
    depthCm,
    dimensionsRaw: formatDimensionsDisplay(heightCm, widthCm, depthCm),
  };
}

/** Several artists of one work are written with semicolons; a comma can be part of a name. */
export const splitArtists = (text: string): string[] => [
  ...new Set(
    text
      .split(/[;\n]/)
      .map((name) => name.trim())
      .filter(Boolean),
  ),
];

export interface ReviewContext {
  role: UserRole;
  /** The artist the PDF was added for: the default where the file names nobody. */
  documentArtist: string;
  knownArtists: string[];
  stored: StoredReview;
  /** Work numbers that still have a file in the vault. */
  presentWorks: ReadonlySet<string>;
  exhibitionSaved: boolean;
  /** Which scanned pages have been read, and whether TEKA can read more. */
  scan?: { available: boolean; read: readonly number[] };
}

/**
 * The defaults of each profile. Whoever the role, a name in the PDF wins and the artist the PDF was
 * added for fills a gap. A curator or a gallerist keeps a record of shows, so the exhibition starts
 * ticked for them; an artist ticks it themselves.
 */
export const suggestsExhibition = (role: UserRole): boolean => role !== 'artist';

function picturesOf(
  report: PdfLayoutReport,
  picks: readonly PdfPickedPicture[],
): PdfReviewPicture[] {
  return picks.flatMap(({ page, index }) => {
    const on = report.pages.find((p) => p.page === page);
    const found = [...(on?.pictures ?? []), ...(on?.otherPictures ?? [])].find(
      (p) => p.index === index,
    );
    return found
      ? [
          {
            page,
            index,
            width: found.pixelWidth ?? 0,
            height: found.pixelHeight ?? 0,
            cropped: found.cropped,
            box: found.box,
            ...(found.region ? { region: found.region } : {}),
          },
        ]
      : [];
  });
}

const checked = (suggestion: Suggestion, block: TextBlock | null): PdfReviewField => {
  const elsewhere =
    block !== null &&
    (suggestion.page !== block.page ||
      // Whole lines of this block; a wrapped title quotes more than one.
      !`\n${block.text}\n`.includes(`\n${suggestion.sourceText}\n`));
  return {
    ...suggestion,
    // Text read from a picture is a guess, however clean the page looks.
    confidence:
      suggestion.method === 'ocr' || elsewhere || suggestion.alternatives.length > 0
        ? 'check'
        : 'read',
  };
};

function itemOf(
  context: ReviewContext,
  id: string,
  read: Omit<PdfReviewItem, 'id' | 'values' | 'artistFrom' | 'status'>,
  report: PdfLayoutReport,
): PdfReviewItem {
  const value = (field: string): string => read.fields.find((f) => f.field === field)?.value ?? '';
  const stored = context.stored.items[id];
  // A record from another reading of the same file must describe the same words.
  const own = stored && stored.caption === read.caption ? stored : null;
  const artist = read.fields.find((f) => f.field === 'artist');
  const values: PdfReviewValues = own?.values ?? {
    artists: artist ? [artist.value] : context.documentArtist ? [context.documentArtist] : [],
    title: value('title'),
    year: value('year'),
    medium: value('medium'),
    dimensions: value('dimensions'),
  };
  const saved =
    own?.status === 'saved' && !!own.artworkInvNo && context.presentWorks.has(own.artworkInvNo);
  return {
    ...read,
    id,
    pictures: own ? picturesOf(report, own.pictures) : read.pictures,
    values,
    artistFrom: own
      ? 'stored'
      : artist
        ? artist.confidence === 'read'
          ? 'caption'
          : 'heading'
        : context.documentArtist
          ? 'default'
          : 'none',
    status: saved ? 'saved' : own?.status === 'ignored' ? 'ignored' : 'new',
  };
}

/** A picture narrower or lower than this, in points, is too small to hold words. */
const holdsWords = ({ box: [x0, y0, x1, y1] }: { box: readonly number[] }): boolean =>
  x1 - x0 >= 36 && y1 - y0 >= 18;

export function buildReview(
  documentId: string,
  documentSha256: string,
  report: PdfLayoutReport,
  context: ReviewContext,
): PdfReview {
  const blocks = new Map(report.pages.flatMap((p) => p.blocks.map((b) => [b.id, b] as const)));
  const items: PdfReviewItem[] = report.works.flatMap((work) => {
    const block = blocks.get(work.captionId);
    if (!block) return [];
    const pair = report.pairs.find((p) => p.captionId === work.captionId);
    return [
      itemOf(
        context,
        block.id,
        {
          page: block.page,
          caption: block.text,
          box: block.box,
          match: pair?.method ?? null,
          pictures: picturesOf(report, pair?.pictures ?? []),
          fields: work.fields.map((field) => checked(field, block)),
        },
        report,
      ),
    ];
  });
  for (const [id, stored] of Object.entries(context.stored.items)) {
    if (!id.startsWith('manual-')) continue;
    items.push(
      itemOf(
        context,
        id,
        {
          page: stored.page,
          caption: '',
          box: null,
          match: null,
          pictures: picturesOf(report, stored.pictures),
          fields: [],
        },
        report,
      ),
    );
  }
  items.sort((a, b) => a.page - b.page);

  const waiting = (report.scanPages ?? []).filter((page) => !context.scan?.read.includes(page));

  const fields = report.exhibition.map((field) => checked(field, null));
  const read = (name: string): string => fields.find((f) => f.field === name)?.value ?? '';
  const values = context.stored.exhibition?.values ?? {
    title: read('exhibition'),
    ...parseDateRange(read('dates')),
    venue: read('venue'),
    city: '',
  };
  // A title the person confirmed before is no longer a guess.
  const uncertain =
    !context.stored.exhibition &&
    fields.some((f) => f.field === 'exhibition' && f.confidence === 'check');
  return {
    documentId,
    documentSha256,
    role: context.role,
    defaultArtist: context.documentArtist,
    knownArtists: context.knownArtists,
    pageCount: report.pageCount,
    pagesRead: report.pagesRead,
    scannedPages: [
      ...new Set([
        ...report.pages.filter((p) => p.type === 'scanned').map((p) => p.page),
        ...(report.scanPages ?? []),
      ]),
    ]
      .filter((page) => !context.scan?.read.includes(page))
      .sort((a, b) => a - b),
    scan: {
      available: context.scan?.available ?? false,
      waiting,
      read: (report.scanPages ?? []).filter((page) => context.scan?.read.includes(page)),
      regions: report.pages.flatMap((p) =>
        picturesOf(
          report,
          p.pictures.filter((q) => q.region).map(({ index }) => ({ page: p.page, index })),
        ),
      ),
      // A page waiting to be read whole needs no reading picture by picture.
      pictures: report.pages
        .filter((p) => !waiting.includes(p.page))
        .flatMap((p) =>
          picturesOf(
            report,
            p.pictures.filter(holdsWords).map(({ index }) => ({ page: p.page, index })),
          ),
        ),
      words: report.pictureWords ?? [],
    },
    items,
    exhibition: {
      fields,
      values,
      suggested: suggestsExhibition(context.role) && values.title !== '' && !uncertain,
      uncertain,
      saved: context.exhibitionSaved,
    },
  };
}

/** Each suggestion beside what was confirmed, worked out here and never taken from the screen. */
export function provenanceOf(
  fields: readonly Suggestion[],
  values: PdfReviewValues,
): FieldProvenance[] {
  const confirmed: Record<string, string[]> = {
    artist: values.artists,
    title: [values.title],
    year: [values.year],
    medium: [values.medium],
    dimensions: [values.dimensions],
  };
  return fields.map(({ field, value, sourceText, page, box, method }) => {
    const now = (confirmed[field] ?? []).filter(Boolean);
    return {
      field,
      value,
      sourceText,
      page,
      box,
      method,
      decision: now.length === 0 ? 'ignored' : now.includes(value) ? 'accepted' : 'edited',
    };
  });
}
