import React, { useState } from 'react';
import type { PortfolioReply } from '../../shared/ipc';
import type { AddedFont, AddFontsResult } from '../../shared/portfolio-themes';
import { failureMessage } from './shell/model';

interface Props {
  fonts: readonly AddedFont[];
  /** Ids this portfolio uses now, so removing one can say so. */
  inUse: readonly string[];
  /** Reads the fonts and the preview again. */
  onChanged: () => void;
}

const link = 'text-[11px] underline-offset-2 hover:underline';
const button = 'text-[13px] rounded-[5px] border border-[var(--border-strong)] px-2 py-0.5 hover:bg-[var(--state-hover)]';

const resultText = ({ added, already }: AddFontsResult): string =>
  [
    added.length > 0 ? `Added ${added.join(', ')}. Choose it above to use it.` : '',
    already.length > 0 ? `${already.join(', ')} was already added.` : '',
  ]
    .filter(Boolean)
    .join(' ');

/** Adds fonts on this computer and removes them. They never go into the vault or a website kit. */
export const AddedFonts: React.FC<Props> = ({ fonts, inUse, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [families, setFamilies] = useState<string[] | null>(null);
  const [family, setFamily] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);

  const run = async <T,>(job: () => Promise<PortfolioReply<T>>, done: (data: T) => void) => {
    setBusy(true);
    setMessage('');
    setProblems([]);
    try {
      const reply = await job();
      if (reply.ok) done(reply.data);
      else setProblems([failureMessage(reply)]);
    } catch {
      setProblems([failureMessage({ code: 'IO_ERROR' })]);
    }
    setBusy(false);
  };

  const added = (result: AddFontsResult | null) => {
    if (!result) return;
    setMessage(resultText(result));
    setProblems(result.problems);
    if (result.added.length > 0) onChanged();
  };

  const fromComputer = () =>
    void run(
      () => window.teka.portfolioListComputerFonts(),
      (list) => {
        setFamilies(list);
        setFamily(list[0] ?? '');
        if (list.length === 0) {
          setMessage('TEKA could not list the fonts on this computer. Use “From a file” instead.');
        }
      },
    );

  return (
    <div className="flex flex-col gap-1 text-[13px]">
      {fonts.length > 0 && (
        <ul aria-label="Added fonts" className="flex flex-col gap-0.5">
          {fonts.map((font) => (
            <li key={font.id} className="flex flex-wrap items-center gap-2">
              <span>{font.name}</span>
              {font.missing && (
                <span className="text-[11px]" style={{ color: 'var(--alert-error)' }}>
                  Its file is missing. Add the font again.
                </span>
              )}
              {removing === font.id ? (
                <>
                  <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {inUse.includes(font.id) ? 'This portfolio uses it. ' : ''}
                    Portfolios that use it will show their theme’s font instead.
                  </span>
                  <button
                    type="button"
                    className={link}
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => window.teka.portfolioRemoveFont(font.id),
                        () => {
                          setRemoving(null);
                          setMessage(`Removed ${font.name}.`);
                          onChanged();
                        },
                      )
                    }
                  >
                    Remove {font.name}
                  </button>
                  <button type="button" className={link} onClick={() => setRemoving(null)}>
                    Keep it
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={link}
                  aria-label={`Remove ${font.name}`}
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => setRemoving(font.id)}
                >
                  • Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} aria-expanded={open} onClick={() => setOpen(!open)}>
          Add font
        </button>
        {open && (
          <>
            <button type="button" className={button} disabled={busy} onClick={fromComputer}>
              From this computer
            </button>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => void run(() => window.teka.portfolioAddFontFiles(), added)}
            >
              From a file
            </button>
          </>
        )}
      </div>
      {open && families && families.length > 0 && (
        <div className="flex items-center gap-2">
          <select
            aria-label="Font on this computer"
            className="bg-transparent text-[13px] rounded-[5px] hover:bg-[var(--state-hover)] py-0.5 max-w-[16rem]"
            value={family}
            onChange={(e) => setFamily(e.target.value)}
          >
            {families.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={button}
            disabled={busy || !family}
            onClick={() => void run(() => window.teka.portfolioAddComputerFont(family), added)}
          >
            Add
          </button>
        </div>
      )}
      <p role="status" className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
        {busy ? 'Working…' : message}
      </p>
      {problems.map((problem) => (
        <p key={problem} role="alert" className="text-[11px]" style={{ color: 'var(--alert-error)' }}>
          {problem}
        </p>
      ))}
    </div>
  );
};
