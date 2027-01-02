import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useModalEscape } from '../../lib/modal-escape';
import type { PagePictureList, SavePicturesResult } from '../../../shared/documents';
import type { Matrix } from '../../../shared/pdf-pictures';
import PictureOverlay from './PictureOverlay';
import SourceHighlight from './SourceHighlight';
import { usePdfReview } from './use-pdf-review';

/**
 * The only place PDF.js is used. It gets the file's bytes, never an address, and draws pages onto a
 * canvas: no link or form layer and no scripting sandbox, so nothing in a PDF can run or be followed.
 */
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

const BUTTON =
  'h-7 px-2.5 text-[12px] rounded-[5px] border border-[var(--border-hairline)] bg-transparent text-[var(--text-primary)] cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40 disabled:cursor-default';

interface PdfViewerProps {
  documentId: string;
  title: string;
  /** Who the picked pictures are by, until another name is typed. */
  artistName: string;
  canPick: boolean;
  onPicturesSaved: () => void;
  onOpenExternally: () => void;
  onClose: () => void;
}

interface DrawnPage {
  page: number;
  zoom: number;
  viewport: Matrix;
  width: number;
  height: number;
}

const pictures = (n: number): string => (n === 1 ? '1 picture' : `${n} pictures`);

const plainMessage = (err: unknown): string =>
  (err as Error).message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');

/** TEKA's own explanations start this way; anything else is not written for people. */
const explained = (err: unknown, fallback: string): string => {
  const message = plainMessage(err);
  return /^(TEKA|This PDF) |Nothing was (saved|changed)\./.test(message) ? message : fallback;
};

function savedSummary({ saved, alreadySaved, unsupported }: SavePicturesResult): string {
  const parts = [`${pictures(saved)} saved to your vault.`];
  if (saved > 0) {
    parts.push('Size is the picture’s own; colours may differ slightly from the original file.');
  }
  if (alreadySaved > 0) parts.push(`${alreadySaved} already there, so nothing was added.`);
  if (unsupported > 0) {
    parts.push(`${pictures(unsupported)} could not be read from this PDF and were not saved.`);
  }
  return parts.join(' ');
}

export default function PdfViewer({
  documentId,
  title,
  artistName,
  canPick,
  onPicturesSaved,
  onOpenExternally,
  onClose,
}: PdfViewerProps): React.ReactElement {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [problem, setProblem] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pages = pdf?.numPages ?? 0;
  const [drawn, setDrawn] = useState<DrawnPage | null>(null);
  const [list, setList] = useState<{ page: number; found: PagePictureList } | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [artist, setArtist] = useState(artistName);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useModalEscape(true, onClose);

  useEffect(() => {
    if (!canPick || !pdf) return undefined;
    let closed = false;
    window.teka.listPagePictures(documentId, page).then(
      (found) => {
        if (!closed) setList({ page, found });
      },
      (err: unknown) => {
        if (closed) return;
        console.warn('[TEKA] Could not find the pictures on a PDF page:', err);
        setNotice(
          explained(err, 'TEKA could not find the pictures on this page, so they cannot be picked.'),
        );
      },
    );
    return () => {
      closed = true;
    };
  }, [canPick, documentId, page, pdf]);

  const toggle = (index: number): void => {
    setNotice(null);
    setSelected((now) => {
      const next = new Set(now);
      const key = `${page}:${index}`;
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setNotice(null);
    try {
      const result = await window.teka.savePagePictures({
        documentId,
        artistName: artist,
        picks: [...selected].map((key) => {
          const [at, index] = key.split(':').map(Number);
          return { page: at, index };
        }),
      });
      setSelected(new Set());
      setNotice(savedSummary(result));
      if (result.saved > 0) onPicturesSaved();
    } catch (err) {
      setNotice(plainMessage(err));
    }
    setSaving(false);
  };

  const onPage = list?.page === page ? list.found : null;
  const onPageSelected = new Set(
    onPage?.pictures.map((p) => p.index).filter((i) => selected.has(`${page}:${i}`)),
  );
  const review = usePdfReview({
    documentId,
    page,
    goTo: (to) => setPage(Math.min(Math.max(1, to), Math.max(1, pages))),
    onPage,
    drawn: drawn?.page === page ? drawn : null,
    onSaved: onPicturesSaved,
    explain: explained,
  });
  const showOverlay = review.open ? review.picking !== null : true;

  useEffect(() => {
    let closed = false;
    let task: ReturnType<typeof pdfjs.getDocument> | null = null;
    void (async () => {
      try {
        const data = await window.teka.readDocument(documentId);
        if (closed) return;
        task = pdfjs.getDocument({ data, enableXfa: false, useWasm: false });
        const loaded = await task.promise;
        if (!closed) setPdf(loaded);
      } catch (err) {
        if (closed) return;
        console.warn('[TEKA] Could not show a PDF:', err);
        setProblem(
          (err as Error).name === 'PasswordException'
            ? 'This PDF asks for a password, so TEKA cannot show it. Open it in your default app to type the password.'
            : explained(
                err,
                'TEKA could not show this PDF. The file was not changed. Try opening it in your default app.',
              ),
        );
      }
    })();
    return () => {
      closed = true;
      void task?.destroy();
    };
  }, [documentId]);

  useEffect(() => {
    if (!pdf) return undefined;
    let closed = false;
    let render: { cancel: () => void; promise: Promise<unknown> } | null = null;
    void (async () => {
      try {
        const current = await pdf.getPage(page);
        const canvas = canvasRef.current;
        if (closed || !canvas) return;
        const viewport = current.getViewport({ scale: zoom });
        const density = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * density);
        canvas.height = Math.floor(viewport.height * density);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        render = current.render({
          canvas,
          viewport,
          transform: [density, 0, 0, density, 0, 0],
        });
        await render.promise;
        if (closed) return;
        canvas.dataset.renderedPage = String(page);
        setProblem(null);
        setDrawn({
          page,
          zoom,
          viewport: viewport.transform as unknown as Matrix,
          width: Math.floor(viewport.width),
          height: Math.floor(viewport.height),
        });
      } catch (err) {
        if (closed) return;
        console.warn('[TEKA] Could not draw a PDF page:', err);
        setProblem('TEKA could not show this page. Try opening the PDF in your default app.');
      }
    })();
    return () => {
      closed = true;
      render?.cancel();
    };
  }, [pdf, page, zoom]);

  const turn = useCallback(
    (by: number): void => {
      setProblem(null);
      setPage((now) => Math.min(Math.max(1, now + by), Math.max(1, pages)));
    },
    [pages],
  );

  // On the window: a button that becomes disabled drops the focus, and the keys must still turn pages.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // In the artist's name field the arrows move the cursor.
      if (e.target instanceof HTMLInputElement && e.target.type === 'text') return;
      if (e.key === 'PageUp' || e.key === 'ArrowLeft') turn(-1);
      else if (e.key === 'PageDown' || e.key === 'ArrowRight') turn(1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [turn]);

  const step = (by: number): void =>
    setZoom((now) => ZOOMS[Math.min(Math.max(0, ZOOMS.indexOf(now) + by), ZOOMS.length - 1)]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="pdf-viewer"
      className="fixed inset-0 z-[60] flex flex-col"
      style={{ backgroundColor: 'var(--surface-panel)' }}
    >
      <div
        className="flex items-center gap-2 px-3 py-2 border-b"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <span className="flex-1 min-w-0 truncate font-serif text-[15px] text-[var(--text-primary)]">
          {title}
        </span>
        <button type="button" className={BUTTON} disabled={page <= 1} onClick={() => turn(-1)}>
          Previous page
        </button>
        <span data-testid="pdf-page" className="text-[12px] tabular-nums text-[var(--text-secondary)]">
          {pdf ? `${page} of ${pages}` : 'Opening…'}
        </span>
        <button type="button" className={BUTTON} disabled={page >= pages} onClick={() => turn(1)}>
          Next page
        </button>
        <button type="button" className={BUTTON} disabled={zoom === ZOOMS[0]} onClick={() => step(-1)}>
          Zoom out
        </button>
        <span data-testid="pdf-zoom" className="text-[12px] tabular-nums text-[var(--text-secondary)]">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className={BUTTON}
          disabled={zoom === ZOOMS[ZOOMS.length - 1]}
          onClick={() => step(1)}
        >
          Zoom in
        </button>
        {canPick && (
          <button
            type="button"
            className={BUTTON}
            disabled={!pdf}
            aria-pressed={review.open}
            onClick={review.toggleOpen}
          >
            {review.open ? 'Hide suggestions' : 'Review suggestions'}
          </button>
        )}
        <button type="button" className={BUTTON} onClick={onOpenExternally}>
          Open in default app
        </button>
        <button type="button" className={BUTTON} onClick={onClose} autoFocus>
          Close
        </button>
      </div>
      {problem && (
        <p role="alert" className="m-0 px-3 py-2 text-[12px] text-[var(--text-primary)]">
          {problem}
        </p>
      )}
      {canPick && pdf && !review.open && (
        <div
          className="flex flex-wrap items-center gap-2 px-3 py-2 border-b text-[12px] text-[var(--text-primary)]"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <span data-testid="pdf-selection-count" className="tabular-nums">
            {selected.size === 0
              ? 'Click a picture on the page to choose it.'
              : `${pictures(selected.size)} chosen`}
          </span>
          {onPage && onPage.unsupported > 0 && (
            <span className="text-[var(--text-secondary)]">
              {pictures(onPage.unsupported)} on this page cannot be picked.
            </span>
          )}
          {onPage?.pictures.map((p) => (
            <label key={p.index} className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={onPageSelected.has(p.index)}
                onChange={() => toggle(p.index)}
              />
              Picture {p.index + 1} ({p.width} × {p.height})
            </label>
          ))}
          <span className="flex-1" />
          <label className="flex items-center gap-1">
            By
            <input
              type="text"
              className="h-7 px-2 rounded-[5px] border border-[var(--border-hairline)] bg-transparent text-[var(--text-primary)]"
              value={artist}
              onChange={(e) => setArtist(e.target.value)}
            />
          </label>
          <button
            type="button"
            className={BUTTON}
            disabled={saving || selected.size === 0 || !artist.trim()}
            onClick={() => void save()}
          >
            {saving ? 'Saving…' : 'Save to vault'}
          </button>
          {notice && (
            <p role="status" className="m-0 basis-full">
              {notice}
            </p>
          )}
        </div>
      )}
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 overflow-auto p-4">
          <div className="relative w-fit mx-auto">
            <canvas ref={canvasRef} className="block bg-white" data-testid="pdf-canvas" />
            {/* Click targets from another zoom would sit over the wrong pictures. */}
            {onPage && drawn?.page === page && drawn.zoom === zoom && (
              <>
                {showOverlay && (
                  <PictureOverlay
                    key={`${page}:${review.open}`}
                    list={review.list ?? onPage}
                    viewport={drawn.viewport}
                    width={drawn.width}
                    height={drawn.height}
                    selected={review.picking ?? onPageSelected}
                    onToggle={review.open ? review.togglePicture : toggle}
                  />
                )}
                <SourceHighlight
                  list={review.list ?? onPage}
                  drawn={drawn}
                  zoom={zoom}
                  pictures={review.highlight.pictures}
                  boxes={review.highlight.boxes}
                />
              </>
            )}
          </div>
        </div>
        {review.panel}
      </div>
    </div>
  );
}
