import React, { useEffect, useState } from 'react';
import { formatIsoDate } from '../../shared/date-format';
import type { ExhibitionList, ExhibitionView } from '../../shared/exhibitions';
import type { VaultState } from '../../shared/types';
import { useDateFormat } from './DateField';

/** The curator's Home. It is not a registered mode, so the top bar gets no extra button. */
export const CURATOR_START_MODE_ID = 'curator-start';

export interface CuratorStartViewProps {
  /** Changes when saved data may have changed, or Home was pressed; the list is read again. */
  dataRevision: string;
  archives: NonNullable<VaultState['archives']>;
  onOpenArchive: (archiveId: string) => void;
  onAddArchive: () => void;
  onOpenExhibition: (exhibition: ExhibitionView) => void;
  onAddExhibition: () => void;
}

const headingClass = 'font-editorial text-[22px] font-normal m-0 text-[var(--text-primary)]';
const buttonClass =
  'h-7 px-2.5 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)] cursor-pointer hover:bg-[var(--state-hover)] shrink-0';
const rowClass =
  'w-full text-left px-3 py-2.5 border-0 border-b border-solid border-[var(--border-hairline)] bg-transparent cursor-pointer text-[var(--text-primary)] hover:bg-[var(--state-hover)]';
const noteClass = 'text-[12px] text-[var(--text-muted)] m-0';

export const CuratorStartView: React.FC<CuratorStartViewProps> = ({
  dataRevision,
  archives,
  onOpenArchive,
  onAddArchive,
  onOpenExhibition,
  onAddExhibition,
}) => {
  const [list, setList] = useState<ExhibitionList | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const dateFormat = useDateFormat();

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const reply = await window.teka.listExhibitions();
        if (!active) return;
        if (reply.ok) setList(reply.value);
        setMessage(reply.ok ? null : reply.message);
      } catch {
        if (active) {
          setMessage(
            'TEKA could not read your exhibitions. Nothing was changed. Press Home to try again.',
          );
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [dataRevision]);

  return (
    <main data-testid="curator-start-view" className="flex-1 min-w-0 overflow-y-auto p-8">
      <div className="max-w-[960px] mx-auto grid grid-cols-1 md:grid-cols-2 gap-10">
        <section aria-labelledby="curator-start-archives" className="flex flex-col gap-3 min-w-0">
          <div className="flex items-center justify-between gap-3">
            <h2 id="curator-start-archives" className={headingClass}>
              Artist archives
            </h2>
            <button
              type="button"
              data-testid="curator-start-add-archive"
              className={buttonClass}
              onClick={onAddArchive}
            >
              Add archive…
            </button>
          </div>
          <p className={noteClass}>Artists’ own vaults. You can look and copy, not change.</p>
          {archives.length === 0 && <p className={noteClass}>No archives yet.</p>}
          <div className="flex flex-col">
            {archives.map((archive) => (
              <button
                key={archive.archiveId}
                type="button"
                data-testid="curator-start-archive"
                title={archive.path}
                className={rowClass}
                onClick={() => onOpenArchive(archive.archiveId)}
              >
                <div className="font-editorial text-[15px] truncate">{archive.name}</div>
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="curator-start-exhibitions" className="flex flex-col gap-3 min-w-0">
          <div className="flex items-center justify-between gap-3">
            <h2 id="curator-start-exhibitions" className={headingClass}>
              My exhibitions
            </h2>
            <button
              type="button"
              data-testid="curator-start-add-exhibition"
              className={buttonClass}
              onClick={onAddExhibition}
            >
              Add exhibition
            </button>
          </div>
          <p className={noteClass}>Exhibitions you have curated.</p>
          {message && (
            <p role="alert" className="text-[12px] m-0">
              {message}
            </p>
          )}
          {list?.exhibitions.length === 0 && <p className={noteClass}>No exhibitions yet.</p>}
          <div className="flex flex-col">
            {list?.exhibitions.map((entry) => (
              <button
                key={entry.record.eventId}
                type="button"
                data-testid="curator-start-exhibition"
                className={rowClass}
                onClick={() => onOpenExhibition(entry)}
              >
                <div className="font-editorial text-[15px] truncate">{entry.record.title}</div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">
                  {[
                    entry.record.status === 'past' ? 'Past' : 'Planned',
                    formatIsoDate(entry.record.startDate, dateFormat),
                    entry.record.venue,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </button>
            ))}
          </div>
          {list?.problems.map((problem) => (
            <p key={problem} className="text-[11px] text-[var(--text-secondary)] m-0">
              {problem}
            </p>
          ))}
        </section>
      </div>
    </main>
  );
};
