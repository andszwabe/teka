import React, { useState } from 'react';
import type { PendingTransactionInfo } from '../../shared/types';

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

  if (transactions.length === 0) return null;

  const handleAction = async (txId: string, action: 'resume' | 'rollback') => {
    setBusyId(txId);
    setError(null);
    try {
      await onRecover(txId, action);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recovery failed');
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
        className="w-full max-w-lg border p-6 flex flex-col gap-4"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--alert-error)',
        }}
      >
        <div>
          <div className="text-[11px] uppercase tracking-[0.08em]" style={{ color: 'var(--alert-error)' }}>
            Startup Crash Recovery
          </div>
          <h2 className="font-editorial text-[22px] font-normal m-0 mt-1">
            Interrupted Archive Transaction Detected
          </h2>
          <p className="text-[12px] mt-1.5 mb-0" style={{ color: 'var(--text-secondary)' }}>
            A previous batch operation was interrupted during commit. Backups are preserved in local
            cache. Choose Resume (Forward Recovery) or Rollback to restore the archive cleanly.
          </p>
        </div>

        {error && (
          <div className="text-[12px]" style={{ color: 'var(--alert-error)' }}>
            {error}
          </div>
        )}

        <div className="flex flex-col gap-2">
          {transactions.map((tx) => (
            <div
              key={tx.txId}
              className="p-3 border flex items-center justify-between gap-3"
              style={{
                backgroundColor: 'var(--surface-app)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div className="min-w-0">
                <div className="text-[12px] font-medium truncate">{tx.txType}</div>
                <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {tx.doneCount} / {tx.opCount} operations committed
                </div>
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  type="button"
                  disabled={busyId === tx.txId}
                  onClick={() => void handleAction(tx.txId, 'rollback')}
                  className="h-8 px-3 text-[12px] border cursor-pointer disabled:opacity-50"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                >
                  Rollback
                </button>
                <button
                  type="button"
                  disabled={busyId === tx.txId}
                  onClick={() => void handleAction(tx.txId, 'resume')}
                  className="h-8 px-3 text-[12px] font-medium border cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--accent-bg)',
                    color: 'var(--accent-fg)',
                    borderColor: 'var(--accent-bg)',
                  }}
                >
                  Resume
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
