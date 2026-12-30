import React from 'react';
import type { PortfolioLayoutRole, PortfolioMaster, PortfolioVersion } from '../../../shared/ipc';
import type { PortfolioLayoutSummary } from '../../../shared/ipc';
import { InheritedSetting } from '../InheritedSetting';
import {
  BUILT_IN_SETTINGS,
  shownSetting,
  withRoleLayout,
  withSetting,
  type PlainSettingKey,
} from './model';

const SELECTS: ReadonlyArray<{
  key: PlainSettingKey;
  label: string;
  options: ReadonlyArray<readonly [string, string]>;
}> = [
  { key: 'pageFormat', label: 'Page format', options: [['16:9', '16:9'], ['a4-landscape', 'A4 landscape']] },
  {
    key: 'maxPhotosPerWork',
    label: 'Most photos per work',
    options: Array.from({ length: 12 }, (_, i) => [String(i + 1), String(i + 1)] as const),
  },
  { key: 'pairPhotos', label: 'Two photos on a page', options: [['auto', 'When they fit'], ['never', 'Never']] },
  {
    key: 'textSource',
    label: 'Take text from',
    options: [['auto', 'Photo first, then work'], ['photo', 'Photo only'], ['artwork', 'Work only']],
  },
  { key: 'imageFit', label: 'Photo fit', options: [['contain', 'Show the whole photo'], ['cover', 'Fill the space (crops)']] },
];

const TOGGLES = [
  ['showTitle', 'Titles'],
  ['showDescription', 'Descriptions'],
  ['showCaption', 'Captions'],
] as const;

export const COLOURS = [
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

const select = 'w-full bg-transparent text-[13px] rounded-[5px] hover:bg-[var(--state-hover)] py-0.5';

interface Props {
  master: PortfolioMaster;
  version: PortfolioVersion;
  layouts: PortfolioLayoutSummary[];
  readOnly: boolean;
  change: (edit: (version: PortfolioVersion) => PortfolioVersion) => void;
}

export const VersionSettings: React.FC<Props> = ({ master, version, layouts, readOnly, change }) => {
  const set = (key: PlainSettingKey, value: unknown) => change((v) => withSetting(v, key, value));
  const shown = <K extends PlainSettingKey>(key: K) =>
    shownSetting(key, master.settings, version.settings);
  const inherited = (key: PlainSettingKey, label: string, own: boolean, control: React.ReactNode) => (
    <InheritedSetting
      key={key}
      id={key}
      label={label}
      own={own}
      from="Master"
      disabled={readOnly}
      onReset={() => set(key, undefined)}
    >
      {control}
    </InheritedSetting>
  );
  const background = shown('background');

  return (
    <div className="flex flex-col gap-3">
      {inherited(
        'background',
        'Background',
        background.own,
        <div className="flex items-center gap-2 py-0.5">
          {COLOURS.map(([value, name]) => (
            <button
              key={value}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={background.value.toUpperCase() === value}
              data-testid={`portfolio-version-background-${value.slice(1)}`}
              disabled={readOnly}
              onClick={() => set('background', value)}
              className="w-5 h-5 rounded-full border border-[var(--border-strong)] aria-pressed:outline aria-pressed:outline-2 aria-pressed:outline-offset-1"
              style={{ backgroundColor: value }}
            />
          ))}
          <input
            type="color"
            aria-label="Custom background colour"
            data-testid="portfolio-version-background-custom"
            disabled={readOnly}
            // The colour box only takes the long form.
            value={background.value.length === 7 ? background.value : '#ffffff'}
            onChange={(e) => set('background', e.target.value.toUpperCase())}
            className="w-6 h-6 bg-transparent"
          />
        </div>,
      )}
      {SELECTS.map((item) => {
        const current = shown(item.key);
        return inherited(
          item.key,
          item.label,
          current.own,
          <select
            aria-label={item.label}
            data-testid={`portfolio-version-setting-${item.key}`}
            className={select}
            disabled={readOnly}
            value={String(current.value)}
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
        );
      })}
      {TOGGLES.map(([key, label]) => {
        const current = shown(key);
        return inherited(
          key,
          label,
          current.own,
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              data-testid={`portfolio-version-setting-${key}`}
              disabled={readOnly}
              checked={current.value}
              onChange={(e) => set(key, e.target.checked)}
            />
            Show
          </label>,
        );
      })}
      {ROLES.map(([role, label]) => {
        const options = layouts.filter((l) => l.role === role && l.valid);
        const own = version.settings.layouts?.[role];
        if (options.length < 2 && own === undefined) return null;
        return (
          <InheritedSetting
            key={role}
            id={`layout-${role}`}
            label={label}
            own={own !== undefined}
            from="Master"
            disabled={readOnly}
            onReset={() => change((v) => withRoleLayout(v, role, undefined))}
          >
            <select
              aria-label={label}
              data-testid={`portfolio-version-layout-${role}`}
              className={select}
              disabled={readOnly}
              value={own ?? master.settings.layouts?.[role] ?? BUILT_IN_SETTINGS.layouts[role]}
              onChange={(e) => change((v) => withRoleLayout(v, role, e.target.value))}
            >
              {options.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </InheritedSetting>
        );
      })}
    </div>
  );
};
