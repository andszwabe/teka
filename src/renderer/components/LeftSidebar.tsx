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

interface LeftSidebarProps {
  summary: ArchiveSummary | null;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  folderTree: FolderNode[];
  selectedFolderNfc: string | null;
  onSelectFolder: (pathNfc: string | null) => void;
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
}

const PRIMARY_TABS: Array<{ id: 'artworks' | 'events' | 'venues' | 'people'; label: string }> = [
  { id: 'artworks', label: 'Artworks' },
  { id: 'events', label: 'Events' },
  { id: 'venues', label: 'Venues' },
  { id: 'people', label: 'People' },
];

function collectAncestorRelativePaths(nodes: FolderNode[], targetPathNfc: string): string[] {
  const ancestors: string[] = [];
  const walk = (list: FolderNode[], trail: string[]): boolean => {
    for (const node of list) {
      if (node.pathNfc === targetPathNfc) {
        ancestors.push(...trail);
        return true;
      }
      if (node.children.length > 0 && walk(node.children, [...trail, node.relativePathNfc])) {
        return true;
      }
    }
    return false;
  };
  walk(nodes, []);
  return ancestors;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  summary,
  viewMode,
  onViewModeChange,
  folderTree,
  selectedFolderNfc,
  onSelectFolder,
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
}) => {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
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
    if (!selectedFolderNfc || folderTree.length === 0) return;
    const ancestors = collectAncestorRelativePaths(folderTree, selectedFolderNfc);
    if (ancestors.length === 0) return;
    setCollapsed((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const rel of ancestors) {
        if (next[rel]) {
          next[rel] = false;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [selectedFolderNfc, folderTree]);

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

  const activeVault = useMemo(
    () =>
      vaultState.activeVaultId
        ? vaultState.vaults.find((v) => v.id === vaultState.activeVaultId) ?? null
        : null,
    [vaultState],
  );

  const artworkYearEntries = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of artworks) {
      const y = a.year && a.year.trim() ? a.year.trim() : 'Undated';
      counts.set(y, (counts.get(y) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => {
        if (a === 'Undated') return 1;
        if (b === 'Undated') return -1;
        return b.localeCompare(a);
      })
      .map(([yr, count]) => ({ year: yr, count }));
  }, [artworks]);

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

  const toggleNode = (relPath: string) => {
    setCollapsed((prev) => ({ ...prev, [relPath]: !prev[relPath] }));
  };

  const renderFolderNode = (node: FolderNode, depth: number) => {
    const isSelected = selectedFolderNfc === node.pathNfc;
    const isCollapsed = Boolean(collapsed[node.relativePathNfc]);
    const hasChildren = node.children.length > 0;

    return (
      <div key={node.relativePathNfc}>
        <div
          data-testid="folder-tree-node"
          data-folder-path={node.pathNfc}
          data-selected={isSelected ? 'true' : 'false'}
          className="flex items-center justify-between pr-3 py-1.5 cursor-pointer select-none border-l-2"
          style={{
            paddingLeft: `${12 + depth * 14}px`,
            backgroundColor: isSelected ? 'var(--surface-subtle)' : 'transparent',
            borderLeftColor: isSelected ? 'var(--text-primary)' : 'transparent',
            color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
          }}
          onClick={() => onSelectFolder(node.pathNfc)}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {hasChildren ? (
              <button
                type="button"
                aria-label={isCollapsed ? 'Expand folder' : 'Collapse folder'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleNode(node.relativePathNfc);
                }}
                className="w-4 h-4 flex items-center justify-center text-[10px] shrink-0 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                {isCollapsed ? '▸' : '▾'}
              </button>
            ) : (
              <span className="w-4 inline-block shrink-0" />
            )}
            <span
              className={`truncate ${
                node.isYearFolder
                  ? 'font-editorial text-[16px] font-medium'
                  : 'text-[13px]'
              }`}
              style={{ color: isSelected || node.isYearFolder ? 'var(--text-primary)' : undefined }}
            >
              {node.name}
            </span>
          </div>
          <span
            className="text-[11px] tabular-nums ml-2 shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            {node.stackCount}
          </span>
        </div>
        {hasChildren && !isCollapsed && (
          <div>{node.children.map((child) => renderFolderNode(child, depth + 1))}</div>
        )}
      </div>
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

      {/* Primary Segmented View Switcher: Artworks | Events + secondary Folders toggle */}
      <div
        className="p-2.5 border-b flex flex-col gap-1.5 shrink-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="grid grid-cols-2 gap-1" role="tablist" aria-label="Browse modes">
          {PRIMARY_TABS.map((tab) => {
            const active = viewMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`view-tab-${tab.id}`}
                onClick={() => onViewModeChange(tab.id)}
                className="h-7 text-[12px] border cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent-bg)' : 'var(--surface-app)',
                  color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                  borderColor: active ? 'var(--accent-bg)' : 'var(--border-hairline)',
                  fontWeight: active ? 500 : 400,
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="view-tab-folders"
          aria-pressed={viewMode === 'folders'}
          onClick={() => onViewModeChange('folders')}
          className="h-6 px-2 text-[11px] border cursor-pointer flex items-center justify-between transition-colors"
          style={{
            backgroundColor: viewMode === 'folders' ? 'var(--surface-subtle)' : 'transparent',
            color: viewMode === 'folders' ? 'var(--text-primary)' : 'var(--text-muted)',
            borderColor:
              viewMode === 'folders' ? 'var(--border-strong)' : 'var(--border-hairline)',
            fontWeight: viewMode === 'folders' ? 500 : 400,
          }}
        >
          <span>Folders</span>
          {summary && <span className="tabular-nums text-[10px]">{summary.totalStacks}</span>}
        </button>
      </div>

      {/* Tree / List Content */}
      <div className="flex-1 overflow-y-auto py-2">
        {!summary ? (
          <div className="px-4 py-6 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            Open a vault to browse your collection.
          </div>
        ) : viewMode === 'folders' ? (
          <div>
            <div
              className="flex items-center justify-between px-3 py-1.5 cursor-pointer border-l-2 mb-1"
              style={{
                backgroundColor: selectedFolderNfc === null ? 'var(--surface-subtle)' : 'transparent',
                borderLeftColor:
                  selectedFolderNfc === null ? 'var(--text-primary)' : 'transparent',
                color: selectedFolderNfc === null ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
              onClick={() => onSelectFolder(null)}
            >
              <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                All Folders
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {summary.totalStacks}
              </span>
            </div>
            {folderTree.map((node) => renderFolderNode(node, 0))}
          </div>
        ) : viewMode === 'artworks' ? (
          <div>
            <button
              type="button"
              onClick={() => onSelectYear(null)}
              className="w-full text-left flex items-center justify-between px-3 py-1.5 cursor-pointer border-0 border-l-2 mb-1"
              style={{
                backgroundColor:
                  selectedArtworkInvNo === null && selectedYear === null
                    ? 'var(--surface-subtle)'
                    : 'transparent',
                borderLeftColor:
                  selectedArtworkInvNo === null && selectedYear === null
                    ? 'var(--text-primary)'
                    : 'transparent',
                color:
                  selectedArtworkInvNo === null && selectedYear === null
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
              }}
            >
              <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                All Artworks
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {artworks.length}
              </span>
            </button>

            {artworkYearEntries.length > 0 && (
              <div className="mb-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                <div
                  className="px-3 py-1 text-[10px] uppercase tracking-[0.08em]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Years
                </div>
                {artworkYearEntries.map(({ year: y, count }) => {
                  const isUndated = y === 'Undated';
                  const active = !isUndated && selectedYear === y && selectedArtworkInvNo === null;
                  return (
                    <button
                      key={y}
                      type="button"
                      disabled={isUndated}
                      onClick={() => {
                        if (isUndated) return;
                        onSelectYear(selectedYear === y ? null : y);
                      }}
                      className="w-full text-left flex items-baseline justify-between px-3 py-1 border-0 border-l-2 cursor-pointer disabled:cursor-default"
                      style={{
                        backgroundColor: active ? 'var(--surface-subtle)' : 'transparent',
                        borderLeftColor: active ? 'var(--text-primary)' : 'transparent',
                        color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      <span className="font-editorial text-[15px]">{y}</span>
                      <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div
              className="px-3 py-1 text-[10px] uppercase tracking-[0.08em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Artworks ({artworks.length})
            </div>
            {artworks.length === 0 ? (
              <div className="px-3 py-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                {summary.totalStacks === 0 ? 'Your vault is empty.' : 'No artworks to show.'}
              </div>
            ) : (
              artworksByYear.map(([yr, group]) => (
                <div key={yr}>
                  <div
                    className="px-3 pt-2 pb-1 text-[11px] flex items-baseline justify-between"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <span className="font-editorial text-[14px]" style={{ color: 'var(--text-primary)' }}>
                      {yr}
                    </span>
                    <span className="tabular-nums">{group.length}</span>
                  </div>
                  {group.map((work) => {
                    const active = selectedArtworkInvNo === work.artworkInvNo;
                    return (
                      <button
                        key={work.artworkInvNo}
                        type="button"
                        onClick={() => onSelectArtwork(active ? null : work.artworkInvNo)}
                        className="w-full text-left px-3 py-1.5 flex items-baseline justify-between gap-2 cursor-pointer border-b border-l-2"
                        style={{
                          borderBottomColor: 'var(--border-hairline)',
                          borderLeftColor: active ? 'var(--text-primary)' : 'transparent',
                          backgroundColor: active ? 'var(--surface-subtle)' : 'transparent',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="font-editorial text-[15px] truncate">{work.title}</div>
                          <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                            {[work.year, work.dimensionsRaw].filter(Boolean).join(' · ') || 'Artwork'}
                          </div>
                        </div>
                        <span className="text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {work.stackSummary?.totalStacks ?? work.stackCount}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        ) : viewMode === 'events' ? (
          <div>
            <button
              type="button"
              onClick={() => onSelectEvent(null)}
              className="w-full text-left flex items-center justify-between px-3 py-1.5 cursor-pointer border-0 border-l-2 mb-1"
              style={{
                backgroundColor: selectedEventId === null ? 'var(--surface-subtle)' : 'transparent',
                borderLeftColor: selectedEventId === null ? 'var(--text-primary)' : 'transparent',
                color: selectedEventId === null ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                All Events
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {events.length}
              </span>
            </button>

            {events.length === 0 ? (
              <div className="px-3 py-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                {summary.totalStacks === 0 ? 'Your vault is empty.' : 'No events to show.'}
              </div>
            ) : (
              events.map((ev) => {
                const active = selectedEventId === ev.eventId;
                return (
                  <button
                    key={ev.eventId}
                    type="button"
                    onClick={() => onSelectEvent(active ? null : ev.eventId)}
                    className="w-full text-left px-3 py-2 flex items-baseline justify-between gap-2 cursor-pointer border-b border-l-2"
                    style={{
                      borderBottomColor: 'var(--border-hairline)',
                      borderLeftColor: active ? 'var(--text-primary)' : 'transparent',
                      backgroundColor: active ? 'var(--surface-subtle)' : 'transparent',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="font-editorial text-[15px] truncate">{ev.title}</div>
                      <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                        {[ev.kind, ev.year, ev.venue].filter(Boolean).join(' · ') || 'Event'}
                      </div>
                      <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                        {countWords([ev.artworkCount, 'artwork'], [ev.viewCount, 'view'])}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        ) : viewMode === 'venues' ? (
          <div>
            <button
              type="button"
              onClick={() => onSelectVenue?.(null)}
              className="w-full text-left flex items-center justify-between px-3 py-1.5 cursor-pointer border-0 border-l-2 mb-1"
              style={{
                backgroundColor: selectedVenueKey === null ? 'var(--surface-subtle)' : 'transparent',
                borderLeftColor: selectedVenueKey === null ? 'var(--text-primary)' : 'transparent',
                color: selectedVenueKey === null ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                All Venues
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {venues.length}
              </span>
            </button>
            {venues.length === 0 ? (
              <div className="px-3 py-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                No venues to show.
              </div>
            ) : (
              venues.map((v) => {
                const active = selectedVenueKey === v.venueKey;
                return (
                  <button
                    key={v.venueKey}
                    type="button"
                    onClick={() => onSelectVenue?.(active ? null : v.venueKey)}
                    className="w-full text-left px-3 py-2 flex items-baseline justify-between gap-2 cursor-pointer border-b border-l-2"
                    style={{
                      borderBottomColor: 'var(--border-hairline)',
                      borderLeftColor: active ? 'var(--text-primary)' : 'transparent',
                      backgroundColor: active ? 'var(--surface-subtle)' : 'transparent',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="font-editorial text-[15px] truncate">{v.name}</div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {[v.city, v.country].filter(Boolean).join(', ') || 'Venue'}
                      </div>
                    </div>
                    <span className="text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {countWords([v.eventCount, 'event'])}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        ) : (
          <div>
            <button
              type="button"
              onClick={() => onSelectPerson?.(null)}
              className="w-full text-left flex items-center justify-between px-3 py-1.5 cursor-pointer border-0 border-l-2 mb-1"
              style={{
                backgroundColor: selectedPersonKey === null ? 'var(--surface-subtle)' : 'transparent',
                borderLeftColor: selectedPersonKey === null ? 'var(--text-primary)' : 'transparent',
                color: selectedPersonKey === null ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              <span className="text-[12px] font-medium uppercase tracking-[0.06em]">
                All People
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {people.length}
              </span>
            </button>
            {people.length === 0 ? (
              <div className="px-3 py-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                No people to show.
              </div>
            ) : (
              people.map((p) => {
                const active = selectedPersonKey === p.personKey;
                return (
                  <button
                    key={p.personKey}
                    type="button"
                    onClick={() => onSelectPerson?.(active ? null : p.personKey)}
                    className="w-full text-left px-3 py-2 flex items-baseline justify-between gap-2 cursor-pointer border-b border-l-2"
                    style={{
                      borderBottomColor: 'var(--border-hairline)',
                      borderLeftColor: active ? 'var(--text-primary)' : 'transparent',
                      backgroundColor: active ? 'var(--surface-subtle)' : 'transparent',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-editorial text-[15px] truncate">{p.name}</span>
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
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {p.roles
                          .map((r) => (r === 'text_author' ? 'text author' : r))
                          .join(' · ')}
                      </div>
                      <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--text-muted)' }}>
                        {countWords([p.artworkCount, 'artwork'], [p.eventCount, 'event'])}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Bottom-left Obsidian-style Vault Switcher */}
      <div className="border-t shrink-0" style={{ borderColor: 'var(--border-hairline)' }}>
        {/* The popover anchors here, so it opens above its trigger. */}
        <div ref={switcherRef} className="relative">
          {vaultPopoverOpen && (
            <div
              data-testid="vault-switcher-popover"
              role="menu"
              className="absolute bottom-full left-2 right-2 mb-1.5 z-40 border flex flex-col max-h-72 overflow-hidden"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <div
                className="px-3 py-1.5 border-b text-[10px] uppercase tracking-[0.08em]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-muted)',
                }}
              >
                Vaults
              </div>
              <div className="overflow-y-auto flex-1">
                {vaultState.vaults.length === 0 ? (
                  <div className="px-3 py-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                    No vaults added yet.
                  </div>
                ) : (
                  vaultState.vaults.map((vault) => {
                    const isActive = vault.id === vaultState.activeVaultId;
                    if (vault.missing) {
                      const confirming = confirmRemoveId === vault.id;
                      const action = (testId: string, label: string, onClick: () => void) => (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid={testId}
                          onClick={onClick}
                          className="h-6 px-2 text-[11px] border cursor-pointer"
                          style={{
                            backgroundColor: 'var(--surface-panel)',
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--text-primary)',
                          }}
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
                          className="px-3 py-2 border-b flex flex-col gap-1.5"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="text-[12px] truncate"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {vault.label}
                            </span>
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
                        onClick={() => {
                          setVaultPopoverOpen(false);
                          if (!isActive) onSwitchVault(vault.id);
                        }}
                        className="w-full text-left px-3 py-2 border-0 border-b border-l-2 cursor-pointer flex items-center justify-between gap-2 transition-colors"
                        style={{
                          borderBottomColor: 'var(--border-hairline)',
                          borderLeftColor: isActive ? 'var(--text-primary)' : 'transparent',
                          backgroundColor: isActive ? 'var(--surface-subtle)' : 'transparent',
                          color: 'var(--text-primary)',
                        }}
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
              </div>
              <div
                className="border-t p-1.5 flex flex-col gap-1.5"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-app)' }}
              >
                <button
                  type="button"
                  data-testid="vault-switcher-add"
                  onClick={() => {
                    setVaultPopoverOpen(false);
                    onAddVault();
                  }}
                  className="w-full h-7 px-2.5 text-left text-[12px] border cursor-pointer"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                  }}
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
                    className="w-full h-7 px-2.5 text-left text-[12px] border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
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
            className="w-full px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer text-left border-0 bg-transparent hover:bg-[var(--surface-subtle)] transition-colors"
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
                {activeVault ? activeVault.label : 'No vault'}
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
