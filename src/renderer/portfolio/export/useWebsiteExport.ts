import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  WebsiteExportKitResult,
  WebsiteKitSummary,
  WebsiteReply,
} from '../../../shared/ipc';
import { websiteExportFailureMessage, websiteShowFolderFailureMessage } from './model';

export type WebsiteExportState =
  | { readonly status: 'idle' }
  | { readonly status: 'checking' }
  | { readonly status: 'review'; readonly summary: WebsiteKitSummary }
  | { readonly status: 'exporting' }
  | {
      readonly status: 'success';
      readonly workCount: number;
      readonly imageCount: number;
      readonly showError: string | null;
    }
  | {
      readonly status: 'error';
      readonly message: string;
    };

const IDLE_STATE: WebsiteExportState = { status: 'idle' };
const UNSAVED_MESSAGE =
  'A change could not be saved, so TEKA did not create the website kit. Check the change, then export again.';

export interface WebsiteExportController {
  state: WebsiteExportState;
  /** Shows what would be exported. Nothing is written until `exportKit`. */
  reviewKit: () => Promise<void>;
  /** Exports the reviewed kit; does nothing without a review on screen. */
  exportKit: () => Promise<void>;
  showFolder: () => Promise<void>;
  dismiss: () => void;
}

/**
 * Tracks website kit export state for the open vault so double-clicks are ignored and stale
 * completions after dismissing or switching vaults never overwrite newer state.
 */
export function useWebsiteExport(
  vaultKey?: string | null,
  runExport?: () => Promise<WebsiteReply<WebsiteExportKitResult> | null>,
  runPreview?: () => Promise<WebsiteReply<WebsiteKitSummary> | null>,
): WebsiteExportController {
  const [state, setState] = useState<WebsiteExportState>(IDLE_STATE);
  const stateRef = useRef<WebsiteExportState>(IDLE_STATE);
  const requestIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const showingRef = useRef(false);
  const prevVaultKeyRef = useRef<string | null | undefined>(vaultKey);

  const updateState = useCallback((next: WebsiteExportState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    if (vaultKey !== prevVaultKeyRef.current) {
      prevVaultKeyRef.current = vaultKey;
      requestIdRef.current += 1;
      inFlightRef.current = false;
      showingRef.current = false;
      updateState(IDLE_STATE);
    }
  }, [vaultKey, updateState]);

  const reviewKit = useCallback(async () => {
    if (inFlightRef.current || stateRef.current.status === 'review') return;
    inFlightRef.current = true;
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    updateState({ status: 'checking' });

    try {
      const reply = runPreview ? await runPreview() : await window.teka.websitePreviewKit();
      if (requestIdRef.current !== reqId) return;
      if (reply === null) {
        updateState({ status: 'error', message: UNSAVED_MESSAGE });
      } else if (reply?.ok) {
        updateState({ status: 'review', summary: reply.data });
      } else {
        updateState({ status: 'error', message: websiteExportFailureMessage(reply) });
      }
    } catch {
      if (requestIdRef.current !== reqId) return;
      updateState({ status: 'error', message: websiteExportFailureMessage() });
    } finally {
      if (requestIdRef.current === reqId) {
        inFlightRef.current = false;
      }
    }
  }, [runPreview, updateState]);

  const exportKit = useCallback(async () => {
    if (inFlightRef.current || stateRef.current.status !== 'review') return;
    inFlightRef.current = true;
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    updateState({ status: 'exporting' });

    try {
      const reply = runExport ? await runExport() : await window.teka.websiteExportKit();
      if (requestIdRef.current !== reqId) return;
      if (reply === null) {
        updateState({ status: 'error', message: UNSAVED_MESSAGE });
      } else if (reply?.ok) {
        updateState({
          status: 'success',
          workCount: reply.data.workCount,
          imageCount: reply.data.imageCount,
          showError: null,
        });
      } else {
        updateState({
          status: 'error',
          message: websiteExportFailureMessage(reply),
        });
      }
    } catch {
      if (requestIdRef.current !== reqId) return;
      updateState({
        status: 'error',
        message: websiteExportFailureMessage(),
      });
    } finally {
      if (requestIdRef.current === reqId) {
        inFlightRef.current = false;
      }
    }
  }, [runExport, updateState]);

  const showFolder = useCallback(async () => {
    const current = stateRef.current;
    if (current.status !== 'success' || showingRef.current) return;
    showingRef.current = true;
    const reqId = requestIdRef.current;

    try {
      const reply = await window.teka.websiteShowExportedFolder();
      if (requestIdRef.current !== reqId) return;
      const latest = stateRef.current;
      if (latest.status !== 'success') return;
      if (!reply?.ok) {
        updateState({ ...latest, showError: websiteShowFolderFailureMessage(reply) });
        return;
      }
      if (latest.showError !== null) {
        updateState({ ...latest, showError: null });
      }
    } catch {
      if (requestIdRef.current !== reqId) return;
      const latest = stateRef.current;
      if (latest.status === 'success') {
        updateState({ ...latest, showError: websiteShowFolderFailureMessage() });
      }
    } finally {
      if (requestIdRef.current === reqId) {
        showingRef.current = false;
      }
    }
  }, [updateState]);

  const dismiss = useCallback(() => {
    requestIdRef.current += 1;
    inFlightRef.current = false;
    showingRef.current = false;
    updateState(IDLE_STATE);
  }, [updateState]);

  return { state, reviewKit, exportKit, showFolder, dismiss };
}
