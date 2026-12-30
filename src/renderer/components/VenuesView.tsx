import React, { useMemo, useState } from 'react';
import { countWords } from '../../shared/plain-words';
import type { VenueSummary } from '../../shared/types';
import { ImageThumb } from './ImageThumb';

interface VenuesViewProps {
  venues: VenueSummary[];
  selectedVenueKey: string | null;
  onSelectVenue: (venueKey: string | null) => void;
  onOpenEvent: (eventId: string) => void;
  headingTitle: string;
  headingSubtitle: string;
}

function formatKindLabel(kind: string | null): string {
  if (!kind) return '';
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

const VENUE_LIST_GRID_COLS =
  'grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,1fr)]';

export const VenuesView: React.FC<VenuesViewProps> = ({
  venues,
  selectedVenueKey,
  onSelectVenue,
  onOpenEvent,
  headingTitle,
}) => {
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const selectedVenue = useMemo(
    () => (selectedVenueKey ? venues.find((v) => v.venueKey === selectedVenueKey) ?? null : null),
    [venues, selectedVenueKey],
  );
  const selectedVenueLocation = selectedVenue
    ? [selectedVenue.city, selectedVenue.country].filter(Boolean).join(', ')
    : '';

  const displayedVenues = selectedVenue ? [selectedVenue] : venues;

  const toggleExpanded = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <main data-testid="venues-browse-view" className="flex-1 flex flex-col min-w-0 min-h-0">
      {selectedVenue ? (
        <div
          className="px-6 pt-5 pb-3 flex flex-wrap items-baseline justify-between gap-3 shrink-0"
          style={{
            backgroundColor: 'var(--surface-app)',
          }}
        >
          <div className="min-w-0 flex items-center gap-3">
            <button
              type="button"
              data-testid="venue-detail-back"
              onClick={() => onSelectVenue(null)}
              className="text-[11px] px-2 py-1 -ml-2 rounded-[5px] border-0 bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              ← All Venues
            </button>
            <div className="min-w-0">
              <h1 className="font-editorial text-[24px] font-normal leading-tight break-words m-0">
                {selectedVenue.name}
              </h1>
              {selectedVenueLocation && (
                <p
                  className="text-[12px] mt-0.5 mb-0 break-words"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {selectedVenueLocation}
                </p>
              )}
            </div>
          </div>
          <div className="text-[12px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
            {displayedVenues.length} {displayedVenues.length === 1 ? 'venue' : 'venues'}
          </div>
        </div>
      ) : (
        <div
          className="px-6 pt-3 pb-2 flex items-center justify-between gap-4 shrink-0"
          style={{ backgroundColor: 'var(--surface-app)' }}
        >
          <h1 className="sr-only">{headingTitle}</h1>
          <div className="text-[12px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
            {displayedVenues.length} {displayedVenues.length === 1 ? 'venue' : 'venues'}
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-6 py-4">
        {displayedVenues.length === 0 ? (
          <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            No venues match the current filters.
          </div>
        ) : (
          <div data-testid="venues-list">
            <div
              data-testid="venues-list-header"
              className={`grid ${VENUE_LIST_GRID_COLS} gap-3 px-3 py-2 border-b text-[10px] uppercase tracking-[0.08em]`}
              style={{
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-muted)',
              }}
            >
              <span>Venue</span>
              <span>Location</span>
              <span>Years</span>
              <span className="text-right">Counts</span>
            </div>

            <div className="flex flex-col gap-1 pt-2">
            {displayedVenues.map((venue) => {
              const isOpen = Boolean(selectedVenue) || Boolean(expandedKeys[venue.venueKey]);
              const location = [venue.city, venue.country].filter(Boolean).join(', ');
              return (
                <div key={venue.venueKey}>
                  <button
                    type="button"
                    data-testid="venue-row"
                    data-venue-key={venue.venueKey}
                    aria-expanded={isOpen}
                    onClick={() => {
                      if (selectedVenue) {
                        onSelectVenue(null);
                      } else {
                        toggleExpanded(venue.venueKey);
                      }
                    }}
                    className={`w-full text-left grid ${VENUE_LIST_GRID_COLS} gap-3 px-3 py-2.5 items-center border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
                      isOpen
                        ? 'bg-[var(--state-selected)]'
                        : 'bg-transparent hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)]'
                    }`}
                    style={isOpen ? { backgroundColor: 'var(--state-selected)' } : undefined}
                  >
                    <div
                      className="min-w-0 font-editorial text-[16px] leading-snug break-words"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {venue.name}
                    </div>
                    <div
                      className="min-w-0 text-[12px] leading-snug break-words"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {location || '—'}
                    </div>
                    <div
                      className="min-w-0 text-[12px] tabular-nums leading-snug break-words"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {venue.years.length > 0 ? venue.years.join(', ') : '—'}
                    </div>
                    <div
                      className="min-w-0 text-[11px] tabular-nums text-right leading-snug"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {countWords([venue.eventCount, 'event'], [venue.artworkCount, 'artwork'])}
                    </div>
                  </button>

                  {isOpen && venue.events.length > 0 && (
                    <div
                      data-testid="venue-events"
                      className="pl-4 pr-1 pt-1 pb-2 flex flex-col gap-1"
                    >
                      {venue.events.map((ev) => {
                        const isCloud = Boolean(ev.previewFile?.isDataless);
                        const thumbUrl =
                          ev.previewFile && !isCloud
                            ? `thumb://asset/${encodeURIComponent(ev.previewFile.fileId)}?size=grid`
                            : null;
                        return (
                          <button
                            key={ev.eventId}
                            type="button"
                            data-testid="venue-event-link"
                            onClick={() => onOpenEvent(ev.eventId)}
                            className="w-full text-left px-3 py-2 border-0 rounded-[5px] bg-transparent flex items-center justify-between gap-3 cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div data-testid="venue-event-thumbnail" className="w-9 h-9 shrink-0">
                                <ImageThumb
                                  src={thumbUrl}
                                  alt={ev.title}
                                  isCloudOnly={isCloud}
                                  size="sm"
                                  emptyLabel="No view"
                                />
                              </div>
                              <div className="min-w-0">
                                <div
                                  className="font-editorial text-[14px] leading-snug break-words"
                                  style={{ color: 'var(--text-primary)' }}
                                >
                                  {ev.title}
                                </div>
                                <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                                  {[
                                    ev.kind ? formatKindLabel(ev.kind) : null,
                                    ev.year,
                                    ev.curators[0] ? `Curator: ${ev.curators[0]}` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ') || 'Event'}
                                </div>
                              </div>
                            </div>
                            <span className="text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                              {countWords([ev.artworkCount, 'artwork'], [ev.viewCount, 'view'])}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            </div>
          </div>
        )}
      </div>
    </main>
  );
};
