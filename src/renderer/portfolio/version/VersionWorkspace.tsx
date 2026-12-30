import React from 'react';
import type { PortfolioLoadedRecord, PortfolioVersion } from '../../../shared/ipc';
import { ObsoleteAdjustments } from '../adjustments/ObsoleteAdjustments';
import { PhotoPanel } from '../adjustments/PhotoPanel';
import { SlidePanel } from '../adjustments/SlidePanel';
import { READ_ONLY_MESSAGE, versionWorkCount } from '../shell/model';
import type { PortfolioController } from '../shell/usePortfolio';
import { SlidePreview } from './SlidePreview';
import { SlideStrip } from './SlideStrip';
import { usePreview } from './usePreview';
import { useSlideSelection } from './useSlideSelection';
import { VersionActions } from './VersionActions';
import { VersionSettings } from './VersionSettings';
import { VersionWorks, withWorkMoved } from './VersionWorks';

interface Props {
  portfolio: PortfolioController;
  record: PortfolioLoadedRecord<PortfolioVersion>;
  /** Opens another tab, or Master when no id is given. */
  openVersion: (versionId?: string) => void;
  openArtwork: (workId: string) => void;
  /** The slide last looked at, so coming back from Browse returns to it. */
  rememberedSlideId: string | null;
  rememberSlide: (slideId: string | null) => void;
  onManageLayouts?: () => void;
}

const muted = { color: 'var(--text-muted)' };

/** Slide strip, large preview and settings for one version. Remounted for each version. */
export const VersionWorkspace: React.FC<Props> = ({
  portfolio,
  record,
  openVersion,
  openArtwork,
  rememberedSlideId,
  rememberSlide,
  onManageLayouts,
}) => {
  const data = portfolio.data!;
  const version = record.data;
  const master = data.master.data;
  const readOnly = record.readOnly;
  const works = data.snapshot.works;
  const workIds = new Set(works.map((w) => w.id));

  // A new stamp for every save or reload, so the preview follows what is on disk.
  const stamp = `${data.master.revision} ${record.revision} ${portfolio.loadCount}`;
  const preview = usePreview(version.id, stamp);

  const slides = preview.result?.deck.slides ?? [];
  const selection = useSlideSelection(slides, rememberedSlideId, rememberSlide);
  const { slide: selected, index: selectedIndex, photo, level } = selection;

  const change = (edit: (current: PortfolioVersion) => PortfolioVersion) =>
    void portfolio.saveVersion(version.id, edit);

  const warnings = preview.result?.warnings ?? [];
  const fallbackWarnings = [
    ...new Set(warnings.filter((w) => w.kind === 'layout-fallback').map((w) => w.message)),
  ];
  // Adjustments that no longer apply have their own list, with a way to clear them.
  const notes = [
    ...new Set(
      [
        ...warnings.filter(
          (w) =>
            w.kind !== 'orphaned-pin' &&
            w.kind !== 'missing-shot-in-pin' &&
            w.kind !== 'layout-fallback',
        ),
        ...(preview.result?.missingImages ?? []),
      ].map((w) => w.message),
    ),
  ];

  const levels = [
    { id: 'version', label: 'Version', open: selection.showVersion },
    {
      id: 'slide',
      label: `Slide ${selectedIndex + 1}`,
      open: () => selected && selection.selectSlide(selected.id),
    },
    { id: 'photo', label: 'Photo', open: () => undefined },
  ];
  const shownLevels = levels.slice(0, level === 'photo' ? 3 : selected ? 2 : 1);
  const shared = {
    master,
    version,
    works,
    readOnly,
    change,
    openArtwork,
    openMaster: () => openVersion(),
  };

  return (
    <div data-testid="portfolio-version" className="flex-1 min-h-0 flex text-[13px]">
      <div className="w-[160px] min-[1100px]:w-[200px] shrink-0 overflow-y-auto p-2">
        <SlideStrip
          slides={slides}
          selectedId={selected?.id ?? null}
          workIds={workIds}
          readOnly={readOnly}
          onSelect={selection.selectSlide}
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
        {fallbackWarnings.map((warning) => (
          <p
            key={warning}
            role="alert"
            data-testid="portfolio-layout-fallback-warning"
            className="text-[12px]"
            style={{ color: 'var(--color-danger, #b42318)' }}
          >
            {warning}
          </p>
        ))}
        {notes.map((note) => (
          <p key={note} data-testid="portfolio-preview-note" style={muted}>
            {note}
          </p>
        ))}
        {preview.result && (
          <ObsoleteAdjustments
            warnings={warnings}
            version={version}
            works={works}
            readOnly={readOnly}
            change={change}
          />
        )}
      </div>

      <aside
        aria-label={`${level === 'version' ? 'Version' : level === 'slide' ? 'Slide' : 'Photo'} settings`}
        className="w-[240px] min-[1100px]:w-[280px] shrink-0 overflow-y-auto p-3 flex flex-col gap-5"
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || level === 'version') return;
          e.stopPropagation();
          if (level === 'photo') selection.selectPhoto(null);
          else selection.showVersion();
        }}
      >
        <div className="flex flex-col gap-1">
          <nav aria-label="Settings level" className="flex items-baseline gap-3">
            {shownLevels.map(({ id, label, open }) => (
              <button
                key={id}
                type="button"
                data-testid={`portfolio-level-${id}`}
                aria-current={level === id ? 'true' : undefined}
                className={level === id ? 'text-[15px] font-medium' : 'hover:underline'}
                style={level === id ? undefined : muted}
                onClick={open}
              >
                {label}
              </button>
            ))}
          </nav>
          {level === 'version' && (
            <p data-testid="portfolio-version-count" style={muted}>
              Works in this version: {versionWorkCount(version, portfolio.order)}
            </p>
          )}
          {readOnly && <p data-testid="portfolio-version-read-only">{READ_ONLY_MESSAGE}</p>}
        </div>
        {level === 'slide' && selected && (
          <SlidePanel
            key={selected.id}
            slide={selected}
            layouts={data.layouts}
            onSelectPhoto={selection.selectPhoto}
            {...shared}
          />
        )}
        {level === 'photo' && selected && photo && (
          <PhotoPanel
            key={photo.shotId}
            slide={selected}
            image={photo}
            onHidden={() => selection.selectPhoto(null)}
            {...shared}
          />
        )}
        {level === 'version' && (
          <>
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
              onManageLayouts={onManageLayouts}
            />
            <VersionWorks
              works={works}
              masterOrder={portfolio.order}
              master={master}
              version={version}
              readOnly={readOnly}
              change={change}
            />
          </>
        )}
      </aside>
    </div>
  );
};
