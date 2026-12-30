import type { SessionWideField } from '../../../shared/ingest-draft';

export interface SessionWideOffer {
  field: SessionWideField;
  /** Shots that hold another value and can still be changed. */
  otherCount: number;
  /** Set once the value was repeated: how many shots took it. */
  appliedCount?: number;
  /** Ctrl+Shift+A applies this one: it is the field changed last. */
  shortcut?: boolean;
  /** The change was the last one made to the other shots, so it can be taken back. */
  canUndo?: boolean;
}

export interface SessionWideChoiceProps {
  field: SessionWideField;
  offers: readonly SessionWideOffer[];
  onThisShot?: (field: SessionWideField) => void;
  onAllOtherShots?: (field: SessionWideField) => void;
  onUndo?: () => void;
}

/** Shown under a field after the user changed it. Until a button is pressed only this shot changed. */
export const SessionWideChoice: React.FC<SessionWideChoiceProps> = ({
  field,
  offers,
  onThisShot,
  onAllOtherShots,
  onUndo,
}) => {
  const offer = offers.find((entry) => entry.field === field);
  if (!offer) return null;
  if (offer.appliedCount !== undefined) {
    return (
      <div className="flex items-center gap-2 text-[10px]">
        <span
          role="status"
          data-testid={`session-wide-applied-${field}`}
          style={{ color: 'var(--text-secondary)' }}
        >
          Applied to {offer.appliedCount} other shot{offer.appliedCount === 1 ? '' : 's'}.
        </span>
        {offer.canUndo && onUndo && (
          <button
            type="button"
            data-testid={`session-wide-undo-${field}`}
            title="Undo (Ctrl+Z)"
            onClick={onUndo}
            className="h-5 px-1.5 border-0 rounded-[5px] bg-transparent font-medium cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            style={{ color: 'var(--text-primary)' }}
          >
            Undo
          </button>
        )}
      </div>
    );
  }
  if (offer.otherCount === 0) return null;
  return (
    <div
      role="group"
      aria-label="Which shots to change"
      data-testid={`session-wide-${field}`}
      className="pt-1 flex flex-col gap-1 text-[11px]"
    >
      <span style={{ color: 'var(--text-secondary)' }}>Changed for this shot only. Apply to:</span>
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          data-testid="session-wide-this"
          onClick={() => onThisShot?.(field)}
          className="h-6 px-2 -ml-2 border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          This shot
        </button>
        <button
          type="button"
          data-testid="session-wide-all"
          title="Change this field for all other shots in this import session"
          onClick={() => onAllOtherShots?.(field)}
          className="h-6 px-2 border-0 rounded-[5px] bg-transparent font-medium cursor-pointer transition-colors hover:bg-[var(--state-hover)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
          style={{ color: 'var(--text-primary)' }}
        >
          All other shots ({offer.otherCount})
        </button>
        {offer.shortcut && (
          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            Ctrl+Shift+A
          </span>
        )}
      </div>
    </div>
  );
};
