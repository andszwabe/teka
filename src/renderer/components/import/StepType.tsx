import type { ImportBranchName } from '../../../shared/import-session';

export interface StepTypeProps {
  selected: ImportBranchName | null;
  onSelect: (branch: ImportBranchName) => void;
  onConfirm: () => void;
}

const CHOICES: Array<{
  branch: ImportBranchName;
  title: string;
  subtitle: string;
  testId: string;
}> = [
  {
    branch: 'event',
    title: 'Event',
    subtitle:
      'an exhibition, a fair, a museum show — the photographs document something that happened',
    testId: 'import-type-event',
  },
  {
    branch: 'studio',
    title: 'Studio capture',
    subtitle: 'photographs of artwork, not tied to an event',
    testId: 'import-type-studio',
  },
];

/** Screen 1 (spec §3.2): two choices, keyboard 1 / 2, Enter confirms. Nothing is written here. */
export function StepType({ selected, onSelect, onConfirm }: StepTypeProps) {
  return (
    <div data-testid="import-entry" className="flex flex-col gap-6 max-w-3xl">
      <div>
        <div
          className="text-[10px] uppercase tracking-[0.08em]"
          style={{ color: 'var(--text-muted)' }}
        >
          New import
        </div>
        <h3 className="font-editorial text-[22px] font-normal m-0 mt-1">What are you importing?</h3>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {CHOICES.map((choice) => {
          const active = selected === choice.branch;
          return (
            <button
              key={choice.branch}
              type="button"
              data-testid={choice.testId}
              aria-pressed={active}
              onClick={() => onSelect(choice.branch)}
              className="text-left p-5 border cursor-pointer flex flex-col gap-2 min-h-[120px]"
              style={{
                backgroundColor: active ? 'var(--surface-panel)' : 'var(--surface-app)',
                borderColor: active ? 'var(--accent-bg)' : 'var(--border-hairline)',
                borderWidth: active ? 2 : 1,
                color: 'var(--text-primary)',
              }}
            >
              <span className="font-editorial text-[18px]">{choice.title}</span>
              <span className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                {choice.subtitle}
              </span>
              <span
                className="text-[10px] uppercase tracking-[0.06em] mt-auto"
                style={{ color: 'var(--text-muted)' }}
              >
                {choice.branch === 'event' ? 'Press 1' : 'Press 2'}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          data-testid="import-type-next"
          disabled={selected === null}
          onClick={onConfirm}
          className="h-9 px-5 text-[12px] font-medium border cursor-pointer disabled:opacity-40"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
            borderColor: 'var(--accent-bg)',
          }}
        >
          Continue
        </button>
      </div>
    </div>
  );
}
