/**
 * What the person has typed and chosen in a PDF review. It lives only in the window: nothing is
 * written until it is confirmed.
 */
import type { Box, SuggestedField } from '../../../shared/pdf-layout';
import type {
  PdfReview,
  PdfReviewExhibition,
  PdfReviewItem,
  SavePdfReviewInput,
  SavePdfReviewResult,
} from '../../../shared/pdf-review';

export const WORK_FIELDS = ['title', 'year', 'medium', 'dimensions'] as const;
export type WorkField = (typeof WORK_FIELDS)[number];

export interface DraftPicture {
  page: number;
  index: number;
  width: number;
  height: number;
  /** Set for a cut-out of a scanned page. */
  region?: Box;
}

export interface ItemDraft {
  action: 'save' | 'ignore' | 'undecided';
  pictures: DraftPicture[];
  /** A field that is not used is saved empty; its words stay in the box for changing one's mind. */
  use: Record<'artist' | WorkField, boolean>;
  artists: string;
  title: string;
  year: string;
  medium: string;
  dimensions: string;
}

export interface ReviewDraft {
  items: Record<string, ItemDraft>;
  /** Works added by hand in this sitting. */
  added: PdfReviewItem[];
  record: boolean;
  exhibition: PdfReviewExhibition;
}

const startingAction = (item: PdfReviewItem): ItemDraft['action'] =>
  item.status === 'ignored' ? 'ignore' : 'undecided';

export function itemDraft(item: PdfReviewItem): ItemDraft {
  const { values, status } = item;
  // An untouched reading starts in use; after a choice was stored, an empty field stays left out.
  const used = (value: string): boolean => status === 'new' || value !== '';
  return {
    action: startingAction(item),
    pictures: item.pictures.map(({ page, index, width, height, region }) => ({
      page,
      index,
      width,
      height,
      ...(region ? { region } : {}),
    })),
    use: {
      artist: used(values.artists.join('')),
      title: used(values.title),
      year: used(values.year),
      medium: used(values.medium),
      dimensions: used(values.dimensions),
    },
    artists: values.artists.join('; '),
    title: values.title,
    year: values.year,
    medium: values.medium,
    dimensions: values.dimensions,
  };
}

export function reviewDraft(review: PdfReview): ReviewDraft {
  const { values, suggested, saved } = review.exhibition;
  return {
    items: Object.fromEntries(review.items.map((item) => [item.id, itemDraft(item)])),
    added: [],
    // Once recorded, it stays ticked so that works accepted later join it.
    record: saved ? values.title !== '' && review.role !== 'artist' : suggested,
    exhibition: values,
  };
}

/**
 * The form after a save: what was sent is read afresh, and whatever was typed but not confirmed
 * stays as it was.
 */
export function draftAfterSave(
  review: PdfReview,
  before: ReviewDraft,
  sent: SavePdfReviewInput,
): ReviewDraft {
  const fresh = reviewDraft(review);
  const confirmed = new Set(sent.decisions.map((d) => d.id));
  const added = before.added.filter((item) => !confirmed.has(item.id));
  const kept = Object.entries(before.items).filter(
    ([id]) => !confirmed.has(id) && (id in fresh.items || added.some((item) => item.id === id)),
  );
  return {
    items: { ...fresh.items, ...Object.fromEntries(kept) },
    added,
    record: sent.exhibition ? fresh.record : before.record,
    exhibition: sent.exhibition ? fresh.exhibition : before.exhibition,
  };
}

/**
 * The form after scanned pages were read: new works appear, and what was typed or chosen stays for
 * every work whose caption is still the same.
 */
export function draftAfterScan(
  before: ReviewDraft,
  old: PdfReview,
  review: PdfReview,
): ReviewDraft {
  const fresh = reviewDraft(review);
  const captions = new Map(old.items.map((item) => [item.id, item.caption]));
  const same = new Set([
    ...review.items.filter((item) => captions.get(item.id) === item.caption).map((item) => item.id),
    ...before.added.map((item) => item.id),
  ]);
  const kept = Object.entries(before.items).filter(([id]) => same.has(id));
  const typed = Object.values(before.exhibition).some(Boolean);
  return {
    items: { ...fresh.items, ...Object.fromEntries(kept) },
    added: before.added,
    record: typed ? before.record : fresh.record,
    exhibition: typed ? before.exhibition : fresh.exhibition,
  };
}

export const byHandItem =(id: string, page: number, artist: string): PdfReviewItem => ({
  id,
  page,
  caption: '',
  box: null,
  match: null,
  pictures: [],
  fields: [],
  values: {
    artists: artist ? [artist] : [],
    title: '',
    year: '',
    medium: '',
    dimensions: '',
  },
  artistFrom: artist ? 'default' : 'none',
  status: 'new',
});

export const allItems = (review: PdfReview, draft: ReviewDraft): PdfReviewItem[] =>
  [...review.items, ...draft.added].sort((a, b) => a.page - b.page);

export function reviewInput(review: PdfReview, draft: ReviewDraft): SavePdfReviewInput {
  const decisions = allItems(review, draft).flatMap((item) => {
    const chosen = draft.items[item.id];
    if (chosen.action !== 'save' && chosen.action === startingAction(item)) return [];
    const used = (field: WorkField): string => (chosen.use[field] ? chosen[field] : '');
    return [
      {
        id: item.id,
        action: chosen.action,
        pictures: chosen.pictures.map(({ page, index, region }) => ({
          page,
          index,
          ...(region ? { region } : {}),
        })),
        values: {
          artists: chosen.use.artist
            ? chosen.artists
                .split(';')
                .map((name) => name.trim())
                .filter(Boolean)
            : [],
          title: used('title'),
          year: used('year'),
          medium: used('medium'),
          dimensions: used('dimensions'),
        },
      },
    ];
  });
  return {
    documentId: review.documentId,
    documentSha256: review.documentSha256,
    decisions,
    exhibition: draft.record ? draft.exhibition : null,
  };
}

const count = (n: number, one: string): string => (n === 1 ? `1 ${one}` : `${n} ${one}s`);

/** The confirm button says exactly what it will do. */
export function confirmLabel(
  { decisions, exhibition }: SavePdfReviewInput,
  recorded = false,
  uncertain = false,
): string {
  const works = decisions.filter((d) => d.action === 'save').length;
  const ignored = decisions.filter((d) => d.action === 'ignore').length;
  const parts: string[] = [];
  if (works) parts.push(`save ${count(works, 'work')}`);
  if (ignored) parts.push(`ignore ${count(ignored, 'suggestion')}`);
  if (decisions.length - works - ignored > 0) parts.push('bring back ignored ones');
  if (exhibition) {
    // A guessed title is named, so nobody records it without seeing it.
    const name = uncertain && exhibition.title ? ` “${exhibition.title}”` : '';
    parts.push(`${recorded ? 'update' : 'record'} the exhibition${name}`);
  }
  return parts.length ? `Confirm: ${parts.join(', ')}` : 'Nothing chosen yet';
}

export function resultSummary(result: SavePdfReviewResult): string {
  const parts: string[] = [];
  if (result.saved) parts.push(`${count(result.saved, 'work')} saved to your vault.`);
  if (result.alreadySaved) {
    parts.push(`${result.alreadySaved} already there, so nothing was added for them.`);
  }
  if (result.ignored) parts.push(`${count(result.ignored, 'suggestion')} ignored.`);
  if (result.unsupported) {
    parts.push(
      `${count(result.unsupported, 'picture')} could not be read from this PDF and were not saved.`,
    );
  }
  if (result.exhibition === 'created') parts.push('The exhibition was added to your list.');
  if (result.exhibition === 'updated') parts.push('The new works were added to the exhibition.');
  if (result.exhibition === 'exists') {
    parts.push('An exhibition with this title is already in your list, so it was left as it is.');
  }
  return parts.join(' ') || 'Your choices were kept. Nothing new was added to your vault.';
}

export const FIELD_LABELS: Record<SuggestedField, string> = {
  artist: 'Artists',
  title: 'Title',
  year: 'Year',
  medium: 'Medium',
  dimensions: 'Dimensions',
  exhibition: 'Exhibition title',
  venue: 'Venue',
  dates: 'Dates',
};
