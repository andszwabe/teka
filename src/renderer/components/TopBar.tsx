import React, { useRef, useEffect } from 'react';
import { ASSET_ROLE_ORDER, formatAssetRoleLabel } from '../../shared/asset-roles';
import type {
  AppStage,
  ArchiveSummary,
  ArtworkFilter,
  AssetRole,
  EventComposition,
  EventFilter,
  EventKind,
  PersonFilter,
  PersonRole,
  VenueFilter,
  ViewMode,
} from '../../shared/types';
import { ONLY_IN_DRIVE_LABEL } from '../../shared/plain-words';
import { formatArtworkTypeLabel } from '../../shared/vocabularies';
import { resolveActiveEditableElement } from '../lib/keyboard-focus';

const STAGES: Array<{ id: AppStage; label: string; shortcut: string }> = [
  { id: 'browse', label: 'Browse', shortcut: '1' },
  { id: 'describe', label: 'Describe', shortcut: '2' },
];

export interface TopBarProps {
  stage: AppStage;
  onStageChange: (stage: AppStage) => void;
  viewMode: ViewMode;
  displayName?: string;
  summary: ArchiveSummary | null;
  search: string;
  onSearchChange: (val: string) => void;
  canBack?: boolean;
  canForward?: boolean;
  onNavigateBack?: () => void;
  onNavigateForward?: () => void;
  onSearchBlur?: () => void;
  onClearSearch?: () => void;
  onArtworkFilterBlur?: () => void;
  // Artworks filters
  artworkFilter: ArtworkFilter;
  onArtworkFilterChange: (patch: Partial<ArtworkFilter>, coalesceKey?: string) => void;
  // Events filters
  eventFilter: EventFilter;
  onEventFilterChange: (patch: Partial<EventFilter>) => void;
  // Venues filters
  venueFilter?: VenueFilter;
  onVenueFilterChange?: (patch: Partial<VenueFilter>) => void;
  // People filters
  personFilter?: PersonFilter;
  onPersonFilterChange?: (patch: Partial<PersonFilter>) => void;
  // Folders filters
  year: string | null;
  onYearChange: (val: string | null) => void;
  assetRole: AssetRole | 'all';
  onAssetRoleChange: (val: AssetRole | 'all') => void;
  missingJpegOnly: boolean;
  onToggleMissingJpeg: () => void;
  cloudOnly: boolean;
  onToggleCloudOnly: () => void;
  onRescan: () => void;
  onOpenExport?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  loading: boolean;
  onOpenSettings?: () => void;
  /** Whether the Settings drawer is open; drives the cog button's pressed look. */
  settingsOpen?: boolean;
  onOpenShortcuts?: () => void;
  /** Quiet update control shown between search and the utility actions (Browse only). */
  updateNotice?: React.ReactNode;
  /** Folder-tab category bar shown between the primary row and the filter bar (Browse only). */
  categoryTabs?: React.ReactNode;
  /** Toggles the joint-effort (multi-artist) artwork filter. */
  onToggleJointEffort?: () => void;
  shortcutsDisabled?: boolean;
}

function IconCog() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={15}
      height={15}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinejoin="round"
      aria-hidden="true"
      className="block shrink-0"
    >
      <circle cx="12" cy="12" r="3.4" />
      <path d="M10.49 4.55 L10.85 2.07 L13.15 2.07 L13.51 4.55 A7.6 7.6 0 0 1 16.20 5.67 L18.21 4.16 L19.84 5.79 L18.33 7.80 A7.6 7.6 0 0 1 19.45 10.49 L21.93 10.85 L21.93 13.15 L19.45 13.51 A7.6 7.6 0 0 1 18.33 16.20 L19.84 18.21 L18.21 19.84 L16.20 18.33 A7.6 7.6 0 0 1 13.51 19.45 L13.15 21.93 L10.85 21.93 L10.49 19.45 A7.6 7.6 0 0 1 7.80 18.33 L5.79 19.84 L4.16 18.21 L5.67 16.20 A7.6 7.6 0 0 1 4.55 13.51 L2.07 13.15 L2.07 10.85 L4.55 10.49 A7.6 7.6 0 0 1 5.67 7.80 L4.16 5.79 L5.79 4.16 L7.80 5.67 A7.6 7.6 0 0 1 10.49 4.55Z" />
    </svg>
  );
}

function IconSun() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={15}
      height={15}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      aria-hidden="true"
      className="block shrink-0"
    >
      <circle cx="12" cy="12" r="3.6" />
      <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.69 1.69M16.81 16.81l1.69 1.69M18.5 5.5l-1.69 1.69M7.19 16.81l-1.69 1.69" />
    </svg>
  );
}

function parseDimFilter(val: string): number | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function hasActiveArtworkFilters(artworkFilter: ArtworkFilter): boolean {
  return Boolean(
    artworkFilter.medium ||
      artworkFilter.year ||
      artworkFilter.artworkType ||
      artworkFilter.minHeightCm != null ||
      artworkFilter.maxHeightCm != null ||
      artworkFilter.minWidthCm != null ||
      artworkFilter.maxWidthCm != null ||
      artworkFilter.jointEffortOnly,
  );
}

export function buildClearArtworksFilterPatch(): Partial<ArtworkFilter> {
  return {
    medium: null,
    year: null,
    artworkType: null,
    minHeightCm: null,
    maxHeightCm: null,
    minWidthCm: null,
    maxWidthCm: null,
    jointEffortOnly: undefined,
  };
}

export const OPEN_DIALOG_SELECTOR = '[role="dialog"], [aria-modal="true"]';

export function hasOpenDialog(doc?: Pick<Document, 'querySelector'> | null): boolean {
  const targetDoc = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc;
  return Boolean(targetDoc?.querySelector(OPEN_DIALOG_SELECTOR));
}

export interface SearchShortcutInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  shortcutsDisabled: boolean;
  dialogOpen: boolean;
}

export function shouldTriggerSearchShortcut(input: SearchShortcutInput): boolean {
  if (!(input.metaKey || input.ctrlKey) || input.altKey || input.shiftKey) {
    return false;
  }
  if (input.key.toLowerCase() !== 'k') {
    return false;
  }
  if (input.shortcutsDisabled || input.dialogOpen) {
    return false;
  }
  return true;
}

export interface SearchShortcutKeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  preventDefault: () => void;
}

export interface SearchShortcutWindowLike {
  addEventListener: (
    type: 'keydown',
    listener: (e: SearchShortcutKeyboardEventLike) => void,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: SearchShortcutKeyboardEventLike) => void,
  ) => void;
}

export interface SearchShortcutListenerOptions {
  getStage: () => AppStage;
  onStageChange: (stage: AppStage) => void;
  focusSearch: () => void;
  getShortcutsDisabled: () => boolean;
  doc?: Pick<Document, 'querySelector'> | null;
  scheduleFocus?: (fn: () => void) => void;
}

export function attachSearchShortcutListener(
  win: SearchShortcutWindowLike | null | undefined,
  options: SearchShortcutListenerOptions,
): () => void {
  if (!win) {
    return () => {};
  }
  const schedule =
    options.scheduleFocus ??
    ((fn: () => void) => {
      setTimeout(fn, 0);
    });
  const handleKey = (e: SearchShortcutKeyboardEventLike) => {
    const allowed = shouldTriggerSearchShortcut({
      key: e.key,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      shortcutsDisabled: options.getShortcutsDisabled(),
      dialogOpen: hasOpenDialog(options.doc),
    });
    if (!allowed) {
      return;
    }
    e.preventDefault();
    if (options.getStage() !== 'browse') {
      options.onStageChange('browse');
    }
    schedule(() => {
      if (options.getShortcutsDisabled() || hasOpenDialog(options.doc)) {
        return;
      }
      options.focusSearch();
    });
  };
  win.addEventListener('keydown', handleKey);
  return () => win.removeEventListener('keydown', handleKey);
}

export type AppShortcut = 'shortcuts' | 'settings' | 'export';

export function resolveAppShortcut(
  event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  context: { stage: AppStage; editableFocus: boolean; shortcutsDisabled: boolean; dialogOpen: boolean },
): AppShortcut | null {
  if (context.shortcutsDisabled || context.dialogOpen || event.altKey) return null;
  if (!event.ctrlKey && !event.metaKey) {
    return event.key === '?' && !context.editableFocus ? 'shortcuts' : null;
  }
  if (event.shiftKey) return null;
  if (event.key === ',') return 'settings';
  return event.key.toLowerCase() === 'e' && context.stage === 'browse' ? 'export' : null;
}

export const TopBar: React.FC<TopBarProps> = ({
  stage,
  onStageChange,
  viewMode,
  displayName,
  summary,
  search,
  onSearchChange,
  canBack = false,
  canForward = false,
  onNavigateBack,
  onNavigateForward,
  onSearchBlur,
  onClearSearch,
  onArtworkFilterBlur,
  artworkFilter,
  onArtworkFilterChange,
  eventFilter,
  onEventFilterChange,
  venueFilter = {},
  onVenueFilterChange,
  personFilter = {},
  onPersonFilterChange,
  year,
  onYearChange,
  assetRole,
  onAssetRoleChange,
  missingJpegOnly,
  onToggleMissingJpeg,
  cloudOnly,
  onToggleCloudOnly,
  onRescan,
  onOpenExport,
  theme,
  onToggleTheme,
  loading,
  onOpenSettings,
  settingsOpen = false,
  onOpenShortcuts,
  updateNotice,
  categoryTabs,
  onToggleJointEffort,
  shortcutsDisabled = false,
}) => {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const onStageChangeRef = useRef(onStageChange);
  onStageChangeRef.current = onStageChange;
  const shortcutsDisabledRef = useRef(shortcutsDisabled);
  shortcutsDisabledRef.current = shortcutsDisabled;

  useEffect(() => {
    return attachSearchShortcutListener(window, {
      getStage: () => stageRef.current,
      onStageChange: (nextStage) => onStageChangeRef.current(nextStage),
      focusSearch: () => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      },
      getShortcutsDisabled: () => shortcutsDisabledRef.current,
    });
  }, []);

  const appShortcutsRef = useRef<Partial<Record<AppShortcut, () => void>>>({});
  appShortcutsRef.current = {
    shortcuts: onOpenShortcuts,
    settings: onOpenSettings,
    export: summary ? onOpenExport : undefined,
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const shortcut = resolveAppShortcut(event, {
        stage: stageRef.current,
        editableFocus: Boolean(resolveActiveEditableElement(event.target, document)),
        shortcutsDisabled: shortcutsDisabledRef.current,
        dialogOpen: hasOpenDialog(),
      });
      const run = shortcut && appShortcutsRef.current[shortcut];
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const selectStyle: React.CSSProperties = {
    backgroundColor: 'var(--surface-panel)',
    borderColor: 'var(--border-hairline)',
    color: 'var(--text-primary)',
  };

  const numInputClass =
    'h-7 w-16 px-1.5 text-[11px] border outline-none tabular-nums bg-[var(--surface-panel)] border-[var(--border-hairline)] text-[var(--text-primary)]';

  return (
    <header
      data-shortcuts-disabled={shortcutsDisabled ? 'true' : undefined}
      className="flex flex-col border-b shrink-0 select-none"
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {/* Primary Row: Wordmark, Stage Switcher, Search, Utility Actions.
          Wraps instead of clipping when the Interface scale shrinks the CSS viewport (140% on a
          1280-wide window); `min-h-12` keeps the usual 48px bar when everything fits. */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-1.5 min-h-12">
        <div className="flex items-center gap-3 flex-1 min-w-0">
          {/* Wordmark */}
          <div
            className="flex items-baseline gap-2.5 pr-3 border-r shrink-0"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <span
              data-testid="topbar-wordmark"
              className="font-editorial text-[20px] tracking-[0.06em] font-medium leading-none"
            >
              {displayName?.trim() || 'TEKA'}
            </span>
          </div>

          {/* Navigation History (Back · Forward) */}
          <div
            role="group"
            aria-label="Navigation history"
            data-testid="nav-history-controls"
            className="flex items-center shrink-0"
          >
            <button
              type="button"
              data-testid="nav-back-btn"
              aria-label="Back"
              title="Back (Alt+Left)"
              disabled={!canBack}
              onClick={onNavigateBack}
              className="h-7 w-7 flex items-center justify-center text-[13px] leading-none border cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--text-primary)]"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              ←
            </button>
            <button
              type="button"
              data-testid="nav-forward-btn"
              aria-label="Forward"
              title="Forward (Alt+Right)"
              disabled={!canForward}
              onClick={onNavigateForward}
              className="-ml-px h-7 w-7 flex items-center justify-center text-[13px] leading-none border cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--text-primary)]"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              →
            </button>
          </div>

          {/* Segmented Stage Switcher (Browse · Describe · Import) */}
          <div
            role="tablist"
            aria-label="Workspace stages"
            data-testid="stage-switcher"
            className="flex items-center shrink-0"
          >
            {STAGES.map((tab, idx) => {
              const active = stage === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`stage-tab-${tab.id}`}
                  data-stage={tab.id}
                  title={`${tab.label} (Ctrl+${tab.shortcut})`}
                  onClick={() => onStageChange(tab.id)}
                  className={`h-7 px-3 text-[12px] leading-none border cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--text-primary)] ${
                    idx > 0 ? '-ml-px' : ''
                  }`}
                  style={{
                    backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                    color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                    borderColor: active ? 'var(--accent-bg)' : 'var(--border-hairline)',
                    fontWeight: active ? 500 : 400,
                    position: active ? 'relative' : undefined,
                    zIndex: active ? 1 : undefined,
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Global Search (Browse stage) */}
          {stage === 'browse' && (
            <div className="relative flex-1 max-w-md min-w-[160px]">
              <input
                ref={searchInputRef}
                data-testid="topbar-search-input"
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                onBlur={() => onSearchBlur?.()}
                placeholder={
                  viewMode === 'events'
                    ? 'Search events, venues, cities… (Ctrl+K)'
                    : viewMode === 'venues'
                      ? 'Search venues, cities, countries… (Ctrl+K)'
                      : viewMode === 'people'
                        ? 'Search people, curators, text authors… (Ctrl+K)'
                        : 'Search artworks, mediums, events… (Ctrl+K)'
                }
                aria-label="Search vault"
                className="w-full h-8 px-2.5 text-[13px] border outline-none transition-colors"
                style={{
                  backgroundColor: 'var(--surface-app)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              />
              {search && (
                <button
                  type="button"
                  data-testid="topbar-search-clear"
                  onClick={() => (onClearSearch ? onClearSearch() : onSearchChange(''))}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] px-1 cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  ×
                </button>
              )}
            </div>
          )}

          {updateNotice}
        </div>

        {/* Utility Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {summary?.watch?.degraded && (
            // Watching stopped: the OS could not watch this many paths. Files changed outside the app will not appear
            // until a rescan, and saying nothing would make the archive look up to date when it is not (A-P2-6).
            <button
              type="button"
              data-testid="watch-degraded-notice"
              onClick={onRescan}
              disabled={loading}
              title={
                summary.watch.reason === 'too-many-open-files'
                  ? 'This computer has too many files open, so TEKA does not notice changes made outside it. Click to read the vault again.'
                  : summary.watch.reason === 'watch-limit'
                    ? 'Your vault has more folders than this computer can keep an eye on, so TEKA does not notice changes made outside it. Click to read the vault again.'
                    : 'TEKA does not notice changes made to this folder outside it. Click to read the vault again.'
              }
              className="h-8 px-2.5 flex items-center text-[11px] border cursor-pointer disabled:opacity-50"
              style={{
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
                backgroundColor: 'var(--surface-panel)',
              }}
            >
              {loading ? 'Reading the vault…' : 'May be out of date — read again'}
            </button>
          )}

          <button
            type="button"
            data-testid="topbar-import-btn"
            data-stage="ingest"
            title="Import images (Ctrl+3)"
            onClick={() => onStageChange('ingest')}
            className="h-8 px-3 text-[12px] border cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--text-primary)]"
            style={{
              backgroundColor: stage === 'ingest' ? 'var(--accent-bg)' : 'var(--surface-panel)',
              color: stage === 'ingest' ? 'var(--accent-fg)' : 'var(--text-primary)',
              borderColor: stage === 'ingest' ? 'var(--accent-bg)' : 'var(--border-hairline)',
              fontWeight: stage === 'ingest' ? 500 : 400,
            }}
          >
            Import…
          </button>

          {stage === 'browse' && (
            <button
              type="button"
              data-testid="topbar-export-btn"
              onClick={onOpenExport}
              disabled={!onOpenExport || !summary}
              title={summary ? 'Export JPEGs or a spreadsheet (Ctrl+E)' : 'Open a vault first'}
              className="h-8 px-3 text-[12px] border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              Export
            </button>
          )}

          <button
            type="button"
            data-testid="topbar-settings-btn"
            title="Settings (Ctrl+,)"
            aria-label="Settings"
            aria-pressed={settingsOpen}
            onClick={onOpenSettings}
            className="h-8 w-7 inline-flex items-center justify-center border cursor-pointer"
            style={{
              backgroundColor: settingsOpen ? 'var(--accent-bg)' : 'var(--surface-panel)',
              borderColor: settingsOpen ? 'var(--accent-bg)' : 'var(--border-hairline)',
              color: settingsOpen ? 'var(--accent-fg)' : 'var(--text-secondary)',
            }}
          >
            <IconCog />
          </button>

          <button
            type="button"
            data-testid="topbar-theme-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? 'Switch to dark' : 'Switch to light'}
            title={theme === 'light' ? 'Switch to dark' : 'Switch to light'}
            aria-pressed={theme === 'dark'}
            className="h-8 w-7 inline-flex items-center justify-center border cursor-pointer"
            style={{
              backgroundColor: theme === 'dark' ? 'var(--accent-bg)' : 'var(--surface-panel)',
              borderColor: theme === 'dark' ? 'var(--accent-bg)' : 'var(--border-hairline)',
              color: theme === 'dark' ? 'var(--accent-fg)' : 'var(--text-secondary)',
            }}
          >
            <IconSun />
          </button>

          {onOpenShortcuts && (
            <button
              type="button"
              data-testid="topbar-shortcuts-btn"
              onClick={onOpenShortcuts}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              className="h-8 w-8 text-[12px] border cursor-pointer"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
              }}
            >
              ?
            </button>
          )}
        </div>
      </div>

      {/* Category Folder Tabs (Browse only) */}
      {categoryTabs}

      {/* Mode-specific Inline Filter Bar (Browse stage only) */}
      {stage === 'browse' && (
        <div
          data-testid="browse-filter-bar"
          className="flex flex-wrap items-center gap-2 px-4 py-1.5"
          style={{
            backgroundColor: 'var(--surface-panel)',
          }}
        >
          {viewMode === 'artworks' && (
            <>
              <select
                aria-label="Filter artworks by medium"
                value={artworkFilter.medium ?? ''}
                onChange={(e) => onArtworkFilterChange({ medium: e.target.value || null })}
                disabled={!summary || (summary.mediums?.length ?? 0) === 0}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40 max-w-[160px]"
                style={selectStyle}
              >
                <option value="">All Mediums</option>
                {(summary?.mediums ?? []).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter artworks by year made"
                value={artworkFilter.year ?? ''}
                onChange={(e) => onArtworkFilterChange({ year: e.target.value || null })}
                disabled={!summary}
                className="h-7 px-2 text-[12px] border outline-none tabular-nums cursor-pointer disabled:opacity-40"
                style={selectStyle}
              >
                <option value="">All Years</option>
                {summary?.years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter artworks by type"
                value={artworkFilter.artworkType ?? ''}
                onChange={(e) => onArtworkFilterChange({ artworkType: e.target.value || null })}
                disabled={!summary || (summary.artworkTypes?.length ?? 0) === 0}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40 max-w-[140px]"
                style={selectStyle}
              >
                <option value="">All Types</option>
                {(summary?.artworkTypes ?? []).map((t) => (
                  <option key={t} value={t}>
                    {formatArtworkTypeLabel(t)}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <span>H</span>
                <input
                  type="number"
                  aria-label="Min height (cm)"
                  placeholder="min"
                  disabled={!summary}
                  value={artworkFilter.minHeightCm ?? ''}
                  onChange={(e) =>
                    onArtworkFilterChange(
                      { minHeightCm: parseDimFilter(e.target.value) },
                      'artwork-dimensions',
                    )
                  }
                  onBlur={() => onArtworkFilterBlur?.()}
                  className={numInputClass}
                />
                <span>–</span>
                <input
                  type="number"
                  aria-label="Max height (cm)"
                  placeholder="max"
                  disabled={!summary}
                  value={artworkFilter.maxHeightCm ?? ''}
                  onChange={(e) =>
                    onArtworkFilterChange(
                      { maxHeightCm: parseDimFilter(e.target.value) },
                      'artwork-dimensions',
                    )
                  }
                  onBlur={() => onArtworkFilterBlur?.()}
                  className={numInputClass}
                />
                <span className="ml-1">W</span>
                <input
                  type="number"
                  aria-label="Min width (cm)"
                  placeholder="min"
                  disabled={!summary}
                  value={artworkFilter.minWidthCm ?? ''}
                  onChange={(e) =>
                    onArtworkFilterChange(
                      { minWidthCm: parseDimFilter(e.target.value) },
                      'artwork-dimensions',
                    )
                  }
                  onBlur={() => onArtworkFilterBlur?.()}
                  className={numInputClass}
                />
                <span>–</span>
                <input
                  type="number"
                  aria-label="Max width (cm)"
                  placeholder="max"
                  disabled={!summary}
                  value={artworkFilter.maxWidthCm ?? ''}
                  onChange={(e) =>
                    onArtworkFilterChange(
                      { maxWidthCm: parseDimFilter(e.target.value) },
                      'artwork-dimensions',
                    )
                  }
                  onBlur={() => onArtworkFilterBlur?.()}
                  className={numInputClass}
                />
                <span>cm</span>
              </div>

              <button
                type="button"
                data-testid="filter-joint-effort-btn"
                aria-pressed={Boolean(artworkFilter.jointEffortOnly)}
                title="Works with more than one artist"
                disabled={!summary}
                onClick={() =>
                  onToggleJointEffort
                    ? onToggleJointEffort()
                    : onArtworkFilterChange({
                        jointEffortOnly: artworkFilter.jointEffortOnly ? undefined : true,
                      })
                }
                className={`h-7 px-2 text-[12px] rounded-[5px] border-0 cursor-pointer disabled:opacity-40 whitespace-nowrap transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--text-primary)] ${
                  artworkFilter.jointEffortOnly ? 'font-medium' : ''
                }`}
                style={{
                  backgroundColor: artworkFilter.jointEffortOnly
                    ? 'var(--surface-subtle)'
                    : 'transparent',
                  color: artworkFilter.jointEffortOnly
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
                }}
              >
                Joint effort
              </button>

              {hasActiveArtworkFilters(artworkFilter) && (
                <button
                  type="button"
                  data-testid="clear-artworks-filters"
                  onClick={() => onArtworkFilterChange(buildClearArtworksFilterPatch())}
                  className="h-7 px-2 text-[11px] border cursor-pointer"
                  style={selectStyle}
                >
                  Clear
                </button>
              )}
            </>
          )}

          {viewMode === 'events' && (
            <>
              <select
                aria-label="Filter events by kind"
                value={eventFilter.kind ?? ''}
                onChange={(e) =>
                  onEventFilterChange({ kind: (e.target.value || null) as EventKind | null })
                }
                disabled={!summary}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40"
                style={selectStyle}
              >
                <option value="">All Kinds</option>
                <option value="gallery">Gallery</option>
                <option value="museum">Museum</option>
                <option value="fair">Fair</option>
                <option value="biennial">Biennial</option>
                <option value="auction">Auction</option>
                <option value="other">Other</option>
              </select>

              <select
                aria-label="Filter events by year"
                value={eventFilter.year ?? ''}
                onChange={(e) => onEventFilterChange({ year: e.target.value || null })}
                disabled={!summary}
                className="h-7 px-2 text-[12px] border outline-none tabular-nums cursor-pointer disabled:opacity-40"
                style={selectStyle}
              >
                <option value="">All Years</option>
                {summary?.years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter events by composition"
                value={eventFilter.composition ?? ''}
                onChange={(e) =>
                  onEventFilterChange({
                    composition: (e.target.value || null) as EventComposition | null,
                  })
                }
                disabled={!summary}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40"
                style={selectStyle}
              >
                <option value="">All Compositions</option>
                <option value="solo">Solo</option>
                <option value="duo">Duo</option>
                <option value="group">Group</option>
              </select>

              <select
                aria-label="Filter events by venue"
                value={eventFilter.venue ?? ''}
                onChange={(e) => onEventFilterChange({ venue: e.target.value || null })}
                disabled={!summary || (summary.venues?.length ?? 0) === 0}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40 max-w-[150px]"
                style={selectStyle}
              >
                <option value="">All Venues</option>
                {(summary?.venues ?? []).map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter events by city"
                value={eventFilter.city ?? ''}
                onChange={(e) => onEventFilterChange({ city: e.target.value || null })}
                disabled={!summary || (summary.cities?.length ?? 0) === 0}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40 max-w-[130px]"
                style={selectStyle}
              >
                <option value="">All Cities</option>
                {(summary?.cities ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter events by country"
                value={eventFilter.country ?? ''}
                onChange={(e) => onEventFilterChange({ country: e.target.value || null })}
                disabled={!summary || (summary.countries?.length ?? 0) === 0}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40 max-w-[130px]"
                style={selectStyle}
              >
                <option value="">All Countries</option>
                {(summary?.countries ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              {(eventFilter.kind ||
                eventFilter.year ||
                eventFilter.composition ||
                eventFilter.venue ||
                eventFilter.city ||
                eventFilter.country) && (
                <button
                  type="button"
                  data-testid="clear-events-filters"
                  onClick={() =>
                    onEventFilterChange({
                      kind: null,
                      year: null,
                      composition: null,
                      venue: null,
                      city: null,
                      country: null,
                    })
                  }
                  className="h-7 px-2 text-[11px] border cursor-pointer"
                  style={selectStyle}
                >
                  Clear
                </button>
              )}
            </>
          )}

          {viewMode === 'venues' && onVenueFilterChange && (
            <>
              <select
                aria-label="Filter venues by city"
                value={venueFilter.city ?? ''}
                onChange={(e) => onVenueFilterChange({ city: e.target.value || null })}
                disabled={!summary || (summary.cities?.length ?? 0) === 0}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40 max-w-[150px]"
                style={selectStyle}
              >
                <option value="">All Cities</option>
                {(summary?.cities ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter venues by country"
                value={venueFilter.country ?? ''}
                onChange={(e) => onVenueFilterChange({ country: e.target.value || null })}
                disabled={!summary || (summary.countries?.length ?? 0) === 0}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40 max-w-[150px]"
                style={selectStyle}
              >
                <option value="">All Countries</option>
                {(summary?.countries ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              {(venueFilter.city || venueFilter.country) && (
                <button
                  type="button"
                  data-testid="clear-venues-filters"
                  onClick={() => onVenueFilterChange({ city: null, country: null })}
                  className="h-7 px-2 text-[11px] border cursor-pointer"
                  style={selectStyle}
                >
                  Clear
                </button>
              )}
            </>
          )}

          {viewMode === 'people' && onPersonFilterChange && (
            <>
              <select
                aria-label="Filter people by role"
                value={personFilter.role ?? ''}
                onChange={(e) =>
                  onPersonFilterChange({ role: (e.target.value || null) as PersonRole | null })
                }
                disabled={!summary}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40"
                style={selectStyle}
              >
                <option value="">All Roles</option>
                <option value="artist">Artists</option>
                <option value="curator">Curators</option>
                <option value="text_author">Text Authors</option>
              </select>
              {personFilter.role && (
                <button
                  type="button"
                  data-testid="clear-people-filters"
                  onClick={() => onPersonFilterChange({ role: null })}
                  className="h-7 px-2 text-[11px] border cursor-pointer"
                  style={selectStyle}
                >
                  Clear
                </button>
              )}
            </>
          )}

          {viewMode === 'folders' && (
            <>
              <select
                aria-label="Filter by year"
                value={year ?? ''}
                onChange={(e) => onYearChange(e.target.value || null)}
                disabled={!summary}
                className="h-7 px-2 text-[12px] border outline-none tabular-nums cursor-pointer disabled:opacity-40"
                style={selectStyle}
              >
                <option value="">All Years</option>
                {summary?.years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by type"
                value={assetRole}
                onChange={(e) => onAssetRoleChange(e.target.value as AssetRole | 'all')}
                disabled={!summary}
                className="h-7 px-2 text-[12px] border outline-none cursor-pointer disabled:opacity-40"
                style={selectStyle}
              >
                <option value="all">All Types</option>
                {ASSET_ROLE_ORDER.map((role) => (
                  <option key={role} value={role}>
                    {formatAssetRoleLabel(role, 'short')}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={onToggleMissingJpeg}
                disabled={!summary}
                className="h-7 px-2.5 text-[12px] border cursor-pointer disabled:opacity-40 whitespace-nowrap"
                style={{
                  backgroundColor: missingJpegOnly ? 'var(--accent-bg)' : 'var(--surface-panel)',
                  color: missingJpegOnly ? 'var(--accent-fg)' : 'var(--text-secondary)',
                  borderColor: missingJpegOnly ? 'var(--accent-bg)' : 'var(--border-hairline)',
                }}
              >
                Missing web JPEG
              </button>

              <button
                type="button"
                onClick={onToggleCloudOnly}
                disabled={!summary}
                className="h-7 px-2.5 text-[12px] border cursor-pointer disabled:opacity-40 whitespace-nowrap"
                style={{
                  backgroundColor: cloudOnly ? 'var(--accent-bg)' : 'var(--surface-panel)',
                  color: cloudOnly ? 'var(--accent-fg)' : 'var(--text-secondary)',
                  borderColor: cloudOnly ? 'var(--accent-bg)' : 'var(--border-hairline)',
                }}
              >
                {ONLY_IN_DRIVE_LABEL}
              </button>
            </>
          )}
        </div>
      )}
    </header>
  );
};
