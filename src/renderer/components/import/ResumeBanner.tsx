import type { ImportStageName, ResumableSummary } from '../../../shared/import-session';
import {
  formatResumePartialProgress,
  formatResumeProgress,
} from '../../../shared/import-wizard-rules';
import {
  formatClockTime,
  formatIsoDate,
  type ResolvedDateFormat,
} from '../../../shared/date-format';
import { useDateFormat } from '../DateField';

export interface ResumeBannerProps {
  sessions: ResumableSummary[];
  onResume: (id: string) => void;
  stageFilter?: (session: ResumableSummary) => boolean;
  /** A resume is in flight: the controls report it instead of looking inert. */
  busy?: boolean;
}

const STAGE_LABELS: Record<ImportStageName, string> = {
  type: 'not started',
  context: 'details saved',
  source: 'source chosen',
  raws: 'camera originals',
  summary: 'ready to copy',
  copy: 'copying',
  classify: 'classify',
  describe: 'describe',
  review: 'review',
  commit: 'adding to your vault',
  committed: 'in your vault',
  'awaiting-edits': 'waiting for edits',
  abandoned: 'abandoned',
};

function formatDate(iso: string, preference: ResolvedDateFormat): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  return formatIsoDate(iso, preference) || '—';
}

function formatTouched(iso: string, preference: ResolvedDateFormat): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  const datePart = formatIsoDate(iso, preference) || '—';
  return `${datePart}, ${formatClockTime(date)}`;
}

/**
 * The entry screen's unfinished imports (spec §3.1). Newest first, one plain line each, no Dismiss —
 * ignoring it is allowed and the banner simply stays. A second line per session carries the facts a
 * list needs: name, date, stage, last touched.
 */
export function ResumeBanner({ sessions, onResume, stageFilter, busy = false }: ResumeBannerProps) {
  const dateFormat = useDateFormat();
  const visible = sessions
    .filter((session) => (stageFilter ? stageFilter(session) : true))
    .slice()
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  if (visible.length === 0) return null;
  const first = visible[0];

  return (
    <div
      data-testid="import-resume-banner"
      aria-busy={busy || undefined}
      className="mb-5 border"
      style={{ backgroundColor: 'var(--surface-app)', borderColor: 'var(--border-strong)' }}
    >
      <div className="px-4 py-2.5 flex items-center justify-between gap-3 text-[12px]">
        <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
          {first.stage === 'awaiting-edits'
            ? `"${first.name}" is waiting for your edited exports`
            : `Resume "${first.name}" — ${formatResumeProgress(first)}`}
        </span>
        <button
          type="button"
          data-testid="import-resume-button"
          onClick={() => onResume(first.id)}
          disabled={busy}
          className={`h-7 px-3 text-[12px] border shrink-0 ${busy ? 'cursor-wait' : 'cursor-pointer'}`}
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
            borderColor: 'var(--accent-bg)',
            opacity: busy ? 0.6 : 1,
          }}
        >
          {busy ? 'Resuming…' : 'Resume'}
        </button>
      </div>

      {visible.length > 1 && (
        <details className="border-t" style={{ borderColor: 'var(--border-hairline)' }}>
          <summary
            className="px-4 py-2 text-[11px] cursor-pointer select-none"
            style={{ color: 'var(--text-secondary)' }}
          >
            All import sessions
          </summary>
          <ul className="m-0 p-0 list-none">
            {visible.map((session) => (
              <li
                key={session.id}
                data-testid="import-resume-row"
                className="px-4 py-2 border-t flex items-center justify-between gap-3 text-[11px]"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex flex-col min-w-0">
                  <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                    {session.name}
                  </span>
                  <span className="truncate" style={{ color: 'var(--text-muted)' }}>
                    {formatDate(session.createdAt, dateFormat)} ·{' '}
                    {formatResumePartialProgress(session) ?? STAGE_LABELS[session.stage]} · last touched{' '}
                    {formatTouched(session.updatedAt, dateFormat)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onResume(session.id)}
                  disabled={busy}
                  className={`h-6 px-2.5 text-[11px] border shrink-0 ${busy ? 'cursor-wait' : 'cursor-pointer'}`}
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                    opacity: busy ? 0.6 : 1,
                  }}
                >
                  {busy ? 'Resuming…' : 'Resume'}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
