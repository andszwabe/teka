import React, { useEffect, useRef, useState } from 'react';
import type { PagePictureList, PickablePicture } from '../../../shared/documents';
import type { Box } from '../../../shared/pdf-layout';
import { boxMatrix, type Matrix } from '../../../shared/pdf-pictures';
import type { PdfReview, PdfReviewItem, PdfScanProgress } from '../../../shared/pdf-review';
import ReviewPanel from './ReviewPanel';
import {
  byHandItem,
  draftAfterSave,
  draftAfterScan,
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
  /** How the page is drawn: PDF.js's transform and the zoom. */
  drawn: { viewport: Matrix; zoom: number } | null;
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
  /** The page's pictures together with what was cut out of it when it was read. */
  list: PagePictureList | null;
  /** Pictures and words of the work being looked at, on this page. */
  highlight: { pictures: ReadonlySet<number>; boxes: Box[] };
}

export function usePdfReview({
  documentId,
  page,
  goTo,
  onPage,
  drawn,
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

  const [scanning, setScanning] = useState<PdfScanProgress | null>(null);
  const reading = useRef(false);
  // Closing the PDF stops the reading.
  useEffect(
    () => () => {
      if (reading.current) void window.teka.cancelPdfScan(documentId);
    },
    [documentId],
  );

  const readScans = async (): Promise<void> => {
    if (!review || reading.current) return;
    reading.current = true;
    setNotice(null);
    setScanning({ documentId, done: 0, total: review.scan?.waiting.length ?? 0 });
    try {
      const result = await window.teka.readPdfScans(documentId, setScanning);
      const found = await window.teka.getPdfReview(documentId);
      setReview(found);
      setDraft((now) => (now ? draftAfterScan(now, review, found) : reviewDraft(found)));
      const parts = [
        result.cancelled ? 'Reading stopped. Pages already read are shown.' : '',
        result.failed
          ? `TEKA could not read ${result.failed === 1 ? '1 page' : `${result.failed} pages`}. Add those works by hand.`
          : '',
      ].filter(Boolean);
      setNotice(parts.join(' ') || 'Reading finished. Please check every word before you accept.');
    } catch (err) {
      console.warn('[TEKA] Could not read scanned pages:', err);
      setNotice(
        explain(err, 'TEKA could not read the scanned pages. Nothing was changed. Add works by hand.'),
      );
    }
    reading.current = false;
    setScanning(null);
  };

  const [readingPicture, setReadingPicture] = useState(false);
  const [lookedAt, setLookedAt] = useState<{ page: number; index: number } | null>(null);
  const readPicture = async (index: number): Promise<void> => {
    if (!review || reading.current) return;
    reading.current = true;
    setNotice(null);
    setLookedAt(null);
    setReadingPicture(true);
    try {
      const result = await window.teka.readPdfPicture(documentId, page, index);
      if (!result.cancelled) {
        const found = await window.teka.getPdfReview(documentId);
        setReview(found);
        setDraft((now) => (now ? draftAfterScan(now, review, found) : reviewDraft(found)));
      }
      setNotice(
        result.cancelled
          ? 'Reading stopped. Nothing was changed.'
          : result.works
            ? 'Reading finished. Please check every word before you accept.'
            : result.words
              ? `TEKA found no caption in the words of this picture. They are listed above while page ${page} is shown, so you can add the work by hand.`
              : 'TEKA found no further words in this picture.',
      );
    } catch (err) {
      console.warn('[TEKA] Could not read the words in a picture:', err);
      setNotice(
        explain(
          err,
          'TEKA could not read the words in this picture. Nothing was changed. Type the details by hand.',
        ),
      );
    }
    reading.current = false;
    setReadingPicture(false);
  };

  // Cut-outs are clicked and marked like the page's own pictures, and lie on top of them.
  const cutOuts: PickablePicture[] = drawn
    ? (review?.scan?.regions ?? [])
        .filter((r) => r.page === page)
        .map((r) => {
          const [x0, y0, x1, y1] = r.box.map((v) => v * drawn.zoom);
          return {
            index: r.index,
            order: 1_000_000 + r.index,
            matrix: boxMatrix(drawn.viewport, [x0, y0, x1, y1]),
            width: r.width,
            height: r.height,
          };
        })
    : [];
  const list = onPage && open ? { ...onPage, pictures: [...onPage.pictures, ...cutOuts] } : onPage;

  const togglePicture = (index: number): void => {
    const found = list?.pictures.find((p) => p.index === index);
    if (!picking || !draft || !found) return;
    const now = draft.items[picking].pictures;
    const rest = now.filter((p) => !(p.page === page && p.index === index));
    const region = review?.scan?.regions.find((r) => r.page === page && r.index === index)?.region;
    change(picking, {
      pictures:
        rest.length < now.length
          ? rest
          : [
              ...now,
              {
                page,
                index,
                width: found.width,
                height: found.height,
                ...(region ? { region } : {}),
              },
            ],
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
        scanning={scanning}
        onReadScans={() => void readScans()}
        onStopReading={() => void window.teka.cancelPdfScan(documentId)}
        page={page}
        readingPicture={readingPicture}
        onReadPicture={(index) => void readPicture(index)}
        onLookAtPicture={(index) => setLookedAt(index === null ? null : { page, index })}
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
    list,
    highlight: {
      pictures: !open
        ? new Set()
        : lookedAt?.page === page
          ? new Set([lookedAt.index])
          : onThisPage(source?.id ?? null),
      boxes: open && source?.page === page ? source.boxes : [],
    },
  };
}
