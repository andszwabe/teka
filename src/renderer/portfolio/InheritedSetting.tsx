import React from 'react';

interface Props {
  /** Used for test ids. */
  id: string;
  label: string;
  /** True when this level has its own value; otherwise the value is inherited. */
  own: boolean;
  /** Where an inherited value comes from, for example "Master". */
  from: string;
  disabled: boolean;
  onReset: () => void;
  children: React.ReactNode;
}

/** One setting that can be inherited: muted with its source, or marked with a dot and Reset. */
export const InheritedSetting: React.FC<Props> = ({
  id,
  label,
  own,
  from,
  disabled,
  onReset,
  children,
}) => (
  <div data-testid={`portfolio-inherited-${id}`} className="flex flex-col gap-0.5 text-[13px]">
    <div className="flex items-baseline justify-between gap-2">
      <span className="min-w-0" style={{ color: 'var(--text-secondary)' }}>{label}</span>
      {own ? (
        <button
          type="button"
          data-testid={`portfolio-version-reset-${id}`}
          aria-label={`Reset ${label.toLowerCase()}`}
          className="text-[11px] shrink-0 whitespace-nowrap underline-offset-2 hover:underline"
          disabled={disabled}
          onClick={onReset}
        >
          • Reset
        </button>
      ) : (
        <span className="text-[11px] shrink-0 whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
          From {from}
        </span>
      )}
    </div>
    <div style={{ color: own ? 'var(--text-primary)' : 'var(--text-muted)' }}>{children}</div>
  </div>
);
