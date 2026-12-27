import React from 'react';
import type { UpdateState } from '../../shared/updates';
import { getUpdateBridge, useUpdateState } from './UpdateControls';

interface UpdateNoticeProps {
  /** Opens Settings, where a restart is confirmed and failures are explained. */
  onOpenSettings: () => void;
  hidden?: boolean;
}

interface Notice {
  label: string;
  /** What screen readers hear; leaves out the download percentage. */
  announcement: string;
  /** Absent while there is nothing to click. */
  run?: () => void;
}

function describeNotice(state: UpdateState, onOpenSettings: () => void): Notice | null {
  if (state.mode === 'unsupported') return null;
  const { version } = state;
  const button = (label: string, run: () => void): Notice => ({ label, announcement: label, run });

  switch (state.phase) {
    case 'available':
      return button(version ? `Update to v${version}` : 'Update available', () => {
        const bridge = getUpdateBridge();
        const request: Promise<unknown> | undefined =
          state.mode === 'download-page'
            ? bridge?.openReleasesPage?.(state.downloadUrl)
            : bridge?.downloadUpdate?.();
        void request?.catch(() => undefined);
      });
    case 'downloading': {
      const announcement = version ? `Downloading v${version}…` : 'Downloading update…';
      return { label: `${announcement} ${Math.round(state.percent ?? 0)}%`, announcement };
    }
    case 'ready':
      return button(
        state.installsOnQuit ? 'Update will install on restart' : 'Restart to update',
        onOpenSettings,
      );
    case 'installing':
      return { label: 'Installing update…', announcement: 'Installing update…' };
    case 'error':
      // Without a version it was a failed check, which Settings already reports.
      return version ? button('Update failed', onOpenSettings) : null;
    default:
      return null;
  }
}

/** Quiet update line for the top bar. */
export const UpdateNotice: React.FC<UpdateNoticeProps> = ({ onOpenSettings, hidden = false }) => {
  const [state] = useUpdateState();
  if (!state || hidden) return null;
  const notice = describeNotice(state, onOpenSettings);
  if (!notice) return null;

  return (
    <div
      data-testid="update-notice"
      data-phase={state.phase}
      className="flex items-center text-[11px]"
      style={{ color: 'var(--text-secondary)' }}
    >
      {notice.run ? (
        <button
          type="button"
          data-testid="update-notice-action"
          onClick={notice.run}
          className="max-w-full px-2 py-1 text-left text-[11px] border cursor-pointer bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--text-primary)] transition-colors"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          {notice.label}
        </button>
      ) : (
        <span data-testid="update-notice-text" className="px-2 py-1 tabular-nums" aria-hidden="true">
          {notice.label}
        </span>
      )}
      <span data-testid="update-notice-status" role="status" aria-live="polite" className="sr-only">
        {notice.announcement}
      </span>
    </div>
  );
};
