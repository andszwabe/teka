import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useModalEscape } from '../../lib/modal-escape';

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
  onOpenExternally: () => void;
  onClose: () => void;
}

export default function PdfViewer({
  documentId,
  title,
  onOpenExternally,
  onClose,
}: PdfViewerProps): React.ReactElement {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [problem, setProblem] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pages = pdf?.numPages ?? 0;
  useModalEscape(true, onClose);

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
            : 'TEKA could not show this PDF. The file was not changed. Try opening it in your default app.',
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
        if (!closed) canvas.dataset.renderedPage = String(page);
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
      <div className="flex-1 overflow-auto p-4">
        <canvas ref={canvasRef} className="block mx-auto bg-white" data-testid="pdf-canvas" />
      </div>
    </div>
  );
}
