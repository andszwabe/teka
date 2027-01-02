import React, { useEffect, useRef } from 'react';
import { ACCENT_PRESETS, accentShade, normalizeAccent } from '../../shared/accent';

export interface AccentPickerProps {
  /** `null` is the default black-and-white look. */
  value: string | null;
  onChange: (accent: string | null) => void;
  /** For a second picker, such as Portfolio's: its own heading, note and test ids. */
  label?: string;
  note?: string;
  idPrefix?: string;
  disabled?: boolean;
}

export const ACCENT_NOTE =
  'Used for the TEKA name, large titles, main buttons and progress bars. TEKA makes a colour darker or lighter where needed so it stays readable.';

const DEFAULT_SWATCH = 'linear-gradient(135deg, #111111 50%, #ffffff 50%)';

function swatchStyle(background: string, selected: boolean): React.CSSProperties {
  return {
    width: 22,
    height: 22,
    padding: 0,
    border: '1px solid rgba(128, 128, 128, 0.6)',
    borderRadius: '50%',
    background,
    cursor: 'pointer',
    outline: selected ? '2px solid currentColor' : undefined,
    outlineOffset: 2,
  };
}

/** Black and white, eight colours, or any colour of the person's own. */
export const AccentPicker: React.FC<AccentPickerProps> = ({
  value,
  onChange,
  label: heading = 'Accent colour',
  note = ACCENT_NOTE,
  idPrefix = 'accent',
  disabled,
}) => {
  const customRef = useRef<HTMLInputElement | null>(null);
  const custom = value !== null && !ACCENT_PRESETS.some((preset) => preset.value === value);

  // The native `change` comes once the system colour window is done; React's `onChange` fires for
  // every movement in it, which would write to the vault each time.
  useEffect(() => {
    const input = customRef.current;
    if (!input?.addEventListener) return undefined;
    const commit = () => {
      const picked = normalizeAccent(input.value);
      if (picked) onChange(picked);
    };
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, [onChange]);

  const swatch = (id: string, label: string, accent: string | null, background: string) => (
    <button
      key={id}
      type="button"
      className="accent-swatch"
      data-testid={`${idPrefix}-${id}`}
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-pressed={value === accent}
      onClick={() => onChange(accent)}
      style={swatchStyle(background, value === accent)}
    />
  );

  return (
    <div data-testid={`${idPrefix}-picker`} className="flex flex-col gap-2 text-[12px]">
      <span>{heading}</span>
      <div role="group" aria-label={heading} className="flex flex-wrap items-center gap-2.5">
        {swatch('default', 'Black and white', null, DEFAULT_SWATCH)}
        {ACCENT_PRESETS.map((preset) =>
          swatch(
            preset.name.toLowerCase(),
            preset.name,
            preset.value,
            accentShade(preset.value, 'light').color,
          ),
        )}
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            // Remounted so the field shows the saved colour after another choice.
            key={value ?? 'default'}
            ref={customRef}
            type="color"
            data-testid={`${idPrefix}-custom`}
            disabled={disabled}
            aria-label="Your own colour"
            defaultValue={value ?? '#808080'}
            style={{
              width: 28,
              height: 24,
              padding: 0,
              border: 0,
              background: 'transparent',
              cursor: 'pointer',
              outline: custom ? '2px solid currentColor' : undefined,
              outlineOffset: 2,
            }}
          />
          <span>Your own</span>
        </label>
      </div>
      <span className="text-[11px]" style={{ opacity: 0.75 }}>
        {note}
      </span>
    </div>
  );
};
