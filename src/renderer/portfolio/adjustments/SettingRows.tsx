import React from 'react';
import { InheritedSetting } from '../InheritedSetting';
import { COLOURS } from '../version/VersionSettings';
import type { Level, ShotKey } from './model';

const TOGGLES = [
  ['showTitle', 'Titles'],
  ['showDescription', 'Descriptions'],
  ['showCaption', 'Captions'],
] as const;

const SELECTS = [
  {
    key: 'textSource',
    label: 'Take text from',
    options: [
      ['auto', 'Photo first, then work'],
      ['photo', 'Photo only'],
      ['artwork', 'Work only'],
    ],
  },
  {
    key: 'imageFit',
    label: 'Photo fit',
    options: [
      ['contain', 'Show the whole photo'],
      ['cover', 'Fill the space (crops)'],
    ],
  },
] as const;

interface Props {
  /** "slide" or "photo"; keeps ids apart. */
  scope: string;
  keys: readonly ShotKey[];
  read: (key: ShotKey) => Level<boolean | string>;
  readOnly: boolean;
  /** `undefined` resets to the inherited value. */
  set: (key: ShotKey, value: unknown) => void;
}

/** The settings a slide and a photo share. */
export const SettingRows: React.FC<Props> = ({ scope, keys, read, readOnly, set }) => {
  const row = (key: ShotKey, label: string, control: (value: boolean | string) => React.ReactNode) => {
    if (!keys.includes(key)) return null;
    const current = read(key);
    return (
      <InheritedSetting
        key={key}
        id={`${scope}-${key}`}
        label={label}
        own={current.own}
        from={current.from}
        disabled={readOnly}
        onReset={() => set(key, undefined)}
      >
        {control(current.value)}
      </InheritedSetting>
    );
  };

  return (
    <>
      {TOGGLES.map(([key, label]) =>
        row(key, label, (value) => (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label={`Show ${label.toLowerCase()}`}
              data-testid={`portfolio-${scope}-setting-${key}`}
              disabled={readOnly}
              checked={value === true}
              onChange={(e) => set(key, e.target.checked)}
            />
            Show
          </label>
        )),
      )}
      {SELECTS.map((item) =>
        row(item.key, item.label, (value) => (
          <select
            aria-label={item.label}
            data-testid={`portfolio-${scope}-setting-${item.key}`}
            className="w-full bg-transparent text-[13px] rounded-[5px] hover:bg-[var(--state-hover)] py-0.5"
            disabled={readOnly}
            value={String(value)}
            onChange={(e) => set(item.key, e.target.value)}
          >
            {item.options.map(([option, text]) => (
              <option key={option} value={option}>
                {text}
              </option>
            ))}
          </select>
        )),
      )}
    </>
  );
};

export const Background: React.FC<{
  current: Level<string>;
  readOnly: boolean;
  set: (value: string | undefined) => void;
}> = ({ current, readOnly, set }) => (
  <InheritedSetting
    id="slide-background"
    label="Background"
    own={current.own}
    from={current.from}
    disabled={readOnly}
    onReset={() => set(undefined)}
  >
    <div className="flex items-center gap-2 py-0.5">
      {COLOURS.map(([value, name]) => (
        <button
          key={value}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={current.value.toUpperCase() === value}
          data-testid={`portfolio-slide-background-${value.slice(1)}`}
          disabled={readOnly}
          onClick={() => set(value)}
          className="w-5 h-5 rounded-full border border-[var(--border-strong)] aria-pressed:outline aria-pressed:outline-2 aria-pressed:outline-offset-1"
          style={{ backgroundColor: value }}
        />
      ))}
      <input
        type="color"
        aria-label="Custom background colour"
        data-testid="portfolio-slide-background-custom"
        disabled={readOnly}
        value={current.value.length === 7 ? current.value : '#ffffff'}
        onChange={(e) => set(e.target.value.toUpperCase())}
        className="w-6 h-6 bg-transparent"
      />
    </div>
  </InheritedSetting>
);
