import React, { useRef, useState } from 'react';
import type { WebsiteKitMissingItem, WebsiteKitSummary } from '../../../shared/ipc';
import { trapDialogTabKey, useDialogFocus } from '../focusTrap';
import { countLabel } from './model';

/** Rows shown before "Show all", so a large portfolio opens quickly. */
const FIRST_ROWS = 20;

const link = 'text-[13px] underline-offset-2 hover:underline';
const muted = { color: 'var(--text-secondary)' };

const Rows: React.FC<{ testId: string; rows: string[] }> = ({ testId, rows }) => {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST_ROWS);
  return (
    <>
      <ul data-testid={testId} className="flex flex-col gap-0.5">
        {shown.map((row, i) => (
          <li key={i} className="break-words">
            {row}
          </li>
        ))}
      </ul>
      {shown.length < rows.length && (
        <button
          type="button"
          data-testid={`${testId}-all`}
          className={`${link} self-start`}
          onClick={() => setAll(true)}
        >
          Show all {rows.length}
        </button>
      )}
    </>
  );
};

const missingRows = (items: WebsiteKitMissingItem[]) =>
  items.map((item) => `${item.name}: ${item.fields.join(', ')}`);

const Missing: React.FC<{ missing: WebsiteKitSummary['missing'] }> = ({ missing }) => {
  const { artistName, works, events, photoCaptions, photoDescriptions } = missing;
  const none =
    !artistName && !works.length && !events.length && !photoCaptions && !photoDescriptions;
  return (
    <section data-testid="website-review-missing" className="flex flex-col gap-1">
      <h3 className="font-medium">Missing texts</h3>
      {none ? (
        <p style={muted}>No texts are missing.</p>
      ) : (
        <p style={muted}>These will be left blank on your website. You can still export.</p>
      )}
      {artistName && <p>The artist name is blank.</p>}
      {works.length > 0 && (
        <>
          <p>{countLabel(works.length, 'work')} with missing texts:</p>
          <Rows testId="website-review-missing-works" rows={missingRows(works)} />
        </>
      )}
      {events.length > 0 && (
        <>
          <p>{countLabel(events.length, 'exhibition or event', 'exhibitions and events')} with missing texts:</p>
          <Rows testId="website-review-missing-events" rows={missingRows(events)} />
        </>
      )}
      {photoCaptions > 0 && <p>{countLabel(photoCaptions, 'photo')} without a caption.</p>}
      {photoDescriptions > 0 && (
        <p>{countLabel(photoDescriptions, 'photo')} without a description.</p>
      )}
    </section>
  );
};

function changeRows(comparison: WebsiteKitSummary['comparison']): string[] {
  if (comparison.status !== 'compared') return [];
  const { added, removed, changed, events, artistName, workOrder } = comparison.changes;
  return [
    ...added.map((name) => `Added: ${name}`),
    ...removed.map((name) => `Removed: ${name}`),
    ...changed.map((work) => `Changed: ${work.name} (${work.parts.join(', ')})`),
    ...events.map((event) => `Exhibition or event: ${event}`),
    ...(artistName ? ['The artist name changed.'] : []),
    ...(workOrder ? ['The order of works changed.'] : []),
  ];
}

const Changes: React.FC<{ comparison: WebsiteKitSummary['comparison'] }> = ({ comparison }) => {
  const rows = changeRows(comparison);
  return (
    <section data-testid="website-review-changes" className="flex flex-col gap-1">
      <h3 className="font-medium">Changes since your last website kit</h3>
      {comparison.status === 'none' && (
        <p style={muted}>There is no earlier website kit in this vault to compare with.</p>
      )}
      {comparison.status === 'unreadable' && (
        <p style={muted}>
          TEKA cannot compare with the website files already in this vault, so changes are not
          listed.
        </p>
      )}
      {comparison.status === 'compared' && (
        <>
          {rows.length === 0 ? (
            <p style={muted}>No changes to texts, the list of photos or the order.</p>
          ) : (
            <Rows testId="website-review-change-list" rows={rows} />
          )}
          <p style={muted}>Edits to the pictures themselves are not compared.</p>
        </>
      )}
    </section>
  );
};

interface Props {
  summary: WebsiteKitSummary;
  onExport: () => void;
  onCancel: () => void;
}

export const WebsiteExportReview: React.FC<Props> = ({ summary, onExport, onCancel }) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocus(true, dialogRef, cancelRef);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="website-review-title"
        data-testid="website-export-review"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
            return;
          }
          trapDialogTabKey(e, dialogRef.current);
        }}
        className="w-full max-w-xl max-h-[85vh] border rounded-[8px] p-6 flex flex-col gap-4 text-[13px]"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        <h2 id="website-review-title" className="text-[15px] font-medium">
          Check before website export
        </h2>
        <div className="min-h-0 overflow-y-auto flex flex-col gap-4">
          <section className="flex flex-col gap-1">
            <h3 className="font-medium" data-testid="website-review-counts">
              Going out: {countLabel(summary.workCount, 'work')},{' '}
              {countLabel(summary.imageCount, 'photo')}
            </h3>
            {summary.workCount === 0 ? (
              <p style={muted}>
                The website kit will have no works. Mark photos for Website in Browse to include
                them.
              </p>
            ) : (
              <Rows
                testId="website-review-works"
                rows={summary.works.map(
                  (work) => `${work.name} (${countLabel(work.imageCount, 'photo')})`,
                )}
              />
            )}
          </section>
          <Missing missing={summary.missing} />
          <Changes comparison={summary.comparison} />
        </div>
        <div className="flex justify-end gap-4 border-t border-[var(--border-hairline)] pt-3">
          <button
            ref={cancelRef}
            type="button"
            data-testid="website-review-cancel"
            className={link}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="website-review-export"
            className="px-2.5 py-1 rounded-[5px] text-[13px] bg-[var(--state-selected)]"
            onClick={onExport}
          >
            Export
          </button>
        </div>
      </div>
    </div>
  );
};
