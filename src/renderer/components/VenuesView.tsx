import React, { useEffect, useMemo, useState } from 'react';
import { ONLY_IN_DRIVE_HELP, ONLY_IN_DRIVE_LABEL, countWords } from '../../shared/plain-words';
import type {
  VenueCoverActionResult,
  VenueCoverCandidate,
  VenueCoverCandidatesOptions,
  VenueCoverInfo,
  VenueSummary,
} from '../../shared/types';
import { ImageThumb } from './ImageThumb';

interface VenuesViewProps {
  venues: VenueSummary[];
  selectedVenueKey: string | null;
  onSelectVenue: (venueKey: string | null) => void;
  onOpenEvent: (eventId: string) => void;
  headingTitle: string;
  headingSubtitle: string;
  /** The vault's venue records, shown above the list of venues named in events. */
  records?: React.ReactNode;
  onRefreshVenueCover?: (
    venueKey: string,
    options?: { force?: boolean },
  ) => Promise<VenueCoverActionResult>;
  onSetVenueCoverFromTeka?: (
    venueKey: string,
    fileId: string,
  ) => Promise<VenueCoverActionResult>;
  onPickVenueCoverFromDisk?: (venueKey: string) => Promise<VenueCoverActionResult>;
  onListVenueCoverCandidates?: (
    venueKey: string,
    options?: VenueCoverCandidatesOptions,
  ) => Promise<VenueCoverCandidate[]>;
}

function formatKindLabel(kind: string | null): string {
  if (!kind) return '';
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

const VENUE_LIST_GRID_COLS =
  'grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,1fr)]';

const actionButtonClass =
  'h-7 px-2.5 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default';

export function resolveVenueCoverSrc(cover?: VenueCoverInfo): string | null {
  if (cover?.fileName && !cover.missing) {
    return `thumb://image/venues/${encodeURIComponent(cover.fileName)}?v=${cover.revision}`;
  }
  if (cover?.missing && cover.fallbackFileId) {
    return `thumb://asset/${encodeURIComponent(cover.fallbackFileId)}?size=grid`;
  }
  return null;
}

function plainCoverError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').trim() ||
    'TEKA could not update the venue cover picture. Try again.'
  );
}

interface VenueCoverThumbProps {
  cover?: VenueCoverInfo;
  widthClass?: string;
}

const VenueCoverThumb: React.FC<VenueCoverThumbProps> = ({
  cover,
  widthClass = 'w-[72px]',
}) => {
  const src = resolveVenueCoverSrc(cover);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div
      data-testid="venue-cover"
      data-cover-origin={cover?.origin ?? 'none'}
      data-cover-missing={cover?.missing ? 'true' : 'false'}
      className={`${widthClass} aspect-[3/2] shrink-0 overflow-hidden flex items-center justify-center`}
      style={{
        backgroundColor: src && !failed ? 'transparent' : 'var(--surface-panel)',
        boxShadow: src && !failed ? 'var(--thumb-shadow)' : undefined,
      }}
    >
      {src && !failed ? (
        <img
          src={src}
          alt=""
          decoding="async"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover block"
        />
      ) : (
        <div
          data-testid="venue-cover-empty"
          className="flex items-center justify-center w-full h-full"
          style={{ color: 'var(--text-muted)' }}
          aria-hidden="true"
        >
          <svg
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            className="opacity-45"
          >
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="1.5" />
            <path d="m21 16-5-5-4 4-2-2-7 7" />
          </svg>
        </div>
      )}
    </div>
  );
};

interface VenueCoverControlsProps {
  venue: VenueSummary;
  indented: boolean;
  onRefreshVenueCover?: (
    venueKey: string,
    options?: { force?: boolean },
  ) => Promise<VenueCoverActionResult>;
  onSetVenueCoverFromTeka?: (
    venueKey: string,
    fileId: string,
  ) => Promise<VenueCoverActionResult>;
  onPickVenueCoverFromDisk?: (venueKey: string) => Promise<VenueCoverActionResult>;
  onListVenueCoverCandidates?: (
    venueKey: string,
    options?: VenueCoverCandidatesOptions,
  ) => Promise<VenueCoverCandidate[]>;
}

const VenueCoverControls: React.FC<VenueCoverControlsProps> = ({
  venue,
  indented,
  onRefreshVenueCover,
  onSetVenueCoverFromTeka,
  onPickVenueCoverFromDisk,
  onListVenueCoverCandidates,
}) => {
  const [busy, setBusy] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerScope, setPickerScope] = useState<'venue' | 'all'>('venue');
  const [pickerSearch, setPickerSearch] = useState('');
  const [candidates, setCandidates] = useState<VenueCoverCandidate[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!pickerOpen || !onListVenueCoverCandidates) return;
    let active = true;
    setCandidatesLoading(true);
    void onListVenueCoverCandidates(venue.venueKey, {
      scope: pickerScope,
      search: pickerScope === 'all' ? pickerSearch : undefined,
    })
      .then((list) => {
        if (active) setCandidates(list);
      })
      .catch((err) => {
        if (active) setErrorMessage(plainCoverError(err));
      })
      .finally(() => {
        if (active) setCandidatesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pickerOpen, pickerScope, pickerSearch, venue.venueKey, onListVenueCoverCandidates]);

  const hasAnyAction = Boolean(
    onRefreshVenueCover || onSetVenueCoverFromTeka || onPickVenueCoverFromDisk,
  );
  const isManual = venue.cover?.origin === 'teka' || venue.cover?.origin === 'disk';

  const runRefresh = async (force: boolean) => {
    if (!onRefreshVenueCover) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      const res = await onRefreshVenueCover(venue.venueKey, { force });
      if (res.requiresConfirmation) {
        setConfirmReplace(true);
      } else {
        setConfirmReplace(false);
        if (!res.ok && !res.canceled && res.message) {
          setErrorMessage(res.message);
        }
      }
    } catch (err) {
      setErrorMessage(plainCoverError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshClick = () => {
    if (isManual) {
      setErrorMessage(null);
      setConfirmReplace(true);
      return;
    }
    void runRefresh(false);
  };

  const handlePickFromTeka = async (fileId: string) => {
    if (!onSetVenueCoverFromTeka) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      const res = await onSetVenueCoverFromTeka(venue.venueKey, fileId);
      if (res.ok) {
        setPickerOpen(false);
        setConfirmReplace(false);
      } else if (!res.canceled && res.message) {
        setErrorMessage(res.message);
      }
    } catch (err) {
      setErrorMessage(plainCoverError(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickFromDisk = async () => {
    if (!onPickVenueCoverFromDisk) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      const res = await onPickVenueCoverFromDisk(venue.venueKey);
      if (res.ok) {
        setConfirmReplace(false);
        setPickerOpen(false);
      } else if (!res.canceled && res.message) {
        setErrorMessage(res.message);
      }
    } catch (err) {
      setErrorMessage(plainCoverError(err));
    } finally {
      setBusy(false);
    }
  };

  if (!hasAnyAction && !venue.cover?.missing) {
    return null;
  }

  return (
    <div
      data-testid="venue-cover-controls"
      className={indented ? 'pl-4 pr-1 pt-2 pb-1 flex flex-col gap-2' : 'pb-3 flex flex-col gap-2'}
    >
      {venue.cover?.missing && (
        <p
          data-testid="venue-cover-missing-notice"
          className="m-0 text-[12px] leading-snug"
          style={{ color: 'var(--text-secondary)' }}
        >
          {venue.cover.fallbackFileId
            ? 'Your chosen cover picture is missing — showing an automatic cover.'
            : 'Your chosen cover picture is missing. Choose another picture or refresh.'}
        </p>
      )}

      {hasAnyAction && (
        <div className="flex flex-wrap items-center gap-1 -ml-2.5">
          {onRefreshVenueCover && (
            <button
              type="button"
              data-testid="venue-cover-refresh"
              disabled={busy}
              onClick={handleRefreshClick}
              className={actionButtonClass}
            >
              Refresh cover
            </button>
          )}
          {onSetVenueCoverFromTeka && (
            <button
              type="button"
              data-testid="venue-cover-pick-teka"
              disabled={busy}
              aria-expanded={pickerOpen}
              onClick={() => {
                setErrorMessage(null);
                setConfirmReplace(false);
                setPickerOpen((open) => !open);
              }}
              className={actionButtonClass}
              style={pickerOpen ? { backgroundColor: 'var(--state-selected)' } : undefined}
            >
              Choose from TEKA
            </button>
          )}
          {onPickVenueCoverFromDisk && (
            <button
              type="button"
              data-testid="venue-cover-pick-disk"
              disabled={busy}
              onClick={() => void handlePickFromDisk()}
              className={actionButtonClass}
            >
              Choose from disk
            </button>
          )}
        </div>
      )}

      {confirmReplace && (
        <div
          data-testid="venue-cover-refresh-prompt"
          className="flex flex-wrap items-center gap-2 text-[12px]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <span>Replace your chosen cover picture with an automatic cover?</span>
          <button
            type="button"
            data-testid="venue-cover-refresh-confirm"
            disabled={busy}
            onClick={() => void runRefresh(true)}
            className={`${actionButtonClass} font-medium`}
            style={{ color: 'var(--text-primary)' }}
          >
            Replace
          </button>
          <button
            type="button"
            data-testid="venue-cover-refresh-cancel"
            disabled={busy}
            onClick={() => setConfirmReplace(false)}
            className={actionButtonClass}
          >
            Cancel
          </button>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          data-testid="venue-cover-error"
          className="flex flex-wrap items-center gap-2 text-[12px] leading-snug"
          style={{ color: 'var(--text-primary)' }}
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className={actionButtonClass}
          >
            Dismiss
          </button>
        </div>
      )}

      {pickerOpen && (
        <div
          data-testid="venue-cover-teka-picker"
          className="pt-2 pb-3 flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 -ml-2.5">
              <button
                type="button"
                data-testid="venue-cover-scope-venue"
                aria-pressed={pickerScope === 'venue'}
                onClick={() => setPickerScope('venue')}
                className={actionButtonClass}
                style={
                  pickerScope === 'venue'
                    ? { backgroundColor: 'var(--state-selected)', color: 'var(--text-primary)' }
                    : undefined
                }
              >
                This venue
              </button>
              <button
                type="button"
                data-testid="venue-cover-scope-all"
                aria-pressed={pickerScope === 'all'}
                onClick={() => setPickerScope('all')}
                className={actionButtonClass}
                style={
                  pickerScope === 'all'
                    ? { backgroundColor: 'var(--state-selected)', color: 'var(--text-primary)' }
                    : undefined
                }
              >
                All vault photos
              </button>
            </div>
            <div className="flex items-center gap-2">
              {pickerScope === 'all' && (
                <input
                  type="search"
                  data-testid="venue-cover-search"
                  aria-label="Search vault photos"
                  placeholder="Search photos"
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  className="h-7 px-2 text-[11px] rounded-[5px] border outline-none bg-[var(--surface-panel)] border-[var(--border-hairline)] text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)]"
                />
              )}
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className={actionButtonClass}
              >
                Close
              </button>
            </div>
          </div>

          {candidatesLoading ? (
            <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
              Loading photos…
            </div>
          ) : candidates.length === 0 ? (
            <div
              data-testid="venue-cover-candidates-empty"
              className="text-[12px]"
              style={{ color: 'var(--text-muted)' }}
            >
              No downloaded photos available to choose from.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {candidates.map((candidate) => {
                const thumbSrc = candidate.isCloudOnly
                  ? null
                  : `thumb://asset/${encodeURIComponent(candidate.fileId)}?size=grid`;
                return (
                  <button
                    key={candidate.fileId}
                    type="button"
                    data-testid="venue-cover-candidate"
                    disabled={busy || candidate.isCloudOnly}
                    title={candidate.isCloudOnly ? ONLY_IN_DRIVE_HELP : candidate.title}
                    onClick={() => void handlePickFromTeka(candidate.fileId)}
                    className="group text-left p-0 border-0 rounded-[5px] bg-transparent flex flex-col gap-1 cursor-pointer transition-colors hover:bg-[var(--state-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-50 disabled:cursor-default"
                  >
                    <div
                      className="w-full aspect-[3/2] overflow-hidden flex items-center justify-center"
                      style={{
                        backgroundColor: candidate.isCloudOnly ? 'var(--surface-panel)' : 'transparent',
                        boxShadow: candidate.isCloudOnly ? undefined : 'var(--thumb-shadow)',
                      }}
                    >
                      {candidate.isCloudOnly ? (
                        <span
                          className="text-[10px] px-1.5 text-center"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {ONLY_IN_DRIVE_LABEL}
                        </span>
                      ) : (
                        <img
                          src={thumbSrc ?? undefined}
                          alt=""
                          decoding="async"
                          className="w-full h-full object-cover block"
                        />
                      )}
                    </div>
                    <div className="px-0.5 min-w-0 w-full">
                      <div
                        className="text-[11px] truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {candidate.title}
                      </div>
                      {candidate.subtitle && (
                        <div
                          className="text-[10px] truncate tabular-nums"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {candidate.subtitle}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const VenuesView: React.FC<VenuesViewProps> = ({
  venues,
  selectedVenueKey,
  onSelectVenue,
  onOpenEvent,
  headingTitle,
  records,
  onRefreshVenueCover,
  onSetVenueCoverFromTeka,
  onPickVenueCoverFromDisk,
  onListVenueCoverCandidates,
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

  const selectedVenueSummary = selectedVenue
    ? [
        selectedVenue.years.length > 0 ? selectedVenue.years.join(', ') : null,
        countWords([selectedVenue.eventCount, 'event'], [selectedVenue.artworkCount, 'artwork']),
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  const toggleExpanded = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderVenueEvents = (venue: VenueSummary, indented: boolean) => {
    if (venue.events.length === 0) {
      return !indented ? (
        <div className="py-12 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
          No events recorded at this venue.
        </div>
      ) : null;
    }
    return (
      <div
        data-testid="venue-events"
        className={indented ? 'pl-4 pr-1 pt-1 pb-2 flex flex-col gap-1' : 'flex flex-col gap-1'}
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
    );
  };

  return (
    <main data-testid="venues-browse-view" className="flex-1 flex flex-col min-w-0 min-h-0">
      {selectedVenue ? (
        <div
          className="px-6 pt-5 pb-3 flex flex-wrap items-center justify-between gap-3 shrink-0"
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
            <VenueCoverThumb cover={selectedVenue.cover} widthClass="w-[84px]" />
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
          {selectedVenueSummary && (
            <div className="text-[12px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
              {selectedVenueSummary}
            </div>
          )}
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
        {/* Hidden, not removed, so the records are not reloaded or reset. */}
        <div hidden={Boolean(selectedVenue)}>{records}</div>
        {selectedVenue ? (
          <>
            <VenueCoverControls
              venue={selectedVenue}
              indented={false}
              onRefreshVenueCover={onRefreshVenueCover}
              onSetVenueCoverFromTeka={onSetVenueCoverFromTeka}
              onPickVenueCoverFromDisk={onPickVenueCoverFromDisk}
              onListVenueCoverCandidates={onListVenueCoverCandidates}
            />
            {renderVenueEvents(selectedVenue, false)}
          </>
        ) : displayedVenues.length === 0 ? (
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
              const isOpen = Boolean(expandedKeys[venue.venueKey]);
              const location = [venue.city, venue.country].filter(Boolean).join(', ');
              return (
                <div key={venue.venueKey}>
                  <button
                    type="button"
                    data-testid="venue-row"
                    data-venue-key={venue.venueKey}
                    aria-expanded={isOpen}
                    onClick={() => toggleExpanded(venue.venueKey)}
                    className={`w-full text-left grid ${VENUE_LIST_GRID_COLS} gap-3 px-3 py-2 items-center border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
                      isOpen
                        ? 'bg-[var(--state-selected)]'
                        : 'bg-transparent hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)]'
                    }`}
                    style={isOpen ? { backgroundColor: 'var(--state-selected)' } : undefined}
                  >
                    <div className="min-w-0 flex items-center gap-3">
                      <VenueCoverThumb cover={venue.cover} />
                      <div
                        className="min-w-0 font-editorial text-[16px] leading-snug break-words"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {venue.name}
                      </div>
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

                  {isOpen && (
                    <>
                      <VenueCoverControls
                        venue={venue}
                        indented={true}
                        onRefreshVenueCover={onRefreshVenueCover}
                        onSetVenueCoverFromTeka={onSetVenueCoverFromTeka}
                        onPickVenueCoverFromDisk={onPickVenueCoverFromDisk}
                        onListVenueCoverCandidates={onListVenueCoverCandidates}
                      />
                      {renderVenueEvents(venue, true)}
                    </>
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
