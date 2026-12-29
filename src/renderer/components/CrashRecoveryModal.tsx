import React, { useEffect, useRef, useState } from 'react';
import type { PendingTransactionInfo } from '../../shared/types';
import { useModalEscape } from '../lib/modal-escape';

interface CrashRecoveryModalProps {
  transactions: PendingTransactionInfo[];
  onRecover: (txId: string, action: 'resume' | 'rollback') => Promise<void>;
}

export const CrashRecoveryModal: React.FC<CrashRecoveryModalProps> = ({
  transactions,
  onRecover,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recommendedRef = useRef<HTMLButtonElement | null>(null);
  const firstTxId = transactions[0]?.txId ?? null;

  // The recommended answer has the focus. Escape does nothing: the saved files are half done until
  // the user chooses one of the two ways out.
  useEffect(() => {
    if (firstTxId) recommendedRef.current?.focus();
  }, [firstTxId]);
  useModalEscape(firstTxId !== null);

  if (transactions.length === 0) return null;

  const handleAction = async (txId: string, action: 'resume' | 'rollback') => {
    setBusyId(txId);
    setError(null);
    try {
      await onRecover(txId, action);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.6)' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="crash-recovery-title"
        data-testid="crash-recovery-dialog"
        className="w-full max-w-lg border p-6 flex flex-col gap-4"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--alert-error)',
        }}
      >
        <div>
          <h2 id="crash-recovery-title" className="font-editorial text-[22px] font-normal m-0">
            TEKA closed while saving
          </h2>
          <p className="text-[12px] mt-1.5 mb-0" style={{ color: 'var(--text-secondary)' }}>
            Some of your changes were saved and some were not. TEKA kept a copy of the files as they
            were. You can finish saving, or put everything back as it was before.
          </p>
        </div>

        {error && (
          <div role="alert" className="text-[12px]" style={{ color: 'var(--alert-error)' }}>
            This did not work for every file. The files TEKA could not change were left as they are.
            You can try again.
            <details className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              <summary className="cursor-pointer">Details</summary>
              <div className="break-all">{error}</div>
            </details>
          </div>
        )}

        <div className="flex flex-col gap-2">
          {transactions.map((tx, index) => (
            <div
              key={tx.txId}
              className="p-3 border flex flex-wrap items-center justify-between gap-3"
              style={{
                backgroundColor: 'var(--surface-app)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div className="min-w-0">
                <div className="text-[12px] tabular-nums">
                  {tx.doneCount} of {tx.opCount} {tx.opCount === 1 ? 'step' : 'steps'} done
                </div>
                <details className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <summary className="cursor-pointer">Details</summary>
                  <div>Interrupted transaction: {tx.txType}</div>
                  <div>Finish saving = resume; put everything back = roll back.</div>
                </details>
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="crash-recovery-rollback"
                  disabled={busyId === tx.txId}
                  onClick={() => void handleAction(tx.txId, 'rollback')}
                  className="h-8 px-3 text-[12px] border cursor-pointer disabled:opacity-50"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                >
                  Put everything back
                </button>
                <button
                  type="button"
                  ref={index === 0 ? recommendedRef : undefined}
                  data-testid="crash-recovery-resume"
                  disabled={busyId === tx.txId}
                  onClick={() => void handleAction(tx.txId, 'resume')}
                  className="h-8 px-3 text-[12px] font-medium border cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--accent-bg)',
                    color: 'var(--accent-fg)',
                    borderColor: 'var(--accent-bg)',
                  }}
                >
                  Finish saving (recommended)
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
