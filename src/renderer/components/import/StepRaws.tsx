import { useEffect } from 'react';
import type { RawsDecisionName } from '../../../shared/import-session';

export interface StepRawsProps {
  /** The delivery's camera originals, `{ '.cr3': 2 }` — the probe's own histogram. */
  rawsByExtension: Record<string, number>;
  /** Absolute `<session>/raw/` and `<session>/edited/`, so the screen names the real folders. */
  rawDir: string;
  editedDir: string;
  selected: RawsDecisionName | null;
  onSelect: (decision: RawsDecisionName) => void;
  onConfirm: () => void;
  onBack: () => void;
  busy: boolean;
  error: string | null;
}

function extensionLabels(rawsByExtension: Record<string, number>): string[] {
  return Object.keys(rawsByExtension).map((extension) =>
    extension.replace(/^\./, '').toUpperCase(),
  );
}

function originalsSentence(rawsByExtension: Record<string, number>): string {
  const count = Object.values(rawsByExtension).reduce((sum, value) => sum + value, 0);
  const noun = count === 1 ? 'camera original' : 'camera originals';
  const extensions = extensionLabels(rawsByExtension).join(', ');
  return `This import contains ${count} ${noun} (${extensions}).`;
}

/**
 * Screen 4 (spec §4). The copy is quoted verbatim from the design spec; only the counts, the
 * extensions and the two session paths are filled in. The screen exists only when the probe found
 * a camera original, and it never offers a third way to handle them.
 */
export function StepRaws({
  rawsByExtension,
  rawDir,
  editedDir,
  selected,
  onSelect,
  onConfirm,
  onBack,
  busy,
  error,
}: StepRawsProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === '1') {
        event.preventDefault();
        onSelect('edit-first');
      } else if (event.key === '2') {
        event.preventDefault();
        onSelect('pre-edited');
      } else if (event.key === 'Enter' && selected) {
        event.preventDefault();
        onConfirm();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onConfirm, onSelect, selected]);

  const choiceClass =
    'w-full text-left border p-3 flex gap-3 items-start cursor-pointer bg-[var(--surface-app)]';

  return (
    <div data-testid="import-raws-screen" className="flex flex-col gap-5 max-w-2xl">
      <div>
        <div
          className="text-[10px] uppercase tracking-[0.08em]"
          style={{ color: 'var(--text-muted)' }}
        >
          Camera originals
        </div>
        <h3 className="font-editorial text-[22px] font-normal m-0 mt-1">
          What about the camera originals?
        </h3>
      </div>

      <p
        data-testid="import-raws-intro"
        className="m-0 text-[12px] whitespace-pre-line"
        style={{ color: 'var(--text-secondary)' }}
      >
        {`${originalsSentence(rawsByExtension)}\nTEKA never edits, renames or archives a camera original. It keeps them exactly as they are.`}
      </p>

      <button
        type="button"
        role="radio"
        aria-checked={selected === 'edit-first'}
        data-testid="import-raws-edit-first"
        disabled={busy}
        onClick={() => onSelect('edit-first')}
        className={choiceClass}
        style={{
          borderColor:
            selected === 'edit-first' ? 'var(--accent-bg)' : 'var(--border-hairline)',
        }}
      >
        <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
          ({selected === 'edit-first' ? '•' : ' '})
        </span>
        <span className="flex flex-col gap-1">
          <span className="text-[13px]">I need to edit them first</span>
          <span
            className="text-[12px] whitespace-pre-line"
            style={{ color: 'var(--text-secondary)' }}
          >
            {`They are copied to  ${rawDir}  untouched. TEKA opens that folder, you export from your editor\ninto  ${editedDir} , and you press Resume when the export is done.`}
          </span>
        </span>
      </button>

      <button
        type="button"
        role="radio"
        aria-checked={selected === 'pre-edited'}
        data-testid="import-raws-pre-edited"
        disabled={busy}
        onClick={() => onSelect('pre-edited')}
        className={choiceClass}
        style={{
          borderColor:
            selected === 'pre-edited' ? 'var(--accent-bg)' : 'var(--border-hairline)',
        }}
      >
        <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
          ({selected === 'pre-edited' ? '•' : ' '})
        </span>
        <span className="flex flex-col gap-1">
          <span className="text-[13px]">They are already edited — these originals just came along</span>
          <span
            className="text-[12px] whitespace-pre-line"
            style={{ color: 'var(--text-secondary)' }}
          >
            {'They are copied to  raw/  and kept out of everything else. The images you already exported are\nwhat gets classified and archived.'}
          </span>
        </span>
      </button>

      {error && (
        <div
          data-testid="import-raws-error"
          className="p-2.5 border text-[12px]"
          style={{
            color: 'var(--alert-error)',
            borderColor: 'var(--alert-error)',
            backgroundColor: 'var(--surface-panel)',
          }}
        >
          {error}
        </div>
      )}

      <div className="flex justify-between">
        <button
          type="button"
          data-testid="import-back"
          disabled={busy}
          onClick={onBack}
          className="h-9 px-4 text-[12px] border cursor-pointer disabled:opacity-40"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
        >
          Back
        </button>
        <button
          type="button"
          data-testid="import-raws-confirm"
          disabled={busy || !selected}
          onClick={onConfirm}
          className="h-9 px-5 text-[12px] font-medium border cursor-pointer disabled:opacity-40"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
            borderColor: 'var(--accent-bg)',
          }}
        >
          Next
        </button>
      </div>
    </div>
  );
}
