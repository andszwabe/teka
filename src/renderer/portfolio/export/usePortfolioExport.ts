import { useCallback, useRef, useState } from 'react';
import type { PortfolioController } from '../shell/usePortfolio';
import { exportFailureMessage, showFileFailureMessage } from './model';

export type VersionExportState =
  | { readonly status: 'idle' }
  | { readonly status: 'exporting'; readonly versionName: string }
  | {
      readonly status: 'success';
      readonly versionName: string;
      readonly outputPath: string;
      readonly pageCount: number;
      readonly warnings: string[];
      readonly showError: string | null;
    }
  | {
      readonly status: 'error';
      readonly versionName: string;
      readonly message: string;
    };

const IDLE_STATE: VersionExportState = { status: 'idle' };
const UNSAVED_MESSAGE =
  'A change could not be saved, so TEKA did not create the PDF. Check the change, then export again.';

export interface PortfolioExportController {
  stateFor: (versionId: string) => VersionExportState;
  exportVersion: (versionId: string, versionName: string) => Promise<void>;
  showFile: (versionId: string) => Promise<void>;
  dismiss: (versionId: string) => void;
}

/**
 * Tracks non-blocking PDF export state per version so switching tabs never leaks one
 * version's export banner onto another and older completions cannot overwrite newer runs.
 */
export function usePortfolioExport(
  exportPdf: PortfolioController['exportPdf'],
): PortfolioExportController {
  const [states, setStates] = useState<Record<string, VersionExportState>>({});
  const statesRef = useRef<Record<string, VersionExportState>>({});
  const requestIdsRef = useRef<Record<string, number>>({});
  const inFlightRef = useRef<Set<string>>(new Set());

  const updateState = useCallback((versionId: string, next: VersionExportState) => {
    const updated = { ...statesRef.current, [versionId]: next };
    statesRef.current = updated;
    setStates(updated);
  }, []);

  const exportVersion = useCallback(
    async (versionId: string, versionName: string) => {
      if (inFlightRef.current.has(versionId)) return;
      inFlightRef.current.add(versionId);
      const reqId = (requestIdsRef.current[versionId] ?? 0) + 1;
      requestIdsRef.current[versionId] = reqId;
      updateState(versionId, { status: 'exporting', versionName });

      try {
        const reply = await exportPdf(versionId);
        if (requestIdsRef.current[versionId] !== reqId) return;
        if (!reply) {
          updateState(versionId, { status: 'error', versionName, message: UNSAVED_MESSAGE });
        } else if (reply.ok) {
          const warnings = [
            ...new Set([
              ...reply.data.warnings.map((w) => w.message),
              ...reply.data.missingImages.map((m) => m.message),
            ]),
          ];
          updateState(versionId, {
            status: 'success',
            versionName,
            outputPath: reply.data.outputPath,
            pageCount: reply.data.pageCount,
            warnings,
            showError: null,
          });
        } else {
          updateState(versionId, {
            status: 'error',
            versionName,
            message: exportFailureMessage(reply),
          });
        }
      } catch {
        if (requestIdsRef.current[versionId] !== reqId) return;
        updateState(versionId, {
          status: 'error',
          versionName,
          message: exportFailureMessage({ code: 'IO_ERROR', message: '' }),
        });
      } finally {
        inFlightRef.current.delete(versionId);
      }
    },
    [exportPdf, updateState],
  );

  const showFile = useCallback(
    async (versionId: string) => {
      const current = statesRef.current[versionId];
      if (!current || current.status !== 'success') return;
      try {
        const reply = await window.teka.portfolioShowExportedPdf(current.outputPath);
        if (!reply.ok) {
          const latest = statesRef.current[versionId];
          if (latest?.status === 'success' && latest.outputPath === current.outputPath) {
            updateState(versionId, { ...latest, showError: showFileFailureMessage(reply) });
          }
          return;
        }
        const latest = statesRef.current[versionId];
        if (latest?.status === 'success' && latest.showError !== null) {
          updateState(versionId, { ...latest, showError: null });
        }
      } catch {
        const latest = statesRef.current[versionId];
        if (latest?.status === 'success' && latest.outputPath === current.outputPath) {
          updateState(versionId, {
            ...latest,
            showError: showFileFailureMessage({ code: 'IO_ERROR', message: '' }),
          });
        }
      }
    },
    [updateState],
  );

  const dismiss = useCallback(
    (versionId: string) => {
      requestIdsRef.current[versionId] = (requestIdsRef.current[versionId] ?? 0) + 1;
      inFlightRef.current.delete(versionId);
      updateState(versionId, IDLE_STATE);
    },
    [updateState],
  );

  const stateFor = useCallback(
    (versionId: string): VersionExportState => states[versionId] ?? IDLE_STATE,
    [states],
  );

  return { stateFor, exportVersion, showFile, dismiss };
}
