import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ArchiveSummary,
  ArtworkSummary,
  EventSummary,
  FolderNode,
  PersonSummary,
  UserRole,
  VaultState,
  VenueSummary,
  ViewMode,
} from '../../shared/types';
import { countWords } from '../../shared/plain-words';
import { isKeeperRole } from '../../shared/profile';
import { formatPersonRoleLabel } from './PeopleView';

interface LeftSidebarProps {
  summary: ArchiveSummary | null;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  folderTree?: FolderNode[];
  selectedFolderNfc?: string | null;
  onSelectFolder?: (pathNfc: string | null) => void;
  selectedYear: string | null;
  onSelectYear: (year: string | null) => void;
  artworks: ArtworkSummary[];
  selectedArtworkInvNo: string | null;
  onSelectArtwork: (invNo: string | null) => void;
  events: EventSummary[];
  selectedEventId: string | null;
  onSelectEvent: (eventId: string | null) => void;
  venues?: VenueSummary[];
  selectedVenueKey?: string | null;
  onSelectVenue?: (venueKey: string | null) => void;
  people?: PersonSummary[];
  selectedPersonKey?: string | null;
  onSelectPerson?: (personKey: string | null) => void;
  vaultState: VaultState;
  userRole: UserRole;
  onSwitchVault: (vaultId: string) => void;
  onAddVault: () => void;
  onCreateVault?: () => void;
  /** Lets the user point at the folder of a missing vault. */
  onLocateVault?: () => void;
  /** Takes a missing vault off the list; no files are touched. */
  onRemoveVault?: (vaultId: string) => void;
  /** The list is about to be shown, so it should be read again. */
  onShowVaults?: () => void;
  /** Shows a linked artist archive read-only. */
  onOpenArchive?: (archiveId: string) => void;
  onLinkArchive?: () => void;
  onUnlinkArchive?: (archiveId: string) => void;
  onShowDocuments?: (archiveId: string) => void;
  /** Opens the copy review with every shot of this vault. */
  onCopyWholeVault?: () => void;
}

function sidebarRowClass(active: boolean): string {
  return active
    ? 'bg-[var(--state-selected)] text-[var(--text-primary)]'
    : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]';
}

function sidebarRowStyle(active: boolean): React.CSSProperties | undefined {
  return active
    ? { backgroundColor: 'var(--state-selected)', color: 'var(--text-primary)' }
    : undefined;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  summary,
  viewMode,
  onViewModeChange,
  selectedYear,
  onSelectYear,
  artworks,
  selectedArtworkInvNo,
  onSelectArtwork,
  events,
  selectedEventId,
  onSelectEvent,
  venues = [],
  selectedVenueKey = null,
  onSelectVenue,
  people = [],
  selectedPersonKey = null,
  onSelectPerson,
  vaultState,
  userRole,
  onSwitchVault,
  onAddVault,
  onCreateVault,
  onLocateVault,
  onRemoveVault,
  onShowVaults,
  onOpenArchive,
  onLinkArchive,
  onUnlinkArchive,
  onShowDocuments,
  onCopyWholeVault,
}) => {
  const [collapsedYears, setCollapsedYears] = useState<Record<string, boolean>>({});
  const [vaultPopoverOpen, setVaultPopoverOpen] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [railWidth, setRailWidth] = useState(256);
  const switcherRef = useRef<HTMLDivElement | null>(null);

  const handleStartResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = railWidth;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(180, Math.min(380, startW + (ev.clientX - startX)));
      setRailWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  useEffect(() => {
    if (!selectedArtworkInvNo) return;
    const match = artworks.find((a) => a.artworkInvNo === selectedArtworkInvNo);
    if (!match) return;
    const yr = match.year && match.year.trim() ? match.year.trim() : 'Undated';
    setCollapsedYears((prev) => (prev[yr] ? { ...prev, [yr]: false } : prev));
  }, [selectedArtworkInvNo, artworks]);

  useEffect(() => {
    if (!vaultPopoverOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setVaultPopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setVaultPopoverOpen(false);
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [vaultPopoverOpen]);

  const viewedArchive = vaultState.archives?.find(
    (a) => a.archiveId === vaultState.viewingArchiveId,
  );
  const showArchives =
    Boolean(vaultState.archives?.length) || (isKeeperRole(userRole) && !viewedArchive);

  const activeVault = useMemo(
    () =>
      vaultState.activeVaultId
        ? vaultState.vaults.find((v) => v.id === vaultState.activeVaultId) ?? null
        : null,
    [vaultState],
  );

  const artworksByYear = useMemo(() => {
    const map = new Map<string, ArtworkSummary[]>();
    for (const w of artworks) {
      const y = w.year && w.year.trim() ? w.year.trim() : 'Undated';
      const arr = map.get(y);
      if (arr) arr.push(w);
      else map.set(y, [w]);
    }
    return Array.from(map.entries()).sort(([a], [b]) => {
      if (a === 'Undated') return 1;
      if (b === 'Undated') return -1;
      return b.localeCompare(a);
    });
  }, [artworks]);

  const toggleYear = (yr: string) => {
    setCollapsedYears((prev) => ({ ...prev, [yr]: !prev[yr] }));
  };

  const otherFilesCount = summary?.otherFilesCount ?? 0;

  // Me is pinned above People and is not counted among them.
  const me = people.find((p) => p.isSelf) ?? null;
  const otherPeople = people.filter((p) => p !== me);

  const renderPersonButton = (p: PersonSummary) => {
    const active = selectedPersonKey === p.personKey;
    return (
      <button
        key={p.personKey}
        type="button"
        onClick={() => onSelectPerson?.(active ? null : p.personKey)}
        className={`w-full text-left px-2 py-2 flex items-baseline justify-between gap-2 cursor-pointer border-0 rounded-[5px] transition-colors ${sidebarRowClass(active)}`}
        style={sidebarRowStyle(active)}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="font-editorial text-[15px] truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {p.name}
            </span>
            {p.isSelf && (
              <span
                data-testid="sidebar-person-self-label"
                className="text-[10px] shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                Me
              </span>
            )}
          </div>
          <div
            data-testid="sidebar-person-roles"
            className="text-[11px] truncate"
            style={{ color: 'var(--text-muted)' }}
          >
            {p.roles.map(formatPersonRoleLabel).join(' · ')}
          </div>
          <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
            {countWords([p.artworkCount, 'artwork'], [p.eventCount, 'event'])}
          </div>
        </div>
      </button>
    );
  };

  return (
    <aside
      className="relative shrink-0 border-r flex flex-col min-h-0 select-none"
      style={{
        width: `${railWidth}px`,
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize left rail"
        onMouseDown={handleStartResize}
        className="absolute top-0 right-0 bottom-0 w-1 cursor-col-resize z-10 hover:bg-[var(--border-strong)] transition-colors"
      />

      {/* Tree / List Content */}
      <div className="flex-1 overflow-y-auto px-1.5 py-2">
        {!summary ? (
          <div className="px-3 py-6 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            Open a vault to browse your collection.
          </div>
        ) : viewMode === 'artworks' ? (
          <div data-testid="artworks-year-tree">
            {(() => {
              const allActive = selectedArtworkInvNo === null && selectedYear === null;
              return (
                <button
                  type="button"
                  onClick={() => onSelectYear(null)}
                  className={`w-full text-left flex items-center justify-between px-2 py-1.5 cursor-pointer border-0 rounded-[5px] mb-1 transition-colors ${sidebarRowClass(allActive)}`}
                  style={sidebarRowStyle(allActive)}
                >
                  <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                    All Artworks
                  </span>
                  <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {artworks.length}
                  </span>
                </button>
              );
            })()}

            <div className="pt-1">
              {artworks.length === 0 ? (
                <div className="px-2 py-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  {summary.totalStacks === 0 ? 'Your vault is empty.' : 'No artworks to show.'}
                </div>
              ) : (
                artworksByYear.map(([yr, group], idx) => {
                  const isUndated = yr === 'Undated';
                  const isYearCollapsed = Boolean(collapsedYears[yr]);
                  const yearActive = !isUndated && selectedYear === yr && selectedArtworkInvNo === null;
                  return (
                    <div
                      key={yr}
                      data-testid="artwork-year-section"
                      data-year={yr}
                      className={idx > 0 ? 'border-t mt-2 pt-2' : 'pt-1'}
                      style={idx > 0 ? { borderColor: 'var(--border-hairline)' } : undefined}
                    >
                      <div
                        data-testid="artwork-year-row"
                        className="flex items-center gap-0.5"
                      >
                        <button
                          type="button"
                          data-testid="artwork-year-toggle"
                          aria-expanded={!isYearCollapsed}
                          aria-label={isYearCollapsed ? `Expand ${yr}` : `Collapse ${yr}`}
                          onClick={() => toggleYear(yr)}
                          className="w-5 h-6 flex items-center justify-center text-[10px] shrink-0 border-0 bg-transparent rounded-[4px] cursor-pointer hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {isYearCollapsed ? '▸' : '▾'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (isUndated) toggleYear(yr);
                            else onSelectYear(selectedYear === yr ? null : yr);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft' && !isYearCollapsed) {
                              e.preventDefault();
                              setCollapsedYears((prev) => ({ ...prev, [yr]: true }));
                            } else if (e.key === 'ArrowRight' && isYearCollapsed) {
                              e.preventDefault();
                              setCollapsedYears((prev) => ({ ...prev, [yr]: false }));
                            }
                          }}
                          className={`flex-1 min-w-0 text-left flex items-baseline justify-between px-1.5 py-1 border-0 rounded-[5px] cursor-pointer transition-colors ${sidebarRowClass(yearActive)}`}
                          style={sidebarRowStyle(yearActive)}
                        >
                          <span
                            className="font-editorial text-[15px]"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {yr}
                          </span>
                          <span
                            className="text-[11px] tabular-nums shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {group.length}
                          </span>
                        </button>
                      </div>

                      {!isYearCollapsed && (
                        <div
                          data-testid="artwork-year-children"
                          className="relative ml-2.5 pl-3.5 flex flex-col gap-0.5 pt-0.5"
                        >
                          {group.map((work, workIdx) => {
                            const active = selectedArtworkInvNo === work.artworkInvNo;
                            const isLast = workIdx === group.length - 1;
                            return (
                              <div key={work.artworkInvNo} className="relative">
                                <span
                                  aria-hidden="true"
                                  data-testid="artwork-tree-guide-v"
                                  className={`pointer-events-none absolute -left-3.5 top-0 w-px ${isLast ? 'h-[15px]' : 'bottom-0'}`}
                                  style={{ backgroundColor: 'var(--border-hairline)' }}
                                />
                                <span
                                  aria-hidden="true"
                                  data-testid="artwork-tree-guide-h"
                                  className="pointer-events-none absolute -left-3.5 top-[15px] w-2.5 h-px"
                                  style={{ backgroundColor: 'var(--border-hairline)' }}
                                />
                                <button
                                  type="button"
                                  data-testid="sidebar-artwork-row"
                                  onClick={() => onSelectArtwork(active ? null : work.artworkInvNo)}
                                  className={`w-full text-left px-2 py-1.5 flex items-baseline justify-between gap-2 cursor-pointer border-0 rounded-[5px] transition-colors ${sidebarRowClass(active)}`}
                                  style={sidebarRowStyle(active)}
                                >
                                  <div className="min-w-0">
                                    <div
                                      className="font-editorial text-[14px] truncate"
                                      style={{ color: 'var(--text-primary)' }}
                                    >
                                      {work.title}
                                    </div>
                                    {work.dimensionsRaw && (
                                      <div
                                        className="text-[11px] tabular-nums truncate"
                                        style={{ color: 'var(--text-muted)' }}
                                      >
                                        {work.dimensionsRaw}
                                      </div>
                                    )}
                                  </div>
                                  <span
                                    className="text-[11px] tabular-nums shrink-0"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    {work.stackSummary?.totalStacks ?? work.stackCount}
                                  </span>
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : viewMode === 'details_missing' ? (
          <div className="px-2.5 py-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            Photos missing required details.
          </div>
        ) : viewMode === 'other_files' ? (
          <div className="px-2.5 py-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            Files not belonging to an artwork or event.
          </div>
        ) : viewMode === 'events' ? (
          <div>
            <button
              type="button"
              onClick={() => onSelectEvent(null)}
              className={`w-full text-left flex items-center justify-between px-2 py-1.5 cursor-pointer border-0 rounded-[5px] mb-1 transition-colors ${sidebarRowClass(selectedEventId === null)}`}
              style={sidebarRowStyle(selectedEventId === null)}
            >
              <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                All Events
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {events.length}
              </span>
            </button>

            {events.length === 0 ? (
              <div className="px-2 py-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                {summary.totalStacks === 0 ? 'Your vault is empty.' : 'No events to show.'}
              </div>
            ) : (
              <div className="space-y-0.5">
                {events.map((ev) => {
                  const active = selectedEventId === ev.eventId;
                  return (
                    <button
                      key={ev.eventId}
                      type="button"
                      onClick={() => onSelectEvent(active ? null : ev.eventId)}
                      className={`w-full text-left px-2 py-2 flex items-baseline justify-between gap-2 cursor-pointer border-0 rounded-[5px] transition-colors ${sidebarRowClass(active)}`}
                      style={sidebarRowStyle(active)}
                    >
                      <div className="min-w-0">
                        <div
                          className="font-editorial text-[15px] truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {ev.title}
                        </div>
                        <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                          {[ev.kind, ev.year, ev.venue].filter(Boolean).join(' · ') || 'Event'}
                        </div>
                        <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                          {countWords([ev.artworkCount, 'artwork'], [ev.viewCount, 'view'])}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : viewMode === 'venues' ? (
          <div>
            <button
              type="button"
              onClick={() => onSelectVenue?.(null)}
              className={`w-full text-left flex items-center justify-between px-2 py-1.5 cursor-pointer border-0 rounded-[5px] mb-1 transition-colors ${sidebarRowClass(selectedVenueKey === null)}`}
              style={sidebarRowStyle(selectedVenueKey === null)}
            >
              <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                All Venues
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {venues.length}
              </span>
            </button>
            {venues.length === 0 ? (
              <div className="px-2 py-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                No venues to show.
              </div>
            ) : (
              <div className="space-y-0.5">
                {venues.map((v) => {
                  const active = selectedVenueKey === v.venueKey;
                  return (
                    <button
                      key={v.venueKey}
                      type="button"
                      onClick={() => onSelectVenue?.(active ? null : v.venueKey)}
                      className={`w-full text-left px-2 py-2 flex items-baseline justify-between gap-2 cursor-pointer border-0 rounded-[5px] transition-colors ${sidebarRowClass(active)}`}
                      style={sidebarRowStyle(active)}
                    >
                      <div className="min-w-0">
                        <div
                          className="font-editorial text-[15px] truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {v.name}
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {[v.city, v.country].filter(Boolean).join(', ') || 'Venue'}
                        </div>
                      </div>
                      <span className="text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {countWords([v.eventCount, 'event'])}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div>
            {me && <div data-testid="sidebar-me" className="mb-2">{renderPersonButton(me)}</div>}
            <button
              type="button"
              onClick={() => onSelectPerson?.(null)}
              className={`w-full text-left flex items-center justify-between px-2 py-1.5 cursor-pointer border-0 rounded-[5px] mb-1 transition-colors ${sidebarRowClass(selectedPersonKey === null)}`}
              style={sidebarRowStyle(selectedPersonKey === null)}
            >
              <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                All People
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {otherPeople.length}
              </span>
            </button>
            {otherPeople.length === 0 ? (
              <div className="px-2 py-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                No people to show.
              </div>
            ) : (
              <div className="space-y-0.5">
                {otherPeople.map(renderPersonButton)}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Pinned Other files row (hidden when N = 0) */}
      {summary && otherFilesCount > 0 && (
        <div
          className="px-1.5 py-1.5 border-t shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <button
            type="button"
            data-testid="sidebar-other-files"
            aria-current={viewMode === 'other_files' ? 'page' : undefined}
            onClick={() => onViewModeChange('other_files')}
            className={`w-full h-7 px-2 text-[12px] border-0 rounded-[5px] cursor-pointer flex items-center justify-between gap-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
              viewMode === 'other_files'
                ? 'bg-[var(--state-selected)] text-[var(--text-primary)] font-medium'
                : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
            }`}
            style={sidebarRowStyle(viewMode === 'other_files')}
          >
            <span className="truncate">Other files ({otherFilesCount})</span>
          </button>
        </div>
      )}

      {/* Bottom-left Obsidian-style Vault Switcher */}
      <div className="border-t shrink-0" style={{ borderColor: 'var(--border-hairline)' }}>
        {/* The popover anchors here, so it opens above its trigger. */}
        <div ref={switcherRef} className="relative">
          {vaultPopoverOpen && (
            <div
              data-testid="vault-switcher-popover"
              role="menu"
              className="absolute bottom-full left-2 right-2 mb-1.5 z-40 border rounded-[6px] shadow-md flex flex-col max-h-72 overflow-hidden"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <div
                className="px-2.5 pt-2 pb-1 text-[10px] uppercase tracking-[0.08em]"
                style={{ color: 'var(--text-muted)' }}
              >
                Vaults
              </div>
              <div className="overflow-y-auto flex-1 px-1 pb-1 space-y-0.5">
                {vaultState.vaults.length === 0 ? (
                  <div className="px-2 py-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                    No vaults added yet.
                  </div>
                ) : (
                  vaultState.vaults.map((vault) => {
                    const isActive = !viewedArchive && vault.id === vaultState.activeVaultId;
                    if (vault.missing) {
                      const confirming = confirmRemoveId === vault.id;
                      const action = (testId: string, label: string, onClick: () => void) => (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid={testId}
                          onClick={onClick}
                          className="h-6 px-2 text-[11px] border-0 rounded-[5px] bg-transparent text-[var(--text-primary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
                        >
                          {label}
                        </button>
                      );
                      return (
                        <div
                          key={vault.id}
                          data-testid="vault-switcher-missing"
                          data-vault-id={vault.id}
                          title={vault.path}
                          className="px-2 py-1.5 rounded-[5px] flex flex-col gap-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex flex-col">
                              <span
                                className="text-[12px] truncate"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                {vault.label}
                              </span>
                              <span
                                data-testid="vault-switcher-path"
                                title={vault.path}
                                className="text-[10px] font-mono truncate"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {vault.path}
                              </span>
                            </div>
                            <span
                              className="text-[10px] uppercase tracking-[0.06em] shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              Missing
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {action('vault-switcher-locate', 'Locate…', () => {
                              setVaultPopoverOpen(false);
                              onLocateVault?.();
                            })}
                            {action(
                              'vault-switcher-remove',
                              confirming ? 'Remove from the list?' : 'Remove',
                              () => {
                                if (!confirming) {
                                  setConfirmRemoveId(vault.id);
                                  return;
                                }
                                setVaultPopoverOpen(false);
                                onRemoveVault?.(vault.id);
                              },
                            )}
                          </div>
                        </div>
                      );
                    }
                    return (
                      <button
                        key={vault.id}
                        type="button"
                        role="menuitem"
                        data-testid="vault-switcher-item"
                        data-vault-id={vault.id}
                        title={vault.path}
                        onClick={() => {
                          setVaultPopoverOpen(false);
                          if (!isActive) onSwitchVault(vault.id);
                        }}
                        className={`w-full text-left px-2 py-1.5 border-0 rounded-[5px] cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                          isActive
                            ? 'bg-[var(--state-selected)] text-[var(--text-primary)]'
                            : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--state-hover)]'
                        }`}
                        style={sidebarRowStyle(isActive)}
                      >
                        <div className="min-w-0 flex flex-col">
                          <span className={`text-[12px] truncate ${isActive ? 'font-medium' : ''}`}>
                            {vault.label}
                          </span>
                          {userRole === 'gallerist' && vault.artistName && (
                            <span
                              className="text-[11px] truncate"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {vault.artistName}
                            </span>
                          )}
                          <span
                            data-testid="vault-switcher-path"
                            title={vault.path}
                            className="text-[10px] font-mono truncate"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {vault.path}
                          </span>
                        </div>
                        {isActive && (
                          <span
                            className="text-[10px] uppercase tracking-[0.06em] shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            Active
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
                {showArchives && (
                  <>
                    <div
                      className="px-1.5 pt-2 pb-1 text-[10px] uppercase tracking-[0.08em]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Artist archives
                    </div>
                    {vaultState.archives?.map((archive) => {
                      const isViewed = archive.archiveId === viewedArchive?.archiveId;
                      return (
                        <div key={archive.archiveId} className="flex items-center gap-1">
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="archive-switcher-item"
                            title={archive.path}
                            onClick={() => {
                              setVaultPopoverOpen(false);
                              if (!isViewed) onOpenArchive?.(archive.archiveId);
                            }}
                            className={`flex-1 min-w-0 text-left px-2 py-1.5 border-0 rounded-[5px] cursor-pointer text-[12px] truncate text-[var(--text-primary)] ${
                              isViewed
                                ? 'bg-[var(--state-selected)] font-medium'
                                : 'bg-transparent hover:bg-[var(--state-hover)]'
                            }`}
                          >
                            {archive.name}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="archive-switcher-documents"
                            title="PDFs from this artist, kept in your own vault"
                            onClick={() => {
                              setVaultPopoverOpen(false);
                              onShowDocuments?.(archive.archiveId);
                            }}
                            className="h-6 px-2 text-[11px] border-0 rounded-[5px] bg-transparent text-[var(--text-secondary)] cursor-pointer hover:bg-[var(--state-hover)]"
                          >
                            PDFs
                          </button>
                          {!viewedArchive && (
                            <button
                              type="button"
                              role="menuitem"
                              data-testid="archive-switcher-unlink"
                              title="Remove the link. The artist’s files are not touched."
                              onClick={() => onUnlinkArchive?.(archive.archiveId)}
                              className="h-6 px-2 text-[11px] border-0 rounded-[5px] bg-transparent text-[var(--text-secondary)] cursor-pointer hover:bg-[var(--state-hover)]"
                            >
                              Unlink
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {!viewedArchive && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="archive-switcher-link"
                        onClick={() => {
                          setVaultPopoverOpen(false);
                          onLinkArchive?.();
                        }}
                        className="w-full h-7 px-2 text-left text-[12px] border-0 rounded-[5px] bg-transparent text-[var(--text-primary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
                      >
                        Link an artist’s vault…
                      </button>
                    )}
                  </>
                )}
              </div>
              <div
                className="border-t p-1 flex flex-col gap-0.5"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-panel)' }}
              >
                {onCopyWholeVault && (
                  <button
                    type="button"
                    data-testid="vault-switcher-copy-all"
                    onClick={() => {
                      setVaultPopoverOpen(false);
                      onCopyWholeVault();
                    }}
                    className="w-full h-7 px-2 text-left text-[12px] border-0 rounded-[5px] bg-transparent text-[var(--text-primary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
                  >
                    Copy whole vault…
                  </button>
                )}
                <button
                  type="button"
                  data-testid="vault-switcher-add"
                  onClick={() => {
                    setVaultPopoverOpen(false);
                    onAddVault();
                  }}
                  className="w-full h-7 px-2 text-left text-[12px] border-0 rounded-[5px] bg-transparent text-[var(--text-primary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
                >
                  Switch to another vault…
                </button>
                {onCreateVault && (
                  <button
                    type="button"
                    data-testid="vault-switcher-create"
                    onClick={() => {
                      setVaultPopoverOpen(false);
                      onCreateVault();
                    }}
                    className="w-full h-7 px-2 text-left text-[12px] border-0 rounded-[5px] bg-transparent text-[var(--text-primary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)]"
                  >
                    Create new…
                  </button>
                )}
              </div>
            </div>
          )}

          <button
            type="button"
            data-testid="vault-switcher-trigger"
            aria-expanded={vaultPopoverOpen}
            aria-haspopup="menu"
            onClick={() => {
              if (!vaultPopoverOpen) onShowVaults?.();
              setConfirmRemoveId(null);
              setVaultPopoverOpen((open) => !open);
            }}
            className={`w-full px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer text-left border-0 transition-colors ${
              vaultPopoverOpen
                ? 'bg-[var(--state-selected)]'
                : 'bg-transparent hover:bg-[var(--state-hover)]'
            }`}
          >
            <div className="min-w-0 flex flex-col">
              <span className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
                Vault
              </span>
              <span
                data-testid="vault-switcher-label"
                className="text-[13px] font-medium truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                {viewedArchive
                  ? `${viewedArchive.name} (view only)`
                  : activeVault
                    ? activeVault.label
                    : 'No vault'}
              </span>
              {userRole === 'gallerist' && activeVault?.artistName && (
                <span className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                  {activeVault.artistName}
                </span>
              )}
            </div>
            <span className="text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
              {vaultPopoverOpen ? '▾' : '▴'}
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
};
