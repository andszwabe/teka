import { percentOf, type TaskProgress } from '../../shared/progress';

export interface ProgressBarProps {
  progress: TaskProgress;
  className?: string;
}

const DEFAULT_LABELS: Record<TaskProgress['task'], string> = {
  probe: 'Looking through the photos',
  copy: 'Copying',
  plan: 'Preparing',
  commit: 'Adding to your vault',
};

/** The one long-process bar: a label, a percentage and a plain filled track. */
export function ProgressBar({ progress, className }: ProgressBarProps) {
  const indeterminate = Boolean(progress.indeterminate) || progress.total <= 0;
  const percent = percentOf(progress);
  const label = progress.label?.trim() || DEFAULT_LABELS[progress.task];

  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      {...(indeterminate ? {} : { 'aria-valuenow': percent })}
      aria-label={label}
      data-testid="progress-bar"
      data-task={progress.task}
      {...(progress.stage ? { 'data-stage': progress.stage } : {})}
      {...(indeterminate ? { 'data-indeterminate': 'true' } : {})}
      className={`flex flex-col gap-1.5 min-w-[180px] ${className ?? ''}`}
    >
      <div className="flex items-baseline justify-between gap-3 text-[11px]">
        <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
        {!indeterminate && (
          <span className="tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {percent}%
          </span>
        )}
      </div>
      <div
        className="relative h-1 w-full overflow-hidden"
        style={{ backgroundColor: 'var(--border-hairline)' }}
      >
        <div
          data-testid="progress-bar-fill"
          className={indeterminate ? 'h-full teka-progress-indeterminate' : 'h-full'}
          style={
            indeterminate
              ? { backgroundColor: 'var(--accent-bg)' }
              : { width: `${percent}%`, backgroundColor: 'var(--accent-bg)' }
          }
        />
      </div>
    </div>
  );
}
