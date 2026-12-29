import type {
  ImportCopyProgress,
  ImportProbeSummary,
  RawsDecisionName,
} from '../../../shared/import-session';
import { copyProgressToTask } from '../../../shared/progress';
import { ProgressBar } from '../ProgressBar';
import {
  formatByteSize,
  formatCopyButtonLabel,
  formatCopyOriginalsButtonLabel,
  formatCountsLine,
  notInVaultYetSentence,
  sourceNeverModifiedSentence,
} from './wizard-rules';

export interface StepSummaryProps {
  importName: string;
  sourcePath: string;
  probe: ImportProbeSummary;
  /** `edit-first` copies only the camera originals, so the button must not promise the images. */
  rawsDecision?: RawsDecisionName | null;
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
  rawsDecision,
  progress,
  copying,
  busy,
  error,
  onBack,
  onConfirm,
}: StepSummaryProps) {
  const counts = formatCountsLine(probe.imageCount, probe.shotCount);
  const originalCount = Object.values(probe.rawsByExtension).reduce((sum, n) => sum + n, 0);
  const confirmLabel =
    rawsDecision === 'edit-first' && originalCount > 0
      ? formatCopyOriginalsButtonLabel(originalCount)
      : formatCopyButtonLabel(probe.imageCount);

  return (
    <div data-testid="import-summary" className="flex flex-col gap-5 max-w-2xl">
      <div>
        <div
          className="text-[10px] uppercase tracking-[0.08em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Working copies
        </div>
        <h3 className="font-editorial text-[22px] font-normal m-0 mt-1">
          Copy the photos to work on
        </h3>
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
          The copies go into the working folder{' '}
          <span className="break-all">imports/{importName}</span>.
        </dd>
      </dl>

      <p data-testid="import-not-in-vault" className="m-0 text-[12px]">
        {notInVaultYetSentence('copy')}
      </p>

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
          data-testid="import-back"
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
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
