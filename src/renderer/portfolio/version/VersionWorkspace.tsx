import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import type { PortfolioLoadedRecord, PortfolioVersion } from '../../../shared/ipc';
import type { DraftStore } from '../../lib/draft-store';
import type { VersionNameDraft } from './name-draft';
import { isEditableFocusTarget } from '../../lib/keyboard-focus';
import { ObsoleteAdjustments } from '../adjustments/ObsoleteAdjustments';
import { PhotoPanel } from '../adjustments/PhotoPanel';
import { SlidePanel } from '../adjustments/SlidePanel';
import { READ_ONLY_MESSAGE, versionWorkCount } from '../shell/model';
import type { PortfolioController } from '../shell/usePortfolio';
import { themeSample } from '../ThemePreview';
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
  /** TEKA's accent colour; the preview is drawn again when it changes. */
  vaultAccent?: string | null;
  /** Opens another tab, or Master when no id is given. */
  openVersion: (versionId?: string) => void;
  openArtwork: (workId: string) => void;
  nameDrafts: DraftStore<VersionNameDraft>;
  nameDraftKey: string;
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
  vaultAccent,
  openVersion,
  openArtwork,
  nameDrafts,
  nameDraftKey,
  rememberedSlideId,
  rememberSlide,
  onManageLayouts,
}) => {
  const data = portfolio.data!;
  const version = record.data;
  const master = data.master.data;
  const readOnly = record.readOnly;
  const works = data.snapshot.works;
  const workIds = useMemo(() => new Set(works.map((w) => w.id)), [works]);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const levelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const pendingLevelFocusRef = useRef<string | null>(null);

  // A new stamp for every save or reload, so the preview follows what is on disk.
  const stamp = `${data.master.revision} ${record.revision} ${portfolio.loadCount} ${vaultAccent ?? ''}`;
  const preview = usePreview(version.id, stamp);

  const slides = preview.result?.deck.slides ?? [];
  const selection = useSlideSelection(slides, rememberedSlideId, rememberSlide);
  const { slide: selected, index: selectedIndex, photo, level } = selection;

  useEffect(() => {
    const target = pendingLevelFocusRef.current;
    if (!target || target !== level) return;
    pendingLevelFocusRef.current = null;
    levelRefs.current[level]?.focus();
  }, [level]);

  const change = useCallback(
    (edit: (current: PortfolioVersion) => PortfolioVersion) =>
      void portfolio.saveVersion(version.id, edit),
    [portfolio, version.id],
  );

  const handleMoveWork = useCallback(
    (workId: string, targetId: string) =>
      change((v) => withWorkMoved(v, portfolio.order, workId, targetId)),
    [change, portfolio.order],
  );

  const warnings = preview.result?.warnings;
  const missingImages = preview.result?.missingImages;
  const fallbackWarnings = useMemo(
    () => [
      ...new Set(
        (warnings ?? []).filter((w) => w.kind === 'layout-fallback').map((w) => w.message),
      ),
    ],
    [warnings],
  );
  // Adjustments that no longer apply have their own list, with a way to clear them.
  const notes = useMemo(
    () => [
      ...new Set(
        [
          ...(warnings ?? []).filter(
            (w) =>
              w.kind !== 'orphaned-pin' &&
              w.kind !== 'missing-shot-in-pin' &&
              w.kind !== 'layout-fallback',
          ),
          ...(missingImages ?? []),
        ].map((w) => w.message),
      ),
    ],
    [warnings, missingImages],
  );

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
    <div data-testid="portfolio-version" className="teka-portfolio-workspace">
      <div ref={stripRef} className="teka-portfolio-strip">
        <SlideStrip
          slides={slides}
          selectedId={selected?.id ?? null}
          workIds={workIds}
          readOnly={readOnly}
          onSelect={selection.selectSlide}
          onMoveWork={handleMoveWork}
          emptyReady={preview.result !== null}
          scrollContainerRef={stripRef}
        />
      </div>

      <div role="region" aria-label="Slide preview" className="teka-portfolio-stage">
        {preview.error && (
          <p role="alert" data-testid="portfolio-preview-error" style={{ color: 'var(--alert-error)' }}>
            {preview.error}{' '}
            <button
              type="button"
              data-testid="portfolio-preview-retry"
              className="underline underline-offset-2"
              style={{ color: 'var(--text-primary)' }}
              onClick={preview.retry}
            >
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
            <div className="flex-1 min-h-[220px] min-w-0 w-full flex items-center justify-center">
              <SlidePreview
                html={preview.result.html}
                slideId={selected.id}
                format={preview.result.format}
                label={`Preview of slide ${selectedIndex + 1}`}
              />
            </div>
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
            style={{ color: 'var(--alert-error)' }}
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
            warnings={warnings ?? []}
            version={version}
            works={works}
            readOnly={readOnly}
            change={change}
          />
        )}
      </div>

      <aside
        aria-label={`${level === 'version' ? 'Version' : level === 'slide' ? 'Slide' : 'Photo'} settings`}
        className="teka-portfolio-settings"
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || level === 'version') return;
          if (isEditableFocusTarget(e.target)) {
            e.preventDefault();
            e.stopPropagation();
            (e.target as HTMLElement).blur?.();
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          if (level === 'photo') {
            pendingLevelFocusRef.current = 'slide';
            selection.selectPhoto(null);
          } else {
            pendingLevelFocusRef.current = 'version';
            selection.showVersion();
          }
        }}
      >
        <div className="flex flex-col gap-1">
          <nav aria-label="Settings level" className="flex flex-wrap items-baseline gap-3">
            {shownLevels.map(({ id, label, open }) => (
              <button
                key={id}
                ref={(el) => {
                  levelRefs.current[id] = el;
                }}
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
              Works in this version: {versionWorkCount(version, portfolio.order, master.excludedWorks)}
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
              drafts={nameDrafts}
              draftKey={nameDraftKey}
              onRename={(name) => portfolio.saveVersion(version.id, (v) => ({ ...v, name }))}
              onDuplicate={() =>
                void portfolio.duplicateVersion(version.id).then((id) => {
                  if (id) openVersion(id);
                })
              }
              onDelete={() =>
                void portfolio.deleteVersion(version.id).then((deleted) => {
                  if (!deleted) return;
                  nameDrafts.delete(nameDraftKey);
                  openVersion();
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
              addedFonts={data.addedFonts}
              onFontsChanged={() => void portfolio.reload()}
              themeSample={themeSample({
                snapshot: data.snapshot,
                master,
                version,
                order: portfolio.order,
              })}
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
