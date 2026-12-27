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
type DateToken = 'DD' | 'MM' | 'YYYY';
type DateSeparator = '-' | '.' | '/';
/** What a region can write: any order and separator, not only the ones offered in Settings. */
export type ResolvedDateFormat = `${DateToken}${DateSeparator}${DateToken}${DateSeparator}${DateToken}`;
type FormatPreference = DateFormatPreference | ResolvedDateFormat;

const NO_REGION_FORMAT: ResolvedDateFormat = 'YYYY-MM-DD';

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

function buildFormat(tokens: DateToken[], separator: string): ResolvedDateFormat | null {
  if (tokens.length !== 3 || new Set(tokens).size !== 3) return null;
  const mark = (/[-./]/.exec(separator)?.[0] ?? '-') as DateSeparator;
  return `${tokens[0]}${mark}${tokens[1]}${mark}${tokens[2]}`;
}

function isResolvedFormat(value: unknown): value is ResolvedDateFormat {
  if (typeof value !== 'string') return false;
  const m = /^(DD|MM|YYYY)([-./])(DD|MM|YYYY)\2(DD|MM|YYYY)$/.exec(value);
  return !!m && new Set([m[1], m[3], m[4]]).size === 3;
}

/** Reads a macOS (ICU) short date pattern such as `d.MM.yy`; `null` when it is not a day-month-year date. */
export function parseIcuDatePattern(pattern: string | null | undefined): ResolvedDateFormat | null {
  const text = pattern ?? '';
  const fields = [...text.matchAll(/d+|M+|L+|y+/g)];
  if (fields.length !== 3) return null;
  const tokens = fields.map(
    (m): DateToken => (m[0].startsWith('d') ? 'DD' : m[0].startsWith('y') ? 'YYYY' : 'MM'),
  );
  const firstEnd = (fields[0].index ?? 0) + fields[0][0].length;
  return buildFormat(tokens, text.slice(firstEnd, fields[1].index));
}

function intlLocaleOf(locale: string): Intl.Locale {
  return new Intl.Locale(new Intl.DateTimeFormat(locale).resolvedOptions().locale);
}

/**
 * The locale whose habits apply to the requested region. When `Intl` has no data for the pair (e.g. an
 * English interface in a non-English country), the region's main language stands in. `null` without a region.
 */
export function resolveFormattingLocale(locale?: string | null): string | null {
  const requested = normalizePosixLocale(locale);
  if (!requested) return null;
  try {
    const { language, region } = new Intl.Locale(requested);
    if (!region) return null;
    // The region's own habit wins: an English interface in Poland reads as Polish dates (`04.12.2026`),
    // not CLDR's English-for-Poland (`04/12/2026`).
    const main = new Intl.Locale(`und-${region}`).maximize();
    if (main.language !== language) {
      const regional = `${main.language}-${region}`;
      const resolvedRegional = intlLocaleOf(regional);
      if (resolvedRegional.language === main.language && resolvedRegional.region === region) return regional;
    }
    const kept = intlLocaleOf(requested);
    if (kept.language === language && kept.region === region) return requested;
    const fallback = `${main.language}-${region}`;
    const resolved = intlLocaleOf(fallback);
    if (resolved.language !== main.language) return null;
    // English without the region would be US order.
    if (main.language === 'en' && resolved.region !== region) return null;
    return fallback;
  } catch {
    return null;
  }
}

function detectDateFormatFromIntl(locale: string): ResolvedDateFormat | null {
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      calendar: 'gregory',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: 'UTC',
    }).formatToParts(new Date(Date.UTC(2026, 11, 4)));
    const names: Partial<Record<Intl.DateTimeFormatPartTypes, DateToken>> = {
      day: 'DD',
      month: 'MM',
      year: 'YYYY',
    };
    const tokens = parts.flatMap((p) => names[p.type] ?? []);
    const first = parts.findIndex((p) => names[p.type]);
    const separator = parts.find((p, index) => index > first && p.type === 'literal')?.value ?? '';
    return buildFormat(tokens, separator);
  } catch {
    return null;
  }
}

/** Which order and separator the region writes a date in, read off `Intl` so no locale table has to be kept. */
export function detectSystemDateFormat(locale?: string | null): ResolvedDateFormat {
  const formattingLocale = resolveFormattingLocale(locale);
  return (formattingLocale && detectDateFormatFromIntl(formattingLocale)) || NO_REGION_FORMAT;
}

/**
 * Resolution order:
 * 1. Explicit user preference (Settings)
 * 2. The OS custom short date format (macOS)
 * 3. The OS region's locale
 * 4. `YYYY-MM-DD`, never a guess
 */
export function resolveDateFormat(
  preference?: FormatPreference | null,
  osLocale?: string | null,
  osCustomFormat: ResolvedDateFormat | null = activeSystemCustomFormat,
): ResolvedDateFormat {
  if (isResolvedFormat(preference)) return preference;
  return osCustomFormat ?? detectSystemDateFormat(osLocale);
}

export function getDateFormatPlaceholder(
  preference?: FormatPreference | null,
  locale?: string | null,
): string {
  const effectiveLocale = locale === undefined ? activeSystemLocale : locale;
  return resolveDateFormat(preference, effectiveLocale);
}

function layout(format: ResolvedDateFormat, year: string, month: string, day: string): string {
  return format.replace('YYYY', year).replace('MM', month).replace('DD', day);
}

/** `HH:MM` in the region's 12 or 24-hour habit; 24-hour without a region. */
export function formatClockTime(stamp: Date, locale?: string | null): string {
  const formattingLocale = resolveFormattingLocale(
    locale === undefined ? activeSystemLocale : locale,
  );
  const cycle = formattingLocale
    ? new Intl.DateTimeFormat(formattingLocale, { hour: '2-digit' }).resolvedOptions().hourCycle
    : 'h23';
  const hours = stamp.getHours();
  const minutes = pad2(stamp.getMinutes());
  if (cycle !== 'h11' && cycle !== 'h12') return `${pad2(hours)}:${minutes}`;
  return `${pad2(hours % 12 || 12)}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** Date-only strings are read field by field: routing them through `Date` would shift them by the time zone. */
export function formatIsoDate(
  iso: string | null | undefined,
  preference?: FormatPreference | null,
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
  preference?: FormatPreference | null,
  locale?: string | null,
): string {
  const text = (iso ?? '').trim();
  const date = formatIsoDate(text, preference, locale);
  if (!date) return '';
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return date;
  const stamp = new Date(text);
  return `${date} ${formatClockTime(stamp, locale)}`;
}

export function formatEventDateRange(
  openingDate?: string | null,
  closingDate?: string | null,
  preference?: FormatPreference | null,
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
  preference?: FormatPreference | null,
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
      format.startsWith('YYYY')
        ? [text.slice(0, 4), text.slice(4, 6), text.slice(6, 8)]
        : [text.slice(0, 2), text.slice(2, 4), text.slice(4, 8)];
  } else {
    parts = text.split(/[-./\s]+/);
  }
  if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p))) return fail();

  const order = format.split(/[-./]/);
  const [year, month, day] = ['YYYY', 'MM', 'DD'].map((token) => parts[order.indexOf(token)]);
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
let activeSystemCustomFormat: ResolvedDateFormat | null = null;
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

export function setActiveSystemLocale(
  locale: string | null | undefined,
  customPattern?: string | null,
): void {
  const next = normalizePosixLocale(locale);
  const nextCustom = parseIcuDatePattern(customPattern);
  if (next === activeSystemLocale && nextCustom === activeSystemCustomFormat) return;
  activeSystemLocale = next;
  activeSystemCustomFormat = nextCustom;
  for (const listener of [...listeners]) listener();
}

export function getActiveResolvedDateFormat(): ResolvedDateFormat {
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
  activeSystemCustomFormat = null;
  listeners.clear();
}
