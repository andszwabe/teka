import { useEffect, useRef, useState, type DragEvent } from 'react';
import { isImportRefusal, type ImportProbeSummary } from '../../../shared/import-session';
import type { TaskProgress } from '../../../shared/progress';
import { ProgressBar } from '../ProgressBar';
import { formatCountsLine, formatOutliersLine } from './wizard-rules';

export interface StepSourceProps {
  initialPath?: string | null;
  initialKind?: 'folder' | 'zip' | null;
  initialProbe?: ImportProbeSummary | null;
  onNext: (payload: {
    sourcePath: string;
    kind: 'folder' | 'zip';
    probe: ImportProbeSummary;
  }) => void;
  /** Absent when going back is no longer safe; carries the chosen source so it is not lost. */
  onBack?: (draft: {
    sourcePath: string;
    kind: 'folder' | 'zip' | null;
    probe: ImportProbeSummary | null;
  }) => void;
  busy: boolean;
  error: string | null;
  /** Opens the refused path as a vault; supplied by the app so Browse state follows the new vault. */
  onOpenVault?: (vaultPath: string) => Promise<void> | void;
}

const inputClass =
  'w-full h-8 px-2.5 text-[12px] border outline-none bg-[var(--surface-app)] border-[var(--border-hairline)] text-[var(--text-primary)]';

function formatProbeProgress(progress: TaskProgress | null): TaskProgress {
  if (!progress) {
    return { task: 'probe', done: 0, total: 0, label: 'Looking through the photos…' };
  }
  const baseLabel = progress.label?.trim() || 'Looking through the photos…';
  if (progress.total > 0) {
    const countText = `${progress.done} of ${progress.total}`;
    const label = baseLabel.includes(countText) ? baseLabel : `${baseLabel} (${countText})`;
    return { ...progress, label };
  }
  return { ...progress, label: baseLabel };
}

/** Screen 3 (spec §3.4): folder picker, `.zip` picker, drop zone, and collapsed paste-path input. */
export function StepSource({
  initialPath,
  initialKind,
  initialProbe,
  onNext,
  onBack,
  busy,
  error,
  onOpenVault,
}: StepSourceProps) {
  const [path, setPath] = useState(initialPath ?? '');
  const [kind, setKind] = useState<'folder' | 'zip' | null>(initialKind ?? null);
  const [probe, setProbe] = useState<ImportProbeSummary | null>(initialProbe ?? null);
  const [showPaste, setShowPaste] = useState(false);
  const [loading, setLoading] = useState(false);
  const [probeProgress, setProbeProgress] = useState<TaskProgress | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [vaultRefusal, setVaultRefusal] = useState<{
    message: string;
    vaultPath: string | null;
  } | null>(null);
  const [openingVault, setOpeningVault] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const autoReadRef = useRef(false);
  const probeSeqRef = useRef(0);
  const dragDepthRef = useRef(0);

  const readSource = async (candidate: string): Promise<void> => {
    const trimmed = candidate.trim();
    if (!trimmed) {
      setLocalError('Choose a folder or a ZIP file first.');
      return;
    }
    const seq = ++probeSeqRef.current;
    setLoading(true);
    setProbeProgress({ task: 'probe', done: 0, total: 0, label: 'Looking through the photos…' });
    setLocalError(null);
    setVaultRefusal(null);
    try {
      const reply = await window.teka.probeImportSource(trimmed, {
        onProgress: (next) => {
          if (seq !== probeSeqRef.current) return;
          setProbeProgress(next);
        },
      });
      if (seq !== probeSeqRef.current) return;
      if (isImportRefusal(reply)) {
        setProbe(null);
        setKind(null);
        if (reply.code === 'source_is_vault') {
          // A zipped vault has no folder to open until it is extracted; a folder does.
          const fallbackPath = trimmed.toLowerCase().endsWith('.zip') ? null : trimmed;
          setVaultRefusal({
            message: reply.message,
            vaultPath: reply.vaultPath ?? fallbackPath,
          });
        } else {
          setLocalError(reply.message);
        }
        return;
      }
      setPath(trimmed);
      setKind(reply.data.kind);
      setProbe(reply.data);
    } catch (err) {
      if (seq !== probeSeqRef.current) return;
      setProbe(null);
      setKind(null);
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === probeSeqRef.current) {
        setLoading(false);
        setProbeProgress(null);
      }
    }
  };

  useEffect(() => {
    if (autoReadRef.current || probe || !initialPath) return;
    autoReadRef.current = true;
    void readSource(initialPath);
  }, [initialPath, probe]);

  const pickSource = async (picker: () => Promise<string | null>): Promise<void> => {
    try {
      const picked = await picker();
      if (picked) await readSource(picked);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    }
  };

  const openVaultInstead = async (): Promise<void> => {
    const vaultPath = vaultRefusal?.vaultPath;
    if (!vaultPath) return;
    setOpeningVault(true);
    setLocalError(null);
    try {
      if (onOpenVault) {
        await onOpenVault(vaultPath);
      } else {
        await window.teka.addVault({ path: vaultPath, replaceExisting: false });
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningVault(false);
    }
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragActive(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (busy || loading) return;

    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) {
      setLocalError(
        'Drop a folder of photos or a ZIP file here, or use Choose folder… / Choose .zip…',
      );
      return;
    }
    if (files.length > 1) {
      setLocalError('Drop one folder or one ZIP file at a time.');
      return;
    }

    const droppedPath =
      typeof window.teka?.getPathForFile === 'function' ? window.teka.getPathForFile(files[0]) : '';
    if (!droppedPath.trim()) {
      setLocalError(
        'Could not read the dropped path from this drag event. Use Choose folder… or Choose .zip… instead.',
      );
      return;
    }

    void readSource(droppedPath);
  };

  const message = vaultRefusal ? null : (localError ?? error);

  return (
    <div
      data-testid="import-source-dropzone"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="flex flex-col gap-5 max-w-2xl p-2 rounded-[6px] transition-colors"
      style={{
        backgroundColor: dragActive ? 'var(--state-hover)' : 'transparent',
      }}
    >
      <div>
        <div
          className="text-[10px] uppercase tracking-[0.08em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Files
        </div>
        <h3 className="font-editorial text-[22px] font-normal m-0 mt-1">Open the source folder</h3>
        <p className="text-[12px] m-0 mt-1.5" style={{ color: 'var(--text-secondary)' }}>
          Open the folder that you got from the photographer. The images can be in subfolders — TEKA
          will find all images in all folders inside the folder you pick here.
        </p>
        <p className="text-[12px] m-0 mt-1.5" style={{ color: 'var(--text-secondary)' }}>
          The source is read once and never modified, moved or deleted.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="import-choose-folder"
          disabled={busy || loading}
          onClick={() => void pickSource(() => window.teka.pickIncomingFolder())}
          className="h-9 px-3 -ml-3 text-[12px] font-medium border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
          style={{
            color: 'var(--text-primary)',
          }}
        >
          Choose folder…
        </button>
        <button
          type="button"
          data-testid="import-choose-zip"
          disabled={busy || loading}
          onClick={() => void pickSource(() => window.teka.pickIncomingZip())}
          className="h-9 px-3 text-[12px] font-medium border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
          style={{
            color: 'var(--text-primary)',
          }}
        >
          Choose .zip…
        </button>
        <button
          type="button"
          data-testid="import-paste-path-toggle"
          onClick={() => setShowPaste((value) => !value)}
          className="px-2 text-[11px] underline underline-offset-4 cursor-pointer bg-transparent border-0"
          style={{ color: 'var(--text-secondary)' }}
        >
          Paste a path…
        </button>
      </div>

      <div
        className="px-3 py-3 border border-dashed rounded-[6px] text-[12px] transition-colors"
        style={{
          borderColor: dragActive ? 'var(--text-primary)' : 'var(--border-strong)',
          backgroundColor: 'transparent',
          color: dragActive ? 'var(--text-primary)' : 'var(--text-muted)',
        }}
      >
        {dragActive ? 'Drop to start…' : 'Drop a folder of photos or a ZIP file here'}
      </div>

      {showPaste && (
        <div className="flex gap-2">
          <input
            data-testid="import-source-path-input"
            value={path}
            onChange={(event) => setPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
                event.preventDefault();
                void readSource(path);
              }
            }}
            placeholder="/path/to/delivery or delivery.zip"
            className={inputClass}
          />
          <button
            type="button"
            data-testid="import-read-source"
            disabled={busy || loading || !path.trim()}
            onClick={() => void readSource(path)}
            className="h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
            style={{
              color: 'var(--text-secondary)',
            }}
          >
            {loading ? 'Reading…' : 'Read'}
          </button>
        </div>
      )}

      {loading && (
        <div data-testid="import-source-reading">
          <ProgressBar progress={formatProbeProgress(probeProgress)} />
        </div>
      )}

      {vaultRefusal && (
        <div
          data-testid="import-source-vault-notice"
          role="status"
          className="flex flex-col gap-2 text-[12px]"
          style={{
            color: 'var(--text-primary)',
          }}
        >
          <div>{vaultRefusal.message}</div>
          {vaultRefusal.vaultPath && (
            <div>
              <button
                type="button"
                data-testid="import-open-vault-instead"
                disabled={busy || loading || openingVault}
                onClick={() => void openVaultInstead()}
                className="h-8 px-3 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
                style={{
                  backgroundColor: 'var(--accent-bg)',
                  color: 'var(--accent-fg)',
                }}
              >
                {openingVault ? 'Opening…' : 'Open this vault instead'}
              </button>
            </div>
          )}
        </div>
      )}

      {message && (
        <div
          data-testid="import-source-error"
          className="text-[12px]"
          style={{
            color: 'var(--alert-error)',
          }}
        >
          {message}
        </div>
      )}

      {probe && (
        <div className="flex flex-col gap-1.5 text-[12px]">
          <div data-testid="import-counts" className="tabular-nums font-medium">
            {formatCountsLine(probe.imageCount, probe.shotCount)}
          </div>
          {probe.rawsFound && (
            <div data-testid="import-raws-line" style={{ color: 'var(--text-secondary)' }}>
              contains camera originals (RAW)
            </div>
          )}
          {probe.outlierNotices.length > 0 && (
            <details>
              <summary
                data-testid="import-outliers"
                className="cursor-pointer select-none"
                style={{ color: 'var(--text-secondary)' }}
              >
                {formatOutliersLine(probe.outlierNotices.length)}
              </summary>
              <ul className="m-0 mt-2 pl-4 flex flex-col gap-1">
                {probe.outlierNotices.map((notice, index) => (
                  <li key={`${notice.fsPath}-${index}`} style={{ color: 'var(--text-muted)' }}>
                    {notice.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
            {path}
          </div>
        </div>
      )}

      <div className={`flex ${onBack ? 'justify-between' : 'justify-end'}`}>
        {onBack && (
          <button
            type="button"
            data-testid="import-back"
            disabled={busy}
            onClick={() => onBack({ sourcePath: path.trim(), kind, probe })}
            className="h-9 px-4 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
            style={{ color: 'var(--text-secondary)' }}
          >
            Back
          </button>
        )}
        <button
          type="button"
          data-testid="import-next"
          disabled={busy || loading || !probe || !kind}
          onClick={() => {
            if (!probe || !kind) return;
            onNext({ sourcePath: path.trim(), kind, probe });
          }}
          className="h-9 px-5 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
          }}
        >
          Next
        </button>
      </div>
    </div>
  );
}
