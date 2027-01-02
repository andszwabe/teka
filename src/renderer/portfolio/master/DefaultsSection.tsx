import React from 'react';
import type { PortfolioLayoutRole, PortfolioSettingsOverride } from '../../../shared/ipc';
import { resolveThemeChoice } from '../../../shared/portfolio-themes';
import type { PortfolioController } from '../shell/usePortfolio';
import { ThemePicker } from '../ThemePicker';
import { themeSample } from '../ThemePreview';
import { TitleColourField } from '../TitleColourField';
import { withThemeChoice } from '../version/model';

/** Only settings the engine accepts on Master. Slide layout and variant belong to slides. */
type Key = Exclude<keyof PortfolioSettingsOverride, 'layouts'>;

const SELECTS: ReadonlyArray<{
  key: Key;
  label: string;
  initial: string;
  options: ReadonlyArray<readonly [string, string]>;
}> = [
  { key: 'pageFormat', label: 'Page format', initial: '16:9', options: [['16:9', '16:9'], ['a4-landscape', 'A4 landscape']] },
  {
    key: 'maxPhotosPerWork',
    label: 'Most photos per work',
    initial: '4',
    options: Array.from({ length: 12 }, (_, i) => [String(i + 1), String(i + 1)] as const),
  },
  { key: 'pairPhotos', label: 'Two photos on a page', initial: 'auto', options: [['auto', 'When they fit'], ['never', 'Never']] },
  {
    key: 'textSource',
    label: 'Take text from',
    initial: 'auto',
    options: [['auto', 'Photo first, then work'], ['photo', 'Photo only'], ['artwork', 'Work only']],
  },
  { key: 'imageFit', label: 'Photo fit', initial: 'contain', options: [['contain', 'Show the whole photo'], ['cover', 'Fill the space (crops)']] },
];

const TOGGLES = [
  ['showTitle', 'Show titles'],
  ['showDescription', 'Show descriptions'],
  ['showCaption', 'Show captions'],
] as const;

const COLOURS = [
  ['#FFFFFF', 'White'],
  ['#F7F6F3', 'Off-white'],
  ['#D9D9D9', 'Grey'],
  ['#111111', 'Black'],
] as const;

const ROLES: ReadonlyArray<readonly [PortfolioLayoutRole, string]> = [
  ['opener', 'Text and photo layout'],
  ['pair', 'Two photos layout'],
  ['wide', 'Wide photo layout'],
];

const link = 'text-[11px] underline-offset-2 hover:underline';

export const DefaultsSection: React.FC<{ portfolio: PortfolioController }> = ({ portfolio }) => {
  const { data } = portfolio;
  if (!data) return null;
  const settings = data.master.data.settings;
  const readOnly = data.master.readOnly;

  const set = (key: keyof PortfolioSettingsOverride, value: unknown) =>
    void portfolio.saveMaster((m) => {
      const next: Record<string, unknown> = { ...m.settings };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return { ...m, settings: next as PortfolioSettingsOverride };
    });

  const row = (
    key: keyof PortfolioSettingsOverride,
    label: string,
    control: React.ReactNode,
  ) => (
    <div key={key} className="flex items-center gap-3 text-[13px] min-h-[28px]">
      <span className="w-44 shrink-0" style={{ color: 'var(--text-secondary)' }}>
        {label}
      </span>
      {control}
      {settings[key] !== undefined && (
        <button
          type="button"
          data-testid={`portfolio-reset-${key}`}
          aria-label={`Reset ${label.toLowerCase()}`}
          className={link}
          disabled={readOnly}
          style={{ color: 'var(--text-muted)' }}
          onClick={() => set(key, undefined)}
        >
          • Reset
        </button>
      )}
    </div>
  );

  const select = 'bg-transparent text-[13px] rounded-[5px] hover:bg-[var(--state-hover)] py-0.5';
  const background = settings.background ?? resolveThemeChoice(settings).theme.background;

  return (
    <section aria-label="Defaults" className="flex flex-col gap-1">
      <h2 className="text-[15px] font-medium">Defaults</h2>
      <p className="text-[11px] pb-1" style={{ color: 'var(--text-muted)' }}>
        Every version starts from these.
      </p>
      <div className="pb-2">
        <ThemePicker
          master={settings}
          readOnly={readOnly}
          onChange={(patch) => void portfolio.saveMaster((m) => withThemeChoice(m, patch))}
          addedFonts={data.addedFonts}
          onFontsChanged={() => void portfolio.reload()}
          sample={themeSample({
            snapshot: data.snapshot,
            master: data.master.data,
            order: portfolio.order,
          })}
        />
      </div>
      {/* No Reset here: a Master with nothing stored means no colour, which the field shows. */}
      <div className="flex items-start gap-3 text-[13px] min-h-[28px]">
        <span className="w-44 shrink-0 py-0.5" style={{ color: 'var(--text-secondary)' }}>
          Title colour
        </span>
        <TitleColourField
          idPrefix="portfolio-accent"
          disabled={readOnly}
          value={settings.accent ?? 'none'}
          onChange={(accent) => set('accent', accent)}
        />
      </div>
      {SELECTS.map((item) =>
        row(
          item.key,
          item.label,
          <select
            aria-label={item.label}
            data-testid={`portfolio-setting-${item.key}`}
            className={select}
            disabled={readOnly}
            value={String(settings[item.key] ?? item.initial)}
            onChange={(e) =>
              set(
                item.key,
                item.key === 'maxPhotosPerWork' ? Number(e.target.value) : e.target.value,
              )
            }
          >
            {item.options.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>,
        ),
      )}
      {row(
        'background',
        'Background',
        <div role="group" aria-label="Background colour" className="flex items-center gap-2">
          {COLOURS.map(([value, name]) => (
            <button
              key={value}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={background.toUpperCase() === value}
              data-testid={`portfolio-background-${value.slice(1)}`}
              disabled={readOnly}
              onClick={() => set('background', value)}
              className="w-5 h-5 rounded-full border border-[var(--border-strong)] teka-portfolio-swatch"
              style={{ backgroundColor: value }}
            />
          ))}
          <input
            type="color"
            aria-label="Custom background colour"
            data-testid="portfolio-background-custom"
            disabled={readOnly}
            // The colour box only takes the long form.
            value={background.length === 7 ? background : '#ffffff'}
            onChange={(e) => set('background', e.target.value.toUpperCase())}
            className="w-6 h-6 bg-transparent"
          />
        </div>,
      )}
      {TOGGLES.map(([key, label]) =>
        row(
          key,
          label,
          <input
            type="checkbox"
            aria-label={label}
            data-testid={`portfolio-setting-${key}`}
            disabled={readOnly}
            checked={settings[key] ?? true}
            onChange={(e) => set(key, e.target.checked)}
          />,
        ),
      )}
      {ROLES.map(([role, label]) => {
        const options = data.layouts.filter((l) => l.role === role && l.valid);
        if (options.length < 2) return null;
        return (
          <label key={role} className="flex items-center gap-3 text-[13px] min-h-[28px]">
            <span className="w-44 shrink-0" style={{ color: 'var(--text-secondary)' }}>
              {label}
            </span>
            <select
              data-testid={`portfolio-layout-${role}`}
              className={select}
              disabled={readOnly}
              value={settings.layouts?.[role] ?? role}
              onChange={(e) => set('layouts', { ...settings.layouts, [role]: e.target.value })}
            >
              {options.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </section>
  );
};
