import React, { useRef, useEffect } from 'react';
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
import { BROWSE_MODE, IMPORT_MODE, getRegisteredModes, type ModeDefinition, type ModeId } from '../modes';

export interface TopBarProps {
  stage: AppStage;
  onStageChange: (stage: AppStage) => void;
  /** Active mode id from the mode registry; defaults to `stage`. */
  activeMode?: ModeId;
  /** Registered modes to render in the centred mode switcher; defaults to the global registry. */
  modes?: readonly ModeDefinition[];
  /** Called when a user selects a mode in the top bar. Falls back to `onStageChange` for built-in stages. */
  onModeChange?: (modeId: ModeId) => void;
  /** Called when the wordmark is clicked (Home reset). Falls back to switching to Browse. */
  onHome?: () => void;
  /** Says where Home goes, when that is not Browse Artworks. */
  homeTitle?: string;
  /** Optional vault label (no longer rendered in the top bar; shown bottom-left in the switcher). */
  vaultName?: string;
  /** Compact Undo/Redo controls shown only when no right panel is open and history exists. */
  undoRedo?: {
    canUndo: boolean;
    canRedo: boolean;
    undoLabel: string | null;
    redoLabel: string | null;
    busy: boolean;
    onUndo: () => void;
    onRedo: () => void;
  } | null;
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
  /** Whether Browse is listing the photos that miss required details. */
  needsDetailsOnly?: boolean;
  onToggleNeedsDetails?: () => void;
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

export function getBrowseSearchPlaceholder(viewMode: ViewMode): string {
  switch (viewMode) {
    case 'events':
      return 'Search events';
    case 'venues':
      return 'Search venues';
    case 'people':
      return 'Search people';
    case 'details_missing':
      return 'Search missing details';
    case 'other_files':
      return 'Search other files';
    case 'artworks':
    default:
      return 'Search artworks';
  }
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

interface FilterSelectProps {
  ariaLabel: string;
  value: string;
  active: boolean;
  disabled?: boolean;
  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  className?: string;
  children: React.ReactNode;
}

function FilterSelect({
  ariaLabel,
  value,
  active,
  disabled = false,
  onChange,
  className,
  children,
}: FilterSelectProps) {
  return (
    <span className="relative inline-flex items-center shrink-0">
      <select
        aria-label={ariaLabel}
        data-filter-active={active ? 'true' : 'false'}
        value={value}
        onChange={onChange}
        disabled={disabled}
        className={`appearance-none h-7 pl-2 pr-6 text-[12px] border-0 rounded-[5px] cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
          active
            ? 'bg-[var(--state-selected)] text-[var(--text-primary)] font-medium'
            : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
        } ${className ?? ''}`}
        style={
          active
            ? { backgroundColor: 'var(--state-selected)', color: 'var(--text-primary)' }
            : undefined
        }
      >
        {children}
      </select>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute right-2 text-[10px] leading-none ${
          disabled ? 'opacity-40' : ''
        }`}
        style={{ color: active ? 'var(--text-primary)' : 'var(--text-muted)' }}
      >
        ▾
      </span>
    </span>
  );
}

function filterToggleClass(active: boolean): string {
  return `h-7 px-2 text-[12px] rounded-[5px] border-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
    active
      ? 'bg-[var(--state-selected)] text-[var(--text-primary)] font-medium'
      : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
  }`;
}

function filterToggleStyle(active: boolean): React.CSSProperties | undefined {
  return active
    ? { backgroundColor: 'var(--state-selected)', color: 'var(--text-primary)' }
    : undefined;
}

function dimInputClass(active: boolean): string {
  return `teka-dim-input h-6 w-12 px-1 text-[11px] tabular-nums border-0 border-b rounded-none bg-transparent text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors hover:bg-[var(--state-hover)] focus:bg-transparent focus:border-b-[var(--text-primary)] focus:shadow-[0_1px_0_var(--text-primary)] disabled:opacity-40 disabled:cursor-not-allowed ${
    active
      ? 'border-b-[var(--text-primary)] shadow-[0_1px_0_var(--text-primary)] font-medium'
      : 'border-b-[var(--border-strong)]'
  }`;
}

const clearFilterBtnClass =
  'h-7 px-2 text-[11px] border-0 rounded-[5px] bg-transparent text-[var(--text-secondary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]';

export const TopBar: React.FC<TopBarProps> = ({
  stage,
  onStageChange,
  activeMode,
  modes,
  onModeChange,
  onHome,
  homeTitle = 'Home (Browse Artworks)',
  undoRedo = null,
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
  cloudOnly,
  onToggleCloudOnly,
  needsDetailsOnly = false,
  onToggleNeedsDetails,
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
  const resolvedModes = modes ?? getRegisteredModes();
  const resolvedMode: ModeId = activeMode ?? stage;
  const effectiveStage: AppStage =
    resolvedMode === BROWSE_MODE.id || resolvedMode === IMPORT_MODE.id
      ? (resolvedMode as AppStage)
      : stage;
  const isBrowseMode = resolvedMode === BROWSE_MODE.id;
  const searchPlaceholder = getBrowseSearchPlaceholder(viewMode);
  const wordmarkLabel = displayName?.trim() || 'TEKA';

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const stageRef = useRef<AppStage>(effectiveStage);
  stageRef.current = effectiveStage;
  const activeModeRef = useRef<ModeId>(resolvedMode);
  activeModeRef.current = resolvedMode;
  const onStageChangeRef = useRef(onStageChange);
  onStageChangeRef.current = onStageChange;
  const onModeChangeRef = useRef(onModeChange);
  onModeChangeRef.current = onModeChange;
  const shortcutsDisabledRef = useRef(shortcutsDisabled);
  shortcutsDisabledRef.current = shortcutsDisabled;

  const handleModeSelect = (nextMode: ModeId) => {
    if (onModeChange) {
      onModeChange(nextMode);
      return;
    }
    if (nextMode === BROWSE_MODE.id || nextMode === IMPORT_MODE.id) {
      onStageChange(nextMode as AppStage);
    }
  };

  useEffect(() => {
    return attachSearchShortcutListener(window, {
      getStage: () => stageRef.current,
      onStageChange: (nextStage) => {
        if (onModeChangeRef.current) onModeChangeRef.current(nextStage);
        else onStageChangeRef.current(nextStage);
      },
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
        stage: (activeModeRef.current === BROWSE_MODE.id ? BROWSE_MODE.id : IMPORT_MODE.id) as AppStage,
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

  return (
    <header
      data-shortcuts-disabled={shortcutsDisabled ? 'true' : undefined}
      className="flex flex-col border-b shrink-0 select-none"
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {/* Primary Row: 1fr auto 1fr grid — wordmark left, centred modes, actions right. */}
      <div data-testid="topbar-primary-row" className="teka-topbar-primary">
        <div className="teka-topbar-left">
          {/* Wordmark (Home) */}
          <div className="teka-topbar-brand">
            <button
              type="button"
              data-testid="topbar-wordmark"
              aria-label={wordmarkLabel === 'TEKA' ? 'TEKA — Home' : `${wordmarkLabel} — Home`}
              title={homeTitle}
              onClick={() => (onHome ? onHome() : handleModeSelect('browse'))}
              className="teka-topbar-wordmark font-editorial border-0"
            >
              {wordmarkLabel}
            </button>
          </div>

          {/* Navigation History (Back · Forward) */}
          <div
            role="group"
            aria-label="Navigation history"
            data-testid="nav-history-controls"
            className="flex items-center gap-0.5 shrink-0"
          >
            <button
              type="button"
              data-testid="nav-back-btn"
              aria-label="Back"
              title="Back (Alt+Left)"
              disabled={!canBack}
              onClick={onNavigateBack}
              className="h-7 w-7 flex items-center justify-center text-[13px] leading-none border-0 rounded-[5px] bg-transparent text-[var(--text-secondary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[var(--text-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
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
              className="h-7 w-7 flex items-center justify-center text-[13px] leading-none border-0 rounded-[5px] bg-transparent text-[var(--text-secondary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[var(--text-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            >
              →
            </button>
          </div>

          {undoRedo && (undoRedo.canUndo || undoRedo.canRedo) && (
            <div
              role="group"
              aria-label="Edit history"
              data-testid="topbar-history-controls"
              className="flex items-center gap-0.5 shrink-0"
            >
              <button
                type="button"
                data-testid="topbar-undo-btn"
                aria-label={undoRedo.undoLabel ?? 'Undo'}
                title={
                  undoRedo.undoLabel
                    ? `${undoRedo.undoLabel} (Ctrl+Z)`
                    : 'Nothing to undo (Ctrl+Z)'
                }
                disabled={!undoRedo.canUndo || undoRedo.busy}
                onClick={undoRedo.onUndo}
                className="h-7 px-2 flex items-center justify-center text-[11px] leading-none border-0 rounded-[5px] bg-transparent text-[var(--text-secondary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
              >
                Undo
              </button>
              <button
                type="button"
                data-testid="topbar-redo-btn"
                aria-label={undoRedo.redoLabel ?? 'Redo'}
                title={
                  undoRedo.redoLabel
                    ? `${undoRedo.redoLabel} (Ctrl+Shift+Z)`
                    : 'Nothing to redo (Ctrl+Shift+Z)'
                }
                disabled={!undoRedo.canRedo || undoRedo.busy}
                onClick={undoRedo.onRedo}
                className="h-7 px-2 flex items-center justify-center text-[11px] leading-none border-0 rounded-[5px] bg-transparent text-[var(--text-secondary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
              >
                Redo
              </button>
            </div>
          )}
        </div>

        {/* Centred Mode Switcher */}
        <nav aria-label="Modes" data-testid="topbar-modes" className="teka-topbar-modes">
          {resolvedModes.map((mode) => {
            const active = resolvedMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                data-testid={`topbar-mode-${mode.id}`}
                data-stage={mode.id}
                aria-current={active ? 'page' : undefined}
                title={`${mode.label} (Ctrl+${mode.shortcut.toUpperCase()})`}
                onClick={() => handleModeSelect(mode.id)}
                className="teka-topbar-mode-btn border-0"
              >
                {mode.label}
              </button>
            );
          })}
        </nav>

        {/* Utility Actions */}
        <div className="teka-topbar-right">
          {updateNotice}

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
              className="h-7 px-2 flex items-center text-[11px] border-0 rounded-[5px] bg-[var(--state-hover)] text-[var(--text-primary)] cursor-pointer transition-colors hover:bg-[var(--state-selected)] disabled:opacity-50"
            >
              {loading ? 'Reading the vault…' : 'May be out of date — read again'}
            </button>
          )}

          {isBrowseMode &&
            ((summary?.needsDetailsCount ?? 0) > 0 || needsDetailsOnly) && (
              <button
                type="button"
                data-testid="topbar-details-missing-btn"
                aria-pressed={needsDetailsOnly}
                title="Show the photos that still need details"
                onClick={onToggleNeedsDetails}
                className={`h-7 px-2.5 text-[12px] leading-none tabular-nums border-0 rounded-[5px] cursor-pointer whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
                  needsDetailsOnly
                    ? 'bg-[var(--state-selected)] text-[var(--text-primary)] font-medium'
                    : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)]'
                }`}
              >
                Details missing ({summary?.needsDetailsCount ?? 0})
              </button>
            )}

          {isBrowseMode && (
            <button
              type="button"
              data-testid="topbar-export-btn"
              onClick={onOpenExport}
              disabled={!onOpenExport || !summary}
              title={summary ? 'Export JPEGs or a spreadsheet (Ctrl+E)' : 'Open a vault first'}
              className="h-7 px-2.5 text-[12px] leading-none font-medium border-0 rounded-[5px] bg-transparent text-[var(--text-primary)] cursor-pointer whitespace-nowrap transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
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
            className={`h-7 w-7 inline-flex items-center justify-center border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
              settingsOpen
                ? 'bg-[var(--state-selected)] text-[var(--text-primary)]'
                : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
            }`}
            style={
              settingsOpen
                ? { backgroundColor: 'var(--state-selected)', color: 'var(--text-primary)' }
                : undefined
            }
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
            className={`h-7 w-7 inline-flex items-center justify-center border-0 rounded-[5px] cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
              theme === 'dark'
                ? 'bg-[var(--state-selected)] text-[var(--text-primary)]'
                : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]'
            }`}
            style={
              theme === 'dark'
                ? { backgroundColor: 'var(--state-selected)', color: 'var(--text-primary)' }
                : undefined
            }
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
              className="h-7 w-7 inline-flex items-center justify-center text-[12px] border-0 rounded-[5px] bg-transparent text-[var(--text-secondary)] cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            >
              ?
            </button>
          )}
        </div>
      </div>

      {/* Category Folder Tabs (Browse only) */}
      {categoryTabs}

      {/* Mode-specific Search & Inline Filter Bar (Browse mode only) */}
      {isBrowseMode && (() => {
        let filterControls: React.ReactNode = null;
        if (viewMode === 'artworks') {
          filterControls = (
            <>
              <FilterSelect
                ariaLabel="Filter artworks by medium"
                value={artworkFilter.medium ?? ''}
                active={Boolean(artworkFilter.medium)}
                onChange={(e) => onArtworkFilterChange({ medium: e.target.value || null })}
                disabled={!summary || (summary.mediums?.length ?? 0) === 0}
                className="max-w-[150px]"
              >
                <option value="">All Mediums</option>
                {(summary?.mediums ?? []).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </FilterSelect>

              <FilterSelect
                ariaLabel="Filter artworks by year made"
                value={artworkFilter.year ?? ''}
                active={Boolean(artworkFilter.year)}
                onChange={(e) => onArtworkFilterChange({ year: e.target.value || null })}
                disabled={!summary}
                className="tabular-nums"
              >
                <option value="">All Years</option>
                {summary?.years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </FilterSelect>

              <FilterSelect
                ariaLabel="Filter artworks by type"
                value={artworkFilter.artworkType ?? ''}
                active={Boolean(artworkFilter.artworkType)}
                onChange={(e) => onArtworkFilterChange({ artworkType: e.target.value || null })}
                disabled={!summary || (summary.artworkTypes?.length ?? 0) === 0}
                className="max-w-[130px]"
              >
                <option value="">All Types</option>
                {(summary?.artworkTypes ?? []).map((t) => (
                  <option key={t} value={t}>
                    {formatArtworkTypeLabel(t)}
                  </option>
                ))}
              </FilterSelect>

              <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <span
                  className={
                    artworkFilter.minHeightCm != null || artworkFilter.maxHeightCm != null
                      ? 'font-medium text-[var(--text-primary)]'
                      : undefined
                  }
                >
                  H
                </span>
                <input
                  type="number"
                  aria-label="Min height (cm)"
                  data-filter-active={artworkFilter.minHeightCm != null ? 'true' : 'false'}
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
                  className={dimInputClass(artworkFilter.minHeightCm != null)}
                />
                <span>–</span>
                <input
                  type="number"
                  aria-label="Max height (cm)"
                  data-filter-active={artworkFilter.maxHeightCm != null ? 'true' : 'false'}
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
                  className={dimInputClass(artworkFilter.maxHeightCm != null)}
                />
                <span
                  className={`ml-1 ${
                    artworkFilter.minWidthCm != null || artworkFilter.maxWidthCm != null
                      ? 'font-medium text-[var(--text-primary)]'
                      : ''
                  }`}
                >
                  W
                </span>
                <input
                  type="number"
                  aria-label="Min width (cm)"
                  data-filter-active={artworkFilter.minWidthCm != null ? 'true' : 'false'}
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
                  className={dimInputClass(artworkFilter.minWidthCm != null)}
                />
                <span>–</span>
                <input
                  type="number"
                  aria-label="Max width (cm)"
                  data-filter-active={artworkFilter.maxWidthCm != null ? 'true' : 'false'}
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
                  className={dimInputClass(artworkFilter.maxWidthCm != null)}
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
                className={filterToggleClass(Boolean(artworkFilter.jointEffortOnly))}
                style={filterToggleStyle(Boolean(artworkFilter.jointEffortOnly))}
              >
                Joint effort
              </button>

              {hasActiveArtworkFilters(artworkFilter) && (
                <button
                  type="button"
                  data-testid="clear-artworks-filters"
                  onClick={() => onArtworkFilterChange(buildClearArtworksFilterPatch())}
                  className={clearFilterBtnClass}
                >
                  Clear
                </button>
              )}
            </>
          );
        } else if (viewMode === 'events') {
          filterControls = (
            <>
              <FilterSelect
                ariaLabel="Filter events by kind"
                value={eventFilter.kind ?? ''}
                active={Boolean(eventFilter.kind)}
                onChange={(e) =>
                  onEventFilterChange({ kind: (e.target.value || null) as EventKind | null })
                }
                disabled={!summary}
              >
                <option value="">All Kinds</option>
                <option value="gallery">Gallery</option>
                <option value="museum">Museum</option>
                <option value="fair">Fair</option>
                <option value="biennial">Biennial</option>
                <option value="auction">Auction</option>
                <option value="other">Other</option>
              </FilterSelect>

              <FilterSelect
                ariaLabel="Filter events by year"
                value={eventFilter.year ?? ''}
                active={Boolean(eventFilter.year)}
                onChange={(e) => onEventFilterChange({ year: e.target.value || null })}
                disabled={!summary}
                className="tabular-nums"
              >
                <option value="">All Years</option>
                {summary?.years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </FilterSelect>

              <FilterSelect
                ariaLabel="Filter events by composition"
                value={eventFilter.composition ?? ''}
                active={Boolean(eventFilter.composition)}
                onChange={(e) =>
                  onEventFilterChange({
                    composition: (e.target.value || null) as EventComposition | null,
                  })
                }
                disabled={!summary}
              >
                <option value="">All Compositions</option>
                <option value="solo">Solo</option>
                <option value="duo">Duo</option>
                <option value="group">Group</option>
              </FilterSelect>

              <FilterSelect
                ariaLabel="Filter events by venue"
                value={eventFilter.venue ?? ''}
                active={Boolean(eventFilter.venue)}
                onChange={(e) => onEventFilterChange({ venue: e.target.value || null })}
                disabled={!summary || (summary.venues?.length ?? 0) === 0}
                className="max-w-[140px]"
              >
                <option value="">All Venues</option>
                {(summary?.venues ?? []).map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </FilterSelect>

              <FilterSelect
                ariaLabel="Filter events by city"
                value={eventFilter.city ?? ''}
                active={Boolean(eventFilter.city)}
                onChange={(e) => onEventFilterChange({ city: e.target.value || null })}
                disabled={!summary || (summary.cities?.length ?? 0) === 0}
                className="max-w-[120px]"
              >
                <option value="">All Cities</option>
                {(summary?.cities ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </FilterSelect>

              <FilterSelect
                ariaLabel="Filter events by country"
                value={eventFilter.country ?? ''}
                active={Boolean(eventFilter.country)}
                onChange={(e) => onEventFilterChange({ country: e.target.value || null })}
                disabled={!summary || (summary.countries?.length ?? 0) === 0}
                className="max-w-[120px]"
              >
                <option value="">All Countries</option>
                {(summary?.countries ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </FilterSelect>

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
                  className={clearFilterBtnClass}
                >
                  Clear
                </button>
              )}
            </>
          );
        } else if (viewMode === 'venues' && onVenueFilterChange) {
          filterControls = (
            <>
              <FilterSelect
                ariaLabel="Filter venues by city"
                value={venueFilter.city ?? ''}
                active={Boolean(venueFilter.city)}
                onChange={(e) => onVenueFilterChange({ city: e.target.value || null })}
                disabled={!summary || (summary.cities?.length ?? 0) === 0}
                className="max-w-[150px]"
              >
                <option value="">All Cities</option>
                {(summary?.cities ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </FilterSelect>

              <FilterSelect
                ariaLabel="Filter venues by country"
                value={venueFilter.country ?? ''}
                active={Boolean(venueFilter.country)}
                onChange={(e) => onVenueFilterChange({ country: e.target.value || null })}
                disabled={!summary || (summary.countries?.length ?? 0) === 0}
                className="max-w-[150px]"
              >
                <option value="">All Countries</option>
                {(summary?.countries ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </FilterSelect>

              {(venueFilter.city || venueFilter.country) && (
                <button
                  type="button"
                  data-testid="clear-venues-filters"
                  onClick={() => onVenueFilterChange({ city: null, country: null })}
                  className={clearFilterBtnClass}
                >
                  Clear
                </button>
              )}
            </>
          );
        } else if (viewMode === 'people' && onPersonFilterChange) {
          filterControls = (
            <>
              <FilterSelect
                ariaLabel="Filter people by role"
                value={personFilter.role ?? ''}
                active={Boolean(personFilter.role)}
                onChange={(e) =>
                  onPersonFilterChange({ role: (e.target.value || null) as PersonRole | null })
                }
                disabled={!summary}
              >
                <option value="">All Roles</option>
                <option value="artist">Artists</option>
                <option value="curator">Curators</option>
                <option value="text_author">Text Authors</option>
              </FilterSelect>
              {personFilter.role && (
                <button
                  type="button"
                  data-testid="clear-people-filters"
                  onClick={() => onPersonFilterChange({ role: null })}
                  className={clearFilterBtnClass}
                >
                  Clear
                </button>
              )}
            </>
          );
        } else if (viewMode === 'other_files') {
          filterControls = (
            <button
              type="button"
              aria-pressed={cloudOnly}
              onClick={onToggleCloudOnly}
              disabled={!summary}
              className={filterToggleClass(cloudOnly)}
              style={filterToggleStyle(cloudOnly)}
            >
              {ONLY_IN_DRIVE_LABEL}
            </button>
          );
        }

        return (
          <div
            data-testid="browse-filter-bar"
            className="teka-browse-filter-bar"
            style={{
              backgroundColor: 'var(--surface-panel)',
            }}
          >
            <div data-testid="browse-search-field" className="teka-browse-search">
              <input
                ref={searchInputRef}
                data-testid="topbar-search-input"
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                onBlur={() => onSearchBlur?.()}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                title={`${searchPlaceholder} (Ctrl+K)`}
                className={`w-full h-7 pl-0.5 pr-6 text-[13px] border-0 border-b rounded-none bg-transparent text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors hover:bg-[var(--state-hover)] focus:bg-transparent focus:border-b-[var(--text-primary)] focus:shadow-[0_1px_0_var(--text-primary)] ${
                  search
                    ? 'border-b-[var(--text-primary)] shadow-[0_1px_0_var(--text-primary)]'
                    : 'border-b-[var(--border-strong)]'
                }`}
              />
              {search && (
                <button
                  type="button"
                  data-testid="topbar-search-clear"
                  onClick={() => (onClearSearch ? onClearSearch() : onSearchChange(''))}
                  aria-label="Clear search"
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 text-[12px] leading-none px-1 py-0.5 border-0 rounded-[4px] bg-transparent text-[var(--text-secondary)] cursor-pointer hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)]"
                >
                  ×
                </button>
              )}
            </div>

            {filterControls && (
              <div data-testid="browse-filter-controls" className="teka-browse-filters">
                {filterControls}
              </div>
            )}
          </div>
        );
      })()}
    </header>
  );
};
