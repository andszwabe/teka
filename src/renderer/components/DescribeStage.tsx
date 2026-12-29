import React, { useEffect, useMemo, useState } from 'react';
import { formatAssetRoleLabel } from '../../shared/asset-roles';
import { stackNeedsMetadata } from '../../shared/ingest-draft';
import { formatStackComposition } from '../../shared/media-format';
import { ONLY_IN_DRIVE_LABEL } from '../../shared/plain-words';
import { DEFAULT_REQUIRED_FIELDS } from '../../shared/required-fields';
import type {
  ArchiveSummary,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  ImageStack,
} from '../../shared/types';
import { DetailsPanel } from './DetailsPanel';
import { EmptyState } from './EmptyState';

interface DescribeStageProps {
  summary: ArchiveSummary | null;
  stacks: ImageStack[];
  selectedShotKeys: string[];
  onSelectShotKey: (shotKey: string) => void;
  allArtworks: ArtworkSummary[];
  requiredFields?: readonly string[];
  /** D-143: the vault's second language; the Details panel hides the extra title when absent. */
  secondLanguage?: string | null;
  hasActiveBrowseFilters: boolean;
  onClearBrowseFilters: () => void;
  onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
  onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
  onRescan: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onRevealFolder: (folderPathNfc: string) => void;
  onOpenArchive: () => void;
}

export const DescribeStage: React.FC<DescribeStageProps> = ({
  summary,
  stacks,
  selectedShotKeys,
  onSelectShotKey,
  allArtworks,
  requiredFields = DEFAULT_REQUIRED_FIELDS,
  secondLanguage,
  hasActiveBrowseFilters,
  onClearBrowseFilters,
  onSaveStackMetadata,
  onBatchSaveMetadata,
  onRescan,
  onRefresh,
  onRevealFolder,
  onOpenArchive,
}) => {
  const [needsMetadataOnly, setNeedsMetadataOnly] = useState(false);

  const needsMetadataCount = useMemo(
    () => stacks.filter((s) => stackNeedsMetadata(s, requiredFields)).length,
    [stacks, requiredFields],
  );

  const visibleStacks = useMemo(
    () =>
      needsMetadataOnly ? stacks.filter((s) => stackNeedsMetadata(s, requiredFields)) : stacks,
    [stacks, needsMetadataOnly, requiredFields],
  );

  const activeStack = useMemo(() => {
    if (visibleStacks.length === 0) return null;
    const matched = visibleStacks.find((s) => selectedShotKeys.includes(s.shotKey));
    return matched ?? visibleStacks[0];
  }, [visibleStacks, selectedShotKeys]);

  const activeIdx = activeStack
    ? visibleStacks.findIndex((s) => s.shotKey === activeStack.shotKey)
    : -1;

  // Keyboard navigation in Describe works list: ↑/↓ or J/K
  useEffect(() => {
    if (visibleStacks.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const keyLower = e.key.toLowerCase();
      if (e.key === 'ArrowDown' || keyLower === 'j') {
        e.preventDefault();
        const nextIdx = Math.min(visibleStacks.length - 1, Math.max(0, activeIdx) + 1);
        const next = visibleStacks[nextIdx];
        if (next) onSelectShotKey(next.shotKey);
      } else if (e.key === 'ArrowUp' || keyLower === 'k') {
        e.preventDefault();
        const prevIdx = Math.max(0, (activeIdx >= 0 ? activeIdx : 0) - 1);
        const prev = visibleStacks[prevIdx];
        if (prev) onSelectShotKey(prev.shotKey);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visibleStacks, activeIdx, onSelectShotKey]);

  if (!summary) {
    return (
      <div
        data-testid="describe-stage"
        className="flex-1 flex min-h-0 min-w-0"
        style={{ backgroundColor: 'var(--surface-app)' }}
      >
        <EmptyState onOpenArchive={onOpenArchive} />
      </div>
    );
  }

  const preview = activeStack?.previewFile ?? null;
  const isCloudPlaceholder = Boolean(preview?.isDataless);
  const previewUrl =
    preview && !isCloudPlaceholder
      ? `thumb://asset/${encodeURIComponent(preview.fileId)}?size=loupe`
      : null;
  const compositionLabel = activeStack ? formatStackComposition(activeStack.files) : null;

  return (
    <div
      data-testid="describe-stage"
      className="flex-1 flex min-h-0 min-w-0 overflow-hidden"
      style={{ backgroundColor: 'var(--surface-panel)' }}
    >
      {/* Left: Works List */}
      <aside
        data-testid="describe-works-list"
        className="w-72 shrink-0 border-r flex flex-col min-h-0"
        style={{
          backgroundColor: 'var(--surface-app)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div
          className="px-3 py-2.5 border-b flex flex-col gap-2 shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[10px] uppercase tracking-[0.08em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Shots ({visibleStacks.length})
            </span>
            <button
              type="button"
              data-testid="describe-needs-metadata-chip"
              aria-pressed={needsMetadataOnly}
              onClick={() => setNeedsMetadataOnly((v) => !v)}
              className="h-6 px-2 text-[11px] border cursor-pointer tabular-nums"
              style={{
                backgroundColor: needsMetadataOnly ? 'var(--accent-bg)' : 'var(--surface-panel)',
                color: needsMetadataOnly ? 'var(--accent-fg)' : 'var(--text-secondary)',
                borderColor: needsMetadataOnly ? 'var(--accent-bg)' : 'var(--border-hairline)',
              }}
            >
              Details missing ({needsMetadataCount})
            </button>
          </div>

          {hasActiveBrowseFilters && (
            <div
              className="flex items-center justify-between gap-2 text-[11px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>Filtered from Browse</span>
              <button
                type="button"
                onClick={onClearBrowseFilters}
                className="underline cursor-pointer bg-transparent border-0 p-0 text-[11px]"
                style={{ color: 'var(--text-secondary)' }}
              >
                Clear
              </button>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
          {visibleStacks.length === 0 ? (
            <div className="p-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
              {needsMetadataOnly
                ? 'All artworks in this selection already have titles and dimensions.'
                : 'No shots match the current Browse filters.'}
            </div>
          ) : (
            visibleStacks.map((stack) => {
              const selected = activeStack?.shotKey === stack.shotKey;
              const needsMeta = stackNeedsMetadata(stack, requiredFields);
              const thumbFile = stack.previewFile;
              const thumbUrl =
                thumbFile && !thumbFile.isDataless
                  ? `thumb://asset/${encodeURIComponent(thumbFile.fileId)}?size=grid`
                  : null;
              const firstWork = stack.metadata?.artworks[0];
              const subline =
                [stack.year, firstWork?.dimensionsRaw ?? stack.parsed.dimensionsRaw]
                  .filter(Boolean)
                  .join(' · ') || stack.baseName;

              return (
                <button
                  key={stack.shotKey}
                  type="button"
                  data-testid="describe-work-row"
                  aria-selected={selected}
                  onClick={() => onSelectShotKey(stack.shotKey)}
                  className="w-full p-2.5 text-left flex items-start gap-2.5 border-b cursor-pointer outline-none"
                  style={{
                    backgroundColor: selected ? 'var(--surface-panel)' : 'transparent',
                    borderColor: 'var(--border-hairline)',
                    boxShadow: selected ? 'inset 2px 0 0 var(--text-primary)' : 'none',
                  }}
                >
                  <div
                    className="w-11 h-11 shrink-0 border flex items-center justify-center overflow-hidden"
                    style={{
                      backgroundColor: 'var(--surface-image)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={stack.displayTitle}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <span className="text-[9px]" style={{ color: 'var(--text-muted)' }}>
                        {thumbFile?.isDataless
                          ? 'Drive'
                          : stack.files[0]?.extension.replace(/^\./, '').toUpperCase() || 'FILE'}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                    <div className="text-[12px] font-medium truncate">{stack.displayTitle}</div>
                    <div
                      className="text-[11px] truncate tabular-nums"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {subline}
                    </div>
                    {needsMeta && (
                      <span
                        className="self-start text-[9px] uppercase tracking-[0.06em] px-1 py-0 border mt-0.5"
                        style={{
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        Details missing
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Centre: Preview */}
      <main
        data-testid="describe-preview-pane"
        className="flex-1 min-w-0 flex flex-col p-5 gap-3 overflow-hidden"
        style={{ backgroundColor: 'var(--surface-panel)' }}
      >
        {activeStack ? (
          <>
            <div
              className="flex-1 min-h-0 border flex items-center justify-center overflow-hidden"
              style={{
                backgroundColor: 'var(--surface-image)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              {isCloudPlaceholder ? (
                <div className="flex flex-col items-center gap-2" style={{ color: 'var(--text-muted)' }}>
                  <span className="text-[12px] uppercase tracking-[0.06em]">{ONLY_IN_DRIVE_LABEL}</span>
                  <span className="text-[11px]">
                    To see it here, make it available offline in Google Drive.
                  </span>
                </div>
              ) : previewUrl ? (
                <img
                  src={previewUrl}
                  alt={activeStack.displayTitle}
                  className="max-w-full max-h-full object-contain"
                />
              ) : (
                <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  {activeStack.assetRole === 'accompanying_text'
                    ? formatAssetRoleLabel(activeStack.assetRole, 'long')
                    : activeStack.baseName}
                </span>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2 className="font-editorial text-[20px] font-normal m-0 truncate">
                  {activeStack.displayTitle}
                </h2>
                <div
                  className="text-[11px] truncate tabular-nums"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {activeStack.baseName}
                  {activeStack.relativeFolderNfc ? ` · ${activeStack.relativeFolderNfc}` : ''}
                </div>
              </div>

              {compositionLabel && (
                <span
                  data-testid="describe-stack-composition"
                  className="px-2 py-0.5 border text-[11px] tabular-nums shrink-0"
                  style={{
                    backgroundColor: 'var(--surface-app)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {compositionLabel}
                </span>
              )}
            </div>
          </>
        ) : (
          <div
            className="flex-1 flex items-center justify-center text-[13px]"
            style={{ color: 'var(--text-muted)' }}
          >
            Select a shot to see and edit its details.
          </div>
        )}
      </main>

      {/* Right: Shared Dual-Layer Metadata Inspector */}
      <DetailsPanel
        testId="describe-inspector"
        summary={summary}
        selectedStacks={activeStack ? [activeStack] : []}
        allArtworks={allArtworks}
        requiredFields={requiredFields}
        secondLanguage={secondLanguage}
        onSaveStackMetadata={onSaveStackMetadata}
        onBatchSaveMetadata={onBatchSaveMetadata}
        onRescan={onRescan}
        onRefresh={onRefresh}
        onRevealFolder={onRevealFolder}
      />
    </div>
  );
};
