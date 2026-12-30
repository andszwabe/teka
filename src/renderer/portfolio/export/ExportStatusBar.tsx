import React from 'react';
import { exportFileName, formatPageCount } from './model';
import type { VersionExportState } from './usePortfolioExport';

const link = 'text-[13px] underline-offset-2 hover:underline';

interface Props {
  state: VersionExportState;
  onShowFile: () => void;
  onRetry: () => void;
  onClose: () => void;
}

export const ExportStatusBar: React.FC<Props> = ({ state, onShowFile, onRetry, onClose }) => {
  if (state.status === 'idle') return null;

  return (
    <div
      className="px-4 py-2 border-b border-[var(--border-hairline)] flex flex-col gap-1 text-[13px]"
      style={{ color: 'var(--text-primary)' }}
    >
      {state.status === 'exporting' && (
        <p role="status" data-testid="portfolio-export-progress" style={{ color: 'var(--text-secondary)' }}>
          Creating PDF for “{state.versionName}”…
        </p>
      )}
      {state.status === 'success' && (
        <>
          <div className="flex flex-wrap items-center gap-4">
            <p role="status" data-testid="portfolio-export-success">
              Exported {exportFileName(state.outputPath)} ({formatPageCount(state.pageCount)}).
            </p>
            <button
              type="button"
              data-testid="portfolio-export-show"
              className={link}
              onClick={onShowFile}
            >
              Show file
            </button>
            <button
              type="button"
              data-testid="portfolio-export-close"
              className={link}
              style={{ color: 'var(--text-muted)' }}
              onClick={onClose}
            >
              Close
            </button>
          </div>
          {state.showError && (
            <p role="alert" data-testid="portfolio-export-show-error" style={{ color: 'var(--color-danger, #b42318)' }}>
              {state.showError}
            </p>
          )}
          {state.warnings.map((warning) => (
            <p
              key={warning}
              data-testid="portfolio-export-warning"
              className="text-[12px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {warning}
            </p>
          ))}
        </>
      )}
      {state.status === 'error' && (
        <div className="flex flex-wrap items-center gap-4">
          <p role="alert" data-testid="portfolio-export-error" style={{ color: 'var(--color-danger, #b42318)' }}>
            {state.message}
          </p>
          <button
            type="button"
            data-testid="portfolio-export-retry"
            className={link}
            onClick={onRetry}
          >
            Try again
          </button>
          <button
            type="button"
            data-testid="portfolio-export-close"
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
