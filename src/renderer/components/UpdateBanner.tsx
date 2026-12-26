import React, { useState } from 'react';
import type { UpdateState } from '../../shared/updates';
import { getUpdateBridge, IMPORT_RESTART_NOTE, useUpdateState } from './UpdateControls';

interface UpdateBannerProps {
  /** Opens Settings, where the restart is confirmed. */
  onOpenSettings: () => void;
  importActive?: boolean;
  /** Keeps the banner mounted (and "Later" remembered) without showing it. */
  hidden?: boolean;
}

function bannerMessage(state: UpdateState): string | null {
  const version = state.version ? `TEKA ${state.version}` : 'A TEKA update';
  if (state.mode === 'download-page') {
    return state.phase === 'available' ? `${version} is available.` : null;
  }
  if (state.mode !== 'in-place') return null;
  switch (state.phase) {
    case 'available':
      return `${version} is available.`;
    case 'downloading':
      return `Downloading ${version}… ${Math.round(state.percent ?? 0)}%`;
    case 'ready':
      return state.installsOnQuit
        ? `${version} will be installed when you quit TEKA.`
        : `${version} is ready to install.`;
    default:
      return null;
  }
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({
  onOpenSettings,
  importActive = false,
  hidden = false,
}) => {
  const [state] = useUpdateState();
  const [dismissed, setDismissed] = useState(false);
  const [startedDownload, setStartedDownload] = useState(false);

  if (!state || hidden || dismissed) return null;
  const failedDownload = startedDownload && state.phase === 'error';
  const macError = Boolean(state.mode === 'in-place' && state.installsOnQuit && state.phase === 'error');
  const message =
    bannerMessage(state) ??
    (macError ? 'The update failed.' : failedDownload ? 'The update download failed.' : null);
  if (!message) return null;

  let action: { label: string; run: () => void; disabled?: boolean } | null = null;
  if (state.mode === 'download-page' || macError) {
    action = {
      label: 'Open Releases page',
      run: () => void getUpdateBridge()?.openReleasesPage?.().catch(() => undefined),
    };
  } else if (failedDownload) {
    action = { label: 'Open Settings', run: onOpenSettings };
  } else if (state.phase === 'available') {
    action = {
      label: 'Download',
      run: () => {
        setStartedDownload(true);
        void getUpdateBridge()?.downloadUpdate?.().catch(() => undefined);
      },
    };
  } else if (state.phase === 'ready') {
    action = { label: 'Restart to update', run: onOpenSettings, disabled: importActive };
  }

  const buttonClass = 'text-[11px] px-1.5 py-0.5 border cursor-pointer disabled:opacity-40';
  const buttonStyle = { borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' };

  return (
    <div
      data-testid="update-banner"
      role="status"
      className="px-4 py-1.5 text-[12px] border-b flex items-center justify-between gap-3 shrink-0"
      style={{
        color: 'var(--text-secondary)',
        borderColor: 'var(--border-hairline)',
        backgroundColor: 'var(--surface-panel)',
      }}
    >
      <span>
        {message}
        {state.phase === 'ready' && importActive && ` ${IMPORT_RESTART_NOTE}`}
      </span>
      <span className="flex items-center gap-2 shrink-0">
        {action && (
          <button
            type="button"
            data-testid="update-banner-action"
            disabled={action.disabled}
            onClick={action.run}
            className={buttonClass}
            style={buttonStyle}
          >
            {action.label}
          </button>
        )}
        <button
          type="button"
          data-testid="update-banner-later"
          onClick={() => setDismissed(true)}
          className={buttonClass}
          style={buttonStyle}
        >
          Later
        </button>
      </span>
    </div>
  );
};
