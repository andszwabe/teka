import React from 'react';
import {
  formatInterfaceScale,
  INTERFACE_SCALE_STOPS,
  normalizeInterfaceScale,
} from '../../shared/interface-scale';

export const INTERFACE_SCALE_HELP =
  "This changes the app's own text and controls, not the pictures in the grid.";

export interface InterfaceScaleControlProps {
  value: number | undefined;
  onChange: (next: number) => void;
}

/**
 * D-145: seven stops from 80% to 140%. Its value is the app's interface scale; it never feeds
 * the grid column count, which stays whatever the user set with the grid zoom controls.
 */
export const InterfaceScaleControl: React.FC<InterfaceScaleControlProps> = ({
  value,
  onChange,
}) => {
  const current = normalizeInterfaceScale(value);
  return (
    <div
      data-testid="settings-interface-scale"
      title="Size of TEKA's own text and controls. The pictures in the grid keep the density you chose."
      className="flex flex-col gap-1.5 text-[11px]"
    >
      <div className="flex items-center justify-between gap-3">
        <span style={{ color: 'var(--text-muted)' }}>Interface Scale</span>
        <span
          data-testid="settings-interface-scale-value"
          aria-live="polite"
          className="tabular-nums"
          style={{ color: 'var(--text-primary)' }}
        >
          {formatInterfaceScale(current)}
        </span>
      </div>
      <div
        role="group"
        aria-label="Interface scale"
        className="flex items-stretch border w-fit"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        {INTERFACE_SCALE_STOPS.map((stop) => {
          const selected = stop === current;
          return (
            <button
              key={stop}
              type="button"
              data-testid={`settings-interface-scale-${Math.round(stop * 100)}`}
              aria-pressed={selected}
              title={`Set the interface scale to ${formatInterfaceScale(stop)}`}
              onClick={() => {
                // Only the offered stops ever reach the bridge; the shared normalizer also
                // refuses anything outside 0.8–1.4 if a caller tries.
                onChange(normalizeInterfaceScale(stop));
              }}
              className="h-7 px-2 text-[11px] leading-none tabular-nums border-r cursor-pointer last:border-r-0 transition-colors"
              style={{
                backgroundColor: selected ? 'var(--accent-bg)' : 'var(--surface-app)',
                color: selected ? 'var(--accent-fg)' : 'var(--text-secondary)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              {formatInterfaceScale(stop)}
            </button>
          );
        })}
      </div>
      <span style={{ color: 'var(--text-muted)' }}>{INTERFACE_SCALE_HELP}</span>
    </div>
  );
};
