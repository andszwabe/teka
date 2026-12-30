import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, FocusEvent, KeyboardEvent } from 'react';
import {
  buildCalendarMonthGrid,
  formatIsoDate,
  getActiveDateFormat,
  getActiveSystemLocale,
  getDateFormatPlaceholder,
  parseDateInput,
  parseIsoDateParts,
  resolveDateFormat,
  setActiveDateFormat,
  setActiveSystemLocale,
  shiftCalendarMonth,
  subscribeDateFormat,
  type DateFormatPreference,
  type ResolvedDateFormat,
} from '../../shared/date-format';
import { PAPER_FIELD_CLASS } from './SmartCombobox';

let settingsHydration: Promise<void> | null = null;

export function resetDateFormatHydrationForTests(): void {
  settingsHydration = null;
}

/** The format dates are displayed in: the caller's override, else the saved Settings preference + OS region. */
export function useDateFormat(
  override?: DateFormatPreference,
  localeOverride?: string,
): ResolvedDateFormat {
  const getSnapshot = () =>
    resolveDateFormat(
      override ?? getActiveDateFormat(),
      localeOverride ?? getActiveSystemLocale(),
    );
  const resolved = useSyncExternalStore(subscribeDateFormat, getSnapshot, getSnapshot);
  useEffect(() => {
    if (override || settingsHydration) return;
    const api = typeof window !== 'undefined' ? window.teka : undefined;
    if (typeof api?.getAppSettings !== 'function') return;
    settingsHydration = api
      .getAppSettings()
      .then((settings) => {
        if (settings?.systemLocale || settings?.systemDate) {
          setActiveSystemLocale(settings.systemLocale, settings.systemDate?.customFormat);
        }
        // A save in Settings may have landed first; it wins over the value read at startup.
        if (getActiveDateFormat() === 'system' && settings?.dateFormat) {
          setActiveDateFormat(settings.dateFormat);
        }
      })
      .catch(() => {
        settingsHydration = null;
      });
  }, [override]);
  return resolved;
}

export interface CommitDateFieldTextResult {
  nextIso: string;
  nextText: string;
  error: string | null;
}

/** What leaving the field does: a real date is canonicalised, an empty field clears, anything else keeps the old date. */
export function commitDateFieldText(
  rawText: string,
  currentIso: string,
  preference?: DateFormatPreference | ResolvedDateFormat | null,
  locale?: string | null,
): CommitDateFieldTextResult {
  const parsed = parseDateInput(rawText, preference, locale);
  if (!parsed.ok) {
    return { nextIso: currentIso, nextText: rawText, error: parsed.error };
  }
  return {
    nextIso: parsed.iso,
    nextText: formatIsoDate(parsed.iso, preference, locale),
    error: null,
  };
}

export function resolveCalendarInitialMonth(
  isoValue: string,
  today: Date = new Date(),
): { year: number; month: number } {
  const parts = parseIsoDateParts(isoValue);
  return parts
    ? { year: parts.year, month: parts.month }
    : { year: today.getFullYear(), month: today.getMonth() + 1 };
}

/** Shown when text kept as a draft comes back; it is not a date, so nothing was saved from it. */
export const INCOMPLETE_DATE_MESSAGE = "This date isn't complete yet.";

/** Shown beside a Save that waits for a date. */
export const INCOMPLETE_DATE_SAVE_MESSAGE =
  'A date isn’t complete yet. Finish it or clear it, then save.';

export interface DateFieldProps {
  /** ISO `YYYY-MM-DD`, or empty. */
  value: string;
  /** Always receives ISO `YYYY-MM-DD`, or empty. */
  onChange: (nextIso: string) => void;
  /** Text typed here earlier that is not a date yet; the caller keeps it while this field is away. */
  invalidText?: string;
  /** Receives the typed text while it is not a date, and an empty string once it is one. */
  onInvalidTextChange?: (text: string) => void;
  dateFormat?: DateFormatPreference;
  locale?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  autofilled?: boolean;
  title?: string;
  id?: string;
  'aria-label'?: string;
  'data-testid'?: string;
}

const MONTH_LABELS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAY_LABELS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const todayIso = (): string => {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

/** A text field that shows and parses the configured format while the value it hands on stays ISO. */
export function DateField({
  value,
  onChange,
  invalidText = '',
  onInvalidTextChange,
  dateFormat,
  locale,
  placeholder,
  disabled,
  className,
  style,
  autofilled = false,
  title,
  id,
  'aria-label': ariaLabel,
  'data-testid': testId,
}: DateFieldProps) {
  const resolved = useDateFormat(dateFormat, locale);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [month, setMonth] = useState(() => resolveCalendarInitialMonth(value));
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedIsoRef = useRef<string | null>(null);
  const knownInvalidTextRef = useRef(invalidText);

  const reportInvalidText = (text: string) => {
    if (!onInvalidTextChange) return;
    knownInvalidTextRef.current = text;
    if (text !== invalidText) onInvalidTextChange(text);
  };

  useEffect(() => {
    if (lastEmittedIsoRef.current === value) {
      lastEmittedIsoRef.current = null;
      return;
    }
    setDraft(null);
    setError(null);
  }, [value]);

  // The caller discarded the text or brought another draft: what was typed here no longer applies.
  useEffect(() => {
    if (knownInvalidTextRef.current === invalidText) return;
    knownInvalidTextRef.current = invalidText;
    setDraft(null);
    setError(null);
  }, [invalidText]);

  useEffect(() => {
    setError((prev) => (prev ? null : prev));
  }, [resolved]);

  useEffect(() => {
    if (!calendarOpen) return undefined;
    const onOutside = (event: MouseEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setCalendarOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [calendarOpen]);

  const commit = () => {
    const typed = draft ?? (invalidText || null);
    if (typed === null) return;
    const result = commitDateFieldText(typed, value, resolved);
    if (result.error) {
      setError(result.error);
      return;
    }
    reportInvalidText('');
    setError(null);
    setDraft(null);
    if (result.nextIso !== value) {
      lastEmittedIsoRef.current = result.nextIso;
      onChange(result.nextIso);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      // Commit the typed date before anything else acts on the key; the primary button's
      // Ctrl+Enter shortcut skips an already-handled Enter, so no stale date is submitted.
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape' && calendarOpen) {
      event.stopPropagation();
      setCalendarOpen(false);
    }
  };

  const onWrapperBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (wrapperRef.current?.contains(event.relatedTarget as Node | null)) return;
    setCalendarOpen(false);
    commit();
  };

  const pick = (iso: string) => {
    reportInvalidText('');
    setDraft(null);
    setError(null);
    setCalendarOpen(false);
    if (iso !== value) {
      lastEmittedIsoRef.current = iso;
      onChange(iso);
    }
  };

  const grid = buildCalendarMonthGrid(month.year, month.month);
  const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();
  const shownError = error ?? (draft === null && invalidText ? INCOMPLETE_DATE_MESSAGE : null);
  const inputStyle: CSSProperties | undefined =
    autofilled && value
      ? {
          color: 'var(--text-autofill)',
          ...style,
          ...(shownError ? { borderColor: 'var(--alert-error)' } : {}),
        }
      : shownError
        ? { ...style, borderColor: 'var(--alert-error)' }
        : style;

  return (
    <div ref={wrapperRef} className="relative flex flex-col w-full" onBlur={onWrapperBlur}>
      <div className="relative flex items-center w-full">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          id={id}
          data-testid={testId}
          data-date-format={resolved}
          data-iso-value={value || ''}
          data-autofilled={autofilled && value ? 'true' : undefined}
          value={draft ?? (invalidText || formatIsoDate(value, resolved))}
          placeholder={placeholder ?? getDateFormatPlaceholder(resolved)}
          disabled={disabled}
          title={title ?? `Date as ${resolved}`}
          aria-label={ariaLabel}
          aria-invalid={shownError ? 'true' : undefined}
          className={`${className ?? PAPER_FIELD_CLASS} pr-8`}
          style={inputStyle}
          onChange={(event) => {
            const text = event.target.value;
            setDraft(text);
            const parsed = parseDateInput(text, resolved);
            reportInvalidText(parsed.ok ? '' : text);
            if (parsed.ok) {
              setError(null);
              if (parsed.iso !== value) {
                lastEmittedIsoRef.current = parsed.iso;
                onChange(parsed.iso);
              }
            }
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          data-testid={testId ? `${testId}-calendar-btn` : 'date-field-calendar-btn'}
          aria-label="Open calendar"
          aria-expanded={calendarOpen}
          title="Pick from a calendar"
          disabled={disabled}
          onMouseDown={keepFocus}
          onClick={() => {
            setMonth(resolveCalendarInitialMonth(value));
            setCalendarOpen((open) => !open);
          }}
          className="absolute right-1 top-1/2 -translate-y-1/2 w-6 h-6 inline-flex items-center justify-center cursor-pointer bg-transparent border-0 rounded-[4px] transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
            <rect x="2" y="3" width="12" height="11" />
            <path d="M2 6.5h12M5 1.5v3M11 1.5v3" />
          </svg>
        </button>
        {calendarOpen && (
          <div
            data-testid={testId ? `${testId}-calendar` : 'date-field-calendar'}
            role="dialog"
            aria-label="Calendar"
            onMouseDown={keepFocus}
            className="absolute left-0 top-full mt-1 z-50 p-2 border rounded-[5px] shadow-sm text-[11px] w-[224px]"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <div className="flex items-center justify-between mb-1">
              <button
                type="button"
                aria-label="Previous month"
                className="w-6 h-6 cursor-pointer bg-transparent border-0 rounded-[4px] hover:bg-[var(--state-hover)] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                onClick={() => setMonth((m) => shiftCalendarMonth(m.year, m.month, -1))}
              >
                ‹
              </button>
              <span className="tabular-nums">
                {MONTH_LABELS[month.month - 1]} {month.year}
              </span>
              <button
                type="button"
                aria-label="Next month"
                className="w-6 h-6 cursor-pointer bg-transparent border-0 rounded-[4px] hover:bg-[var(--state-hover)] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                onClick={() => setMonth((m) => shiftCalendarMonth(m.year, m.month, 1))}
              >
                ›
              </button>
            </div>
            <div className="grid grid-cols-7 text-center" style={{ color: 'var(--text-muted)' }}>
              {WEEKDAY_LABELS.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
            <div className="grid grid-cols-7 text-center">
              {grid.map((cell) => (
                <button
                  key={cell.iso}
                  type="button"
                  data-date={cell.iso}
                  aria-pressed={cell.iso === value}
                  onClick={() => pick(cell.iso)}
                  className={`h-6 cursor-pointer border-0 rounded-[4px] tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] ${
                    cell.iso === value ? '' : 'bg-transparent hover:bg-[var(--state-hover)]'
                  }`}
                  style={{
                    backgroundColor: cell.iso === value ? 'var(--accent-bg)' : undefined,
                    color:
                      cell.iso === value
                        ? 'var(--accent-fg)'
                        : cell.inMonth
                          ? 'var(--text-primary)'
                          : 'var(--text-muted)',
                  }}
                >
                  {cell.day}
                </button>
              ))}
            </div>
            <div className="flex justify-between mt-1">
              <button
                type="button"
                className="cursor-pointer bg-transparent border-0 px-1.5 py-0.5 rounded-[4px] hover:bg-[var(--state-hover)] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                onClick={() => pick(todayIso())}
              >
                Today
              </button>
              <button
                type="button"
                className="cursor-pointer bg-transparent border-0 px-1.5 py-0.5 rounded-[4px] hover:bg-[var(--state-hover)] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
                onClick={() => pick('')}
              >
                Clear
              </button>
            </div>
          </div>
        )}
      </div>
      {shownError && (
        <span
          role="alert"
          data-testid={testId ? `${testId}-error` : undefined}
          className="mt-0.5 text-[10px] leading-snug"
          style={{ color: 'var(--alert-error)' }}
        >
          {shownError}
        </span>
      )}
    </div>
  );
}
