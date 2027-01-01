import React, { useCallback, useEffect, useState } from 'react';
import { PROFILE_ROLE_LABELS, isKeeperRole } from '../../shared/profile';
import type {
  CopyClashChoice,
  CopyClashDecisions,
  CopyShotPlanItem,
  CopyToVaultPlan,
  CopyToVaultResult,
  CopyToVaultSelection,
  CopyVaultOption,
} from '../../shared/transfer';
import { useModalEscape } from '../lib/modal-escape';

interface CopyToVaultModalProps {
  selection: CopyToVaultSelection;
  selectionLabel: string;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

const CHOICES: Array<{ value: CopyClashChoice; label: string; help: string }> = [
  { value: 'same_work', label: 'Same work', help: 'Joins the work already there. Nothing there is replaced.' },
  { value: 'keep_separate', label: 'Keep separate', help: 'Copies it as its own work. Only the copy changes.' },
  { value: 'skip', label: 'Skip', help: 'Leaves this shot out.' },
];

interface ShotRowProps {
  shot: CopyShotPlanItem;
  disabled: boolean;
  onChoose: (shotKey: string, choice: CopyClashChoice) => void;
}

function ShotRow({ shot, disabled, onChoose }: ShotRowProps) {
  return (
    <div
      className="py-2 px-3 rounded-[5px] border flex flex-col gap-0.5"
      style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-app)' }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-medium truncate">{shot.displayTitle}</span>
        <span className="text-[11px] shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
          {shot.files.length} {shot.files.length === 1 ? 'file' : 'files'}
        </span>
      </div>
      <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
        {shot.message}
      </div>
      {shot.creators.length > 0 && (
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Artist: {shot.creators.join(', ')}
        </div>
      )}
      {shot.clash && (
        <div role="group" aria-label={`What to do with ${shot.displayTitle}`} className="flex gap-1 mt-1">
          {CHOICES.filter((c) => shot.allowedChoices?.includes(c.value)).map((c) => {
            const active = (shot.choice ?? 'skip') === c.value;
            return (
              <button
                key={c.value}
                type="button"
                data-testid={`copy-choice-${c.value}`}
                aria-pressed={active}
                title={c.help}
                disabled={disabled}
                onClick={() => onChoose(shot.shotKey, c.value)}
                className="h-7 px-2.5 text-[11px] border rounded-[5px] cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40"
                style={{
                  borderColor: active ? 'var(--border-strong)' : 'var(--border-hairline)',
                  backgroundColor: active ? 'var(--state-selected)' : 'transparent',
                  color: 'var(--text-primary)',
                }}
              >
                {c.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Copy selected whole shots or artworks to another TEKA vault.
 * Source files are never changed or deleted.
 */
export const CopyToVaultModal: React.FC<CopyToVaultModalProps> = ({
  selection,
  selectionLabel,
  onClose,
}) => {
  const [vaults, setVaults] = useState<CopyVaultOption[]>([]);
  const [loadingVaults, setLoadingVaults] = useState(true);
  const [planning, setPlanning] = useState(false);
  const [copying, setCopying] = useState(false);
  const [plan, setPlan] = useState<CopyToVaultPlan | null>(null);
  const [result, setResult] = useState<CopyToVaultResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<CopyClashDecisions>({});

  useModalEscape(true, () => {
    if (!copying) onClose();
  });

  useEffect(() => {
    let active = true;
    setLoadingVaults(true);
    void window.teka
      .listCopyTargetVaults()
      .then((list) => {
        if (active) setVaults(list ?? []);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Could not load your vaults.');
        }
      })
      .finally(() => {
        if (active) setLoadingVaults(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handlePickVaultPath = useCallback(
    async (destPath: string) => {
      setError(null);
      setPlanning(true);
      try {
        const nextPlan = await window.teka.planCopyToVault(selection, destPath);
        setDecisions({});
        setPlan(nextPlan);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not prepare the copy preview.');
      } finally {
        setPlanning(false);
      }
    },
    [selection],
  );

  // Every choice makes a fresh preview, so what is shown is what will be copied.
  const handleChoose = useCallback(
    async (shotKey: string, choice: CopyClashChoice) => {
      if (!plan) return;
      const next = { ...decisions, [shotKey]: choice };
      setError(null);
      setPlanning(true);
      try {
        const nextPlan = await window.teka.planCopyToVault(selection, plan.destVault.root, next);
        setDecisions(next);
        setPlan(nextPlan);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not prepare the copy preview.');
      } finally {
        setPlanning(false);
      }
    },
    [decisions, plan, selection],
  );

  const handleChooseOtherFolder = useCallback(async () => {
    const picked = await window.teka.pickArchiveFolder();
    if (!picked) return;
    await handlePickVaultPath(picked);
  }, [handlePickVaultPath]);

  const handleConfirmCopy = useCallback(async () => {
    if (!plan || copying || planning || plan.counts.filesToCopy === 0) return;
    setError(null);
    setCopying(true);
    try {
      const done = await window.teka.executeCopyToVault(plan);
      setResult(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finish copying.');
    } finally {
      setCopying(false);
    }
  }, [copying, planning, plan]);

  const newShots = plan?.shots.filter((s) => s.status === 'new') ?? [];
  const alreadyThereShots = plan?.shots.filter((s) => s.status === 'already_there') ?? [];
  const needsDecisionShots = plan?.shots.filter((s) => s.status === 'needs_decision') ?? [];

  return (
    <div
      data-testid="copy-to-vault-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
      onClick={() => {
        if (!copying) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="copy-to-vault-title"
        className="w-full max-w-xl max-h-[86vh] overflow-y-auto border rounded-[8px] shadow-lg p-6 flex flex-col gap-4"
        style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-strong)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="copy-to-vault-title" className="font-editorial text-[22px] font-normal m-0">
              Copy to vault
            </h2>
            <p className="text-[12px] mt-1 mb-0" style={{ color: 'var(--text-secondary)' }}>
              {selectionLabel}. Whole shots are copied. Nothing in this vault is changed.
            </p>
          </div>
          <button
            type="button"
            disabled={copying}
            onClick={onClose}
            className="h-7 px-2 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40"
            style={{ color: 'var(--text-secondary)' }}
          >
            Close
          </button>
        </div>

        {error && (
          <div
            role="alert"
            data-testid="copy-to-vault-error"
            className="p-3 rounded-[5px] border text-[12px]"
            style={{
              borderColor: 'var(--alert-error)',
              color: 'var(--alert-error)',
              backgroundColor: 'var(--surface-app)',
            }}
          >
            {error}
          </div>
        )}

        {result ? (
          <div data-testid="copy-to-vault-done" className="flex flex-col gap-4">
            <div
              className="p-4 rounded-[5px] border text-[13px] leading-relaxed"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-app)' }}
            >
              Copied{' '}
              <strong className="tabular-nums">
                {result.copiedShots} {result.copiedShots === 1 ? 'shot' : 'shots'}
              </strong>{' '}
              (<span className="tabular-nums">{result.copiedFiles}</span>{' '}
              {result.copiedFiles === 1 ? 'file' : 'files'}) to{' '}
              <strong>{result.destVaultLabel}</strong>. Nothing in this vault was changed.
              {result.skippedAlreadyThereShots > 0 && (
                <div className="text-[12px] mt-1" style={{ color: 'var(--text-secondary)' }}>
                  {result.skippedAlreadyThereShots}{' '}
                  {result.skippedAlreadyThereShots === 1 ? 'shot was' : 'shots were'} already there
                  and skipped.
                </div>
              )}
              {result.choices &&
                result.choices.sameWork + result.choices.keptSeparate + result.choices.skipped >
                  0 && (
                  <div
                    data-testid="copy-to-vault-choices"
                    className="text-[12px] mt-1 tabular-nums"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Your choices: {result.choices.sameWork} same work,{' '}
                    {result.choices.keptSeparate} kept separate, {result.choices.skipped} skipped.
                    {result.choices.renumbered.map((r) => (
                      <div key={`${r.from}-${r.to}`}>
                        Work “{r.from}” is numbered {r.to} in the copy.
                      </div>
                    ))}
                  </div>
                )}
              {result.skippedNeedsDecisionShots > 0 && (
                <div className="text-[12px] mt-1" style={{ color: 'var(--text-secondary)' }}>
                  {result.skippedNeedsDecisionShots}{' '}
                  {result.skippedNeedsDecisionShots === 1 ? 'shot needs' : 'shots need'} a decision
                  and {result.skippedNeedsDecisionShots === 1 ? 'was' : 'were'} skipped.
                </div>
              )}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                data-testid="copy-to-vault-close"
                onClick={onClose}
                className="h-8 px-4 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer hover:opacity-90"
                style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-fg)' }}
              >
                Done
              </button>
            </div>
          </div>
        ) : !plan ? (
          <div className="flex flex-col gap-3">
            <div className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              Choose the vault to copy into:
            </div>
            {loadingVaults ? (
              <div className="text-[12px] py-3" style={{ color: 'var(--text-muted)' }}>
                Loading your vaults…
              </div>
            ) : vaults.length === 0 ? (
              <div
                className="p-3 rounded-[5px] border text-[12px]"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
              >
                No other vaults are on your list yet. You can choose any existing TEKA vault folder.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {vaults.map((vault) => (
                  <button
                    key={vault.id}
                    type="button"
                    disabled={planning}
                    data-testid={`copy-target-vault-${vault.id}`}
                    onClick={() => void handlePickVaultPath(vault.path)}
                    className="w-full text-left p-3 rounded-[5px] border cursor-pointer transition-colors hover:bg-[var(--state-hover)] disabled:opacity-50"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      backgroundColor: 'var(--surface-app)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium">{vault.label}</span>
                      {vault.role && (
                        <span
                          className="text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 border rounded-[3px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {PROFILE_ROLE_LABELS[vault.role]}
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[11px] font-mono truncate mt-0.5"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {vault.path}
                    </div>
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between gap-2 pt-2">
              <button
                type="button"
                disabled={planning}
                data-testid="copy-to-vault-choose-folder"
                onClick={() => void handleChooseOtherFolder()}
                className="h-8 px-3 text-[12px] border rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-50"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
              >
                Choose another vault folder…
              </button>
              <button
                type="button"
                disabled={planning}
                onClick={onClose}
                className="h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                Cancel
              </button>
            </div>
            {planning && (
              <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                Checking destination vault…
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div
              className="p-3 rounded-[5px] border flex items-center justify-between gap-3"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-app)' }}
            >
              <div className="min-w-0">
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Destination
                </div>
                <div className="text-[13px] font-medium truncate">{plan.destVault.label}</div>
              </div>
              <button
                type="button"
                disabled={copying}
                onClick={() => {
                  setPlan(null);
                  setError(null);
                }}
                className="h-7 px-2.5 text-[11px] border rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
              >
                Change
              </button>
            </div>

            <div
              className="text-[12px] px-3 py-2 rounded-[5px] border"
              style={{
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
              }}
            >
              {plan.cameraOriginalsNote}
              {plan.hasCameraOriginalsInSource && (
                <span className="tabular-nums">
                  {' '}
                  ({plan.cameraOriginalsCount} found in this vault.)
                </span>
              )}
              {isKeeperRole(plan.destVault.role) && (
                <div className="mt-1">
                  Copied works keep their artist credits and stay out of your Portfolio, Website,
                  and Me.
                </div>
              )}
            </div>

            {newShots.length > 0 && (
              <section data-testid="copy-review-new" className="flex flex-col gap-2">
                <h3 className="text-[12px] font-medium m-0 tabular-nums">
                  New ({newShots.length}) · {plan.counts.filesToCopy}{' '}
                  {plan.counts.filesToCopy === 1 ? 'file' : 'files'} ·{' '}
                  {formatBytes(plan.counts.bytesToCopy)}
                </h3>
                <div className="flex flex-col gap-1.5">
                  {newShots.map((shot) => (
                    <ShotRow key={shot.shotKey} shot={shot} disabled={planning || copying} onChoose={handleChoose} />
                  ))}
                </div>
              </section>
            )}

            {alreadyThereShots.length > 0 && (
              <section data-testid="copy-review-already-there" className="flex flex-col gap-2">
                <h3 className="text-[12px] font-medium m-0 tabular-nums">
                  Already there ({alreadyThereShots.length})
                </h3>
                <div className="flex flex-col gap-1.5">
                  {alreadyThereShots.map((shot) => (
                    <ShotRow key={shot.shotKey} shot={shot} disabled={planning || copying} onChoose={handleChoose} />
                  ))}
                </div>
              </section>
            )}

            {needsDecisionShots.length > 0 && (
              <section data-testid="copy-review-needs-decision" className="flex flex-col gap-2">
                <h3 className="text-[12px] font-medium m-0 tabular-nums">
                  Needs a decision ({needsDecisionShots.length}) — skipped unless you choose
                </h3>
                <div className="flex flex-col gap-1.5">
                  {needsDecisionShots.map((shot) => (
                    <ShotRow key={shot.shotKey} shot={shot} disabled={planning || copying} onChoose={handleChoose} />
                  ))}
                </div>
              </section>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={copying}
                onClick={onClose}
                className="h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40"
                style={{ color: 'var(--text-secondary)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="copy-to-vault-confirm"
                disabled={copying || planning || plan.counts.filesToCopy === 0}
                onClick={() => void handleConfirmCopy()}
                className="h-8 px-4 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer hover:opacity-90 disabled:opacity-40 disabled:cursor-default"
                style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-fg)' }}
              >
                {copying
                  ? 'Copying…'
                  : plan.counts.newShots === 0
                    ? 'Nothing to copy'
                    : `Copy ${plan.counts.newShots} ${plan.counts.newShots === 1 ? 'shot' : 'shots'}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
