import React from 'react';
import { formatWebsiteExportSummary } from './model';
import type { WebsiteExportState } from './useWebsiteExport';

const link = 'text-[13px] underline-offset-2 hover:underline';

interface Props {
  state: WebsiteExportState;
  onShowFolder: () => void;
  onRetry: () => void;
  onClose: () => void;
}

export const WebsiteExportStatusBar: React.FC<Props> = ({
  state,
  onShowFolder,
  onRetry,
  onClose,
}) => {
  if (state.status === 'idle' || state.status === 'review') return null;

  return (
    <div
      className="px-4 py-2 border-b border-[var(--border-hairline)] flex flex-col gap-1 text-[13px]"
      style={{ color: 'var(--text-primary)' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (state.status === 'success' || state.status === 'error')) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {state.status === 'checking' && (
        <p role="status" data-testid="website-export-checking" style={{ color: 'var(--text-secondary)' }}>
          Checking what will be exported…
        </p>
      )}
      {state.status === 'exporting' && (
        <p role="status" data-testid="website-export-progress" style={{ color: 'var(--text-secondary)' }}>
          Creating website kit…
        </p>
      )}
      {state.status === 'success' && (
        <>
          <div className="flex flex-wrap items-center gap-4">
            <p role="status" data-testid="website-export-success">
              {formatWebsiteExportSummary(state.workCount, state.imageCount)}
            </p>
            <button
              type="button"
              data-testid="website-export-show"
              className={link}
              onClick={onShowFolder}
            >
              Show folder
            </button>
            <button
              type="button"
              data-testid="website-export-close"
              className={link}
              style={{ color: 'var(--text-muted)' }}
              onClick={onClose}
            >
              Close
            </button>
          </div>
          {state.showError && (
            <p role="alert" data-testid="website-export-show-error" style={{ color: 'var(--alert-error)' }}>
              {state.showError}
            </p>
          )}
        </>
      )}
      {state.status === 'error' && (
        <div className="flex flex-wrap items-center gap-4">
          <p role="alert" data-testid="website-export-error" style={{ color: 'var(--alert-error)' }}>
            {state.message}
          </p>
          <button
            type="button"
            data-testid="website-export-retry"
            className={link}
            onClick={onRetry}
          >
            Try again
          </button>
          <button
            type="button"
            data-testid="website-export-close"
            className={link}
            style={{ color: 'var(--text-muted)' }}
            onClick={onClose}
          >
            Close
          </button>
        </div>
      )}
    </div>
  );
};
