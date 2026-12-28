import type { SessionWideField } from '../../../shared/ingest-draft';

export interface SessionWideOffer {
  field: SessionWideField;
  /** Shots that hold another value and can still be changed. */
  otherCount: number;
  /** Set once the value was repeated: how many shots took it. */
  appliedCount?: number;
}

export interface SessionWideChoiceProps {
  field: SessionWideField;
  offers: readonly SessionWideOffer[];
  onThisShot?: (field: SessionWideField) => void;
  onAllOtherShots?: (field: SessionWideField) => void;
}

/** Shown under a field after the user changed it. Until a button is pressed only this shot changed. */
export const SessionWideChoice: React.FC<SessionWideChoiceProps> = ({
  field,
  offers,
  onThisShot,
  onAllOtherShots,
}) => {
  const offer = offers.find((entry) => entry.field === field);
  if (!offer) return null;
  if (offer.appliedCount !== undefined) {
    return (
      <span
        role="status"
        data-testid={`session-wide-applied-${field}`}
        className="text-[10px]"
        style={{ color: 'var(--text-secondary)' }}
      >
        Applied to {offer.appliedCount} other shot{offer.appliedCount === 1 ? '' : 's'}.
      </span>
    );
  }
  if (offer.otherCount === 0) return null;
  return (
    <div
      role="group"
      aria-label="Which shots to change"
      data-testid={`session-wide-${field}`}
      className="border px-2 py-1.5 flex flex-col gap-1.5 text-[11px]"
      style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-app)' }}
    >
      <span style={{ color: 'var(--text-secondary)' }}>Changed for this shot only. Apply to:</span>
      <div className="flex gap-1.5">
        <button
          type="button"
          data-testid="session-wide-this"
          onClick={() => onThisShot?.(field)}
          className="h-6 px-2 border cursor-pointer"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          This shot
        </button>
        <button
          type="button"
          data-testid="session-wide-all"
          title="Change this field for all other shots in this import session"
          onClick={() => onAllOtherShots?.(field)}
          className="h-6 px-2 border cursor-pointer"
          style={{ borderColor: 'var(--border-strong)' }}
        >
          All other shots ({offer.otherCount})
        </button>
      </div>
    </div>
  );
};
