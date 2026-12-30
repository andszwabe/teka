import { useCallback, useEffect, useRef, useState } from 'react';
import type { PortfolioPreviewResult } from '../../../shared/ipc';
import { failureMessage } from '../shell/model';

export interface PreviewState {
  /** The newest finished preview. It stays on screen while a newer one is being made. */
  result: PortfolioPreviewResult | null;
  updating: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * Asks for a new preview whenever `stamp` changes. Only the answer to the latest request is used,
 * so a slow older answer can never replace a newer one. One instance serves one version.
 */
export function usePreview(versionId: string, stamp: string): PreviewState {
  const [result, setResult] = useState<PortfolioPreviewResult | null>(null);
  const [updating, setUpdating] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latestRef = useRef(0);

  useEffect(() => {
    const request = ++latestRef.current;
    const current = () => request === latestRef.current;
    setUpdating(true);
    void (async () => {
      try {
        const reply = await window.teka.portfolioPreview({ versionId });
        if (!current()) return;
        if (reply.ok) {
          setResult(reply.data);
          setError(null);
        } else {
          setError(failureMessage(reply));
        }
      } catch {
        if (current()) setError(failureMessage({ code: 'IO_ERROR' }));
      }
      if (current()) setUpdating(false);
    })();
    return () => {
      latestRef.current += 1;
    };
  }, [versionId, stamp, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { result, updating, error, retry };
}
