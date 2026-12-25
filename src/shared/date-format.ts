/**
 * One home for how a date is shown and typed. Storage, XMP and filenames stay ISO `YYYY-MM-DD`; only the
 * display and the text a person types follow the configured format.
 */

export type ExplicitDateFormat =
  | 'DD-MM-YYYY'
  | 'DD.MM.YYYY'
  | 'DD/MM/YYYY'
  | 'MM/DD/YYYY'
  | 'YYYY-MM-DD';
export type DateFormatPreference = 'system' | ExplicitDateFormat;

export const DEFAULT_DATE_FORMAT_PREFERENCE: DateFormatPreference = 'system';

export const EXPLICIT_DATE_FORMATS: readonly ExplicitDateFormat[] = [
  'DD-MM-YYYY',
  'DD.MM.YYYY',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'YYYY-MM-DD',
];

export const DATE_FORMAT_OPTIONS: ReadonlyArray<{ value: DateFormatPreference; label: string }> = [
  { value: 'system', label: 'System (follow the computer’s region)' },
  { value: 'DD-MM-YYYY', label: 'DD-MM-YYYY (04-12-2026)' },
  { value: 'DD.MM.YYYY', label: 'DD.MM.YYYY (04.12.2026)' },
  { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY (04/12/2026)' },
  { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY (12/04/2026)' },
  { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD (2026-12-04)' },
];

export function normalizeDateFormatPreference(raw: unknown): DateFormatPreference {
  return typeof raw === 'string' &&
    (raw === 'system' || (EXPLICIT_DATE_FORMATS as readonly string[]).includes(raw))
    ? (raw as DateFormatPreference)
    : DEFAULT_DATE_FORMAT_PREFERENCE;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (![year, month, day].every(Number.isInteger)) return false;
  if (year < 0 || year > 9999 || month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
const pad4 = (n: number): string => String(n).padStart(4, '0');

export function buildIsoDate(year: number, month: number, day: number): string | null {
  return isValidCalendarDate(year, month, day) ? `${pad4(year)}-${pad2(month)}-${pad2(day)}` : null;
}

export function parseIsoDateParts(iso: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return isValidCalendarDate(year, month, day) ? { year, month, day } : null;
}

/** Converts a POSIX locale (e.g. `de_CH.utf8`) to a canonical BCP-47 tag, ignoring `C`/`POSIX`. */
export function normalizePosixLocale(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const base = trimmed.split(/[.@]/, 1)[0]?.trim() ?? '';
  if (!base || base.toUpperCase() === 'C' || base.toUpperCase() === 'POSIX') return null;
  const bcp47 = base.replace(/_/g, '-');
  try {
    return Intl.getCanonicalLocales(bcp47)[0] ?? null;
  } catch {
    return null;
  }
}

function detectDateFormatFromIntl(locale?: string): ExplicitDateFormat | null {
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: 'UTC',
    }).formatToParts(new Date(Date.UTC(2026, 11, 4)));
    const order = parts.filter((p) => p.type !== 'literal').map((p) => p.type);
    if (order[0] === 'year') return 'YYYY-MM-DD';
    if (order[0] === 'month') return 'MM/DD/YYYY';
    const firstDateIndex = parts.findIndex(
      (p) => p.type === 'day' || p.type === 'month' || p.type === 'year',
    );
    const separator =
      parts.find((p, index) => index > firstDateIndex && p.type === 'literal')?.value ?? '-';
    if (separator.includes('.')) return 'DD.MM.YYYY';
    if (separator.includes('/')) return 'DD/MM/YYYY';
    return 'DD-MM-YYYY';
  } catch {
    return null;
  }
}

/** Which order and separator the region writes a date in, read off `Intl` so no locale table has to be kept. */
export function detectSystemDateFormat(locale?: string | null): ExplicitDateFormat {
  const normalized = normalizePosixLocale(locale);
  if (normalized) {
    const fromLocale = detectDateFormatFromIntl(normalized);
    if (fromLocale) return fromLocale;
  }
  return detectDateFormatFromIntl(undefined) ?? 'YYYY-MM-DD';
}

/**
 * Resolution order:
 * 1. Explicit user preference (Settings)
 * 2. OS locale
 * 3. `Intl` default
 * 4. `YYYY-MM-DD`
 */
export function resolveDateFormat(
  preference?: DateFormatPreference | null,
  osLocale?: string | null,
): ExplicitDateFormat {
  const pref = normalizeDateFormatPreference(preference);
  if (pref !== 'system') return pref;
  const normalized = normalizePosixLocale(osLocale);
  if (normalized) {
    const fromOs = detectDateFormatFromIntl(normalized);
    if (fromOs) return fromOs;
  }
  return detectDateFormatFromIntl(undefined) ?? 'YYYY-MM-DD';
}

export function getDateFormatPlaceholder(
  preference?: DateFormatPreference | null,
  locale?: string | null,
): string {
  const effectiveLocale = locale === undefined ? activeSystemLocale : locale;
  return resolveDateFormat(preference, effectiveLocale);
}

function layout(format: ExplicitDateFormat, year: string, month: string, day: string): string {
  switch (format) {
    case 'DD-MM-YYYY':
      return `${day}-${month}-${year}`;
    case 'DD.MM.YYYY':
      return `${day}.${month}.${year}`;
    case 'DD/MM/YYYY':
      return `${day}/${month}/${year}`;
    case 'MM/DD/YYYY':
      return `${month}/${day}/${year}`;
    case 'YYYY-MM-DD':
      return `${year}-${month}-${day}`;
  }
}

/** Date-only strings are read field by field: routing them through `Date` would shift them by the time zone. */
export function formatIsoDate(
  iso: string | null | undefined,
  preference?: DateFormatPreference | null,
  locale?: string | null,
): string {
  const text = (iso ?? '').trim();
  if (!text) return '';
  const effectiveLocale = locale === undefined ? activeSystemLocale : locale;
  const format = resolveDateFormat(preference, effectiveLocale);
  const dateOnly = parseIsoDateParts(text);
  if (dateOnly) {
    return layout(format, pad4(dateOnly.year), pad2(dateOnly.month), pad2(dateOnly.day));
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const stamp = new Date(text);
    if (!Number.isNaN(stamp.getTime())) {
      return layout(
        format,
        pad4(stamp.getFullYear()),
        pad2(stamp.getMonth() + 1),
        pad2(stamp.getDate()),
      );
    }
  }
  return '';
}

export function formatIsoDateTime(
  iso: string | null | undefined,
  preference?: DateFormatPreference | null,
  locale?: string | null,
): string {
  const text = (iso ?? '').trim();
  const date = formatIsoDate(text, preference, locale);
  if (!date) return '';
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return date;
  const stamp = new Date(text);
  return `${date} ${pad2(stamp.getHours())}:${pad2(stamp.getMinutes())}`;
}

export function formatEventDateRange(
  openingDate?: string | null,
  closingDate?: string | null,
  preference?: DateFormatPreference | null,
  locale?: string | null,
): string {
  const open = formatIsoDate(openingDate, preference, locale) || (openingDate ?? '').trim();
  const close = formatIsoDate(closingDate, preference, locale) || (closingDate ?? '').trim();
  if (open && close) return `${open} – ${close}`;
  if (open) return `Opens ${open}`;
  if (close) return `Closes ${close}`;
  return '';
}

export type ParseDateInputResult = { ok: true; iso: string } | { ok: false; error: string };

/** Reads what a person typed in the configured order. A four-digit year is required, so a typo never guesses a century. */
export function parseDateInput(
  raw: string,
  preference?: DateFormatPreference | null,
  locale?: string | null,
): ParseDateInputResult {
  const text = raw.trim();
  if (!text) return { ok: true, iso: '' };
  const effectiveLocale = locale === undefined ? activeSystemLocale : locale;
  const format = resolveDateFormat(preference, effectiveLocale);
  const fail = (): ParseDateInputResult => ({
    ok: false,
    error: `Enter a real date as ${format}.`,
  });

  let parts: string[];
  const pastedIso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (pastedIso) {
    parts = [pastedIso[1], pastedIso[2], pastedIso[3]];
    return finish(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }
  if (/^\d{8}$/.test(text)) {
    parts =
      format === 'YYYY-MM-DD'
        ? [text.slice(0, 4), text.slice(4, 6), text.slice(6, 8)]
        : [text.slice(0, 2), text.slice(2, 4), text.slice(4, 8)];
  } else {
    parts = text.split(/[-./\s]+/);
  }
  if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p))) return fail();

  let year: string;
  let month: string;
  let day: string;
  if (format === 'YYYY-MM-DD') [year, month, day] = parts;
  else if (format === 'MM/DD/YYYY') [month, day, year] = parts;
  else [day, month, year] = parts;
  if (year.length !== 4 || month.length > 2 || day.length > 2) return fail();
  return finish(Number(year), Number(month), Number(day));

  function finish(y: number, m: number, d: number): ParseDateInputResult {
    const iso = buildIsoDate(y, m, d);
    return iso ? { ok: true, iso } : fail();
  }
}

export interface CalendarCell {
  iso: string;
  day: number;
  inMonth: boolean;
}

/** Six Monday-first weeks, so the popover never changes height between months. */
export function buildCalendarMonthGrid(year: number, month: number): CalendarCell[] {
  const first = Date.UTC(year, month - 1, 1);
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(first + (i - offset) * 86_400_000);
    cells.push({
      iso: `${pad4(d.getUTCFullYear())}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
      day: d.getUTCDate(),
      inMonth: d.getUTCMonth() === month - 1,
    });
  }
  return cells;
}

export function shiftCalendarMonth(
  year: number,
  month: number,
  delta: -1 | 1,
): { year: number; month: number } {
  const next = month - 1 + delta;
  return { year: year + Math.floor(next / 12), month: ((next % 12) + 12) % 12 + 1 };
}

// ---- the preference the renderer is currently displaying dates in ----

let activeDateFormat: DateFormatPreference = DEFAULT_DATE_FORMAT_PREFERENCE;
let activeSystemLocale: string | null = null;
const listeners = new Set<() => void>();

export function getActiveDateFormat(): DateFormatPreference {
  return activeDateFormat;
}

export function setActiveDateFormat(preference: unknown): void {
  const next = normalizeDateFormatPreference(preference);
  if (next === activeDateFormat) return;
  activeDateFormat = next;
  for (const listener of [...listeners]) listener();
}

export function getActiveSystemLocale(): string | null {
  return activeSystemLocale;
}

export function setActiveSystemLocale(locale: string | null | undefined): void {
  const next = normalizePosixLocale(locale);
  if (next === activeSystemLocale) return;
  activeSystemLocale = next;
  for (const listener of [...listeners]) listener();
}

export function getActiveResolvedDateFormat(): ExplicitDateFormat {
  return resolveDateFormat(activeDateFormat, activeSystemLocale);
}

export function subscribeDateFormat(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetActiveDateFormatForTests(): void {
  activeDateFormat = DEFAULT_DATE_FORMAT_PREFERENCE;
  activeSystemLocale = null;
  listeners.clear();
}
