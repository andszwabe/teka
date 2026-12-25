import type { ImportCopyProgress, ImportProbeSummary } from '../../../shared/import-session';
import { copyProgressToTask } from '../../../shared/progress';
import { ProgressBar } from '../ProgressBar';
import {
  formatByteSize,
  formatCountsLine,
  formatImportButtonLabel,
  sourceNeverModifiedSentence,
} from './wizard-rules';

export interface StepSummaryProps {
  importName: string;
  sourcePath: string;
  probe: ImportProbeSummary;
  progress: ImportCopyProgress | null;
  copying: boolean;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onConfirm: () => void;
}

/** Screen 5 (spec §3.6): the last screen before anything moves, and the only place it starts. */
export function StepSummary({
  importName,
  sourcePath,
  probe,
  progress,
  copying,
  busy,
  error,
  onBack,
  onConfirm,
}: StepSummaryProps) {
  const counts = formatCountsLine(probe.imageCount, probe.shotCount);

  return (
    <div data-testid="import-summary" className="flex flex-col gap-5 max-w-2xl">
      <div>
        <div
          className="text-[10px] uppercase tracking-[0.08em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Summary
        </div>
        <h3 className="font-editorial text-[22px] font-normal m-0 mt-1">Ready to import</h3>
      </div>

      <dl
        className="m-0 p-4 border grid grid-cols-[140px_1fr] gap-x-4 gap-y-2 text-[12px]"
        style={{ backgroundColor: 'var(--surface-app)', borderColor: 'var(--border-hairline)' }}
      >
        <dt style={{ color: 'var(--text-muted)' }}>Import</dt>
        <dd className="m-0 truncate">{importName}</dd>

        <dt style={{ color: 'var(--text-muted)' }}>Files</dt>
        <dd className="m-0 tabular-nums">
          {counts} · {formatByteSize(probe.totalBytes)}
        </dd>

        <dt style={{ color: 'var(--text-muted)' }}>Source</dt>
        <dd className="m-0 break-all">{sourcePath}</dd>

        <dt style={{ color: 'var(--text-muted)' }}>Copies</dt>
        <dd className="m-0">
          The files go into <span className="tabular-nums">imports/…</span>; nothing is written to
          the archive yet.
        </dd>
      </dl>

      <p
        data-testid="import-never-modified"
        className="m-0 text-[12px]"
        style={{ color: 'var(--text-secondary)' }}
      >
        {sourceNeverModifiedSentence(sourcePath)}
      </p>

      {error && (
        <div
          className="p-2.5 border text-[12px]"
          style={{
            color: 'var(--alert-error)',
            borderColor: 'var(--alert-error)',
            backgroundColor: 'var(--surface-panel)',
          }}
        >
          {error}
        </div>
      )}

      {copying && (
        <div data-testid="import-copy-progress">
          <ProgressBar progress={copyProgressToTask(progress)} />
        </div>
      )}

      <div className="flex justify-between">
        <button
          type="button"
          disabled={busy || copying}
          onClick={onBack}
          className="h-9 px-4 text-[12px] border cursor-pointer disabled:opacity-40"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
        >
          Back
        </button>
        <button
          type="button"
          data-testid="import-confirm"
          disabled={busy || copying}
          onClick={onConfirm}
          className="h-9 px-5 text-[12px] font-medium border cursor-pointer disabled:opacity-40"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
            borderColor: 'var(--accent-bg)',
          }}
        >
          {formatImportButtonLabel(probe.imageCount, probe.totalBytes)}
        </button>
      </div>
    </div>
  );
}
