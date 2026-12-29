import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  EventDetail,
  EventSummary,
  ImageStack as ImageStackModel,
  RecordDisagreement,
} from '../../shared/types';
import { formatIsoDate, type ResolvedDateFormat } from '../../shared/date-format';
import { ONLY_IN_DRIVE_HELP, ONLY_IN_DRIVE_LABEL, countWords } from '../../shared/plain-words';
import { DisagreementsNotice, type EventCorrectionActions } from './DisagreementsNotice';
import { EmptyVault } from './EmptyVault';
import { ImageStack } from './ImageStack';
import { ARROW_CARD_FOCUS_CLASS, useArrowCards } from '../lib/arrow-cards';
import { useDateFormat } from './DateField';

export const EVENT_INSTALLATION_VIEWS_COLUMNS = 3;
export const EVENT_ARTWORKS_GRID_COLUMNS = 5;

export function isManuallyAddedEventArtwork(
  artworkInvNo: string,
  views: readonly ImageStackModel[],
): boolean {
  const target = artworkInvNo.trim();
  if (!target) return false;
  for (const view of views) {
    if (view.assetRole === 'sync_conflict') continue;
    const entries = view.metadata?.artworks;
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.invNo?.trim() === target) {
        return false;
      }
    }
  }
  return true;
}

interface EventsViewProps extends EventCorrectionActions {
  events: EventSummary[];
  /** The vault holds no photos at all; an empty list then leads to Import. */
  vaultEmpty?: boolean;
  filtered?: boolean;
  onImport?: () => void;
  detail: EventDetail | null;
  disagreements?: readonly RecordDisagreement[];
  focusedShotKey?: string | null;
  selectedShotKeys: string[];
  onSelectEvent: (eventId: string | null) => void;
  onOpenArtwork: (invNo: string) => void;
  onSelectStack: (shotKey: string) => void;
  /** An arrow key reached this shot. Unlike a click it never changes the selection. */
  onFocusStack?: (shotKey: string) => void;
  onToggleSelectStack?: (shotKey: string) => void;
  onOpenLoupe: (shotKey: string) => void;
  showStackIndicators?: boolean;
  headingTitle: string;
  headingSubtitle: string;
}

function formatKindLabel(kind: EventSummary['kind']): string {
  if (!kind) return 'Event';
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

function formatCompositionLabel(comp: EventSummary['composition']): string | null {
  if (!comp) return null;
  return comp.charAt(0).toUpperCase() + comp.slice(1);
}

/** Marks an event guessed from folder and file names; it disappears once the event is saved. */
const UnconfirmedLabel: React.FC = () => (
  <span
    data-testid="event-unconfirmed"
    title="Guessed from the folder name. Open the event, choose Edit event and save to confirm it."
    className="text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 border shrink-0"
    style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
  >
    Unconfirmed
  </span>
);

function formatEventDateRange(
  openingDate: string | null | undefined,
  closingDate: string | null | undefined,
  preference: ResolvedDateFormat,
): string | null {
  const open = formatIsoDate(openingDate, preference) || openingDate?.trim() || null;
  const close = formatIsoDate(closingDate, preference) || closingDate?.trim() || null;
  if (open && close) return `${open} – ${close}`;
  if (open) return `Opens ${open}`;
  if (close) return `Closes ${close}`;
  return null;
}

export const EventsView: React.FC<EventsViewProps> = ({
  events,
  vaultEmpty = false,
  filtered = false,
  onImport,
  detail,
  disagreements: disagreementsProp,
  focusedShotKey = null,
  selectedShotKeys,
  onSelectEvent,
  onOpenArtwork,
  onSelectStack,
  onFocusStack,
  onToggleSelectStack,
  onOpenLoupe,
  onEditEvent,
  onCorrectEvent,
  showStackIndicators = false,
  headingTitle,
  headingSubtitle,
}) => {
  const selectedSet = useMemo(() => new Set(selectedShotKeys), [selectedShotKeys]);
  const selectionMode = selectedShotKeys.length > 0;
  const dateFormat = useDateFormat();
  const [fetchedDisagreements, setFetchedDisagreements] = useState<RecordDisagreement[]>([]);
  const detailEventId = detail?.event.eventId ?? null;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useArrowCards({
    containerRef: scrollRef,
    focusedShotKey,
    onFocusShot: onFocusStack,
    onOpenLoupe,
  });

  useEffect(() => {
    if (disagreementsProp !== undefined || !detailEventId) {
      setFetchedDisagreements([]);
      return;
    }
    if (typeof window === 'undefined' || typeof window.teka?.listDisagreements !== 'function') {
      setFetchedDisagreements([]);
      return;
    }
    let active = true;
    void window.teka
      .listDisagreements({ entityType: 'event', entityId: detailEventId })
      .then((list) => {
        if (active) setFetchedDisagreements(list);
      })
      .catch(() => {
        if (active) setFetchedDisagreements([]);
      });
    return () => {
      active = false;
    };
  }, [disagreementsProp, detailEventId]);

  const eventDisagreements = useMemo(() => {
    if (!detailEventId) return [];
    return (disagreementsProp ?? fetchedDisagreements).filter(
      (item) => item.entityType === 'event' && item.entityId === detailEventId,
    );
  }, [disagreementsProp, fetchedDisagreements, detailEventId]);

  if (detail) {
    const { event, views, artworks, texts } = detail;
    const compLabel = formatCompositionLabel(event.composition);
    const dateRange = formatEventDateRange(event.openingDate, event.closingDate, dateFormat);
    const headerThumb =
      event.previewFile && !event.previewFile.isDataless
        ? `thumb://asset/${encodeURIComponent(event.previewFile.fileId)}?size=grid`
        : null;
    const metaLine = [
      event.year,
      event.venue,
      [event.city, event.country].filter(Boolean).join(', ') || null,
      event.curators[0] ? `Curator: ${event.curators[0]}` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    return (
      <main data-testid="event-detail-view" className="flex-1 flex flex-col min-w-0 min-h-0">
        <div
          className="px-6 py-4 border-b flex items-center justify-between gap-4 shrink-0"
          style={{
            backgroundColor: 'var(--surface-app)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="min-w-0 flex items-center gap-4">
            <div
              data-testid="event-detail-thumbnail"
              className="w-20 h-20 shrink-0 border flex items-center justify-center overflow-hidden"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--surface-panel)',
              }}
            >
              {headerThumb ? (
                <img
                  src={headerThumb}
                  alt={event.title}
                  className="w-full h-full object-contain"
                />
              ) : (
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {event.previewFile?.isDataless ? 'Drive' : 'No view'}
                </span>
              )}
            </div>
            <div className="min-w-0 flex flex-col gap-1">
            <div className="flex items-center gap-2 mb-1">
              <button
                type="button"
                data-testid="event-detail-back"
                onClick={() => onSelectEvent(null)}
                className="text-[11px] px-2 py-0.5 border cursor-pointer"
                style={{
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                  backgroundColor: 'var(--surface-panel)',
                }}
              >
                ← All Events
              </button>
              {onEditEvent && (
                <button
                  type="button"
                  data-testid="event-edit"
                  onClick={() => onEditEvent(event.eventId)}
                  className="text-[11px] px-2 py-0.5 border cursor-pointer"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                    backgroundColor: 'var(--surface-panel)',
                  }}
                >
                  Edit event
                </button>
              )}
              {event.kind && (
                <span
                  className="text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 border"
                  style={{
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {formatKindLabel(event.kind)}
                </span>
              )}
              {compLabel && (
                <span
                  className="text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 border"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {compLabel}
                </span>
              )}
              {event.unconfirmed && <UnconfirmedLabel />}
            </div>
            <h1 className="font-editorial text-[26px] font-normal leading-tight truncate m-0">
              {event.title}
            </h1>
            {metaLine && (
              <p className="text-[12px] m-0 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                {metaLine}
              </p>
            )}
            {dateRange && (
              <p
                data-testid="event-detail-dates"
                className="text-[11px] m-0 tabular-nums"
                style={{ color: 'var(--text-muted)' }}
              >
                {dateRange}
              </p>
            )}
            {event.participants && event.participants.length > 0 && (
              <p className="text-[11px] m-0" style={{ color: 'var(--text-muted)' }}>
                With artists: {event.participants.map((p) => p.name).join(', ')}
              </p>
            )}
            </div>
          </div>

          <div className="text-[12px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
            {event.artworkCount} {event.artworkCount === 1 ? 'artwork' : 'artworks'} · {event.viewCount}{' '}
            {event.viewCount === 1 ? 'view' : 'views'} · {event.fileCount}{' '}
            {event.fileCount === 1 ? 'file' : 'files'}
          </div>
        </div>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-5 flex flex-col gap-7">
          <DisagreementsNotice
            disagreements={eventDisagreements}
            onEditEvent={onEditEvent}
            onCorrectEvent={onCorrectEvent}
          />
          {/* 1. Installation views */}
          <section data-testid="event-installation-views" className="flex flex-col gap-3">
            <div
              className="flex items-baseline justify-between border-b pb-1.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <h2 className="font-editorial text-[20px] font-normal m-0">Installation views</h2>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {views.length}
              </span>
            </div>
            {views.length === 0 ? (
              <div className="text-[12px] py-2" style={{ color: 'var(--text-muted)' }}>
                No installation views linked to this event.
              </div>
            ) : (
              <div
                data-testid="event-installation-views-grid"
                data-columns={EVENT_INSTALLATION_VIEWS_COLUMNS}
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${EVENT_INSTALLATION_VIEWS_COLUMNS}, minmax(0, 1fr))`,
                  gap: '16px',
                }}
              >
                {views.map((stack) => (
                  <ImageStack
                    key={stack.shotKey}
                    stack={stack}
                    arrowCard
                    focused={focusedShotKey === stack.shotKey}
                    selected={selectedSet.has(stack.shotKey)}
                    selectionMode={selectionMode}
                    showStackIndicators={showStackIndicators}
                    onSelect={() => onSelectStack(stack.shotKey)}
                    onToggleSelect={
                      onToggleSelectStack ? () => onToggleSelectStack(stack.shotKey) : undefined
                    }
                    onOpenLoupe={() => onOpenLoupe(stack.shotKey)}
                  />
                ))}
              </div>
            )}
          </section>

          {/* 2. Artworks in this event (5-column card grid; D-125 orange indicator for manually-added works) */}
          <section data-testid="event-works-in-show" className="flex flex-col gap-3">
            <div
              className="flex items-baseline justify-between border-b pb-1.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <h2 className="font-editorial text-[20px] font-normal m-0">Artworks in this event</h2>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {artworks.length}
              </span>
            </div>

            {artworks.length === 0 ? (
              <div className="text-[12px] py-2" style={{ color: 'var(--text-muted)' }}>
                No artworks linked to this event yet.
              </div>
            ) : (
              <div
                data-testid="event-works-in-show-grid"
                data-columns={EVENT_ARTWORKS_GRID_COLUMNS}
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${EVENT_ARTWORKS_GRID_COLUMNS}, minmax(0, 1fr))`,
                  gap: '16px',
                }}
              >
                {artworks.map(({ artwork, shots }) => {
                  const isManuallyAdded = isManuallyAddedEventArtwork(artwork.artworkInvNo, views);
                  const thumb = artwork.thumbnailFile ?? null;
                  const isCloud = Boolean(thumb?.isDataless);
                  const thumbUrl =
                    thumb && !isCloud
                      ? `thumb://asset/${encodeURIComponent(thumb.fileId)}?size=grid`
                      : null;

                  return (
                    <button
                      key={artwork.artworkInvNo}
                      type="button"
                      data-testid="event-work-item"
                      data-artwork-inv-no={artwork.artworkInvNo}
                      data-manually-added={isManuallyAdded ? 'true' : 'false'}
                      data-arrow-card="true"
                      onClick={() => onOpenArtwork(artwork.artworkInvNo)}
                      className={`text-left flex flex-col border cursor-pointer select-none ${ARROW_CARD_FOCUS_CLASS} transition-colors min-w-0 overflow-hidden p-0 hover:bg-[var(--surface-subtle)]`}
                      style={{
                        backgroundColor: 'var(--surface-panel)',
                        borderColor: isManuallyAdded ? '#ea580c' : 'var(--border-hairline)',
                      }}
                    >
                      <div
                        className="relative w-full aspect-square flex items-center justify-center overflow-hidden border-b"
                        style={{
                          backgroundColor: 'transparent',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        {isCloud ? (
                          <span
                            title={ONLY_IN_DRIVE_HELP}
                            className="text-[10px] uppercase tracking-[0.06em] px-2 text-center"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {ONLY_IN_DRIVE_LABEL}
                          </span>
                        ) : thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt={artwork.title}
                            decoding="async"
                            className="w-full h-full object-contain p-2"
                          />
                        ) : (
                          <span
                            className="text-[10px] uppercase tracking-[0.06em] px-2 text-center"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            No display shot
                          </span>
                        )}

                        {isManuallyAdded && (
                          <span
                            data-testid="event-work-manual-indicator"
                            title="Manually added to this event — not visible on any installation view"
                            className="absolute top-2 right-2 px-1.5 py-0.5 text-[9px] uppercase tracking-[0.06em] border font-medium"
                            style={{
                              backgroundColor: '#fff7ed',
                              borderColor: '#ea580c',
                              color: '#c2410c',
                            }}
                          >
                            Added manually
                          </span>
                        )}
                      </div>

                      <div className="px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                        <div
                          className="text-[13px] font-medium truncate"
                          title={artwork.title}
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {artwork.title}
                        </div>
                        <div
                          className="text-[11px] truncate tabular-nums"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {[artwork.year, artwork.dimensionsRaw, artwork.medium]
                            .filter(Boolean)
                            .join(' · ') || 'Artwork'}
                        </div>
                        <div
                          className="text-[10px] truncate tabular-nums"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {shots.length} {shots.length === 1 ? 'shot' : 'shots'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* 3. Accompanying texts */}
          {texts.length > 0 && (
            <section className="flex flex-col gap-3">
              <div
                className="flex items-baseline justify-between border-b pb-1.5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <h2 className="font-editorial text-[20px] font-normal m-0">Accompanying texts</h2>
                <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {texts.length}
                </span>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
                  gap: '14px',
                }}
              >
                {texts.map((txt) => (
                  <ImageStack
                    key={txt.shotKey}
                    stack={txt}
                    arrowCard
                    focused={focusedShotKey === txt.shotKey}
                    selected={selectedSet.has(txt.shotKey)}
                    selectionMode={selectionMode}
                    showStackIndicators={showStackIndicators}
                    onSelect={() => onSelectStack(txt.shotKey)}
                    onToggleSelect={
                      onToggleSelectStack ? () => onToggleSelectStack(txt.shotKey) : undefined
                    }
                    onOpenLoupe={() => onOpenLoupe(txt.shotKey)}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      </main>
    );
  }

  return (
    <main data-testid="events-browse-view" className="flex-1 flex flex-col min-w-0 min-h-0">
      <div
        className="px-6 py-4 border-b flex items-baseline justify-between gap-4 shrink-0"
        style={{
          backgroundColor: 'var(--surface-app)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="min-w-0">
          <h1 className="font-editorial text-[24px] font-normal leading-tight truncate m-0">
            {headingTitle}
          </h1>
          <p className="text-[12px] mt-0.5 mb-0 truncate" style={{ color: 'var(--text-secondary)' }}>
            {headingSubtitle}
          </p>
        </div>
        <div className="text-[12px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
          {events.length} {events.length === 1 ? 'event' : 'events'}
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-4">
        {events.length === 0 ? (
          <EmptyVault
            vaultEmpty={vaultEmpty}
            what="events"
            filtered={filtered}
            onImport={onImport}
          />
        ) : (
          <div
            data-testid="events-list"
            className="border"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-panel)' }}
          >
            <div
              className="flex items-stretch border-b text-[10px] uppercase tracking-[0.08em]"
              style={{
                backgroundColor: 'var(--surface-app)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-muted)',
              }}
            >
              <div className="w-48 shrink-0" aria-hidden="true" />
              <div className="flex-1 min-w-0 grid grid-cols-[minmax(180px,2fr)_140px_72px_minmax(160px,1.5fr)_170px] gap-3 px-4 py-2">
                <span>Event</span>
                <span>Kind</span>
                <span>Year</span>
                <span>Venue & Location</span>
                <span className="text-right">Counts</span>
              </div>
            </div>

            {events.map((ev) => {
              const compLabel = formatCompositionLabel(ev.composition);
              const location = [ev.venue, ev.city, ev.country].filter(Boolean).join(', ');
              const rowThumb =
                ev.previewFile && !ev.previewFile.isDataless
                  ? `thumb://asset/${encodeURIComponent(ev.previewFile.fileId)}?size=grid`
                  : null;
              return (
                <button
                  key={ev.eventId}
                  type="button"
                  data-testid="event-row"
                  data-event-id={ev.eventId}
                  data-arrow-card="true"
                  onClick={() => onSelectEvent(ev.eventId)}
                  className={`w-full h-36 p-0 text-left flex items-stretch overflow-hidden border-b last:border-b-0 cursor-pointer ${ARROW_CARD_FOCUS_CLASS} transition-colors hover:bg-[var(--surface-subtle)]`}
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div
                    data-testid="event-row-thumbnail"
                    className="h-full aspect-[4/3] shrink-0 overflow-hidden flex items-center justify-center"
                    style={{ backgroundColor: 'var(--surface-app)' }}
                  >
                    {rowThumb ? (
                      <img
                        src={rowThumb}
                        alt={ev.title}
                        decoding="async"
                        className="w-full h-full object-cover block"
                      />
                    ) : (
                      <span
                        className="text-[10px] uppercase tracking-[0.06em]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {ev.previewFile?.isDataless ? 'Drive' : 'No view'}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 grid grid-cols-[minmax(180px,2fr)_140px_72px_minmax(160px,1.5fr)_170px] gap-3 px-4 py-4 items-center">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <div
                          className="font-editorial text-[19px] leading-snug truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {ev.title}
                        </div>
                        {ev.unconfirmed && <UnconfirmedLabel />}
                      </div>
                      {ev.curators[0] && (
                        <div className="text-[11px] truncate mt-1" style={{ color: 'var(--text-muted)' }}>
                          Curator: {ev.curators[0]}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1 flex-wrap">
                      {ev.kind && (
                        <span
                          className="text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 border"
                          style={{
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {formatKindLabel(ev.kind)}
                        </span>
                      )}
                      {compLabel && (
                        <span
                          className="text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 border"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {compLabel}
                        </span>
                      )}
                    </div>

                    <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-primary)' }}>
                      <div>{ev.year ?? '—'}</div>
                      {(ev.openingDate || ev.closingDate) && (
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {formatEventDateRange(ev.openingDate, ev.closingDate, dateFormat)}
                        </div>
                      )}
                    </div>

                    <div className="text-[12px] truncate" style={{ color: 'var(--text-secondary)' }}>
                      {location || '—'}
                    </div>

                    <div
                      className="text-[11px] tabular-nums text-right"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {countWords(
                        [ev.artworkCount, 'artwork'],
                        [ev.viewCount, 'view'],
                        [ev.fileCount, 'file'],
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
};
