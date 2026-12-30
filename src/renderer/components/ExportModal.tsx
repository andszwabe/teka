import React, { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_CSV_FILENAME,
  DEFAULT_SHARE_ZIP_FILENAME,
  exportTypeKeyForPack,
  resolveExportDestination,
} from '../../shared/export-destination';
import { countWords } from '../../shared/plain-words';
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
        setStatus(`Spreadsheet with ${countWords([res.rowCount, 'row'])} saved to ${res.outputPath}`);
      } else if (mode === 'folder') {
        const res = await window.teka.exportShareFolder(
          targetKeys,
          dest,
          includeTexts,
          shouldRemember,
        );
        setStatus(`Copied ${countWords([res.filesCopied, 'file'])} to ${res.outputDir}`);
      } else {
        const res = await window.teka.exportShareZip(
          targetKeys,
          dest,
          includeTexts,
          shouldRemember,
        );
        setStatus(`ZIP file with ${countWords([res.filesAdded, 'file'])} saved to ${res.outputPath}`);
      }
      clearRunOverride(exportKey);
      if (shouldRemember) {
        await refreshRememberedDirs();
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'The export did not work. Please try again.');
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
        `Exported “${pack.label}”: ${countWords([res.captionsRowCount, 'artwork'], [res.filesWritten, 'file'])}, saved to ${res.outputPath}`,
      );
      clearRunOverride(exportKey);
      if (shouldRemember) {
        await refreshRememberedDirs();
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'The export did not work. Please try again.');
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
            aria-label="Where the export goes"
            data-testid={`export-dest-${exportKey}`}
            className="flex-1 min-w-0 h-7 px-0 text-[11px] font-mono border-0 bg-transparent outline-none truncate"
            style={{
              color: 'var(--text-secondary)',
            }}
          />
          <button
            type="button"
            disabled={busy}
            data-testid={`export-choose-${exportKey}`}
            onClick={() => void handleChooseOverride(exportKey, pickerMode, resolvedPath)}
            className="h-7 px-2.5 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
            style={{
              color: 'var(--text-secondary)',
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
              <span>Use this folder next time too</span>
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
      ? 'Selected shots'
      : scope === 'view'
        ? 'What you see now'
        : 'Whole vault';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Export"
      data-testid="export-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[86vh] overflow-y-auto border rounded-[8px] shadow-lg p-6 flex flex-col gap-6"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-strong)',
        }}
      >
        <div className="flex items-baseline justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-editorial text-[22px] font-normal m-0">Export</h2>
            <div className="text-[11px] tabular-nums mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {scopeLabel} · {countWords([scopeCount, 'shot'])}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-2.5 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            Close
          </button>
        </div>

        <p className="text-[12px] m-0" style={{ color: 'var(--text-secondary)' }}>
          TEKA puts copies in the <span className="font-mono">_exports</span> folder of your vault,
          or in the folder you asked it to remember. Click <strong>Choose…</strong> for another
          place. Your artwork folders stay as they are.
        </p>

        {/* Scope Selector */}
        <div className="flex flex-col gap-2 text-[12px]">
          <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
            What to export
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              checked={scope === 'view'}
              onChange={() => setScope('view')}
            />
            <span className="tabular-nums">What you see now ({visibleShotKeys.length})</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              disabled={selectedShotKeys.length === 0}
              checked={scope === 'selected'}
              onChange={() => setScope('selected')}
            />
            <span className="tabular-nums">
              Selected shots ({selectedShotKeys.length})
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              checked={scope === 'all'}
              onChange={() => setScope('all')}
            />
            <span className="tabular-nums">Whole vault ({totalArchiveCount})</span>
          </label>
        </div>

        {/* JPEGs: what most people come here for */}
        <section
          data-testid="export-jpegs-section"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] font-medium">Folder of JPEGs</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExport('folder')}
                className="h-8 px-3 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer shrink-0 transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  color: 'var(--accent-fg)',
                }}
              >
                Export folder
              </button>
            </div>
            {renderDestinationRow('share_folder', 'folder', shareFolderDest)}
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] font-medium">The same JPEGs in one ZIP file</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExport('zip')}
                className="h-8 px-3 text-[12px] font-medium border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
                style={{
                  color: 'var(--text-primary)',
                }}
              >
                Export ZIP
              </button>
            </div>
            {renderDestinationRow('share_zip', 'zip', shareZipDest)}
          </div>

          <label className="flex items-center gap-2 text-[12px] cursor-pointer">
            <input
              type="checkbox"
              checked={includeTexts}
              onChange={(e) => setIncludeTexts(e.target.checked)}
            />
            <span>Also export the texts that belong to the events</span>
          </label>
        </section>

        {/* Saved exports */}
        <section
          data-testid="export-packs-section"
          className="flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className="text-[10px] uppercase tracking-[0.08em]"
              style={{ color: 'var(--text-muted)' }}
            >
              Saved exports
            </span>
            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              JPEGs with a list of captions. Change them in Settings → Advanced.
            </span>
          </div>

          {packs.length === 0 ? (
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              No saved exports yet.
            </div>
          ) : (
            <div className="flex flex-col gap-4">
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
                    className="flex flex-col gap-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex flex-col gap-0.5">
                        <div className="text-[12px] font-medium flex items-center gap-2 min-w-0">
                          <span className="truncate">{pack.label}</span>
                          <span
                            className="text-[10px] font-mono shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {outLabel}
                          </span>
                        </div>
                        <div
                          className="text-[11px] tabular-nums"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {countWords([matchCount, 'shot'], [jpegCount, 'JPEG'])}
                          {pack.includeTexts && (preview?.textFiles ?? 0) > 0
                            ? ` · ${countWords([preview.textFiles, 'text'])}`
                            : ''}{' '}
                          · {pack.destinations.length > 0
                            ? `marked for ${pack.destinations.join(', ')}`
                            : 'nothing chosen in Settings yet'}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy || matchCount === 0}
                        onClick={() => void handleRunPack(pack)}
                        className="h-8 px-3 text-[12px] font-medium border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
                        style={{
                          color: 'var(--text-primary)',
                        }}
                      >
                        Export
                      </button>
                    </div>
                    {renderDestinationRow(exportKey, pack.format, resolvedPath)}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Spreadsheet */}
        <section className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-medium">Spreadsheet (CSV), sizes in cm</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExport('csv')}
              className="h-8 px-3 text-[12px] font-medium border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
              style={{
                color: 'var(--text-primary)',
              }}
            >
              Export spreadsheet
            </button>
          </div>
          {renderDestinationRow('csv', 'csv', csvDest)}
        </section>

        {status && (
          <div
            data-testid="export-status"
            className="text-[11px] break-all"
            style={{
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
