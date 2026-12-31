import React from 'react';
import {
  findPortfolioFont,
  PORTFOLIO_FONTS,
  PORTFOLIO_THEMES,
  resolveThemeChoice,
  type AddedFont,
  type ThemeChoiceSettings,
} from '../../shared/portfolio-themes';
import { AddedFonts } from './AddedFonts';
import { ThemePreview, type ThemeSample } from './ThemePreview';

interface Props {
  master: ThemeChoiceSettings;
  /** Given on a version; absent on Master. */
  version?: ThemeChoiceSettings;
  readOnly: boolean;
  /** `undefined` removes a choice so that it is inherited again. */
  onChange: (patch: ThemeChoiceSettings) => void;
  addedFonts?: readonly AddedFont[];
  onFontsChanged?: () => void;
  /** The person's own work for the cards. Without it they show sample words. */
  sample?: ThemeSample | null;
}

const stack = (id: string): string => {
  const font = findPortfolioFont(id)!;
  return `'${font.name}', ${font.generic}`;
};

const FONT_ROLES = [
  ['titleFont', 'Title font'],
  ['bodyFont', 'Body font'],
] as const;

/** Theme cards and the two font choices, for Master and for a version. */
export const ThemePicker: React.FC<Props> = ({
  master,
  version,
  readOnly,
  onChange,
  addedFonts = [],
  onFontsChanged = () => undefined,
  sample,
}) => {
  const own = version ?? master;
  const current = resolveThemeChoice(master, version, addedFonts);
  const usable = addedFonts.filter((font) => !font.missing);
  const option = (font: { id: string; name: string }) => (
    <option key={font.id} value={font.id}>
      {font.name}
    </option>
  );
  const id = version ? 'portfolio-version' : 'portfolio';
  const hasOwn = [version?.theme, version?.titleFont, version?.bodyFont].some((v) => v !== undefined);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-[13px]">
        <span style={{ color: 'var(--text-secondary)' }}>Theme</span>
        {hasOwn && (
          <button
            type="button"
            data-testid={`${id}-theme-reset`}
            className="text-[11px] underline-offset-2 hover:underline"
            style={{ color: 'var(--text-muted)' }}
            disabled={readOnly}
            onClick={() => onChange({ theme: undefined, titleFont: undefined, bodyFont: undefined })}
          >
            • Use Master’s theme
          </button>
        )}
      </div>
      <div role="group" aria-label="Theme" className="flex flex-wrap gap-2">
        {PORTFOLIO_THEMES.map((theme) => {
          const selected = theme.id === current.theme.id;
          return (
            <button
              key={theme.id}
              type="button"
              data-testid={`${id}-theme-${theme.id}`}
              aria-pressed={selected}
              disabled={readOnly}
              // Picking a theme takes its fonts, as in most slide tools.
              onClick={() => onChange({ theme: theme.id, titleFont: undefined, bodyFont: undefined })}
              className="flex flex-col items-center gap-1 text-[11px]"
            >
              {sample ? (
                <span
                  aria-hidden="true"
                  className="flex flex-col gap-px rounded-[5px] border overflow-hidden"
                  style={{
                    backgroundColor: 'var(--border-strong)',
                    borderColor: selected ? 'var(--text-primary)' : 'var(--border-strong)',
                    borderWidth: selected ? 2 : 1,
                  }}
                >
                  <ThemePreview theme={theme} sample={sample} />
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="flex flex-col justify-center w-24 h-14 px-2 text-left rounded-[5px] border"
                  style={{
                    backgroundColor: theme.background,
                    color: '#111111',
                    borderColor: selected ? 'var(--text-primary)' : 'var(--border-strong)',
                    borderWidth: selected ? 2 : 1,
                  }}
                >
                  <span className="text-[15px] leading-tight" style={{ fontFamily: stack(theme.titleFont) }}>
                    Title
                  </span>
                  <span className="text-[10px] leading-tight" style={{ fontFamily: stack(theme.bodyFont) }}>
                    Body text
                  </span>
                </span>
              )}
              {theme.name}
            </button>
          );
        })}
      </div>
      {FONT_ROLES.map(([key, label]) => {
        // What applies when this level names no font of its own.
        const inherited = resolveThemeChoice(
          version ? master : { ...master, [key]: undefined },
          version ? { ...version, [key]: undefined } : undefined,
          addedFonts,
        )[key];
        const chosen = findPortfolioFont(own[key], addedFonts)?.id ?? '';
        // A version without a theme of its own also takes the font Master chose.
        const fromMaster =
          version !== undefined &&
          version.theme === undefined &&
          findPortfolioFont(master[key], addedFonts) !== undefined;
        return (
          <label key={key} className="flex items-center gap-3 text-[13px] min-h-[28px]">
            <span className="w-44 shrink-0" style={{ color: 'var(--text-secondary)' }}>
              {label}
            </span>
            <select
              aria-label={label}
              data-testid={`${id}-${key}`}
              className="bg-transparent text-[13px] rounded-[5px] hover:bg-[var(--state-hover)] py-0.5"
              disabled={readOnly}
              value={chosen}
              onChange={(e) => onChange({ [key]: e.target.value || undefined })}
            >
              <option value="">{`From ${fromMaster ? 'Master' : 'theme'} (${findPortfolioFont(inherited, addedFonts)!.name})`}</option>
              {usable.length === 0 ? (
                PORTFOLIO_FONTS.map(option)
              ) : (
                <>
                  <optgroup label="TEKA fonts">{PORTFOLIO_FONTS.map(option)}</optgroup>
                  <optgroup label="Added fonts">{usable.map(option)}</optgroup>
                </>
              )}
            </select>
          </label>
        );
      })}
      <AddedFonts
        fonts={addedFonts}
        inUse={[current.titleFont, current.bodyFont]}
        onChanged={onFontsChanged}
      />
      {current.problems.map((problem) => (
        <p key={problem} role="alert" className="text-[11px]" style={{ color: 'var(--alert-error)' }}>
          {problem}
        </p>
      ))}
    </div>
  );
};
