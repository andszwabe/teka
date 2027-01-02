import React from 'react';
import {
  PORTFOLIO_ACCENT_NONE,
  PORTFOLIO_ACCENT_TEKA,
} from '../../shared/accent';
import { AccentPicker } from '../components/AccentPicker';

interface Props {
  /** `teka`, `none` or `#rrggbb`. */
  value: string;
  onChange: (accent: string) => void;
  disabled: boolean;
  idPrefix: string;
}

/** Follow TEKA's accent colour, or give the portfolio its own (black and white included). */
export const TitleColourField: React.FC<Props> = ({ value, onChange, disabled, idPrefix }) => {
  const follows = value === PORTFOLIO_ACCENT_TEKA;
  return (
    <div className="flex flex-col gap-1.5 py-0.5">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          data-testid={`${idPrefix}-follow`}
          disabled={disabled}
          checked={follows}
          onChange={(e) =>
            onChange(e.target.checked ? PORTFOLIO_ACCENT_TEKA : PORTFOLIO_ACCENT_NONE)
          }
        />
        Same as TEKA
      </label>
      {!follows && (
        <AccentPicker
          label="Portfolio colour"
          note="Used for the title on the first slide only. TEKA makes it darker or lighter where needed so it stays readable."
          idPrefix={idPrefix}
          disabled={disabled}
          value={value === PORTFOLIO_ACCENT_NONE ? null : value}
          onChange={(accent) => onChange(accent ?? PORTFOLIO_ACCENT_NONE)}
        />
      )}
    </div>
  );
};
