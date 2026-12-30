import React, { useState } from 'react';
import type { PortfolioLoadedRecord, PortfolioVersion } from '../../../shared/ipc';
import { READ_ONLY_MESSAGE, versionWorkCount } from '../shell/model';
import type { PortfolioController } from '../shell/usePortfolio';
import { SlidePreview } from './SlidePreview';
import { SlideStrip } from './SlideStrip';
import { usePreview } from './usePreview';
import { VersionActions } from './VersionActions';
import { VersionSettings } from './VersionSettings';
import { VersionWorks, withWorkMoved } from './VersionWorks';

interface Props {
  portfolio: PortfolioController;
  record: PortfolioLoadedRecord<PortfolioVersion>;
  /** Opens another tab, or Master when no id is given. */
  openVersion: (versionId?: string) => void;
}

const muted = { color: 'var(--text-muted)' };

/** Slide strip, large preview and settings for one version. Remounted for each version. */
export const VersionWorkspace: React.FC<Props> = ({ portfolio, record, openVersion }) => {
  const data = portfolio.data!;
  const version = record.data;
  const master = data.master.data;
  const readOnly = record.readOnly;
  const works = data.snapshot.works;
  const workIds = new Set(works.map((w) => w.id));

  // A new stamp for every save or reload, so the preview follows what is on disk.
  const stamp = `${data.master.revision} ${record.revision} ${portfolio.loadCount}`;
  const preview = usePreview(version.id, stamp);
  const [slideId, setSlideId] = useState<string | null>(null);

  const slides = preview.result?.deck.slides ?? [];
  const selectedIndex = Math.max(0, slides.findIndex((s) => s.id === slideId));
  const selected = slides[selectedIndex] ?? null;

  const change = (edit: (current: PortfolioVersion) => PortfolioVersion) =>
    void portfolio.saveVersion(version.id, edit);

  const notes = [
    ...new Set(
      [...(preview.result?.warnings ?? []), ...(preview.result?.missingImages ?? [])].map(
        (w) => w.message,
      ),
    ),
  ];

  return (
    <div data-testid="portfolio-version" className="flex-1 min-h-0 flex text-[13px]">
      <div className="w-[160px] min-[1100px]:w-[200px] shrink-0 overflow-y-auto p-2">
        <SlideStrip
          slides={slides}
          selectedId={selected?.id ?? null}
          workIds={workIds}
          readOnly={readOnly}
          onSelect={setSlideId}
          onMoveWork={(workId, targetId) =>
            change((v) => withWorkMoved(v, portfolio.order, workId, targetId))
          }
        />
      </div>

      <div className="flex-1 min-w-0 overflow-y-auto p-4 flex flex-col gap-2">
        {preview.error && (
          <p role="status" data-testid="portfolio-preview-error">
            {preview.error}{' '}
            <button type="button" className="underline underline-offset-2" onClick={preview.retry}>
              Try again
            </button>
          </p>
        )}
        {!preview.result ? (
          !preview.error && (
            <p data-testid="portfolio-preview-loading" style={muted}>
              Preparing the preview…
            </p>
          )
        ) : selected ? (
          <>
            <SlidePreview
              html={preview.result.html}
              slideId={selected.id}
              format={preview.result.format}
              label={`Preview of slide ${selectedIndex + 1}`}
            />
            <p role="status" data-testid="portfolio-preview-position" style={muted}>
              Slide {selectedIndex + 1} of {slides.length}
              {preview.updating ? ' · Updating preview…' : ''}
            </p>
          </>
        ) : (
          <p data-testid="portfolio-preview-empty" style={muted}>
            There is nothing to show in this version yet. Include at least one work with a photo.
          </p>
        )}
        {notes.map((note) => (
          <p key={note} data-testid="portfolio-preview-note" style={muted}>
            {note}
          </p>
        ))}
      </div>

      <aside
        aria-label="Version settings"
        className="w-[240px] min-[1100px]:w-[280px] shrink-0 overflow-y-auto p-3 flex flex-col gap-5"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-[15px] font-medium">Version</h2>
          <p data-testid="portfolio-version-count" style={muted}>
            Works in this version: {versionWorkCount(version, portfolio.order)}
          </p>
          {readOnly && <p data-testid="portfolio-version-read-only">{READ_ONLY_MESSAGE}</p>}
        </div>
        <VersionActions
          version={version}
          readOnly={readOnly}
          busy={portfolio.saving}
          onRename={(name) => portfolio.saveVersion(version.id, (v) => ({ ...v, name }))}
          onDuplicate={() =>
            void portfolio.duplicateVersion(version.id).then((id) => {
              if (id) openVersion(id);
            })
          }
          onDelete={() =>
            void portfolio.deleteVersion(version.id).then((deleted) => {
              if (deleted) openVersion();
            })
          }
        />
        <VersionSettings
          master={master}
          version={version}
          layouts={data.layouts}
          readOnly={readOnly}
          change={change}
        />
        <VersionWorks
          works={works}
          masterOrder={portfolio.order}
          master={master}
          version={version}
          readOnly={readOnly}
          change={change}
        />
      </aside>
    </div>
  );
};
