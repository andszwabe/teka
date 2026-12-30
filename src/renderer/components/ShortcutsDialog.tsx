import React, { useEffect, useRef, useState } from 'react';
import { getRegisteredModes, type ModeDefinition } from '../modes';

export interface ShortcutGroup {
  title: string;
  keys: ReadonlyArray<readonly [keys: string, what: string]>;
}

const OTHER_SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'Browse',
    keys: [
      ['Ctrl + Tab / Ctrl + Shift + Tab', 'Next or previous tab (Artworks, Events, Venues, People)'],
      ['Ctrl + 1 … Ctrl + 4', 'Artworks, Events, Venues or People'],
      ['← → ↑ ↓', 'Go to another artwork, event or photo'],
      ['Enter', 'Open it'],
      ['Space', 'Show the photo large'],
      ['F', 'Show the photo large'],
      ['Shift + ← → ↑ ↓', 'Move an image within its artwork'],
      ['Ctrl + E', 'Export'],
      ['Ctrl + =', 'Bigger pictures'],
      ['Ctrl + −', 'Smaller pictures'],
      ['Ctrl + 0', 'Usual picture size'],
    ],
  },
  {
    title: 'Large photo',
    keys: [
      ['← →', 'Previous or next photo'],
      ['Esc, Space or F', 'Close'],
    ],
  },
  {
    title: 'Details and Settings',
    keys: [
      ['Ctrl + S', 'Save'],
      ['Enter', 'Save, or add what you typed to a list'],
      ['Ctrl + Z', 'Undo the last save'],
      ['Ctrl + Shift + Z', 'Redo it'],
    ],
  },
  {
    title: 'Import: before the shots',
    keys: [
      ['1 or 2', 'Pick the first or second choice'],
      ['Enter', 'Continue'],
      ['Esc', 'Back'],
    ],
  },
  {
    title: 'Import: working through the shots',
    keys: [
      ['Ctrl + Enter', 'Continue to the next step'],
      ['← → ↑ ↓ or J K', 'Previous or next shot'],
      ['Ctrl + Tab', 'Next shot, also while typing'],
      ['Ctrl + Shift + Tab', 'Previous shot, also while typing'],
      ['+ − 0', 'Zoom the photo in, out, or back to fit'],
    ],
  },
  {
    title: 'Import: Classify',
    keys: [
      ['1', 'This shot is an Artwork'],
      ['2', 'This shot is a View (not in a studio import)'],
      ['3', 'This shot is Other'],
      ['X', 'Reject; it is not added to your vault'],
      ['A', 'All remaining shots are Artwork'],
      ['M', 'Swap the master'],
      ['S', 'Split this shot into two'],
      ['Ctrl + Z', 'Take back the last classification'],
      ['Ctrl + Shift + Z', 'Do it again'],
    ],
  },
  {
    title: 'Import: Describe',
    keys: [
      ['Ctrl + Shift + A', 'Apply the field you just changed to all other shots'],
      ['Ctrl + Z', 'Take that back'],
      ['Ctrl + Shift + Z', 'Do it again'],
    ],
  },
];

function buildModeShortcutKeys(
  modes: readonly ModeDefinition[],
): ReadonlyArray<readonly [keys: string, what: string]> {
  const ordered = [...modes].sort((a, b) => {
    const rank = (id: string) => (id === 'browse' ? 0 : id === 'ingest' ? 1 : 2);
    return rank(a.id) - rank(b.id);
  });
  return ordered.map((mode) => [`Ctrl + ${mode.shortcut.toUpperCase()}`, mode.label] as const);
}

/** Builds the shortcut reference groups from the currently registered modes. */
export function getShortcutGroups(
  modes: readonly ModeDefinition[] = getRegisteredModes(),
): readonly ShortcutGroup[] {
  return [
    {
      title: 'Everywhere',
      keys: [
        ['?', 'Show these shortcuts'],
        ...buildModeShortcutKeys(modes),
        ['Ctrl + K', 'Search'],
        ['Ctrl + ,', 'Settings'],
        ['Alt + ← →', 'Back and forward'],
        ['Esc', 'Leave a field, or close a window'],
      ],
    },
    ...OTHER_SHORTCUT_GROUPS,
  ];
}

/** Every keyboard shortcut TEKA has. A shortcut that is added, changed or removed is changed here too. */
export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = getShortcutGroups();

export interface ShortcutsDialogProps {
  onClose: () => void;
  modes?: readonly ModeDefinition[];
}

export const ShortcutsDialog: React.FC<ShortcutsDialogProps> = ({ onClose, modes }) => {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const groups = getShortcutGroups(modes);

  // Read while rendering: by the time an effect runs, Close already has the focus.
  const [focusedBefore] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => focusedBefore?.focus?.(), [focusedBefore]);

  // Only this window reacts to keys while it is open. Tab, Enter and scrolling still work by themselves.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.key !== 'Escape' && event.key !== '?') return;
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div
      data-testid="shortcuts-backdrop"
      className="fixed inset-0 z-[70] flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        data-testid="shortcuts-dialog"
        className="w-full max-w-3xl max-h-[86vh] border rounded-[8px] shadow-lg flex flex-col"
        style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-strong)' }}
      >
        <div className="px-6 pt-5 pb-3 flex items-center justify-between gap-3 shrink-0">
          <h2 id="shortcuts-title" className="font-editorial text-[20px] font-normal m-0">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            autoFocus
            data-testid="shortcuts-close"
            onClick={onClose}
            className="h-7 px-2.5 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer shrink-0 transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            Close
          </button>
        </div>
        <div className="px-6 py-2 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5 text-[12px]">
          {groups.map((group) => (
            <section key={group.title} className="flex flex-col gap-1.5">
              <h3
                className="text-[10px] uppercase tracking-[0.08em] font-normal m-0"
                style={{ color: 'var(--text-muted)' }}
              >
                {group.title}
              </h3>
              <dl className="m-0 grid grid-cols-[minmax(90px,auto)_1fr] gap-x-3 gap-y-1">
                {group.keys.map(([keys, what]) => (
                  <React.Fragment key={`${keys} ${what}`}>
                    <dt className="tabular-nums">{keys}</dt>
                    <dd className="m-0" style={{ color: 'var(--text-secondary)' }}>
                      {what}
                    </dd>
                  </React.Fragment>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p
          className="px-6 pt-2 pb-5 text-[11px] m-0 shrink-0"
          style={{ color: 'var(--text-muted)' }}
        >
          On a Mac you can press Cmd instead of Ctrl, except with Tab.
        </p>
      </div>
    </div>
  );
};
