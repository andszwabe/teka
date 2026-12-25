import React from 'react';

export type SaveButtonState = 'idle' | 'saving' | 'saved' | 'error';

export type SaveStateEvent = 'start' | 'success' | 'error' | 'reset';

export interface SaveButtonStyleTokens {
  backgroundColor: string;
  color: string;
  borderColor: string;
}

export function transitionSaveButtonState(event: SaveStateEvent): SaveButtonState {
  switch (event) {
    case 'start':
      return 'saving';
    case 'success':
      return 'saved';
    case 'error':
      return 'error';
    case 'reset':
      return 'idle';
  }
}

export function resolveSaveButtonStyle(state: SaveButtonState): SaveButtonStyleTokens {
  if (state === 'saved') {
    return {
      backgroundColor: 'var(--btn-success-bg)',
      color: 'var(--btn-success-fg)',
      borderColor: 'var(--btn-success-bg)',
    };
  }
  return {
    backgroundColor: 'var(--accent-bg)',
    color: 'var(--accent-fg)',
    borderColor: 'var(--accent-bg)',
  };
}

export async function runConfirmedSave<T>(
  setState: (state: SaveButtonState) => void,
  action: () => Promise<T>,
  isConfirmed: (result: T) => boolean = () => true,
): Promise<T> {
  setState('saving');
  try {
    const result = await action();
    setState(isConfirmed(result) ? 'saved' : 'error');
    return result;
  } catch (err) {
    setState('error');
    throw err;
  }
}

export interface SaveButtonProps {
  state: SaveButtonState;
  label: string;
  savingLabel?: string;
  savedLabel?: string;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  className?: string;
  style?: React.CSSProperties;
  'data-testid'?: string;
  'aria-label'?: string;
  title?: string;
}

/**
 * Shared save action button whose surface turns green only when a save
 * operation has confirmed completion (`state === 'saved'`).
 */
export const SaveButton: React.FC<SaveButtonProps> = ({
  state,
  label,
  savingLabel,
  savedLabel,
  type = 'submit',
  disabled,
  onClick,
  className,
  style,
  'data-testid': testId,
  'aria-label': ariaLabel,
  title,
}) => {
  const displayLabel =
    state === 'saving'
      ? (savingLabel ?? label)
      : state === 'saved'
        ? (savedLabel ?? label)
        : label;

  return (
    <button
      type={type}
      data-testid={testId}
      data-save-state={state}
      disabled={Boolean(disabled) || state === 'saving'}
      aria-busy={state === 'saving' ? 'true' : undefined}
      aria-label={ariaLabel}
      title={title}
      onClick={onClick}
      className={
        className ??
        'h-8 px-4 text-[12px] font-medium border cursor-pointer disabled:opacity-50'
      }
      style={{
        ...style,
        ...resolveSaveButtonStyle(state),
      }}
    >
      {displayLabel}
    </button>
  );
};
