import React, { useCallback, useEffect, useState } from 'react';
import type { TekaApi } from '../../shared/ipc';
import type { UpdateInstallResult, UpdateState } from '../../shared/updates';

type RefusalReason = Extract<UpdateInstallResult, { ok: false }>['reason'];

const REFUSAL_MESSAGES: Record<RefusalReason, string> = {
  busy: 'TEKA is busy. Try again when the current task finishes.',
  'not-ready': 'No update is ready to install.',
  'not-writable': "TEKA can't write to the folder that holds the app.",
  error: "Couldn't install the update.",
};

const STARTUP_TOOLTIP =
  'Look for a newer version of TEKA when the app starts. Save the settings to apply.';

const AUTO_INSTALL_TOOLTIP =
  'Check for a new stable version every time TEKA starts, download it, and install it when you quit TEKA. Save the settings to apply.';

export const IMPORT_RESTART_NOTE = 'Finish or close Import before restarting.';

export function getUpdateBridge(): Partial<TekaApi> | undefined {
  return typeof window === 'undefined' ? undefined : window.teka;
}

/** Current update state from the main process; null until known or when the API is absent. */
export function useUpdateState(): [UpdateState | null, () => Promise<void>] {
  const [state, setState] = useState<UpdateState | null>(null);

  const refresh = useCallback(async () => {
    const next = await getUpdateBridge()?.getUpdateState?.();
    if (next) setState(next);
  }, []);

  useEffect(() => {
    let active = true;
    let pushed = false;
    const bridge = getUpdateBridge();
    const unsubscribe = bridge?.onUpdateState?.((next) => {
      pushed = true;
      setState(next);
    });
    void bridge
      ?.getUpdateState?.()
      .then((initial) => {
        // A pushed state is newer than the reply to the first read.
        if (active && !pushed && initial) setState(initial);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  return [state, refresh];
}

function describeStatus(state: UpdateState): string {
  if (state.mode === 'unsupported') return 'Updates are not available in this build.';
  const version = state.version ? `Version ${state.version}` : 'A new version';
  switch (state.phase) {
    case 'idle':
      return 'Not checked yet.';
    case 'checking':
      return 'Checking for updates…';
    case 'up-to-date':
      return 'TEKA is up to date.';
    case 'available':
      return `${version} is available.`;
    case 'downloading':
      return `Downloading update… ${Math.round(state.percent ?? 0)}%`;
    case 'ready':
      return state.installsOnQuit
        ? `${version} will be installed when you quit TEKA.`
        : `${version} is ready to install.`;
    case 'installing':
      return 'Installing update…';
    case 'error':
      return 'Update failed.';
  }
}

const buttonClass =
  'h-7 px-2.5 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent';
const buttonStyle = { color: 'var(--text-primary)' };

interface UpdateControlsProps {
  checkOnStartup: boolean;
  onCheckOnStartupChange: (enabled: boolean) => void;
  installUpdatesAutomatically: boolean;
  onInstallUpdatesAutomaticallyChange: (enabled: boolean) => void;
  importActive?: boolean;
}

export const UpdateControls: React.FC<UpdateControlsProps> = ({
  checkOnStartup,
  onCheckOnStartupChange,
  installUpdatesAutomatically,
  onInstallUpdatesAutomaticallyChange,
  importActive = false,
}) => {
  const [state, refresh] = useUpdateState();
  const [confirming, setConfirming] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [installPending, setInstallPending] = useState(false);
  const phase = state?.phase;

  useEffect(() => {
    if (phase !== 'ready') setConfirming(false);
    setRequestError(null);
  }, [phase]);

  const run = (call: (() => Promise<unknown>) | undefined, failure: string) => {
    setRequestError(null);
    void call?.().catch(() => setRequestError(failure));
  };

  const install = async () => {
    setRequestError(null);
    setInstallPending(true);
    try {
      const result = await getUpdateBridge()?.installUpdate?.();
      if (result && !result.ok) {
        setConfirming(false);
        await refresh();
        setRequestError(REFUSAL_MESSAGES[result.reason]);
      }
    } catch {
      setRequestError(REFUSAL_MESSAGES.error);
    } finally {
      setInstallPending(false);
    }
  };

  const inPlace = state?.mode === 'in-place';
  const canCheck = inPlace || state?.mode === 'download-page';
  const checkBlocked =
    phase === 'checking' || phase === 'downloading' || phase === 'installing' || phase === 'ready';
  const errorText = state?.error ?? requestError;
  const canInstallAutomatically = state === null || inPlace;
  // Automatic updates force the startup check; the stored startup choice is left as it was.
  const startupForced = canInstallAutomatically && installUpdatesAutomatically;

  return (
    <section
      data-testid="settings-updates-section"
      className="flex flex-col gap-3 pt-2"
    >
      <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
        Updates
      </div>

      {state && (
        <>
          <div className="flex flex-col gap-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span data-testid="update-version">Current version: {state.currentVersion}</span>
            <span data-testid="update-status" data-phase={state.phase} role="status">
              {describeStatus(state)}
            </span>
            {errorText && (
              <span data-testid="update-error" role="alert">
                {errorText}
              </span>
            )}
          </div>

          {state.mode !== 'unsupported' && (
            <div className="flex items-center gap-2 flex-wrap">
              {canCheck && (
                <button
                  type="button"
                  data-testid="update-check"
                  disabled={checkBlocked}
                  onClick={() =>
                    run(getUpdateBridge()?.checkForUpdates, "Couldn't check for updates.")
                  }
                  className={buttonClass}
                  style={buttonStyle}
                >
                  Check for updates
                </button>
              )}
              {inPlace && (phase === 'available' || phase === 'downloading') && (
                <button
                  type="button"
                  data-testid="update-download"
                  disabled={phase !== 'available'}
                  onClick={() =>
                    run(getUpdateBridge()?.downloadUpdate, "Couldn't download the update.")
                  }
                  className={buttonClass}
                  style={buttonStyle}
                >
                  Download
                </button>
              )}
              {inPlace && phase === 'ready' && (
                <button
                  type="button"
                  data-testid="update-restart"
                  disabled={importActive || installPending}
                  onClick={() => setConfirming(true)}
                  className={buttonClass}
                  style={buttonStyle}
                >
                  Restart to update
                </button>
              )}
              {(state.mode === 'download-page' || (state.installsOnQuit && phase === 'error')) && (
                <button
                  type="button"
                  data-testid="update-open-releases"
                  onClick={() => {
                    const open = getUpdateBridge()?.openReleasesPage;
                    run(
                      open && (() => open(state.downloadUrl)),
                      "Couldn't open the Releases page.",
                    );
                  }}
                  className={buttonClass}
                  style={buttonStyle}
                >
                  Open Releases page
                </button>
              )}
            </div>
          )}

          {inPlace && state.installsOnQuit && phase === 'available' && (
            <p className="text-[11px] m-0" style={{ color: 'var(--text-secondary)' }}>
              After downloading, the update installs when you restart or quit TEKA.
            </p>
          )}

          {inPlace && phase === 'ready' && importActive && (
            <p className="text-[11px] m-0" style={{ color: 'var(--text-secondary)' }}>
              {IMPORT_RESTART_NOTE}
            </p>
          )}

          {inPlace && phase === 'ready' && confirming && (
            <div className="flex items-center gap-2 flex-wrap text-[11px]">
              <span style={{ color: 'var(--text-secondary)' }}>
                TEKA will close and restart. Anything you typed and did not save will be lost. To keep
                it, choose Cancel and save it first.
              </span>
              <button
                type="button"
                data-testid="update-restart-confirm"
                disabled={importActive || installPending}
                onClick={() => void install()}
                className="h-7 px-2.5 text-[11px] font-medium border-0 rounded-[5px] cursor-pointer shrink-0 transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
                style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-fg)' }}
              >
                Install and restart
              </button>
              <button
                type="button"
                data-testid="update-restart-cancel"
                onClick={() => setConfirming(false)}
                className={buttonClass}
                style={buttonStyle}
              >
                Cancel
              </button>
            </div>
          )}
        </>
      )}

      {canInstallAutomatically && (
        <div className="flex flex-col gap-1">
          <label
            className="flex items-center gap-2 text-[12px] cursor-pointer"
            title={AUTO_INSTALL_TOOLTIP}
          >
            <input
              type="checkbox"
              title={AUTO_INSTALL_TOOLTIP}
              data-testid="update-auto-install"
              checked={installUpdatesAutomatically}
              onChange={(e) => onInstallUpdatesAutomaticallyChange(e.target.checked)}
            />
            <span>Install updates automatically</span>
          </label>
          <p className="text-[11px] m-0" style={{ color: 'var(--text-secondary)' }}>
            Checks every start, downloads in the background, and installs when you quit TEKA.
          </p>
        </div>
      )}

      <label className="flex items-center gap-2 text-[12px] cursor-pointer" title={STARTUP_TOOLTIP}>
        <input
          type="checkbox"
          title={STARTUP_TOOLTIP}
          data-testid="update-check-on-startup"
          disabled={startupForced}
          checked={startupForced || checkOnStartup}
          onChange={(e) => {
            if (!startupForced) onCheckOnStartupChange(e.target.checked);
          }}
        />
        <span>Check for updates on startup</span>
      </label>
    </section>
  );
};
