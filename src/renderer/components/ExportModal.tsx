import React, { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_CSV_FILENAME,
  DEFAULT_SHARE_ZIP_FILENAME,
  exportTypeKeyForPack,
  resolveExportDestination,
} from '../../shared/export-destination';
import type { ExportPackDefinition, ExportPackPreview } from '../../shared/types';

interface ExportModalProps {
  activeVaultRoot: string;
  selectedShotKeys: string[];
  visibleShotKeys: string[];
  totalArchiveCount: number;
  onClose: () => void;
}

function formatPackLabelName(slug: string, format: 'folder' | 'zip'): string {
  const base = slug.startsWith('pack-') ? slug : `pack-${slug}`;
  return format === 'zip' ? `${base}.zip` : `${base}/`;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  activeVaultRoot,
  selectedShotKeys,
  visibleShotKeys,
  totalArchiveCount,
  onClose,
}) => {
  const [scope, setScope] = useState<'selected' | 'view' | 'all'>(
    selectedShotKeys.length > 0 ? 'selected' : 'view',
  );
  const [includeTexts, setIncludeTexts] = useState(true);
  const [packs, setPacks] = useState<ExportPackDefinition[]>([]);
  const [packPreviews, setPackPreviews] = useState<Record<string, ExportPackPreview>>({});
  const [rememberedDirs, setRememberedDirs] = useState<Record<string, string>>({});
  const [runOverrides, setRunOverrides] = useState<Record<string, string>>({});
  const [rememberOverride, setRememberOverride] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const targetKeys = useMemo(
    () =>
      scope === 'selected' && selectedShotKeys.length > 0
        ? selectedShotKeys
        : scope === 'view'
          ? visibleShotKeys
          : null,
    [scope, selectedShotKeys, visibleShotKeys],
  );

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    void window.teka.getAppSettings().then((settings) => {
      if (active) setPacks(settings.exportPacks ?? []);
    });
    if (typeof window.teka.getExportDestinations === 'function') {
      void window.teka.getExportDestinations().then((dirs) => {
        if (active) setRememberedDirs(dirs ?? {});
      });
    }
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (typeof window.teka.previewExportPacks !== 'function') return;
    void window.teka
      .previewExportPacks(targetKeys)
      .then((previews) => {
        if (!active) return;
        const map: Record<string, ExportPackPreview> = {};
        for (const p of previews) {
          map[p.slug] = p;
        }
        setPackPreviews(map);
      })
      .catch(() => {
        if (active) setPackPreviews({});
      });
    return () => {
      active = false;
    };
  }, [targetKeys]);

  const resolveForKey = (
    exportKey: string,
    kind: 'folder' | 'file',
    defaultFileName?: string,
  ): string =>
    resolveExportDestination({
      activeVaultRoot,
      kind,
      defaultFileName,
      rememberedDir: rememberedDirs[exportKey] ?? null,
      overridePath: runOverrides[exportKey] ?? null,
    });

  const handleChooseOverride = async (
    exportKey: string,
    pickerMode: 'csv' | 'zip' | 'folder',
    currentPath: string,
  ) => {
    const picked = await window.teka.pickExportDestination(pickerMode, currentPath);
    if (!picked) return;
    setRunOverrides((prev) => ({ ...prev, [exportKey]: picked }));
  };

  const clearRunOverride = (exportKey: string) => {
    setRunOverrides((prev) => {
      if (!(exportKey in prev)) return prev;
      const next = { ...prev };
      delete next[exportKey];
      return next;
    });
    setRememberOverride((prev) => {
      if (!(exportKey in prev)) return prev;
      const next = { ...prev };
      delete next[exportKey];
      return next;
    });
  };

  const refreshRememberedDirs = async () => {
    if (typeof window.teka.getExportDestinations === 'function') {
      setRememberedDirs(await window.teka.getExportDestinations());
    }
  };

  const handleExport = async (mode: 'csv' | 'folder' | 'zip') => {
    const exportKey = mode === 'csv' ? 'csv' : mode === 'folder' ? 'share_folder' : 'share_zip';
    const dest = resolveForKey(
      exportKey,
      mode === 'folder' ? 'folder' : 'file',
      mode === 'csv'
        ? DEFAULT_CSV_FILENAME
        : mode === 'zip'
          ? DEFAULT_SHARE_ZIP_FILENAME
          : undefined,
    );
    const shouldRemember = Boolean(rememberOverride[exportKey]);

    setBusy(true);
    setStatus(null);
    try {
      if (mode === 'csv') {
        const res = await window.teka.exportCsv(targetKeys, dest, shouldRemember);
        setStatus(`Exported ${res.rowCount} rows to ${res.outputPath}`);
      } else if (mode === 'folder') {
        const res = await window.teka.exportShareFolder(
          targetKeys,
          dest,
          includeTexts,
          shouldRemember,
        );
        setStatus(`Copied ${res.filesCopied} files to ${res.outputDir}`);
      } else {
        const res = await window.teka.exportShareZip(
          targetKeys,
          dest,
          includeTexts,
          shouldRemember,
        );
        setStatus(`Created ZIP archive (${res.filesAdded} files) at ${res.outputPath}`);
      }
      clearRunOverride(exportKey);
      if (shouldRemember) {
        await refreshRememberedDirs();
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRunPack = async (pack: ExportPackDefinition) => {
    const exportKey = exportTypeKeyForPack(pack.slug);
    const defaultName =
      pack.format === 'zip' ? formatPackLabelName(pack.slug, 'zip') : undefined;
    const dest = resolveForKey(
      exportKey,
      pack.format === 'zip' ? 'file' : 'folder',
      defaultName,
    );
    const shouldRemember = Boolean(rememberOverride[exportKey]);

    setBusy(true);
    setStatus(null);
    try {
      const res = await window.teka.exportPack(pack.slug, targetKeys, dest, shouldRemember);
      setStatus(
        `Exported ${pack.label} (${res.captionsRowCount} artworks, ${res.filesWritten} files incl. captions.csv) to ${res.outputPath}`,
      );
      clearRunOverride(exportKey);
      if (shouldRemember) {
        await refreshRememberedDirs();
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Pack export failed');
    } finally {
      setBusy(false);
    }
  };

  const renderDestinationRow = (
    exportKey: string,
    pickerMode: 'csv' | 'zip' | 'folder',
    resolvedPath: string,
  ) => {
    const isOverridden = Boolean(runOverrides[exportKey]);
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            readOnly
            value={resolvedPath}
            title={resolvedPath}
            aria-label={`Export destination for ${exportKey}`}
            data-testid={`export-dest-${exportKey}`}
            className="flex-1 min-w-0 h-7 px-2 text-[11px] font-mono border outline-none truncate"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          />
          <button
            type="button"
            disabled={busy}
            data-testid={`export-choose-${exportKey}`}
            onClick={() => void handleChooseOverride(exportKey, pickerMode, resolvedPath)}
            className="h-7 px-2.5 text-[11px] border cursor-pointer shrink-0 disabled:opacity-40"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          >
            Choose…
          </button>
        </div>
        {isOverridden && (
          <div className="flex items-center justify-between gap-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(rememberOverride[exportKey])}
                onChange={(e) =>
                  setRememberOverride((prev) => ({ ...prev, [exportKey]: e.target.checked }))
                }
              />
              <span>Remember this folder for future runs</span>
            </label>
            <button
              type="button"
              onClick={() => clearRunOverride(exportKey)}
              className="underline cursor-pointer bg-transparent border-0 p-0 text-[10px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              Reset
            </button>
          </div>
        )}
      </div>
    );
  };

  const csvDest = resolveForKey('csv', 'file', DEFAULT_CSV_FILENAME);
  const shareFolderDest = resolveForKey('share_folder', 'folder');
  const shareZipDest = resolveForKey('share_zip', 'file', DEFAULT_SHARE_ZIP_FILENAME);

  const scopeCount =
    scope === 'selected' && selectedShotKeys.length > 0
      ? selectedShotKeys.length
      : scope === 'view'
        ? visibleShotKeys.length
        : totalArchiveCount;

  const scopeLabel =
    scope === 'selected' && selectedShotKeys.length > 0
      ? 'Current selection'
      : scope === 'view'
        ? 'Current view / filter'
        : 'Entire vault';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="On-Demand Export"
      data-testid="export-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[86vh] overflow-y-auto border p-6 flex flex-col gap-5"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-strong)',
        }}
      >
        <div className="flex items-baseline justify-between">
          <div>
            <h2 className="font-editorial text-[22px] font-normal m-0">On-Demand Export</h2>
            <div className="text-[11px] tabular-nums mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {scopeLabel} · {scopeCount} {scopeCount === 1 ? 'stack' : 'stacks'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-2.5 text-[12px] border cursor-pointer"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
          >
            Close
          </button>
        </div>

        <p className="text-[12px] m-0" style={{ color: 'var(--text-secondary)' }}>
          Destinations default to the vault&apos;s <span className="font-mono">_exports</span>{' '}
          folder (or the last remembered folder). Click <strong>Choose…</strong> to override for
          this run only. Exports never write inside artwork folders.
        </p>

        {/* Scope Selector */}
        <div className="flex flex-col gap-2 text-[12px]">
          <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
            Scope
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              checked={scope === 'view'}
              onChange={() => setScope('view')}
            />
            <span className="tabular-nums">Current view / filter ({visibleShotKeys.length})</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              disabled={selectedShotKeys.length === 0}
              checked={scope === 'selected'}
              onChange={() => setScope('selected')}
            />
            <span className="tabular-nums">
              Current selection ({selectedShotKeys.length})
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              checked={scope === 'all'}
              onChange={() => setScope('all')}
            />
            <span className="tabular-nums">Entire vault ({totalArchiveCount})</span>
          </label>
        </div>

        <label className="flex items-center gap-2 text-[12px] cursor-pointer">
          <input
            type="checkbox"
            checked={includeTexts}
            onChange={(e) => setIncludeTexts(e.target.checked)}
          />
          <span>Include accompanying event texts in Share Pack</span>
        </label>

        {/* Saved Destination Packs */}
        <section
          data-testid="export-packs-section"
          className="border-t pt-4 flex flex-col gap-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between">
            <span
              className="text-[10px] uppercase tracking-[0.08em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Saved Destination Packs
            </span>
            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              JPEGs + captions.csv (manage in Settings)
            </span>
          </div>

          {packs.length === 0 ? (
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              No saved packs configured.
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {packs.map((pack) => {
                const preview = packPreviews[pack.slug];
                const matchCount = preview?.matchedStacks ?? 0;
                const jpegCount = preview?.jpegFiles ?? 0;
                const outLabel = formatPackLabelName(pack.slug, pack.format);
                const exportKey = exportTypeKeyForPack(pack.slug);
                const resolvedPath = resolveForKey(
                  exportKey,
                  pack.format === 'zip' ? 'file' : 'folder',
                  pack.format === 'zip' ? outLabel : undefined,
                );
                return (
                  <div
                    key={pack.slug}
                    className="p-2.5 border flex flex-col gap-2"
                    style={{
                      backgroundColor: 'var(--surface-app)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex flex-col gap-0.5">
                        <div className="text-[12px] font-medium flex items-center gap-2">
                          <span className="truncate">{pack.label}</span>
                          <span
                            className="text-[10px] font-mono"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {outLabel}
                          </span>
                        </div>
                        <div
                          className="text-[11px] tabular-nums"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {matchCount} {matchCount === 1 ? 'item' : 'items'} ({jpegCount}{' '}
                          {jpegCount === 1 ? 'JPEG' : 'JPEGs'}
                          {pack.includeTexts && (preview?.textFiles ?? 0) > 0
                            ? `, ${preview.textFiles} ${preview.textFiles === 1 ? 'text' : 'texts'}`
                            : ''}
                          ) · {pack.destinations.join(', ') || 'no destinations'}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy || matchCount === 0}
                        onClick={() => void handleRunPack(pack)}
                        className="h-8 px-3 text-[12px] font-medium border cursor-pointer shrink-0 disabled:opacity-40"
                        style={{
                          backgroundColor: 'var(--accent-bg)',
                          color: 'var(--accent-fg)',
                          borderColor: 'var(--accent-bg)',
                        }}
                      >
                        Run Pack
                      </button>
                    </div>
                    {renderDestinationRow(exportKey, pack.format, resolvedPath)}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* General Exports */}
        <section
          className="border-t pt-4 flex flex-col gap-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <span
            className="text-[10px] uppercase tracking-[0.08em]"
            style={{ color: 'var(--text-muted)' }}
          >
            On-Demand Exports
          </span>

          {/* CSV Export */}
          <div
            className="p-2.5 border flex flex-col gap-2"
            style={{ backgroundColor: 'var(--surface-app)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium">
                CSV Spreadsheet (numeric cm columns)
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExport('csv')}
                className="h-8 px-3 text-[12px] font-medium border cursor-pointer shrink-0 disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  color: 'var(--accent-fg)',
                  borderColor: 'var(--accent-bg)',
                }}
              >
                Export CSV
              </button>
            </div>
            {renderDestinationRow('csv', 'csv', csvDest)}
          </div>

          {/* Share Pack Folder */}
          <div
            className="p-2.5 border flex flex-col gap-2"
            style={{ backgroundColor: 'var(--surface-app)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium">Share Pack (Folder of JPEGs)</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExport('folder')}
                className="h-8 px-3 text-[12px] border cursor-pointer shrink-0 disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              >
                Export Folder
              </button>
            </div>
            {renderDestinationRow('share_folder', 'folder', shareFolderDest)}
          </div>

          {/* Share Pack ZIP */}
          <div
            className="p-2.5 border flex flex-col gap-2"
            style={{ backgroundColor: 'var(--surface-app)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium">Share Pack (ZIP Archive)</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExport('zip')}
                className="h-8 px-3 text-[12px] border cursor-pointer shrink-0 disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              >
                Export ZIP
              </button>
            </div>
            {renderDestinationRow('share_zip', 'zip', shareZipDest)}
          </div>
        </section>

        {status && (
          <div
            data-testid="export-status"
            className="border p-3 text-[11px] break-all"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--surface-app)',
              color: 'var(--text-primary)',
            }}
          >
            {status}
          </div>
        )}
      </div>
    </div>
  );
};
