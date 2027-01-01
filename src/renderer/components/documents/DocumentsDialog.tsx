import React, { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { AddDocumentsResult, ArtistDocument } from '../../../shared/documents';
import type { LinkedArchive } from '../../../shared/linked-archive';
import { useModalEscape } from '../../lib/modal-escape';

const PdfViewer = lazy(() => import('./PdfViewer'));

const BUTTON =
  'h-7 px-2.5 text-[12px] rounded-[5px] border border-[var(--border-hairline)] bg-transparent text-[var(--text-primary)] cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40 disabled:cursor-default';

function plain(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  return err.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') || fallback;
}

function summary({ added, duplicates, failed }: AddDocumentsResult): string {
  const parts = [added === 1 ? '1 PDF added.' : `${added} PDFs added.`];
  if (duplicates > 0) parts.push(`${duplicates} already here, so nothing was added for them.`);
  for (const f of failed) parts.push(`${f.name}: ${f.message}`);
  return parts.join(' ');
}

function detail(doc: ArtistDocument): string {
  const parts: string[] = [];
  if (doc.pageCount !== null) parts.push(doc.pageCount === 1 ? '1 page' : `${doc.pageCount} pages`);
  if (doc.condition === 'encrypted') parts.push('Protected PDF');
  if (doc.condition === 'damaged') parts.push('May be damaged');
  if (!doc.available) parts.push('File not found in _documents');
  return parts.join(' · ');
}

interface DocumentsDialogProps {
  archive: LinkedArchive;
  /** True while the artist's vault is shown: the list can be read, nothing can be added. */
  readOnly: boolean;
  onClose: () => void;
  onPicturesSaved: () => void;
}

export function DocumentsDialog({
  archive,
  readOnly,
  onClose,
  onPicturesSaved,
}: DocumentsDialogProps): React.ReactElement {
  const [documents, setDocuments] = useState<ArtistDocument[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<ArtistDocument | null>(null);
  useModalEscape(true, onClose);

  const refresh = useCallback(async () => {
    try {
      setDocuments(await window.teka.listDocuments(archive.archiveId));
    } catch (err) {
      setNotice(plain(err, 'TEKA could not read the list of PDFs.'));
    }
  }, [archive.archiveId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const add = async (): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await window.teka.addDocuments(archive.archiveId);
      if (result) setNotice(summary(result));
    } catch (err) {
      setNotice(plain(err, 'TEKA could not add these PDFs.'));
    }
    await refresh();
    setBusy(false);
  };

  const openExternally = async (documentId: string): Promise<void> => {
    try {
      await window.teka.openDocument(documentId);
    } catch (err) {
      setViewing(null);
      setNotice(plain(err, 'TEKA could not open this PDF.'));
    }
  };

  const name = (doc: ArtistDocument): string => doc.title ?? doc.originalName;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="documents-title"
        data-testid="documents-dialog"
        className="w-full max-w-[640px] max-h-full flex flex-col rounded-[8px] border p-5 gap-3"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <h2
            id="documents-title"
            className="flex-1 min-w-0 m-0 truncate font-serif text-[18px] font-normal text-[var(--text-primary)]"
          >
            PDFs — {archive.name}
          </h2>
          {!readOnly && (
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void add()}>
              {busy ? 'Adding…' : 'Add PDFs…'}
            </button>
          )}
          <button type="button" className={BUTTON} onClick={onClose} autoFocus>
            Close
          </button>
        </div>
        {notice && (
          <p role="status" className="m-0 text-[12px] text-[var(--text-primary)]">
            {notice}
          </p>
        )}
        {documents?.length === 0 && (
          <p className="m-0 text-[12px] text-[var(--text-secondary)]">
            No PDFs yet. Added PDFs are copied into your own vault; the artist’s vault is not changed.
          </p>
        )}
        <ul className="m-0 p-0 list-none overflow-auto">
          {documents?.map((doc) => (
            <li
              key={doc.documentId}
              data-testid="document-row"
              className="flex items-center gap-2 py-2 border-t border-[var(--border-hairline)]"
            >
              <div className="flex-1 min-w-0">
                <div className="truncate text-[13px] text-[var(--text-primary)]">{name(doc)}</div>
                <div className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {detail(doc)}
                </div>
              </div>
              <button
                type="button"
                className={BUTTON}
                disabled={!doc.available}
                onClick={() => setViewing(doc)}
              >
                View
              </button>
              <button
                type="button"
                className={BUTTON}
                disabled={!doc.available}
                onClick={() => void openExternally(doc.documentId)}
              >
                Open in default app
              </button>
            </li>
          ))}
        </ul>
      </div>
      {viewing && (
        <div onClick={(e) => e.stopPropagation()}>
          <Suspense fallback={null}>
            <PdfViewer
              documentId={viewing.documentId}
              title={name(viewing)}
              artistName={archive.name}
              canPick={!readOnly}
              onPicturesSaved={onPicturesSaved}
              onOpenExternally={() => void openExternally(viewing.documentId)}
              onClose={() => setViewing(null)}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
