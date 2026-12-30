import React, { useMemo, useState } from 'react';
import { countWords } from '../../shared/plain-words';
import type { VenueSummary } from '../../shared/types';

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
          className="px-6 py-4 border-b flex items-baseline justify-between gap-4 shrink-0"
          style={{
            backgroundColor: 'var(--surface-app)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="min-w-0 flex items-center gap-3">
            <button
              type="button"
              data-testid="venue-detail-back"
              onClick={() => onSelectVenue(null)}
              className="text-[11px] px-2 py-0.5 border cursor-pointer shrink-0"
              style={{
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
                backgroundColor: 'var(--surface-panel)',
              }}
            >
              ← All Venues
            </button>
            <div className="min-w-0">
              <h1 className="font-editorial text-[24px] font-normal leading-tight truncate m-0">
                {selectedVenue.name}
              </h1>
              {selectedVenueLocation && (
                <p
                  className="text-[12px] mt-0.5 mb-0 truncate"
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
          <div
            data-testid="venues-list"
            className="border"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-panel)' }}
          >
            <div
              className="grid grid-cols-[minmax(180px,2fr)_minmax(140px,1.4fr)_120px_130px] gap-3 px-4 py-2 border-b text-[10px] uppercase tracking-[0.08em]"
              style={{
                backgroundColor: 'var(--surface-app)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-muted)',
              }}
            >
              <span>Venue</span>
              <span>Location</span>
              <span>Years</span>
              <span className="text-right">Counts</span>
            </div>

            {displayedVenues.map((venue) => {
              const isOpen = Boolean(selectedVenue) || Boolean(expandedKeys[venue.venueKey]);
              const location = [venue.city, venue.country].filter(Boolean).join(', ');
              return (
                <div
                  key={venue.venueKey}
                  className="border-b last:border-b-0"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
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
                    className="w-full text-left grid grid-cols-[minmax(180px,2fr)_minmax(140px,1.4fr)_120px_130px] gap-3 px-4 py-3 items-center cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <div className="min-w-0 font-editorial text-[16px] truncate" style={{ color: 'var(--text-primary)' }}>
                      {venue.name}
                    </div>
                    <div className="text-[12px] truncate" style={{ color: 'var(--text-secondary)' }}>
                      {location || '—'}
                    </div>
                    <div className="text-[12px] tabular-nums truncate" style={{ color: 'var(--text-secondary)' }}>
                      {venue.years.length > 0 ? venue.years.join(', ') : '—'}
                    </div>
                    <div className="text-[11px] tabular-nums text-right" style={{ color: 'var(--text-muted)' }}>
                      {countWords([venue.eventCount, 'event'], [venue.artworkCount, 'artwork'])}
                    </div>
                  </button>

                  {isOpen && venue.events.length > 0 && (
                    <div
                      data-testid="venue-events"
                      className="px-4 py-2.5 border-t flex flex-col gap-1.5"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--surface-app)',
                      }}
                    >
                      {venue.events.map((ev) => {
                        const thumbUrl =
                          ev.previewFile && !ev.previewFile.isDataless
                            ? `thumb://asset/${encodeURIComponent(ev.previewFile.fileId)}?size=grid`
                            : null;
                        return (
                          <button
                            key={ev.eventId}
                            type="button"
                            data-testid="venue-event-link"
                            onClick={() => onOpenEvent(ev.eventId)}
                            className="w-full text-left px-3 py-2 border flex items-center justify-between gap-3 cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              backgroundColor: 'var(--surface-panel)',
                            }}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div
                                className="w-9 h-9 shrink-0 border flex items-center justify-center overflow-hidden"
                                style={{
                                  borderColor: 'var(--border-hairline)',
                                  backgroundColor: 'var(--surface-app)',
                                }}
                              >
                                {thumbUrl ? (
                                  <img
                                    src={thumbUrl}
                                    alt={ev.title}
                                    className="w-full h-full object-contain"
                                  />
                                ) : (
                                  <span className="text-[9px]" style={{ color: 'var(--text-muted)' }}>
                                    —
                                  </span>
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="font-editorial text-[14px] truncate" style={{ color: 'var(--text-primary)' }}>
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
        )}
      </div>
    </main>
  );
};
