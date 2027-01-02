import React, { useState } from 'react';
import type { PagePictureList } from '../../../shared/documents';
import type { Box } from '../../../shared/pdf-layout';
import type { PdfReview, PdfReviewItem } from '../../../shared/pdf-review';
import ReviewPanel from './ReviewPanel';
import {
  byHandItem,
  draftAfterSave,
  itemDraft,
  resultSummary,
  reviewDraft,
  reviewInput,
  type ItemDraft,
  type ReviewDraft,
} from './review-state';

interface Source {
  id: string | null;
  page: number;
  /** The caption, and the line the focused field was read from. */
  boxes: Box[];
}

interface ReviewOptions {
  documentId: string;
  page: number;
  goTo: (page: number) => void;
  /** The pictures of the page being shown, once found. */
  onPage: PagePictureList | null;
  onSaved: () => void;
  explain: (err: unknown, fallback: string) => string;
}

export interface PdfReviewControl {
  open: boolean;
  toggleOpen: () => void;
  panel: React.ReactElement | null;
  /** Set while clicks on the page give pictures to a work: what that work has on this page. */
  picking: ReadonlySet<number> | null;
  togglePicture: (index: number) => void;
  /** Pictures and words of the work being looked at, on this page. */
  highlight: { pictures: ReadonlySet<number>; boxes: Box[] };
}

export function usePdfReview({
  documentId,
  page,
  goTo,
  onPage,
  onSaved,
  explain,
}: ReviewOptions): PdfReviewControl {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<PdfReview | null>(null);
  const [draft, setDraft] = useState<ReviewDraft | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async (next: (found: PdfReview) => ReviewDraft = reviewDraft): Promise<void> => {
    try {
      const found = await window.teka.getPdfReview(documentId);
      setReview(found);
      setDraft(next(found));
    } catch (err) {
      console.warn('[TEKA] Could not read a PDF for review:', err);
      setNotice(
        explain(err, 'TEKA could not read this PDF. Nothing was changed. Choose pictures by hand.'),
      );
    }
  };

  const toggleOpen = (): void => {
    setPicking(null);
    if (!open && !review) {
      setNotice(null);
      void load();
    }
    setOpen(!open);
  };

  const change = (id: string, patch: Partial<ItemDraft>): void => {
    setNotice(null);
    setDraft((now) =>
      now ? { ...now, items: { ...now.items, [id]: { ...now.items[id], ...patch } } } : now,
    );
  };

  const focus = (item: PdfReviewItem, boxes: Box[], at: number = item.page): void => {
    setSource({ id: item.id, page: at, boxes });
    goTo(at);
  };

  const addByHand = (): void => {
    if (!review) return;
    const item = byHandItem(`manual-${crypto.randomUUID()}`, page, review.defaultArtist);
    setDraft((now) =>
      now
        ? {
            ...now,
            added: [...now.added, item],
            items: { ...now.items, [item.id]: itemDraft(item) },
          }
        : now,
    );
    setPicking(item.id);
    setSource({ id: item.id, page, boxes: [] });
  };

  const confirm = async (): Promise<void> => {
    if (!review || !draft) return;
    setSaving(true);
    setNotice(null);
    try {
      const sent = reviewInput(review, draft);
      const result = await window.teka.savePdfReview(sent);
      setPicking(null);
      if (result.saved > 0 || result.exhibition === 'created' || result.exhibition === 'updated') {
        onSaved();
      }
      await load((found) => draftAfterSave(found, draft, sent));
      setNotice(resultSummary(result));
    } catch (err) {
      // The choices stay as typed, to be put right and confirmed again.
      setNotice(explain(err, 'TEKA could not save these choices. Try again.'));
    }
    setSaving(false);
  };

  const togglePicture = (index: number): void => {
    const found = onPage?.pictures.find((p) => p.index === index);
    if (!picking || !draft || !found) return;
    const now = draft.items[picking].pictures;
    const rest = now.filter((p) => !(p.page === page && p.index === index));
    change(picking, {
      pictures:
        rest.length < now.length
          ? rest
          : [...now, { page, index, width: found.width, height: found.height }],
    });
  };

  const onThisPage = (id: string | null): ReadonlySet<number> =>
    new Set(
      (id ? draft?.items[id]?.pictures : [])?.filter((p) => p.page === page).map((p) => p.index),
    );

  let panel: React.ReactElement | null = null;
  if (open && review && draft) {
    panel = (
      <ReviewPanel
        review={review}
        draft={draft}
        focused={source?.id ?? null}
        picking={picking}
        saving={saving}
        notice={notice}
        onChange={change}
        onDraft={(patch) => {
          setNotice(null);
          setDraft({ ...draft, ...patch });
        }}
        onFocus={(item, field) => {
          const boxes = [item.box, field?.box].filter((b): b is Box => !!b);
          focus(item, boxes, field?.page ?? item.page);
        }}
        onShowSource={(field) => {
          setSource({ id: null, page: field.page, boxes: [field.box] });
          goTo(field.page);
        }}
        onPick={(item) => {
          setPicking(item?.id ?? null);
          if (item) focus(item, item.box ? [item.box] : []);
        }}
        onAddByHand={addByHand}
        onConfirm={() => void confirm()}
      />
    );
  } else if (open) {
    panel = (
      <p
        role="status"
        data-testid="pdf-review-loading"
        className="w-[380px] shrink-0 m-0 p-3 text-[12px] text-[var(--text-primary)]"
      >
        {notice ?? 'Reading the PDF…'}
      </p>
    );
  }

  return {
    open,
    toggleOpen,
    panel,
    picking: open && picking ? onThisPage(picking) : null,
    togglePicture,
    highlight: {
      pictures: open ? onThisPage(source?.id ?? null) : new Set(),
      boxes: open && source?.page === page ? source.boxes : [],
    },
  };
}
